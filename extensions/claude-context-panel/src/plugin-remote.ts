import { execFileSync } from "child_process";
import * as https from "https";
import * as path from "path";
import { URL } from "url";
import type { Agent } from "http";
import { HttpsProxyAgent } from "https-proxy-agent";
import { claudeHome } from "./scanner";
import { readJsonFile } from "./json-file";
import {
  readCatalogPluginDetails,
  readMarkdownMeta,
  type PluginAgentInfo,
  type PluginCommandInfo,
  type PluginDetails,
  type PluginHookInfo,
  type PluginMcpInfo,
  type PluginSkillInfo,
} from "./plugin-config";

/**
 * On-demand component details for marketplace plugins that are not installed
 * and whose source is a remote git repository.
 *
 * The marketplace entry names the repository; only a handful of small files
 * are fetched (component markdown frontmatter plus hooks/mcp JSON). Nothing is
 * cloned and nothing is written to disk. Results are cached in memory for the
 * session, keyed by repository revision, so reopening a detail page is free.
 *
 * GitHub is the only supported host: it is where the official catalogue's
 * remote entries live, and it offers immutable raw URLs by SHA. Other sources
 * simply fall back to the catalogue's component names.
 */

const RAW_BASE = "https://raw.githubusercontent.com";
const API_BASE = "https://api.github.com";
const CACHE_TTL_OK = 10 * 60 * 1000;
const CACHE_TTL_FAIL = 60 * 1000;
const MAX_CACHE = 40;
const MAX_FILES = 80;
const MAX_FILE_BYTES = 512 * 1024;
const CONCURRENCY = 6;

interface RemoteTarget {
  /** `owner/repo`. */
  repo: string;
  /** Commit SHA when the entry has one, else a tag/branch name. */
  ref: string;
  /** Subdirectory inside the repository, or "". */
  subdir: string;
}

interface RemoteLayout {
  agentDirs: string[];
  skillDirs: string[];
  commandDirs: string[];
}

interface CacheEntry {
  at: number;
  details: PluginDetails | null;
}

const cache = new Map<string, CacheEntry>();

/** VS Code's `http.proxy`, when set; otherwise the usual proxy env vars. */
let configuredProxy = "";
let proxyAgent: Agent | undefined;
let proxyAgentFor = "";

export function configurePluginRemote(options: { proxyUrl?: string }): void {
  const next = options.proxyUrl?.trim() ?? "";
  if (next !== configuredProxy) {
    configuredProxy = next;
    proxyAgent = undefined;
    proxyAgentFor = "";
  }
}

let systemProxyChecked = false;
let systemProxy = "";

/**
 * macOS system proxy, for VS Code launched from the Dock.
 *
 * A GUI-launched app does not inherit the shell's HTTPS_PROXY. `scutil
 * --proxy` is the same setting Safari and the system use; only an HTTP(S)
 * proxy is read (HttpsProxyAgent cannot tunnel SOCKS).
 */
function macSystemProxy(): string {
  if (systemProxyChecked) {
    return systemProxy;
  }
  systemProxyChecked = true;
  try {
    const out = execFileSync("/usr/sbin/scutil", ["--proxy"], {
      encoding: "utf8",
      timeout: 2000,
    });
    const enabled = (key: string): boolean =>
      new RegExp(`^\\s*${key}\\s*:\\s*1\\s*$`, "m").test(out);
    const value = (key: string): string =>
      out.match(new RegExp(`^\\s*${key}\\s*:\\s*(\\S+)\\s*$`, "m"))?.[1] ?? "";
    const httpsHost = value("HTTPSProxy");
    const httpsPort = value("HTTPSPort");
    if (enabled("HTTPSEnable") && httpsHost && httpsPort) {
      systemProxy = `http://${httpsHost}:${httpsPort}`;
    } else {
      const httpHost = value("HTTPProxy");
      const httpPort = value("HTTPPort");
      if (enabled("HTTPEnable") && httpHost && httpPort) {
        systemProxy = `http://${httpHost}:${httpPort}`;
      }
    }
  } catch {
    /* no system proxy */
  }
  return systemProxy;
}

function proxyUrl(): string {
  return (
    configuredProxy ||
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    (process.platform === "darwin" ? macSystemProxy() : "")
  );
}

function bypassProxy(host: string): boolean {
  const noProxy = process.env.NO_PROXY || process.env.no_proxy || "";
  return noProxy
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .some((entry) => {
      if (entry === "*") {
        return true;
      }
      const bare = entry.replace(/^\./, "");
      return host === bare || host.endsWith(`.${bare}`);
    });
}

function agentFor(host: string): Agent | undefined {
  const proxy = proxyUrl();
  if (!proxy || bypassProxy(host)) {
    return undefined;
  }
  if (proxyAgent && proxyAgentFor === proxy) {
    return proxyAgent;
  }
  try {
    proxyAgent = new HttpsProxyAgent(proxy) as unknown as Agent;
    proxyAgentFor = proxy;
  } catch {
    proxyAgent = undefined;
    proxyAgentFor = proxy;
  }
  return proxyAgent;
}

function splitSpec(spec: string): { name: string; marketplace: string } {
  const at = spec.lastIndexOf("@");
  return at > 0
    ? { name: spec.slice(0, at), marketplace: spec.slice(at + 1) }
    : { name: spec, marketplace: "" };
}

function parseGithubRepo(url: unknown): string | null {
  if (typeof url !== "string") {
    return null;
  }
  const m = url
    .trim()
    .match(
      /^(?:git@github\.com:|(?:https?|git\+https?|git):\/\/(?:www\.)?github\.com\/)([^/\s]+)\/([^/\s#?]+?)(?:\.git)?(?:[#?].*)?$/i,
    );
  return m ? `${m[1]}/${m[2]}` : null;
}

function targetFromSource(source: any): RemoteTarget | null {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    return null;
  }
  const text = (v: unknown): string =>
    typeof v === "string" && v.trim() ? v.trim() : "";
  const subdir = (v: unknown): string => {
    if (typeof v !== "string") {
      return "";
    }
    const n = path.posix.normalize(v.replace(/^\.?\//, "")).replace(/\/+$/, "");
    return n === "." || n.startsWith("..") ? "" : n;
  };
  switch (source.source) {
    case "git-subdir":
    case "git":
    case "url": {
      const repo = parseGithubRepo(source.url);
      if (!repo) {
        return null;
      }
      return {
        repo,
        ref: text(source.sha) || text(source.ref) || "HEAD",
        subdir: subdir(source.path),
      };
    }
    case "github": {
      const repo = text(source.repo).replace(/\.git$/, "");
      if (!/^[^/\s]+\/[^/\s]+$/.test(repo)) {
        return null;
      }
      return {
        repo,
        ref: text(source.sha) || text(source.ref) || "HEAD",
        subdir: subdir(source.path),
      };
    }
    default:
      return null;
  }
}

/** Resolve a marketplace entry's declared source to a GitHub target. */
function resolveTarget(spec: string): RemoteTarget | null {
  const { name, marketplace } = splitSpec(spec);
  if (!name || !marketplace) {
    return null;
  }
  const known = readJsonFile(
    path.join(claudeHome(), "plugins", "known_marketplaces.json"),
  );
  const location = known?.[marketplace]?.installLocation;
  if (typeof location !== "string" || !location) {
    return null;
  }
  const manifest = readJsonFile(
    path.join(location, ".claude-plugin", "marketplace.json"),
  );
  const entries = Array.isArray(manifest?.plugins) ? manifest.plugins : [];
  const entry = entries.find((e: any) => e && e.name === name);
  return entry ? targetFromSource(entry.source) : null;
}

function rawUrl(target: RemoteTarget, rel: string): string {
  const full = [target.subdir, rel].filter(Boolean).join("/");
  const encoded = full.split("/").map(encodeURIComponent).join("/");
  const ref = target.ref.split("/").map(encodeURIComponent).join("/");
  return `${RAW_BASE}/${target.repo}/${ref}/${encoded}`;
}

function treeUrl(target: RemoteTarget): string {
  const ref = target.ref.split("/").map(encodeURIComponent).join("/");
  return `${API_BASE}/repos/${target.repo}/git/trees/${ref}?recursive=1`;
}

/**
 * HTTPS GET through Node's own client rather than `fetch`.
 *
 * Node's fetch ignores the `HTTPS_PROXY` environment variables, which is the
 * difference between fetching a file and failing outright on proxied
 * machines. `https-proxy-agent` supplies the CONNECT tunnel; redirects are
 * followed by hand so GitHub's raw host works either way.
 */
function fetchText(
  url: string,
  maxBytes = MAX_FILE_BYTES,
  timeoutMs = 10_000,
  redirects = 3,
): Promise<string | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: string | null): void => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };

    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      finish(null);
      return;
    }
    if (parsed.protocol !== "https:") {
      finish(null);
      return;
    }

    const req = https.get(
      parsed,
      {
        agent: agentFor(parsed.hostname),
        headers: { "User-Agent": "claude-context-panel" },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location && redirects > 0) {
          res.resume();
          const next = new URL(res.headers.location, parsed).toString();
          void fetchText(next, maxBytes, timeoutMs, redirects - 1).then(finish);
          return;
        }
        if (status !== 200) {
          res.resume();
          finish(null);
          return;
        }
        const length = Number(res.headers["content-length"] ?? 0);
        if (length > maxBytes) {
          res.resume();
          finish(null);
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on("data", (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            req.destroy();
            finish(null);
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => finish(Buffer.concat(chunks).toString("utf8")));
        res.on("error", () => finish(null));
      },
    );
    req.on("error", () => finish(null));
    req.setTimeout(timeoutMs, () => {
      req.destroy();
      finish(null);
    });
  });
}

async function fetchJson(url: string): Promise<any | null> {
  const text = await fetchText(url, 8 * 1024 * 1024, 15_000);
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      for (;;) {
        const index = next;
        next += 1;
        if (index >= items.length) {
          return;
        }
        out[index] = await fn(items[index]);
      }
    },
  );
  await Promise.all(workers);
  return out;
}

function declaredPaths(manifest: any, key: string): string[] {
  const value = manifest?.[key];
  const out: string[] = [];
  const add = (v: unknown): void => {
    if (typeof v === "string" && v.trim()) {
      out.push(v.trim());
    }
  };
  if (Array.isArray(value)) {
    value.forEach(add);
  } else {
    add(value);
  }
  return out;
}

function normalizeRel(p: string): string {
  return path.posix.normalize(p.replace(/^\.?\//, "")).replace(/\/+$/, "");
}

function dirsFor(manifest: any, key: string, conventional: string): string[] {
  const out: string[] = [];
  for (const p of declaredPaths(manifest, key)) {
    const n = normalizeRel(p);
    if (n && n !== "." && !n.startsWith("..") && !path.posix.isAbsolute(n) && !out.includes(n)) {
      out.push(n);
    }
  }
  if (!out.includes(conventional)) {
    out.push(conventional);
  }
  return out;
}

function addPath(set: Set<string>, p: string): void {
  const n = normalizeRel(p);
  if (!n || n === "." || n.startsWith("..") || path.posix.isAbsolute(n)) {
    return;
  }
  set.add(n);
}

function isUnder(rel: string, dir: string): boolean {
  return !dir || rel === dir || rel.startsWith(`${dir}/`);
}

function layoutOf(manifest: any): RemoteLayout {
  return {
    agentDirs: dirsFor(manifest, "agents", "agents"),
    skillDirs: dirsFor(manifest, "skills", "skills"),
    commandDirs: dirsFor(manifest, "commands", "commands"),
  };
}

function componentFiles(
  manifest: any,
  layout: RemoteLayout,
  catalog: PluginDetails | null,
): Set<string> {
  const wanted = new Set<string>();
  for (const p of [
    ".claude-plugin/plugin.json",
    "plugin.json",
    "mcp.json",
    ".mcp.json",
    "hooks/hooks.json",
  ]) {
    addPath(wanted, p);
  }
  for (const p of declaredPaths(manifest, "mcpServers")) {
    addPath(wanted, p);
  }
  for (const p of declaredPaths(manifest, "hooks")) {
    addPath(wanted, p);
  }
  if (!catalog) {
    return wanted;
  }
  // Catalogue names usually match file names, which avoids a tree request
  // (and its rate limit) entirely. A mismatch falls back to the tree below.
  for (const agent of catalog.agents) {
    for (const dir of layout.agentDirs) {
      addPath(wanted, `${dir}/${agent.name}.md`);
    }
  }
  for (const skill of catalog.skills) {
    for (const dir of layout.skillDirs) {
      addPath(wanted, `${dir}/${skill.name}/SKILL.md`);
    }
  }
  for (const command of catalog.commands) {
    const rel = command.name.replace(/:/g, "/");
    for (const dir of layout.commandDirs) {
      addPath(wanted, `${dir}/${rel}.md`);
    }
  }
  return wanted;
}

/** Fetch whatever files are still missing, capped to keep one click cheap. */
async function fetchMissing(
  target: RemoteTarget,
  files: Map<string, string>,
  wanted: Set<string>,
): Promise<void> {
  const missing = [...wanted].filter((p) => !files.has(p)).slice(0, MAX_FILES);
  const result = await mapLimit(missing, CONCURRENCY, async (rel) => {
    const text = await fetchText(rawUrl(target, rel));
    return [rel, text] as const;
  });
  for (const [rel, text] of result) {
    if (text !== null) {
      files.set(rel, text);
    }
  }
}

/**
 * List the plugin's markdown files from GitHub's tree API. Used only when the
 * catalogue names do not map to the real file names.
 */
async function treeFallback(
  target: RemoteTarget,
  files: Map<string, string>,
  layout: RemoteLayout,
): Promise<boolean> {
  const tree = await fetchJson(treeUrl(target));
  const entries = Array.isArray(tree?.tree) ? tree.tree : [];
  if (!entries.length) {
    return false;
  }
  const prefix = target.subdir ? `${target.subdir}/` : "";
  const wanted = new Set<string>();
  for (const entry of entries) {
    if (!entry || entry.type !== "blob" || typeof entry.path !== "string") {
      continue;
    }
    if (prefix && !entry.path.startsWith(prefix)) {
      continue;
    }
    const rel = prefix ? entry.path.slice(prefix.length) : entry.path;
    if (!rel.toLowerCase().endsWith(".md")) {
      continue;
    }
    if (
      layout.agentDirs.some((d) => isUnder(rel, d)) ||
      layout.skillDirs.some((d) => isUnder(rel, d)) ||
      layout.commandDirs.some((d) => isUnder(rel, d))
    ) {
      addPath(wanted, rel);
    }
  }
  await fetchMissing(target, files, wanted);
  return true;
}

function parseRemoteDetails(
  files: Map<string, string>,
  manifest: any,
  layout: RemoteLayout,
  target: RemoteTarget,
): PluginDetails {
  const agents: PluginAgentInfo[] = [];
  const skillCandidates = new Map<string, { rel: string; text: string }[]>();
  const commands: PluginCommandInfo[] = [];

  for (const [rel, text] of files) {
    if (!rel.toLowerCase().endsWith(".md")) {
      continue;
    }

    if (layout.agentDirs.some((d) => isUnder(rel, d))) {
      const meta = readMarkdownMeta(text);
      const stem = path.posix.basename(rel).replace(/\.md$/i, "");
      agents.push({
        name: meta.name || stem,
        description: meta.description || "",
        model: meta.model || undefined,
        tools: meta.tools
          ? meta.tools.split(",").map((t) => t.trim()).filter(Boolean)
          : undefined,
        file: rel,
      });
    }

    const skillRoot = layout.skillDirs.find((d) => isUnder(rel, d));
    if (skillRoot) {
      const rest = skillRoot ? rel.slice(skillRoot.length).replace(/^\/+/, "") : rel;
      const slash = rest.indexOf("/");
      if (slash > 0) {
        const skillDir = (skillRoot ? `${skillRoot}/` : "") + rest.slice(0, slash);
        const list = skillCandidates.get(skillDir) ?? [];
        list.push({ rel, text });
        skillCandidates.set(skillDir, list);
      }
    }

    const commandRoot = layout.commandDirs.find((d) => isUnder(rel, d));
    if (commandRoot !== undefined) {
      const rest = (commandRoot ? rel.slice(commandRoot.length) : rel).replace(
        /^\/+/,
        "",
      );
      if (rest) {
        const meta = readMarkdownMeta(text);
        commands.push({
          name: rest.replace(/\.md$/i, "").replace(/\//g, ":"),
          description: meta.description || "",
          argumentHint: meta["argument-hint"] || undefined,
          file: rel,
        });
      }
    }
  }

  const skills: PluginSkillInfo[] = [];
  for (const [dir, list] of skillCandidates) {
    const preferred =
      list.find((x) => path.posix.basename(x.rel).toUpperCase() === "SKILL.MD") ??
      list.slice().sort((a, b) => a.rel.length - b.rel.length)[0];
    if (!preferred) {
      continue;
    }
    const meta = readMarkdownMeta(preferred.text);
    skills.push({
      name: meta.name || path.posix.basename(dir),
      description: meta.description || "",
      dir,
    });
  }

  const mcpServers = new Map<string, PluginMcpInfo>();
  const absorbMcp = (servers: unknown): void => {
    if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
      return;
    }
    for (const [name, config] of Object.entries(servers as Record<string, any>)) {
      if (!config || typeof config !== "object" || Array.isArray(config)) {
        continue;
      }
      const url = typeof config.url === "string" ? config.url : "";
      const command = typeof config.command === "string" ? config.command : "";
      const args = Array.isArray(config.args) ? config.args.map(String) : [];
      mcpServers.set(name, {
        name,
        type:
          typeof config.type === "string" ? config.type : url ? "http" : "stdio",
        target: url || [command, ...args].filter(Boolean).join(" "),
      });
    }
  };
  absorbMcp(manifest?.mcpServers);
  for (const p of ["mcp.json", ".mcp.json", ...declaredPaths(manifest, "mcpServers")]) {
    const text = files.get(normalizeRel(p));
    if (!text) {
      continue;
    }
    try {
      absorbMcp(JSON.parse(text)?.mcpServers);
    } catch {
      /* not JSON */
    }
  }

  const hooks: PluginHookInfo[] = [];
  const seenHooks = new Set<string>();
  const addHook = (
    event: string,
    matcher: string | undefined,
    hookCommands: string[],
  ): void => {
    const key = `${event}\u0000${matcher ?? ""}\u0000${hookCommands.join("\u0000")}`;
    if (seenHooks.has(key)) {
      return;
    }
    seenHooks.add(key);
    hooks.push({ event, matcher, commands: hookCommands });
  };
  const absorbHooks = (value: unknown): void => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return;
    }
    const modules = (value as any).modules;
    if (Array.isArray(modules)) {
      const paths = modules.map(String).filter(Boolean);
      if (paths.length) {
        addHook("modules", undefined, paths);
      }
    }
    for (const [event, groups] of Object.entries(value as Record<string, any>)) {
      if (!Array.isArray(groups)) {
        continue;
      }
      for (const group of groups) {
        if (!group || typeof group !== "object") {
          continue;
        }
        const list = Array.isArray(group.hooks) ? group.hooks : [];
        const hookCommands = list
          .map((h: any) =>
            typeof h?.command === "string"
              ? h.command
              : typeof h?.type === "string"
                ? `(${h.type})`
                : "",
          )
          .filter(Boolean);
        addHook(
          event,
          typeof group.matcher === "string" ? group.matcher : undefined,
          hookCommands,
        );
      }
    }
  };
  if (
    manifest?.hooks &&
    typeof manifest.hooks === "object" &&
    !Array.isArray(manifest.hooks)
  ) {
    absorbHooks((manifest.hooks as any).hooks ?? manifest.hooks);
  }
  for (const p of ["hooks/hooks.json", ...declaredPaths(manifest, "hooks")]) {
    const text = files.get(normalizeRel(p));
    if (!text) {
      continue;
    }
    try {
      const data = JSON.parse(text);
      absorbHooks(data?.hooks ?? data);
    } catch {
      /* not JSON */
    }
  }

  const byName = <T extends { name: string }>(items: T[]): T[] =>
    items.sort((a, b) => a.name.localeCompare(b.name));
  const revision = target.ref.length > 12 ? target.ref.slice(0, 7) : target.ref;
  return {
    root: "",
    fromRemote: true,
    remote: `${target.repo}@${revision}${target.subdir ? `/${target.subdir}` : ""}`,
    agents: byName([...new Map(agents.map((a) => [a.file, a])).values()]),
    skills: byName(skills),
    commands: byName([...new Map(commands.map((c) => [c.name, c])).values()]),
    mcpServers: byName([...mcpServers.values()]),
    hooks: hooks.sort(
      (a, b) =>
        a.event.localeCompare(b.event) ||
        (a.matcher ?? "").localeCompare(b.matcher ?? ""),
    ),
  };
}

async function fetchDetails(
  spec: string,
  target: RemoteTarget,
): Promise<PluginDetails | null> {
  const catalog = readCatalogPluginDetails(spec);
  const files = new Map<string, string>();

  // The manifest can redirect component directories, so read it first.
  const manifestTexts = await mapLimit(
    [".claude-plugin/plugin.json", "plugin.json"],
    2,
    (rel) => fetchText(rawUrl(target, rel)),
  );
  let manifest: any = {};
  for (const text of manifestTexts) {
    if (!text) {
      continue;
    }
    try {
      manifest = JSON.parse(text);
      break;
    } catch {
      /* try the next location */
    }
  }

  const layout = layoutOf(manifest);
  await fetchMissing(target, files, componentFiles(manifest, layout, catalog));

  let details = parseRemoteDetails(files, manifest, layout, target);
  const needsTree =
    !catalog ||
    details.agents.length < catalog.agents.length ||
    details.skills.length < catalog.skills.length ||
    details.commands.length < catalog.commands.length;

  if (needsTree) {
    const ok = await treeFallback(target, files, layout);
    if (ok) {
      details = parseRemoteDetails(files, manifest, layout, target);
    } else if (catalog) {
      details.partial = true;
    }
  }

  return details;
}

/**
 * Fetch component details for a remote marketplace plugin.
 *
 * Returns null when the entry has no supported git source, or when the network
 * request failed. Callers keep the catalogue-only inventory in that case.
 */
export async function readRemotePluginDetails(
  spec: string,
): Promise<PluginDetails | null> {
  const target = resolveTarget(spec);
  if (!target) {
    return null;
  }
  const key = `${target.repo}@${target.ref}:${target.subdir}`;
  const hit = cache.get(key);
  if (hit) {
    const ttl = hit.details ? CACHE_TTL_OK : CACHE_TTL_FAIL;
    if (Date.now() - hit.at < ttl) {
      return hit.details;
    }
  }

  let details: PluginDetails | null = null;
  try {
    details = await fetchDetails(spec, target);
  } catch {
    details = null;
  }
  cache.set(key, { at: Date.now(), details });
  while (cache.size > MAX_CACHE) {
    let oldestKey = "";
    let oldest = Infinity;
    for (const [k, entry] of cache) {
      if (entry.at < oldest) {
        oldest = entry.at;
        oldestKey = k;
      }
    }
    cache.delete(oldestKey);
  }
  return details;
}

/** Union remote details with catalogue names the fetch could not resolve. */
export function mergePluginDetails(
  primary: PluginDetails,
  fallback: PluginDetails | null,
): PluginDetails {
  if (!fallback) {
    return primary;
  }
  const addMissing = (a: any[], b: any[], key: string): any[] => {
    const seen = new Set(a.map((item) => item[key]));
    return a.concat(b.filter((item) => !seen.has(item[key])));
  };
  const merged: PluginDetails = {
    ...primary,
    agents: addMissing(primary.agents, fallback.agents, "name"),
    skills: addMissing(primary.skills, fallback.skills, "name"),
    commands: addMissing(primary.commands, fallback.commands, "name"),
    mcpServers: addMissing(primary.mcpServers, fallback.mcpServers, "name"),
    hooks: addMissing(primary.hooks, fallback.hooks, "event"),
    fromCatalog: false,
  };
  if (
    merged.agents.length > primary.agents.length ||
    merged.skills.length > primary.skills.length ||
    merged.commands.length > primary.commands.length ||
    merged.mcpServers.length > primary.mcpServers.length ||
    merged.hooks.length > primary.hooks.length
  ) {
    merged.partial = true;
  }
  return merged;
}

/** True when the inventory names at least one component. */
export function hasPluginComponents(details: PluginDetails): boolean {
  return (
    details.agents.length +
      details.skills.length +
      details.commands.length +
      details.mcpServers.length +
      details.hooks.length >
    0
  );
}
