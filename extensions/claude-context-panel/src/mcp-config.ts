import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { enumeratePlugins } from "./estimate";
import { claudeHome } from "./scanner";
import { readJsonFile, readJsonForWrite, writeJsonAtomic } from "./json-file";

/**
 * Reading and writing Claude Code's own MCP server configuration.
 *
 * Claude Code has three MCP scopes, and they are NOT the same two settings
 * scopes the agents/skills tabs edit:
 *
 *   user    ~/.claude.json   top-level `mcpServers`
 *   local   ~/.claude.json   `projects["<cwd>"].mcpServers` (private to a project)
 *   project <cwd>/.mcp.json  `mcpServers` (checked in, needs approval)
 *
 * The panel's User/Project selector decides which of these are VISIBLE and
 * where a new server is written by default; each row still carries its own
 * scope because "User" and "Local" are different files that a toggle writes
 * differently.
 *
 * Enable/disable follows what the CLI itself does:
 *   - user/local/plugin servers are toggled per project by `disabledMcpServers`
 *     in the project's record inside ~/.claude.json (the key `/mcp disable`
 *     writes);
 *   - `.mcp.json` servers are approved/rejected by `enabledMcpjsonServers` /
 *     `disabledMcpjsonServers` in `.claude/settings.local.json`.
 *
 * Everything is filesystem-only, and every write re-reads the file first so a
 * panel edit cannot erase keys another Claude Code process just wrote.
 */

export type McpScope = "user" | "project" | "local" | "plugin";
/** Transports Claude Code accepts in a config file (`sdk` is host-only). */
export type McpTransport = "stdio" | "http" | "sse" | "ws";

/** The `.mcp.json` shape: extra keys are preserved verbatim on edit. */
export interface McpServerConfig {
  type?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  /** Per-tool-call wall clock limit in ms; values below 1000 are ignored. */
  timeout?: number;
  /** Load this server's tools upfront instead of deferring them. */
  alwaysLoad?: boolean;
  [key: string]: unknown;
}

export interface McpEntry {
  name: string;
  scope: McpScope;
  transport: McpTransport;
  /** stdio: the executable, as written in the config. */
  command?: string;
  args: string[];
  /** http/sse/ws: the endpoint. */
  url?: string;
  /**
   * Names only. Values may be API keys and tokens, so they are deliberately
   * never sent to the list — only to the edit form that has to show them.
   */
  envKeys: string[];
  headerKeys: string[];
  /** Effective for THIS project, which is what Claude Code loads. */
  enabled: boolean;
  /** `.mcp.json` only: whether this project approved the server. */
  approval?: "approved" | "rejected" | "pending";
  /**
   * True when a `url` is present but `type` is not: Claude Code skips that
   * server instead of guessing http, so the card must say so.
   */
  typeMissing?: boolean;
  /** A declared `type` this panel cannot edit (`sdk`, unknown). */
  unsupportedType?: string;
  /** Plugin servers are read-only; their files live in the plugin cache. */
  plugin?: string;
  /** File that defines the server. Absent for plugin servers. */
  filePath?: string;
  /** Raw config for the edit form. Absent for plugin servers. */
  config?: McpServerConfig;
}

export interface McpListing {
  servers: McpEntry[];
  errors: string[];
}

/** `~/.claude.json`, honouring CLAUDE_CONFIG_DIR like the CLI does. */
function claudeJsonPath(): string {
  if (process.env.CLAUDE_CONFIG_DIR) {
    return path.join(process.env.CLAUDE_CONFIG_DIR, ".claude.json");
  }
  return path.join(os.homedir(), ".claude.json");
}


function stringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/**
 * The project's own record in ~/.claude.json.
 *
 * Keys are absolute paths but may differ in trailing slash or `..` segments,
 * so compare resolved paths rather than raw strings.
 */
function projectRecord(data: any, cwd: string): any | null {
  const projects = data?.projects;
  if (!projects || typeof projects !== "object") {
    return null;
  }
  const target = path.resolve(cwd);
  for (const [key, value] of Object.entries(projects)) {
    try {
      if (path.resolve(key) === target) {
        return value;
      }
    } catch {
      /* not a path */
    }
  }
  return null;
}

/** Same as `projectRecord`, creating the entry when the caller is writing. */
function projectRecordForWrite(data: any, cwd: string): any {
  const existing = projectRecord(data, cwd);
  if (existing) {
    return existing;
  }
  if (!data.projects || typeof data.projects !== "object") {
    data.projects = {};
  }
  const key = path.resolve(cwd);
  data.projects[key] = {};
  return data.projects[key];
}

function transportOf(cfg: any): {
  transport: McpTransport;
  typeMissing: boolean;
  unsupportedType?: string;
} {
  const raw = typeof cfg?.type === "string" ? cfg.type.trim().toLowerCase() : "";
  // No `type` means stdio; `streamable-http` is an alias for http. A `url`
  // without a type is NOT guessed at by Claude Code — the server is skipped
  // with "has a url but no type" — so the panel flags it instead of claiming
  // it works.
  const declared = raw === "streamable-http" ? "http" : raw;
  if (declared === "http" || declared === "sse" || declared === "ws") {
    return { transport: declared, typeMissing: false };
  }
  if (declared === "stdio") {
    return { transport: "stdio", typeMissing: false };
  }
  if (declared) {
    // `sdk` is only valid for an SDK host, and unknown values are skipped. The
    // transport is chosen only so the row can show the command or URL it has.
    return {
      transport: !cfg?.command && typeof cfg?.url === "string" ? "http" : "stdio",
      typeMissing: false,
      unsupportedType: declared,
    };
  }
  if (!cfg?.command && typeof cfg?.url === "string") {
    return { transport: "http", typeMissing: true };
  }
  return { transport: "stdio", typeMissing: false };
}

/**
 * The key the per-project disable list uses.
 *
 * Plugin servers are recorded under their scoped name (`plugin:<plugin>:<server>`),
 * not the bare server name; using the bare name would silently do nothing.
 */
function disableKey(scope: McpScope, name: string, plugin?: string): string {
  return scope === "plugin" && plugin ? `plugin:${plugin}:${name}` : name;
}

function objectKeys(v: unknown): string[] {
  return v && typeof v === "object" && !Array.isArray(v) ? Object.keys(v).sort() : [];
}

function makeEntry(
  name: string,
  cfg: any,
  scope: McpScope,
  enabled: boolean,
  filePath: string | undefined,
  plugin: string | undefined,
  approval?: McpEntry["approval"],
): McpEntry {
  const transport = transportOf(cfg);
  return {
    name,
    scope,
    transport: transport.transport,
    typeMissing: transport.typeMissing || undefined,
    unsupportedType: transport.unsupportedType,
    command: typeof cfg?.command === "string" ? cfg.command : undefined,
    args: Array.isArray(cfg?.args) ? cfg.args.map((a: unknown) => String(a)) : [],
    url: typeof cfg?.url === "string" ? cfg.url : undefined,
    envKeys: objectKeys(cfg?.env),
    headerKeys: objectKeys(cfg?.headers),
    enabled,
    approval,
    plugin,
    filePath: plugin ? undefined : filePath,
    // The form needs the values; read-only plugin rows do not.
    config: plugin ? undefined : { ...(cfg ?? {}) },
  };
}

/**
 * Project `.mcp.json` approval, as Claude Code cascades it.
 *
 * The keys were historically stored in the project's ~/.claude.json record and
 * were migrated to settings; both are read so an older install still reports
 * the truth. Settings files load user -> project -> local, later wins per key.
 */
function readProjectApproval(cwd: string, claudeJson: any): {
  all: boolean;
  enabled: Set<string>;
  disabled: Set<string>;
  errors: string[];
} {
  const errors: string[] = [];
  let all: boolean | undefined;
  let enabled: string[] | undefined;
  let disabled: string[] | undefined;

  const legacy = projectRecord(claudeJson, cwd);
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
    const d = readJsonFile(file);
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

/** Servers a plugin ships, from plugin.json or its mcp files. */
function pluginServers(plugin: {
  installPath: string;
}): Array<{ name: string; cfg: McpServerConfig }> {
  const out: Array<{ name: string; cfg: McpServerConfig }> = [];
  const seen = new Set<string>();
  const add = (d: any) => {
    const servers = d?.mcpServers;
    if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
      return;
    }
    for (const [name, cfg] of Object.entries(servers)) {
      if (seen.has(name) || !cfg || typeof cfg !== "object") {
        continue;
      }
      seen.add(name);
      out.push({ name, cfg: cfg as McpServerConfig });
    }
  };

  // plugin.json may inline the servers or point at another JSON file. A
  // `.mcpb` bundle is not JSON, and readJson simply yields null for it.
  const pluginJson = readJsonFile(path.join(plugin.installPath, "plugin.json"));
  const declared = pluginJson?.mcpServers;
  if (declared && typeof declared === "object" && !Array.isArray(declared)) {
    add({ mcpServers: declared });
  } else if (typeof declared === "string") {
    add(readJsonFile(path.resolve(plugin.installPath, declared)));
  }
  add(readJsonFile(path.join(plugin.installPath, "mcp.json")));
  add(readJsonFile(path.join(plugin.installPath, ".mcp.json")));
  return out;
}

/** Which definition store a view shows. `"all"` is for lookups, not the UI. */
export type McpViewScope = "user" | "project" | "local" | "all";

/**
 * Every server defined in the selected tier.
 *
 * The tier names are Claude Code's own storage scopes, so the toolbar now maps
 * one-to-one instead of the old asymmetric union:
 *   user    `~/.claude.json` top-level `mcpServers` (all projects)
 *   project `<cwd>/.mcp.json` (shared with the repo, approved per project)
 *   local   `~/.claude.json` `projects["<cwd>"].mcpServers` (private here)
 *
 * Plugin servers are not stored in any of the three tiers: they belong to an
 * installed plugin and are available wherever it is enabled, so they appear in
 * every view with a `plugin:` chip. `"all"` exists because edits are looked up
 * by (name, scope) across the whole set, not only what the current view lists.
 */
export function listMcpServers(cwd: string, scope: McpViewScope): McpListing {
  const errors: string[] = [];
  const servers: McpEntry[] = [];
  const cjPath = claudeJsonPath();
  const cj = readJsonFile(cjPath);
  if (cj === null && fs.existsSync(cjPath)) {
    errors.push(`${cjPath}: unreadable`);
  }
  const record = projectRecord(cj, cwd);
  const disabled = new Set(stringArray(record?.disabledMcpServers));
  const all = scope === "all";

  const userServers = cj?.mcpServers;
  if ((all || scope === "user") && userServers && typeof userServers === "object") {
    for (const [name, cfg] of Object.entries(userServers)) {
      servers.push(makeEntry(name, cfg, "user", !disabled.has(name), cjPath, undefined));
    }
  }

  if (all || scope === "project") {
    const approval = readProjectApproval(cwd, cj);
    errors.push(...approval.errors);

    const mcpJsonPath = path.join(cwd, ".mcp.json");
    const projectData = readJsonFile(mcpJsonPath);
    if (projectData === null && fs.existsSync(mcpJsonPath)) {
      errors.push(`${mcpJsonPath}: unreadable`);
    }
    const projectServers = projectData?.mcpServers;
    if (projectServers && typeof projectServers === "object") {
      for (const [name, cfg] of Object.entries(projectServers)) {
        const rejected = approval.disabled.has(name);
        const approved = rejected
          ? false
          : approval.all || approval.enabled.has(name);
        servers.push(
          makeEntry(
            name,
            cfg,
            "project",
            approved,
            mcpJsonPath,
            undefined,
            rejected ? "rejected" : approved ? "approved" : "pending",
          ),
        );
      }
    }
  }

  if (all || scope === "local") {
    const localServers = record?.mcpServers;
    if (localServers && typeof localServers === "object") {
      for (const [name, cfg] of Object.entries(localServers)) {
        servers.push(
          makeEntry(name, cfg, "local", !disabled.has(name), cjPath, undefined),
        );
      }
    }
  }

  let plugins: ReturnType<typeof enumeratePlugins> | null = null;
  try {
    plugins = enumeratePlugins(cwd);
  } catch (e) {
    errors.push(`plugins: ${String(e)}`);
  }
  for (const plugin of plugins?.enabled ?? []) {
    for (const { name, cfg } of pluginServers(plugin)) {
      servers.push(
        makeEntry(
          name,
          cfg,
          "plugin",
          !disabled.has(disableKey("plugin", name, plugin.name)),
          undefined,
          plugin.name,
        ),
      );
    }
  }
  errors.push(...(plugins?.errors ?? []));

  // Stable order; the webview groups by scope and sorts within each group.
  servers.sort((a, b) => a.name.localeCompare(b.name));
  return { servers, errors };
}

// ---------- writing ----------

/** Read-modify-write ~/.claude.json with the guarded read and atomic write. */
function updateClaudeJson(mutate: (data: any) => void): void {
  const p = claudeJsonPath();
  const data = readJsonForWrite(p);
  mutate(data);
  writeJsonAtomic(p, data);
}

/** Read one server's config from the scope that owns it. */
function existingConfig(
  cwd: string,
  scope: Exclude<McpScope, "plugin">,
  name: string,
): McpServerConfig | null {
  if (scope === "project") {
    const d = readJsonForWrite(path.join(cwd, ".mcp.json"));
    const cfg = d?.mcpServers?.[name];
    return cfg && typeof cfg === "object" ? cfg : null;
  }
  const d = readJsonForWrite(claudeJsonPath());
  const container =
    scope === "user" ? d : projectRecord(d, cwd);
  const cfg = container?.mcpServers?.[name];
  return cfg && typeof cfg === "object" ? cfg : null;
}

/** Validate and normalise a name: it becomes a JSON key and a CLI argument. */
function assertName(name: string): void {
  if (!/^[A-Za-z0-9._-]+$/.test(name)) {
    throw new Error(
      "MCP server name must be non-empty and contain only letters, digits, '.', '-' and '_'.",
    );
  }
}

export interface McpSaveInput {
  /** New name. Renaming an existing server is not supported. */
  name: string;
  scope: Exclude<McpScope, "plugin">;
  transport: McpTransport;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  /** Per-tool-call limit in ms. Claude Code ignores values below 1000. */
  timeout?: number;
  /** Load tools upfront instead of deferring them behind tool search. */
  alwaysLoad?: boolean;
}

/**
 * Create or update a server in one of Claude Code's three config scopes.
 *
 * Unknown keys on an existing server (`autoUpdate`, `alwaysLoad`, ...) are
 * preserved: only the transport fields the form models are replaced.
 */
export function saveMcpServer(
  cwd: string,
  input: McpSaveInput,
  original: { name: string; scope: McpScope } | null,
): string {
  assertName(input.name);
  if (original?.scope === "plugin") {
    throw new Error(
      `${original.name} is shipped by a plugin. Edit the plugin instead; its cache is overwritten on update.`,
    );
  }
  if (original && original.scope !== input.scope) {
    throw new Error(
      "A server cannot be moved between scopes. Delete it and add it again in the target scope.",
    );
  }
  if (original && original.name !== input.name) {
    throw new Error("Renaming is not supported. Delete the server and add it again.");
  }

  const prior = original
    ? existingConfig(cwd, original.scope as Exclude<McpScope, "plugin">, original.name)
    : null;
  const cfg: McpServerConfig = { ...(prior ?? {}) };
  // Clear the keys the form owns; everything else is preserved. timeout and
  // alwaysLoad are included so clearing the field actually removes the old
  // value instead of falling back to whatever the file already had.
  for (const key of [
    "type",
    "command",
    "args",
    "env",
    "url",
    "headers",
    "timeout",
    "alwaysLoad",
  ]) {
    delete cfg[key];
  }

  if (input.transport !== "stdio") {
    cfg.type = input.transport;
    cfg.url = input.url ?? "";
    if (input.headers && Object.keys(input.headers).length) {
      cfg.headers = input.headers;
    }
  } else {
    cfg.command = input.command ?? "";
    if (input.args && input.args.length) {
      cfg.args = input.args;
    }
    if (input.env && Object.keys(input.env).length) {
      cfg.env = input.env;
    }
  }

  // Both are real, transport-agnostic keys. The form always sends its current
  // value, so clearing a field deletes the key rather than leaving a stale one.
  if (input.timeout !== undefined && input.timeout > 0) {
    cfg.timeout = input.timeout;
  }
  if (input.alwaysLoad) {
    cfg.alwaysLoad = true;
  }

  if (input.scope === "project") {
    const p = path.join(cwd, ".mcp.json");
    const d = readJsonForWrite(p);
    if (!d.mcpServers || typeof d.mcpServers !== "object") {
      d.mcpServers = {};
    }
    d.mcpServers[input.name] = cfg;
    writeJsonAtomic(p, d);
    return p;
  }

  const p = claudeJsonPath();
  updateClaudeJson((d) => {
    const container = input.scope === "user" ? d : projectRecordForWrite(d, cwd);
    if (!container.mcpServers || typeof container.mcpServers !== "object") {
      container.mcpServers = {};
    }
    container.mcpServers[input.name] = cfg;
  });
  return p;
}

/** Remove a project server from the approval lists, if the file exists. */
function forgetProjectServer(cwd: string, name: string): void {
  const p = path.join(cwd, ".claude", "settings.local.json");
  if (fs.existsSync(p)) {
    const d = readJsonForWrite(p);
    let changed = false;
    for (const key of ["enabledMcpjsonServers", "disabledMcpjsonServers"]) {
      if (Array.isArray(d[key]) && d[key].includes(name)) {
        d[key] = d[key].filter((n: unknown) => n !== name);
        changed = true;
      }
    }
    if (changed) {
      writeJsonAtomic(p, d);
    }
  }
  // The same lists may still live in the legacy project record.
  const cjPath = claudeJsonPath();
  if (fs.existsSync(cjPath)) {
    const d = readJsonForWrite(cjPath);
    const rec = projectRecord(d, cwd);
    if (rec) {
      let changed = false;
      for (const key of ["enabledMcpjsonServers", "disabledMcpjsonServers"]) {
        if (Array.isArray(rec[key]) && rec[key].includes(name)) {
          rec[key] = rec[key].filter((n: unknown) => n !== name);
          changed = true;
        }
      }
      if (changed) {
        writeJsonAtomic(cjPath, d);
      }
    }
  }
}

export function deleteMcpServer(
  cwd: string,
  name: string,
  scope: Exclude<McpScope, "plugin">,
): void {
  if (scope === "project") {
    // Clean the approval lists first: if one of those files is malformed the
    // call throws before .mcp.json is touched, so the user is never left with
    // a deleted definition and a dangling approval entry.
    forgetProjectServer(cwd, name);
    const p = path.join(cwd, ".mcp.json");
    const d = readJsonForWrite(p);
    if (d?.mcpServers && typeof d.mcpServers === "object") {
      delete d.mcpServers[name];
    }
    writeJsonAtomic(p, d);
    return;
  }

  updateClaudeJson((d) => {
    const container = scope === "user" ? d : projectRecord(d, cwd);
    if (container?.mcpServers && typeof container.mcpServers === "object") {
      delete container.mcpServers[name];
    }
    // A stale disable entry would silently hide a future server with the same
    // name, so remove it with the server.
    const rec = projectRecord(d, cwd);
    if (Array.isArray(rec?.disabledMcpServers)) {
      rec.disabledMcpServers = rec.disabledMcpServers.filter(
        (n: unknown) => n !== name,
      );
    }
  });
}

/**
 * Enable or disable one server for this project.
 *
 * This is deliberately project-scoped even when the server is defined at user
 * scope: Claude Code's `/mcp disable` writes `disabledMcpServers` into the
 * project's ~/.claude.json record, and there is no global disable key. A
 * `.mcp.json` server uses the approval lists in settings.local.json instead.
 */
export function setMcpEnabled(
  cwd: string,
  name: string,
  scope: McpScope,
  enabled: boolean,
  plugin?: string,
): void {
  if (scope === "project") {
    const p = path.join(cwd, ".claude", "settings.local.json");
    const d = readJsonForWrite(p);
    const enabledList = stringArray(d.enabledMcpjsonServers).filter((n) => n !== name);
    const disabledList = stringArray(d.disabledMcpjsonServers).filter((n) => n !== name);
    if (enabled) {
      enabledList.push(name);
    } else {
      disabledList.push(name);
    }
    d.enabledMcpjsonServers = enabledList;
    d.disabledMcpjsonServers = disabledList;
    writeJsonAtomic(p, d);
    return;
  }

  // Plugin servers are recorded under their scoped name; a bare name would be
  // accepted by the file but ignored by Claude Code.
  const key = disableKey(scope, name, plugin);
  updateClaudeJson((d) => {
    const rec = projectRecordForWrite(d, cwd);
    const list = stringArray(rec.disabledMcpServers).filter((n) => n !== key);
    if (!enabled) {
      list.push(key);
    }
    if (list.length) {
      rec.disabledMcpServers = list;
    } else {
      delete rec.disabledMcpServers;
    }
  });
}
