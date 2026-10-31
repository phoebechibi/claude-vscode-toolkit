import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type {
  MemoryFileSnapshot,
  SubagentInfo,
  WorkflowAgent,
  WorkflowRun,
} from "./types";
import type { WorkflowLaunch } from "./knowledge-parse";
import { toolResultText } from "./knowledge-parse";

/**
 * Reading a session's working state from disk: the memory files that session
 * actually loaded, and the artifacts a `Workflow(...)` run leaves behind.
 *
 * Everything here is read-only and filesystem-only. There is no API for any of
 * it: the only record of which memory files a session loaded is the
 * `instructions` attachment at the head of its transcript, so each reader below
 * is a reconstruction and the notes say exactly how far it can be trusted.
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

function dirExists(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Memory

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

/** Which end of an oversized transcript the bounded read keeps. */
type TranscriptCut = "head" | "tail";

/**
 * Read a JSONL transcript, bounded to TRANSCRIPT_MAX_BYTES.
 *
 * A file that fits is read whole. One that does not is cut at `head` (a
 * workflow agent's task definition is at the top) or `tail` (a session
 * transcript's recent conversation is what its reader wants), always on a
 * line boundary; `omitted` carries the byte count left out so the caller can
 * say so rather than show a silently shortened conversation.
 */
function readTranscriptBounded(
  file: string,
  cut: TranscriptCut,
): { raw: string; omitted: number } | null {
  let size: number;
  try {
    size = fs.statSync(file).size;
  } catch {
    return null;
  }
  if (size <= TRANSCRIPT_MAX_BYTES) {
    try {
      return { raw: fs.readFileSync(file, "utf8"), omitted: 0 };
    } catch {
      return null;
    }
  }
  const from = cut === "head" ? 0 : size - TRANSCRIPT_MAX_BYTES;
  let raw: string;
  try {
    const fd = fs.openSync(file, "r");
    try {
      // One byte before the window, so a cut that lands mid-line has that
      // line's start available to find and drop.
      const buf = Buffer.alloc(TRANSCRIPT_MAX_BYTES + 1);
      fs.readSync(fd, buf, 0, buf.length, cut === "head" ? 0 : from - 1);
      raw = buf.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  if (cut === "head") {
    // Drop the partial last line a mid-line cut can end on.
    raw = raw.slice(0, raw.lastIndexOf("\n") + 1);
  } else {
    const nl = raw.indexOf("\n");
    raw = nl >= 0 ? raw.slice(nl + 1) : "";
  }
  return { raw, omitted: size - TRANSCRIPT_MAX_BYTES };
}

interface ParsedRecords {
  blocks: TranscriptBlock[];
  toolCounts: { name: string; count: number }[];
  startedAt?: number;
  endedAt?: number;
}

/**
 * Turn transcript JSONL into renderable blocks.
 *
 * One record loop shared by workflow agent transcripts and session
 * transcripts — both are JSONL where each line carries `message.role` and a
 * content array, so the same loop renders both. A line that fails to parse is
 * skipped, not fatal: a transcript still being written has a partial last
 * line.
 *
 * Two filters keep a session transcript honest to what the official renderer
 * shows in the main flow: `isSidechain` records are the session's own Task
 * subagents, which write transcripts of their own, and `isMeta` records are
 * harness lines, not conversation.
 */
function parseTranscriptRecords(
  raw: string,
  opts?: { skipSidechain?: boolean },
): ParsedRecords {
  const blocks: TranscriptBlock[] = [];
  const tools = new Map<string, number>();
  let startedAt: number | undefined;
  let endedAt: number | undefined;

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
    if (opts?.skipSidechain && d.isSidechain === true) {
      continue;
    }
    if (d.isMeta === true) {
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

  return {
    blocks,
    toolCounts: [...tools.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count),
    startedAt,
    endedAt,
  };
}

/**
 * Read one workflow agent's transcript as renderable blocks.
 *
 * Bounded at the head, not a tail: a panel has room for the run, and the point
 * of it is the parts a summary cannot carry (the prompt, each tool call, the
 * final structured result). `api-request*` records are dropped by the role
 * filter — they repeat the whole prompt on every turn and would triple the
 * output.
 */
export function readAgentTranscript(
  transcriptDir: string,
  agentId: string,
): AgentTranscript | null {
  const file = path.join(transcriptDir, `agent-${agentId}.jsonl`);
  const read = readTranscriptBounded(file, "head");
  if (read === null) {
    return null;
  }
  const parsed = parseTranscriptRecords(read.raw);

  // `label`/`phase` come from the sibling meta file, when it is there.
  let label: string | undefined;
  let phase: string | undefined;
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
    startedAt: parsed.startedAt,
    endedAt: parsed.endedAt,
    blocks: parsed.blocks,
    toolCounts: parsed.toolCounts,
  };
}

/**
 * A session transcript's block cap, on top of the byte cap.
 *
 * A long session parses to thousands of blocks, and the fallback panel builds
 * one DOM node per block — past a few thousand the tab spends seconds
 * laying out text the reader would have to scroll for minutes to reach. The
 * cap keeps the RECENT part, like the byte cap does, and the dropped count is
 * said in the note, not silent.
 */
const SESSION_MAX_BLOCKS = 4000;

/**
 * Read one MAIN session transcript as renderable blocks — the local fallback
 * when the official Claude Code panel cannot be opened.
 *
 * Same record shape as a subagent transcript, so the same loop renders it, but
 * cut at the TAIL: a session transcript can outgrow the byte cap many times
 * over, and the reader who fell back to this panel wants the recent
 * conversation.
 */
export function readSessionTranscript(transcriptPath: string): AgentTranscript | null {
  const read = readTranscriptBounded(transcriptPath, "tail");
  if (read === null) {
    return null;
  }
  const parsed = parseTranscriptRecords(read.raw, { skipSidechain: true });
  let blocks = parsed.blocks;
  const dropped = Math.max(0, blocks.length - SESSION_MAX_BLOCKS);
  if (dropped > 0) {
    blocks = blocks.slice(dropped);
  }
  if (dropped > 0 || read.omitted > 0) {
    const parts: string[] = [];
    if (dropped > 0) {
      parts.push(`${dropped} earlier messages`);
    }
    if (read.omitted > 0) {
      parts.push(
        `${Math.max(1, Math.round(read.omitted / (1024 * 1024)))} MB of older transcript`,
      );
    }
    blocks.unshift({
      kind: "note",
      text: `Earlier history omitted (${parts.join(" and ")}); showing the most recent part.`,
    });
  }
  return {
    agentId: path.basename(transcriptPath, ".jsonl"),
    startedAt: parsed.startedAt,
    endedAt: parsed.endedAt,
    blocks,
    toolCounts: parsed.toolCounts,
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
