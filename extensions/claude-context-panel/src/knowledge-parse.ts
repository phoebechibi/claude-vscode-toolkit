import * as fs from "fs";
import type {
  AgentCompletion,
  BackgroundTask,
  SkillInvocation,
  TodoItem,
} from "./types";

/**
 * One incremental pass over a session transcript.
 *
 * The panel refreshes once a second while a session is busy, and every refresh
 * used to read the whole transcript (up to ~16MB observed) and JSON.parse it
 * several times — once each for background tasks, plan paths and todos. That
 * cost grows with session length and blocks the extension host.
 *
 * This parser does what scanner.ts already does for usage: keep a byte offset,
 * read only the new bytes, and fold the records into running state. One read,
 * one parse, every signal the knowledge panel needs from a transcript:
 *
 *   - background **shell** tasks and their lifecycle (agents are excluded)
 *   - Skill-tool invocations
 *   - TodoWrite lists and Task* calls (the transcript fallback for the task list)
 *   - plan file paths named by tool calls
 *   - instruction files the session loaded (the AutoMem marker)
 */
export interface TranscriptSignals {
  background: BackgroundTask[];
  skills: SkillInvocation[];
  /** The final TodoWrite list, when the session used that tool. */
  todos: TodoItem[];
  /** Task* items reconstructed from transcript calls. */
  transcriptTasks: TodoItem[];
  /** Plan file paths named by tool calls, in first-seen order. */
  planPaths: string[];
  /** Absolute paths of every AutoMem/User instruction file the session loaded. */
  loadedInstructionFiles: string[];
  /**
   * Ids of `Workflow(...)` launches seen this session. The runs themselves come
   * from disk (see readWorkflows); the transcript only tells us which runs and
   * tasks belong to this session and whether one was stopped.
   */
  workflowLaunches: WorkflowLaunch[];
  /**
   * Terminal notifications for Task agents. An async agent returns its
   * tool_result immediately ("Async agent launched"), so completion is only
   * visible in the later `<task-notification>` record.
   */
  agentCompletions: AgentCompletion[];
}

/** A `Workflow(...)` tool call and whatever its result told us. */
export interface WorkflowLaunch {
  runId?: string;
  taskId?: string;
  /** Resolved name, when the call named a saved workflow or the result carried one. */
  name?: string;
  scriptPath?: string;
  /** The description the launch result reported. */
  summary?: string;
  startedAt?: number;
  /** Set when a TaskStop (or a killed notification) named this task. */
  stoppedAt?: number;
  /**
   * Terminal status from a `<task-notification>`. A run that fails at script
   * eval starts zero agents, so the journal alone can never distinguish it
   * from "just launched, agents about to start" — the notification is the only
   * source. Also the failure reason, for display.
   */
  endStatus?: "completed" | "failed" | "killed";
  endedAt?: number;
  error?: string;
}

export class IncrementalTranscript {
  private byteOffset = 0;

  private byUseId = new Map<string, BackgroundTask>();
  private byTaskId = new Map<string, BackgroundTask>();
  private commandByUseId = new Map<string, string>();
  private tasks: BackgroundTask[] = [];

  private skillMap = new Map<string, SkillInvocation>();
  private todos: TodoItem[] = [];
  private planPaths: string[] = [];
  private loadedFiles: string[] = [];
  /** Task* items reconstructed from the transcript, keyed by the #id. */
  private taskItems = new Map<string, TodoItem>();

  /** Workflow launches, keyed by run id when known, else by tool_use id. */
  private workflowLaunches = new Map<string, WorkflowLaunch>();
  /** tool_use id -> workflow launch, so the result can fill in runId/taskId. */
  private workflowByUseId = new Map<string, WorkflowLaunch>();
  /** task id -> workflow launch, so a stop/notification can settle it. */
  private workflowByTaskId = new Map<string, WorkflowLaunch>();
  /** Task-agent completions, keyed by the agent id (the notification's task id). */
  private agentCompletions = new Map<string, AgentCompletion>();

  /** tool_use id -> pending TaskCreate, so a following result can name its id. */
  private pendingCreates = new Map<
    string,
    { subject: string; activeForm?: string; description?: string }
  >();

  constructor(private readonly path: string) {}

  /**
   * Bytes of a trailing line that arrived without its newline yet. Held as a
   * Buffer, not a string: splitting on the 0x0A byte keeps a multibyte UTF-8
   * character intact (0x0A never occurs inside one), whereas slicing a decoded
   * string left a replacement character that could never rejoin.
   */
  private pending: Buffer = Buffer.alloc(0);

  /** Read new bytes and fold them in. Safe to call every refresh. */
  update(): void {
    let fd: number;
    try {
      fd = fs.openSync(this.path, "r");
    } catch {
      return; // not created yet
    }
    try {
      const size = fs.fstatSync(fd).size;
      if (size < this.byteOffset) {
        // Rotated or compacted: start over.
        this.reset();
      }
      if (size === this.byteOffset) {
        return;
      }
      const chunk = Buffer.alloc(size - this.byteOffset);
      fs.readSync(fd, chunk, 0, chunk.length, this.byteOffset);
      // Advance only after the read; the bytes are re-consumed from
      // `pending` below, so no data is skipped when a line is incomplete.
      this.byteOffset = size;

      const combined = this.pending.length ? Buffer.concat([this.pending, chunk]) : chunk;
      const lastNl = combined.lastIndexOf(0x0a);
      if (lastNl < 0) {
        // No complete line yet — keep every byte. This is the first-line race
        // a string-based carry lost: the head `instructions` attachment must
        // survive a refresh that lands mid-write.
        this.pending = combined;
        return;
      }
      const complete = combined.subarray(0, lastNl + 1);
      this.pending = combined.subarray(lastNl + 1);
      this.ingestChunk(complete.toString("utf8"));
    } finally {
      fs.closeSync(fd);
    }
  }

  private reset(): void {
    this.byteOffset = 0;
    this.pending = Buffer.alloc(0);
    this.byUseId.clear();
    this.byTaskId.clear();
    this.commandByUseId.clear();
    this.tasks = [];
    this.skillMap.clear();
    this.todos = [];
    this.taskItems.clear();
    this.planPaths = [];
    this.loadedFiles = [];
    this.pendingCreates.clear();
    this.agentCompletions.clear();
    this.workflowLaunches.clear();
    this.workflowByUseId.clear();
    this.workflowByTaskId.clear();
  }

  private ingestChunk(text: string): void {
    for (const line of text.split("\n")) {
      if (!line.trim()) {
        continue;
      }
      let d: any;
      try {
        d = JSON.parse(line);
      } catch {
        continue;
      }
      this.ingestRecord(d);
    }
  }

  private ingestRecord(d: any): void {
    const ts = Date.parse(d?.timestamp as string) || 0;

    if (d?.type === "queue-operation" && d?.operation === "enqueue") {
      const note = parseTaskNotification(String(d.content ?? ""), ts);
      if (note?.kind === "shell") {
        this.applyNotification(note);
      } else if (note?.kind === "workflow") {
        this.applyWorkflowNotification(note);
      } else if (note?.kind === "agent") {
        this.agentCompletions.set(note.taskId, {
          taskId: note.taskId,
          useId: note.useId,
          status: note.status,
          at: note.at,
          summary: note.summary,
        });
      }
      return;
    }

    // Instruction files the session loaded (AutoMem = auto-memory).
    const attachment = d?.attachment;
    if (attachment?.type === "instructions" && Array.isArray(attachment.files)) {
      for (const f of attachment.files) {
        if (f && typeof f.path === "string" && !this.loadedFiles.includes(f.path)) {
          this.loadedFiles.push(f.path);
        }
      }
    }

    // Only the two record kinds that own live content blocks are processed:
    // an `api-request-blob` replays the final request under its own `message`
    // (observed: role "assistant"), re-embedding earlier tool_use blocks, so
    // a session that invoked a skill and later streamed a blob counted that
    // call a second time — inflated Skill counts, phantom Bash commands.
    if (d?.type !== "assistant" && d?.type !== "user") {
      return;
    }
    // A foreground subagent (a Task call the caller waits on, or a Skill run
    // with forked execution) reports completion in its own tool_result. That
    // result carries `toolUseResult.agentId`; without it the Subagents row
    // stays "running" until the 30-minute abandonment timer even though the
    // main conversation already has the answer.
    this.ingestAgentResult(d, ts);
    const content = d?.message?.content;
    if (!Array.isArray(content)) {
      return;
    }
    for (const b of content) {
      if (!b || typeof b !== "object") {
        continue;
      }
      if (b.type === "tool_use") {
        this.ingestToolUse(b, ts);
      } else if (b.type === "tool_result") {
        this.ingestToolResult(b, ts);
      }
    }
  }

  private ingestToolUse(b: any, ts: number): void {
    const input = b.input ?? {};
    const name = b.name;

    if (name === "Bash") {
      const command = String(input.command ?? "");
      const first = firstCommandLine(command);
      this.commandByUseId.set(b.id, first);
      if (input.run_in_background === true) {
        this.startShell(b.id, first, ts);
      }
      return;
    }

    if (name === "Agent") {
      // Background agents are delegated subagents, shown by the official
      // extension — deliberately not part of this process list.
      return;
    }

    if (name === "Workflow") {
      const launch: WorkflowLaunch = {
        // A saved workflow is invoked by name; an inline one only gets a name
        // once the result reports it.
        name: typeof input.name === "string" ? input.name : undefined,
        scriptPath: typeof input.scriptPath === "string" ? input.scriptPath : undefined,
        startedAt: ts || undefined,
      };
      const key = input.resumeFromRunId ?? b.id;
      this.workflowLaunches.set(key, launch);
      this.workflowByUseId.set(b.id, launch);
      if (typeof input.resumeFromRunId === "string") {
        launch.runId = input.resumeFromRunId;
        this.workflowByTaskId.set(input.resumeFromRunId, launch);
      }
      return;
    }

    if (name === "Skill") {
      const sname = String(input.skill ?? input.skill_name ?? input.name ?? "");
      if (sname) {
        const args = String(input.args ?? "").trim();
        const prev = this.skillMap.get(sname);
        this.skillMap.set(sname, {
          name: sname,
          count: (prev?.count ?? 0) + 1,
          lastArgs: args ? args.slice(0, 200) : prev?.lastArgs,
          lastAt: ts || prev?.lastAt,
        });
      }
      return;
    }

    // Only a file this session wrote/edited is "its" plan. A Read of an old
    // plan must not count: otherwise a session that happens to view someone
    // else's plan shows it as a solid, confirmed ◆ with no provenance warning.
    if (
      (name === "Write" || name === "Edit" || name === "MultiEdit" || name === "NotebookEdit") &&
      typeof input.file_path === "string"
    ) {
      this.notePlanPath(input.file_path);
    }

    // Task-family transcript fallback.
    if (name === "TaskCreate") {
      const subject = String(input.subject ?? "").trim();
      if (subject) {
        this.pendingCreates.set(b.id, {
          subject,
          activeForm: String(input.activeForm ?? "") || undefined,
          description: String(input.description ?? "") || undefined,
        });
      }
    } else if (name === "TaskUpdate") {
      const id = String(input.taskId ?? "").trim();
      if (id) {
        const status = ["pending", "in_progress", "completed", "deleted"].includes(input.status)
          ? input.status
          : undefined;
        if (status === "deleted") {
          this.taskItems.delete(id);
        } else {
          const prev = this.taskItems.get(id);
          this.taskItems.set(id, {
            id,
            content: String(input.subject ?? "").trim() || prev?.content || `Task #${id}`,
            status: status ?? prev?.status ?? "pending",
            activeForm: String(input.activeForm ?? "") || prev?.activeForm,
            description: prev?.description,
            blockedBy: prev?.blockedBy ?? [],
            blocks: prev?.blocks ?? [],
            source: "task",
          });
        }
      }
    } else if (name === "TodoWrite") {
      const parsed = parseTodoInput(input);
      if (parsed) {
        this.todos = parsed;
      }
    }
  }

  private ingestToolResult(b: any, ts: number): void {
    const useId = String(b.tool_use_id ?? "");
    const resultText = toolResultText(b.content);

    // A shell went to the background (explicit launch or tool timeout).
    const bgId = backgroundIdFromResult(resultText);
    if (bgId && useId) {
      let task = this.byUseId.get(useId);
      if (!task) {
        task = this.startShell(useId, this.commandByUseId.get(useId) ?? bgId, ts);
      }
      task.taskId = bgId;
      this.byTaskId.set(bgId, task);
    }

    // A TaskCreate result names the new task's #id; resolve the pending item.
    const pending = this.pendingCreates.get(useId);
    if (pending) {
      this.pendingCreates.delete(useId);
      const m = /Task\s+#(\d+)\s+created/i.exec(resultText);
      const id = m ? m[1] : String(this.taskItems.size + 1);
      this.taskItems.set(id, {
        id,
        content: pending.subject,
        status: "pending",
        activeForm: pending.activeForm,
        description: pending.description,
        blockedBy: [],
        blocks: [],
        source: "task",
      });
    }

    // A Workflow launch result names the run id, task id and script path —
    // everything needed to find the run's artifacts on disk.
    const launch = this.workflowByUseId.get(useId);
    if (launch) {
      this.workflowByUseId.delete(useId);
      const parsed = parseWorkflowResult(resultText);
      if (parsed) {
        launch.runId = parsed.runId ?? launch.runId;
        launch.taskId = parsed.taskId ?? launch.taskId;
        launch.name = launch.name ?? parsed.workflowName;
        launch.scriptPath = parsed.scriptPath ?? launch.scriptPath;
        launch.summary = parsed.summary ?? launch.summary;
        if (parsed.runId) {
          // Re-key under the run id: an inline launch was stored under its
          // tool_use id and would otherwise never be matched to its run.
          this.workflowLaunches.delete(useId);
          this.workflowLaunches.set(parsed.runId, launch);
          this.workflowByTaskId.set(parsed.runId, launch);
        }
        if (parsed.taskId) {
          this.workflowByTaskId.set(parsed.taskId, launch);
        }
      }
    }

    // TaskStop is the terminal marker when no notification follows.
    const stop = parseStopResult(b.content);
    if (stop) {
      const task = this.byTaskId.get(stop.taskId);
      if (task && task.status === "running") {
        task.status = "killed";
        task.endedAt = ts || undefined;
        task.summary = stop.message;
        // The stop result repeats the task's real command, which is the one
        // thing a notification cannot be trusted for (its `<summary>` quotes
        // the Bash `description`). A task we only ever saw through its
        // notification has a description for a command, so fill in the real
        // one here while we still have it.
        if (stop.command) {
          task.command = stop.command;
          task.label = firstCommandLine(stop.command);
        }
      }
      // Stopping a workflow task settles the run as killed.
      const wf = this.workflowByTaskId.get(stop.taskId);
      if (wf) {
        wf.stoppedAt = ts || undefined;
      }
    }
  }

  /**
   * Completion carried by a subagent's own tool_result.
   *
   * Two shapes matter:
   *   - `status: "forked"` + `success` — a Skill run with forked execution,
   *     whose result is the finished answer (observed agentId + result).
   *   - `status: "async_launched"` / `isAsync: true` — an async Task launch,
   *     which is a start marker, not a completion; its terminal state still
   *     arrives as a later `<task-notification>`.
   *
   * Anything else with an agent id and a success flag is treated as terminal,
   * which also covers a foreground Task result.
   */
  private ingestAgentResult(d: any, ts: number): void {
    const tr = d?.toolUseResult;
    if (!tr || typeof tr !== "object" || typeof tr.agentId !== "string") {
      return;
    }
    if (tr.isAsync === true || tr.status === "async_launched") {
      return;
    }
    let status: AgentCompletion["status"] | null = null;
    if (tr.status === "killed") {
      status = "killed";
    } else if (tr.success === false || tr.status === "failed") {
      status = "failed";
    } else if (tr.status === "forked" || tr.status === "completed" || tr.success === true) {
      status = "completed";
    }
    if (!status) {
      return;
    }
    const content = d?.message?.content;
    const block = Array.isArray(content)
      ? content.find((b: any) => b && b.type === "tool_result")
      : null;
    const raw = typeof tr.result === "string" ? tr.result : "";
    const summary =
      raw.replace(/\s+/g, " ").trim().slice(0, 200) ||
      (typeof tr.commandName === "string" ? tr.commandName : "") ||
      "completed";
    this.agentCompletions.set(tr.agentId, {
      taskId: tr.agentId,
      useId: typeof block?.tool_use_id === "string" ? block.tool_use_id : undefined,
      status,
      at: ts,
      summary,
    });
  }

  private startShell(useId: string, command: string, ts: number): BackgroundTask {
    const existing = this.byUseId.get(useId);
    if (existing) {
      return existing;
    }
    const task: BackgroundTask = {
      useId,
      command,
      label: command,
      startedAt: ts || undefined,
      status: "running",
    };
    this.byUseId.set(useId, task);
    this.tasks.push(task);
    return task;
  }

  private applyNotification(note: ParsedNotification): void {
    let task = (note.useId && this.byUseId.get(note.useId)) || this.byTaskId.get(note.taskId);
    if (!task) {
      task = {
        useId: note.useId ?? `task-${note.taskId}`,
        command: note.command ?? note.taskId,
        label: firstCommandLine(note.command ?? note.taskId),
        status: "running",
      };
      this.tasks.push(task);
    }
    task.taskId = note.taskId;
    task.status = note.status;
    task.endedAt = note.at || task.endedAt;
    task.summary = note.summary || task.summary;
    task.outputFile = note.outputFile ?? task.outputFile;
    // The notification's "command" is only a fallback, for a task first seen
    // from its notification with no tool_use to name it. It must NOT overwrite
    // a command we already have: the `<summary>` headline is
    // `Background command "<description>"`, and the quoted text is the Bash
    // call's `description`, not its `command`. Letting it win replaced the real
    // shell line with a label like "Start real background server on 8813" —
    // wrong in the row, and worse, `command` is what the process matcher is
    // given, so a stop button could never resolve a process from a
    // description.
    if (!task.command && note.command) {
      task.command = note.command;
      task.label = firstCommandLine(note.command);
    }
    this.byTaskId.set(note.taskId, task);
    if (note.useId) {
      this.byUseId.set(note.useId, task);
    }
  }

  /**
   * Settle a workflow run from its completion notification.
   *
   * Mapped by run id first (the launch result keyed the launch that way), then
   * by the runtime task id as a fallback. A run that fails at script eval
   * writes only `{"type":"launched"}` to its journal and starts no agents, so
   * without this it would read as "running" for the session's whole life.
   */
  private applyWorkflowNotification(note: ParsedNotification): void {
    const launch =
      (note.runId && this.workflowLaunches.get(note.runId)) ||
      this.workflowByTaskId.get(note.taskId);
    if (!launch) {
      return;
    }
    launch.endStatus = note.status;
    launch.endedAt = note.at || launch.endedAt;
    if (note.error) {
      // The summary is XML-escaped for the notification envelope (stack traces
      // contain `<anonymous>`); render it as text later, so unescape here.
      launch.error = note.error
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/&amp;/g, "&");
    }
  }

  private notePlanPath(p: unknown): void {
    if (typeof p !== "string") {
      return;
    }
    const norm = p.replace(/\\/g, "/");
    if (/\/\.claude\/plans\/[^"/]+\.md$/.test(norm) && !this.planPaths.includes(norm)) {
      this.planPaths.push(norm);
    }
  }

  /** Snapshot the running state, marking orphaned running tasks when stale. */
  signals(isLive: boolean): TranscriptSignals {
    const rank = (s: BackgroundTask["status"]) =>
      s === "running" ? 0 : s === "completed" ? 1 : s === "killed" ? 2 : 3;
    const background = this.tasks
      .map((t) => {
        const copy: BackgroundTask = { ...t };
        if (!isLive && copy.status === "running") {
          copy.stale = true;
        }
        return copy;
      })
      .sort((a, b) => {
        const d = rank(a.status) - rank(b.status);
        if (d !== 0) {
          return d;
        }
        return (b.endedAt ?? b.startedAt ?? 0) - (a.endedAt ?? a.startedAt ?? 0);
      });

    return {
      background,
      skills: [...this.skillMap.values()],
      todos: this.todos,
      transcriptTasks: [...this.taskItems.values()].filter((t) => t.status !== "deleted"),
      planPaths: [...this.planPaths],
      loadedInstructionFiles: [...this.loadedFiles],
      workflowLaunches: [...this.workflowLaunches.values()],
      agentCompletions: [...this.agentCompletions.values()],
    };
  }
}

// ---------------------------------------------------------------------------
// Pure helpers shared with the one-shot readers below.

interface ParsedNotification {
  taskId: string;
  useId?: string;
  status: "completed" | "failed" | "killed";
  summary: string;
  outputFile?: string;
  at: number;
  kind: "agent" | "shell" | "workflow";
  command?: string;
  /** Workflow notifications: the run id, when the body names one. */
  runId?: string;
  /** Workflow notifications: the failure/stop reason, split out of the headline. */
  error?: string;
}

function tag(xml: string, name: string): string | null {
  const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return m ? m[1].trim() : null;
}

export function parseTaskNotification(xml: string, at: number): ParsedNotification | null {
  if (!xml.includes("<task-notification>")) {
    return null;
  }
  const taskId = tag(xml, "task-id");
  const status = tag(xml, "status");
  if (!taskId || !status || !["completed", "failed", "killed"].includes(status)) {
    return null;
  }
  const summary = tag(xml, "summary") ?? "";
  const taskType = tag(xml, "task-type");
  // A workflow notification is identified by its task type, with a headline
  // fallback: the failure path does not emit <task-type>, but every workflow
  // headline starts "Dynamic workflow". Without this the failed run is taken
  // for a shell task and creates a phantom Background row.
  const isWorkflow =
    taskType === "local_workflow" || /^Dynamic workflow\b/.test(summary);
  if (isWorkflow) {
    return {
      taskId,
      useId: tag(xml, "tool-use-id") ?? tag(xml, "task-use-id") ?? undefined,
      status: status as ParsedNotification["status"],
      summary,
      outputFile: tag(xml, "output-file") ?? undefined,
      at,
      kind: "workflow",
      runId: workflowRunIdFromNotification(xml),
      error: failureReason(summary),
    };
  }
  const isAgent = /^Agent\b/.test(summary);
  let command: string | undefined;
  const cmd = summary.match(/^Background command "([^"]*)"/);
  if (cmd) {
    command = cmd[1];
  }
  return {
    taskId,
    // Real records use <tool-use-id>; older builds wrote <task-use-id>. Accept
    // both, with the observed form first (53 vs 9 occurrences on this machine).
    useId: tag(xml, "tool-use-id") ?? tag(xml, "task-use-id") ?? undefined,
    status: status as ParsedNotification["status"],
    summary,
    outputFile: tag(xml, "output-file") ?? undefined,
    at,
    kind: isAgent ? "agent" : "shell",
    command,
  };
}

/**
 * Pull the run id out of a workflow notification.
 *
 * Prefer the dedicated tag; the failure path omits it, but the body repeats
 * the id in the resume call (`resumeFromRunId: 'wf_…'`) and in both the script
 * and transcript-directory paths.
 */
function workflowRunIdFromNotification(xml: string): string | undefined {
  const tagged = tag(xml, "workflow-run-id");
  if (tagged && /^wf_[a-z0-9-]{6,}$/.test(tagged)) {
    return tagged;
  }
  const resume = xml.match(/resumeFromRunId:\s*['"](wf_[a-z0-9-]{6,})['"]/);
  if (resume) {
    return resume[1];
  }
  const inPath = xml.match(/workflows\/(wf_[a-z0-9-]{6,})/);
  return inPath?.[1];
}

/** `"… failed: ReferenceError: …"` -> the reason; empty for non-failures. */
function failureReason(summary: string): string | undefined {
  const m = summary.match(/\bfailed:\s*([\s\S]+)$/);
  return m ? m[1].trim() : undefined;
}

/**
 * Parse the text a `Workflow(...)` launch returns.
 *
 * The result is prose, not JSON — the reference runtime writes lines like
 * "Task ID: wjdyya4b4", "Run ID: wf_474c3b07-588", "Script file: ...".
 * Anchored at line starts so a path or id mentioned elsewhere in the text
 * (the resume snippet repeats both) cannot be mistaken for the launch's own.
 */
export function parseWorkflowResult(text: string): {
  runId?: string;
  taskId?: string;
  workflowName?: string;
  scriptPath?: string;
  summary?: string;
} | null {
  const lines = text.split("\n");
  const field = (label: string): string | undefined => {
    for (const raw of lines) {
      const m = raw.match(new RegExp(`^\\s*${label}\\s*:?\\s*(.+?)\\s*$`, "i"));
      if (m && m[1]) {
        return m[1].trim();
      }
    }
    return undefined;
  };
  const runId = field("Run ID")?.match(/wf_[a-z0-9-]{6,}/)?.[0];
  let taskId = field("Task ID")?.match(/^[a-z0-9]{4,}$/i)?.[0];
  // Some builds put everything on the first line:
  //   "Workflow launched in background. Task ID: wa6pan188\nSummary: …"
  // so a line-anchored field misses the id — and then a later TaskStop result
  // can never map the stop back to this run.
  if (!taskId) {
    taskId = text
      .slice(0, 200)
      .match(/Task ID:\s*([a-z0-9]{4,})/i)?.[1];
  }
  const scriptPath = field("Script file")?.match(/\S+\.js/)?.[0];
  const summary = field("Summary");
  if (!runId && !taskId && !scriptPath) {
    return null;
  }
  return { runId, taskId, scriptPath, summary };
}

export function backgroundIdFromResult(text: string): string | null {
  // Anchored: the same phrases appear inside command output (a grep, a survey)
  // and a substring match there creates phantom tasks.
  const head = text.trimStart().slice(0, 140);
  const m =
    head.match(/^Command running in background (?:with(?: task)?)?\s*ID:\s*([a-z0-9]{4,})/i) ??
    head.match(
      /^Command did not complete within [^\n]{0,20}? and was moved to the background \(ID:\s*([a-z0-9]{4,})\)/i,
    );
  return m ? m[1] : null;
}

export function toolResultText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((c: any) => (c && typeof c === "object" && typeof c.text === "string" ? c.text : ""))
      .join("\n");
  }
  return "";
}

export function parseStopResult(
  content: unknown,
): { taskId: string; message: string; taskType?: string; command?: string } | null {
  const raw = toolResultText(content);
  if (!raw.startsWith("{")) {
    return null;
  }
  let d: any;
  try {
    d = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof d?.task_id !== "string" || typeof d?.message !== "string" || !/stopped/i.test(d.message)) {
    return null;
  }
  return {
    taskId: d.task_id,
    message: d.message,
    taskType: typeof d.task_type === "string" ? d.task_type : undefined,
    command: typeof d.command === "string" ? firstCommandLine(d.command) : undefined,
  };
}

function parseTodoInput(input: any): TodoItem[] | null {
  let list: any = input?.todos;
  if (typeof list === "string") {
    try {
      list = JSON.parse(list);
    } catch {
      return null;
    }
  }
  if (!Array.isArray(list)) {
    return null;
  }
  const out: TodoItem[] = [];
  list.forEach((t: any, i: number) => {
    const content = String(t?.content ?? "").trim();
    if (!content) {
      return;
    }
    const status = ["pending", "in_progress", "completed", "deleted"].includes(t?.status)
      ? t.status
      : "pending";
    out.push({
      id: `todo-${i + 1}`,
      content,
      status,
      activeForm: String(t?.activeForm ?? "") || undefined,
      blockedBy: [],
      blocks: [],
      source: "todo",
    });
  });
  return out.length ? out : null;
}

export function firstCommandLine(command: string): string {
  const line =
    command.split("\n").map((s) => s.trim()).find(Boolean) ?? "";
  return line.length > 200 ? line.slice(0, 200) : line;
}
