import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type {
  KnowledgeSnapshot,
  MemoryFileSnapshot,
  PlanSnapshot,
  SubagentInfo,
  TodoItem,
  TodoListSnapshot,
  WorkflowAgent,
  WorkflowRun,
} from "./types";
import type { WorkflowLaunch } from "./knowledge-parse";
import {
  IncrementalTranscript,
  type TranscriptSignals,
  toolResultText,
} from "./knowledge-parse";

/**
 * Reading a session's working state from disk: its task list, its plan file and
 * the memory files that session actually loaded.
 *
 * Everything here is read-only and filesystem-only. There is no API for any of
 * it: Claude Code keeps the task list in memory and writes it to
 * `~/.claude/tasks/<session-id>/` as it goes, and the only record of which
 * memory files a session loaded is the `instructions` attachment at the head of
 * its transcript. So each reader below is a reconstruction, and the notes say
 * exactly how far it can be trusted.
 */

export function claudeHome(): string {
  return process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude");
}

/**
 * `/Users/x/y` -> `-Users-x-y`, matching how Claude names project dirs.
 *
 * The rule is every non-alphanumeric character becoming a dash, which the CLI
 * spells `replace(/[^a-zA-Z0-9]/g, "-")`. Replacing only `/` and `_` — the
 * obvious guess — leaves a space intact, so a cwd like `/Users/x/ai trading`
 * resolves to a directory that does not exist and the memory list comes back
 * empty. Verified against a real cwd containing both a space and an underscore.
 *
 * Paths longer than 200 characters get a `-<base36 hash>` suffix appended.
 */
export function escapeCwd(cwd: string): string {
  const slug = cwd.replace(/[^a-zA-Z0-9]/g, "-");
  if (slug.length <= 200) {
    return slug;
  }
  return `${slug.slice(0, 200)}-${hashSuffix(cwd)}`;
}

/** `Math.abs(hash)` in base 36, the suffix the CLI appends to long slugs. */
function hashSuffix(s: string): string {
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) | 0;
  }
  return Math.abs(h).toString(36);
}

function fileExists(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function dirExists(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function safeRead(p: string, maxBytes = 512_000): string | null {
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > maxBytes) {
      return null;
    }
    return fs.readFileSync(p, "utf8");
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Task list
//
// Two tool families write it, and they are separate states inside Claude Code:
//
//   TodoWrite                one call carries the whole list as `todos`, which is
//                            a JSON *string*, not an array (verified against
//                            real transcripts). Status: pending/in_progress/
//                            completed. In-memory only, never on disk.
//
//   TaskCreate/TaskUpdate    one call adds or edits a single item, addressed by
//                            the `#<n>` id the create call returns in its tool
//                            result. Status adds `deleted`. Carries
//                            blocks/blockedBy. Persisted to
//                            ~/.claude/tasks/<session-id>/<n>.json.
//
// So the disk directory is preferred when it exists (it is the authoritative,
// complete state, and it is the only source for a session that has ended), and
// the transcript is the fallback plus the only source for TodoWrite items.

const TASK_STATUSES = ["pending", "in_progress", "completed", "deleted"] as const;

function normStatus(v: unknown): TodoItem["status"] {
  const s = typeof v === "string" ? v.trim() : "";
  return (TASK_STATUSES as readonly string[]).includes(s)
    ? (s as TodoItem["status"])
    : "pending";
}

function normIds(v: unknown): string[] {
  if (!Array.isArray(v)) {
    return [];
  }
  const out: string[] = [];
  for (const x of v) {
    const s = typeof x === "string" ? x.trim() : typeof x === "number" ? String(x) : "";
    if (s && !out.includes(s)) {
      out.push(s);
    }
  }
  return out;
}

/** Read `~/.claude/tasks/<session-id>/*.json`, ordered by numeric id. */
function readTasksDir(sessionId: string): { items: TodoItem[]; errors: string[] } {
  const dir = path.join(claudeHome(), "tasks", sessionId);
  const errors: string[] = [];
  if (!dirExists(dir)) {
    return { items: [], errors };
  }
  let files: string[];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
  } catch (e) {
    return { items: [], errors: [`task dir unreadable: ${String(e)}`] };
  }
  const items: TodoItem[] = [];
  for (const f of files) {
    const text = safeRead(path.join(dir, f), 256_000);
    if (text === null) {
      continue;
    }
    let d: any;
    try {
      d = JSON.parse(text);
    } catch {
      errors.push(`${f} is not valid JSON`);
      continue;
    }
    const id = typeof d?.id === "string" ? d.id : f.replace(/\.json$/, "");
    const subject =
      typeof d?.subject === "string" && d.subject.trim()
        ? d.subject.trim()
        : typeof d?.content === "string" && d.content.trim()
          ? d.content.trim()
          : "";
    if (!subject) {
      continue; // a stub or a cleared task carries nothing to show
    }
    items.push({
      id,
      content: subject,
      status: normStatus(d?.status),
      activeForm: typeof d?.activeForm === "string" ? d.activeForm : undefined,
      description: typeof d?.description === "string" ? d.description : undefined,
      blockedBy: normIds(d?.blockedBy),
      blocks: normIds(d?.blocks),
      source: "task",
    });
  }
  items.sort((a, b) => Number(a.id) - Number(b.id) || a.id.localeCompare(b.id));
  return { items, errors };
}

/**
 * The session's task list, preferring the on-disk state.
 *
 * The tasks directory is authoritative while it exists and the session is
 * live; it is not cleaned up when a session ends, so a dead session's files
 * are reported as history, not open work. When the directory is absent the
 * incremental parser's transcript items are the fallback (Task* calls, or the
 * final TodoWrite list) — already parsed once in the same pass as everything
 * else, so this never re-reads the transcript.
 */
export function readTodos(
  sessionId: string,
  transcriptTasks: TodoItem[],
  todoWriteTasks: TodoItem[],
  isLive: boolean,
): TodoListSnapshot {
  const fromDir = readTasksDir(sessionId);
  const open = fromDir.items.filter((t) => t.status !== "deleted");

  if (!isLive) {
    if (open.length) {
      return {
        items: [],
        source: "none",
        errors: [
          `${sessionId.slice(0, 8)} is no longer running, so its ${open.length} task file(s) are history rather than an open list.`,
        ],
      };
    }
    return { items: [], source: "none", errors: [] };
  }

  if (open.length) {
    return { items: open, source: "tasks-dir", errors: fromDir.errors };
  }

  // Task* items are the newer mechanism; when both exist they win over a
  // TodoWrite list (measured on this machine: 16 TaskCreate vs 2 TodoWrite).
  const fallback = transcriptTasks.length ? transcriptTasks : todoWriteTasks;
  if (fallback.length) {
    return {
      items: fallback,
      source: transcriptTasks.length ? "tasks-transcript" : "todo-transcript",
      errors: [],
    };
  }
  return { items: [], source: "none", errors: [] };
}

// ---------------------------------------------------------------------------
// Plan
//
// Plan files live in ~/.claude/plans/<slug>.md, where the slug is generated per
// session and is NOT the session id. The only way to know which plan belongs to
// a session is to read the plan path out of its transcript (the tool calls that
// write and read it), with the directory's newest file as a fallback.

/** Plan file extensions Claude writes, in the order they should be preferred. */
function planCandidates(dir: string): Array<{ path: string; name: string; mtime: number }> {
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: Array<{ path: string; name: string; mtime: number }> = [];
  for (const name of entries) {
    if (!name.endsWith(".md")) {
      continue;
    }
    const p = path.join(dir, name);
    try {
      out.push({ path: p, name, mtime: fs.statSync(p).mtimeMs });
    } catch {
      /* vanished mid-listing */
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

/** Plan info cache keyed by path + mtime + size, so a 1s poll does not
 *  re-read a multi-hundred-KB plan file every tick. */
const planInfoCache = new Map<string, PlanSnapshot>();

function toPlanInfo(p: string, confirmed: boolean): PlanSnapshot | null {
  let mtime = 0;
  let bytes = 0;
  try {
    const st = fs.statSync(p);
    mtime = st.mtimeMs;
    bytes = st.size;
  } catch {
    return null;
  }
  const key = `${p}:${mtime}:${bytes}`;
  const cached = planInfoCache.get(key);
  if (cached) {
    // confirmed can differ between reads of the same unchanged file.
    return cached.confirmed === confirmed ? cached : { ...cached, confirmed };
  }
  const text = safeRead(p, 2_000_000);
  if (text === null) {
    return null;
  }
  const info: PlanSnapshot = {
    path: p,
    name: path.basename(p),
    modifiedAt: mtime,
    bytes,
    preview: previewOf(text),
    confirmed,
  };
  // Keep the cache bounded.
  if (planInfoCache.size > 64) {
    planInfoCache.clear();
  }
  planInfoCache.set(key, info);
  return info;
}

/** First few non-empty lines, flattened, for a one-line preview. */
function previewOf(text: string): string {
  const lines: string[] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) {
      continue;
    }
    lines.push(line.replace(/^#+\s*/, "").replace(/[*_`>]/g, ""));
    if (lines.length >= 3) {
      break;
    }
  }
  return lines.join(" · ").slice(0, 240);
}

/**
 * The session's plan file, or null.
 *
 * Confirmed paths (named by the transcript) always win. Otherwise the newest
 * plan file is offered when it was written recently, which is the common case
 * for a session that is in plan mode right now: the slug is unknown but the file
 * it is editing is the one that keeps changing. `staleAfterMs` bounds that guess
 * so an old plan from an unrelated session is never presented as current.
 */
export function readPlan(
  planPaths: string[],
  isLive: boolean,
  staleAfterMs = 30 * 60 * 1000,
): PlanSnapshot | null {
  const confirmed = planPaths.filter(fileExists).reverse(); // last written wins
  for (const p of confirmed) {
    const info = toPlanInfo(p, true);
    if (info) {
      return info;
    }
  }

  if (!isLive) {
    return null;
  }
  const dir = path.join(claudeHome(), "plans");
  const newest = planCandidates(dir)[0];
  if (!newest) {
    return null;
  }
  // A plan from another session, last touched days ago, is not this session's.
  if (Date.now() - newest.mtime > staleAfterMs) {
    return null;
  }
  return toPlanInfo(newest.path, false);
}

// ---------------------------------------------------------------------------
// Memory
//
// The `instructions` attachment at the head of a transcript lists every
// instruction file the session loaded, with `type: "AutoMem"` marking the
// auto-memory ones. That is the authoritative answer to "which memory files is
// this session using", and it beats listing the memory directory, which also
// contains files no session loaded.
//
// When the transcript has no such attachment (an older session, or one recorded
// before the attachment existed) the directory is listed instead and every file
// is reported as not-confirmed.

/** The memory directory for a project: `~/.claude/projects/<escaped cwd>/memory`. */
export function memoryDirForCwd(cwd: string): string {
  return path.join(claudeHome(), "projects", escapeCwd(cwd), "memory");
}


function toMemoryFile(p: string, memoryDir: string | null, loaded: boolean): MemoryFileSnapshot | null {
  let mtime = 0;
  let bytes = 0;
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) {
      return null;
    }
    mtime = st.mtimeMs;
    bytes = st.size;
  } catch {
    return null;
  }
  const name = path.basename(p);
  return {
    path: p,
    name,
    relative: memoryDir && p.startsWith(memoryDir + path.sep) ? p.slice(memoryDir.length + 1) : name,
    isIndex: name === "MEMORY.md",
    modifiedAt: mtime,
    bytes,
    loaded,
  };
}

/**
 * The memory files for a session.
 *
 * Files the transcript confirms as loaded come first, with the index at the very
 * top; the rest of the memory directory follows, marked as not loaded, so the
 * panel can show what exists without implying it is in context.
 */
export function readMemory(cwd: string, loadedPaths: string[]): {
  files: MemoryFileSnapshot[];
  memoryDir: string | null;
} {
  const memoryDir = memoryDirForCwd(cwd);
  const dirPresent = dirExists(memoryDir);
  const loaded = loadedPaths.filter((f) => /[\\/]memory[\\/]/.test(f));

  const files: MemoryFileSnapshot[] = [];
  const seen = new Set<string>();

  // Confirmed first, index on top: that is the order the CLI's own /memory uses.
  const confirmedSorted = [...loaded].sort((a, b) => {
    const ai = a.endsWith("/MEMORY.md") ? 0 : 1;
    const bi = b.endsWith("/MEMORY.md") ? 0 : 1;
    return ai - bi;
  });
  for (const f of confirmedSorted) {
    const info = toMemoryFile(f, dirPresent ? memoryDir : null, true);
    if (info && !seen.has(info.path)) {
      seen.add(info.path);
      files.push(info);
    }
  }

  if (dirPresent) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(memoryDir);
    } catch {
      names = [];
    }
    const rest: MemoryFileSnapshot[] = [];
    for (const name of names) {
      if (!name.endsWith(".md")) {
        continue;
      }
      const p = path.join(memoryDir, name);
      if (seen.has(p)) {
        continue;
      }
      const info = toMemoryFile(p, memoryDir, false);
      if (info) {
        rest.push(info);
      }
    }
    rest.sort((a, b) => b.modifiedAt - a.modifiedAt);
    files.push(...rest);
  }

  return { files, memoryDir: dirPresent ? memoryDir : null };
}

/**
 * The workflow runs belonging to this session.
 *
 * A run is two things the transcript cannot give us: the launches (which runs
 * this session started, and whether one was stopped) come from parsing the
 * transcript, while each run's agents come from the artifacts the runtime
 * writes under the session's own directory:
 *
 *   <project>/<sessionId>/subagents/workflows/<runId>/journal.jsonl
 *     one line per agent transition — `started` carries the label and phase,
 *     `result` marks completion.
 *
 * The transcript has no per-agent rows, so the journal is the only source. A
 * run whose directory is missing still appears (from its launch) with no
 * agents, rather than vanishing from the panel.
 *
 * Status is derived, not recorded: no completion notification exists for these
 * runs, so a run is running while its session is live and any agent lacks a
 * result, and completed when every started agent has one.
 */
export function readWorkflows(
  sessionId: string,
  cwd: string,
  launches: WorkflowLaunch[],
  isLive: boolean,
  /** Usage parsed from each agent's own transcript, keyed by agent id. */
  usageByAgent?: Map<string, SubagentInfo>,
): WorkflowRun[] {
  if (!launches.length) {
    return [];
  }
  const base = sessionDir(sessionId, cwd);
  const runs: WorkflowRun[] = [];
  const seen = new Set<string>();

  // The id comes from transcript tool input, so a prompt-injected transcript
  // could spell it `../../..` and point the journal read outside the session.
  // The runtime only ever emits `wf_` ids; anything else is skipped.
  const runIdPattern = /^[A-Za-z0-9_-]{1,128}$/;

  for (const launch of launches) {
    const runId = launch.runId;
    if (!runId || seen.has(runId)) {
      continue;
    }
    seen.add(runId);
    if (!runIdPattern.test(runId)) {
      // Seen-set membership means a repeated bad id logs once, not per launch.
      // console.debug rather than the shared output channel: this module is
      // filesystem-only and must not depend on vscode.
      console.debug(`[claude-context-panel] skipped workflow run with unsafe id: ${runId}`);
      continue;
    }

    const transcriptDir = path.join(base, "subagents", "workflows", runId);
    const journal = readJournal(path.join(transcriptDir, "journal.jsonl"));
    const name = launch.name ?? (launch.scriptPath ? nameFromScript(launch.scriptPath) : runId);

    const phases: WorkflowRun["phases"] = [];
    const orphanAgents: WorkflowAgent[] = [];
    const phaseByTitle = new Map<string, WorkflowRun["phases"][number]>();
    let index = 0;
    let doneCount = 0;

    // First pass: one row per attempt, in journal order.
    const attempts: WorkflowAgent[] = journal.map((entry) => ({
      index: ++index,
      label: entry.label,
      phase: entry.phase,
      agentId: entry.agentId,
      cached: entry.cached,
      state: entry.done ? "done" : "start",
    }));
    // The journal carries lifecycle only; the agent's transcript is where its
    // tokens and timing were written, and by now the subagent scan has parsed
    // it. Attaching it here means the webview can render the same detail
    // tooltip the Subagents section uses.
    if (usageByAgent) {
      for (const a of attempts) {
        const usage = a.agentId ? usageByAgent.get(a.agentId) : undefined;
        if (usage) {
          a.details = usage;
        }
      }
    }

    // A retried call appears twice under the same label. Number the attempts so
    // the second `impl:ISS-216` is distinguishable from the first, and mark an
    // attempt that never returned once a later one took over the same label —
    // it was abandoned mid-flight, not failed, and counting it as a live
    // in-flight agent would misreport the run as still working on it.
    const seenLabels = new Map<string, number>();
    for (const a of attempts) {
      const n = (seenLabels.get(a.label) ?? 0) + 1;
      seenLabels.set(a.label, n);
      if (n > 1) {
        a.attempt = n;
      }
    }
    // Any attempt that is not done and has a later attempt under the same
    // label was abandoned when the retry started. (Checking `a.attempt` here
    // would only catch the retries themselves, never the first attempt.)
    for (let i = 0; i < attempts.length; i++) {
      const a = attempts[i];
      if (a.state === "done") {
        continue;
      }
      const later = attempts.slice(i + 1).some((b) => b.label === a.label);
      if (later) {
        a.superseded = true;
      }
    }

    for (const a of attempts) {
      if (a.phase) {
        let phase = phaseByTitle.get(a.phase);
        if (!phase) {
          phase = { title: a.phase, agents: [] };
          phaseByTitle.set(a.phase, phase);
          phases.push(phase);
        }
        phase.agents.push(a);
      } else {
        orphanAgents.push(a);
      }
      if (a.state === "done") {
        doneCount++;
      }
    }

    const agentCount = index;
    // An attempt a later one took over will never produce a result, so it is
    // not outstanding work — counting it would report the run as incomplete
    // forever after a retry that did finish.
    const outstanding = attempts.filter(
      (a) => a.state !== "done" && !a.superseded,
    ).length;
    let status: WorkflowRun["status"];
    if (launch.endStatus) {
      // Authoritative: the runtime reported how the run ended. Must win over
      // journal inference — a run that fails at script eval starts zero agents,
      // and "0 agents in a live session" otherwise reads as "just starting".
      status = launch.endStatus;
    } else if (launch.stoppedAt) {
      status = "killed";
    } else if (agentCount === 0) {
      // Nothing started yet (or the journal was never written): a live session
      // is still spinning it up; a dead one will never finish.
      status = isLive ? "running" : "completed";
    } else if (outstanding === 0) {
      status = "completed";
    } else if (isLive) {
      status = "running";
    } else {
      // Agents started, some never returned, and the session is gone: no
      // result will ever arrive. Claiming "running" would be a lie that never
      // resolves, so the run is reported as stopped short of complete.
      status = "incomplete";
    }

    runs.push({
      runId,
      taskId: launch.taskId,
      name,
      description: launch.summary,
      status,
      startedAt: launch.startedAt,
      endedAt: launch.endedAt ?? launch.stoppedAt,
      error: launch.error,
      agentCount,
      doneCount,
      phases,
      orphanAgents,
      transcriptDir: dirExists(transcriptDir) ? transcriptDir : undefined,
      scriptPath: launch.scriptPath,
    });
  }

  // Newest first: a session that ran several workflows cares about the latest.
  runs.sort((a, b) => (b.startedAt ?? 0) - (a.startedAt ?? 0));
  return runs;
}

/** One rendered block of an agent transcript, for the detail panel. */
export type TranscriptBlock =
  | { kind: "text"; role: "user" | "assistant"; text: string; at?: number }
  | { kind: "tool"; role: "user" | "assistant"; name: string; summary: string; detail?: string; at?: number }
  | { kind: "thinking"; text: string; at?: number }
  | { kind: "note"; text: string; at?: number };

export interface AgentTranscript {
  agentId: string;
  /** The `agent-*.meta.json` description, when the file is present. */
  label?: string;
  phase?: string;
  /** Wall-clock duration across the transcript, when timestamps allow it. */
  startedAt?: number;
  endedAt?: number;
  blocks: TranscriptBlock[];
  toolCounts: { name: string; count: number }[];
}

/** Long enough that no observed transcript is truncated; still bounded. */
const TRANSCRIPT_MAX_BYTES = 8 * 1024 * 1024;

function shortText(s: string, n: number): string {
  const t = s.trim();
  return t.length > n ? t.slice(0, n) + "…" : t;
}

/** One-line summary of a tool call, from its input. */
function summarizeToolInput(name: string, input: any): string {
  const pick = (...keys: string[]): string => {
    for (const k of keys) {
      const v = input?.[k];
      if (typeof v === "string" && v.trim()) {
        return v.trim();
      }
      if (Array.isArray(v) && v.length && typeof v[0] === "string") {
        return v.join(", ");
      }
    }
    return "";
  };
  switch (name) {
    case "Bash":
    case "Shell":
      return shortText(pick("command"), 160);
    case "Read":
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return shortText(pick("file_path", "path"), 160);
    case "Grep":
      return shortText([pick("pattern"), pick("path")].filter(Boolean).join(" in "), 160);
    case "Glob":
      return shortText(pick("pattern"), 160);
    case "Agent":
      return shortText(pick("description", "subagent_type"), 160);
    case "StructuredOutput": {
      // The deliverable: a single-line status plus the first string field.
      const parts: string[] = [];
      if (typeof input?.status === "string") {
        parts.push(input.status);
      }
      for (const [k, v] of Object.entries(input ?? {})) {
        if (typeof v === "string" && v.trim()) {
          parts.push(`${k}: ${v.trim()}`);
          break;
        }
      }
      return shortText(parts.join(" · "), 200);
    }
    default: {
      const s = pick("prompt", "query", "description", "file_path");
      return shortText(s || JSON.stringify(input ?? {}), 160);
    }
  }
}

/**
 * Read one workflow agent's transcript as renderable blocks.
 *
 * Whole-file, not a tail: a panel has room for the run, and the point of it is
 * the parts a summary cannot carry (the prompt, each tool call, the final
 * structured result). The transcript is JSONL where each line is one record;
 * `api-request*` records are dropped — they repeat the whole prompt on every
 * turn and would triple the output.
 *
 * A line that fails to parse is skipped, not fatal: a transcript still being
 * written has a partial last line.
 */
export function readAgentTranscript(
  transcriptDir: string,
  agentId: string,
): AgentTranscript | null {
  const file = path.join(transcriptDir, `agent-${agentId}.jsonl`);
  let raw: string;
  try {
    const size = fs.statSync(file).size;
    if (size > TRANSCRIPT_MAX_BYTES) {
      // Read only the head: the task definition is at the top, and an
      // 8MB+ transcript is a runaway agent whose tail is not worth a
      // second of parsing time.
      const fd = fs.openSync(file, "r");
      try {
        const buf = Buffer.alloc(TRANSCRIPT_MAX_BYTES);
        fs.readSync(fd, buf, 0, buf.length, 0);
        raw = buf.toString("utf8");
      } finally {
        fs.closeSync(fd);
      }
      raw = raw.slice(0, raw.lastIndexOf("\n") + 1);
    } else {
      raw = fs.readFileSync(file, "utf8");
    }
  } catch {
    return null;
  }

  const blocks: TranscriptBlock[] = [];
  const tools = new Map<string, number>();
  let startedAt: number | undefined;
  let endedAt: number | undefined;
  let label: string | undefined;
  let phase: string | undefined;

  const ts = (d: any): number | undefined => {
    const t = Date.parse(d?.timestamp);
    return Number.isFinite(t) ? t : undefined;
  };

  for (const line of raw.split("\n")) {
    if (!line.trim()) {
      continue;
    }
    let d: any;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    const at = ts(d);
    if (at) {
      if (startedAt === undefined || at < startedAt) {
        startedAt = at;
      }
      if (endedAt === undefined || at > endedAt) {
        endedAt = at;
      }
    }

    if (d?.type === "attachment" && d.attachment?.type === "instructions") {
      continue;
    }

    const m = d?.message;
    const role = m?.role;
    if (role !== "user" && role !== "assistant") {
      continue;
    }
    const content = m.content;
    if (typeof content === "string") {
      blocks.push({ kind: "text", role, text: content, at });
      continue;
    }
    if (!Array.isArray(content)) {
      continue;
    }
    for (const c of content) {
      if (!c || typeof c !== "object") {
        continue;
      }
      if (c.type === "thinking" && typeof c.thinking === "string") {
        blocks.push({ kind: "thinking", text: c.thinking, at });
      } else if (c.type === "text" && typeof c.text === "string") {
        blocks.push({ kind: "text", role, text: c.text, at });
      } else if (c.type === "tool_use") {
        const name = String(c.name ?? "tool");
        tools.set(name, (tools.get(name) ?? 0) + 1);
        blocks.push({
          kind: "tool",
          role: "assistant",
          name,
          summary: summarizeToolInput(name, c.input),
          at,
        });
      } else if (c.type === "tool_result") {
        const text = toolResultText(c.content);
        if (text.trim()) {
          blocks.push({
            kind: "tool",
            role: "user",
            name: "Result",
            summary: shortText(text, 400),
            at,
          });
        }
      }
    }
  }

  // `label`/`phase` come from the sibling meta file, when it is there.
  try {
    const meta = JSON.parse(
      fs.readFileSync(path.join(transcriptDir, `agent-${agentId}.meta.json`), "utf8"),
    );
    if (typeof meta?.description === "string") {
      label = meta.description;
    }
    if (typeof meta?.workflowPhase === "string") {
      phase = meta.workflowPhase;
    }
  } catch {
    /* the meta file is optional */
  }

  return {
    agentId,
    label,
    phase,
    startedAt,
    endedAt,
    blocks,
    toolCounts: [...tools.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count),
  };
}

interface JournalEntry {
  label: string;
  phase?: string;
  agentId?: string;
  done: boolean;
  cached?: boolean;
}

/**
 * Fold a run's journal into one row per agent **attempt**.
 *
 * Keyed by `agentId`, not by the cache key. A resumed or retried run re-runs a
 * call whose (prompt, opts) did not change, and the runtime writes a second
 * `started` line carrying the SAME cache key with a NEW agent id — the journal
 * on this machine has `impl:ISS-216` started twice, key `v2:12a456…`, agents
 * `a3404ab2…` then `ac79d74d…`. Keying by cache key silently dropped the
 * retry, and worse, attributed the retry's `result` line to the abandoned
 * first attempt, marking a run that never finished as complete.
 *
 * An attempt is done when a `result` names its agent id. `result` lines carry
 * `agentId`, so no guessing is involved; the cache key is only a fallback for
 * a result that predates that field.
 *
 * A malformed line is skipped, not fatal.
 */
function readJournal(file: string): JournalEntry[] {
  let raw: string;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const order: string[] = [];
  const byAgent = new Map<string, JournalEntry>();
  /** Cache key -> latest agent id that started under it, for key-only results. */
  const agentByKey = new Map<string, string>();

  for (const line of raw.split("\n")) {
    if (!line.trim()) {
      continue;
    }
    let d: any;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    const key = String(d.key ?? "");
    const agentId = typeof d.agentId === "string" ? d.agentId : undefined;

    if (d?.type === "started") {
      if (!agentId) {
        continue;
      }
      // Same agent id twice would be a replay of one line, not a retry.
      if (byAgent.has(agentId)) {
        continue;
      }
      byAgent.set(agentId, {
        label: String(d.label ?? d.agentId ?? "agent").trim() || "agent",
        phase: typeof d.phase === "string" ? d.phase : undefined,
        agentId,
        done: false,
      });
      order.push(agentId);
      if (key) {
        agentByKey.set(key, agentId);
      }
      continue;
    }

    if (d?.type === "result") {
      const target =
        (agentId && byAgent.get(agentId)) ||
        (key ? byAgent.get(agentByKey.get(key) ?? "") : undefined);
      if (target) {
        target.done = true;
      }
    }
  }
  return order.map((id) => byAgent.get(id)!).filter(Boolean);
}

/**
 * `<claudeHome>/projects/<escaped-cwd>/<sessionId>` — the session's own
 * directory, holding `subagents/` and `workflows/`.
 */
function sessionDir(sessionId: string, cwd: string): string {
  return path.join(claudeHome(), "projects", escapeCwd(cwd), sessionId);
}

/** `iss216-129-139-impl-audit-wf_474c3b07-588.js` -> `iss216-129-139-impl-audit`. */
function nameFromScript(scriptPath: string): string {
  const base = path.basename(scriptPath).replace(/\.js$/i, "");
  return base.replace(/-wf_[a-z0-9-]+$/i, "") || base;
}

/** Tunables for the readers, exposed as settings by the extension. */
export interface KnowledgeOptions {
  /** How recently a plan file must have been written to be inferred by recency. */
  planStaleMs?: number;
}

/**
 * One session's reader, holding the incremental transcript parser so repeated
 * refreshes only parse new bytes. The extension keeps one instance per
 * transcript path (mirroring how scanner.ts keeps a ParseState per session).
 */
export class KnowledgeReader {
  private parser: IncrementalTranscript | null = null;
  private parsedPath: string | null = null;

  /** Build the full snapshot for one session, parsing the transcript once. */
  read(
    sessionId: string,
    cwd: string,
    transcriptPath: string | null,
    isLive: boolean,
    options: KnowledgeOptions = {},
  ): KnowledgeSnapshot {
    let signals: TranscriptSignals = {
      background: [],
      skills: [],
      todos: [],
      transcriptTasks: [],
      planPaths: [],
      loadedInstructionFiles: [],
      workflowLaunches: [],
      agentCompletions: [],
    };
    if (transcriptPath && fileExists(transcriptPath)) {
      if (!this.parser || this.parsedPath !== transcriptPath) {
        this.parser = new IncrementalTranscript(transcriptPath);
        this.parsedPath = transcriptPath;
      }
      this.parser.update();
      signals = this.parser.signals(isLive);
    }

    const todos = readTodos(sessionId, signals.transcriptTasks, signals.todos, isLive);
    const plan = readPlan(signals.planPaths, isLive, options.planStaleMs);
    const { files, memoryDir } = readMemory(cwd, signals.loadedInstructionFiles);
    const workflows = readWorkflows(sessionId, cwd, signals.workflowLaunches, isLive);
    return {
      todos,
      plan,
      memory: files,
      memoryDir,
      skills: signals.skills,
      background: signals.background,
      workflows,
    };
  }
}

/**
 * One-shot convenience: a fresh full parse. Used by tests and any caller that
 * does not keep a reader; the extension uses KnowledgeReader for increments.
 */
export function readKnowledge(
  sessionId: string,
  cwd: string,
  transcriptPath: string | null,
  isLive: boolean,
  options: KnowledgeOptions = {},
): KnowledgeSnapshot {
  return new KnowledgeReader().read(sessionId, cwd, transcriptPath, isLive, options);
}
