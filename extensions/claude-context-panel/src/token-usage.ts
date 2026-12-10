/**
 * Cross-project token usage, read once from every transcript Claude Code keeps
 * and cached on disk.
 *
 * The live panel parses one session for context and turn stats. This service
 * answers the wider question behind the status-bar figure and the Token Usage
 * page: how much was spent, per day and per model, across all projects — main
 * transcripts and subagent transcripts alike.
 *
 * Cache design: each transcript's contribution is stored with the size and
 * mtime it was parsed at. A file that has not changed is never reopened, so a
 * restart costs one `stat` per transcript instead of a full re-read. Files that
 * changed while VS Code was closed are re-parsed whole; files that grow while
 * it runs are read from their last complete line only. Token counts, not
 * dollars, are cached, so a price change reprices the same counts rather than
 * leaving stale costs behind.
 */

import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { estimateModelCost } from "./pricing";
import { PricingSource } from "./pricing-source";
import { claudeHome, escapeCwd } from "./scanner";
import {
  deserializeFile,
  localDateKey,
  serializeFile,
  totalTokens,
  TranscriptUsageParser,
  type CachedFile,
  type DayAggregate,
  type FileAggregate,
  type ModelAggregate,
  type TokenCounts,
} from "./usage-parse";

export interface UsageTokenSummary extends TokenCounts {
  total: number;
  /** Input + output + cache writes: what the model actually processed. */
  fresh: number;
}

export interface UsageModelDay {
  tokens: UsageTokenSummary;
  costUsd: number | null;
  requests: number;
}

export interface UsageDay {
  date: string;
  tokens: UsageTokenSummary;
  /** Sum of priced models, or null when no model that day had a price. */
  costUsd: number | null;
  requests: number;
  sessions: number;
  toolCalls: number;
  byModel: Record<string, UsageModelDay>;
  unpricedModels: string[];
}

export interface UsageModelTotal {
  id: string;
  label: string;
  tokens: UsageTokenSummary;
  costUsd: number | null;
  requests: number;
  /** First date this model was seen, `YYYY-MM-DD`. */
  firstSeen: string;
  unpriced: boolean;
}

export interface UsageTool {
  kind: "skill" | "plugin" | "tool";
  name: string;
  count: number;
}

export interface TodayUsage {
  date: string;
  tokens: UsageTokenSummary;
  costUsd: number | null;
  requests: number;
  sessions: number;
  toolCalls: number;
  models: number;
  /** Cache reads as a share of prompt tokens read or written, 0..1. */
  cacheHitRate: number;
  unpricedModels: string[];
}

export interface TokenUsageSnapshot {
  generatedAt: number;
  /** Active days within the last 371 days, oldest first. */
  days: UsageDay[];
  today: TodayUsage;
  totals: {
    tokens: UsageTokenSummary;
    costUsd: number | null;
    requests: number;
    sessions: number;
    activeDays: number;
    unpricedModels: string[];
  };
  streaks: { current: number; longest: number };
  models: UsageModelTotal[];
  tools: UsageTool[];
  scan: {
    files: number;
    projects: number;
    badLines: number;
    parsed: number;
    durationMs: number;
  };
}

interface GlobalDay {
  date: string;
  tokens: TokenCounts;
  requests: number;
  toolCalls: number;
  sessions: Set<string>;
  models: Map<string, ModelAggregate>;
}

interface FileRecord {
  path: string;
  size: number;
  mtimeMs: number;
  aggregate: FileAggregate;
  /**
   * Present only after this process parsed the file, which is what makes an
   * append-only update possible. A record restored from cache has no parser
   * until it changes; then it is re-read whole.
   */
  parser: TranscriptUsageParser | null;
}

interface UsageCache {
  version: number;
  writtenAt?: number;
  files: Record<string, CachedFile>;
}

const CACHE_VERSION = 2;
// 2 — drop the 2.1.32x stream-opening placeholder usage (see
//     TranscriptUsageParser.ingestLine); a v1 cache holds the inflated totals.
/** The page draws 53 weeks of heatmap; older days still count in the totals. */
const SNAPSHOT_DAY_LIMIT = 371;
/** Reparsing is cheap, but rewriting a multi-megabyte cache every tick is not. */
const CACHE_WRITE_INTERVAL_MS = 60_000;

function emptyCounts(): TokenCounts {
  return { input: 0, output: 0, cacheRead: 0, cacheCreation: 0 };
}

function emptyGlobalDay(date: string): GlobalDay {
  return {
    date,
    tokens: emptyCounts(),
    requests: 0,
    toolCalls: 0,
    sessions: new Set(),
    models: new Map(),
  };
}

/** Fold one transcript-day into the whole-history day it belongs to. */
function mergeFileDay(into: GlobalDay, from: DayAggregate): void {
  addCounts(into.tokens, from.tokens);
  into.requests += from.requests;
  into.toolCalls += from.toolCalls;
  for (const session of from.sessions) {
    into.sessions.add(session);
  }
  for (const [model, usage] of from.models) {
    let target = into.models.get(model);
    if (!target) {
      target = {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheCreation: 0,
        requests: 0,
      };
      into.models.set(model, target);
    }
    addCounts(target, usage);
    target.requests += usage.requests;
  }
}

function summaryOf(t: TokenCounts): UsageTokenSummary {
  return {
    input: t.input,
    output: t.output,
    cacheRead: t.cacheRead,
    cacheCreation: t.cacheCreation,
    total: totalTokens(t),
    fresh: t.input + t.output + t.cacheCreation,
  };
}

function addCounts(into: TokenCounts, from: TokenCounts): void {
  into.input += from.input;
  into.output += from.output;
  into.cacheRead += from.cacheRead;
  into.cacheCreation += from.cacheCreation;
}

function keyToDate(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

function shiftKey(key: string, days: number): string {
  const d = keyToDate(key);
  d.setDate(d.getDate() + days);
  return localDateKey(d.getTime());
}

function cutoffKey(days: number): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - (days - 1));
  return localDateKey(d.getTime());
}

const ACRONYMS = new Set(["gpt", "glm"]);

/** "claude-opus-5-5-20260101" → "Opus 5.5", matching the reference page. */
export function formatModelName(model: string): string {
  const parts = model
    .replace(/^claude-/i, "")
    .replace(/-\d{8}$/, "")
    .split("-")
    .filter(Boolean);
  const words: string[] = [];
  for (const part of parts) {
    const previous = words[words.length - 1];
    if (
      /^\d{1,2}$/.test(part) &&
      previous !== undefined &&
      /^\d{1,2}(\.\d{1,2})*$/.test(previous)
    ) {
      words[words.length - 1] = `${previous}.${part}`;
    } else {
      words.push(part);
    }
  }
  return words
    .map((word) =>
      ACRONYMS.has(word.toLowerCase())
        ? word.toUpperCase()
        : word.replace(/^\w/, (char) => char.toUpperCase()),
    )
    .join(" ");
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Every `.jsonl` under the projects tree except workflow journals. */
function collectTranscripts(): { files: string[]; projects: number } {
  const root = path.join(claudeHome(), "projects");
  const files: string[] = [];
  let projects = 0;
  const walk = (dir: string, depth: number): void => {
    if (depth > 6) {
      return;
    }
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "memory") {
          continue;
        }
        if (depth === 0) {
          projects++;
        }
        walk(full, depth + 1);
      } else if (
        entry.isFile() &&
        entry.name.endsWith(".jsonl") &&
        entry.name !== "journal.jsonl"
      ) {
        files.push(full);
      }
    }
  };
  walk(root, 0);
  return { files, projects };
}

function toolRows(tools: Map<string, number>): UsageTool[] {
  const rows: UsageTool[] = [];
  for (const [key, count] of tools) {
    if (count <= 0) {
      continue;
    }
    const split = key.indexOf(":");
    const kind = key.slice(0, split) as UsageTool["kind"];
    const name = key.slice(split + 1);
    if (kind !== "skill" && kind !== "plugin" && kind !== "tool") {
      continue;
    }
    rows.push({ kind, name, count });
  }
  rows.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  // Keep every row: the page filters to skills and MCP servers, and a
  // built-in tool with a high count must not crowd them out of a fixed slice.
  return rows;
}

export class TokenUsageService implements vscode.Disposable {
  private readonly pricing: PricingSource;
  private readonly cachePath: string;
  private readonly files = new Map<string, FileRecord>();
  private globalDays = new Map<string, GlobalDay>();
  private globalTools = new Map<string, number>();
  private badLines = 0;
  private projectCount = 0;
  private cacheLoaded = false;
  private cacheDirty = false;
  private lastCacheWrite = 0;
  private lastSnapshot: TokenUsageSnapshot | null = null;
  private lastTodayKey = "";
  private inflight: Promise<TokenUsageSnapshot> | null = null;
  private disposed = false;
  private loggedFirstScan = false;
  private readonly changeListeners = new Set<() => void>();
  private readonly progressListeners = new Set<() => void>();

  constructor(
    context: vscode.ExtensionContext,
    private readonly log: (m: string) => void,
    pricing?: PricingSource,
  ) {
    // Share the panel's price source when one exists: two sources would each
    // fetch the same public model list on first run.
    this.pricing = pricing ?? new PricingSource(context, log);
    this.cachePath = path.join(
      context.globalStorageUri.fsPath,
      "token-usage-cache.json",
    );
  }

  /** The latest complete snapshot, or null while the first scan runs. */
  get snapshot(): TokenUsageSnapshot | null {
    return this.lastSnapshot;
  }

  onDidChange(listener: () => void): vscode.Disposable {
    this.changeListeners.add(listener);
    return { dispose: () => this.changeListeners.delete(listener) };
  }

  /** Fired as the first scan progresses, so the status bar can fill in early. */
  onDidProgress(listener: () => void): vscode.Disposable {
    this.progressListeners.add(listener);
    return { dispose: () => this.progressListeners.delete(listener) };
  }

  /** Today's figure straight from the current aggregate, for progress paints. */
  todayUsage(): TodayUsage {
    return this.buildToday(localDateKey(Date.now()));
  }

  /**
   * Today's figure for one workspace, restricted to the Claude project
   * directory that the CLI derives from its cwd. The page stays machine-wide;
   * this is only the status bar's narrower question.
   */
  todayUsageForProject(cwd: string): TodayUsage {
    const key = localDateKey(Date.now());
    return this.buildTodayFrom(this.projectDay(key, escapeCwd(cwd)), key);
  }

  async refresh(force = false): Promise<TokenUsageSnapshot> {
    if (this.disposed) {
      return this.lastSnapshot ?? this.emptySnapshot();
    }
    if (this.inflight) {
      const current = await this.inflight;
      if (!force) {
        return current;
      }
    }
    const task = this.scan(force);
    this.inflight = task;
    try {
      return await task;
    } catch (e) {
      this.log(`token usage scan failed: ${String(e)}`);
      throw e;
    } finally {
      if (this.inflight === task) {
        this.inflight = null;
      }
    }
  }

  private async scan(force: boolean): Promise<TokenUsageSnapshot> {
    const started = Date.now();
    const pricingChanged = this.pricing.update();
    await this.ensureCache();
    // Cached files are enough to paint the status bar immediately; the walk
    // below then corrects anything that changed since the last process.
    this.rebuild();
    this.notifyProgress();

    const { files, projects } = collectTranscripts();
    this.projectCount = projects;
    const entries: Array<{ file: string; size: number; mtimeMs: number }> = [];
    for (const file of files) {
      try {
        const st = fs.statSync(file);
        entries.push({ file, size: st.size, mtimeMs: st.mtimeMs });
      } catch {
        /* a transcript that vanished between readdir and stat */
      }
    }
    entries.sort(
      (a, b) => b.mtimeMs - a.mtimeMs || a.file.localeCompare(b.file),
    );

    const seen = new Set<string>();
    let parsed = 0;
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]!;
      seen.add(entry.file);
      const record = this.files.get(entry.file);
      if (!record) {
        const parser = new TranscriptUsageParser(entry.file);
        parser.update();
        this.files.set(entry.file, {
          path: entry.file,
          size: entry.size,
          mtimeMs: entry.mtimeMs,
          aggregate: parser.aggregate,
          parser,
        });
        this.cacheDirty = true;
        parsed++;
      } else if (record.parser) {
        if (entry.size === record.size && entry.mtimeMs === record.mtimeMs) {
          continue;
        }
        if (entry.size > record.size) {
          record.parser.update();
        } else {
          // Truncated, rotated, or rewritten at the same size: the old cursor
          // would read the middle of a line or miss the new content, so start
          // this file over.
          const parser = new TranscriptUsageParser(entry.file);
          parser.update();
          record.parser = parser;
          record.aggregate = parser.aggregate;
        }
        record.size = entry.size;
        record.mtimeMs = entry.mtimeMs;
        this.cacheDirty = true;
        parsed++;
      } else if (record.size !== entry.size || record.mtimeMs !== entry.mtimeMs) {
        // Restored from cache and changed since: re-read it whole, since the
        // cache kept totals but not the message ids append parsing would need.
        const parser = new TranscriptUsageParser(entry.file);
        parser.update();
        record.parser = parser;
        record.aggregate = parser.aggregate;
        record.size = entry.size;
        record.mtimeMs = entry.mtimeMs;
        this.cacheDirty = true;
        parsed++;
      }

      // Yield between small groups so a cold scan of hundreds of megabytes
      // cannot freeze the extension host. The status bar reads the partial
      // aggregate from todayUsage() on each progress event.
      if (i % 8 === 7) {
        this.rebuild();
        this.notifyProgress();
        await yieldToEventLoop();
      }
    }

    let removed = false;
    for (const known of [...this.files.keys()]) {
      if (!seen.has(known)) {
        this.files.delete(known);
        removed = true;
        this.cacheDirty = true;
      }
    }

    this.rebuild();
    const todayKey = localDateKey(Date.now());
    const changed =
      force ||
      parsed > 0 ||
      removed ||
      pricingChanged ||
      !this.lastSnapshot ||
      todayKey !== this.lastTodayKey;
    if (!changed && this.lastSnapshot) {
      this.maybeSaveCache();
      return this.lastSnapshot;
    }

    const snapshot = this.buildSnapshot(started, parsed);
    this.lastSnapshot = snapshot;
    this.lastTodayKey = todayKey;
    this.maybeSaveCache();
    if (!this.loggedFirstScan) {
      this.loggedFirstScan = true;
      this.log(
        `token usage: ${snapshot.scan.files} files, ${snapshot.totals.activeDays} active days, ${snapshot.totals.tokens.total} tokens`,
      );
    }
    for (const listener of this.changeListeners) {
      listener();
    }
    return snapshot;
  }

  /** Merge every file's contribution into whole-history maps. */
  private rebuild(): void {
    const days = new Map<string, GlobalDay>();
    const tools = new Map<string, number>();
    let badLines = 0;
    for (const record of this.files.values()) {
      badLines += record.aggregate.badLines;
      for (const [key, count] of record.aggregate.tools) {
        tools.set(key, (tools.get(key) ?? 0) + count);
      }
      for (const [date, fileDay] of record.aggregate.days) {
        let day = days.get(date);
        if (!day) {
          day = emptyGlobalDay(date);
          days.set(date, day);
        }
        mergeFileDay(day, fileDay);
      }
    }
    this.globalDays = days;
    this.globalTools = tools;
    this.badLines = badLines;
  }

  private buildSnapshot(started: number, parsed: number): TokenUsageSnapshot {
    const allDays = [...this.globalDays.values()];
    const modelTotals = new Map<string, ModelAggregate>();
    const firstSeen = new Map<string, string>();
    const sessionIds = new Set<string>();
    const totals: TokenCounts = emptyCounts();
    let requests = 0;
    let activeDays = 0;

    for (const day of allDays) {
      addCounts(totals, day.tokens);
      requests += day.requests;
      if (totalTokens(day.tokens) > 0) {
        activeDays++;
      }
      for (const session of day.sessions) {
        sessionIds.add(session);
      }
      for (const [model, usage] of day.models) {
        let target = modelTotals.get(model);
        if (!target) {
          target = {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheCreation: 0,
            requests: 0,
          };
          modelTotals.set(model, target);
        }
        addCounts(target, usage);
        target.requests += usage.requests;
        const seen = firstSeen.get(model);
        if (seen === undefined || day.date < seen) {
          firstSeen.set(model, day.date);
        }
      }
    }

    const models: UsageModelTotal[] = [];
    const unpricedAll = new Set<string>();
    let pricedTotal = 0;
    let anyPriced = false;
    for (const [id, usage] of modelTotals) {
      const cost = estimateModelCost(id, usage);
      if (cost === null) {
        unpricedAll.add(id);
      } else {
        pricedTotal += cost;
        anyPriced = true;
      }
      models.push({
        id,
        label: formatModelName(id),
        tokens: summaryOf(usage),
        costUsd: cost,
        requests: usage.requests,
        firstSeen: firstSeen.get(id) ?? "",
        unpriced: cost === null,
      });
    }
    models.sort(
      (a, b) => b.tokens.total - a.tokens.total || a.id.localeCompare(b.id),
    );

    const cutoff = cutoffKey(SNAPSHOT_DAY_LIMIT);
    const days = allDays
      .filter((day) => day.date >= cutoff)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map((day) => this.buildDay(day));

    const dates = allDays
      .filter((day) => totalTokens(day.tokens) > 0)
      .map((day) => day.date)
      .sort();

    return {
      generatedAt: Date.now(),
      days,
      today: this.buildToday(localDateKey(Date.now())),
      totals: {
        tokens: summaryOf(totals),
        costUsd: anyPriced ? pricedTotal : null,
        requests,
        sessions: sessionIds.size,
        activeDays,
        unpricedModels: [...unpricedAll],
      },
      streaks: streaksOf(dates),
      models,
      tools: toolRows(this.globalTools),
      scan: {
        files: this.files.size,
        projects: this.projectCount,
        badLines: this.badLines,
        parsed,
        durationMs: Date.now() - started,
      },
    };
  }

  private buildDay(day: GlobalDay): UsageDay {
    const byModel: Record<string, UsageModelDay> = {};
    const unpriced: string[] = [];
    let cost = 0;
    let priced = false;
    for (const [id, usage] of day.models) {
      const modelCost = estimateModelCost(id, usage);
      byModel[id] = {
        tokens: summaryOf(usage),
        costUsd: modelCost,
        requests: usage.requests,
      };
      if (modelCost === null) {
        unpriced.push(id);
      } else {
        cost += modelCost;
        priced = true;
      }
    }
    return {
      date: day.date,
      tokens: summaryOf(day.tokens),
      costUsd: priced ? cost : null,
      requests: day.requests,
      sessions: day.sessions.size,
      toolCalls: day.toolCalls,
      byModel,
      unpricedModels: unpriced,
    };
  }

  /**
   * Merge today's contribution of every transcript under one escaped project
   * directory. Subagent transcripts sit several levels deeper but still carry
   * the project slug as their first segment, so the path is the authority here
   * rather than each record's cwd.
   */
  private projectDay(key: string, slug: string): GlobalDay | undefined {
    const root = path.join(claudeHome(), "projects");
    let day: GlobalDay | undefined;
    for (const record of this.files.values()) {
      const relative = path.relative(root, record.path);
      if (
        !relative ||
        relative.startsWith("..") ||
        path.isAbsolute(relative) ||
        relative.split(path.sep)[0] !== slug
      ) {
        continue;
      }
      const fileDay = record.aggregate.days.get(key);
      if (!fileDay) {
        continue;
      }
      if (!day) {
        day = emptyGlobalDay(key);
      }
      mergeFileDay(day, fileDay);
    }
    return day;
  }

  private buildToday(key: string): TodayUsage {
    return this.buildTodayFrom(this.globalDays.get(key), key);
  }

  private buildTodayFrom(
    day: GlobalDay | undefined,
    key: string,
  ): TodayUsage {
    if (!day) {
      return {
        date: key,
        tokens: summaryOf(emptyCounts()),
        costUsd: null,
        requests: 0,
        sessions: 0,
        toolCalls: 0,
        models: 0,
        cacheHitRate: 0,
        unpricedModels: [],
      };
    }
    const snapshot = this.buildDay(day);
    const denom =
      day.tokens.cacheRead + day.tokens.input + day.tokens.cacheCreation;
    return {
      date: key,
      tokens: snapshot.tokens,
      costUsd: snapshot.costUsd,
      requests: snapshot.requests,
      sessions: snapshot.sessions,
      toolCalls: snapshot.toolCalls,
      models: day.models.size,
      cacheHitRate: denom > 0 ? day.tokens.cacheRead / denom : 0,
      unpricedModels: snapshot.unpricedModels,
    };
  }

  private emptySnapshot(): TokenUsageSnapshot {
    const key = localDateKey(Date.now());
    return {
      generatedAt: Date.now(),
      days: [],
      today: {
        date: key,
        tokens: summaryOf(emptyCounts()),
        costUsd: null,
        requests: 0,
        sessions: 0,
        toolCalls: 0,
        models: 0,
        cacheHitRate: 0,
        unpricedModels: [],
      },
      totals: {
        tokens: summaryOf(emptyCounts()),
        costUsd: null,
        requests: 0,
        sessions: 0,
        activeDays: 0,
        unpricedModels: [],
      },
      streaks: { current: 0, longest: 0 },
      models: [],
      tools: [],
      scan: {
        files: 0,
        projects: 0,
        badLines: 0,
        parsed: 0,
        durationMs: 0,
      },
    };
  }

  private async ensureCache(): Promise<void> {
    if (this.cacheLoaded) {
      return;
    }
    this.cacheLoaded = true;
    let raw: string;
    try {
      raw = await fs.promises.readFile(this.cachePath, "utf8");
    } catch {
      return;
    }
    let parsed: UsageCache;
    try {
      parsed = JSON.parse(raw) as UsageCache;
    } catch {
      this.log("token usage cache unreadable; rebuilding from transcripts");
      return;
    }
    if (parsed?.version !== CACHE_VERSION || !parsed.files) {
      return;
    }
    for (const [file, cached] of Object.entries(parsed.files)) {
      if (!cached || typeof cached.size !== "number") {
        continue;
      }
      this.files.set(file, {
        path: file,
        size: cached.size,
        mtimeMs: typeof cached.mtimeMs === "number" ? cached.mtimeMs : 0,
        aggregate: deserializeFile(cached),
        parser: null,
      });
    }
  }

  private maybeSaveCache(): void {
    if (!this.cacheDirty || !this.cacheLoaded) {
      return;
    }
    const now = Date.now();
    if (this.lastCacheWrite && now - this.lastCacheWrite < CACHE_WRITE_INTERVAL_MS) {
      return;
    }
    this.writeCache();
  }

  private writeCache(): void {
    const files: Record<string, CachedFile> = {};
    for (const record of this.files.values()) {
      files[record.path] = serializeFile(
        record.aggregate,
        record.size,
        record.mtimeMs,
      );
    }
    const payload: UsageCache = {
      version: CACHE_VERSION,
      writtenAt: Date.now(),
      files,
    };
    try {
      fs.mkdirSync(path.dirname(this.cachePath), { recursive: true });
      const tmp = `${this.cachePath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload), "utf8");
      fs.renameSync(tmp, this.cachePath);
      this.cacheDirty = false;
      this.lastCacheWrite = Date.now();
    } catch (e) {
      this.log(`token usage cache write failed: ${String(e)}`);
    }
  }

  private notifyProgress(): void {
    for (const listener of this.progressListeners) {
      listener();
    }
  }

  /** Write any pending cache immediately; used on extension shutdown. */
  flush(): void {
    if (this.cacheDirty && this.cacheLoaded) {
      this.writeCache();
    }
  }

  dispose(): void {
    this.disposed = true;
    this.flush();
    this.changeListeners.clear();
    this.progressListeners.clear();
  }
}

/** Current and longest run of consecutive days with any usage. */
function streaksOf(sortedDates: string[]): { current: number; longest: number } {
  if (sortedDates.length === 0) {
    return { current: 0, longest: 0 };
  }
  let longest = 1;
  let run = 1;
  for (let i = 1; i < sortedDates.length; i++) {
    if (shiftKey(sortedDates[i - 1]!, 1) === sortedDates[i]) {
      run++;
      longest = Math.max(longest, run);
    } else {
      run = 1;
    }
  }
  const today = localDateKey(Date.now());
  const yesterday = shiftKey(today, -1);
  const last = sortedDates[sortedDates.length - 1]!;
  if (last !== today && last !== yesterday) {
    return { current: 0, longest };
  }
  let current = 0;
  let cursor = last;
  const set = new Set(sortedDates);
  while (set.has(cursor)) {
    current++;
    cursor = shiftKey(cursor, -1);
  }
  return { current, longest };
}
