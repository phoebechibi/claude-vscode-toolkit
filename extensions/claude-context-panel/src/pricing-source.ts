import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import {
  normalizeModelId,
  priceOverridesVersion,
  setPriceOverrides,
  type ModelRates,
} from "./pricing";
import type { PricingStatus } from "./types";

const CFG = "claudeContextPanel";
const DEFAULT_FILE = "~/.claude/context-panel-pricing.json";
const DEFAULT_URL = "https://openrouter.ai/api/v1/models";

interface CacheFile {
  fetchedAt?: number;
  source?: string;
  models?: Record<string, ModelRates>;
}

/**
 * Third-party model prices.
 *
 * Two sources, both optional:
 *  - a local JSON file the user owns, keyed by model id, in USD per million
 *    tokens (`input`, `output`, `cacheRead`, `cacheWrite`);
 *  - a cached fetch of a public model list (OpenRouter by default), refreshed
 *    on a TTL. Official provider pricing pages have no stable machine-readable
 *    endpoint, so an aggregator is the practical automatic source; the local
 *    file is the exact-official-price escape hatch.
 *
 * The fetch is a single public HTTPS GET per refresh period — no session data,
 * no identifiers — and the result is cached on disk, so restarts do not
 * re-fetch. `claudeContextPanel.pricingFetch: false` keeps the extension
 * entirely offline.
 */
export class PricingSource {
  private lastVersion = 0;
  private lastCheck = 0;
  private fetching = false;
  private lastFetchAttempt = 0;
  private userMtime = -1;
  private cacheMtime = -1;
  private cache: CacheFile = {};
  private userRates: Record<string, ModelRates> = {};

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly log: (m: string) => void,
  ) {
    this.loadFiles();
    this.lastVersion = priceOverridesVersion();
  }

  /** Reload changed files, maybe fetch, and report whether prices changed. */
  update(): boolean {
    const now = Date.now();
    if (now - this.lastCheck > 1000) {
      this.lastCheck = now;
      this.loadFiles();
      this.maybeFetch();
    }
    const version = priceOverridesVersion();
    if (version !== this.lastVersion) {
      this.lastVersion = version;
      return true;
    }
    return false;
  }

  status(): PricingStatus {
    const userFile = this.userFilePath();
    const fileCount = Object.keys(this.userRates).length;
    const cacheCount = Object.keys(this.cache.models ?? {}).length;
    return {
      source:
        fileCount && cacheCount
          ? "file+cache"
          : fileCount
            ? "file"
            : cacheCount
              ? "cache"
              : "builtin",
      overrideCount: fileCount + cacheCount,
      fetchedAt: typeof this.cache.fetchedAt === "number" ? this.cache.fetchedAt : null,
      userFile,
      fetchEnabled: this.fetchEnabled(),
    };
  }

  // ---------- local files ----------

  private userFilePath(): string {
    const configured = vscode.workspace
      .getConfiguration(CFG)
      .get<string>("pricingFile", DEFAULT_FILE)
      .trim();
    const expanded = configured.startsWith("~")
      ? path.join(os.homedir(), configured.slice(1))
      : configured;
    return expanded || path.join(os.homedir(), ".claude", "context-panel-pricing.json");
  }

  private cachePath(): string {
    return path.join(this.context.globalStorageUri.fsPath, "pricing-cache.json");
  }

  private loadFiles(): void {
    const userFile = this.userFilePath();
    const userStat = statMtime(userFile);
    let dirty = false;
    if (userStat !== this.userMtime) {
      this.userMtime = userStat;
      this.userRates = userStat >= 0 ? parseRateMap(readJson(userFile)) : {};
      dirty = true;
    }

    const cachePath = this.cachePath();
    const cacheStat = statMtime(cachePath);
    if (cacheStat !== this.cacheMtime) {
      this.cacheMtime = cacheStat;
      this.cache = cacheStat >= 0 ? parseCache(readJson(cachePath)) : {};
      dirty = true;
    }
    if (!dirty) {
      // Called on every refresh; re-indexing a 400-model table each tick would
      // be pure waste.
      return;
    }

    const merged: Record<string, ModelRates> = {};
    for (const [id, rates] of Object.entries(this.cache.models ?? {})) {
      merged[normalizeModelId(id)] = rates;
    }
    // The user's file is authoritative: it is how an official rate card is
    // pinned without waiting for (or trusting) an aggregator.
    for (const [id, rates] of Object.entries(this.userRates)) {
      merged[normalizeModelId(id)] = rates;
    }
    setPriceOverrides(merged);
  }

  // ---------- optional fetch ----------

  private fetchEnabled(): boolean {
    return vscode.workspace.getConfiguration(CFG).get<boolean>("pricingFetch", true);
  }

  private refreshHours(): number {
    const n = vscode.workspace
      .getConfiguration(CFG)
      .get<number>("pricingRefreshHours", 24);
    return Number.isFinite(n) && n > 0 ? n : 24;
  }

  private maybeFetch(): void {
    if (!this.fetchEnabled() || this.fetching) {
      return;
    }
    const now = Date.now();
    const fetchedAt = typeof this.cache.fetchedAt === "number" ? this.cache.fetchedAt : 0;
    if (fetchedAt && now - fetchedAt < this.refreshHours() * 3600_000) {
      return;
    }
    // A failed fetch must not be retried on every 1s tick.
    if (now - this.lastFetchAttempt < 60_000) {
      return;
    }
    this.lastFetchAttempt = now;
    this.fetching = true;

    const url = vscode.workspace
      .getConfiguration(CFG)
      .get<string>("pricingUrl", DEFAULT_URL)
      .trim() || DEFAULT_URL;

    void this.fetchAndCache(url)
      .then((ok) => {
        if (ok) {
          // Re-read the file we just wrote; the version bump triggers a re-price.
          this.cacheMtime = -1;
          this.loadFiles();
        }
      })
      .catch((e) => this.log(`pricing fetch failed: ${String(e)}`))
      .finally(() => {
        this.fetching = false;
      });
  }

  private async fetchAndCache(url: string): Promise<boolean> {
    if (typeof fetch !== "function") {
      this.log("pricing fetch skipped: no fetch() in this host");
      return false;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    let payload: unknown;
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: { accept: "application/json" },
      });
      if (!res.ok) {
        this.log(`pricing fetch HTTP ${res.status}`);
        return false;
      }
      payload = await res.json();
    } finally {
      clearTimeout(timer);
    }

    const models = parseModelList(payload);
    const count = Object.keys(models).length;
    if (!count) {
      this.log("pricing fetch returned no usable models; keeping the old cache");
      return false;
    }

    const cache: CacheFile = {
      fetchedAt: Date.now(),
      source: url,
      models,
    };
    try {
      const target = this.cachePath();
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const tmp = `${target}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cache), "utf8");
      fs.renameSync(tmp, target);
    } catch (e) {
      this.log(`pricing cache write failed: ${String(e)}`);
      return false;
    }
    this.log(`pricing fetch: ${count} models from ${url}`);
    return true;
  }
}

// ---------- parsing ----------

function parseCache(raw: unknown): CacheFile {
  if (!raw || typeof raw !== "object") {
    return {};
  }
  const obj = raw as any;
  return {
    fetchedAt: typeof obj.fetchedAt === "number" ? obj.fetchedAt : undefined,
    source: typeof obj.source === "string" ? obj.source : undefined,
    models: parseRateMap(obj.models),
  };
}

/**
 * Accept an OpenRouter-style list or a simple `{model: rates}` map.
 *
 * OpenRouter prices are per token as decimal strings; the local format is
 * USD per million tokens, which is what the built-in table uses.
 */
function parseModelList(payload: unknown): Record<string, ModelRates> {
  const obj = payload as any;
  if (Array.isArray(obj?.data)) {
    const out: Record<string, ModelRates> = {};
    for (const item of obj.data) {
      const id = typeof item?.id === "string" ? item.id : "";
      const pricing = item?.pricing;
      if (!id || !pricing) {
        continue;
      }
      const input = perToken(pricing.prompt);
      const output = perToken(pricing.completion);
      if (input === null || output === null) {
        continue;
      }
      out[normalizeModelId(id)] = {
        input,
        output,
        cacheRead: perToken(pricing.input_cache_read) ?? input,
        cacheWrite: perToken(pricing.input_cache_write) ?? input,
      };
      if (Object.keys(out).length >= 5000) {
        break;
      }
    }
    return out;
  }
  return parseRateMap(obj?.models ?? obj);
}

/** Per-million-token map, validating every field. Negative rates are dropped. */
function parseRateMap(raw: unknown): Record<string, ModelRates> {
  if (!raw || typeof raw !== "object") {
    return {};
  }
  const out: Record<string, ModelRates> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    const rates = parseRates(value);
    if (rates && id.trim()) {
      out[id.trim()] = rates;
    }
  }
  return out;
}

function parseRates(value: unknown): ModelRates | null {
  const v = value as any;
  if (!v || typeof v !== "object") {
    return null;
  }
  const num = (n: unknown): number | null => {
    const x = typeof n === "string" ? Number(n) : n;
    return typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : null;
  };
  // `input`/`cacheRead` are the local names; `prompt`/`input_cache_read` the
  // OpenRouter names, so a hand-written file can copy either shape.
  const input = num(v.input ?? v.prompt);
  const output = num(v.output ?? v.completion);
  if (input === null || output === null) {
    return null;
  }
  return {
    input,
    output,
    cacheRead: num(v.cacheRead ?? v.input_cache_read) ?? input,
    cacheWrite: num(v.cacheWrite ?? v.input_cache_write) ?? input,
  };
}

/** OpenRouter per-token decimal string -> USD per million tokens. */
function perToken(v: unknown): number | null {
  const x = typeof v === "string" ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(x) && x >= 0 ? x * 1_000_000 : null;
}

function statMtime(p: string): number {
  try {
    return fs.statSync(p).mtimeMs;
  } catch {
    return -1;
  }
}

function readJson(p: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}
