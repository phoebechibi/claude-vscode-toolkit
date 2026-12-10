/**
 * Transcript-wide token aggregation.
 *
 * The Context panel parses one session at a time for its live figures. This
 * module answers a different question — how much Claude Code has spent per day
 * across every project — so it reads every transcript under
 * `~/.claude/projects`, including the subagent transcripts the session panel
 * keeps separate. It deliberately produces only token counts: cost is applied
 * later from the current price table, so a price change never leaves stale
 * dollars baked into a cache.
 */

import * as fs from "fs";
import * as path from "path";
import { billingModel, normalizeModelId } from "./pricing";

export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
}

/** One model's share of a day in one transcript file. */
export interface ModelAggregate extends TokenCounts {
  requests: number;
}

export interface DayAggregate {
  date: string;
  tokens: TokenCounts;
  requests: number;
  /** Unique tool_use blocks, counted once by their tool id. */
  toolCalls: number;
  /** Sessions that wrote a request that day. */
  sessions: Set<string>;
  models: Map<string, ModelAggregate>;
}

export interface FileAggregate {
  days: Map<string, DayAggregate>;
  /** `${kind}:${name}` → count. */
  tools: Map<string, number>;
  badLines: number;
}

interface CachedDay {
  i: number;
  o: number;
  cr: number;
  cc: number;
  r: number;
  t: number;
  s: string[];
  /** model → [input, output, cacheRead, cacheCreation, requests] */
  m: Record<string, [number, number, number, number, number]>;
}

/** One transcript's contribution, as stored in the on-disk cache. */
export interface CachedFile {
  size: number;
  mtimeMs: number;
  days: Record<string, CachedDay>;
  tools: Record<string, number>;
  badLines: number;
}

export function emptyFileAggregate(): FileAggregate {
  return { days: new Map(), tools: new Map(), badLines: 0 };
}

export function totalTokens(t: TokenCounts): number {
  return t.input + t.output + t.cacheRead + t.cacheCreation;
}

function emptyCounts(): TokenCounts {
  return { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

/** Local calendar day, so "today" matches the reader's clock, not UTC. */
export function localDateKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

/** Parse an ISO timestamp or epoch-ms value. */
function timestampOf(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) {
    return v;
  }
  if (typeof v === "string") {
    const n = Date.parse(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * A session id for records that omit one. Subagent transcripts live under
 * `<sessionId>/subagents/…` (workflow agents one level deeper), so walk up to
 * the UUID-shaped directory rather than trusting the nearest basename.
 */
function sessionFromPath(file: string): string {
  let dir = path.dirname(file);
  for (let i = 0; i < 6; i++) {
    const base = path.basename(dir);
    if (
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        base,
      )
    ) {
      return base;
    }
    const next = path.dirname(dir);
    if (next === dir) {
      break;
    }
    dir = next;
  }
  return path.basename(file, ".jsonl");
}

/**
 * The label a tool-use block contributes to. Skills and MCP servers get their
 * own kinds so the page can show `$skill` / `@server` rather than the generic
 * `Skill` / `mcp__server__tool` names.
 */
function toolKey(block: any): string {
  const name = String(block?.name ?? "");
  if (name === "Skill") {
    const input = block?.input ?? {};
    const skill =
      (typeof input.skill === "string" && input.skill) ||
      (typeof input.command === "string" && input.command) ||
      (typeof input.name === "string" && input.name) ||
      "unknown";
    return `skill:${skill}`;
  }
  if (name.startsWith("mcp__")) {
    const parts = name.split("__").filter(Boolean);
    return `plugin:${parts[1] || name}`;
  }
  return `tool:${name || "unknown"}`;
}

/**
 * Incremental parser for one transcript file.
 *
 * Appends are read from the last complete newline; a partially written final
 * line is held back for the next pass. Assistant records are the only lines
 * JSON-parsed at all — transcripts are dominated by attachments and file
 * snapshots, and skipping those by substring keeps a full history scan down to
 * a few seconds.
 */
export class TranscriptUsageParser {
  readonly aggregate: FileAggregate = emptyFileAggregate();
  private offset = 0;
  /** Latest contribution per message id, so a redrawn message replaces itself. */
  private messages = new Map<
    string,
    { day: string; model: string; tokens: TokenCounts }
  >();
  /** tool_use ids already counted, so streaming redraws cannot double-count. */
  private toolIds = new Set<string>();
  private readonly sessionFallback: string;
  /** Used only when a record carries usage but no readable timestamp. */
  private fallbackDay: string | null = null;

  constructor(readonly file: string) {
    this.sessionFallback = sessionFromPath(file);
  }

  /** Bytes consumed so far. Equals the file size once fully parsed. */
  get position(): number {
    return this.offset;
  }

  /** Read and fold in whatever has been appended since the last call. */
  update(): boolean {
    let size: number;
    try {
      size = fs.statSync(this.file).size;
    } catch {
      return false;
    }
    if (size < this.offset) {
      this.reset();
    }
    if (size === this.offset) {
      return false;
    }

    const start = this.offset;
    const length = size - start;
    const buffer = Buffer.alloc(length);
    let fd: number;
    try {
      fd = fs.openSync(this.file, "r");
    } catch {
      return false;
    }
    try {
      fs.readSync(fd, buffer, 0, length, start);
    } finally {
      fs.closeSync(fd);
    }

    const text = buffer.toString("utf8");
    const lastNewline = text.lastIndexOf("\n");
    if (lastNewline < 0) {
      return false; // a line still being written
    }
    const complete = text.slice(0, lastNewline + 1);
    this.offset = start + Buffer.byteLength(complete, "utf8");
    for (const line of complete.split("\n")) {
      if (line.trim()) {
        this.ingestLine(line);
      }
    }
    return true;
  }

  /** Forget everything and read from byte 0 on the next update. */
  private reset(): void {
    this.offset = 0;
    this.messages.clear();
    this.toolIds.clear();
    this.aggregate.days.clear();
    this.aggregate.tools.clear();
    this.aggregate.badLines = 0;
  }

  private ingestLine(line: string): void {
    if (
      !line.includes('"type":"assistant"') &&
      !line.includes('"type": "assistant"')
    ) {
      return;
    }
    let d: any;
    try {
      d = JSON.parse(line);
    } catch {
      this.aggregate.badLines++;
      return;
    }
    if (d?.type !== "assistant" || !d.message) {
      return;
    }
    const ts = timestampOf(d.timestamp);
    const day = this.dayOf(ts);
    const session =
      typeof d.sessionId === "string" && d.sessionId
        ? d.sessionId
        : this.sessionFallback;

    this.ingestTools(d.message, day);

    const usage = d.message.usage;
    const mid = d.message.id;
    if (!usage || typeof mid !== "string") {
      return;
    }
    const tokens: TokenCounts = {
      input: num(usage.input_tokens),
      output: num(usage.output_tokens),
      cacheRead: num(usage.cache_read_input_tokens),
      cacheCreation: num(usage.cache_creation_input_tokens),
    };
    // A streaming message is first written with an all-zero usage object; the
    // final record for the same id carries the real values.
    if (totalTokens(tokens) === 0) {
      return;
    }
    // Claude Code 2.1.32x+ opens a stream with a placeholder usage object:
    // `input_tokens` set to the request's whole prompt, output and cache
    // zero, and no `stop_reason`. Counting it as the request's usage inflated
    // a session's input total by the cumulative prompt of every such request
    // (measured 79M vs 2.2M real tokens in one session). A real request always
    // writes `stop_reason` (the value may be null on an interrupted stream;
    // the key is what marks the record final), so skip the placeholder exactly.
    if (
      !("stop_reason" in d.message) &&
      tokens.output === 0 &&
      tokens.cacheRead === 0 &&
      tokens.cacheCreation === 0
    ) {
      return;
    }
    const requested = String(
      d.requestedModel ?? d.message.model ?? "unknown",
    );
    const served =
      typeof d.message.model === "string" ? d.message.model : undefined;
    const model = normalizeModelId(billingModel(requested, served)) || "unknown";

    const previous = this.messages.get(mid);
    if (!previous) {
      this.messages.set(mid, { day, model, tokens });
      this.addContribution(day, model, tokens, session, true);
      return;
    }
    if (previous.day === day && previous.model === model) {
      this.shiftContribution(day, model, tokens, previous.tokens);
    } else {
      this.removeContribution(previous.day, previous.model, previous.tokens);
      this.addContribution(day, model, tokens, session, true);
    }
    previous.day = day;
    previous.model = model;
    previous.tokens = tokens;
  }

  private ingestTools(message: any, day: string): void {
    const content = message?.content;
    if (!Array.isArray(content)) {
      return;
    }
    for (let i = 0; i < content.length; i++) {
      const block = content[i];
      if (!block || block.type !== "tool_use" || typeof block.name !== "string") {
        continue;
      }
      const id =
        typeof block.id === "string"
          ? block.id
          : `${String(message?.id ?? "message")}#${i}`;
      if (this.toolIds.has(id)) {
        continue;
      }
      this.toolIds.add(id);
      const key = toolKey(block);
      this.aggregate.tools.set(key, (this.aggregate.tools.get(key) ?? 0) + 1);
      this.dayFor(day).toolCalls++;
    }
  }

  /**
   * A record with usage but no timestamp still counts; attribute it to the
   * file's last-write day rather than dropping tokens from the total.
   */
  private dayOf(ts: number | null): string {
    if (ts !== null) {
      return localDateKey(ts);
    }
    if (this.fallbackDay === null) {
      try {
        this.fallbackDay = localDateKey(fs.statSync(this.file).mtimeMs);
      } catch {
        this.fallbackDay = localDateKey(Date.now());
      }
    }
    return this.fallbackDay;
  }

  private dayFor(date: string): DayAggregate {
    let day = this.aggregate.days.get(date);
    if (!day) {
      day = {
        date,
        tokens: emptyCounts(),
        requests: 0,
        toolCalls: 0,
        sessions: new Set(),
        models: new Map(),
      };
      this.aggregate.days.set(date, day);
    }
    return day;
  }

  private addContribution(
    day: string,
    model: string,
    tokens: TokenCounts,
    session: string,
    countRequest: boolean,
  ): void {
    const target = this.dayFor(day);
    target.tokens.input += tokens.input;
    target.tokens.output += tokens.output;
    target.tokens.cacheRead += tokens.cacheRead;
    target.tokens.cacheCreation += tokens.cacheCreation;
    target.sessions.add(session);
    let m = target.models.get(model);
    if (!m) {
      m = { ...emptyCounts(), requests: 0 };
      target.models.set(model, m);
    }
    m.input += tokens.input;
    m.output += tokens.output;
    m.cacheRead += tokens.cacheRead;
    m.cacheCreation += tokens.cacheCreation;
    if (countRequest) {
      target.requests++;
      m.requests++;
    }
  }

  private shiftContribution(
    day: string,
    model: string,
    next: TokenCounts,
    previous: TokenCounts,
  ): void {
    const target = this.dayFor(day);
    target.tokens.input += next.input - previous.input;
    target.tokens.output += next.output - previous.output;
    target.tokens.cacheRead += next.cacheRead - previous.cacheRead;
    target.tokens.cacheCreation += next.cacheCreation - previous.cacheCreation;
    const m = target.models.get(model);
    if (m) {
      m.input += next.input - previous.input;
      m.output += next.output - previous.output;
      m.cacheRead += next.cacheRead - previous.cacheRead;
      m.cacheCreation += next.cacheCreation - previous.cacheCreation;
    }
  }

  private removeContribution(
    day: string,
    model: string,
    tokens: TokenCounts,
  ): void {
    const target = this.aggregate.days.get(day);
    if (!target) {
      return;
    }
    target.tokens.input -= tokens.input;
    target.tokens.output -= tokens.output;
    target.tokens.cacheRead -= tokens.cacheRead;
    target.tokens.cacheCreation -= tokens.cacheCreation;
    target.requests = Math.max(0, target.requests - 1);
    const m = target.models.get(model);
    if (m) {
      m.input -= tokens.input;
      m.output -= tokens.output;
      m.cacheRead -= tokens.cacheRead;
      m.cacheCreation -= tokens.cacheCreation;
      m.requests = Math.max(0, m.requests - 1);
      if (totalTokens(m) === 0 && m.requests === 0) {
        target.models.delete(model);
      }
    }
    if (
      totalTokens(target.tokens) === 0 &&
      target.requests === 0 &&
      target.toolCalls === 0
    ) {
      this.aggregate.days.delete(day);
    }
  }
}

export function serializeFile(
  aggregate: FileAggregate,
  size: number,
  mtimeMs: number,
): CachedFile {
  const days: Record<string, CachedDay> = {};
  for (const [date, day] of aggregate.days) {
    if (totalTokens(day.tokens) === 0 && day.toolCalls === 0) {
      continue;
    }
    const models: Record<string, [number, number, number, number, number]> = {};
    for (const [id, m] of day.models) {
      models[id] = [m.input, m.output, m.cacheRead, m.cacheCreation, m.requests];
    }
    days[date] = {
      i: day.tokens.input,
      o: day.tokens.output,
      cr: day.tokens.cacheRead,
      cc: day.tokens.cacheCreation,
      r: day.requests,
      t: day.toolCalls,
      s: [...day.sessions],
      m: models,
    };
  }
  const tools: Record<string, number> = {};
  for (const [key, count] of aggregate.tools) {
    tools[key] = count;
  }
  return { size, mtimeMs, days, tools, badLines: aggregate.badLines };
}

export function deserializeFile(cached: CachedFile): FileAggregate {
  const aggregate = emptyFileAggregate();
  aggregate.badLines = num(cached?.badLines);
  for (const [key, count] of Object.entries(cached?.tools ?? {})) {
    const n = num(count);
    if (n > 0) {
      aggregate.tools.set(key, n);
    }
  }
  for (const [date, day] of Object.entries(cached?.days ?? {})) {
    if (!day) {
      continue;
    }
    const models = new Map<string, ModelAggregate>();
    for (const [id, values] of Object.entries(day.m ?? {})) {
      if (!Array.isArray(values)) {
        continue;
      }
      const m: ModelAggregate = {
        input: num(values[0]),
        output: num(values[1]),
        cacheRead: num(values[2]),
        cacheCreation: num(values[3]),
        requests: num(values[4]),
      };
      if (totalTokens(m) > 0) {
        models.set(id, m);
      }
    }
    aggregate.days.set(date, {
      date,
      tokens: {
        input: num(day.i),
        output: num(day.o),
        cacheRead: num(day.cr),
        cacheCreation: num(day.cc),
      },
      requests: num(day.r),
      toolCalls: num(day.t),
      sessions: new Set(Array.isArray(day.s) ? day.s.filter((s) => typeof s === "string") : []),
      models,
    });
  }
  return aggregate;
}
