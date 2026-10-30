import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { enumeratePlugins } from "./estimate";
import type { SkillEntry, SkillOverride } from "./estimate";

/**
 * Reading and writing Claude Code's on-disk configuration: subagent definitions
 * (`.claude/agents/*.md`) and skill enable/disable state
 * (`skillOverrides` in settings).
 *
 * Everything here is filesystem-only. Claude Code re-reads agent files at
 * session start and `skillOverrides` per launch, so edits made while a session
 * is running take effect the next time that session starts — the UI says so
 * rather than pretending the change is live.
 */

/** Where an agent or skill definition came from. */
export type Source = "user" | "project" | "local";

/** One subagent definition, as read from disk. */
export interface AgentEntry {
  /** Frontmatter `name`, or the filename stem when absent. */
  name: string;
  description: string;
  /** Frontmatter `model` verbatim, e.g. "opus", "inherit", "claude-opus-5[1m]". */
  model: string;
  /** Resolved tools list, or null when the agent inherits the default set. */
  tools: string[] | null;
  /** Extra frontmatter keys, preserved verbatim on write. */
  extras: Record<string, string>;
  /** Markdown body — the agent's system prompt. */
  body: string;
  /** Which settings scope this definition lives in. */
  source: Source;
  /** Absolute path of the defining file. */
  filePath: string;
  /** True for Claude Code's built-in agents, which cannot be edited. */
  builtin: boolean;
  /** True when the file carries the `.disabled` tail and Claude cannot see it. */
  disabled: boolean;
  /** True when a user or project agent shadows this built-in. */
  shadowed?: boolean;
  /**
   * Name of the enabled plugin that ships this agent.
   *
   * Plugin agents are listed for visibility but are read-only: editing one
   * writes into the plugin cache, which the next plugin update overwrites, and
   * disabling it would rename a file the plugin owns.
   */
  plugin?: string;
}

/**
 * Built-in agents, defined in the CLI binary rather than on disk.
 *
 * Their `model` defaults are the values the binary hard-codes. Claude Code
 * inserts built-ins first and lets user/project definitions with the same
 * `agentType` override them, so a shadowed built-in is shown as overridden.
 */
const BUILTIN_AGENTS: Array<
  Omit<AgentEntry, "filePath" | "source" | "body" | "disabled">
> = [
  {
    name: "general-purpose",
    description:
      "General-purpose subagent for researching complex questions, searching for code, and executing multi-step tasks.",
    model: "inherit",
    tools: null,
    extras: {},
    builtin: true,
  },
  {
    name: "Explore",
    description:
      "Read-only search subagent for broad fan-out searches. Use when you need to locate code across a large or unfamiliar codebase.",
    model: "inherit",
    tools: ["Glob", "Grep", "Read", "Bash"],
    extras: { omitClaudeMd: "true" },
    builtin: true,
  },
  {
    name: "Plan",
    description:
      "Software architect subagent for designing implementation plans. Explores the codebase and designs an approach for approval.",
    model: "inherit",
    tools: ["Glob", "Grep", "Read", "Bash"],
    extras: { omitClaudeMd: "true" },
    builtin: true,
  },
  {
    name: "statusline-setup",
    description: "Configures the user's Claude Code status line setting.",
    model: "sonnet",
    tools: ["Read", "Edit"],
    extras: {},
    builtin: true,
  },
  {
    name: "claude-code-guide",
    description:
      "Use when the user asks questions about Claude Code, the Claude Agent SDK, or the Claude API — features, hooks, MCP servers, settings, IDE integrations.",
    model: "haiku",
    tools: null,
    extras: { permissionMode: "dontAsk" },
    builtin: true,
  },
];

/** Directories to scan for agent files, highest precedence last-write-wins. */
export function agentDirs(cwd: string): Array<{ dir: string; source: Source }> {
  return [
    { dir: path.join(claudeHome(), "agents"), source: "user" },
    { dir: path.join(cwd, ".claude", "agents"), source: "project" },
  ];
}

function claudeHome(): string {
  return process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude");
}

/** The user-level config dir, exported so callers can show it in the UI. */
export function claudeHomeDir(): string {
  return claudeHome();
}

/**
 * Atomic file write: temp file on the same volume, then rename over the
 * target, so a crash or disk-full mid-write cannot truncate the live config.
 */
export function writeFileAtomic(p: string, text: string): void {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  try {
    fs.renameSync(tmp, p);
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* best effort */
    }
    throw e;
  }
}

/**
 * Error raised when an agent file uses frontmatter this simple parser cannot
 * rewrite losslessly. Callers must refuse to save rather than silently
 * corrupting block scalars, comments or nested maps.
 */
export class LossyFrontmatterError extends Error {
  constructor(filePath: string, reason: string) {
    super(`${filePath}: ${reason}`);
    this.name = "LossyFrontmatterError";
  }
}

/** Files written on Windows keep CRLF; a stray `\r` breaks the per-line parse. */
function normalizeNewlines(raw: string): string {
  return raw.replace(/\r\n?/g, "\n");
}

function parseFrontmatter(raw: string): { fields: Record<string, string>; body: string } | null {
  const m = normalizeNewlines(raw).match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) {
    return null;
  }
  const fields: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) {
      continue;
    }
    fields[kv[1]] = unquoteYaml(stripYamlComment(kv[2].trim()));
  }
  return { fields, body: m[2].trim() };
}

/**
 * Drop a trailing YAML comment from an unquoted scalar.
 *
 * Claude's YAML treats `description: ship it # note` as the value "ship it".
 * Parsing it verbatim and writing it back would turn the comment into data, so
 * it is removed here — a no-op save then preserves the value Claude sees.
 */
export function stripYamlComment(v: string): string {
  if (v.startsWith('"') || v.startsWith("'")) {
    return v;
  }
  const i = v.search(/\s#/);
  return i >= 0 ? v.slice(0, i).trimEnd() : v;
}

/**
 * Parse the frontmatter of an existing file and confirm it uses only simple
 * single-line `key: value` scalars this editor can rewrite without losing
 * data. Throws LossyFrontmatterError for block scalars (`|`/`>`), nested maps,
 * list indentation, or comments a rewrite would drop.
 */
export function parseEditableFrontmatter(raw: string, filePath: string): {
  fields: Record<string, string>;
  body: string;
} {
  const m = normalizeNewlines(raw).match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) {
    throw new LossyFrontmatterError(filePath, "no frontmatter block found");
  }
  return parseFrontmatterBlock(m, filePath);
}

/**
 * Same flat-scalar check, but a file with no frontmatter is valid and yields
 * an empty field map. Command files may legitimately be markdown alone.
 */
export function parseOptionalEditableFrontmatter(raw: string, filePath: string): {
  fields: Record<string, string>;
  body: string;
} {
  const normalized = normalizeNewlines(raw);
  const m = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) {
    return { fields: {}, body: normalized.trim() };
  }
  return parseFrontmatterBlock(m, filePath);
}

function parseFrontmatterBlock(m: RegExpMatchArray, filePath: string): {
  fields: Record<string, string>;
  body: string;
} {
  const fields: Record<string, string> = {};
  for (const line of m[1].split("\n")) {
    if (!line.trim()) {
      continue;
    }
    // Comments and indented/nested content would be dropped on rewrite.
    if (/^\s+/.test(line) || /^\s*#/.test(line)) {
      throw new LossyFrontmatterError(
        filePath,
        "contains nested YAML or comments that this editor cannot preserve; edit the file directly",
      );
    }
    const kv = line.match(/^([A-Za-z0-9_-]+):(?:\s*(.*))?$/);
    if (!kv) {
      throw new LossyFrontmatterError(filePath, `unparseable frontmatter line: ${line.trim()}`);
    }
    const val = (kv[2] ?? "").trim();
    // Block scalars (`|`, `>-`) and flow collections are out of scope for the
    // flat form. Anchor on the whole value: a scalar that merely ENDS with
    // ">" (e.g. argument-hint: <file>) is ordinary text, not a block marker.
    if (/^[|>][+-]?$/.test(val) || /^[[{]/.test(val)) {
      throw new LossyFrontmatterError(
        filePath,
        `key "${kv[1]}" uses a block scalar or collection; edit the file directly`,
      );
    }
    fields[kv[1]] = unquoteYaml(stripYamlComment(val));
  }
  return { fields, body: m[2].trim() };
}

/** Decode a single-line YAML scalar we wrote; tolerate quotes and \n escapes. */
export function unquoteYaml(v: string): string {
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
 * Serialize one scalar as YAML safely. A bare scalar is emitted only when it
 * contains no character that could start a new key or be misparsed (newline,
 * leading "-"/"#"/quote, ": ", trailing space). Anything else is encoded as a
 * JSON double-quoted string, which is valid YAML and cannot inject keys.
 */
export function yamlScalar(v: string): string {
  if (v === "") {
    return '""';
  }
  // A leading indicator (`-`, `?`, `:`, a bracket…) would make YAML read the
  // scalar as a list item, mapping key or flow collection. "description: - x"
  // is invalid YAML, so anything of that shape is quoted.
  const startsWithIndicator = /^[-?:,[\]{}#&*!|>'"%@`]/.test(v);
  if (
    !startsWithIndicator &&
    /^[A-Za-z0-9 _./,+()[\]<>@!?;*=&%-]+$/.test(v) &&
    !/[:#\[\]{}&*!|>'"%@`]/.test(v)
  ) {
    return v;
  }
  return JSON.stringify(v);
}

/** Serialize frontmatter back to `---`-delimited YAML. */
function serializeFrontmatter(fields: Record<string, string>, body: string): string {
  const rest = Object.entries(fields).filter(
    ([k]) => k !== "name" && k !== "description",
  );
  const ordered: Array<[string, string]> = [
    ["name", fields.name ?? ""],
    ["description", fields.description ?? ""],
    ...rest,
  ];
  const lines = ordered.map(([k, v]) => `${k}: ${yamlScalar(v ?? "")}`);
  return `---\n${lines.join("\n")}\n---\n\n${body.replace(/\s+$/, "")}\n`;
}

/**
 * Enumerate every subagent: built-ins, user-level and project-level.
 *
 * Precedence (verified against the CLI's `getActiveAgentsFromList`): built-ins
 * are inserted first, then plugins, then `~/.claude/agents/`, then project
 * dirs, with **last write winning** per name. So a project agent overrides a
 * user agent, and either overrides a built-in. We surface shadowed built-ins
 * rather than hiding them, so the user can see what they have overridden.
 */
/**
 * List agents for ONE editor scope.
 *
 *  - User scope: file agents in `~/.claude/agents` plus the built-ins (a
 *    built-in's model is overridden by writing a same-named user file, so
 *    built-ins are conceptually global and only shown here).
 *  - Project scope: only file agents in `<cwd>/.claude/agents`. Nothing
 *    global, and no built-ins — creating or editing here never writes outside
 *    the project.
 *
 * A project agent with the same name as a user/built-in one shadows it at
 * runtime (last-write-wins), and the UI marks that with a chip.
 */
export function listAgents(cwd: string, scope: Source = "user"): AgentEntry[] {
  const out: AgentEntry[] = [];

  const wantedSources: Source[] = scope === "project" ? ["project"] : ["user"];
  for (const { dir, source } of agentDirs(cwd)) {
    if (!wantedSources.includes(source)) {
      continue;
    }
    let files: string[] = [];
    try {
      // `.md` and `.md.disabled` — a disabled agent is hidden from Claude Code
      // but must still be listed here, otherwise switching it off would make
      // it vanish from the panel with no way back. `walk` skips dotfiles, so
      // neither name is ever hidden by a leading dot.
      files = walk(dir).filter(
        (f) =>
          f.toLowerCase().endsWith(".md") ||
          f.toLowerCase().endsWith(".md" + DISABLED_SUFFIX),
      );
    } catch {
      continue;
    }
    for (const filePath of files) {
      const entry = parseAgentFile(filePath, source);
      if (entry) {
        out.push(entry);
      }
    }
  }

  // Built-ins appear in user scope only, and are hidden when a user file of
  // the same name already shadows them.
  if (scope === "user") {
    const fileNames = new Set(out.filter((a) => !a.builtin).map((a) => a.name));
    for (const b of BUILTIN_AGENTS) {
      if (fileNames.has(b.name)) {
        continue;
      }
      out.push({
        ...b,
        body: "",
        source: "user",
        filePath: "",
        // Built-ins live in the CLI, not in a file, so they can never be
        // parked with the `.disabled` suffix: they are always live.
        disabled: false,
      });
    }
  }

  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Enabled plugins' subagents, for the Subagents tab.
 *
 * Read-only by design: a plugin's files live in the plugin cache, which a
 * plugin update replaces wholesale, so editing or disabling one here would be
 * silently undone (or would corrupt the cached copy).
 */
export function listPluginAgents(cwd: string): AgentEntry[] {
  const out: AgentEntry[] = [];
  for (const plugin of enumeratePlugins(cwd).enabled) {
    let files: string[] = [];
    try {
      files = walk(path.join(plugin.installPath, "agents")).filter((f) =>
        f.toLowerCase().endsWith(".md"),
      );
    } catch {
      continue;
    }
    for (const filePath of files) {
      const entry = parseAgentFile(filePath, "user");
      if (entry) {
        out.push({ ...entry, plugin: plugin.name });
      }
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** One agent definition file, or null when it has no usable frontmatter. */
function parseAgentFile(filePath: string, source: Source): AgentEntry | null {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
  const parsed = parseFrontmatter(raw);
  if (!parsed) {
    return null;
  }
  // The display name ignores the `.disabled` tail: an agent's identity is its
  // name, and showing `code-reviewer.md.disabled` in the row would make the
  // toggle look like it renamed the agent rather than parked it.
  const base = path.basename(filePath);
  const stem = isAgentFileDisabled(base)
    ? base.slice(0, -(DISABLED_SUFFIX.length + ".md".length))
    : base.slice(0, -".md".length);
  const toolsRaw = parsed.fields.tools;
  const extras: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed.fields)) {
    if (!["name", "description", "model", "tools"].includes(k)) {
      extras[k] = v;
    }
  }
  return {
    name: parsed.fields.name || stem,
    description: parsed.fields.description ?? "",
    model: parsed.fields.model || "inherit",
    tools: toolsRaw
      ? toolsRaw.split(",").map((t) => t.trim()).filter(Boolean)
      : null,
    extras,
    body: parsed.body,
    source,
    filePath,
    builtin: false,
    disabled: isAgentFileDisabled(filePath),
  };
}

/** Recursively list files under `dir`, skipping hidden entries. */
function walk(dir: string): string[] {
  const out: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith(".")) {
      continue;
    }
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...walk(p));
    } else if (e.isFile()) {
      out.push(p);
    }
  }
  return out;
}

/** Fields the editor form controls, on top of the raw markdown body. */
export interface AgentWriteFields {
  description: string;
  model: string;
  /** null/undefined means "all tools" (no `tools` key). */
  tools?: string[] | null;
  /** One of the eight Claude Code colors, or "" for none. */
  color?: string;
  /** When true, writes `omitClaudeMd: true`. */
  omitClaudeMd?: boolean;
  /** Frontmatter keys the form does not model, preserved verbatim on edit. */
  extras?: Record<string, string>;
}

/**
 * Write a subagent definition. Used for both create and full edit: the path is
 * derived from scope + name, and renaming is disabled for existing files, so
 * an edit rewrites the same file. Returns the path written.
 */
export function writeAgent(
  cwd: string,
  source: Source,
  name: string,
  fields: AgentWriteFields,
  body: string,
): string {
  const root = source === "project" ? path.join(cwd, ".claude", "agents") : path.join(claudeHome(), "agents");
  fs.mkdirSync(root, { recursive: true });
  const filePath = path.join(root, `${name}.md`);

  // Editing an existing file: refuse if its frontmatter uses constructs the
  // flat form cannot rewrite (block scalars, comments, nested maps), so a save
  // can never silently truncate content the user already had.
  if (fs.existsSync(filePath)) {
    parseEditableFrontmatter(fs.readFileSync(filePath, "utf8"), filePath);
  }

  // Start with the unknown frontmatter so modelled keys always win ordering.
  const modelled = new Set(["name", "description", "model", "tools", "color", "omitClaudeMd"]);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields.extras ?? {})) {
    if (!modelled.has(k) && typeof v === "string") {
      out[k] = v;
    }
  }
  out.name = name;
  out.description = fields.description;
  if (fields.model && fields.model !== "inherit") {
    out.model = fields.model;
  }
  if (fields.tools && fields.tools.length) {
    out.tools = fields.tools.join(", ");
  }
  if (fields.color && VALID_COLORS.includes(fields.color)) {
    out.color = fields.color;
  }
  if (fields.omitClaudeMd) {
    out.omitClaudeMd = "true";
  }

  writeFileAtomic(filePath, serializeFrontmatter(out, body));
  return filePath;
}

const VALID_COLORS = ["red", "blue", "green", "yellow", "purple", "orange", "pink", "cyan"];

export function setAgentModel(agent: AgentEntry, model: string): void {
  const raw = fs.readFileSync(agent.filePath, "utf8");
  // Throws LossyFrontmatterError for constructs this editor cannot preserve.
  const parsed = parseEditableFrontmatter(raw, agent.filePath);
  parsed.fields.model = model;
  writeFileAtomic(agent.filePath, serializeFrontmatter(parsed.fields, parsed.body));
}

/** Delete an agent definition file. Refuses to touch built-ins. */
export function deleteAgent(agent: AgentEntry): void {
  if (agent.builtin || !agent.filePath) {
    throw new Error(`${agent.name} is a built-in subagent and cannot be deleted`);
  }
  fs.unlinkSync(agent.filePath);
}

// ---------- skills ----------

/** All skills with their effective override, for the editor UI. */
export interface SkillRow extends SkillEntry {
  /** Which directory this skill lives in. */
  origin: "user" | "project";
}

/**
 * Settings files that honour `skillOverrides`, in Claude Code's precedence
 * order: user < project < local.
 *
 * All three are real read/write targets. `project` is the checked-in
 * `.claude/settings.json` shared with everyone who clones the repo; `local` is
 * `.claude/settings.local.json`, private to this checkout. Earlier versions
 * conflated the two — "Project" wrote the local file — so the local tier was
 * invisible even though Claude Code reads it.
 */
function settingsFiles(cwd: string): Array<{ p: string; source: Source }> {
  return [
    { p: path.join(claudeHome(), "settings.json"), source: "user" },
    { p: path.join(cwd, ".claude", "settings.json"), source: "project" },
    { p: path.join(cwd, ".claude", "settings.local.json"), source: "local" },
  ];
}

/** One tier's settings file, so other editors (hooks) write the same paths. */
export function settingsFilePath(cwd: string, source: Source): string {
  const file = settingsFiles(cwd).find((f) => f.source === source);
  if (!file) {
    throw new Error(`no settings file for source ${source}`);
  }
  return file.p;
}

/** Raw `skillOverrides` map from one settings file, or an empty map. */
function overridesAt(p: string): Record<string, SkillOverride> {
  const out: Record<string, SkillOverride> = {};
  let d: unknown;
  try {
    d = JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return out;
  }
  const ov = (d as { skillOverrides?: unknown })?.skillOverrides;
  if (!ov || typeof ov !== "object") {
    return out;
  }
  for (const [k, v] of Object.entries(ov as Record<string, unknown>)) {
    if (v === "on" || v === "name-only" || v === "user-invocable-only" || v === "off") {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Read `skillOverrides` from ONE settings file only.
 *
 * `readSkillOverrides` merges every source and reports the winning value; this
 * reports what a single file says, which is what the UI needs to show where a
 * skill's state came from.
 */
export function readSkillOverridesFrom(
  cwd: string,
  source: Source,
): Record<string, SkillOverride> {
  const file = settingsFiles(cwd).find((f) => f.source === source);
  return file ? overridesAt(file.p) : {};
}

/**
 * Merge overrides from user through `source`, inclusive.
 *
 * This is what each tier's view shows: User sees the global defaults, Project
 * adds the checked-in file, Local adds the private one — exactly the cascade
 * Claude Code applies, so the value on screen is the value this tier produces.
 */
export function readSkillOverridesUpTo(
  cwd: string,
  source: Source,
): Record<string, SkillOverride> {
  const files = settingsFiles(cwd);
  const last = files.findIndex((f) => f.source === source);
  const out: Record<string, SkillOverride> = {};
  for (const f of files.slice(0, last + 1)) {
    Object.assign(out, overridesAt(f.p));
  }
  return out;
}
/**
 * Set one skill's override in a specific settings file.
 *
 * The `source` is the scope the user picked in the UI, which is the whole
 * point: writing to the scope the skill happens to be installed under made
 * "Project" behave as a global change for the ~35 skills that live in ~/.claude.
 *
 * `"on"` is written as an explicit key rather than deleted, so the file records
 * the decision and a lower-precedence source cannot silently re-disable it.
 */
export function setSkillOverride(
  cwd: string,
  source: Source,
  name: string,
  value: SkillOverride,
): void {
  const file = settingsFiles(cwd).find((f) => f.source === source);
  if (!file) {
    throw new Error(`no settings file for source ${source}`);
  }
  const d = readSettingsOrThrow(file.p);
  const ov = ((d.skillOverrides as Record<string, unknown>) ?? {}) as Record<string, unknown>;
  ov[name] = value;
  d.skillOverrides = ov;
  writeSettingsAtomic(file.p, d);
}

/** Remove a skill's override entirely, restoring the default ("on"). */
export function clearSkillOverride(cwd: string, source: Source, name: string): void {
  const file = settingsFiles(cwd).find((f) => f.source === source);
  if (!file) {
    return;
  }
  let d: Record<string, unknown>;
  try {
    d = readSettingsOrThrow(file.p);
  } catch {
    // Nothing to clear (missing file or malformed JSON we must not rewrite).
    return;
  }
  const ov = (d.skillOverrides ?? {}) as Record<string, unknown>;
  delete ov[name];
  if (Object.keys(ov).length === 0) {
    delete d.skillOverrides;
  } else {
    d.skillOverrides = ov;
  }
  writeSettingsAtomic(file.p, d);
}

/**
 * The suffix a DISABLED subagent's file carries.
 *
 * Claude Code discovers subagents by walking `agents/` for `*.md`. A file that
 * does not end in `.md` is not found, so appending `.disabled` — rather than
 * inserting it before the extension — is what actually takes an agent out of
 * service. `foo.disabled.md` would still end in `.md` and would still load.
 *
 * Renaming is also reversible without losing anything: the file's contents,
 * its mtime and its position in the directory are all preserved, and re-enabling
 * is the same rename backwards. Deleting would not be.
 */
const DISABLED_SUFFIX = ".disabled";

/** True when an agent file is currently disabled. */
export function isAgentFileDisabled(filePath: string): boolean {
  return filePath.toLowerCase().endsWith(DISABLED_SUFFIX);
}

/**
 * Disable a subagent: rename `foo.md` to `foo.md.disabled`.
 *
 * Refuses to clobber an existing file at the target path. Both names can
 * legitimately exist if a user renamed things by hand, and overwriting one
 * with the other would destroy an agent definition silently.
 */
export function disableAgent(agent: AgentEntry): void {
  if (isAgentFileDisabled(agent.filePath)) {
    return;
  }
  const target = agent.filePath + DISABLED_SUFFIX;
  if (fs.existsSync(target)) {
    throw new Error(
      `${target} already exists; refusing to overwrite it. Remove or rename it by hand, then try again.`,
    );
  }
  fs.renameSync(agent.filePath, target);
}

/**
 * Re-enable a subagent: rename `foo.md.disabled` back to `foo.md`.
 *
 * Same refusal to overwrite, for the same reason.
 */
export function enableAgent(agent: AgentEntry): void {
  if (!isAgentFileDisabled(agent.filePath)) {
    return;
  }
  const target = agent.filePath.slice(0, -DISABLED_SUFFIX.length);
  if (fs.existsSync(target)) {
    throw new Error(
      `${target} already exists; refusing to overwrite it. Remove or rename it by hand, then try again.`,
    );
  }
  fs.renameSync(agent.filePath, target);
}

/**
 * Parse a settings file. A missing file yields `{}`; malformed JSON THROWS.
 *
 * Starting from `{}` on a parse error would make the next write erase every
 * other key (permissions, hooks, env, model) — a real data-loss bug, so the
 * caller must surface the failure and leave the file alone.
 */
export function readSettingsOrThrow(p: string): Record<string, unknown> {
  let raw: string;
  try {
    raw = fs.readFileSync(p, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw e;
  }
  if (!raw.trim()) {
    return {};
  }
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${p}: expected a JSON object at the top level`);
  }
  return parsed as Record<string, unknown>;
}

/**
 * Write settings atomically: serialise to a temp file on the same volume,
 * verify it parses back, then rename over the target. A crash or disk-full
 * during the write can no longer truncate the live file.
 */
export function writeSettingsAtomic(p: string, d: Record<string, unknown>): void {
  const text = `${JSON.stringify(d, null, 2)}\n`;
  // Sanity: never rename a payload we could not parse back.
  JSON.parse(text);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  try {
    fs.renameSync(tmp, p);
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* best effort */
    }
    throw e;
  }
}

/**
 * Delete a skill's directory.
 *
 * Only skills that live on disk under one of the roots we scan can be deleted;
 * symlinked entries (the `~/.claude/skills/<name>` -> `~/.agents/skills/<name>`
 * pattern) are refused, because removing the link is not what the user means
 * and would silently orphan the real directory.
 */
export function deleteSkill(entry: SkillEntry): void {
  const real = fs.realpathSync(entry.root);
  if (path.basename(path.dirname(entry.root)) === "skills" && fs.lstatSync(entry.root).isSymbolicLink()) {
    throw new Error(
      `${entry.name} is a symlink to ${real}. Delete the target directory instead.`,
    );
  }
  fs.rmSync(entry.root, { recursive: true, force: true });
}
