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
 * caches files, which is the CLI's job. The panel lists and toggles, and an
 * install button hands the command to a visible terminal.
 */

/** The settings tiers the toolbar's scope selector edits, lowest first. */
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

export interface InstalledPlugin {
  /** `name@marketplace`, the key `enabledPlugins` and the CLI use. */
  spec: string;
  name: string;
  marketplace: string;
  version?: string;
  description: string;
  installScope: PluginInstallScope;
  installPath: string;
  /** Effective state for this project. */
  enabled: boolean;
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
 * Enablement is resolved over the cascade up to the selected tier, so the
 * switch shows what that tier produces. A higher tier can still shadow it;
 * `effectiveFrom` names the file that supplied the value.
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
  for (const [spec, value] of Object.entries(map as Record<string, unknown>)) {
    const records = (Array.isArray(value) ? value : [value]).filter(
      (r): r is any => !!r && typeof r === "object",
    );
    // Prefer the most specific install for this tier; fall back to a user
    // install, which is available in every project.
    const record =
      scope === "user"
        ? records.find((r) => r.scope === "user")
        : scope === "project"
          ? records.find((r) => r.scope === "project") ??
            records.find((r) => r.scope === "user")
          : records.find((r) => r.scope === "local") ??
            records.find((r) => r.scope === "project") ??
            records.find((r) => r.scope === "user");
    if (!record) {
      continue;
    }
    const installPath =
      typeof record.installPath === "string" ? record.installPath : "";
    if (!installPath || !fs.existsSync(installPath)) {
      continue;
    }
    const { name, marketplace } = splitSpec(spec);
    const manifest = readManifest(installPath);
    const installScope: PluginInstallScope =
      record.scope === "project" || record.scope === "local" ? record.scope : "user";
    // A user install is on by default; a project-scoped install needs an
    // explicit `true` in that project's settings (same rule the CLI uses).
    const explicit = effective[spec];
    const enabled =
      explicit === false ? false : explicit === true ? true : installScope !== "project";
    const own = inScope[spec];
    out.push({
      spec,
      name,
      marketplace,
      version: typeof record.version === "string" ? record.version : undefined,
      description: typeof manifest.description === "string" ? manifest.description : "",
      installScope,
      installPath,
      enabled,
      inScope: typeof own === "boolean" ? own : null,
      inherited: typeof own !== "boolean",
      effectiveFrom: effectiveFrom[spec] ?? "default",
      components: componentsOf(installPath, manifest),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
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
  const installed = new Set(Object.keys(installedMap));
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
    if (!location) {
      errors.push(`${marketplace}: no install location`);
      continue;
    }
    const manifest = readJsonFile(
      path.join(location, ".claude-plugin", "marketplace.json"),
    );
    const entries = Array.isArray(manifest?.plugins) ? manifest.plugins : [];
    if (!entries.length) {
      errors.push(`${marketplace}: marketplace.json missing or has no plugins`);
      continue;
    }
    marketplaces.push({
      name: marketplace,
      description:
        typeof manifest?.description === "string" ? manifest.description : undefined,
      count: entries.length,
    });
    for (const entry of entries) {
      if (!entry || typeof entry.name !== "string") {
        continue;
      }
      const spec = `${entry.name}@${marketplace}`;
      const cached = catalog[spec];
      const cachedEntry = cached?.marketplace_entry;
      let components: PluginComponents | undefined;
      const source =
        typeof entry.source === "string" &&
        (entry.source.startsWith(".") || path.isAbsolute(entry.source))
          ? path.resolve(location, entry.source)
          : null;
      if (source && fs.existsSync(source)) {
        components = componentsOf(source, readManifest(source));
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
            : typeof cachedEntry?.version === "string"
              ? cachedEntry.version
              : undefined,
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
  return {
    installed: listInstalledPlugins(cwd, scope),
    marketplace: market.plugins,
    marketplaces: market.marketplaces,
    errors: market.errors,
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
