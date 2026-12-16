import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import type {
  CostBreakdown,
  DecodeEstimate,
  IngestedMessage,
  LastUsage,
  ParseState,
  SessionInfo,
  SubagentUsage,
  TimingStats,
  TokenBreakdown,
  UsageTotals,
} from "./types";
import { billingModel, estimateModelCost, normalizeModelId } from "./pricing";

/** Claude Code stores transcripts under ~/.claude/projects/<escaped cwd>. */
export function claudeHome(): string {
  return process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude");
}

/**
 * `/Users/x/y` -> `-Users-x-y`.
 *
 * The rule is every non-alphanumeric character becoming a dash (`[^a-zA-Z0-9]`),
 * which is what the CLI spells. Replacing only `/` and `_` leaves a space in a
 * cwd like `/Users/x/ai trading`, so the lookup misses a directory that exists
 * and the transcript is never found. Long paths get a `-<base36 hash>` suffix.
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

/** Locate the transcript for a session, searching every project dir. */
export function findTranscript(sessionId: string, cwd?: string): string | null {
  const root = path.join(claudeHome(), "projects");
  const direct = cwd ? path.join(root, escapeCwd(cwd), `${sessionId}.jsonl`) : null;
  if (direct && fileExists(direct)) {
    return direct;
  }
  // Fall back to scanning: a session may be recorded under a different cwd.
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(root);
  } catch {
    return null;
  }
  for (const d of dirs) {
    const p = path.join(root, d, `${sessionId}.jsonl`);
    if (fileExists(p)) {
      return p;
    }
  }
  return null;
}

/** Per-file title cache, invalidated by file identity (size + mtime). */
const titleCache = new Map<string, { size: number; mtimeMs: number; title: string | null }>();

/** How much of a transcript's tail to read while hunting for `ai-title`. */
const TITLE_SCAN_BYTES = 1 << 20;

/**
 * The CLI's generated title for a session, read straight from its transcript.
 *
 * Used where the incremental parser is not already running for that session
 * (picker labels, header fallbacks). It does NOT parse the transcript: the
 * `ai-title` record is appended near the live edge, so the last one is found by
 * reading the tail backwards, which keeps multi-megabyte histories untouched.
 * The cached entry is keyed by size + mtime, so reopening the picker is free.
 */
export function transcriptTitle(sessionId: string, cwd?: string): string | null {
  const file = findTranscript(sessionId, cwd);
  if (!file) {
    return null;
  }
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  const cached = titleCache.get(file);
  if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
    return cached.title;
  }
  let title: string | null = null;
  try {
    title = readTitleFromTail(file, st.size);
  } catch {
    title = null;
  }
  titleCache.set(file, { size: st.size, mtimeMs: st.mtimeMs, title });
  return title;
}

function readTitleFromTail(file: string, size: number): string | null {
  if (size === 0) {
    return null;
  }
  // The last `ai-title` is normally within a few hundred KB of EOF — titles are
  // regenerated as a conversation evolves — but a transcript that was compacted
  // or abandoned early can carry its title far behind. Widen the window when
  // the first pass finds nothing (4 MB is still one read), then fall back to
  // the head: a short session that never renamed keeps its only title there.
  for (const window of [TITLE_SCAN_BYTES, 4 * TITLE_SCAN_BYTES]) {
    const title = scanTailForTitle(file, size, Math.min(size, window));
    if (title) {
      return title;
    }
  }
  return scanHeadForTitle(file, size);
}

function scanHeadForTitle(file: string, size: number): string | null {
  const length = Math.min(size, TITLE_SCAN_BYTES);
  const buf = Buffer.alloc(length);
  const fd = fs.openSync(file, "r");
  try {
    fs.readSync(fd, buf, 0, length, 0);
  } finally {
    fs.closeSync(fd);
  }
  // Forward scan: of several titles in the head, the last is the newest. A
  // later rename would already have been found in the tail.
  let title: string | null = null;
  for (const line of buf.toString("utf8").split("\n")) {
    if (!line.includes('"ai-title"')) {
      continue;
    }
    try {
      const d = JSON.parse(line);
      if (d?.type === "ai-title" && typeof d.aiTitle === "string" && d.aiTitle.trim()) {
        title = d.aiTitle.trim();
      }
    } catch {
      // The window can end mid-line; skips only that one.
    }
  }
  return title;
}

function scanTailForTitle(file: string, size: number, length: number): string | null {
  const start = size - length;
  const buf = Buffer.alloc(length);
  const fd = fs.openSync(file, "r");
  try {
    fs.readSync(fd, buf, 0, length, start);
  } finally {
    fs.closeSync(fd);
  }
  const text = buf.toString("utf8");
  // Scan backwards: the CLI renames a session as the conversation evolves, so
  // the last record is the current title. Matching the quoted marker rather
  // than parsing every line keeps a 1 MB tail to a couple of indexOf passes.
  const marker = '"ai-title"';
  for (let at = text.lastIndexOf(marker); at >= 0; at = text.lastIndexOf(marker, at - 1)) {
    const lineStart = text.lastIndexOf("\n", at) + 1;
    const lineEnd = text.indexOf("\n", at);
    const line = text.slice(lineStart, lineEnd < 0 ? text.length : lineEnd);
    try {
      const d = JSON.parse(line);
      if (d?.type === "ai-title" && typeof d.aiTitle === "string" && d.aiTitle.trim()) {
        return d.aiTitle.trim();
      }
    } catch {
      // A partially-written last line or a tail that starts mid-record; the
      // next marker towards the head of the file is the best remaining answer.
    }
  }
  return null;
}

export interface SessionRecord {
  sessionId: string;
  cwd: string;
  status: string;
  name?: string;
  /**
   * How `name` came to be. `derived` is the CLI's own slug
   * (`<project>-<2 hex>`), not something a human would recognise as a title;
   * the panel must not print it in the header.
   */
  nameSource?: string;
  /**
   * True for a headless run: `claude -p`, or an SDK caller that records
   * `entrypoint: "sdk-cli"` in its transcript and live record.
   *
   * Such a run can be "busy" and the newest thing in the workspace, but it has
   * no editor tab behind it — it is a job the user launched, not the
   * conversation they are looking at — so it must never win the busy/live
   * fallbacks that follow the tab on screen. An interactive terminal `claude`
   * (`entrypoint: "cli"`) is a real conversation and stays followable.
   */
  headless?: boolean;
  updatedAt: number;
  /** OS pid of the running CLI, when the record names one. */
  pid?: number;
  /** The entrypoint kind, e.g. "interactive". */
  kind?: string;
}

/**
 * Read `~/.claude/sessions/*.json`, which lists live sessions with their
 * status. Used as the fallback when no Claude tab can be identified.
 */
export function readSessionRecords(): SessionRecord[] {
  const dir = path.join(claudeHome(), "sessions");
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const out: SessionRecord[] = [];
  for (const f of files) {
    if (!f.endsWith(".json")) {
      continue;
    }
    try {
      const d = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      if (typeof d?.sessionId === "string" && typeof d?.cwd === "string") {
        out.push({
          sessionId: d.sessionId,
          cwd: d.cwd,
          status: typeof d.status === "string" ? d.status : "unknown",
          name: typeof d.name === "string" ? d.name : undefined,
          nameSource: typeof d.nameSource === "string" ? d.nameSource : undefined,
          // `sdk-cli` is what `claude -p` and SDK callers record; these spawn
          // as child processes of a tab's session, so they can be busiest.
          headless: typeof d.entrypoint === "string" && d.entrypoint === "sdk-cli",
          updatedAt: typeof d.updatedAt === "number" ? d.updatedAt : 0,
          pid: typeof d.pid === "number" ? d.pid : undefined,
          kind: typeof d.kind === "string" ? d.kind : undefined,
        });
      }
    } catch {
      /* skip malformed */
    }
  }
  return out;
}

/** Sessions for one project, most recently updated first. */
export function sessionsForCwd(cwd: string): SessionRecord[] {
  return readSessionRecords()
    .filter((s) => normalizePath(s.cwd) === normalizePath(cwd))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * True when `pid` names a live process. A crashed CLI can leave a
 * `~/.claude/sessions/*.json` behind still claiming busy/idle; without this
 * check a dead session is treated as live and stale task files are shown as
 * an open list. Signal 0 probes without delivering anything.
 */
export function pidAlive(pid: number | undefined): boolean {
  if (!pid || !Number.isFinite(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function normalizePath(p: string): string {
  return path.resolve(p).replace(/\/+$/, "");
}

function emptyTotals(): UsageTotals {
  return {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheRead: 0,
    cacheCreation: 0,
    modelTimeMs: 0,
    modelTimeSamples: 0,
    cacheHitRate: 0,
    cacheHitSamples: 0,
    costByModel: {},
    requestsByModel: {},
    unpricedModels: [],
  };
}

function emptyTiming(): TimingStats {
  return {
    elapsedSec: 0,
    modelTimeSec: 0,
    toolTimeSec: 0,
    humanTimeSec: 0,
    idleSec: 0,
    tokensPerSec: 0,
    turnTokensPerSec: 0,
    decode: {
      rate: null,
      overheadSec: 0,
      samples: 0,
      promptTokens: 0,
      aggregateRate: 0,
      thinkingCoverage: 0,
      totalSec: 0,
      totalOut: 0,
      source: "none",
      latestRate: null,
      latestPromptTokens: 0,
      latestEndToEnd: false,
      latestSec: 0,
      latestDecodeSec: 0,
      windowRate: null,
      windowSamples: 0,
      windowEndToEnd: null,
      rateCeiling: null,
      rateCapped: false,
    },
    speedSamples: 0,
  };
}

export function newParseState(transcriptPath: string): ParseState {
  return {
    transcriptPath,
    byteOffset: 0,
    messages: new Map(),
    apiRequests: new Map(),
    modelDurations: new Map(),
    totals: emptyTotals(),
    last: null,
    timing: emptyTiming(),
    firstTs: null,
    lastTs: null,
    events: [],
    badLines: 0,
    totalLines: 0,
    speedSamples: [],
    messageTokens: 0,
    skillUses: new Map(),
    skillSizes: new Map(),
    skillDirs: new Map(),
    mcpUses: new Map(),
    mcpPayload: new Map(),
    skillCallIds: new Map(),
    mcpCallIds: new Map(),
    pendingBodies: [],
    countedToolUseIds: new Set(),
    aiTitle: null,
  };
}

/**
 * Infer the context window for a model id.
 *
 * An explicit `[1m]` suffix (or `1m-context` / `1000000`) marks the 1M beta and
 * always wins. Otherwise we look the family up: the current generation
 * (Opus 5/5.5, Sonnet 5/5.5, Haiku 5.5, Fable) has 1M as its native default
 * with no suffix, so assuming 200K for those would overstate usage by 5x and
 * trip the warning colours on a healthy session.
 *
 * Only a genuinely unknown model falls back to 200K, and that is flagged so the
 * footnote can say the window was assumed.
 */
const WINDOW_BY_FAMILY: Array<{ match: RegExp; size: number }> = [
  { match: /fable|mythos/i, size: 1_000_000 },
  { match: /opus-?5|opus-?4[.-][678]/i, size: 1_000_000 },
  { match: /sonnet-?5|sonnet-?4[.-]6/i, size: 1_000_000 },
  { match: /haiku-?5/i, size: 1_000_000 },
  { match: /haiku-?4[.-]5/i, size: 200_000 },
  { match: /sonnet/i, size: 200_000 },
  { match: /opus/i, size: 200_000 },
];

export function windowForModel(model: string): { size: number; assumed: boolean } {
  const m = (model || "").toLowerCase();
  if (m.includes("[1m]") || m.includes("1m-context") || m.includes("1000000")) {
    return { size: 1_000_000, assumed: false };
  }
  for (const f of WINDOW_BY_FAMILY) {
    if (f.match.test(m)) {
      return { size: f.size, assumed: false };
    }
  }
  return { size: 200_000, assumed: true };
}

/**
 * Incrementally parse a transcript, updating `state` in place.
 *
 * Critical detail: Claude writes one assistant message multiple times as the
 * stream is redrawn. Those duplicates share `message.id` and carry identical
 * usage, but have different `uuid`. Counting them would inflate every total
 * (measured 2.8x on a real session), so we dedupe on `message.id`.
 */
export function parseIncremental(state: ParseState): void {
  let fd: number;
  try {
    fd = fs.openSync(state.transcriptPath, "r");
  } catch {
    return; // not created yet
  }
  try {
    const size = fs.fstatSync(fd).size;
    if (size < state.byteOffset) {
      // File was truncated/rotated (e.g. after compaction). Start over.
      state.byteOffset = 0;
      state.messages.clear();
      state.apiRequests.clear();
      state.modelDurations.clear();
      state.totals = emptyTotals();
      state.timing = emptyTiming();
      state.events = [];
      state.speedSamples = [];
      state.messageTokens = 0;
      state.firstTs = null;
      state.lastTs = null;
      state.last = null;
      state.totals.costByModel = {};
      state.totals.requestsByModel = {};
      state.totals.unpricedModels = [];
      // Parse-integrity counters must reset too, or an inflated totalLines
      // after compaction stops the "unreadable lines" warning from ever firing.
      state.badLines = 0;
      state.totalLines = 0;
      // The used-context figures are fold-only, so a compaction replay would
      // double them; start the maps over with the rest of the state.
      state.skillUses.clear();
      state.skillSizes.clear();
      state.skillDirs.clear();
      state.mcpUses.clear();
      state.mcpPayload.clear();
      state.skillCallIds.clear();
      state.mcpCallIds.clear();
      state.pendingBodies = [];
      state.countedToolUseIds.clear();
      state.aiTitle = null;
    }
    if (size === state.byteOffset) {
      return;
    }

    const chunk = Buffer.alloc(size - state.byteOffset);
    fs.readSync(fd, chunk, 0, chunk.length, state.byteOffset);
    state.byteOffset = size;

    // A final line may be partially written; hold it back until next pass.
    const text = chunk.toString("utf8");
    const lastNewline = text.lastIndexOf("\n");
    const complete = lastNewline >= 0 ? text.slice(0, lastNewline + 1) : "";
    const heldBack = complete.length;
    state.byteOffset -= Buffer.byteLength(text.slice(heldBack), "utf8");

    for (const line of complete.split("\n")) {
      if (!line.trim()) {
        continue;
      }
      state.totalLines++;
      let d: any;
      try {
        d = JSON.parse(line);
      } catch {
        state.badLines++;
        continue;
      }
      ingestRecord(state, d);
    }
    recomputeTiming(state);
  } finally {
    fs.closeSync(fd);
  }
}

function ingestRecord(state: ParseState, d: any): void {
  const ts = parseTs(d?.timestamp);
  if (ts !== null) {
    if (state.firstTs === null) {
      state.firstTs = ts;
    }
    state.lastTs = ts;
  }

  // The CLI's own generated session title. It is renamed as the conversation
  // evolves, so the last record wins; the panel header shows it in preference
  // to the derived slug in the live session record.
  if (d?.type === "ai-title") {
    const t = typeof d.aiTitle === "string" ? d.aiTitle.trim() : "";
    if (t) {
      state.aiTitle = t;
    }
    return;
  }

  // The API request record is written when the call is sent. Paired with the
  // message's final record, it gives a request boundary that does not depend
  // on which event happened to be written next — the old trigger-to-record
  // adjacency could pair a message with another request's tool result.
  if (d?.type === "api-request") {
    if (typeof d.id === "string" && ts !== null) {
      state.apiRequests.set(d.id, ts);
    }
    return;
  }

  if (d?.type !== "assistant") {
    if (d?.type === "user") {
      // A `user` record is one of two very different things, and telling them
      // apart is what makes the tool/human split work:
      //   - a tool_result the harness wrote back (machine, fast, tool time)
      //   - the human's next prompt (not tool time at all)
      // Counting both as "user" made every human pause look like a slow tool.
      // Task/background notifications are machine-written too: an async agent
      // returns its launch result immediately and the completion arrives as a
      // later notification, so treating that notice as "human" reported the
      // subagent's whole runtime as the user typing.
      const kind = isToolResult(d) || isMachineNotice(d) ? "tool" : "human";
      state.events.push({ ts: ts ?? 0, kind });
      state.messageTokens += contentTokens(d);
      ingestUserContent(state, d);
    }
    return;
  }

  // Tool calls are counted before the usage gate below: a streamed message is
  // redrawn with its tool_use block possibly present while the usage is still
  // zero (or the block may land in a later redraw), so the usage-based
  // first-sighting test is the wrong dedupe here — the block's own id is.
  countToolUses(state, d.message);

  const msg = d.message;
  const usage = msg?.usage;
  const mid = msg?.id;
  if (!usage || typeof mid !== "string") {
    return; // a message with no usage
  }

  // Both fields are also written on the zero-usage fragment, and that fragment
  // can be the only record carrying a thinking duration. Capture them before
  // the usage gate so the measurement does not depend on which redraw is last.
  const requestRef = typeof d.requestRef === "string" ? d.requestRef : null;
  const thinkingMs = num(d.thinkingDurationMs);
  if (thinkingMs > 0) {
    state.modelDurations.set(
      mid,
      Math.max(state.modelDurations.get(mid) ?? 0, thinkingMs),
    );
  }

  const input = num(usage.input_tokens);
  const output = num(usage.output_tokens);
  const cacheRead = num(usage.cache_read_input_tokens);
  const cacheCreation = num(usage.cache_creation_input_tokens);

  // A streaming message is first written as a thinking/text fragment whose
  // usage object is all zeros; the final record for the same id carries the
  // real (cumulative) usage. Counting the fragment and then deduping on the id
  // discarded the real numbers — measured 16 of 57 requests in one session —
  // and left `state.last` pointing at zeros, which read as "context 0".
  if (input === 0 && output === 0 && cacheRead === 0 && cacheCreation === 0) {
    return;
  }

  // Claude Code 2.1.32x+ opens the stream with a usage object that is not
  // zero: `input_tokens` set to the request's whole prompt, everything else
  // zero, and no `stop_reason`. These are placeholders, not measurements —
  // one session's fragments were the full cumulative prompt, so the live
  // Context bar jumped to a multiple of the real window (2.1.337 on a 1M
  // model read "970K / 1.0M" on a conversation that was actually ~290K).
  // Every real request carries `stop_reason` (its value may be null on a
  // interrupted stream, but the key is written), so an opener is exactly
  // "no stop_reason key and nothing but input tokens". A message that
  // produced tool calls can have ONLY these fragments in old transcripts;
  // skipping them loses the token figures of a request the API never
  // priced anyway, rather than inventing a context of millions.
  if (!("stop_reason" in msg) && output === 0 && cacheRead === 0 && cacheCreation === 0) {
    return;
  }

  const requestedModel = String(d.requestedModel ?? msg?.model ?? "unknown");
  const servedModel = typeof msg?.model === "string" ? msg.model : undefined;
  // Thinking time is a per-request measurement of decode speed — it is the one
  // interval the transcript times while the model is producing tokens. It is
  // sparse (only requests that reasoned carry it) but exact, and it lets a
  // short session report a real decode rate before enough requests exist to
  // fit one. Kept per message, outside the timing-specific maps.
  const thinkTok = num(usage.output_tokens_details?.thinking_tokens);
  // A router reports the alias it was asked for and the model that actually
  // ran. Bill the served model: pricing a DeepSeek turn at Claude rates is a
  // wrong number, not a conservative one.
  // Canonicalise so `x` and `x[1m]` cannot split one model across two cost
  // buckets; the bracket suffix is an alias marker, not a distinct model.
  const billedAs = normalizeModelId(billingModel(requestedModel, servedModel));
  // The arrow is only useful when a different model answered. A requested
  // alias and the served id that differ only by the `[1m]` window marker are
  // the same model; billingModel already compares them that way, so reuse its
  // answer instead of comparing the raw strings in the UI.
  const servedDiffers =
    servedModel !== undefined &&
    billedAs !== normalizeModelId(requestedModel);
  const denom = cacheRead + input + cacheCreation;
  const next = {
    inputTokens: input,
    outputTokens: output,
    cacheRead,
    cacheCreation,
    cacheRatio: denom > 0 ? cacheRead / denom : null,
    // The prompt this request had to process before its first token. Every
    // request re-reads the whole context, which is why warm requests carry it
    // as cache reads rather than uncached input.
    promptTokens: denom,
    thinkMs: thinkingMs,
    thinkTok,
    model: billedAs,
    cost: estimateModelCost(billedAs, { input, output, cacheRead, cacheCreation }),
  };

  const prev = state.messages.get(mid);
  if (!prev) {
    const entry: IngestedMessage = {
      inputTokens: 0,
      outputTokens: 0,
      cacheRead: 0,
      cacheCreation: 0,
      cacheRatio: null,
      promptTokens: 0,
      thinkMs: 0,
      thinkTok: 0,
      requestRef,
      lastTs: ts ?? 0,
      model: null,
      cost: null,
      eventIndex: state.events.length,
    };
    state.messages.set(mid, entry);
    state.totals.requests++;
    state.messageTokens += contentTokens(d);
    state.events.push({ ts: ts ?? 0, kind: "assistant", out: output, id: mid });
    applyUsage(state, entry, next);
  } else {
    // The same request redrawn with more complete usage: replace this message's
    // contribution instead of adding a second one. The event's timestamp is
    // moved to the final redraw, so the intervals that follow start at the end
    // of the stream rather than at an earlier fragment.
    if (requestRef) {
      prev.requestRef = requestRef;
    }
    if (ts !== null) {
      prev.lastTs = Math.max(prev.lastTs, ts);
      state.events[prev.eventIndex].ts = Math.max(
        state.events[prev.eventIndex].ts,
        ts,
      );
    }
    applyUsage(state, prev, next);
    state.events[prev.eventIndex].out = output;
  }

  // The context window belongs to the model the client asked for, not to the
  // router's backend id (which would fall back to an assumed 200K).
  const win = windowForModel(requestedModel);
  state.last = {
    inputTokens: next.inputTokens,
    cacheRead: next.cacheRead,
    cacheCreation: next.cacheCreation,
    outputTokens: next.outputTokens,
    model: requestedModel,
    servedModel: servedDiffers ? servedModel : undefined,
    windowSize: win.size,
    windowAssumed: win.assumed,
  };
}

type UsageUpdate = {
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheCreation: number;
  cacheRatio: number | null;
  promptTokens: number;
  thinkMs: number;
  thinkTok: number;
  model: string;
  cost: number | null;
};

/** Move a message's contribution to the totals from its old usage to `next`. */
function applyUsage(state: ParseState, entry: IngestedMessage, next: UsageUpdate): void {
  const t = state.totals;
  t.inputTokens += next.inputTokens - entry.inputTokens;
  t.outputTokens += next.outputTokens - entry.outputTokens;
  t.cacheRead += next.cacheRead - entry.cacheRead;
  t.cacheCreation += next.cacheCreation - entry.cacheCreation;

  // Per-request cache hit ratio, then averaged. Summing cache_read across
  // requests is meaningless: every request re-reads the whole growing cache.
  if (entry.cacheRatio !== null) {
    t.cacheHitRate -= entry.cacheRatio;
  }
  if (next.cacheRatio !== null) {
    t.cacheHitRate += next.cacheRatio;
  }
  if (entry.cacheRatio === null && next.cacheRatio !== null) {
    t.cacheHitSamples++;
  } else if (entry.cacheRatio !== null && next.cacheRatio === null) {
    t.cacheHitSamples = Math.max(0, t.cacheHitSamples - 1);
  }

  // Price this request at its own model's rate. A session that switches models
  // must not have its earlier requests repriced at the new rate, which is what
  // happened when the whole session was costed at `state.last.model`.
  //
  // A null cost means "not priced", not "free". Subtracting it and creating the
  // key anyway left a zero-valued ghost in `costByModel`, which made
  // costForState() return 0 and the UI print `$0` for a model it could not
  // price. Only touch the map when there is a real amount to remove.
  if (entry.model !== null) {
    if (entry.cost !== null) {
      const left = (t.costByModel[entry.model] ?? 0) - entry.cost;
      if (left > 1e-9) {
        t.costByModel[entry.model] = left;
      } else {
        delete t.costByModel[entry.model];
      }
    }
    const remaining = (t.requestsByModel[entry.model] ?? 0) - 1;
    if (remaining > 0) {
      t.requestsByModel[entry.model] = remaining;
    } else {
      delete t.requestsByModel[entry.model];
    }
  }
  t.requestsByModel[next.model] = (t.requestsByModel[next.model] ?? 0) + 1;
  if (next.cost === null) {
    if (!t.unpricedModels.includes(next.model)) {
      t.unpricedModels.push(next.model);
    }
  } else {
    t.costByModel[next.model] = (t.costByModel[next.model] ?? 0) + next.cost;
    // Priceability is a property of the model, so a priced redraw clears a
    // stale "unpriced" mark left by an earlier redraw of the same message.
    t.unpricedModels = t.unpricedModels.filter((m) => m !== next.model);
  }

  entry.inputTokens = next.inputTokens;
  entry.outputTokens = next.outputTokens;
  entry.cacheRead = next.cacheRead;
  entry.cacheCreation = next.cacheCreation;
  entry.cacheRatio = next.cacheRatio;
  entry.promptTokens = next.promptTokens;
  // A redraw may carry the thinking figure or drop it; keep the largest seen,
  // the same rule as `state.modelDurations`, so the final fragment does not
  // erase the only measurement.
  if (next.thinkMs > entry.thinkMs) {
    entry.thinkMs = next.thinkMs;
  }
  if (next.thinkTok > entry.thinkTok) {
    entry.thinkTok = next.thinkTok;
  }
  entry.model = next.model;
  entry.cost = next.cost;
}

/**
 * True when a `user` record is a tool result rather than a human prompt.
 *
 * The harness writes tool results back into the conversation as `user` messages,
 * so the record type alone cannot distinguish them. Two reliable signals:
 *   - `content` is an array containing a `tool_result` block (the normal case)
 *   - a sibling `toolUseResult` field is present (the string-content case)
 *
 * A human prompt has a plain string `content` and no `toolUseResult`.
 */
/** A machine-written notice with no tool_result block (task/agent completion). */
function isMachineNotice(d: any): boolean {
  const content = d?.message?.content;
  return (
    typeof content === "string" &&
    (content.includes("<task-notification>") || content.includes("<background-notification>"))
  );
}

function isToolResult(d: any): boolean {
  if (d?.toolUseResult !== undefined && d.toolUseResult !== null) {
    return true;
  }
  const content = d?.message?.content;
  if (!Array.isArray(content)) {
    return false;
  }
  return content.some(
    (b: any) => b && typeof b === "object" && b.type === "tool_result",
  );
}

/**
 * Recompute every timing figure.
 *
 * An assistant record's timestamp marks the END of the stream, not its first
 * token, so no latency figure can be recovered from it. What the transcript
 * does give is an exact boundary for each request: the `api-request` record is
 * written when the call is sent, and the message's final redraw closes it.
 *
 *   api-request            --model request-->  final assistant record
 *   final assistant record --tool execution-->  tool_result
 *   final assistant record --human thinking-->  human prompt
 *   everything else        --idle-->            remainder
 *
 * The first interval falls back to `trigger -> final record` for transcripts
 * from older builds that did not write `api-request`. The four intervals are
 * disjoint and `idleSec` is their complement, so model + tool + human + idle
 * equals `elapsedSec`.
 */
const MAX_REQUEST_SEC = 3600;

/**
 * The smallest request count the per-request fit may answer from.
 *
 * Below this the slope of `duration = overhead + output / rate` is dominated by
 * the spread of prompt processing rather than by output, so a session that has
 * sent a handful of requests gets no fit and falls back to the aggregate rate.
 */
export const DECODE_FIT_MIN_SAMPLES = 20;

/**
 * Sanity bounds for a fitted decode rate, in output tokens per second.
 *
 * A fit outside this range is not a measurement — it is what a session with a
 * handful of requests, or one whose durations are mostly prefill, produces. The
 * UI treats "no fit" as "fall back", never as "0 tok/s".
 */
const DECODE_FIT_MIN_RATE = 5;
const DECODE_FIT_MAX_RATE = 5000;

/** Smaller than this standard deviation and the fit has no usable slope. */
const DECODE_FIT_MIN_SPREAD = 50;

/** Share of requests kept for the second pass of the fit; see `fitDecodeRate`. */
const DECODE_FIT_TRIM = 0.9;

/** How many recent requests the rolling window covers. */
export const DECODE_WINDOW = 10;
/**
 * Below this much output a request's residual is dominated by queueing jitter
 * rather than generation, and its rate would swing on a second either way.
 */
const DECODE_MIN_OUTPUT = 100;

/**
 * Shortest `thinkingDurationMs` a thinking sample must carry to be believed.
 *
 * The field is not always a wall-clock: a provider that buffers streamed
 * deltas delivers a whole thinking block in a burst, and the recorded span
 * collapses to a millisecond or two while `thinking_tokens` stays the real
 * count. A real session recorded 1 ms for 77 thinking tokens and 166 ms for
 * 125 — rates of 753 tok/s and worse from the newest request, against a
 * session whose own regression and long thinking blocks both said ~300. A
 * block that took at least half a second is long enough for a burst not to
 * dominate its span; shorter intervals are treated as unmeasured and skipped.
 */
const DECODE_THINK_MIN_MS = 500;

/**
 * Rated output speeds, in tokens/s, keyed by normalised model id.
 *
 * The transcript's token counts come from whatever tokenizer the serving
 * gateway used, and a router in front of a third-party model can count ~1.3x
 * more tokens for the same stream than the model's own units. No arrival time
 * can exceed the model's physical emission rate, so a measured figure above
 * the model's rating is a unit mismatch, not a fast model.
 *
 * The rating is not knowable from the transcript and differs per model, so it
 * is configuration, not a table in this file: the `ratedOutputSpeed` setting
 * supplies it, and a model without an entry is shown at its measured rate.
 * That way switching models needs one settings line, not a code change.
 */
let ratedSpeeds: Record<string, number> = {};

export function setRatedSpeeds(next: Record<string, number>): boolean {
  // Index provider-prefixed ids (`vendor/model`) under both the full and the
  // bare id: a transcript records whatever the API served, while a user is
  // likely to write the model's plain name.
  const indexed: Record<string, number> = {};
  for (const [rawId, speed] of Object.entries(next ?? {})) {
    if (typeof speed !== "number" || !(speed > 0)) {
      continue;
    }
    const id = normalizeModelId(rawId);
    indexed[id] = speed;
    const slash = id.lastIndexOf("/");
    if (slash >= 0) {
      const base = id.slice(slash + 1);
      if (!(base in indexed)) {
        indexed[base] = speed;
      }
    }
  }
  const changed = JSON.stringify(ratedSpeeds) !== JSON.stringify(indexed);
  ratedSpeeds = indexed;
  return changed;
}

function ratedSpeedFor(model: string): number | null {
  const id = normalizeModelId(model);
  if (Object.prototype.hasOwnProperty.call(ratedSpeeds, id)) {
    return ratedSpeeds[id];
  }
  const slash = id.lastIndexOf("/");
  if (slash >= 0) {
    const base = id.slice(slash + 1);
    if (Object.prototype.hasOwnProperty.call(ratedSpeeds, base)) {
      return ratedSpeeds[base];
    }
  }
  return null;
}

/** The model of the newest message, for the per-model rating. */
function latestModelOf(state: ParseState): string {
  let model = "";
  let last = -1;
  for (const entry of state.messages.values()) {
    if (entry.model && entry.lastTs > last) {
      last = entry.lastTs;
      model = entry.model;
    }
  }
  return model;
}

/**
 * Cap the displayed rates at the configured rating for the model.
 *
 * Only the reported figures are capped; the raw numbers are what the pool and
 * the fit measured, and leaving them intact keeps the estimate honest for a
 * model whose rating is higher or unset. `rateCapped` tells the UI that at
 * least one figure hit the rating, so the tooltip can say the transcript's
 * token units overstate the model's speed rather than presenting the cap as a
 * measurement.
 */
function capDecodeToModel(
  estimate: DecodeEstimate,
  model: string,
): DecodeEstimate {
  const ceiling = ratedSpeedFor(model);
  if (ceiling === null) {
    return { ...estimate, rateCeiling: null, rateCapped: false };
  }
  const cap = (x: number | null): number | null =>
    x !== null && x > ceiling ? ceiling : x;
  const rate = cap(estimate.rate);
  const latestRate = cap(estimate.latestRate);
  const windowRate = cap(estimate.windowRate);
  const capped =
    (estimate.rate !== null && rate !== estimate.rate) ||
    (estimate.latestRate !== null && latestRate !== estimate.latestRate) ||
    (estimate.windowRate !== null && windowRate !== estimate.windowRate);
  return { ...estimate, rate, latestRate, windowRate, rateCeiling: ceiling, rateCapped: capped };
}


/** One completed request, as the timing estimators see it. */
interface TimingSample {
  /** Output tokens. */
  out: number;
  /** Whole request time, `api-request` to final record, seconds. */
  sec: number;
  /** Prompt tokens the request had to process before emitting. */
  prompt: number;
  /** Measured thinking time for this request, ms (0 when not recorded). */
  thinkMs: number;
  /** Thinking tokens for this request (0 when not recorded). */
  thinkTok: number;
}

/**
 * Estimate the decode rate from the per-request pairs, rather than dividing
 * totals.
 *
 * `output / total request time` is honest arithmetic and a misleading number:
 * every request first processes its whole prompt, and on a long session that
 * prompt is 150–250K tokens and takes ~10s, while the median reply is a few
 * hundred tokens and streams in 2–3s. The aggregate therefore divides the
 * session's output by prefill plus generation and falls as the context grows —
 * on one 26-hour session it read 50 tok/s while the same session's thinking
 * intervals (2.6M thinking tokens over measured thinking time) read 113 tok/s.
 *
 * Regressing duration on output separates the two: the intercept is the fixed
 * per-request cost (prompt processing and latency) and the slope's reciprocal
 * is the marginal cost of one more output token — the decode rate. The fit runs
 * over the cheapest-served 90% of requests so a stalled retry or a suspended
 * machine cannot drag it. Thinking time is not excluded: requests that emitted
 * a thinking block are slow at the same slope, so leaving them in widens the
 * spread without biasing the slope.
 */
function fitDecodeRate(
  samples: TimingSample[],
): DecodeEstimate {
  const empty: DecodeEstimate = {
    rate: null,
    overheadSec: 0,
    samples: 0,
    promptTokens: 0,
    aggregateRate: 0,
    thinkingCoverage: 0,
    totalSec: 0,
    totalOut: 0,
    source: "none",
    latestRate: null,
    latestPromptTokens: 0,
    latestEndToEnd: false,
    latestSec: 0,
    latestDecodeSec: 0,
    windowRate: null,
    windowSamples: 0,
    windowEndToEnd: null,
    rateCeiling: null,
    rateCapped: false,
  };
  if (samples.length === 0) {
    return empty;
  }
  let totalSec = 0;
  let totalOut = 0;
  let promptSum = 0;
  for (const s of samples) {
    totalSec += s.sec;
    totalOut += s.out;
    promptSum += s.prompt;
  }
  empty.aggregateRate = totalSec > 0 ? totalOut / totalSec : 0;
  empty.totalSec = totalSec;
  empty.totalOut = totalOut;
  empty.promptTokens = Math.round(promptSum / samples.length);

  const fitted = fitSessionRate(samples, empty);
  return withLatestAndWindow(fitted ?? empty, samples);
}

/**
 * The session-wide decode rate: regression of duration on output alone.
 *
 * Prompt size deliberately stays out of this model. It is the right predictor
 * for one request's cost, but in a real session the prompt grows monotonically
 * while output does not, so the two predictors are nearly collinear and a
 * two-predictor fit either splits the slope arbitrarily or refuses to fit at
 * all. The session figure is a summary of the whole history; collinearity there
 * costs it more than the prompt term gains.
 */
function fitSessionRate(
  samples: TimingSample[],
  empty: DecodeEstimate,
): DecodeEstimate | null {
  if (samples.length < DECODE_FIT_MIN_SAMPLES) {
    return null;
  }
  const fit = (points: TimingSample[]) => {
    const n = points.length;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let sxy = 0;
    for (const p of points) {
      sx += p.out;
      sy += p.sec;
      sxx += p.out * p.out;
      sxy += p.out * p.sec;
    }
    const den = n * sxx - sx * sx;
    if (!(den > 0)) {
      return null;
    }
    const slope = (n * sxy - sx * sy) / den;
    if (!(slope > 0)) {
      return null;
    }
    return { slope, intercept: (sy - slope * sx) / n };
  };

  // Refit on the requests that bought their output cheapest. Prompt processing,
  // a retry or a busy afternoon all make a request's seconds-per-token worse
  // and never make it better, so the fastest-served requests are the ones where
  // fixed costs are least able to hide the slope. Trim first, then fit: a
  // stalled request is slow whatever its output, so even two of them can flip
  // an unfiltered slope negative and make every later point look like an
  // outlier. Trimming by cost first has no such blind spot.
  const scored = samples
    .map((s) => ({ s, eps: s.sec / (s.out + 1) }))
    .sort((a, b) => a.eps - b.eps);
  const keep = scored
    .slice(0, Math.max(DECODE_FIT_MIN_SAMPLES, Math.floor(scored.length * DECODE_FIT_TRIM)))
    .map((x) => x.s);
  let line = fit(keep) ?? fit(samples);
  if (!line) {
    return null;
  }

  const rate = 1 / line.slope;
  // A slope this flat means the durations barely moved with output: the pairs
  // are noise, not a measurement. Report no fit rather than a huge rate.
  const meanOut = samples.reduce((s, p) => s + p.out, 0) / samples.length;
  const meanSec = empty.totalSec / samples.length;
  const varOut = samples.reduce((s, p) => s + (p.out - meanOut) ** 2, 0) / samples.length;
  if (
    !(rate >= DECODE_FIT_MIN_RATE) ||
    rate > DECODE_FIT_MAX_RATE ||
    Math.sqrt(varOut) < DECODE_FIT_MIN_SPREAD ||
    meanSec <= 0
  ) {
    return null;
  }
  return {
    ...empty,
    rate,
    overheadSec: line.intercept,
    samples: samples.length,
    source: "fit",
  };
}

/**
 * A request's decode rate, measured where the transcript measured it.
 *
 * `output_tokens_details.thinking_tokens` over `thinkingDurationMs` is the
 * CLI's own timing of the thinking stream: for a request that streamed a
 * reasoning block, it is the time the model spent producing those tokens, with
 * no prompt processing in it — but only when the interval is long enough to
 * trust (see `DECODE_THINK_MIN_MS`). Nothing else in the transcript can
 * be turned into a per-request rate — subtracting a modelled prefill was tried
 * at length, and on real sessions the correction was consistently larger than
 * the effect it was meant to remove (the interval from the request record to
 * the first assistant record is prefill for a request that starts with text,
 * but for one that starts with a reasoning block it is prefill plus the
 * block's own duration, and the two are not separable from timestamps alone).
 *
 * So the live figures cover only the requests that measured themselves, and a
 * session whose requests never record a thinking block gets no live rate
 * rather than a corrected guess. The end-to-end figure in the tooltip still
 * covers every request.
 */
function inferDecode(sample: TimingSample): { rate: number } | null {
  if (
    sample.thinkMs < DECODE_THINK_MIN_MS ||
    sample.thinkTok < 100 ||
    sample.out < DECODE_MIN_OUTPUT
  ) {
    return null;
  }
  const rate = sample.thinkTok / (sample.thinkMs / 1000);
  if (!(rate >= DECODE_FIT_MIN_RATE) || rate > DECODE_FIT_MAX_RATE) {
    return null;
  }
  return { rate };
}

/**
 * The share of a session's output that has to be inside measured thinking
 * blocks before the thinking rate speaks for the session.
 *
 * A model that reasons briefly, or a run of requests that never emitted a
 * thinking block, leaves the measured sample unrepresentative — one session
 * measured 28 thinking requests carrying 1% of its output, and their rate was
 * three times the fit's. Requiring coverage, not just a count, keeps the direct
 * measurement to sessions whose thinking really is the bulk of the emission.
 */
const THINKING_COVERAGE = 0.2;
const THINKING_MIN_SAMPLES = 20;

/**
 * Latest and rolling-window decode rates over the session's requests.
 *
 * Both answer "is it slow right now", which the session-wide figures cannot:
 * they weight every request ever sent, so a session that starts at 150 tok/s
 * and falls to 40 on a congested afternoon still reports something between. The
 * latest figure is the newest request with a usable estimate; the window is the
 * median over the last `DECODE_WINDOW` such requests, because one request's
 * residual after prefill is still an estimate and a median of ten drops the
 * noise without losing a real slowdown.
 */
function withLatestAndWindow(
  estimate: DecodeEstimate,
  samples: TimingSample[],
): DecodeEstimate {
  let latestRate: number | null = null;
  let latestPromptTokens = 0;
  let latestEndToEnd = false;
  // Only the newest request is quoted, and the tooltip quotes its thinking
  // interval: an abstract rate is less convincing than "8.5s of thinking".
  let latestSec = 0;
  let latestDecodeSec = 0;
  for (let i = samples.length - 1; i >= 0; i--) {
    const inferred = inferDecode(samples[i]);
    if (inferred) {
      latestRate = inferred.rate;
      latestPromptTokens = samples[i].prompt;
      latestSec = samples[i].sec;
      latestDecodeSec = samples[i].thinkMs / 1000;
      break;
    }
  }
  if (latestRate === null && samples.length > 0) {
    // Nothing could be separated from prefill. The newest request's end-to-end
    // rate is still an honest floor, and it is labelled as such rather than
    // passed off as a decode rate.
    const last = samples[samples.length - 1];
    if (last.out > 0 && last.sec > 0) {
      latestRate = last.out / last.sec;
      latestPromptTokens = last.prompt;
      latestEndToEnd = true;
    }
  }

  // The window pools its requests rather than averaging their rates: one
  // small reply at 8 tok/s and a large one at 120 are the same turn's work, and
  // the pooled figure weighs each by the time it actually took. It pools
  // thinking TOKENS over thinking time — the same quantities each measured
  // rate is built from — because only the thinking tokens were timed; pooling
  // the whole output over that time would credit the unmeasured part of each
  // call to the measured interval.
  const window = samples.slice(-DECODE_WINDOW);
  let windowOut = 0;
  let windowSec = 0;
  let windowDecodeTok = 0;
  let windowDecodeSec = 0;
  let windowSamples = 0;
  for (const sample of window) {
    windowOut += sample.out;
    windowSec += sample.sec;
    if (inferDecode(sample) !== null) {
      windowDecodeTok += sample.thinkTok;
      windowDecodeSec += sample.thinkMs / 1000;
      windowSamples++;
    }
  }
  // With no measured thinking in the window there is no decode rate to pool.
  // The window's end-to-end rate is still the honest answer to "how fast is it
  // going", and `windowSamples: 0` tells the UI it is not a decode figure.
  const windowE2E = windowSec > 0 ? windowOut / windowSec : null;
  const windowRate =
    windowSamples > 0 && windowDecodeSec > 0
      ? windowDecodeTok / windowDecodeSec
      : windowE2E !== null && windowE2E >= 1
        ? windowE2E
        : null;
  return {
    ...estimate,
    latestRate,
    latestPromptTokens,
    latestEndToEnd,
    latestSec,
    latestDecodeSec,
    windowRate,
    windowSamples,
    windowEndToEnd: windowSec > 0 ? windowOut / windowSec : null,
    rateCeiling: null,
    rateCapped: false,
  };
}

function thinkingDecodeRate(
  state: ParseState,
  totalOut: number,
): { rate: number | null; samples: number; coverage: number } {
  let tok = 0;
  let ms = 0;
  let samples = 0;
  for (const entry of state.messages.values()) {
    if (entry.thinkMs >= DECODE_THINK_MIN_MS && entry.thinkTok > 0) {
      tok += entry.thinkTok;
      ms += entry.thinkMs;
      samples++;
    }
  }
  const coverage = totalOut > 0 ? tok / totalOut : 0;
  if (
    samples < THINKING_MIN_SAMPLES ||
    ms <= 0 ||
    coverage < THINKING_COVERAGE
  ) {
    return { rate: null, samples: 0, coverage };
  }
  const rate = tok / (ms / 1000);
  if (!(rate >= DECODE_FIT_MIN_RATE) || rate > DECODE_FIT_MAX_RATE) {
    return { rate: null, samples: 0, coverage };
  }
  return { rate, samples, coverage };
}

function recomputeTiming(state: ParseState): void {
  const ev = state.events;
  if (state.firstTs !== null && state.lastTs !== null) {
    state.timing.elapsedSec = Math.max(0, (state.lastTs - state.firstTs) / 1000);
  }

  // Request durations come from the api-request record and the message's final
  // record. This is independent of event adjacency, so a tool result belonging
  // to another request that happens to be written just before this message
  // cannot become its "trigger" and produce an impossible per-request rate.
  const requestSec = new Map<string, number>();
  for (const [mid, entry] of state.messages) {
    if (!entry.requestRef || entry.lastTs <= 0) {
      continue;
    }
    const start = state.apiRequests.get(entry.requestRef);
    if (start === undefined) {
      continue;
    }
    const dur = (entry.lastTs - start) / 1000;
    // A real request can run for many minutes; one longer than an hour is a
    // clock jump / suspended machine, not generation.
    if (dur > 0 && dur <= MAX_REQUEST_SEC) {
      requestSec.set(mid, dur);
    }
  }

  let toolSec = 0;
  let humanSec = 0;
  let genSec = 0;
  let genOut = 0;
  let genSamples = 0;

  for (let i = 0; i < ev.length; i++) {
    const cur = ev[i];
    const nxt = i + 1 < ev.length ? ev[i + 1] : null;
    if (!cur.ts) {
      continue;
    }

    if (cur.kind === "assistant") {
      // Generation is the interval that ENDS at this record. When the request
      // boundary is known, use it; otherwise fall back to the gap from whatever
      // triggered the turn.
      const prev = i > 0 ? ev[i - 1] : null;
      if (!cur.id || !requestSec.has(cur.id)) {
        if (prev && prev.ts && prev.kind !== "assistant") {
          const gen = (cur.ts - prev.ts) / 1000;
          if (gen > 0 && gen <= 600) {
            genSec += gen;
            genOut += cur.out ?? 0;
            genSamples++;
          }
        }
      }
      if (!nxt || !nxt.ts) {
        continue;
      }
      const tail = (nxt.ts - cur.ts) / 1000;
      // A tool wait can be a subagent running for many minutes; a human gap
      // beyond ten minutes is still treated as a clock jump / closed laptop.
      const limit = nxt.kind === "tool" ? 3600 : 600;
      if (tail <= 0 || tail > limit) {
        continue; // clock jump
      }
      if (nxt.kind === "tool") {
        toolSec += tail;
      } else if (nxt.kind === "human") {
        humanSec += tail;
      }
      continue;
    }

    // Two machine events in a row (the immediate "Async agent launched"
    // tool_result, then the agent's completion notice) bound a wait that is
    // tool time. Without this the subagent's runtime fell into no bucket.
    if (cur.kind === "tool" && nxt && nxt.ts && nxt.kind === "tool") {
      const wait = (nxt.ts - cur.ts) / 1000;
      if (wait > 0 && wait <= 3600) {
        toolSec += wait;
      }
    }
  }

  for (const [mid, dur] of requestSec) {
    genSec += dur;
    genOut += state.messages.get(mid)?.outputTokens ?? 0;
    genSamples++;
  }

  state.timing.modelTimeSec = genSec;
  state.timing.toolTimeSec = toolSec;
  state.timing.humanTimeSec = humanSec;
  state.timing.idleSec = Math.max(
    0,
    state.timing.elapsedSec - genSec - toolSec - humanSec,
  );

  state.timing.speedSamples = genSamples;
  // Response rate: output tokens over the time the model spent on the request
  // (prompt processing included, tool execution excluded).
  state.timing.tokensPerSec = genSec > 0 ? genOut / genSec : 0;
  // Whole-turn rate: the same tokens over request plus tool execution, which is
  // what the user actually waited for.
  state.timing.turnTokensPerSec =
    genSec + toolSec > 0 ? genOut / (genSec + toolSec) : 0;

  // The headline rate is the decode estimate, not the aggregate above: the
  // aggregate answers "how many output tokens did each second of request time
  // buy", which on a long session is mostly prompt processing. The two
  // measurements run in order of how directly they observe emission — the
  // requests that timed their own thinking, then a regression over the
  // per-request pairs — and the end-to-end aggregate is the fallback for a
  // session too short for either. The UI names which one it is showing.
  const pairs: TimingSample[] = [];
  const ordered: Array<{ start: number; sample: TimingSample }> = [];
  for (const [mid, dur] of requestSec) {
    const entry = state.messages.get(mid);
    const start = entry?.requestRef ? state.apiRequests.get(entry.requestRef) : undefined;
    ordered.push({
      start: start ?? 0,
      sample: {
        out: entry?.outputTokens ?? 0,
        sec: dur,
        prompt: entry?.promptTokens ?? 0,
        thinkMs: entry?.thinkMs ?? 0,
        thinkTok: entry?.thinkTok ?? 0,
      },
    });
  }
  // The window is the newest requests, so the pairs follow the transcript, not
  // Map insertion order (which a redraw can leave out of sequence).
  ordered.sort((a, b) => a.start - b.start);
  for (const o of ordered) {
    pairs.push(o.sample);
  }
  const fitted = fitDecodeRate(pairs);
  const think = thinkingDecodeRate(state, genOut);
  if (think.rate !== null) {
    // A direct measurement of emission wins over a regression that has to
    // separate prompt processing from decoding.
    state.timing.decode = {
      ...fitted,
      rate: think.rate,
      samples: think.samples,
      thinkingCoverage: think.coverage,
      source: "thinking",
    };
  } else if (fitted.rate !== null) {
    state.timing.decode = { ...fitted, source: "fit" };
  } else if (state.timing.tokensPerSec >= 1) {
    // Only the end-to-end figure is available. It is a real answer — what each
    // second of request time bought — so it is shown and labelled; below one
    // token per second it is not worth naming and the row stays an em dash.
    state.timing.decode = {
      ...fitted,
      rate: state.timing.tokensPerSec,
      samples: genSamples,
      source: "overall",
    };
  } else {
    state.timing.decode = { ...fitted, source: "none" };
  }
  // The transcript's token counts are the API tokenizer's, not necessarily the
  // model's; a rate above the model's rating is capped before it is shown.
  state.timing.decode = capDecodeToModel(
    state.timing.decode,
    latestModelOf(state),
  );

  // thinkingDurationMs is diagnostic only: it is sparse and is not wall-clock
  // generation time. Count each deduped message once, taking the largest value
  // seen across its redraws — a zero-usage fragment can carry the only value.
  let modelTimeMs = 0;
  let modelTimeSamples = 0;
  for (const [mid, ms] of state.modelDurations) {
    if (!state.messages.has(mid)) {
      continue;
    }
    modelTimeMs += ms;
    modelTimeSamples++;
  }
  state.totals.modelTimeMs = modelTimeMs;
  state.totals.modelTimeSamples = modelTimeSamples;
}

/**
 * Approximate the tokens occupied by a record's visible content.
 *
 * Sums the text of every content block plus tool-use inputs and tool results.
 * This is the conversation's own footprint, as distinct from the system prompt,
 * tool schemas and skills, so it can be reported as the one exact row of the
 * category breakdown.
 */
function contentTokens(d: any): number {
  const content = d?.message?.content;
  if (typeof content === "string") {
    return approxTokens(content);
  }
  if (!Array.isArray(content)) {
    return 0;
  }
  let total = 0;
  for (const block of content) {
    if (!block || typeof block !== "object") {
      continue;
    }
    switch (block.type) {
      case "text":
        if (typeof block.text === "string") {
          total += approxTokens(block.text);
        }
        break;
      case "thinking":
        if (typeof block.thinking === "string") {
          total += approxTokens(block.thinking);
        }
        break;
      case "tool_use":
        total += approxTokens(safeStringify(block.input));
        break;
      case "tool_result":
        total += approxTokens(toolResultText(block.content));
        break;
      default:
        break;
    }
  }
  return total;
}

function toolResultText(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((c) => (c && typeof c === "object" && typeof c.text === "string" ? c.text : ""))
      .join("\n");
  }
  return "";
}

/**
 * Fold an assistant message's tool calls into the used-context maps.
 *
 * Deduped by the tool_use block's own id, not by message id: a streamed
 * message is redrawn several times with the same blocks, and the first
 * redraw that carries a block is not reliably the one carrying its usage.
 * An `api-request-blob` record replays earlier tool_use blocks inside its
 * final request message but is not an assistant record, so it never reaches
 * here at all.
 *
 * Plugin skills arrive namespaced (`plugin:skill`) and plugin MCP servers
 * pre-sanitized (`plugin_<plugin>_<server>`); both are attributed later, where
 * the enabled-plugin list is available (estimate.ts buildSourceUsage).
 */
function countToolUses(state: ParseState, msg: any): void {
  const content = msg?.content;
  if (!Array.isArray(content)) {
    return;
  }
  for (const block of content) {
    if (!block || typeof block !== "object" || block.type !== "tool_use") {
      continue;
    }
    const id = typeof block.id === "string" ? block.id : "";
    if (id) {
      if (state.countedToolUseIds.has(id)) {
        continue;
      }
      state.countedToolUseIds.add(id);
    }
    const name = typeof block.name === "string" ? block.name : "";
    if (name === "Skill") {
      const input = block.input ?? {};
      const skill = String(input.skill ?? input.skill_name ?? input.name ?? "").trim();
      if (skill) {
        state.skillUses.set(skill, (state.skillUses.get(skill) ?? 0) + 1);
        if (typeof block.id === "string") {
          // The body lands in a later user record; pair the two there.
          state.skillCallIds.set(block.id, skill);
        }
      }
    } else if (name.startsWith("mcp__")) {
      const server = mcpServerOfToolName(name);
      if (server) {
        state.mcpUses.set(server, (state.mcpUses.get(server) ?? 0) + 1);
        state.mcpPayload.set(
          server,
          (state.mcpPayload.get(server) ?? 0) + approxTokens(safeStringify(block.input)),
        );
        if (typeof block.id === "string") {
          state.mcpCallIds.set(block.id, server);
        }
      }
    }
  }
}

/**
 * Fold a user record's blocks into the used-context figures.
 *
 * Two shapes matter, both written once per call (user records are not
 * redrawn, unlike assistant messages):
 *   - a tool_result closing a Skill/MCP call opens earlier, which prices the
 *     MCP result into that server's payload and arms the skill whose body is
 *     about to arrive;
 *   - the skill body itself, a text block that starts "Base directory for
 *     this skill: <path>" for both the Skill-tool and the /slash route. The
 *     whole block is what entered context, so it is measured in full and
 *     attributed to the pending invocation, or to the path's directory when
 *     no call is pending (the slash route has none).
 */
function ingestUserContent(state: ParseState, d: any): void {
  const content = d?.message?.content;
  if (!Array.isArray(content)) {
    return;
  }
  for (const block of content) {
    if (!block || typeof block !== "object") {
      continue;
    }
    if (block.type === "tool_result") {
      const id = typeof block.tool_use_id === "string" ? block.tool_use_id : "";
      const skill = id ? state.skillCallIds.get(id) : undefined;
      if (skill !== undefined) {
        state.skillCallIds.delete(id);
        // A failed call injects no body; keep it out of the queue so a later
        // slash-invoked body is not billed to it.
        if (block.is_error !== true) {
          state.pendingBodies.push(skill);
        }
        continue;
      }
      const server = id ? state.mcpCallIds.get(id) : undefined;
      if (server !== undefined) {
        state.mcpCallIds.delete(id);
        state.mcpPayload.set(
          server,
          (state.mcpPayload.get(server) ?? 0) + approxTokens(toolResultText(block.content)),
        );
      }
      continue;
    }
    if (block.type === "text") {
      const text = typeof block.text === "string" ? block.text : "";
      const body = skillBodyPath(text);
      if (body) {
        const name = state.pendingBodies.shift() ?? dirNameOf(body);
        state.skillSizes.set(name, (state.skillSizes.get(name) ?? 0) + approxTokens(text));
        state.skillDirs.set(name, body);
      }
    }
  }
}

/**
 * The path in a skill body's opening line, when the block really is one.
 *
 * Anchored at the very start of the text and requiring an absolute path, so
 * prose that quotes the phrase ("<path>", "X") cannot pass: real injections
 * always begin with a `/`-rooted directory followed by the body text.
 */
function skillBodyPath(text: string): string | null {
  const m = /^Base directory for this skill: (\/[^\n]*)/.exec(text);
  return m ? m[1].trim() : null;
}

/** `/a/b/skill-name` -> `skill-name`. */
function dirNameOf(p: string): string {
  const cut = p.replace(/\/+$/, "").lastIndexOf("/");
  return cut >= 0 ? p.slice(cut + 1) : p;
}

/**
 * `mcp__<server>__<tool>` -> `<server>`.
 *
 * The server token is whatever sits before the FIRST `__`: server names never
 * carry a double underscore (the CLI itself uses it as the separator), while a
 * tool name may. `mcp__` with no server is not a call we can attribute.
 */
export function mcpServerOfToolName(name: string): string | null {
  const rest = name.slice("mcp__".length);
  const cut = rest.indexOf("__");
  const server = cut >= 0 ? rest.slice(0, cut) : rest;
  return server || null;
}

function safeStringify(v: unknown): string {
  try {
    return JSON.stringify(v) ?? "";
  } catch {
    return "";
  }
}

function approxTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function parseTs(ts: unknown): number | null {  if (typeof ts !== "string") {
    return null;
  }
  const ms = Date.parse(ts);
  return Number.isNaN(ms) ? null : ms;
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

function fileExists(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * Total cost in USD across every model used in the session, or null when no
 * request could be priced.
 *
 * Each request was already priced at its own model's rate during ingest, so
 * this is a plain sum. Using `state.last.model` for the whole session (the
 * previous behaviour) silently repriced every earlier request at the final
 * model's rate, which is wrong whenever a session changes models.
 */
export function costForState(state: ParseState): number | null {
  const values = Object.values(state.totals.costByModel);
  if (!values.length) {
    return null;
  }
  return values.reduce((a, b) => a + b, 0);
}

/** Model ids seen in the session that we could not price. */
export function unpricedModels(state: ParseState): string[] {
  return state.totals.unpricedModels;
}

export function emptySubagentUsage(): SubagentUsage {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheRead: 0,
    cacheCreation: 0,
    total: 0,
    requests: 0,
    files: 0,
    cacheHitRate: 0,
    cacheHitSamples: 0,
    costUsd: null,
    costByModel: {},
    unpricedModels: [],
  };
}

/** Sum the main transcript's cost with the subagents' into one row. */
export function buildCostBreakdown(
  totals: UsageTotals,
  subagents: SubagentUsage,
): CostBreakdown {
  const mainValues = Object.values(totals.costByModel);
  const mainUsd = mainValues.length ? mainValues.reduce((a, b) => a + b, 0) : null;
  const byModel: Record<string, number> = { ...totals.costByModel };
  for (const [model, cost] of Object.entries(subagents.costByModel)) {
    byModel[model] = (byModel[model] ?? 0) + cost;
  }
  const totalUsd =
    mainUsd === null && subagents.costUsd === null
      ? null
      : (mainUsd ?? 0) + (subagents.costUsd ?? 0);
  return {
    totalUsd,
    mainUsd,
    subagentsUsd: subagents.costUsd,
    byModel,
    unpricedModels: Array.from(
      new Set([...totals.unpricedModels, ...subagents.unpricedModels]),
    ),
  };
}

export function emptyCostBreakdown(): CostBreakdown {
  return {
    totalUsd: null,
    mainUsd: null,
    subagentsUsd: null,
    byModel: {},
    unpricedModels: [],
  };
}

/**
 * Whole-session token consumption.
 *
 * The row used to show only uncached input and output, which in a cached
 * session is a few percent of the real figure. Cache reads and writes are part
 * of what the API consumed, and subagents make their own requests, so both are
 * included here. The breakdown keeps them separable for the tooltip.
 */
export function buildTokenBreakdown(
  totals: UsageTotals,
  subagents: SubagentUsage,
): TokenBreakdown {
  const total =
    totals.inputTokens + totals.outputTokens + totals.cacheRead + totals.cacheCreation;
  return {
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
    cacheRead: totals.cacheRead,
    cacheCreation: totals.cacheCreation,
    total,
    requests: totals.requests,
    subagents,
    grandTotal: total + subagents.total,
  };
}

/** Zeroed breakdown for the no-session state. */
export function emptyTokenBreakdown(): TokenBreakdown {
  return buildTokenBreakdown(emptyTotals(), emptySubagentUsage());
}

/** Build the panel's view of one session. */
export function describeSession(
  sessionId: string,
  cwd: string,
  transcriptPath: string | null,
  title: string,
  status: SessionInfo["status"],
  source: SessionInfo["source"],
): SessionInfo {
  return {
    sessionId,
    cwd,
    transcriptPath,
    title,
    status,
    source,
    lastUpdated: Date.now(),
  };
}

export function lastUsageOf(state: ParseState): LastUsage | null {
  return state.last;
}
