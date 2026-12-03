import * as fs from "fs";
import * as os from "os";
import * as path from "path";

// A read-only ledger over one Claude Code session transcript, modelled on the
// trajectory view of cc-haha: one compact row per event (user prompt, injected
// context, model response, tool call, compaction boundary), grouped into turns.
//
// The reader is bounded on purpose. A poll reads only the bytes appended since
// the last read, nothing is retained beyond the newest ROW_CAP rows, and every
// string kept on a row is capped at preview length. Full bodies are never
// held; the panel asks for one row's byte range when it is opened.

export type RowKind = "user" | "context" | "assistant" | "tool" | "compact";

export interface LedgerRow {
  kind: RowKind;
  /** 1-based turn number; 0 for rows before the first real prompt. */
  turn: number;
  ts?: string;
  /** Single-line preview: prompt, context label, response text or tool args. */
  text: string;
  /** Tool result preview, when the result has arrived. */
  result?: string;
  error?: boolean;
  /** Tool call whose result has not arrived (yet). */
  running?: boolean;
  /** Assistant: approximate stream duration; tool: call-to-result duration. */
  durMs?: number;
  model?: string;
  inTok?: number;
  outTok?: number;
  cacheRead?: number;
  cacheWrite?: number;
  /** "(tool calls only)" responses carry no text. */
  toolCallsOnly?: boolean;
  toolName?: string;
  /** Byte range of the record in the transcript, for detail fetches. */
  byteStart: number;
  byteEnd: number;
}

export interface LedgerTotals {
  calls: number;
  turns: number;
  tools: number;
  toolErrors: number;
  compactions: number;
  inTokens: number;
  outTokens: number;
  cacheRead: number;
  cacheWrite: number;
  startTs?: string;
  endTs?: string;
}

export interface LedgerSnapshot {
  sessionId?: string;
  rows: LedgerRow[];
  totalRows: number;
  /** True when rows older than the cap were dropped from the front. */
  truncated: boolean;
  totals: LedgerTotals;
  sizeBytes: number;
}

/** Incremental update between polls: appended rows, or a full rebuild. */
export interface LedgerDelta {
  reset: boolean;
  /** Index into the snapshot's row order the client already holds. */
  from?: number;
  rows: LedgerRow[];
  totals: LedgerTotals;
  sessionId?: string;
  sizeBytes: number;
  truncated: boolean;
}

export interface SessionSummary {
  id: string;
  file: string;
  mtime: number;
  size: number;
  /** First `summary` record, else the first human prompt, else the id head. */
  title: string;
  /**
   * Newest `timestamp` any record in the file carries, which is when the
   * conversation itself last moved. The file's mtime is not that: a resumed
   * old session and cost/title bookkeeping write the tail without a
   * timestamp, so files touched today can hold days-old conversations.
   */
  lastTs: number;
}

// ---- caps ------------------------------------------------------------------

/** Rows kept in memory; older rows are dropped from the front. */
export const ROW_CAP = 2000;
export const PREVIEW_CAP = 200;
/** Bytes read from a transcript's tail when hunting for its newest timestamp. */
const TAIL_CAP = 128 * 1024;
/** Longest detail body sent to the panel for one row. */
export const DETAIL_CAP = 256_000;
const ARG_CAP = 120;
/** A stream group older than this is treated as a new call (clock skew guard). */
const MERGE_WINDOW_MS = 10 * 60_000;

// ---- workspace sessions ----------------------------------------------------

export function claudeProjectsDir(): string {
  const cfg = process.env.CLAUDE_CONFIG_DIR;
  const base = cfg && cfg.trim() ? cfg.trim() : path.join(os.homedir(), ".claude");
  return path.join(base, "projects");
}

/**
 * `/Users/x/y` -> `-Users-x-y`: every non-alphanumeric character becomes a
 * dash, which is what the CLI spells. Same rule as the context-panel scanner;
 * replacing only `/` and `_` misses cwds with spaces.
 */
export function escapeCwd(cwd: string): string {
  const slug = cwd.replace(/[^a-zA-Z0-9]/g, "-");
  if (slug.length <= 200) {
    return slug;
  }
  let h = 0;
  for (let i = 0; i < cwd.length; i++) {
    h = (h * 31 + cwd.charCodeAt(i)) | 0;
  }
  return `${slug.slice(0, 200)}-${Math.abs(h).toString(36)}`;
}

export function projectDirFor(cwd: string): string {
  return path.join(claudeProjectsDir(), escapeCwd(cwd));
}

/** First summary, else first human prompt, read from the file head only. */
function peekTitle(file: string, id: string): string {
  let head: string;
  try {
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(64 * 1024);
      const read = fs.readSync(fd, buf, 0, buf.length, 0);
      head = buf.toString("utf8", 0, read);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return id.slice(0, 8);
  }
  for (const line of head.split("\n")) {
    if (!line.trim()) continue;
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o?.type === "summary" && typeof o.summary === "string" && o.summary) {
      return cut(o.summary, 80);
    }
    if (o?.type === "user" && isRealPrompt(o)) {
      const t = singleLine(textOfUser(o));
      if (t) return cut(t, 80);
    }
  }
  return id.slice(0, 8);
}

/**
 * The workspace's sessions, most recently active first.
 *
 * "Active" is the newest timestamp inside the transcript, not the file mtime:
 * resuming an old session and the cost/title bookkeeping rewrite the tail
 * (records with no timestamp), so several old transcripts can carry today's
 * mtime while holding nothing newer than days ago.
 */
export function listSessions(cwd: string, limit = 40): SessionSummary[] {
  const dir = projectDirFor(cwd);
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: SessionSummary[] = [];
  for (const name of names) {
    if (!name.endsWith(".jsonl")) continue;
    const file = path.join(dir, name);
    let st: fs.Stats;
    try {
      st = fs.statSync(file);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    const id = name.slice(0, -6);
    out.push({
      id,
      file,
      mtime: st.mtimeMs,
      size: st.size,
      title: "",
      lastTs: peekLastTs(file) ?? st.mtimeMs,
    });
  }
  out.sort((a, b) => b.lastTs - a.lastTs || b.mtime - a.mtime);
  const kept = out.slice(0, Math.max(1, limit));
  for (const s of kept) {
    s.title = peekTitle(s.file, s.id);
  }
  return kept;
}

/**
 * Newest `timestamp` in a transcript, from its tail only.
 *
 * Records are appended chronologically, so the last timestamped record is the
 * latest one; the 128 KiB window covers the untimestamped bookkeeping
 * (`cost-state`, `ai-title`, `last-prompt`) that a resume or a cost tick can
 * stack past the real end of a conversation. Null when the tail holds none.
 */
function peekLastTs(file: string): number | null {
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  const len = Math.min(st.size, TAIL_CAP);
  const start = st.size - len;
  let tail: string;
  try {
    const fd = fs.openSync(file, "r");
    try {
      const buf = Buffer.alloc(len);
      const read = fs.readSync(fd, buf, 0, len, start);
      tail = buf.toString("utf8", 0, read);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  const lines = tail.split("\n");
  // A tail read from mid-file starts inside a record; drop that first line.
  if (start > 0) lines.shift();
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line.trim()) continue;
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      // A torn last line (a write in flight) is skipped; earlier ones still count.
      continue;
    }
    if (typeof o?.timestamp === "string") {
      const ms = Date.parse(o.timestamp);
      if (Number.isFinite(ms)) return ms;
    }
  }
  return null;
}

// ---- the tab the user is looking at ----------------------------------------

/**
 * Subset of the official extension's session manager (captured as
 * `globalThis.__ccTplMgr` by the host patch) covering what a resolver needs.
 */
export interface ActiveSessionSource {
  /**
   * `sessionPanels: Map<sessionId, WebviewPanel>`; one entry per Claude editor
   * tab the manager has bound to a session.
   */
  sessionPanels: Map<string, unknown>;
  /**
   * Session id of the panel that most recently reported itself active. A
   * blank tab never reports one, so this can lag the tab actually in front.
   */
  activeSessionId?: unknown;
}

/** What the window says about the Claude tabs, joined to the manager's map. */
export interface OpenClaudeTabs {
  /** Claude editor tabs open in the window, as `tabGroups` counts them. */
  tabCount: number;
  /** Session ids of the manager's bound session panels. */
  ids: string[];
  /**
   * Session ids whose panel reports itself visible — i.e. the Claude tab in
   * front. Empty when none is on screen; more than one in a split view.
   */
  visibleIds: string[];
  /** True when the focused tab of the active group is a Claude webview. */
  activeIsClaudeTab: boolean;
  /**
   * True when the manager has a panel for every open Claude tab, so no tab
   * is unbound. A tab registers late (a brand-new one, or one still
   * restoring); until it does, no id here can name what is on screen.
   */
  exact: boolean;
  /** False when no session manager was captured (the host patch is absent). */
  known: boolean;
}

/**
 * Bridge the window's Claude tabs to session ids.
 *
 * `TabInputWebview` carries only a viewType, so the ids come from the
 * manager's `sessionPanels` map, whose values are the per-panel comms objects;
 * `isVisible()` reads the WebviewPanel's `visible` flag, which a tab switch
 * updates, making it the one signal that follows the tab in front without any
 * title matching. A plain WebviewPanel value (an older or future build) has
 * `visible` directly and is read the same way.
 */
export function openClaudeTabs(
  tabGroups: {
    all: ReadonlyArray<{
      isActive?: boolean;
      activeTab?: { input?: unknown };
      tabs: ReadonlyArray<{ input?: unknown }>;
    }>;
  },
  mgr: ActiveSessionSource | undefined,
): OpenClaudeTabs {
  let tabCount = 0;
  let activeIsClaudeTab = false;
  for (const group of tabGroups.all) {
    const active = group.isActive === true;
    for (const tab of group.tabs) {
      const input = tab.input as { viewType?: unknown } | undefined;
      const isClaude =
        typeof input?.viewType === "string" && input.viewType.includes("claudeVSCodePanel");
      if (isClaude) tabCount++;
      if (isClaude && active && group.activeTab === tab) activeIsClaudeTab = true;
    }
  }
  if (!mgr || !(mgr.sessionPanels instanceof Map)) {
    return { tabCount, ids: [], visibleIds: [], activeIsClaudeTab, exact: false, known: false };
  }
  const ids: string[] = [];
  const visibleIds: string[] = [];
  for (const [sid, panel] of mgr.sessionPanels) {
    ids.push(sid);
    if (panelVisible(panel)) visibleIds.push(sid);
  }
  return {
    tabCount,
    ids,
    visibleIds,
    activeIsClaudeTab,
    exact: tabCount > 0 && ids.length === tabCount,
    known: true,
  };
}

/** True when a `sessionPanels` value reports its panel visible. */
function panelVisible(panel: unknown): boolean {
  if (!panel || typeof panel !== "object") return false;
  const p = panel as { isVisible?: unknown; visible?: unknown };
  try {
    if (typeof p.isVisible === "function") return (p.isVisible as () => unknown)() === true;
  } catch {
    /* fall through to the plain field */
  }
  return p.visible === true;
}

/**
 * The session the Trajectory panel should open on.
 *
 * The panel's own `visible` flag names the tab in front exactly — that is
 * the first answer. Classic `activeSessionId` and a lone bound tab cover the
 * cases where nothing is visible (focus elsewhere, a split view). When the
 * focused tab is a Claude webview that has no session panel yet — a blank
 * new tab, or one whose binding the manager has not restored — the answer is
 * `null`: opening the newest transcript there would show a different
 * conversation as if it were the one on screen.
 */
export function pickActiveSession(
  sessions: SessionSummary[],
  tabs: OpenClaudeTabs,
  activeId: string | null,
): string | null {
  if (!sessions.length) return null;
  const has = (id: string | null | undefined): id is string =>
    !!id && sessions.some((s) => s.id === id);
  // No captured manager, or no Claude tab open at all: newest, as before.
  if (!tabs.known || !tabs.tabCount) return sessions[0].id;
  // The panel that reported itself visible is the tab in front. A visible
  // panel with no transcript here (a session opened in another workspace)
  // still names the conversation, so it answers even then — the caller shows
  // it as belonging elsewhere rather than substituting a different session.
  if (tabs.visibleIds.length === 1) return tabs.visibleIds[0];
  if (tabs.visibleIds.length > 1) {
    // A split view with several visible panels: the manager's active id picks
    // one, and only if that session has a transcript here.
    return has(activeId) ? activeId : null;
  }
  // Nothing visible. A Claude webview in front with no bound panel is a
  // blank tab: `activeSessionId` still names the panel from before the
  // switch, so trusting it would show a different conversation.
  if (tabs.activeIsClaudeTab) return null;
  if (has(activeId)) return activeId;
  if (tabs.exact && tabs.ids.length === 1 && has(tabs.ids[0])) return tabs.ids[0];
  return null;
}

// ---- projection ------------------------------------------------------------

export interface LedgerState {
  rows: LedgerRow[];
  totalRows: number;
  /** Rows dropped from the front by the cap; ordinal shifts reset the panel. */
  dropped: number;
  truncated: boolean;
  totals: LedgerTotals;
  sessionId?: string;
  turn: number;
  /** Subagent transcripts mark every record sidechain; the drill-down keeps them. */
  includeSidechain: boolean;
  /** tool_use_id -> row, so a later tool_result can complete it. */
  pendingTools: Map<string, LedgerRow>;
  /** Streamed assistant records share one requestRef; the last row per ref. */
  lastAsstRef: string | null;
  lastAsstRow: LedgerRow | null;
  /** Attachments repeat every prompt; only a change in content earns a row. */
  lastAttachment: Map<string, string>;
  prevTsMs: number | null;
}

export function createLedgerState(includeSidechain = false): LedgerState {
  return {
    rows: [],
    totalRows: 0,
    dropped: 0,
    truncated: false,
    totals: {
      calls: 0,
      turns: 0,
      tools: 0,
      toolErrors: 0,
      compactions: 0,
      inTokens: 0,
      outTokens: 0,
      cacheRead: 0,
      cacheWrite: 0,
    },
    turn: 0,
    includeSidechain,
    pendingTools: new Map(),
    lastAsstRef: null,
    lastAsstRow: null,
    lastAttachment: new Map(),
    prevTsMs: null,
  };
}

function blocksOf(o: any): any[] {
  const c = o && o.message && o.message.content;
  return Array.isArray(c) ? c : [];
}

function textOfBlocks(blocks: any[]): string {
  let out = "";
  for (const b of blocks) {
    if (b?.type === "text" && typeof b.text === "string") out += b.text;
  }
  return out;
}

function textOfUser(o: any): string {
  const c = o && o.message && o.message.content;
  if (typeof c === "string") return c;
  const parts: string[] = [];
  for (const b of blocksOf(o)) {
    if (b?.type === "text" && typeof b.text === "string") parts.push(b.text);
    else if (b?.type === "image") parts.push("[image]");
    else if (b?.type === "document") parts.push("[document]");
  }
  return parts.join("\n");
}

function singleLine(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function cut(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + "…" : s;
}

function tsMs(o: any): number | null {
  const ts = o?.timestamp;
  if (typeof ts !== "string") return null;
  const ms = Date.parse(ts);
  return Number.isFinite(ms) ? ms : null;
}

const INJECTION_RE = /^(<command-name>|<command-message>|<local-command-|\[Request interrupted|Caveat: |<task-notification|<system-reminder)/;

/**
 * A real user prompt: not a tool result, not harness-injected. Newer records
 * say `origin.kind === "human"`; older ones carry no origin, so a text-only
 * user record that does not start with a known injection marker stands in.
 * Subagent transcripts mark every record sidechain, so the drill-down passes
 * `allowSidechain`.
 */
function isRealPrompt(o: any, allowSidechain = false): boolean {
  if (o?.type !== "user") return false;
  if ((o.isSidechain && !allowSidechain) || o.isMeta || o.isCompactSummary || o.isVisibleInTranscriptOnly) return false;
  if (blocksOf(o).some((b) => b?.type === "tool_result")) return false;
  if (o.origin && o.origin.kind !== "human") return false;
  const t = textOfUser(o).trimStart();
  if (!t) return false;
  if (o.origin) return true;
  return !INJECTION_RE.test(t);
}

function contextText(o: any): string {
  const raw = textOfUser(o);
  const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(raw);
  if (name) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(raw);
    return singleLine(`${name[1].trim()} ${args ? args[1].trim() : ""}`);
  }
  const stripped = raw.replace(/<\/?(?:local-command-stdout|local-command-stderr|command-name|command-message|command-args)>/g, " ").trim();
  return singleLine(stripped || raw);
}

function toolArgPreview(input: any): string {
  if (!input || typeof input !== "object") return "";
  for (const k of ["file_path", "notebook_path", "path", "command", "pattern", "url", "query", "prompt", "description"]) {
    const v = input[k];
    if (typeof v === "string" && v) return cut(singleLine(v), ARG_CAP);
  }
  try {
    return cut(singleLine(JSON.stringify(input)), ARG_CAP);
  } catch {
    return "";
  }
}

function resultPreview(b: any): string {
  const c = b?.content ?? b;
  if (typeof c === "string") return cut(singleLine(c), PREVIEW_CAP);
  if (Array.isArray(c)) return cut(singleLine(textOfBlocks(c)), PREVIEW_CAP);
  return "";
}

function pushRow(st: LedgerState, row: LedgerRow): void {
  st.rows.push(row);
  st.totalRows++;
  if (st.rows.length > ROW_CAP) {
    st.rows.shift();
    st.dropped++;
    st.truncated = true;
  }
  if (row.ts) {
    if (!st.totals.startTs) st.totals.startTs = row.ts;
    st.totals.endTs = row.ts;
  }
}

/** Apply one transcript record; unknown records are ignored. */
export function applyRecord(
  st: LedgerState,
  entry: Record<string, unknown>,
  byteStart: number,
  byteEnd: number,
): void {
  const o = entry as any;
  const type = typeof o?.type === "string" ? o.type : "";
  if (type === "user" || type === "assistant" || type === "attachment" || type === "system") {
    if (typeof o.sessionId === "string" && o.sessionId) st.sessionId = o.sessionId;
  }
  const ts = typeof o?.timestamp === "string" ? o.timestamp : undefined;
  const ms = tsMs(o);

  if (type === "user") {
    if ((o.isSidechain && !st.includeSidechain) || o.isCompactSummary || o.isVisibleInTranscriptOnly) return;
    const blocks = blocksOf(o);
    const results = blocks.filter((b) => b?.type === "tool_result");
    if (results.length) {
      for (const b of results) {
        const id = String(b?.tool_use_id ?? "");
        const pending = st.pendingTools.get(id);
        if (!pending) continue;
        st.pendingTools.delete(id);
        delete pending.running;
        pending.error = b?.is_error === true;
        pending.result = resultPreview(b);
        if (pending.error) st.totals.toolErrors++;
        const start = pending.ts ? Date.parse(pending.ts) : NaN;
        if (ms !== null && Number.isFinite(start) && ms >= start) pending.durMs = ms - start;
      }
      return;
    }
    if (o.isMeta) {
      pushRow(st, {
        kind: "context",
        turn: st.turn,
        ts,
        text: cut(contextText(o), PREVIEW_CAP) || "Context",
        byteStart,
        byteEnd,
      });
      return;
    }
    if (isRealPrompt(o, st.includeSidechain)) {
      st.turn++;
      st.totals.turns++;
      st.lastAsstRef = null;
      st.lastAsstRow = null;
      pushRow(st, {
        kind: "user",
        turn: st.turn,
        ts,
        text: cut(singleLine(textOfUser(o)), PREVIEW_CAP),
        byteStart,
        byteEnd,
      });
      return;
    }
    // Harness-injected user content: commands, reminders, notifications.
    const text = contextText(o);
    if (!text) return;
    pushRow(st, {
      kind: "context",
      turn: st.turn,
      ts,
      text: cut(text, PREVIEW_CAP),
      byteStart,
      byteEnd,
    });
    return;
  }

  if (type === "assistant") {
    if ((o.isSidechain && !st.includeSidechain) || o.isCompactSummary || o.isVisibleInTranscriptOnly) return;
    const blocks = blocksOf(o);
    if (!blocks.length) return;
    const msg = o.message ?? {};
    const usage = msg.usage ?? {};
    const ref =
      typeof o.requestRef === "string" && o.requestRef
        ? o.requestRef
        : typeof msg.id === "string" && msg.id
          ? msg.id
          : typeof o.uuid === "string"
            ? o.uuid
            : null;
    const prev = st.lastAsstRow;
    const mergeable =
      ref !== null &&
      st.lastAsstRef === ref &&
      prev !== null &&
      prev.kind === "assistant" &&
      ms !== null &&
      st.prevTsMs !== null &&
      ms - st.prevTsMs < MERGE_WINDOW_MS;
    if (mergeable && prev) {
      const text = textOfBlocks(blocks);
      if (text) {
        prev.text = cut(singleLine(prev.text ? `${prev.text} ${text}` : text), PREVIEW_CAP);
        prev.toolCallsOnly = false;
      }
      const outTok = num(usage.output_tokens);
      if (outTok !== undefined && outTok > (prev.outTok ?? 0)) {
        // Streaming chunks each carry cumulative usage; totals move by the
        // delta so the sum matches the responses' final usage.
        const inTok = num(usage.input_tokens);
        st.totals.inTokens += Math.max(0, (inTok ?? 0) - (prev.inTok ?? 0));
        st.totals.outTokens += outTok - (prev.outTok ?? 0);
        st.totals.cacheRead += Math.max(0, (num(usage.cache_read_input_tokens) ?? 0) - (prev.cacheRead ?? 0));
        st.totals.cacheWrite += Math.max(0, (num(usage.cache_creation_input_tokens) ?? 0) - (prev.cacheWrite ?? 0));
        prev.inTok = inTok;
        prev.outTok = outTok;
        prev.cacheRead = num(usage.cache_read_input_tokens);
        prev.cacheWrite = num(usage.cache_creation_input_tokens);
      }
      if (ms !== null && prev.ts) {
        const startMs = Date.parse(prev.ts);
        if (Number.isFinite(startMs) && ms >= startMs) prev.durMs = ms - startMs;
      }
      if (ts) st.totals.endTs = ts;
    } else {
      const text = singleLine(textOfBlocks(blocks));
      const toolUses = blocks.filter((b) => b?.type === "tool_use");
      const row: LedgerRow = {
        kind: "assistant",
        turn: st.turn,
        ts,
        text: cut(text, PREVIEW_CAP),
        toolCallsOnly: !text && toolUses.length > 0,
        model: typeof msg.model === "string" ? msg.model : undefined,
        inTok: num(usage.input_tokens),
        outTok: num(usage.output_tokens),
        cacheRead: num(usage.cache_read_input_tokens),
        cacheWrite: num(usage.cache_creation_input_tokens),
        byteStart,
        byteEnd,
      };
      pushRow(st, row);
      st.totals.calls++;
      st.totals.inTokens += row.inTok ?? 0;
      st.totals.outTokens += row.outTok ?? 0;
      st.totals.cacheRead += row.cacheRead ?? 0;
      st.totals.cacheWrite += row.cacheWrite ?? 0;
      st.lastAsstRef = ref;
      st.lastAsstRow = row;
    }
    for (const b of blocks) {
      if (b?.type !== "tool_use") continue;
      st.totals.tools++;
      const row: LedgerRow = {
        kind: "tool",
        turn: st.turn,
        ts,
        text: toolArgPreview(b.input),
        running: true,
        toolName: typeof b.name === "string" ? b.name : "tool",
        byteStart,
        byteEnd,
      };
      pushRow(st, row);
      if (b.id !== undefined) st.pendingTools.set(String(b.id), row);
    }
    st.prevTsMs = ms;
    return;
  }

  if (type === "attachment") {
    const kind = typeof o.attachment?.type === "string" ? o.attachment.type : "context";
    const rendered = Array.isArray(o.rendered)
      ? singleLine(o.rendered.map((r: any) => (typeof r?.content === "string" ? r.content : "")).join(" "))
      : "";
    const sig = `${kind}:${rendered.slice(0, 120)}`;
    const prev = st.lastAttachment.get(kind);
    if (prev === sig) return;
    st.lastAttachment.set(kind, sig);
    const label = kind === "environment" ? "Environment" : kind === "model" ? "Model context" : `Context (${kind})`;
    pushRow(st, {
      kind: "context",
      turn: st.turn,
      ts,
      text: prev ? `${label} updated` : label,
      byteStart,
      byteEnd,
    });
    return;
  }

  if (type === "system") {
    if (o.subtype === "compact_boundary") {
      st.totals.compactions++;
      st.lastAsstRef = null;
      st.lastAsstRow = null;
      pushRow(st, {
        kind: "compact",
        turn: st.turn,
        ts,
        text: typeof o.title === "string" && o.title ? cut(singleLine(o.title), PREVIEW_CAP) : "Context compacted",
        byteStart,
        byteEnd,
      });
    }
    return;
  }
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
}

export function snapshotOf(st: LedgerState, sizeBytes: number): LedgerSnapshot {
  return {
    sessionId: st.sessionId,
    rows: st.rows.slice(),
    totalRows: st.totalRows,
    truncated: st.truncated,
    totals: { ...st.totals },
    sizeBytes,
  };
}

// ---- file reader -----------------------------------------------------------

/**
 * Streaming reader over one transcript. `load()` scans the whole file once;
 * `poll()` reads only the appended bytes. A file that shrank (rewritten,
 * rotated) makes the next poll answer a full reset. Rows dropped by the cap
 * also answer a full reset, because ordinals shift.
 */
export class SessionLedger {
  private st: LedgerState;
  private offset = 0;
  private remainder = "";

  constructor(
    private readonly file: string,
    includeSidechain = false,
  ) {
    this.st = createLedgerState(includeSidechain);
  }

  async load(): Promise<LedgerSnapshot> {
    this.st = createLedgerState(this.st.includeSidechain);
    this.offset = 0;
    this.remainder = "";
    const size = await this.readFrom(0);
    return snapshotOf(this.st, size);
  }

  /** Null when nothing was appended. */
  async poll(): Promise<LedgerDelta | null> {
    let size: number;
    try {
      size = (await fs.promises.stat(this.file)).size;
    } catch {
      return null;
    }
    if (size === this.offset) return null;
    if (size < this.offset) {
      const snap = await this.load();
      return {
        reset: true,
        rows: snap.rows,
        totals: snap.totals,
        sessionId: snap.sessionId,
        sizeBytes: snap.sizeBytes,
        truncated: snap.truncated,
      };
    }
    const rowsBefore = this.st.rows.length;
    const droppedBefore = this.st.dropped;
    await this.readFrom(this.offset);
    if (this.st.dropped !== droppedBefore) {
      const snap = snapshotOf(this.st, size);
      return {
        reset: true,
        rows: snap.rows,
        totals: snap.totals,
        sessionId: snap.sessionId,
        sizeBytes: snap.sizeBytes,
        truncated: snap.truncated,
      };
    }
    return {
      reset: false,
      from: rowsBefore,
      rows: this.st.rows.slice(rowsBefore),
      totals: { ...this.st.totals },
      sessionId: this.st.sessionId,
      sizeBytes: size,
      truncated: this.st.truncated,
    };
  }

  private async readFrom(start: number): Promise<number> {
    let handle: fs.promises.FileHandle;
    try {
      handle = await fs.promises.open(this.file, "r");
    } catch {
      return 0;
    }
    try {
      const size = (await handle.stat()).size;
      const buffer = Buffer.alloc(256 * 1024);
      let pos = start;
      let carry = this.remainder;
      let carryStart = start - Buffer.byteLength(carry, "utf8");
      while (pos < size) {
        const want = Math.min(buffer.length, size - pos);
        const { bytesRead } = await handle.read(buffer, 0, want, pos);
        if (!bytesRead) break;
        const chunk = buffer.toString("utf8", 0, bytesRead);
        pos += bytesRead;
        let lineStart = 0;
        for (let i = 0; i < chunk.length; i++) {
          if (chunk.charCodeAt(i) !== 10) continue;
          const raw = chunk.slice(lineStart, i);
          const end = carryStart + Buffer.byteLength(carry, "utf8") + Buffer.byteLength(raw, "utf8") + 1;
          this.absorbLine(carry + raw, carryStart, end);
          carry = "";
          carryStart = end;
          lineStart = i + 1;
        }
        carry += chunk.slice(lineStart);
      }
      this.offset = pos;
      this.remainder = carry;
      return size;
    } finally {
      await handle.close();
    }
  }

  /** One complete line (no newline) with its byte range. */
  private absorbLine(line: string, byteStart: number, byteEnd: number): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return;
    }
    applyRecord(this.st, parsed, byteStart, Math.max(byteEnd, byteStart + 1));
  }
}

// ---- subagent transcripts --------------------------------------------------

/** One Task subagent's transcript beside a session file. */
export interface SubagentRun {
  id: string;
  file: string;
  /** Timestamp of the first record — the moment the task was issued. */
  ts?: string;
  /** The Task prompt's head, as the label. */
  title: string;
  size: number;
  mtime: number;
}

/**
 * List `<sessionDir>/subagents/agent-*.jsonl`, newest first, each labelled by
 * the first user record (the Task prompt). Bounded: only the head of each
 * file is read. Agent transcripts mark every record sidechain, so a drill-in
 * reads them with `includeSidechain`.
 */
export function listSubagents(sessionFile: string, limit = 30): SubagentRun[] {
  const sessionId = path.basename(sessionFile, ".jsonl");
  const dir = path.join(path.dirname(sessionFile), sessionId, "subagents");
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: SubagentRun[] = [];
  for (const name of names) {
    if (!name.startsWith("agent-") || !name.endsWith(".jsonl")) continue;
    const file = path.join(dir, name);
    let st: fs.Stats;
    try {
      st = fs.statSync(file);
    } catch {
      continue;
    }
    if (!st.isFile()) continue;
    const id = name.slice(6, -6);
    const run: SubagentRun = { id, file, title: "", size: st.size, mtime: st.mtimeMs };
    // Head read: the Task prompt is the first user record.
    try {
      const fd = fs.openSync(file, "r");
      try {
        const buf = Buffer.alloc(32 * 1024);
        const read = fs.readSync(fd, buf, 0, buf.length, 0);
        for (const line of buf.toString("utf8", 0, read).split("\n")) {
          if (!line.trim()) continue;
          let o: any;
          try {
            o = JSON.parse(line);
          } catch {
            continue;
          }
          if (run.ts === undefined && typeof o.timestamp === "string") run.ts = o.timestamp;
          if (o?.type === "user" && !run.title) {
            const c = o.message?.content;
            const t = typeof c === "string" ? c : textOfBlocks(Array.isArray(c) ? c : []);
            const clean = singleLine(t);
            if (clean && !clean.startsWith("<system-reminder")) {
              run.title = cut(clean, 80);
              break;
            }
          }
        }
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      continue;
    }
    out.push(run);
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out.slice(0, Math.max(1, limit));
}

/**
 * The subagent runs plausibly spawned by one tool call: runs that started
 * within the window after the call's timestamp. Window keeps the match honest
 * without needing the next row's timestamp.
 */
export function subagentsForCall(runs: SubagentRun[], callTs: string | undefined): SubagentRun[] {
  if (!callTs) return [];
  const callMs = Date.parse(callTs);
  if (!Number.isFinite(callMs)) return [];
  const from = callMs - 5000;
  const to = callMs + 15 * 60_000;
  return runs.filter((r) => {
    if (r.ts === undefined) return false;
    const ms = Date.parse(r.ts);
    return Number.isFinite(ms) && ms >= from && ms <= to;
  });
}

// ---- detail ----------------------------------------------------------------

/**
 * One row's body, read straight from the record's byte range and split the
 * way the detail tabs consume it: overview meta, the text preview (with the
 * assistant's thinking beside it), a tool call's input and its result, and
 * the raw record. Nothing is cached: a detail view is opened rarely, and the
 * record may have grown since the ledger row was cut.
 */
export interface RowDetail {
  /** Model / stop reason for a response record. */
  model?: string;
  stopReason?: string;
  /** The response text, prompt text or injected-context body. */
  preview?: string;
  /** Assistant thinking, shown collapsed above the preview. */
  thinking?: string;
  /** Assistant tool calls, rendered as chips that jump to their rows. */
  toolUses?: Array<{ id: string; name: string }>;
  /** Tool arguments, pretty-printed. */
  toolInput?: string;
  /** The tool's result text, spliced in from the later result record. */
  toolResult?: string;
  /** The body was capped (oversized record), so tabs show a notice. */
  truncated: boolean;
  raw: string;
}

const RAW_CAP = 128_000;
const TEXT_CAP = DETAIL_CAP;
const RESULT_CAP = DETAIL_CAP / 2;

export async function readRowDetail(file: string, byteStart: number, byteEnd: number): Promise<RowDetail> {
  let text = "";
  try {
    const handle = await fs.promises.open(file, "r");
    try {
      const len = Math.min(Math.max(1, byteEnd - byteStart), DETAIL_CAP * 4);
      const buf = Buffer.alloc(len);
      await handle.read(buf, 0, len, byteStart);
      text = buf.toString("utf8").replace(/\0+$/, "");
    } finally {
      await handle.close();
    }
  } catch (e) {
    const failed = `Could not read the record: ${(e as Error).message}`;
    return { truncated: false, raw: failed };
  }
  const line = text.split("\n").find((l) => l.trim()) ?? "";
  let o: any;
  try {
    o = JSON.parse(line.trim());
  } catch {
    return { truncated: true, raw: cut(text, RAW_CAP) };
  }
  let raw: string;
  try {
    raw = cut(JSON.stringify(o, null, 2), RAW_CAP);
  } catch {
    raw = cut(line, RAW_CAP);
  }
  const truncated = raw.length < JSON.stringify(o, null, 2).length || byteEnd - byteStart > DETAIL_CAP * 4;

  const msg = o?.message ?? {};
  const detail: RowDetail = { truncated, raw };
  if (typeof msg.model === "string" && msg.model) detail.model = msg.model;
  if (typeof msg.stop_reason === "string" && msg.stop_reason) detail.stopReason = msg.stop_reason;

  const content = msg.content;
  if (Array.isArray(content)) {
    const texts: string[] = [];
    const thinks: string[] = [];
    const uses: Array<{ id: string; name: string }> = [];
    const results: string[] = [];
    let toolUseId = "";
    for (const b of content) {
      if (b?.type === "text" && typeof b.text === "string") {
        texts.push(b.text);
      } else if (b?.type === "thinking" && typeof b.thinking === "string") {
        thinks.push(b.thinking);
      } else if (b?.type === "tool_use") {
        if (!toolUseId) toolUseId = String(b.id ?? "");
        uses.push({ id: String(b.id ?? ""), name: String(b.name ?? "tool") });
        if (detail.toolInput === undefined) {
          try {
            detail.toolInput = JSON.stringify(b.input, null, 2);
          } catch {
            detail.toolInput = String(b.input);
          }
        }
      } else if (b?.type === "tool_result") {
        const c = typeof b.content === "string" ? b.content : Array.isArray(b.content) ? textOfBlocks(b.content) : "";
        results.push(c || (b.is_error ? "(error)" : "(empty result)"));
      }
    }
    if (texts.length) detail.preview = cut(texts.join("\n\n"), TEXT_CAP);
    if (thinks.length) detail.thinking = cut(thinks.join("\n\n"), TEXT_CAP);
    if (uses.length) detail.toolUses = uses;
    // A tool row's record holds only the call; its result lives in a later
    // user record. Walk forward, bounded, and splice it in.
    if (toolUseId && !results.length) {
      const result = await findToolResult(file, toolUseId, byteEnd);
      if (result) {
        detail.toolResult = result;
        detail.truncated = detail.truncated || result.length >= RESULT_CAP;
      }
    } else if (results.length) {
      detail.toolResult = cut(results.join("\n\n"), RESULT_CAP);
    }
  } else if (typeof content === "string") {
    detail.preview = cut(content, TEXT_CAP);
  } else if (Array.isArray(o?.rendered)) {
    detail.preview = cut(
      o.rendered.map((r: any) => (typeof r?.content === "string" ? r.content : "")).join("\n"),
      TEXT_CAP,
    );
  } else if (typeof o?.summary === "string") {
    detail.preview = o.summary;
  }
  return detail;
}

/** Bounded forward scan for one tool_use_id's result record. */
async function findToolResult(file: string, toolUseId: string, fromByte: number): Promise<string> {
  if (!toolUseId) return "";
  const handle = await fs.promises.open(file, "r");
  try {
    const size = (await handle.stat()).size;
    const len = Math.min(size - fromByte, 2 * 1024 * 1024);
    if (len <= 0) return "";
    const buf = Buffer.alloc(len);
    await handle.read(buf, 0, len, fromByte);
    for (const l of buf.toString("utf8").split("\n")) {
      if (!l.trim() || !l.includes(toolUseId)) continue;
      let o: any;
      try {
        o = JSON.parse(l.trim());
      } catch {
        continue;
      }
      for (const b of blocksOf(o)) {
        if (b?.type === "tool_result" && String(b.tool_use_id) === toolUseId) {
          const c = typeof b.content === "string" ? b.content : Array.isArray(b.content) ? textOfBlocks(b.content) : "";
          return cut(c || (b.is_error ? "(error)" : "(empty result)"), DETAIL_CAP / 2);
        }
      }
    }
    return "";
  } catch {
    return "";
  } finally {
    await handle.close();
  }
}
