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

/**
 * One rendered block of an agent transcript, for the detail panel.
 *
 * Every block carries a `key` that is stable across rebuilds: message id (or
 * tool-use id) for records that stream, a byte-position-derived id for ones
 * that do not. The live reader dedupes and patches by it.
 */
export type TranscriptBlock =
  | { kind: "text"; role: "user" | "assistant"; text: string; at?: number; key: string }
  | {
      kind: "tool";
      name: string;
      summary: string;
      at?: number;
      /** The tool_use id — a tool_result attaches back to it. */
      key: string;
      /** "running" until a tool_result names this id. */
      status: "running" | "ok" | "error";
      /** The paired result text, capped; absent while running. */
      result?: string;
      resultTruncated?: boolean;
      resultLines?: number;
      /** A path the tool named, which the webview can open in an editor. */
      file?: string;
      /** Line counts for Edit/Write, for the +N −M badge. */
      diff?: { added: number; removed: number };
      /**
       * The change itself as unified-diff rows (removed then added), for the
       * rendered diff view. Present only when the change is small enough to
       * be worth sending; the counts above stay full either way.
       */
      diffLines?: { t: "+" | "-"; s: string }[];
      endedAt?: number;
    }
  | { kind: "thinking"; text: string; at?: number; key: string }
  | { kind: "note"; text: string; at?: number; key: string };

export interface AgentTranscript {
  agentId: string;
  /** The `agent-*.meta.json` description, when the file is present. */
  label?: string;
  phase?: string;
  /** Wall-clock duration across the transcript, when timestamps allow it. */
  startedAt?: number;
  endedAt?: number;
  /**
   * True while the transcript is still being written: the file grew on the
   * last read, or some tool call has no result yet. Drives the panel's live
   * timer and pulse.
   */
  running: boolean;
  blocks: TranscriptBlock[];
  toolCounts: { name: string; count: number }[];
}

/** Long enough that no observed transcript is truncated; still bounded. */
const TRANSCRIPT_MAX_BYTES = 8 * 1024 * 1024;

/** A tool_result keeps this many characters in memory for the fold-out. */
const RESULT_MAX_CHARS = 4096;

/** Blocks kept in one model; older ones are replaced by a note block. */
const TRANSCRIPT_MAX_BLOCKS = 4000;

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
    case "NotebookEdit": {
      const extra: string[] = [];
      if (typeof input?.offset === "number") {
        extra.push("from line " + input.offset);
      }
      if (typeof input?.limit === "number") {
        extra.push(input.limit + " lines");
      }
      const base = shortText(pick("file_path", "path", "notebook_path"), 160);
      return extra.length ? base + " (" + extra.join(", ") + ")" : base;
    }
    case "Grep":
      return shortText([pick("pattern"), pick("path")].filter(Boolean).join(" in "), 160);
    case "Glob":
      return shortText(pick("pattern"), 160);
    case "Agent":
    case "Task":
      return shortText(pick("description", "subagent_type"), 160);
    case "WebFetch":
    case "WebSearch":
      return shortText(pick("url", "query"), 160);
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
      const s = pick("prompt", "query", "url", "description", "file_path");
      return shortText(s || JSON.stringify(input ?? {}), 160);
    }
  }
}

/** The first absolute path a tool's input names, if any — clickable later. */
function fileOfInput(input: any): { file?: string } {
  const p = input?.file_path ?? input?.path ?? input?.notebook_path;
  return typeof p === "string" && p.startsWith("/") ? { file: p } : {};
}

/** One rendered row of the diff view: removed then added, in file order. */
const DIFF_MAX_ROWS = 200;
/** Above this per-string size the change renders as a badge, not lines. */
const DIFF_STRING_MAX_CHARS = 8192;

/**
 * The Edit/Write change as a badge and, when small enough, as diff rows:
 * strip the common head and tail of old/new and the remains are what changed
 * (the same approach the chat-kit card takes for its ±N). A real LCS diff
 * would interleave better, but Edit patches one contiguous region in
 * practice, and stripped head/tail is exact for that — the common case buys
 * the simplicity.
 */
function diffCountOf(
  name: string,
  input: any,
): { diff?: { added: number; removed: number }; diffLines?: { t: "+" | "-"; s: string }[] } {
  if (name === "Edit") {
    const oldS = typeof input?.old_string === "string" ? input.old_string : "";
    const newS = typeof input?.new_string === "string" ? input.new_string : "";
    if (oldS.length > DIFF_STRING_MAX_CHARS || newS.length > DIFF_STRING_MAX_CHARS) {
      const o = oldS.split("\n").length;
      const n = newS.split("\n").length;
      return { diff: { added: n, removed: o } };
    }
    const o = oldS ? oldS.split("\n") : [];
    const n = newS ? newS.split("\n") : [];
    let head = 0;
    while (head < o.length && head < n.length && o[head] === n[head]) {
      head++;
    }
    let tail = 0;
    while (
      tail < o.length - head &&
      tail < n.length - head &&
      o[o.length - 1 - tail] === n[n.length - 1 - tail]
    ) {
      tail++;
    }
    const removed: string[] = o.slice(head, o.length - tail);
    const added: string[] = n.slice(head, n.length - tail);
    const diff = { added: added.length, removed: removed.length };
    if (removed.length + added.length > DIFF_MAX_ROWS) {
      return { diff };
    }
    return {
      diff,
      diffLines: [
        ...removed.map((s) => ({ t: "-" as const, s })),
        ...added.map((s) => ({ t: "+" as const, s })),
      ],
    };
  }
  if (name === "Write") {
    const content = typeof input?.content === "string" ? input.content : "";
    const added: string[] = content ? content.split("\n") : [];
    const diff = { added: added.length, removed: 0 };
    if (content.length > DIFF_STRING_MAX_CHARS || added.length > DIFF_MAX_ROWS) {
      return { diff };
    }
    return { diff, diffLines: added.map((s) => ({ t: "+" as const, s })) };
  }
  return {};
}

/** Cap a tool result for in-memory display; the fold-out unfolds to this. */
function capResult(text: string): { text: string; truncated: boolean; lines: number } {
  const lines = text.split("\n").length;
  if (text.length <= RESULT_MAX_CHARS) {
    return { text, truncated: false, lines };
  }
  return { text: text.slice(0, RESULT_MAX_CHARS), truncated: true, lines };
}

/**
 * True for records that never render, whatever their shape.
 *
 * Deliberately NOT `isSidechain`: inside a subagent's own file every record
 * carries that flag (it marks "not in the main flow"), so filtering on it
 * would empty the panel. Only the reader's caller decides whose transcript
 * this is, and agent files are always read whole.
 */
function isNoiseRecord(d: any): boolean {
  if (d?.type === "attachment" && d.attachment?.type === "instructions") {
    return true;
  }
  return false;
}

/**
 * A stable identity for one record, or null when it never renders.
 *
 * A streaming assistant message APPENDS ONE LINE PER CONTENT BLOCK, all
 * carrying the same message id — each record is a delta (verified against
 * live transcripts: no record ever repeats or extends a previous one), so
 * every line is kept and the BUILDER stitches them together per id. A
 * hypothetical cumulative writer is handled there too, by a prefix check.
 * User records do not stream, but some carry no uuid; those key on their
 * byte position, which is unique in an append-only file.
 */
function recordKey(d: any, at: number): string | null {
  if (isNoiseRecord(d)) {
    return null;
  }
  const m = d?.message;
  if (m?.role === "assistant") {
    return typeof m.id === "string" ? "a:" + m.id + ":" + at : null;
  }
  if (m?.role === "user") {
    return typeof d.uuid === "string" ? "u:" + d.uuid : "p:" + at;
  }
  return null;
}

/** One kept record, in first-appearance order. */
interface KeptRecord {
  key: string;
  record: any;
}

/**
 * Incremental reader over one transcript file.
 *
 * A poll costs one statSync plus the appended bytes; the block rebuild over
 * the deduped records happens only in `buildAgentTranscript`, which the
 * caller runs after `read()` and diffs against what it last sent. A file
 * that shrank (rewound, replaced) restarts from zero.
 */
export class AgentTranscriptReader {
  private offset = 0;
  private kept: KeptRecord[] = [];
  private indexByKey = new Map<string, number>();
  /** True when the next successful read must restart from zero. */
  private stale = true;
  /** True once one read has completed; before that "grew" is unknowable. */
  private primed = false;
  /**
   * True when the last read saw the file grow. Meaningless on the very first
   * read (every file "grows" from zero), so it stays false until primed — a
   * finished agent's panel must not flash its running pulse.
   */
  grew = false;

  constructor(private readonly file: string) {}

  private reset(): void {
    this.offset = 0;
    this.kept = [];
    this.indexByKey.clear();
    this.stale = false;
  }

  /** Read whatever appeared since the last poll. Cheap when nothing changed. */
  read(): void {
    let size: number;
    try {
      size = fs.statSync(this.file).size;
    } catch {
      this.stale = true;
      this.grew = false;
      return;
    }
    if (size < this.offset) {
      this.reset();
    }
    this.grew = this.primed && size > this.offset;
    if (size === this.offset && !this.stale) {
      return;
    }
    if (this.stale && size > TRANSCRIPT_MAX_BYTES) {
      // A runaway transcript: live views keep the TAIL, recent conversation
      // first. The window starts one byte early so a cut mid-line can be
      // found and dropped; absorb() is told the window's TRUE start.
      const from = size - TRANSCRIPT_MAX_BYTES;
      const window = this.readWindow(from - 1, TRANSCRIPT_MAX_BYTES + 1);
      this.reset();
      const nl = window.indexOf("\n");
      if (nl < 0) {
        return;
      }
      this.absorb(window.slice(nl + 1), from + nl);
      return;
    }
    const window = this.readWindow(this.offset, size - this.offset);
    this.absorb(window, this.offset);
  }

  private readWindow(position: number, length: number): string {
    if (length <= 0) {
      return "";
    }
    const fd = fs.openSync(this.file, "r");
    try {
      const buf = Buffer.alloc(length);
      const read = fs.readSync(fd, buf, 0, length, Math.max(0, position));
      return buf.toString("utf8", 0, read);
    } finally {
      fs.closeSync(fd);
    }
  }

  /** Ingest complete lines from `window`, which starts at byte `base`. */
  private absorb(window: string, base: number): void {
    const nl = window.lastIndexOf("\n");
    if (nl < 0) {
      return; // no complete line yet
    }
    const complete = window.slice(0, nl + 1);
    this.offset = base + Buffer.byteLength(complete, "utf8");
    this.stale = false;
    this.primed = true;
    let pos = base;
    for (const line of complete.split("\n")) {
      const lineStart = pos;
      pos += Buffer.byteLength(line + "\n", "utf8");
      if (!line.trim()) {
        continue;
      }
      let d: any;
      try {
        d = JSON.parse(line);
      } catch {
        continue;
      }
      const key = recordKey(d, lineStart);
      if (key === null) {
        continue;
      }
      const existing = this.indexByKey.get(key);
      if (existing !== undefined) {
        // Streaming rewrite: same key, fuller content — same slot.
        this.kept[existing] = { key, record: d };
      } else {
        this.indexByKey.set(key, this.kept.length);
        this.kept.push({ key, record: d });
      }
    }
  }

  get records(): KeptRecord[] {
    return this.kept;
  }
}

/**
 * Rebuild renderable blocks from deduped records.
 *
 * One pass in first-appearance order; tool_results attach to their tool_use
 * block by id, so a result and its call render as ONE card (the standalone
 * "result" rows the old parser emitted are gone). Whether the transcript is
 * still running is the caller's call — it also knows whether the file grew.
 */
function buildTranscriptBlocks(records: KeptRecord[]): {
  blocks: TranscriptBlock[];
  toolCounts: { name: string; count: number }[];
  startedAt?: number;
  endedAt?: number;
} {
  const blocks: TranscriptBlock[] = [];
  const toolIndexByKey = new Map<string, number>();
  const tools = new Map<string, number>();
  // Per streamed message: the serialized blocks already rendered (restated
  // blocks are skipped position-by-position against it), and the counters
  // behind their stable keys.
  const seenByMessage = new Map<string, string[]>();
  const blockCounterByMessage = new Map<string, { t: number; x: number; k: number }>();
  const seenThinking = new Set<string>();
  const seenText = new Set<string>();
  let startedAt: number | undefined;
  let endedAt: number | undefined;
  let counter = 0;

  const ts = (d: any): number | undefined => {
    const t = Date.parse(d?.timestamp);
    return Number.isFinite(t) ? t : undefined;
  };

  for (const { record: d } of records) {
    const at = ts(d);
    if (at) {
      if (startedAt === undefined || at < startedAt) {
        startedAt = at;
      }
      if (endedAt === undefined || at > endedAt) {
        endedAt = at;
      }
    }

    const m = d?.message;
    const role = m?.role;
    const content = m?.content;
    if (role === "assistant" && Array.isArray(content)) {
      const mid = String(m.id ?? "unknown");
      // One message streams across MANY records. Two writers exist in the
      // wild: a delta writer appends ONE new content block per record (every
      // observed transcript), and a cumulative writer re-states the blocks
      // accumulated so far plus the new ones. Walk each record against the
      // blocks already rendered for this id, position by position: a block
      // that matches the record's own position in the accumulated sequence
      // is a restatement (skip), anything else is new (render). This handles
      // both writers, and an exact duplicate record, without ever reordering.
      const serialized = seenByMessage.get(mid) ?? [];
      const counters = blockCounterByMessage.get(mid) ?? { t: 0, x: 0, k: 0 };
      let recordIndex = 0;
      for (const c of content) {
        if (!c || typeof c !== "object") {
          continue;
        }
        const sig = JSON.stringify(c);
        const restated = recordIndex < serialized.length && serialized[recordIndex] === sig;
        recordIndex++;
        if (restated) {
          continue;
        }
        serialized.push(sig);
        if (c.type === "thinking" && typeof c.thinking === "string" && c.thinking.trim()) {
          blocks.push({ kind: "thinking", text: c.thinking, at, key: mid + ":t" + counters.t++ });
        } else if (c.type === "text" && typeof c.text === "string" && c.text.trim()) {
          blocks.push({ kind: "text", role: "assistant", text: c.text, at, key: mid + ":x" + counters.x++ });
        } else if (c.type === "tool_use") {
          const name = String(c.name ?? "tool");
          tools.set(name, (tools.get(name) ?? 0) + 1);
          const id = typeof c.id === "string" && c.id ? c.id : mid + ":k" + counters.k++;
          if (!toolIndexByKey.has(id)) {
            const index =
              blocks.push({
                kind: "tool",
                name,
                summary: summarizeToolInput(name, c.input),
                at,
                key: id,
                status: "running",
                ...fileOfInput(c.input),
                ...diffCountOf(name, c.input),
              }) - 1;
            toolIndexByKey.set(id, index);
          }
        }
      }
      seenByMessage.set(mid, serialized);
      blockCounterByMessage.set(mid, counters);
    } else if (role === "assistant" && Array.isArray(content)) {
      // No message id: consolidation records some writers append when a
      // message completes, repeating blocks the stream already delivered
      // (verified: every block in them is a duplicate). Render only what is
      // genuinely new against the global registries, so a writer that means
      // them as real messages still comes through.
      for (const c of content) {
        if (!c || typeof c !== "object") {
          continue;
        }
        if (c.type === "thinking" && typeof c.thinking === "string" && c.thinking.trim()) {
          if (seenThinking.has(c.thinking)) {
            continue;
          }
          seenThinking.add(c.thinking);
          blocks.push({ kind: "thinking", text: c.thinking, at, key: "an:" + counter++ });
        } else if (c.type === "text" && typeof c.text === "string" && c.text.trim()) {
          if (seenText.has(c.text)) {
            continue;
          }
          seenText.add(c.text);
          blocks.push({ kind: "text", role: "assistant", text: c.text, at, key: "an:" + counter++ });
        } else if (c.type === "tool_use") {
          const id = typeof c.id === "string" && c.id ? c.id : "";
          if (!id || toolIndexByKey.has(id)) {
            continue;
          }
          const name = String(c.name ?? "tool");
          tools.set(name, (tools.get(name) ?? 0) + 1);
          const index =
            blocks.push({
              kind: "tool",
              name,
              summary: summarizeToolInput(name, c.input),
              at,
              key: id,
              status: "running",
              ...fileOfInput(c.input),
              ...diffCountOf(name, c.input),
            }) - 1;
          toolIndexByKey.set(id, index);
        }
      }
    } else if (role === "user" && Array.isArray(content)) {
      for (const c of content) {
        if (!c || typeof c !== "object") {
          continue;
        }
        if (c.type === "tool_result") {
          const id = typeof c.tool_use_id === "string" ? c.tool_use_id : "";
          const index = id ? toolIndexByKey.get(id) : undefined;
          const block = index === undefined ? undefined : blocks[index];
          if (!block || block.kind !== "tool" || block.status !== "running") {
            continue; // no visible call, or a duplicate result line
          }
          block.status = c.is_error === true ? "error" : "ok";
          const text = toolResultText(c.content);
          if (text.trim()) {
            const capped = capResult(text);
            block.result = capped.text;
            block.resultTruncated = capped.truncated || undefined;
            block.resultLines = capped.lines;
          } else {
            block.result = "";
          }
          block.endedAt = at;
        } else if (c.type === "text" && typeof c.text === "string" && c.text.trim()) {
          blocks.push({ kind: "text", role: "user", text: c.text, at, key: "ut" + counter++ });
        }
      }
    } else if (role === "user" && typeof content === "string" && content.trim()) {
      blocks.push({ kind: "text", role: "user", text: content, at, key: "u" + counter++ });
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
 * Assemble the full model from a reader's records, with the block cap: past
 * TRANSCRIPT_MAX_BLOCKS the oldest blocks give way to a note that says so —
 * a panel that appends live would otherwise grow without bound.
 */
export function buildAgentTranscript(
  reader: AgentTranscriptReader,
  base: { agentId: string; label?: string; phase?: string },
): AgentTranscript {
  const built = buildTranscriptBlocks(reader.records);
  let blocks = built.blocks;
  const running =
    reader.grew ||
    blocks.some((b) => b.kind === "tool" && b.status === "running");
  const dropped = Math.max(0, blocks.length - TRANSCRIPT_MAX_BLOCKS);
  if (dropped > 0) {
    blocks = blocks.slice(dropped);
    blocks.unshift({
      kind: "note",
      text: `${dropped} earlier blocks omitted — showing the most recent part.`,
      key: "cap",
    });
  }
  return {
    agentId: base.agentId,
    label: base.label,
    phase: base.phase,
    startedAt: built.startedAt,
    endedAt: built.endedAt,
    running,
    blocks,
    toolCounts: built.toolCounts,
  };
}

/**
 * `label`/`phase` come from the sibling meta file, when it is there.
 */
export function readTranscriptMeta(
  transcriptDir: string,
  agentId: string,
): { label?: string; phase?: string } {
  try {
    const meta = JSON.parse(
      fs.readFileSync(path.join(transcriptDir, `agent-${agentId}.meta.json`), "utf8"),
    );
    return {
      label: typeof meta?.description === "string" ? meta.description : undefined,
      phase: typeof meta?.workflowPhase === "string" ? meta.workflowPhase : undefined,
    };
  } catch {
    /* the meta file is optional */
    return {};
  }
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
