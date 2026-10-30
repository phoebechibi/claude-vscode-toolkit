import * as fs from "fs";
import * as path from "path";
import {
  claudeHomeDir,
  LossyFrontmatterError,
  parseOptionalEditableFrontmatter,
  stripYamlComment,
  unquoteYaml,
  writeFileAtomic,
  yamlScalar,
} from "./config";

/**
 * Custom slash commands: markdown files under `commands/`.
 *
 * Claude Code still reads this older form, and it is the form the panel
 * creates — a single `.md` file with optional frontmatter. Skills now create
 * commands too, but a skill is a directory with supporting files; editing one
 * with a flat form would destroy that structure, so the Commands tab only
 * touches files it can round-trip exactly.
 */

export type CommandScope = "user" | "project";

export interface CommandEntry {
  /** Relative path without `.md`: `deploy` or `frontend/component`. */
  name: string;
  /** What the user types, e.g. `/deploy` or `/frontend:component`. */
  invocation: string;
  description: string;
  /**
   * False when the description shown is the body's first line rather than a
   * frontmatter key. Saving an unchanged fallback must not freeze it into the
   * file, where it would stop tracking the body.
   */
  descriptionExplicit: boolean;
  argumentHint: string;
  allowedTools: string;
  model: string;
  disableModelInvocation: boolean;
  userInvocable: boolean;
  /** Frontmatter fields the form does not model, preserved on save. */
  extras: Record<string, string>;
  body: string;
  scope: CommandScope;
  filePath: string;
  /**
   * Name of the enabled plugin that ships this command.
   *
   * Plugin commands are listed for visibility but are read-only: the plugin
   * cache is replaced wholesale on update, so editing one here would be
   * silently undone.
   */
  plugin?: string;
  /**
   * True when the plugin is installed but switched off, so Claude Code does
   * not load this command. The row is still listed, read-only, so the
   * inventory is not silently smaller than the plugin editor's.
   */
  pluginDisabled?: boolean;
  /** Set when the file's frontmatter cannot be rewritten losslessly. */
  unreadable?: string;
}

export interface CommandListing {
  commands: CommandEntry[];
  errors: string[];
}

export interface CommandInput {
  description: string;
  argumentHint: string;
  allowedTools: string;
  model: string;
  disableModelInvocation: boolean;
  userInvocable: boolean;
  extras: Record<string, string>;
}

/** Where one tier's command files live. */
export function commandDir(cwd: string, scope: CommandScope): string {
  return scope === "project"
    ? path.join(cwd, ".claude", "commands")
    : path.join(claudeHomeDir(), "commands");
}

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
    } else if (e.isFile() && e.name.toLowerCase().endsWith(".md")) {
      out.push(p);
    }
  }
  return out;
}

/** `frontend/component` -> `/frontend:component` (Claude's namespace syntax). */
export function commandInvocation(name: string): string {
  return "/" + name.split("/").join(":");
}

/** Frontmatter keys the form models. `name` is intentionally not among them. */
const MODELLED = new Set([
  "description",
  "argument-hint",
  "allowed-tools",
  "model",
  "disable-model-invocation",
  "user-invocable",
]);

function truthy(v: string | undefined, fallback: boolean): boolean {
  if (v === undefined || v === "") {
    return fallback;
  }
  const s = v.trim().toLowerCase();
  if (["true", "yes", "on", "1"].includes(s)) {
    return true;
  }
  if (["false", "no", "off", "0"].includes(s)) {
    return false;
  }
  return fallback;
}

/** Tolerant read used for the list; the strict read guards the write path. */
function parseForList(raw: string): {
  fields: Record<string, string>;
  body: string;
  lossy?: string;
} {
  try {
    return parseOptionalEditableFrontmatter(raw, "");
  } catch (e) {
    if (!(e instanceof LossyFrontmatterError)) {
      throw e;
    }
    // Still show the command: flatten what a simple key/value scan can see
    // rather than hiding a file the user can edit by hand.
    const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
    const fields: Record<string, string> = {};
    if (m) {
      for (const line of m[1].split("\n")) {
        const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
        if (kv) {
          fields[kv[1]] = unquoteYaml(stripYamlComment(kv[2].trim()));
        }
      }
    }
    return {
      fields,
      body: (m ? m[2] : raw).trim(),
      lossy: e.message,
    };
  }
}

/** First non-empty markdown line, Claude's fallback when description is absent. */
function firstLine(body: string): string {
  const line = body
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  return line ?? "";
}

export function listCommands(cwd: string, scope: CommandScope): CommandListing {
  const root = commandDir(cwd, scope);
  const errors: string[] = [];
  const commands: CommandEntry[] = [];
  for (const filePath of walk(root)) {
    let raw: string;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch (e) {
      errors.push(`${filePath}: ${String((e as Error).message ?? e)}`);
      continue;
    }
    const parsed = parseForList(raw);
    const rel = path.relative(root, filePath).replace(/\\/g, "/");
    const name = rel.slice(0, -".md".length);
    const extras: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed.fields)) {
      if (!MODELLED.has(k)) {
        extras[k] = v;
      }
    }
    commands.push({
      name,
      invocation: commandInvocation(name),
      description: parsed.fields.description || firstLine(parsed.body),
      descriptionExplicit: parsed.fields.description !== undefined,
      argumentHint: parsed.fields["argument-hint"] || "",
      allowedTools: parsed.fields["allowed-tools"] || "",
      model: parsed.fields.model || "",
      disableModelInvocation: truthy(parsed.fields["disable-model-invocation"], false),
      userInvocable: truthy(parsed.fields["user-invocable"], true),
      extras,
      body: parsed.body,
      scope,
      filePath,
      unreadable: parsed.lossy,
    });
  }
  commands.sort((a, b) => a.name.localeCompare(b.name));
  return { commands, errors };
}

/**
 * Why a command name cannot be written, or null when it is fine.
 *
 * The name is the file name, so it is held to what the filesystem and Claude
 * Code both accept rather than to an invented ASCII slug: dots, spaces and
 * non-ASCII names are valid command files and must remain editable. Only path
 * traversal, separators, control/zero-width characters and the two characters
 * Claude rejects are refused.
 */
export function commandNameError(name: string): string | null {
  if (!name.trim()) {
    return "Command name is required.";
  }
  if (name !== name.trim()) {
    return "The command name cannot start or end with whitespace.";
  }
  if (name.includes(":")) {
    return "Use '/' for namespaces: commands/frontend/component.md becomes /frontend:component.";
  }
  if (name.includes("\\")) {
    return "Use '/' as the path separator.";
  }
  // Zero-width, bidi and control characters are rejected by Claude Code; the
  // angle brackets are the other two it refuses.
  if (/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff<>]/.test(name)) {
    return "The command name cannot contain control, zero-width or angle-bracket characters.";
  }
  for (const part of name.split("/")) {
    if (!part) {
      return "Each '/' must be followed by a path segment.";
    }
    if (part === "." || part === "..") {
      return 'A path segment cannot be "." or "..".';
    }
    if (part.startsWith(".")) {
      return "A path segment cannot start with a dot; the panel would not list it.";
    }
    if (part !== part.trim()) {
      return "A path segment cannot start or end with whitespace.";
    }
  }
  return null;
}

export function assertCommandName(name: string): void {
  const problem = commandNameError(name);
  if (problem) {
    throw new Error(problem);
  }
}

function serialize(fields: Record<string, string>, body: string): string {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(fields)) {
    lines.push(`${k}: ${yamlScalar(v)}`);
  }
  const text = body.replace(/\s+$/, "");
  if (!lines.length) {
    return `${text}\n`;
  }
  return `---\n${lines.join("\n")}\n---\n\n${text}\n`;
}

/**
 * Write a command file. The name is locked while editing: a rename would be a
 * move, and the flat form cannot tell whether that is what the user meant.
 */
export function saveCommand(
  cwd: string,
  scope: CommandScope,
  name: string,
  fields: CommandInput,
  body: string,
  originalName: string | null,
): string {
  assertCommandName(name);
  if (originalName !== null && originalName !== name) {
    throw new Error("Renaming a command is not supported; create a new one instead.");
  }
  if (!body.trim()) {
    throw new Error("The prompt cannot be empty.");
  }
  const root = commandDir(cwd, scope);
  const filePath = path.join(root, ...name.split("/")) + ".md";
  if (fs.existsSync(filePath) && originalName === null) {
    throw new Error(`${filePath} already exists; pick another name.`);
  }
  if (originalName !== null && !fs.existsSync(filePath)) {
    // The form was opened against a file that has since moved or been deleted;
    // recreating it from stale fields would silently undo that.
    throw new Error(`${filePath} no longer exists; reload and try again.`);
  }
  if (fs.existsSync(filePath)) {
    // Same guard as agent files: never rewrite YAML the flat form cannot keep.
    parseOptionalEditableFrontmatter(fs.readFileSync(filePath, "utf8"), filePath);
  }

  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(fields.extras)) {
    if (!MODELLED.has(k) && typeof v === "string") {
      out[k] = v;
    }
  }
  if (fields.description.trim()) {
    out.description = fields.description.trim();
  }
  if (fields.argumentHint.trim()) {
    out["argument-hint"] = fields.argumentHint.trim();
  }
  if (fields.allowedTools.trim()) {
    out["allowed-tools"] = fields.allowedTools.trim();
  }
  if (fields.model.trim()) {
    out.model = fields.model.trim();
  }
  // Booleans are written only when they differ from Claude's default.
  if (fields.disableModelInvocation) {
    out["disable-model-invocation"] = "true";
  }
  if (!fields.userInvocable) {
    out["user-invocable"] = "false";
  }
  writeFileAtomic(filePath, serialize(out, body));
  return filePath;
}

export function deleteCommand(cwd: string, entry: CommandEntry): void {
  fs.unlinkSync(entry.filePath);
  // A namespace directory left empty would shadow nothing but clutter the tree;
  // remove it (never the commands root itself).
  const root = commandDir(cwd, entry.scope);
  let dir = path.dirname(entry.filePath);
  while (dir !== root && dir.startsWith(root)) {
    try {
      if (fs.readdirSync(dir).length) {
        break;
      }
      fs.rmdirSync(dir);
      dir = path.dirname(dir);
    } catch {
      break;
    }
  }
}
