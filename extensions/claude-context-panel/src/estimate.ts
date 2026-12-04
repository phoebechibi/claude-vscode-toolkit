import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { execFileSync } from "child_process";
import type { CategoryEstimate, ContextSources, SourceUsageCount } from "./types";
import { claudeHome } from "./scanner";
import { pickPluginRecord, recordScope } from "./plugin-config";

/**
 * Estimated 6-way context breakdown.
 *
 * The exact split is not recoverable from disk: Claude Code does not persist the
 * system prompt, tool schemas, skill bodies or MCP tool definitions anywhere we
 * can read (the `api-request` record only carries model/betas/max_tokens/
 * thinking/context_management, and `api-request-blob` only the final user
 * message). So every category except Messages is an estimate.
 *
 * The constants below were calibrated against a real session whose exact
 * per-request input sizes we can measure. They are deliberately centralised so
 * they can be corrected in one place.
 */

/**
 * System prompt baseline, tokens.
 *
 * Calibrated so the estimated categories account for a plausible share of a
 * real session's context. These are deliberately coarse: the exact values are
 * not recoverable from disk, so the split is indicative rather than precise.
 */
const SYSTEM_PROMPT_BASE = 3_000;
/** Tokens added per line of CLAUDE.md that was loaded. */
const CLAUDE_MD_PER_LINE = 4;
/** Built-in tool schema cost per tool, tokens. */
const TOOL_SCHEMA_PER_TOOL = 150;
/** Number of built-in tools typically available. */
const BUILTIN_TOOL_COUNT = 30;
/** MCP tool schema cost per server, tokens. */
const MCP_TOKENS_PER_SERVER = 900;
/**
 * Skill overhead, tokens. Only a skill's frontmatter (name + description) sits
 * in context until the skill is invoked, so this is intentionally small.
 */
const SKILL_OVERHEAD = 40;

/** Rough token estimate for text: ~4 chars per token. */
function approxTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** 241424 -> "241K", for tooltip text. */
function fmtTok(n: number): string {
  if (n >= 1e6) {
    return `${(n / 1e6).toFixed(1)}M`;
  }
  if (n >= 1e3) {
    return `${Math.round(n / 1e3)}K`;
  }
  return String(n);
}

/** Count non-empty lines in a file, 0 when unreadable. */
function countLines(p: string): number {
  try {
    const txt = fs.readFileSync(p, "utf8");
    return txt.split("\n").filter((l) => l.trim()).length;
  } catch {
    return 0;
  }
}

/** Enumerate skills across the config dir and the user skills dir. */
/**
 * Per-skill listing overrides, as written to `settings.json`.
 *
 * `on` / absent  - listed with its description (default)
 * `name-only`    - listed without its description, so ~0 context cost
 * `user-invocable-only` - hidden from the model, still /name
 * `off`          - hidden from the model entirely, 0 context cost
 *
 * See the `skillOverrides` key in Claude Code's settings schema.
 */
export type SkillOverride = "on" | "name-only" | "user-invocable-only" | "off";

export interface SkillEntry {
  name: string;
  /** Directory the skill was read from. */
  root: string;
  /** Where the skill files live, independent of where overrides are written. */
  installScope: "user" | "project" | "plugin";
  description: string;
  /** Approximate tokens this skill adds to the listing. */
  tokens: number;
  /** Effective override, defaulting to "on". */
  override: SkillOverride;
  /** `disable-model-invocation: true` in the frontmatter. */
  modelDisabled: boolean;
  /** True when the skill is hidden from the model and costs nothing. */
  hidden: boolean;
}

/** A skill as shown in one scope of the editor. */
export interface ScopedSkill {
  name: string;
  description: string;
  installScope: "user" | "project" | "plugin";
  /** Effective state after merging user then project (project wins). */
  effective: SkillOverride;
  /** Override defined in the scope's own settings file, or null when inherited. */
  inScope: SkillOverride | null;
  /** True when the effective state is inherited rather than set in scope. */
  inherited: boolean;
  hidden: boolean;
  /** `disable-model-invocation: true`: user-invocable but never auto-listed. */
  modelDisabled?: boolean;
  /** Enabled plugin that ships this skill; undefined for user/project skills. */
  plugin?: string;
  /**
   * Set when another surface owns this skill's switches ("computer-use" or
   * "browser-use"). The Skills tab still lists it — it is what the session
   * loads — but renders it read-only and points at the page that owns it.
   */
  managed?: string;
  /**
   * Which tier supplied the effective value when this scope has no entry for
   * the skill. "default" means no settings file mentions it.
   */
  effectiveFrom?: "user" | "project" | "local" | "default";
  /**
   * In User scope, a higher tier that shadows the global value (project or
   * local), so the UI can explain why a global edit does not apply to this
   * checkout. Undefined otherwise.
   */
  higherOverride?: { scope: "project" | "local"; value: SkillOverride };
}

/** One scope's view of skills for the editor. */
export interface ScopedSkills {
  scope: "user" | "project" | "local";
  skills: ScopedSkill[];
}

/**
 * Read `skillOverrides` from every settings source that honours it.
 *
 * Mirrors Claude Code's precedence: user, then the project's checked-in
 * `settings.json`, then the project's private `settings.local.json`. All three
 * are read by the CLI; local wins over project, project wins over user.
 */
export function readSkillOverrides(cwd?: string): Record<string, SkillOverride> {
  const files: string[] = [path.join(claudeHome(), "settings.json")];
  if (cwd) {
    files.push(
      path.join(cwd, ".claude", "settings.json"),
      path.join(cwd, ".claude", "settings.local.json"),
    );
  }
  const out: Record<string, SkillOverride> = {};
  for (const f of files) {
    let d: unknown;
    try {
      d = JSON.parse(fs.readFileSync(f, "utf8"));
    } catch {
      continue;
    }
    const ov = (d as { skillOverrides?: unknown })?.skillOverrides;
    if (!ov || typeof ov !== "object") {
      continue;
    }
    for (const [k, v] of Object.entries(ov as Record<string, unknown>)) {
      if (v === "on" || v === "name-only" || v === "user-invocable-only" || v === "off") {
        out[k] = v;
      }
    }
  }
  return out;
}

/**
 * Enumerate skills across the config dir, the user skills dir and the project.
 *
 * Two subtleties that both inflate the count if ignored:
 *  - `~/.claude/skills/<name>` is frequently a *symlink* to
 *    `~/.agents/skills/<name>`, so scanning both roots double-counts. We key
 *    on the skill's own `name:` field and dedupe.
 *  - `skillOverrides` can hide a skill from the model entirely. A hidden skill
 *    costs no context and must not be counted as active.
 */
export function enumerateSkills(
  cwd?: string,
  opts?: { includePlugins?: boolean },
): {
  count: number;
  tokens: number;
  errors: string[];
  entries: SkillEntry[];
} {
  const roots = skillRoots(cwd, opts?.includePlugins === true);
  const overrides = readSkillOverrides(cwd);
  const byName = scanSkillRoots(roots, overrides);
  const errors: string[] = [];

  // Apply overrides last so a duplicate in a later root cannot resurrect a
  // skill that a higher-precedence root hid.
  let tokens = 0;
  let count = 0;
  for (const e of byName.values()) {
    const ov = e.override;
    // `disable-model-invocation` hides the skill from the model the same way
    // an "off" override does; it stays user-invocable. Without this the panel
    // counted skills Claude Code never lists.
    e.hidden = ov === "off" || ov === "user-invocable-only" || e.modelDisabled;
    if (e.hidden) {
      // Hidden from the model: contributes nothing to the listing.
      e.tokens = 0;
      continue;
    }
    if (ov === "name-only") {
      // Listed by name only, no description: a few tokens at most.
      e.tokens = approxTokens(e.name) + 4;
    }
    tokens += e.tokens;
    count++;
  }

  return { count, tokens, errors, entries: [...byName.values()] };
}

interface SkillRoot {
  dir: string;
  scope: "user" | "project" | "plugin";
  /** Namespace prefix for plugin skills, e.g. `exa:`. */
  prefix?: string;
}

/** The roots that define skills, tagged by the scope they belong to. */
function skillRoots(cwd?: string, includePlugins = false): SkillRoot[] {
  const roots: SkillRoot[] = [
    { dir: path.join(claudeHome(), "skills"), scope: "user" },
    { dir: path.join(os.homedir(), ".agents", "skills"), scope: "user" },
  ];
  if (cwd) {
    roots.push({ dir: path.join(cwd, ".claude", "skills"), scope: "project" });
  }
  if (includePlugins) {
    for (const plugin of enumeratePlugins(cwd).enabled) {
      if (plugin.skillDirs.length) {
        roots.push({
          dir: path.join(plugin.installPath, "skills"),
          scope: "plugin",
          prefix: `${plugin.name}:`,
        });
      }
    }
  }
  return roots;
}

/** Read every skill from the given roots, deduped by frontmatter name. */
function scanSkillRoots(
  roots: SkillRoot[],
  overrides: Record<string, SkillOverride>,
): Map<string, SkillEntry> {
  const byName = new Map<string, SkillEntry>();
  // A plugin skill symlinked into a user root would otherwise be counted twice
  // under two different names.
  const seenReal = new Set<string>();

  for (const { dir: root, scope, prefix } of roots) {
    let entries: string[] = [];
    try {
      entries = fs.readdirSync(root);
    } catch {
      continue;
    }
    for (const dirName of entries) {
      const dir = path.join(root, dirName);
      try {
        if (!fs.statSync(dir).isDirectory()) {
          continue;
        }
      } catch {
        continue;
      }
      let real = dir;
      try {
        real = fs.realpathSync(dir);
      } catch {
        /* keep the literal path */
      }
      if (seenReal.has(real)) {
        continue;
      }
      const skillFile = path.join(dir, "SKILL.md");
      let txt = "";
      try {
        txt = fs.readFileSync(skillFile, "utf8");
      } catch {
        try {
          const alt = fs
            .readdirSync(dir)
            .filter((f) => f.toLowerCase().endsWith(".md"))
            .sort((a, b) => a.length - b.length)[0];
          if (alt) {
            txt = fs.readFileSync(path.join(dir, alt), "utf8");
          }
        } catch {
          /* unreadable skill dir */
        }
      }
      if (!txt) {
        continue;
      }

      const fm = txt.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      const rawName = fm?.[1]?.match(/^name:\s*(.+)$/m)?.[1]?.trim() || dirName;
      // Plugin skills are listed as `plugin:skill`; the override key Claude
      // Code uses is that namespaced name, not the bare frontmatter name.
      const name = prefix ? `${prefix}${rawName}` : rawName;
      const description =
        fm?.[1]?.match(/^description:\s*([\s\S]*?)(?=^\w|\Z)/m)?.[1]?.replace(/\s+/g, " ").trim() ??
        "";

      const fmEnd = txt.indexOf("\n---", 4);
      const header = fmEnd > 0 ? txt.slice(0, fmEnd) : txt.slice(0, 600);
      const entry: SkillEntry = {
        name,
        root,
        installScope: scope,
        description,
        tokens: approxTokens(header) + SKILL_OVERHEAD,
        override: overrides[name] ?? "on",
        modelDisabled: /^disable-model-invocation:\s*true\s*$/m.test(fm?.[1] ?? ""),
        hidden: false,
      };
      // A shared skill name resolves enterprise > personal > project
      // (code.claude.com/docs/en/skills, "Resolve skills that share a name").
      // User roots are pushed before the project root, so first-wins keeps the
      // personal skill, which is the one /<name> actually runs. Plugin names
      // are namespaced, so they never collide here.
      if (!byName.has(name)) {
        byName.set(name, entry);
        seenReal.add(real);
      }
    }
  }
  return byName;
}

/**
 * Skills for ONE editor scope.
 *
 * This is the distinction the flat enumeration blurred:
 *  - User scope: only globally installed skills; overrides read/written in
 *    `~/.claude/settings.json`, so changes apply to every project.
 *  - Project scope: every skill available in this project (global ones load
 *    here too, so they can be disabled for the repository), plus any
 *    project-installed skills. Overrides read/written in the checked-in
 *    `.claude/settings.json`.
 *  - Local scope: the same list, but overrides read/written in the private
 *    `.claude/settings.local.json`, which Claude Code sorts above project.
 *
 * The toggle reflects the override defined in the scope's own file; when that
 * file says nothing the skill is marked inherited and shows the merged
 * effective state up to that tier.
 */
export function enumerateScopedSkills(
  cwd: string,
  scope: "user" | "project" | "local",
  overridesInScope: Record<string, SkillOverride>,
  effectiveOverrides: Record<string, SkillOverride>,
): ScopedSkills {
  const all = skillRoots(cwd);
  const visible =
    scope === "user"
      ? all.filter((r) => r.scope === "user")
      : all; // project sees global + project skills
  const byName = scanSkillRoots(visible, effectiveOverrides);

  const skills: ScopedSkill[] = [...byName.values()]
    .map((e) => {
      const own = overridesInScope[e.name] ?? null;
      const effective = effectiveOverrides[e.name] ?? "on";
      return {
        name: e.name,
        description: e.description,
        installScope: e.installScope,
        effective,
        inScope: own,
        inherited: own === null,
        hidden: effective === "off" || effective === "user-invocable-only",
        modelDisabled: e.modelDisabled,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  return { scope, skills };
}

/**
 * Skills shipped by enabled plugins, grouped by plugin.
 *
 * They are listed alongside user/project skills because Claude Code lists them
 * too (`plugin:skill`), but their files are read-only: the panel can write a
 * `skillOverrides` entry, never the plugin's own directory.
 */
export function enumeratePluginSkills(
  cwd: string,
  overridesInScope: Record<string, SkillOverride>,
  effectiveOverrides: Record<string, SkillOverride>,
): ScopedSkill[] {
  const out: ScopedSkill[] = [];
  for (const plugin of enumeratePlugins(cwd).enabled) {
    if (!plugin.skillDirs.length) {
      continue;
    }
    const byName = scanSkillRoots(
      [
        {
          dir: path.join(plugin.installPath, "skills"),
          scope: "plugin",
          prefix: `${plugin.name}:`,
        },
      ],
      effectiveOverrides,
    );
    for (const e of byName.values()) {
      const own = overridesInScope[e.name] ?? null;
      const effective = effectiveOverrides[e.name] ?? "on";
      out.push({
        name: e.name,
        description: e.description,
        installScope: "plugin",
        plugin: plugin.name,
        effective,
        inScope: own,
        inherited: own === null,
        hidden: effective === "off" || effective === "user-invocable-only",
        modelDisabled: e.modelDisabled,
      });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** One enabled plugin and what it contributes to a session's context. */
export interface PluginInfo {
  /** `name@marketplace`, the key `enabledPlugins` uses. */
  spec: string;
  /** Bare name, used to namespace its skills (`exa:search`). */
  name: string;
  version?: string;
  installPath: string;
  /** Absolute skill directories the plugin ships. */
  skillDirs: string[];
  agentCount: number;
  /** MCP server names from the plugin's `mcp.json` / `.mcp.json`. */
  mcpServers: string[];
}

/**
 * Plugins enabled for this workspace.
 *
 * Plugin skills and MCP servers are listed to the model exactly like user ones,
 * so leaving them out undercounts both the Context sources row and the skills /
 * MCP token estimate. Hook-only plugins (notifiers, session bands) contribute
 * nothing here, which is why an "enabled plugins" count and a "skills/MCP from
 * plugins" count are reported separately.
 */
export function enumeratePlugins(cwd?: string): {
  enabled: PluginInfo[];
  installed: number;
  errors: string[];
} {
  const errors: string[] = [];
  const installedFile = path.join(claudeHome(), "plugins", "installed_plugins.json");
  const installedRaw = readJson(installedFile);
  const installedMap = installedRaw?.plugins;
  if (!installedMap || typeof installedMap !== "object") {
    return { enabled: [], installed: 0, errors };
  }

  const enabledMap = readEnabledPlugins(cwd);
  const enabled: PluginInfo[] = [];
  let installed = 0;

  for (const [spec, value] of Object.entries(installedMap as Record<string, unknown>)) {
    // Project and local installs belong to the workspace they were installed
    // for; another project's copy must not be counted, listed or shown as
    // enabled here even though its files share the global plugin cache.
    const rec = cwd
      ? pickPluginRecord(cwd, value, ["local", "project", "user"])
      : (Array.isArray(value) ? value : [value]).find(
          (r: any) => r && recordScope(r) === "user",
        );
    if (!rec) {
      continue;
    }
    const installPath =
      typeof rec.installPath === "string" ? rec.installPath : "";
    if (!installPath || !fs.existsSync(installPath)) {
      continue;
    }
    installed++;
    // Installing a plugin enables it, and only an explicit false disables it.
    // The exception is a project or local install: it belongs to one
    // workspace, so it needs an explicit `true` in that workspace's settings.
    const explicit = enabledMap[spec];
    const scoped = recordScope(rec) !== "user";
    if (explicit === false || (explicit === undefined && scoped)) {
      continue;
    }
    const name = spec.split("@")[0];
    const skillDirs = listSkillDirs(path.join(installPath, "skills"));
    const agentsDir = path.join(installPath, "agents");
    let agentCount = 0;
    try {
      agentCount = fs
        .readdirSync(agentsDir)
        .filter((f) => f.endsWith(".md")).length;
    } catch {
      agentCount = 0;
    }
    const mcpServers: string[] = [];
    for (const file of ["mcp.json", ".mcp.json"]) {
      const d = readJson(path.join(installPath, file));
      const servers = d?.mcpServers;
      if (servers && typeof servers === "object") {
        for (const key of Object.keys(servers)) {
          if (!mcpServers.includes(key)) {
            mcpServers.push(key);
          }
        }
      }
    }
    enabled.push({
      spec,
      name,
      version: typeof rec?.version === "string" ? rec.version : undefined,
      installPath,
      skillDirs,
      agentCount,
      mcpServers,
    });
  }

  enabled.sort((a, b) => a.name.localeCompare(b.name));
  return { enabled, installed, errors };
}

/** `~/.claude.json`, honouring CLAUDE_CONFIG_DIR like the CLI does. */
export function claudeJsonPath(): string {
  return process.env.CLAUDE_CONFIG_DIR
    ? path.join(process.env.CLAUDE_CONFIG_DIR, ".claude.json")
    : path.join(os.homedir(), ".claude.json");
}

const GIT = process.platform === "win32" ? "git" : "/usr/bin/git";
const projectKeyCache = new Map<string, string>();

/**
 * The project key Claude Code files this workspace's record under.
 *
 * Kept here (imported by mcp-config) because the record lookup below needs the
 * same answer: the CLI keys `projects[...]` by the directory's realpath and,
 * inside a checkout, by the git root — for a linked worktree, by the MAIN
 * checkout's root, which `--show-toplevel` does not report. A record written
 * under the literal folder path is therefore ignored by the CLI whenever the
 * folder is a repository subdirectory, a worktree, or reached through a
 * symlink. Verified against CLI 2.1.325.
 */
export function claudeProjectKey(cwd: string): string {
  let dir: string;
  try {
    dir = fs.realpathSync(cwd);
  } catch {
    return path.resolve(cwd);
  }
  const cached = projectKeyCache.get(dir);
  if (cached !== undefined) {
    return cached;
  }
  const key = gitProjectKey(dir);
  // The key only changes if the folder becomes (or stops being) a checkout
  // mid-session; the panel reuses one workspace, so a per-process memo keeps
  // the synchronous `git rev-parse` off every listing refresh.
  projectKeyCache.set(dir, key);
  return key;
}

function gitProjectKey(dir: string): string {
  try {
    const out = execFileSync(
      GIT,
      ["rev-parse", "--absolute-git-dir", "--git-common-dir", "--show-toplevel"],
      { cwd: dir, encoding: "utf8", timeout: 1500, stdio: ["ignore", "pipe", "ignore"] },
    ).trim().split("\n");
    const [gitDir, commonDir, top] = out;
    if (!gitDir || !commonDir || !top) {
      return dir;
    }
    const common = path.resolve(dir, commonDir);
    // A linked worktree's git dir is `<common>/worktrees/<name>`; a regular
    // checkout's is the common dir itself or a `.git` file pointing at it.
    if (path.resolve(dir, gitDir).startsWith(path.join(common, "worktrees") + path.sep)) {
      return path.dirname(common);
    }
    return path.resolve(dir, top);
  } catch {
    /* not a git repository, or git is unavailable */
    return dir;
  }
}

/** The project's record inside ~/.claude.json, the CLI-canonical key first. */
function projectRecord(data: any, cwd: string): any | null {
  const projects = data?.projects;
  if (!projects || typeof projects !== "object") {
    return null;
  }
  const targets = [claudeProjectKey(cwd), path.resolve(cwd)];
  for (const target of targets) {
    for (const [key, value] of Object.entries(projects)) {
      try {
        if (path.resolve(key) === target) {
          return value;
        }
      } catch {
        /* not a path */
      }
    }
  }
  return null;
}

function stringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/**
 * Project `.mcp.json` approval, as Claude Code cascades it.
 *
 * The lists can live in the legacy `~/.claude.json` project record and in the
 * three settings files; later files win per key. The panel itself writes
 * approvals to `.claude/settings.local.json`, so reading only the legacy record
 * reported a server the user had just approved as inactive.
 */
export function readProjectMcpApproval(
  cwd: string,
  claudeJson?: any,
): {
  all: boolean;
  enabled: Set<string>;
  disabled: Set<string>;
  errors: string[];
} {
  const errors: string[] = [];
  let all: boolean | undefined;
  let enabled: string[] | undefined;
  let disabled: string[] | undefined;

  const cj = claudeJson === undefined ? readJson(claudeJsonPath()) : claudeJson;
  const legacy = projectRecord(cj, cwd);
  if (legacy) {
    if (typeof legacy.enableAllProjectMcpServers === "boolean") {
      all = legacy.enableAllProjectMcpServers;
    }
    if (Array.isArray(legacy.enabledMcpjsonServers)) {
      enabled = stringArray(legacy.enabledMcpjsonServers);
    }
    if (Array.isArray(legacy.disabledMcpjsonServers)) {
      disabled = stringArray(legacy.disabledMcpjsonServers);
    }
  }

  const files = [
    path.join(claudeHome(), "settings.json"),
    path.join(cwd, ".claude", "settings.json"),
    path.join(cwd, ".claude", "settings.local.json"),
  ];
  for (const file of files) {
    if (!fs.existsSync(file)) {
      continue;
    }
    const d = readJson(file);
    if (!d || typeof d !== "object") {
      errors.push(`${file}: unreadable`);
      continue;
    }
    if (typeof d.enableAllProjectMcpServers === "boolean") {
      all = d.enableAllProjectMcpServers;
    }
    if (Array.isArray(d.enabledMcpjsonServers)) {
      enabled = stringArray(d.enabledMcpjsonServers);
    }
    if (Array.isArray(d.disabledMcpjsonServers)) {
      disabled = stringArray(d.disabledMcpjsonServers);
    }
  }

  return {
    all: all === true,
    enabled: new Set(enabled ?? []),
    disabled: new Set(disabled ?? []),
    errors,
  };
}

/**
 * Count MCP servers the session can actually call.
 *
 * Every store is resolved the way Claude Code resolves it: local > project >
 * user by name, with `disabledMcpServers` (in this project's ~/.claude.json
 * record) switching a name off regardless of the scope that defined it, and
 * `.mcp.json` servers needing approval. Counting the raw definitions
 * overstated the number whenever a server was disabled for the project, and
 * missed local-scope servers entirely.
 *
 * Plugin servers are namespaced (`plugin:<plugin>:<server>`), so they are
 * counted separately rather than being shadowed by a same-named user server.
 */
export function enumerateMcpServers(cwd?: string): {
  /** Servers the session can actually call: not disabled, project ones approved. */
  count: number;
  names: string[];
  /**
   * Every server name defined anywhere for this workspace — the user record,
   * the project `.mcp.json`, the project-local record and enabled plugins —
   * whether or not it is switched on. Skills have an installed/enabled split;
   * MCP's equivalent is defined/active, and the panel reports it the same way.
   */
  total: number;
  pluginCount: number;
  errors: string[];
} {
  const errors: string[] = [];
  const resolved = new Map<string, boolean>();
  const defined = new Set<string>();
  const pluginKeys = new Set<string>();

  const cjPath = claudeJsonPath();
  const cj = readJson(cjPath);
  if (cj === null && fs.existsSync(cjPath)) {
    errors.push(`${cjPath}: unreadable`);
  }
  const project = cwd ? projectRecord(cj, cwd) : null;
  const disabled = new Set(stringArray(project?.disabledMcpServers));

  const userServers = cj?.mcpServers;
  if (userServers && typeof userServers === "object") {
    for (const name of Object.keys(userServers)) {
      defined.add(name);
      resolved.set(name, !disabled.has(name));
    }
  }

  // Parked user servers (`mcpServersOff`, see mcp-config) are defined but not
  // active: off in every project until one copies them into its local record,
  // which the local-store branch below already counts.
  const parked = cj?.mcpServersOff;
  if (parked && typeof parked === "object" && !Array.isArray(parked)) {
    for (const name of Object.keys(parked)) {
      if (userServers && typeof userServers === "object" &&
          Object.prototype.hasOwnProperty.call(userServers, name)) {
        continue;
      }
      defined.add(name);
      resolved.set(name, false);
    }
  }

  // Project `.mcp.json` servers need approval. A pending or rejected entry is
  // not loaded, so it must not override a lower-precedence server of the same
  // name; an approved one does shadow it.
  if (cwd) {
    const p = path.join(cwd, ".mcp.json");
    const d = readJson(p);
    if (d === null && fs.existsSync(p)) {
      errors.push(`${p}: unreadable`);
    }
    const servers = d?.mcpServers;
    if (servers && typeof servers === "object") {
      const approval = readProjectMcpApproval(cwd, cj);
      errors.push(...approval.errors);
      for (const name of Object.keys(servers)) {
        // Defined whether or not it is approved: an unapproved server is a
        // configured source that is not in play, which the fraction shows.
        defined.add(name);
        if (approval.disabled.has(name)) {
          continue;
        }
        if (approval.all || approval.enabled.has(name)) {
          resolved.set(name, true);
        }
      }
    }
  }

  const localServers = project?.mcpServers;
  if (localServers && typeof localServers === "object") {
    for (const name of Object.keys(localServers)) {
      defined.add(name);
      resolved.set(name, !disabled.has(name));
    }
  }

  // Plugin servers carry their plugin in the name, so they never collide with
  // the three stores and are disabled under that same scoped key.
  const plugins = enumeratePlugins(cwd);
  for (const plugin of plugins.enabled) {
    for (const server of plugin.mcpServers) {
      const key = `plugin:${plugin.name}:${server}`;
      defined.add(key);
      resolved.set(key, !disabled.has(key));
      pluginKeys.add(key);
    }
  }
  errors.push(...plugins.errors);

  const names = [...resolved]
    .filter(([, on]) => on)
    .map(([name]) => name)
    .sort();
  return {
    count: names.length,
    names,
    total: defined.size,
    pluginCount: names.filter((name) => pluginKeys.has(name)).length,
    errors,
  };
}

/** Merged `enabledPlugins` (user, then project settings, project local last). */
function readEnabledPlugins(cwd?: string): Record<string, boolean> {
  const files = [path.join(claudeHome(), "settings.json")];
  if (cwd) {
    files.push(
      path.join(cwd, ".claude", "settings.json"),
      path.join(cwd, ".claude", "settings.local.json"),
    );
  }
  const out: Record<string, boolean> = {};
  for (const file of files) {
    const d = readJson(file);
    const map = d?.enabledPlugins;
    if (map && typeof map === "object") {
      for (const [spec, value] of Object.entries(map as Record<string, unknown>)) {
        if (typeof value === "boolean") {
          out[spec] = value;
        }
      }
    }
  }
  return out;
}

/** Skill directories (containing a markdown file) under one plugin's skills/. */
function listSkillDirs(root: string): string[] {
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(root);
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const name of entries) {
    const dir = path.join(root, name);
    try {
      if (!fs.statSync(dir).isDirectory()) {
        continue;
      }
      const hasMd = fs
        .readdirSync(dir)
        .some((f) => f.toLowerCase().endsWith(".md"));
      if (hasMd) {
        out.push(dir);
      }
    } catch {
      /* unreadable skill dir */
    }
  }
  return out;
}

function readJson(p: string): any {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

/** CLAUDE.md files that would be auto-loaded for a cwd. */
export function loadedClaudeMdLines(cwd: string): number {
  const files = [
    path.join(cwd, "CLAUDE.md"),
    path.join(cwd, ".claude", "CLAUDE.md"),
  ];
  return files.reduce((sum, f) => sum + countLines(f), 0);
}

export interface EstimateInput {
  /** Exact token count from the transcript. */
  messageTokens: number;
  /** Total context the API actually reported. */
  totalContext: number;
  cwd: string;
  skills: ReturnType<typeof enumerateSkills>;
  mcpServers: ReturnType<typeof enumerateMcpServers>;
}

/**
 * Build the 6 rows shown in the panel.
 *
 * `messageTokens` is the only exact figure; it is subtracted from the measured
 * context total, and the remaining budget is split across the estimated
 * categories in proportion to their independently computed sizes. Scaling by
 * relative weight (rather than clamping to the raw total) keeps every category
 * visible with a meaningful share even when the absolute estimates are off.
 */
export function estimateCategories(input: EstimateInput): CategoryEstimate[] {
  const systemPrompt =
    SYSTEM_PROMPT_BASE + loadedClaudeMdLines(input.cwd) * CLAUDE_MD_PER_LINE;
  const systemTools = BUILTIN_TOOL_COUNT * TOOL_SCHEMA_PER_TOOL;
  const mcpTools = input.mcpServers.count * MCP_TOKENS_PER_SERVER;
  const skills = input.skills.tokens;

  // `messageTokens` is a character/4 approximation of every content block. It
  // systematically overcounts, because it sums every tool_result ever written
  // to the transcript while the API truncates and evicts old ones as the
  // conversation grows — measured 1.12x on a 400-request session, and worse in
  // longer ones.
  //
  // Clamping it to `totalContext` (the obvious fix) is also wrong: it makes the
  // estimated budget exactly zero, every other category collapses to 0, and
  // Messages renders as 100.0% — which reads as a real signal and is pure
  // artefact.
  //
  // So the estimate is scaled to the measured total: Messages keeps the share
  // its raw size implies, and the remainder is split across the static
  // categories. This is the same "scale to fit" approach used for the static
  // categories, applied to the one row that was assumed exact.
  const rawMessages = input.messageTokens;
  const over = rawMessages > input.totalContext;
  const weights = systemPrompt + systemTools + mcpTools + skills;
  // In the overflow regime the raw count is known to include evicted content,
  // so do not let it drag Messages toward 100%. Give the static sources their
  // independently-estimated share and let Messages take the remainder. At a
  // large context the fixed overhead is genuinely small (~5-6%), so a high
  // Messages share is real; the difference from a flat-out clamp is that the
  // other rows stay visible instead of collapsing to exactly 0.
  const messages = over
    ? Math.max(0, input.totalContext - weights)
    : rawMessages;

  // Everything that is not the conversation itself.
  const budget = Math.max(0, input.totalContext - messages);
  const total = weights || 1;

  const staticSpecs: Array<{ key: string; label: string; weight: number }> = [
    { key: "systemPrompt", label: "System prompt", weight: systemPrompt },
    { key: "systemTools", label: "System tools", weight: systemTools },
    { key: "mcpTools", label: "MCP tools", weight: mcpTools },
    { key: "skills", label: "Skills", weight: skills },
  ];

  // Round each share, then dump the residual (rounding can sum to budget ±2)
  // into the largest weighted row so the static categories always total the
  // budget exactly.
  let allocated = 0;
  const staticRows = staticSpecs.map((s) => {
    const t = Math.round((s.weight / total) * budget);
    allocated += t;
    return { key: s.key, label: s.label, tokens: t, exact: false as const };
  });
  const biggest = staticRows.reduce((a, b) => (b.tokens > a.tokens ? b : a), staticRows[0]);
  if (biggest && allocated !== budget) {
    biggest.tokens = Math.max(0, biggest.tokens + (budget - allocated));
  }

  const rows: CategoryEstimate[] = [
    // Marked estimated whenever the raw count had to be scaled to fit. Even
    // when it fits, the figure is still a character/4 approximation, so the
    // UI's tilde is honest rather than decorative.
    {
      key: "messages",
      label: "Messages",
      tokens: messages,
      exact: false,
      note: over
        ? `Conversation estimate (${fmtTok(rawMessages)}) exceeds the API-reported context (${fmtTok(input.totalContext)}), because it counts tool results the API has since evicted. The split is scaled to fit and is indicative.`
        : undefined,
    },
    ...staticRows,
  ];

  // Static categories now consume exactly `budget`; Meta only appears when a
  // weight was zero and the residual could not be placed (e.g. no tools/skills
  // modelled at all), in which case it carries the remainder.
  const attributed = rows.reduce((a, r) => a + r.tokens, 0);
  const meta = input.totalContext - attributed;
  if (meta > 0) {
    rows.push({ key: "meta", label: "Meta context", tokens: meta, exact: false });
  }

  return rows;
}

/**
 * Split enumerated skills into the three groups the panel reports.
 *
 * "Enabled" deliberately follows the Skills editor's definition — anything
 * the settings did not switch off — rather than `enumerateSkills().count`,
 * which is narrower: it also drops `disable-model-invocation` skills. Those
 * are still enabled (the user can run them as a slash command), so counting
 * them as missing made the panel's "34 of 37" contradict the editor's "37
 * enabled". The model-listing difference is reported separately instead.
 */
export function summariseSkills(entries: SkillEntry[]): {
  /** Available to the session, i.e. not switched off by settings. */
  enabled: number;
  /** Listed to the model, i.e. enabled and invocable by the model. */
  listed: number;
  /** Enabled but user-invocable only. */
  unlisted: string[];
  /** Switched off by `skillOverrides`. */
  hidden: number;
} {
  const off = (e: SkillEntry) =>
    e.override === "off" || e.override === "user-invocable-only";
  const on = entries.filter((e) => !off(e));
  const unlisted = on.filter((e) => e.modelDisabled).map((e) => e.name).sort();
  return {
    enabled: on.length,
    listed: on.length - unlisted.length,
    unlisted,
    hidden: entries.length - on.length,
  };
}

/** Static context sources for the panel footer. */
export function buildContextSources(cwd?: string): ContextSources {
  // The panel lists every skill the session can use, so plugin-provided
  // skills are included; the Skills editor keeps its user/project-only view.
  const skills = enumerateSkills(cwd, { includePlugins: true });
  const mcp = enumerateMcpServers(cwd);
  const plugins = enumeratePlugins(cwd);
  const counts = summariseSkills(skills.entries);
  const pluginSkills = skills.entries.filter(
    (e) => e.installScope === "plugin" && !e.hidden,
  ).length;
  return {
    skills: counts.enabled,
    listedSkills: counts.listed,
    unlistedSkills: counts.unlisted.length,
    unlistedSkillNames: counts.unlisted,
    installedSkills: skills.entries.length,
    hiddenSkills: counts.hidden,
    mcpServers: mcp.count,
    installedMcpServers: mcp.total,
    plugins: plugins.enabled.length,
    installedPlugins: plugins.installed,
    pluginSkills,
    pluginMcpServers: mcp.pluginCount,
    pluginNames: plugins.enabled.map((p) => p.name),
    errors: [...skills.errors, ...mcp.errors],
  };
}

/**
 * The used-context maps the scanner folds per transcript, for one scope
 * (the main conversation, or the SubagentUsageReader's totals).
 */
export interface UsageMaps {
  /** Skill-tool call counts, per skill name. */
  skills?: Map<string, number>;
  /** Context occupied by injected skill bodies, per skill name. */
  skillSizes?: Map<string, number>;
  /** Where each measured skill body was read from. */
  skillDirs?: Map<string, string>;
  /** MCP call counts, per server token. */
  mcp?: Map<string, number>;
  /** Context occupied by MCP inputs and results, per server token. */
  mcpPayload?: Map<string, number>;
}

/**
 * Attribute what the session actually used back to the enumerable sources.
 *
 * The scanner folds Skill-tool calls, injected skill bodies and MCP traffic
 * per transcript (scanner.ts countToolUses / ingestUserContent). This
 * function merges the main conversation's maps with its subagents' — a
 * delegated agent calling a tool is still the session using it — and maps
 * raw keys onto display names:
 *
 *   - A skill body's directory attributes the skill to a plugin by
 *     `installPath` prefix against the enabled-plugin list, with the CLI's
 *     cache layout (`/plugins/cache/<marketplace>/<plugin>/`) as fallback. A
 *     slash-invoked plugin skill has no namespaced Skill-tool call, so its
 *     body (keyed by bare directory name) is folded into the namespaced
 *     entry when one exists, or re-keyed under the plugin prefix.
 *   - A plugin MCP server is listed as `plugin:<plugin>:<server>` and reaches
 *     the API with its colons sanitized to underscores (`plugin_exa_exa`), so
 *     only a key that exactly matches `plugin_<name>_<server>` for a known
 *     pair is attributed; anything else is reported under the raw token. A
 *     renamed or disabled server therefore degrades to an honest raw name
 *     instead of disappearing from the used list.
 */
export function buildSourceUsage(
  main: UsageMaps,
  sub: UsageMaps,
  plugins: PluginInfo[],
): {
  usedSkills: SourceUsageCount[];
  usedMcpServers: SourceUsageCount[];
  usedPlugins: SourceUsageCount[];
} {
  const counts = mergeCounts(main.skills, sub.skills);
  const sizes = mergeCounts(main.skillSizes, sub.skillSizes);
  const dirs = new Map(main.skillDirs ?? []);
  for (const [name, dir] of sub.skillDirs ?? []) {
    if (!dirs.has(name)) {
      dirs.set(name, dir);
    }
  }
  const mcpCounts = mergeCounts(main.mcp, sub.mcp);
  const mcpPayload = mergeCounts(main.mcpPayload, sub.mcpPayload);

  const pluginNames = new Set(plugins.map((p) => p.name));
  const installPaths = plugins
    .filter((p) => p.installPath)
    .map((p) => [p.installPath, p.name] as const);
  const pluginTally = new Map<string, { count: number; tokens: number }>();
  const bumpPlugin = (name: string, count: number, tokens: number): void => {
    const t = pluginTally.get(name) ?? { count: 0, tokens: 0 };
    t.count += count;
    t.tokens += tokens;
    pluginTally.set(name, t);
  };

  // The plugin a skill body belongs to. Anchored on the enabled-plugin list
  // first — the same enumeration the counts come from — so a marketplace or
  // install-layout change degrades to the cache-path fallback, then to no
  // attribution, without ever mis-crediting a user skill.
  const pluginOwnerOf = (dir: string | undefined): string | undefined => {
    if (!dir) {
      return undefined;
    }
    for (const [root, name] of installPaths) {
      if (dir === root || dir.startsWith(`${root}/`)) {
        return name;
      }
    }
    const cache = /\/plugins\/cache\/[^/]+\/([^/]+)\//.exec(dir);
    return cache?.[1];
  };

  // Fold bare slash-route bodies into their namespaced plugin entries — both
  // routes inject the same body, and one row should carry both — then tally
  // every skill's size toward its plugin (if any). Counts join via the same
  // display key, so each call is credited exactly once.
  const skillTokens = new Map<string, number>();
  for (const [name, tokens] of sizes) {
    const owner = pluginOwnerOf(dirs.get(name));
    const key =
      owner && !name.startsWith(`${owner}:`) ? `${owner}:${name}` : name;
    skillTokens.set(key, (skillTokens.get(key) ?? 0) + tokens);
  }
  for (const [key, tokens] of skillTokens) {
    const owner = ownerPrefix(key, pluginNames);
    if (owner) {
      bumpPlugin(owner, counts.get(key) ?? 0, tokens);
    }
  }

  const usedSkills: SourceUsageCount[] = [];
  for (const name of new Set([...counts.keys(), ...skillTokens.keys()])) {
    const count = counts.get(name) ?? 0;
    const tokens = skillTokens.get(name) ?? 0;
    usedSkills.push(tokens ? { name, count, tokens } : { name, count });
  }

  const usedMcpServers: SourceUsageCount[] = [];
  for (const [token, count] of mcpCounts) {
    let name = token;
    if (token.startsWith("plugin_")) {
      for (const plugin of plugins) {
        const hit = plugin.mcpServers.find(
          (server) => `plugin_${plugin.name}_${server}` === token,
        );
        if (hit) {
          name = `plugin:${plugin.name}:${hit}`;
          bumpPlugin(plugin.name, count, mcpPayload.get(token) ?? 0);
          break;
        }
      }
    }
    const tokens = mcpPayload.get(token) ?? 0;
    usedMcpServers.push(tokens ? { name, count, tokens } : { name, count });
  }

  const usedPlugins: SourceUsageCount[] = [...pluginTally]
    .map(([name, t]) => (t.tokens ? { name, count: t.count, tokens: t.tokens } : { name, count: t.count }));

  return {
    usedSkills: byCountDesc(usedSkills),
    usedMcpServers: byCountDesc(usedMcpServers),
    usedPlugins: byCountDesc(usedPlugins),
  };
}

/** `plugin:skill` -> `plugin`, when `plugin` is enabled. */
function ownerPrefix(name: string, pluginNames: Set<string>): string | undefined {
  const cut = name.indexOf(":");
  const owner = cut > 0 ? name.slice(0, cut) : "";
  return pluginNames.has(owner) ? owner : undefined;
}

/** Sum two optional per-name count maps into one. */
function mergeCounts(
  a?: Map<string, number>,
  b?: Map<string, number>,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const [name, count] of a ?? []) {
    out.set(name, count);
  }
  for (const [name, count] of b ?? []) {
    out.set(name, (out.get(name) ?? 0) + count);
  }
  return out;
}

/** Most used first, then alphabetical, so the panel reads deterministically. */
function byCountDesc(list: SourceUsageCount[]): SourceUsageCount[] {
  return list.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}
