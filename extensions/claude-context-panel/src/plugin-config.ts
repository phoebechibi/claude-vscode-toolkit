import * as fs from "fs";
import * as path from "path";
import { claudeHome } from "./scanner";
import { readJsonFile, readJsonForWrite, writeJsonAtomic } from "./json-file";

/**
 * Reading Claude Code's installed plugins, their marketplace catalogues and
 * the `enabledPlugins` settings that switch them on and off.
 *
 * Three different files are involved and they are easy to confuse:
 *
 *   ~/.claude/plugins/installed_plugins.json   what is installed (spec -> records)
 *   ~/.claude/plugins/known_marketplaces.json  where the catalogues live
 *   <settings>/enabledPlugins                  on/off, per settings scope
 *
 * Plugin *installation* is deliberately not rewritten here: it fetches and
 * caches files, which is the CLI's job. The panel lists and toggles, and the
 * plugin editor runs `claude plugin` commands directly.
 */

/** The settings tiers the toolbar's scope selector edits. */
export type PluginSettingsScope = "user" | "project" | "local";
/** Where a plugin's files were installed. */
export type PluginInstallScope = "user" | "project" | "local";

export interface PluginComponents {
  agents: number;
  skills: number;
  commands: number;
  mcpServers: number;
  hooks: number;
}

/**
 * One component a plugin ships, as shown on the detail page. Only paths and
 * frontmatter are read; prompts and tool definitions are not expanded here.
 */
export interface PluginAgentInfo {
  name: string;
  description: string;
  model?: string;
  tools?: string[];
  /** Path relative to the plugin root. */
  file: string;
}

export interface PluginSkillInfo {
  name: string;
  description: string;
  /** Path relative to the plugin root. */
  dir: string;
}

export interface PluginCommandInfo {
  name: string;
  description: string;
  argumentHint?: string;
  /** Path relative to the plugin root. */
  file: string;
}

export interface PluginMcpInfo {
  name: string;
  /** stdio, http, sse, ws… as declared, or inferred from command/url. */
  type: string;
  /** Command line for stdio, URL for remote transports. Env/headers are not
   *  included: they can contain secrets. */
  target: string;
}

export interface PluginHookInfo {
  event: string;
  matcher?: string;
  commands: string[];
}

/** A value a plugin's `userConfig` can hold. */
export type PluginConfigValue = string | number | boolean;

/**
 * One field a plugin declares in its manifest's `userConfig`.
 *
 * Claude Code stores the values in the USER `settings.json` under
 * `pluginConfigs[<spec>].options`. Only that tier is read for plugin options —
 * a project's `.claude/settings.json` and `.claude/settings.local.json` are
 * ignored — so the panel writes there regardless of the selected tier. A
 * string field with `options` is a picker, a stored value outside them counts
 * as unset, and `sensitive: true` values live in the OS keychain.
 */
export interface PluginConfigField {
  key: string;
  /** Normalized control kind: choice is a string with `options`. */
  type: "string" | "number" | "boolean" | "choice";
  title: string;
  description: string;
  required: boolean;
  /** Keychain-backed; the panel cannot read or write it. */
  sensitive: boolean;
  default?: PluginConfigValue;
  options?: string[];
  /** The stored user-level value, when one applies. */
  value?: PluginConfigValue;
  /** `user` for a stored value, `default` for the manifest's own default, or
   *  `secure` for a keychain-backed sensitive field. */
  from: "user" | "default" | "secure";
}

/** Every component group a plugin ships, read from its installed directory. */
export interface PluginDetails {
  root: string;
  /** True when this came from the marketplace catalogue rather than files:
   *  only component names are known, with no descriptions or paths. */
  fromCatalog?: boolean;
  /** True when the inventory was fetched from the plugin's remote repository. */
  fromRemote?: boolean;
  /** `owner/repo@revision/subdir`, shown as the source for remote details. */
  remote?: string;
  /** True when some components kept catalogue names because their files could
   *  not be fetched. */
  partial?: boolean;
  /** True while the host is still fetching remote details. */
  fetchingRemote?: boolean;
  agents: PluginAgentInfo[];
  skills: PluginSkillInfo[];
  commands: PluginCommandInfo[];
  mcpServers: PluginMcpInfo[];
  hooks: PluginHookInfo[];
  /** Declared options with the values that apply at the tier being edited.
   *  Only present for an installed plugin. */
  config?: PluginConfigField[];
}

export interface InstalledPlugin {
  /** `name@marketplace`, the key `enabledPlugins` and the CLI use. */
  spec: string;
  name: string;
  marketplace: string;
  version?: string;
  description: string;
  installScope: PluginInstallScope;
  installPath: string;
  /**
   * The registry record exists but its install directory is missing or gone.
   * Such a stale record is still listed so it can be uninstalled through the
   * CLI (which removes the record by spec and scope).
   */
  missing: boolean;
  /** Effective state for this project. */
  enabled: boolean;
  /**
   * A newer version the marketplace offers, when both the installed version
   * and the marketplace's are version-shaped and the latter is greater.
   * Undefined means "no comparable update", which includes plugins installed
   * as a commit sha — a sha is not an older version than a number.
   */
  updateTo?: string;
  /** The selected settings scope's value, or null when it has no entry. */
  inScope: boolean | null;
  /** True when the settings file this scope writes says nothing about it. */
  inherited: boolean;
  /**
   * Which file supplied the effective state when this scope has no entry.
   * "default" means no settings file mentions the plugin at all.
   */
  effectiveFrom: PluginInstallScope | "default";
  components: PluginComponents;
}

export interface MarketplacePlugin {
  spec: string;
  name: string;
  marketplace: string;
  version?: string;
  description: string;
  category?: string;
  homepage?: string;
  /** From Anthropic's catalogue cache when the marketplace publishes it. */
  installs?: number;
  components?: PluginComponents;
  /** Local checkout the marketplace entry points at, when it exists. */
  sourcePath?: string;
  installed: boolean;
}

export interface MarketplaceSummary {
  name: string;
  description?: string;
  count: number;
}

export interface PluginListing {
  installed: InstalledPlugin[];
  marketplace: MarketplacePlugin[];
  marketplaces: MarketplaceSummary[];
  errors: string[];
}

function pluginRoot(): string {
  return path.join(claudeHome(), "plugins");
}

/** The settings files Claude Code cascades, in precedence order. */
function settingsPaths(cwd: string): Array<{ p: string; scope: PluginInstallScope }> {
  return [
    { p: path.join(claudeHome(), "settings.json"), scope: "user" },
    { p: path.join(cwd, ".claude", "settings.json"), scope: "project" },
    { p: path.join(cwd, ".claude", "settings.local.json"), scope: "local" },
  ];
}

function enabledMapAt(p: string): Record<string, boolean> {
  const data = readJsonFile(p);
  const map = data?.enabledPlugins;
  const out: Record<string, boolean> = {};
  if (map && typeof map === "object" && !Array.isArray(map)) {
    for (const [spec, value] of Object.entries(map)) {
      if (typeof value === "boolean") {
        out[spec] = value;
      }
    }
  }
  return out;
}

/**
 * Where a toggle in the selected tier writes `enabledPlugins`.
 *
 * These are Claude Code's own three settings files. Project is the checked-in
 * `.claude/settings.json` — writing it shares the switch with the repository —
 * and Local is `.claude/settings.local.json`, which is private to this
 * checkout and wins over both other files.
 */
function settingsFileFor(cwd: string, scope: PluginSettingsScope): string {
  if (scope === "user") {
    return path.join(claudeHome(), "settings.json");
  }
  return scope === "project"
    ? path.join(cwd, ".claude", "settings.json")
    : path.join(cwd, ".claude", "settings.local.json");
}

/** The settings tiers from user up to and including `scope`. */
function tiersUpTo(scope: PluginSettingsScope): PluginSettingsScope[] {
  const order: PluginSettingsScope[] = ["user", "project", "local"];
  return order.slice(0, order.indexOf(scope) + 1);
}

function readManifest(dir: string): any {
  return (
    readJsonFile(path.join(dir, ".claude-plugin", "plugin.json")) ??
    readJsonFile(path.join(dir, "plugin.json")) ??
    {}
  );
}

function countMarkdown(dir: string, sub: string): number {
  try {
    return fs
      .readdirSync(path.join(dir, sub), { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".md")).length;
  } catch {
    return 0;
  }
}

/** Claude Code discovers a skill as a directory containing at least one .md. */
function countSkillDirs(dir: string): number {
  try {
    return fs
      .readdirSync(path.join(dir, "skills"), { withFileTypes: true })
      .filter((e) => {
        if (!e.isDirectory()) {
          return false;
        }
        try {
          return fs
            .readdirSync(path.join(dir, "skills", e.name))
            .some((f) => f.toLowerCase().endsWith(".md"));
        } catch {
          return false;
        }
      }).length;
  } catch {
    return 0;
  }
}

function countHooks(dir: string): number {
  const data = readJsonFile(path.join(dir, "hooks", "hooks.json"));
  const hooks = data?.hooks ?? data;
  return hooks && typeof hooks === "object" && !Array.isArray(hooks)
    ? Object.keys(hooks).length
    : 0;
}

function countMcp(dir: string, manifest: any): number {
  let count = 0;
  for (const file of ["mcp.json", ".mcp.json"]) {
    const data = readJsonFile(path.join(dir, file));
    const servers = data?.mcpServers;
    if (servers && typeof servers === "object" && !Array.isArray(servers)) {
      count = Math.max(count, Object.keys(servers).length);
    }
  }
  const declared = manifest?.mcpServers;
  if (declared && typeof declared === "object" && !Array.isArray(declared)) {
    count = Math.max(count, Object.keys(declared).length);
  }
  return count;
}

function componentsOf(dir: string, manifest: any): PluginComponents {
  return {
    agents: countMarkdown(dir, "agents"),
    skills: countSkillDirs(dir),
    commands: countMarkdown(dir, "commands"),
    mcpServers: countMcp(dir, manifest),
    hooks: countHooks(dir),
  };
}

function componentsFromCatalog(c: any): PluginComponents | undefined {
  if (!c || typeof c !== "object") {
    return undefined;
  }
  const len = (v: unknown): number =>
    Array.isArray(v) ? v.length : v && typeof v === "object" ? Object.keys(v).length : 0;
  return {
    agents: len(c.agents),
    skills: len(c.skills),
    commands: len(c.commands),
    mcpServers: len(c.mcpServers),
    hooks: len(c.hooks),
  };
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Recursively list files, following links and skipping dot entries. */
function walkFiles(dir: string): string[] {
  const out: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.name.startsWith(".")) {
      continue;
    }
    const p = path.join(dir, entry.name);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(p);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      out.push(...walkFiles(p));
    } else if (stat.isFile()) {
      out.push(p);
    }
  }
  return out;
}

function relativeTo(root: string, p: string): string {
  return path.relative(root, p).split(path.sep).join("/");
}

function unquoteScalar(v: string): string {
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    try {
      return JSON.parse(v) as string;
    } catch {
      return v.slice(1, -1);
    }
  }
  return v.replace(/^'(.*)'$/, "$1").replace(/''/g, "'");
}

/**
 * Flat frontmatter reader for display purposes. Unlike the editor's parser it
 * tolerates block scalars, because descriptions in the wild use `|-` and `>`;
 * it never writes anything back, so losing constructs is not a risk.
 */
export function readMarkdownMeta(raw: string): Record<string, string> {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!m) {
    return {};
  }
  const lines = m[1].split(/\r?\n/);
  const fields: Record<string, string> = {};
  for (let i = 0; i < lines.length; i++) {
    const kv = lines[i].match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) {
      continue;
    }
    let value = kv[2].trim();
    if (/^[|>][+-]?$/.test(value)) {
      const block: string[] = [];
      while (i + 1 < lines.length && (/^\s+/.test(lines[i + 1]) || !lines[i + 1].trim())) {
        block.push(lines[i + 1].replace(/^\s+/, ""));
        i++;
      }
      value = block.join(value[0] === ">" ? " " : "\n").trim();
    }
    fields[kv[1]] = unquoteScalar(value);
  }
  return fields;
}

/** Paths a plugin manifest declares for a component group (string or array). */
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

/**
 * Directories holding a component group. Manifest-declared paths come first,
 * then the conventional directory, so a plugin using either layout is listed.
 */
function componentDirs(
  root: string,
  manifest: any,
  key: string,
  fallback: string,
): string[] {
  const dirs = declaredPaths(manifest, key)
    .map((p) => path.resolve(root, p))
    .filter(isDir);
  const conventional = path.join(root, fallback);
  if (isDir(conventional) && !dirs.includes(conventional)) {
    dirs.push(conventional);
  }
  return dirs;
}

function readTextFile(p: string): string {
  try {
    return fs.readFileSync(p, "utf8");
  } catch {
    return "";
  }
}

function readPluginAgents(root: string, manifest: any): PluginAgentInfo[] {
  const out: PluginAgentInfo[] = [];
  const seen = new Set<string>();
  for (const dir of componentDirs(root, manifest, "agents", "agents")) {
    for (const file of walkFiles(dir)) {
      if (!file.toLowerCase().endsWith(".md") || seen.has(file)) {
        continue;
      }
      seen.add(file);
      const meta = readMarkdownMeta(readTextFile(file));
      const stem = path.basename(file).replace(/\.md$/i, "");
      out.push({
        name: meta.name || stem,
        description: meta.description || "",
        model: meta.model || undefined,
        tools: meta.tools
          ? meta.tools.split(",").map((t) => t.trim()).filter(Boolean)
          : undefined,
        file: relativeTo(root, file),
      });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function readPluginSkills(root: string, manifest: any): PluginSkillInfo[] {
  const out: PluginSkillInfo[] = [];
  const seen = new Set<string>();
  for (const dir of componentDirs(root, manifest, "skills", "skills")) {
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (name.startsWith(".")) {
        continue;
      }
      const skillDir = path.join(dir, name);
      if (!isDir(skillDir)) {
        continue;
      }
      let text = readTextFile(path.join(skillDir, "SKILL.md"));
      if (!text) {
        // Claude Code accepts a directory whose any .md file acts as the skill.
        const alt = (() => {
          try {
            return fs
              .readdirSync(skillDir)
              .filter((f) => f.toLowerCase().endsWith(".md"))
              .sort((a, b) => a.length - b.length)[0];
          } catch {
            return undefined;
          }
        })();
        if (alt) {
          text = readTextFile(path.join(skillDir, alt));
        }
      }
      if (!text) {
        continue;
      }
      const rel = relativeTo(root, skillDir);
      if (seen.has(rel)) {
        continue;
      }
      seen.add(rel);
      const meta = readMarkdownMeta(text);
      out.push({
        name: meta.name || name,
        description: meta.description || "",
        dir: rel,
      });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function readPluginCommandsFrom(root: string, manifest: any): PluginCommandInfo[] {
  const out: PluginCommandInfo[] = [];
  const seen = new Set<string>();
  for (const dir of componentDirs(root, manifest, "commands", "commands")) {
    for (const file of walkFiles(dir)) {
      if (!file.toLowerCase().endsWith(".md") || seen.has(file)) {
        continue;
      }
      seen.add(file);
      const meta = readMarkdownMeta(readTextFile(file));
      // A nested file is a namespaced command: commands/git/commit.md is /git:commit.
      const name = path
        .relative(dir, file)
        .replace(/\.md$/i, "")
        .split(path.sep)
        .join(":");
      out.push({
        name,
        description: meta.description || "",
        argumentHint: meta["argument-hint"] || undefined,
        file: relativeTo(root, file),
      });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function readPluginMcp(root: string, manifest: any): PluginMcpInfo[] {
  const byName = new Map<string, PluginMcpInfo>();
  const absorb = (servers: unknown): void => {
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
      byName.set(name, {
        name,
        type:
          typeof config.type === "string"
            ? config.type
            : url
              ? "http"
              : "stdio",
        target: url || [command, ...args].filter(Boolean).join(" "),
      });
    }
  };

  absorb(manifest?.mcpServers);
  const files = new Set<string>([
    path.join(root, "mcp.json"),
    path.join(root, ".mcp.json"),
  ]);
  for (const p of declaredPaths(manifest, "mcpServers")) {
    const abs = path.resolve(root, p);
    if (isFile(abs)) {
      files.add(abs);
    }
  }
  for (const file of files) {
    absorb(readJsonFile(file)?.mcpServers);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function readPluginHooksFrom(root: string, manifest: any): PluginHookInfo[] {
  const out: PluginHookInfo[] = [];
  const seen = new Set<string>();
  const add = (event: string, matcher: string | undefined, commands: string[]): void => {
    const key = `${event}\u0000${matcher ?? ""}\u0000${commands.join("\u0000")}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    out.push({ event, matcher, commands });
  };
  const absorb = (hooks: unknown): void => {
    if (!hooks || typeof hooks !== "object" || Array.isArray(hooks)) {
      return;
    }
    // Newer plugins can declare hook modules instead of event handlers.
    const modules = (hooks as any).modules;
    if (Array.isArray(modules)) {
      const paths = modules.map(String).filter(Boolean);
      if (paths.length) {
        add("modules", undefined, paths);
      }
    }
    for (const [event, groups] of Object.entries(hooks as Record<string, any>)) {
      if (!Array.isArray(groups)) {
        continue;
      }
      for (const group of groups) {
        if (!group || typeof group !== "object") {
          continue;
        }
        const list = Array.isArray(group.hooks) ? group.hooks : [];
        const commands = list
          .map((h: any) =>
            typeof h?.command === "string"
              ? h.command
              : typeof h?.type === "string"
                ? `(${h.type})`
                : "",
          )
          .filter(Boolean);
        const matcher = typeof group.matcher === "string" ? group.matcher : undefined;
        add(event, matcher, commands);
      }
    }
  };

  // The manifest may carry hooks inline or point at a file; both are merged
  // with the conventional hooks/hooks.json.
  if (manifest?.hooks && typeof manifest.hooks === "object" && !Array.isArray(manifest.hooks)) {
    absorb((manifest.hooks as any).hooks ?? manifest.hooks);
  }
  const files = new Set<string>([path.join(root, "hooks", "hooks.json")]);
  for (const p of declaredPaths(manifest, "hooks")) {
    const abs = path.resolve(root, p);
    if (isFile(abs)) {
      files.add(abs);
    }
  }
  for (const file of files) {
    const data = readJsonFile(file);
    absorb(data?.hooks ?? data);
  }
  return out.sort(
    (a, b) =>
      a.event.localeCompare(b.event) ||
      (a.matcher ?? "").localeCompare(b.matcher ?? ""),
  );
}

/** Component names in a catalogue entry: either bare strings or `{ name }`. */
function catalogNames(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item) {
      out.push(item);
    } else if (
      item &&
      typeof item === "object" &&
      typeof (item as any).name === "string" &&
      (item as any).name
    ) {
      out.push((item as any).name);
    }
  }
  return out;
}

/**
 * Component inventory from Anthropic's marketplace catalogue cache.
 *
 * Remote marketplace entries (`git-subdir` and friends) are not checked out
 * locally, so a plugin the user has not installed has no files to read. The
 * catalogue still records the component names (and token sizes, not shown
 * here), which is enough to answer "what is in this plugin?" without
 * downloading it.
 */
export function readCatalogPluginDetails(spec: string): PluginDetails | null {
  const cache = readJsonFile(
    path.join(pluginRoot(), "plugin-catalog-cache.json"),
  );
  const components = cache?.catalog?.plugins?.[spec]?.components;
  if (!components || typeof components !== "object" || Array.isArray(components)) {
    return null;
  }
  const names = (key: string): string[] =>
    catalogNames((components as Record<string, unknown>)[key]);
  return {
    root: "",
    fromCatalog: true,
    agents: names("agents").map((name) => ({ name, description: "", file: "" })),
    skills: names("skills").map((name) => ({ name, description: "", dir: "" })),
    commands: names("commands").map((name) => ({
      name,
      description: "",
      file: "",
    })),
    mcpServers: names("mcpServers").map((name) => ({
      name,
      type: "",
      target: "",
    })),
    hooks: names("hooks").map((event) => ({ event, commands: [] })),
  };
}

/** Read every component group a plugin ships. Never throws; missing files mean
 *  an empty group. */
export function readPluginDetails(root: string): PluginDetails {
  const manifest = readManifest(root);
  return {
    root,
    agents: readPluginAgents(root, manifest),
    skills: readPluginSkills(root, manifest),
    commands: readPluginCommandsFrom(root, manifest),
    mcpServers: readPluginMcp(root, manifest),
    hooks: readPluginHooksFrom(root, manifest),
  };
}

/** One installed plugin's commands, without walking the rest of its inventory. */
export function readPluginCommands(root: string): PluginCommandInfo[] {
  return readPluginCommandsFrom(root, readManifest(root));
}

/** One installed plugin's hooks, without walking the rest of its inventory. */
export function readPluginHooks(root: string): PluginHookInfo[] {
  return readPluginHooksFrom(root, readManifest(root));
}

/** Normalize a manifest's `userConfig` into editable fields, in the order the
 *  manifest declares them. `choice` is a string field with `options`. */
function userConfigFields(manifest: any): PluginConfigField[] {
  const raw = manifest?.userConfig;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return [];
  }
  const out: PluginConfigField[] = [];
  for (const [key, value] of Object.entries(raw as Record<string, any>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      continue;
    }
    const options = Array.isArray(value.options)
      ? value.options.filter((o: unknown): o is string => typeof o === "string")
      : [];
    const declared = typeof value.type === "string" ? value.type : "string";
    const type: PluginConfigField["type"] =
      declared === "boolean"
        ? "boolean"
        : declared === "number"
          ? "number"
          : declared === "choice" || options.length
            ? "choice"
            : "string";
    const fallback = value.default;
    const field: PluginConfigField = {
      key,
      type,
      title: typeof value.title === "string" && value.title ? value.title : key,
      description: typeof value.description === "string" ? value.description : "",
      required: value.required === true,
      sensitive: value.sensitive === true,
      from: value.sensitive === true ? "secure" : "default",
    };
    if (
      typeof fallback === "string" ||
      typeof fallback === "number" ||
      typeof fallback === "boolean"
    ) {
      field.default = fallback;
    }
    if (options.length) {
      field.options = options;
    }
    out.push(field);
  }
  return out;
}

/**
 * The `pluginConfigs` map Claude Code reads for plugin options.
 *
 * Only the user settings file counts: the engine ignores project and local
 * settings for `pluginConfigs`, which is why the panel always reads and
 * writes `~/.claude/settings.json` here even though installs and enablement
 * are per tier.
 */
function userPluginConfigs(): Record<string, any> {
  const map = readJsonFile(path.join(claudeHome(), "settings.json"))
    ?.pluginConfigs;
  return map && typeof map === "object" && !Array.isArray(map) ? map : {};
}

/** A stored value, or undefined when it does not match the declared type (an
 *  out-of-options string counts as unset, so its default applies). */
function configValueFor(
  field: PluginConfigField,
  raw: unknown,
): PluginConfigValue | undefined {
  if (field.type === "boolean") {
    return typeof raw === "boolean" ? raw : undefined;
  }
  if (field.type === "number") {
    if (typeof raw === "number" && Number.isFinite(raw)) {
      return raw;
    }
    if (
      typeof raw === "string" &&
      raw.trim() !== "" &&
      Number.isFinite(Number(raw))
    ) {
      return Number(raw);
    }
    return undefined;
  }
  if (typeof raw !== "string") {
    return undefined;
  }
  if (field.options?.length && !field.options.includes(raw)) {
    return undefined;
  }
  return raw;
}

/**
 * An installed plugin's declared options and their stored user-level values,
 * so the detail page can show and edit them in place.
 */
export function pluginConfigFor(
  spec: string,
  root: string,
): PluginConfigField[] {
  const fields = userConfigFields(readManifest(root));
  if (!fields.length) {
    return [];
  }
  const entry = userPluginConfigs()[spec];
  const stored =
    entry &&
    typeof entry === "object" &&
    !Array.isArray(entry) &&
    entry.options &&
    typeof entry.options === "object" &&
    !Array.isArray(entry.options)
      ? (entry.options as Record<string, unknown>)
      : {};
  return fields.map((field) => {
    if (field.sensitive) {
      return field;
    }
    const value = configValueFor(field, stored[field.key]);
    return value === undefined ? field : { ...field, value, from: "user" };
  });
}

/**
 * Write the user `settings.json`'s `pluginConfigs[spec].options`.
 *
 * Only the user tier is written: Claude Code ignores `pluginConfigs` in
 * project and local settings, so a save there would look successful and have
 * no effect. Values are validated against the manifest before anything
 * touches disk — a wrong type or an out-of-options string would otherwise
 * make the plugin fail to load. Sensitive fields are keychain-backed and are
 * never written here.
 */
export function savePluginConfig(
  spec: string,
  values: Record<string, unknown>,
  root: string,
): string {
  const fields = userConfigFields(readManifest(root));
  if (!fields.length) {
    throw new Error("This plugin declares no configuration.");
  }
  const options: Record<string, PluginConfigValue> = {};
  for (const field of fields) {
    if (field.sensitive || !(field.key in values)) {
      continue;
    }
    const raw = values[field.key];
    if (field.type === "boolean") {
      if (typeof raw !== "boolean") {
        throw new Error(`${field.title} must be true or false.`);
      }
      options[field.key] = raw;
      continue;
    }
    if (field.type === "number") {
      const text = typeof raw === "number" ? String(raw) : String(raw ?? "").trim();
      if (!text) {
        // Number("") is 0; an empty field means "no override", not zero.
        if (field.required) {
          throw new Error(`${field.title} is required.`);
        }
        continue;
      }
      const n = Number(text);
      if (!Number.isFinite(n)) {
        throw new Error(`${field.title} must be a number.`);
      }
      options[field.key] = n;
      continue;
    }
    const text = typeof raw === "string" ? raw : String(raw ?? "");
    if (!text) {
      // An empty optional value stores nothing, so the manifest default wins.
      if (field.required) {
        throw new Error(`${field.title} is required.`);
      }
      continue;
    }
    if (field.options?.length && !field.options.includes(text)) {
      throw new Error(
        `${field.title} must be one of: ${field.options.join(", ")}.`,
      );
    }
    options[field.key] = text;
  }

  const file = path.join(claudeHome(), "settings.json");
  const data = readJsonForWrite(file);
  if (
    !data.pluginConfigs ||
    typeof data.pluginConfigs !== "object" ||
    Array.isArray(data.pluginConfigs)
  ) {
    data.pluginConfigs = {};
  }
  const configs = data.pluginConfigs as Record<string, any>;
  const existing = configs[spec];
  configs[spec] = {
    ...(existing &&
    typeof existing === "object" &&
    !Array.isArray(existing)
      ? existing
      : {}),
    options,
  };
  writeJsonAtomic(file, data);
  return file;
}

/** Every install record for one spec, normalized to an array of objects. */
export function pluginRecords(value: unknown): any[] {
  return (Array.isArray(value) ? value : [value]).filter(
    (r): r is any => !!r && typeof r === "object",
  );
}

/** The scope a record claims; legacy records without one are user installs. */
export function recordScope(record: any): PluginInstallScope | undefined {
  const scope = record?.scope;
  if (scope === "project" || scope === "local" || scope === "user") {
    return scope;
  }
  return scope === undefined || scope === null ? "user" : undefined;
}

/**
 * Whether an install record applies in `cwd`.
 *
 * A user install is available in every project. Project and local installs
 * belong to the workspace they were installed for, which Claude Code records in
 * `projectPath`; their files sit in the shared plugin cache, so without this
 * check a local install made in one project would appear in every project.
 */
export function recordAppliesTo(cwd: string, record: any): boolean {
  const scope = recordScope(record);
  if (scope === "user") {
    return true;
  }
  if (scope !== "project" && scope !== "local") {
    return false;
  }
  const projectPath =
    typeof record?.projectPath === "string" ? record.projectPath : "";
  return !!projectPath && path.resolve(projectPath) === path.resolve(cwd);
}

/**
 * The install record a view should use, most specific scope first. Records
 * belonging to another project are never selected, so "installed" cannot leak
 * across workspaces.
 */
export function pickPluginRecord(
  cwd: string,
  value: unknown,
  scopes: PluginInstallScope[],
): any | undefined {
  const records = pluginRecords(value);
  for (const scope of scopes) {
    const hit = records.find(
      (r) => recordScope(r) === scope && recordAppliesTo(cwd, r),
    );
    if (hit) {
      return hit;
    }
  }
  return undefined;
}

function splitSpec(spec: string): { name: string; marketplace: string } {
  const at = spec.lastIndexOf("@");
  return at > 0
    ? { name: spec.slice(0, at), marketplace: spec.slice(at + 1) }
    : { name: spec, marketplace: "local" };
}

/**
 * Installed plugins visible in one settings tier.
 *
 * Install scope and settings tier are different axes:
 *   User view    user installs (available everywhere)
 *   Project view user + project installs (project is shared with the repo)
 *   Local view   user + project + local installs (local is private here)
 *
 * Project and local records only count in the workspace they were installed
 * for (`projectPath`), so one project's local install never appears in
 * another's view. Enablement is resolved over the cascade up to the selected
 * tier, so the switch shows what that tier produces. A higher tier can still
 * shadow it; `effectiveFrom` names the file that supplied the value.
 */
export function listInstalledPlugins(
  cwd: string,
  scope: PluginSettingsScope,
): InstalledPlugin[] {
  const data = readJsonFile(path.join(pluginRoot(), "installed_plugins.json"));
  const map = data?.plugins;
  if (!map || typeof map !== "object") {
    return [];
  }
  // Settings cascade user -> project -> local, later wins, but stop at the
  // selected tier: a local override must not appear as the Project view's
  // effective value.
  const upto = new Set<PluginSettingsScope>(tiersUpTo(scope));
  const effective: Record<string, boolean> = {};
  const effectiveFrom: Record<string, PluginInstallScope> = {};
  for (const { p, scope: fileScope } of settingsPaths(cwd)) {
    if (!upto.has(fileScope)) {
      continue;
    }
    const map = enabledMapAt(p);
    for (const [spec, value] of Object.entries(map)) {
      effective[spec] = value;
      effectiveFrom[spec] = fileScope;
    }
  }
  const inScope = enabledMapAt(settingsFileFor(cwd, scope));

  const out: InstalledPlugin[] = [];
  // Prefer the most specific install for this tier; fall back to a user
  // install, which is available in every project. Project and local records
  // only count in the workspace they were installed for.
  const order: PluginInstallScope[] =
    scope === "user"
      ? ["user"]
      : scope === "project"
        ? ["project", "user"]
        : ["local", "project", "user"];
  for (const [spec, value] of Object.entries(map as Record<string, unknown>)) {
    const record = pickPluginRecord(cwd, value, order);
    if (!record) {
      continue;
    }
    const installPath =
      typeof record.installPath === "string" ? record.installPath : "";
    const missing = !installPath || !fs.existsSync(installPath);
    const { name, marketplace } = splitSpec(spec);
    const manifest = missing ? {} : readManifest(installPath);
    const installScope: PluginInstallScope =
      record.scope === "project" || record.scope === "local" ? record.scope : "user";
    // A user install is on by default; project and local installs need an
    // explicit `true` in the settings cascade (same rule the CLI uses).
    const explicit = effective[spec];
    const enabled =
      explicit === false ? false : explicit === true ? true : installScope === "user";
    const own = inScope[spec];
    out.push({
      spec,
      name,
      marketplace,
      version: typeof record.version === "string" ? record.version : undefined,
      description: typeof manifest.description === "string" ? manifest.description : "",
      installScope,
      installPath,
      missing,
      enabled,
      inScope: typeof own === "boolean" ? own : null,
      inherited: typeof own !== "boolean",
      effectiveFrom: effectiveFrom[spec] ?? "default",
      components: missing
        ? { agents: 0, skills: 0, commands: 0, mcpServers: 0, hooks: 0 }
        : componentsOf(installPath, manifest),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Install path for a spec in ANY settings tier.
 *
 * `listInstalledPlugins` filters by the selected view, so a plugin installed
 * for another project is absent from the list even though its files are on
 * disk. Detail lookups use this so they never hit the network for a plugin
 * that is already installed somewhere.
 */
export function installedPluginPath(spec: string): string | null {
  const data = readJsonFile(path.join(pluginRoot(), "installed_plugins.json"));
  const value = data?.plugins?.[spec];
  const records = (Array.isArray(value) ? value : [value]).filter(
    (r): r is any => !!r && typeof r === "object",
  );
  for (const record of records) {
    if (
      typeof record.installPath === "string" &&
      fs.existsSync(record.installPath)
    ) {
      return record.installPath;
    }
  }
  return null;
}

/**
 * The marketplace catalogue: every configured marketplace's manifest, merged
 * with Anthropic's catalogue cache where it has installs/token metadata.
 */
export function listMarketplacePlugins(): {
  plugins: MarketplacePlugin[];
  marketplaces: MarketplaceSummary[];
  errors: string[];
} {
  const root = pluginRoot();
  const known = readJsonFile(path.join(root, "known_marketplaces.json"));
  const installedMap = readJsonFile(path.join(root, "installed_plugins.json"))?.plugins ?? {};
  // The Marketplace tab is user-tier only: its Install writes --scope user, so
  // "installed" means a user install whose files still exist. A stale record
  // does not hide Install: reinstalling repairs its missing files.
  const installed = new Set(
    Object.keys(installedMap).filter((spec) =>
      pluginRecords((installedMap as Record<string, unknown>)[spec]).some((r) => {
        if (recordScope(r) !== "user") {
          return false;
        }
        const p = typeof r.installPath === "string" ? r.installPath : "";
        return !!p && fs.existsSync(p);
      }),
    ),
  );
  const catalog =
    readJsonFile(path.join(root, "plugin-catalog-cache.json"))?.catalog?.plugins ?? {};
  const errors: string[] = [];
  const plugins: MarketplacePlugin[] = [];
  const marketplaces: MarketplaceSummary[] = [];

  if (!known || typeof known !== "object") {
    return { plugins, marketplaces, errors };
  }

  for (const [marketplace, info] of Object.entries(known as Record<string, any>)) {
    const location =
      info && typeof info.installLocation === "string" ? info.installLocation : "";
    const manifest = location
      ? readJsonFile(path.join(location, ".claude-plugin", "marketplace.json"))
      : null;
    const entries = Array.isArray(manifest?.plugins) ? manifest.plugins : [];
    // A broken entry still belongs in the summary: the panel must be able to
    // show it (with count 0) so the stale registration can be removed, rather
    // than silently listing nothing while known_marketplaces.json keeps it.
    marketplaces.push({
      name: marketplace,
      description:
        typeof manifest?.description === "string" ? manifest.description : undefined,
      count: entries.length,
    });
    if (!location) {
      errors.push(`${marketplace}: no install location`);
      continue;
    }
    if (!entries.length) {
      errors.push(`${marketplace}: marketplace.json missing or has no plugins`);
      continue;
    }
    for (const entry of entries) {
      if (!entry || typeof entry.name !== "string") {
        continue;
      }
      const spec = `${entry.name}@${marketplace}`;
      const cached = catalog[spec];
      const cachedEntry = cached?.marketplace_entry;
      let components: PluginComponents | undefined;
      let sourceVersion: string | undefined;
      const source =
        typeof entry.source === "string" &&
        (entry.source.startsWith(".") || path.isAbsolute(entry.source))
          ? path.resolve(location, entry.source)
          : null;
      if (source && fs.existsSync(source)) {
        // Read the manifest once: its component counts feed the card and its
        // version is the local marketplace's answer to "what would an update
        // install?". Directory and git-checkout marketplaces often omit
        // `version` from the catalogue entry but carry it in plugin.json.
        const manifest = readManifest(source);
        components = componentsOf(source, manifest);
        if (typeof manifest?.version === "string") {
          sourceVersion = manifest.version;
        }
      } else if (cached?.components) {
        components = componentsFromCatalog(cached.components);
      }
      plugins.push({
        spec,
        name: entry.name,
        marketplace,
        version:
          typeof entry.version === "string"
            ? entry.version
            : sourceVersion ??
              (typeof cachedEntry?.version === "string"
                ? cachedEntry.version
                : undefined),
        description:
          typeof entry.description === "string"
            ? entry.description
            : typeof cachedEntry?.description === "string"
              ? cachedEntry.description
              : "",
        category:
          typeof entry.category === "string"
            ? entry.category
            : typeof cachedEntry?.category === "string"
              ? cachedEntry.category
              : undefined,
        homepage:
          typeof entry.homepage === "string" ? entry.homepage : undefined,
        installs:
          typeof cached?.unique_installs === "number"
            ? cached.unique_installs
            : undefined,
        components,
        sourcePath: source ?? undefined,
        installed: installed.has(spec),
      });
    }
  }

  return {
    plugins: plugins.sort((a, b) => a.name.localeCompare(b.name)),
    marketplaces: marketplaces.sort((a, b) => a.name.localeCompare(b.name)),
    errors,
  };
}

export function listPlugins(
  cwd: string,
  scope: PluginSettingsScope,
): PluginListing {
  const market = listMarketplacePlugins();
  const latest = new Map<string, string>();
  for (const p of market.plugins) {
    if (p.version) {
      latest.set(p.spec, p.version);
    }
  }
  return {
    installed: listInstalledPlugins(cwd, scope).map((p) => {
      if (p.missing) {
        // Update needs files to compare/install over; repair a stale record
        // by reinstalling from the marketplace instead.
        return p;
      }
      const available = latest.get(p.spec);
      const cmp = comparePluginVersions(available, p.version);
      return cmp !== null && cmp > 0 && available
        ? { ...p, updateTo: available }
        : p;
    }),
    marketplace: market.plugins,
    marketplaces: market.marketplaces,
    errors: market.errors,
  };
}

/**
 * Compare version-shaped strings, loosely following semver.
 *
 * Claude Code stores `record.version` from the plugin manifest when it has
 * one and from the marketplace source's commit sha or ref when it does not.
 * A sha is not an older version than a number, so this returns null whenever
 * either side is not version-shaped; callers then offer no Update button
 * rather than guessing. A leading `v`, build metadata (`+sha`) and prerelease
 * tails are understood; missing core segments count as zero.
 */
export function comparePluginVersions(
  a: string | undefined,
  b: string | undefined,
): number | null {
  const pa = parsePluginVersion(a);
  const pb = parsePluginVersion(b);
  if (!pa || !pb) {
    return null;
  }
  for (let i = 0; i < Math.max(pa.core.length, pb.core.length); i++) {
    const x = pa.core[i] ?? 0;
    const y = pb.core[i] ?? 0;
    if (x !== y) {
      return x > y ? 1 : -1;
    }
  }
  // No prerelease is newer than any prerelease of the same core.
  if (!pa.pre.length && !pb.pre.length) {
    return 0;
  }
  if (!pa.pre.length) {
    return 1;
  }
  if (!pb.pre.length) {
    return -1;
  }
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) {
      return -1;
    }
    if (y === undefined) {
      return 1;
    }
    const xNumeric = /^\d+$/.test(x);
    const yNumeric = /^\d+$/.test(y);
    if (xNumeric && yNumeric) {
      const diff = Number(x) - Number(y);
      if (diff !== 0) {
        return diff > 0 ? 1 : -1;
      }
    } else if (xNumeric !== yNumeric) {
      return xNumeric ? -1 : 1;
    } else if (x !== y) {
      return x > y ? 1 : -1;
    }
  }
  return 0;
}

function parsePluginVersion(
  value: string | undefined,
): { core: number[]; pre: string[] } | null {
  if (typeof value !== "string") {
    return null;
  }
  const match =
    /^[vV]?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
      value.trim(),
    );
  if (!match) {
    return null;
  }
  return {
    core: match[1].split(".").map((n) => Number(n)),
    pre: match[2] ? match[2].split(".") : [],
  };
}

/**
 * Write this settings scope's `enabledPlugins[spec]`.
 *
 * User scope writes `~/.claude/settings.json`; Project scope writes
 * `.claude/settings.local.json` (personal, untracked), the same file the
 * skills tab uses.
 */
export function setPluginEnabled(
  cwd: string,
  scope: PluginSettingsScope,
  spec: string,
  enabled: boolean,
): string {
  const file = settingsFileFor(cwd, scope);
  const data = readJsonForWrite(file);
  if (
    !data.enabledPlugins ||
    typeof data.enabledPlugins !== "object" ||
    Array.isArray(data.enabledPlugins)
  ) {
    data.enabledPlugins = {};
  }
  data.enabledPlugins[spec] = enabled;
  writeJsonAtomic(file, data);
  return file;
}
