import {
  readSettingsOrThrow,
  settingsFilePath,
  writeSettingsAtomic,
} from "./config";

/**
 * Hooks stored in Claude Code's settings files.
 *
 * A hook is not one object: an event key holds matcher groups, and each group
 * holds handlers (`{ type, command, ... }`). The editor models ONE handler at a
 * time and keeps the surrounding group, because a group is only a filter shared
 * by its handlers — deleting a handler must not delete its siblings.
 *
 * Only settings-file hooks live here. Hooks declared in plugin `hooks.json`,
 * skill frontmatter or subagent frontmatter are read by the CLI from those
 * files and are not written by this editor.
 */

export type HookScope = "user" | "project" | "local";

/** Every event the current CLI documents, in reference order. */
export const HOOK_EVENTS = [
  "SessionStart",
  "Setup",
  "UserPromptSubmit",
  "UserPromptExpansion",
  "PreToolUse",
  "PermissionRequest",
  "PermissionDenied",
  "PostToolUse",
  "PostToolUseFailure",
  "PostToolBatch",
  "Notification",
  "MessageDisplay",
  "SubagentStart",
  "SubagentStop",
  "TaskCreated",
  "TaskCompleted",
  "Stop",
  "StopFailure",
  "TeammateIdle",
  "InstructionsLoaded",
  "ConfigChange",
  "CwdChanged",
  "DirectoryAdded",
  "FileChanged",
  "WorktreeCreate",
  "WorktreeRemove",
  "PreCompact",
  "PostCompact",
  "PreModelSwitch",
  "PostModelSwitch",
  "Elicitation",
  "ElicitationResult",
  "SessionEnd",
] as const;

export type HookEvent = (typeof HOOK_EVENTS)[number];

export const HOOK_TYPES = ["command", "http", "mcp_tool", "prompt", "agent"] as const;
export type HookType = (typeof HOOK_TYPES)[number];

/**
 * Handler types Claude Code actually runs for an event.
 *
 * Most events accept every type. SessionStart only runs command and MCP-tool
 * handlers, and Setup only runs command handlers; a handler of another type is
 * written and then silently skipped, so the form must not offer it.
 */
export function hookTypesForEvent(event: string): HookType[] {
  if (event === "SessionStart") {
    return ["command", "mcp_tool"];
  }
  if (event === "Setup") {
    return ["command"];
  }
  return [...HOOK_TYPES];
}

export interface HookEntry {
  /** `event\0groupIndex\0handlerIndex` — stable for one read of one file. */
  id: string;
  event: string;
  /** The matcher group this handler belongs to; "" means match all. */
  matcher: string;
  type: HookType | string;
  command: string;
  args: string[];
  /** True when the handler used `args: []` to force exec (no-shell) form. */
  argsPresent: boolean;
  shell: "" | "bash" | "powershell";
  async: boolean;
  asyncRewake: boolean;
  onFailure: "" | "continue" | "block";
  ifRule: string;
  /** Seconds, or null when the handler inherits the type default. */
  timeout: number | null;
  statusMessage: string;
  url: string;
  headers: Record<string, string>;
  allowedEnvVars: string[];
  server: string;
  tool: string;
  /** Raw JSON value for an MCP tool's arguments. */
  input: unknown;
  prompt: string;
  model: string;
  /** Fields this editor does not model, preserved on save. */
  extras: Record<string, unknown>;
  /** How many handlers share this matcher group (delete removes only one). */
  siblings: number;
  /** Short value signature, so a stale form cannot overwrite a changed file. */
  fingerprint: string;
  scope: HookScope;
  filePath: string;
  /**
   * Name of the enabled plugin that ships this hook.
   *
   * Plugin hooks are listed for visibility but are read-only: their file lives
   * in the plugin cache, which an update replaces, so this editor never writes
   * them.
   */
  plugin?: string;
  /**
   * True when the plugin is installed but switched off, so Claude Code does
   * not load this hook. The row is still listed, read-only, so the inventory
   * is not silently smaller than the plugin editor's.
   */
  pluginDisabled?: boolean;
  /** Set when the entry could not be read as a handler at all. */
  unreadable?: string;
}

export interface HookListing {
  hooks: HookEntry[];
  errors: string[];
}

export interface HookInput {
  event: string;
  matcher: string;
  type: HookType;
  command: string;
  args: string[];
  argsPresent: boolean;
  shell: "" | "bash" | "powershell";
  async: boolean;
  asyncRewake: boolean;
  onFailure: "" | "continue" | "block";
  ifRule: string;
  timeout: number | null;
  statusMessage: string;
  url: string;
  headers: Record<string, string>;
  allowedEnvVars: string[];
  server: string;
  tool: string;
  input: unknown;
  prompt: string;
  model: string;
  extras: Record<string, unknown>;
}

export interface HookOriginal {
  id: string;
  event: string;
  matcher: string;
  fingerprint: string;
}

// `once` is deliberately absent: Claude honours it only in skill frontmatter
// and ignores it in settings, so it is not offered. Because it is not modelled,
// an existing `once` key is preserved through the extras map instead of being
// silently dropped on an unrelated edit.
const COMMON_KEYS = new Set(["type", "if", "timeout", "statusMessage"]);
const TYPE_KEYS: Record<HookType, string[]> = {
  command: ["command", "args", "async", "asyncRewake", "shell", "onFailure"],
  http: ["url", "headers", "allowedEnvVars", "onFailure"],
  mcp_tool: ["server", "tool", "input"],
  prompt: ["prompt", "model"],
  agent: ["prompt", "model"],
};
const ALL_KNOWN_KEYS = new Set([
  ...COMMON_KEYS,
  ...Object.values(TYPE_KEYS).flat(),
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function stringArray(v: unknown): string[] {
  return Array.isArray(v)
    ? v
        .filter(
          (x) =>
            typeof x === "string" ||
            typeof x === "number" ||
            typeof x === "boolean",
        )
        .map((x) => String(x))
    : [];
}

function stringMap(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (isPlainObject(v)) {
    for (const [k, val] of Object.entries(v)) {
      if (
        typeof val === "string" ||
        typeof val === "number" ||
        typeof val === "boolean"
      ) {
        out[k] = String(val);
      }
    }
  }
  return out;
}

/** Key-sorted JSON, so the same handler always produces the same text. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) {
    return `[${v.map(stableJson).join(",")}]`;
  }
  if (isPlainObject(v)) {
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

function hash32(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/**
 * A signature of the WHOLE handler, not just the field that names it.
 *
 * A form opened against one version of a hook must not overwrite a timeout,
 * env var or prompt that was changed in another editor while it was open. The
 * hash keeps the message small even for a long prompt; collisions only cost a
 * concurrent change being overwritten, and the id still targets the right row.
 */
function hookFingerprint(handler: Record<string, unknown>): string {
  const s = stableJson(handler);
  return `${s.length.toString(16)}-${hash32(s)}`;
}

function parseId(id: string): { event: string; group: number; handler: number } | null {
  const parts = String(id).split("\u0000");
  if (parts.length !== 3) {
    return null;
  }
  const group = Number(parts[1]);
  const handler = Number(parts[2]);
  if (!Number.isInteger(group) || !Number.isInteger(handler)) {
    return null;
  }
  return { event: parts[0], group, handler };
}

function makeId(event: string, group: number, handler: number): string {
  return `${event}\u0000${group}\u0000${handler}`;
}

/** Read one handler into the flat shape the form uses. */
function readHandler(
  raw: Record<string, unknown>,
  event: string,
  matcher: string,
  id: string,
  siblings: number,
  scope: HookScope,
  filePath: string,
): HookEntry {
  const type = typeof raw.type === "string" ? raw.type : "";
  const extras: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!ALL_KNOWN_KEYS.has(k)) {
      extras[k] = v;
    }
  }
  const timeoutRaw = raw.timeout;
  const timeout =
    typeof timeoutRaw === "number" && Number.isFinite(timeoutRaw) && timeoutRaw > 0
      ? timeoutRaw
      : null;
  return {
    id,
    event,
    matcher,
    type,
    command: typeof raw.command === "string" ? raw.command : "",
    args: stringArray(raw.args),
    argsPresent: Array.isArray(raw.args) && raw.args.length === 0,
    shell:
      raw.shell === "bash" || raw.shell === "powershell" ? raw.shell : "",
    async: raw.async === true,
    asyncRewake: raw.asyncRewake === true,
    onFailure:
      raw.onFailure === "continue" || raw.onFailure === "block"
        ? raw.onFailure
        : "",
    ifRule: typeof raw.if === "string" ? raw.if : "",
    timeout,
    statusMessage: typeof raw.statusMessage === "string" ? raw.statusMessage : "",
    url: typeof raw.url === "string" ? raw.url : "",
    headers: stringMap(raw.headers),
    allowedEnvVars: stringArray(raw.allowedEnvVars),
    server: typeof raw.server === "string" ? raw.server : "",
    tool: typeof raw.tool === "string" ? raw.tool : "",
    input: raw.input,
    prompt: typeof raw.prompt === "string" ? raw.prompt : "",
    model: typeof raw.model === "string" ? raw.model : "",
    extras,
    siblings,
    fingerprint: hookFingerprint(raw),
    scope,
    filePath,
  };
}

/** List every handler in ONE tier's settings file. */
export function listHooks(cwd: string, scope: HookScope): HookListing {
  const filePath = settingsFilePath(cwd, scope);
  const errors: string[] = [];
  let data: Record<string, unknown>;
  try {
    data = readSettingsOrThrow(filePath);
  } catch (e) {
    return {
      hooks: [],
      errors: [`${filePath}: ${String((e as Error).message ?? e)}`],
    };
  }
  const rawHooks = data.hooks;
  if (rawHooks === undefined) {
    return { hooks: [], errors };
  }
  if (!isPlainObject(rawHooks)) {
    errors.push(`${filePath}: "hooks" is not an object; the file was left unchanged.`);
    return { hooks: [], errors };
  }

  const hooks: HookEntry[] = [];
  for (const [event, groups] of Object.entries(rawHooks)) {
    if (!Array.isArray(groups)) {
      errors.push(`${filePath}: hooks.${event} is not an array; it is shown read-only.`);
      continue;
    }
    groups.forEach((group: unknown, gi: number) => {
      if (!isPlainObject(group)) {
        errors.push(`${filePath}: hooks.${event}[${gi}] is not an object; skipped.`);
        return;
      }
      const matcher = typeof group.matcher === "string" ? group.matcher : "";
      const handlers = group.hooks;
      if (!Array.isArray(handlers)) {
        errors.push(`${filePath}: hooks.${event}[${gi}].hooks is not an array; skipped.`);
        return;
      }
      handlers.forEach((handler: unknown, hi: number) => {
        const id = makeId(event, gi, hi);
        if (!isPlainObject(handler)) {
          errors.push(`${filePath}: hooks.${event}[${gi}].hooks[${hi}] is not an object; skipped.`);
          return;
        }
        hooks.push(
          readHandler(handler, event, matcher, id, handlers.length, scope, filePath),
        );
      });
    });
  }

  // Known events first in reference order, then any event this build does not
  // know (a newer CLI) alphabetically, so nothing the file contains is hidden.
  const order = new Map<string, number>(HOOK_EVENTS.map((e, i) => [e, i]));
  hooks.sort((a, b) => {
    const ai = order.get(a.event);
    const bi = order.get(b.event);
    if (ai !== undefined && bi !== undefined && ai !== bi) {
      return ai - bi;
    }
    if (ai !== undefined && bi === undefined) {
      return -1;
    }
    if (ai === undefined && bi !== undefined) {
      return 1;
    }
    return a.event.localeCompare(b.event);
  });
  return { hooks, errors };
}

function eventArray(
  hooks: Record<string, unknown>,
  event: string,
): Array<Record<string, unknown>> {
  const existing = hooks[event];
  if (existing === undefined) {
    const created: Array<Record<string, unknown>> = [];
    hooks[event] = created;
    return created;
  }
  if (!Array.isArray(existing)) {
    throw new Error(`hooks.${event} is not an array; fix the file by hand first.`);
  }
  return existing as Array<Record<string, unknown>>;
}

/** Build the JSON object written under a matcher group. */
function buildHandler(input: HookInput): Record<string, unknown> {
  const h: Record<string, unknown> = { type: input.type };
  switch (input.type) {
    case "command":
      h.command = input.command;
      if (input.args.length) {
        h.args = input.args;
      } else if (input.argsPresent) {
        // `args: []` is not the same as omitting args: it forces exec form.
        h.args = [];
      }
      if (input.shell) {
        h.shell = input.shell;
      }
      if (input.async) {
        h.async = true;
      }
      if (input.asyncRewake) {
        h.asyncRewake = true;
      }
      if (input.onFailure) {
        h.onFailure = input.onFailure;
      }
      break;
    case "http":
      h.url = input.url;
      if (Object.keys(input.headers).length) {
        h.headers = input.headers;
      }
      if (input.allowedEnvVars.length) {
        h.allowedEnvVars = input.allowedEnvVars;
      }
      if (input.onFailure) {
        h.onFailure = input.onFailure;
      }
      break;
    case "mcp_tool":
      h.server = input.server;
      h.tool = input.tool;
      if (input.input !== undefined && input.input !== null) {
        h.input = input.input;
      }
      break;
    case "prompt":
    case "agent":
      h.prompt = input.prompt;
      if (input.model.trim()) {
        h.model = input.model.trim();
      }
      break;
    default:
      break;
  }
  // Common keys last, so the generated JSON reads type → what it runs → how.
  if (input.ifRule.trim()) {
    h.if = input.ifRule.trim();
  }
  if (input.timeout !== null) {
    h.timeout = input.timeout;
  }
  if (input.statusMessage.trim()) {
    h.statusMessage = input.statusMessage;
  }
  for (const [k, v] of Object.entries(input.extras)) {
    if (!ALL_KNOWN_KEYS.has(k)) {
      h[k] = v;
    }
  }
  return h;
}

/** Insert a handler, reusing a group with the same matcher when one exists. */
function appendHandler(
  hooks: Record<string, unknown>,
  event: string,
  matcher: string,
  handler: Record<string, unknown>,
): void {
  const groups = eventArray(hooks, event);
  const wanted = matcher.trim();
  for (const group of groups) {
    // A malformed group is reported by listHooks and left untouched; it is
    // not a match target, and reading .matcher off null would throw.
    if (!isPlainObject(group)) {
      continue;
    }
    const gm = typeof group.matcher === "string" ? group.matcher.trim() : "";
    if (gm === wanted) {
      if (group.hooks === undefined) {
        group.hooks = [];
      }
      if (!Array.isArray(group.hooks)) {
        // Replacing it with [] would destroy handlers this build cannot read.
        throw new Error(
          `A matcher group under ${event} has a non-array "hooks"; fix the file by hand first.`,
        );
      }
      (group.hooks as unknown[]).push(handler);
      return;
    }
  }
  const group: Record<string, unknown> = {};
  if (wanted) {
    group.matcher = wanted;
  }
  group.hooks = [handler];
  groups.push(group);
}

function requireOriginal(
  hooks: Record<string, unknown>,
  original: HookOriginal,
): { event: string; groups: Array<Record<string, unknown>>; group: Record<string, unknown>; handler: Record<string, unknown>; gi: number; hi: number } {
  const parsed = parseId(original.id);
  if (!parsed) {
    throw new Error("The hook being edited is no longer addressable; reload and try again.");
  }
  const list = hooks[parsed.event];
  if (!Array.isArray(list)) {
    throw new Error(`hooks.${parsed.event} disappeared from the file; reload and try again.`);
  }
  const groups = list as Array<Record<string, unknown>>;
  const group = groups[parsed.group];
  if (!group || !Array.isArray(group.hooks)) {
    throw new Error("That matcher group disappeared from the file; reload and try again.");
  }
  const handler = (group.hooks as unknown[])[parsed.handler];
  if (!isPlainObject(handler)) {
    throw new Error("That hook disappeared from the file; reload and try again.");
  }
  if (hookFingerprint(handler) !== original.fingerprint) {
    throw new Error(
      "This hook was changed on disk since the list was loaded; reload and edit it again.",
    );
  }
  return {
    event: parsed.event,
    groups,
    group,
    handler,
    gi: parsed.group,
    hi: parsed.handler,
  };
}

/**
 * Create a hook, or replace an existing handler in place.
 *
 * An edit keeps the handler's position when neither its event nor its matcher
 * changed. Moving either one re-groups it, so it is removed first and appended
 * to the matching group of the new event — the alternative (moving the whole
 * group) would drag unrelated handlers along.
 */
export function saveHook(
  cwd: string,
  scope: HookScope,
  input: HookInput,
  original: HookOriginal | null,
): string {
  // Accept events this build does not know: a newer CLI may add one, and the
  // file already contains it. Only the shape is checked, so such a hook can
  // still be edited instead of becoming read-only or un-saveable.
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(input.event)) {
    throw new Error(`Invalid hook event name "${input.event}".`);
  }
  if (!(HOOK_TYPES as readonly string[]).includes(input.type)) {
    throw new Error(`Unknown hook type "${input.type}".`);
  }
  if (!hookTypesForEvent(input.event).includes(input.type)) {
    throw new Error(
      `Claude Code does not run ${input.type} hooks on ${input.event}. Supported: ${hookTypesForEvent(input.event).join(", ")}.`,
    );
  }
  const filePath = settingsFilePath(cwd, scope);
  const data = readSettingsOrThrow(filePath);
  if (data.hooks !== undefined && !isPlainObject(data.hooks)) {
    throw new Error('"hooks" in this settings file is not an object; fix it by hand first.');
  }
  const hooks = isPlainObject(data.hooks) ? data.hooks : {};
  const handler = buildHandler(input);

  if (original) {
    const located = requireOriginal(hooks, original);
    if (original.event === input.event && original.matcher.trim() === input.matcher.trim()) {
      (located.group.hooks as unknown[])[located.hi] = handler;
    } else {
      (located.group.hooks as unknown[]).splice(located.hi, 1);
      if ((located.group.hooks as unknown[]).length === 0) {
        located.groups.splice(located.gi, 1);
      }
      if (located.groups.length === 0) {
        delete hooks[located.event];
      }
      appendHandler(hooks, input.event, input.matcher, handler);
    }
  } else {
    appendHandler(hooks, input.event, input.matcher, handler);
  }

  if (Object.keys(hooks).length === 0) {
    delete data.hooks;
  } else {
    data.hooks = hooks;
  }
  writeSettingsAtomic(filePath, data);
  return filePath;
}

/** Remove one handler, then any group and event left empty by that removal. */
export function deleteHook(cwd: string, scope: HookScope, original: HookOriginal): void {
  const filePath = settingsFilePath(cwd, scope);
  const data = readSettingsOrThrow(filePath);
  if (!isPlainObject(data.hooks)) {
    throw new Error("This settings file has no hooks object; reload and try again.");
  }
  const hooks = data.hooks;
  const located = requireOriginal(hooks, original);
  (located.group.hooks as unknown[]).splice(located.hi, 1);
  if ((located.group.hooks as unknown[]).length === 0) {
    located.groups.splice(located.gi, 1);
  }
  if (located.groups.length === 0) {
    delete hooks[located.event];
  }
  if (Object.keys(hooks).length === 0) {
    delete data.hooks;
  } else {
    data.hooks = hooks;
  }
  writeSettingsAtomic(filePath, data);
}
