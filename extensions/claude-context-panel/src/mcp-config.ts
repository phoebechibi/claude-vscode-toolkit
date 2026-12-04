import * as fs from "fs";
import * as path from "path";
import { claudeHome } from "./scanner";
import {
  claudeJsonPath,
  claudeProjectKey,
  enumeratePlugins,
  readProjectMcpApproval,
} from "./estimate";
import { readJsonFile, readJsonForWrite, writeJsonAtomic } from "./json-file";

/**
 * Reading and writing Claude Code's own MCP server configuration.
 *
 * Claude Code has three MCP scopes, and they are NOT the same two settings
 * scopes the agents/skills tabs edit:
 *
 *   user    ~/.claude.json   top-level `mcpServers`
 *   local   ~/.claude.json   `projects["<project key>"].mcpServers` (private to
 *                            a project; the key is the CLI's canonical one — the
 *                            git root, or the main checkout for a worktree — not
 *                            necessarily the folder path, see `claudeProjectKey`)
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
 * GLOBAL OFF is a fourth, panel-owned shape because Claude Code has none:
 * `deniedMcpServers` exists but is absolute — an allowlist, a project opt-in
 * or a per-project copy cannot override it (verified against CLI 2.1.325), so
 * it cannot express "off by default, on where I choose". Instead the panel
 * parks a user server's definition under `mcpServersOff` in ~/.claude.json —
 * a key the CLI ignores and preserves verbatim — and a project that wants it
 * copies the parked definition into its own local record, exactly the entry
 * `claude mcp add -s local` writes. So: no project inherits the parked
 * server, any project can still switch it on individually, and nothing is
 * deleted. The User tier's own toggle is the global one; Project and Local
 * keep the per-project toggles above.
 *
 * Everything is filesystem-only, and every write re-reads the file first so a
 * panel edit cannot erase keys another Claude Code process just wrote.
 */

export type McpScope = "user" | "project" | "local" | "plugin";
/** Transports Claude Code accepts in a config file (`sdk` is host-only). */
export type McpTransport = "stdio" | "http" | "sse" | "ws";

/**
 * What Claude Code records about a remote server's OAuth state.
 *
 * `needs-auth` comes from the CLI's own `mcp-needs-auth-cache.json`; the panel
 * does not invent it from a failed request. `authenticated` is the
 * complement for a server the CLI can authenticate with OAuth and that is not
 * currently waiting for a login. The credentials themselves live in the CLI's
 * secure store (Keychain / Credential Manager / its credentials file) and are
 * never read here.
 */
export type McpAuthState = "needs-auth" | "authenticated";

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
  /**
   * A user-scope server whose definition lives under `mcpServersOff` in
   * ~/.claude.json: it is off everywhere by default, and any project can
   * still copy it into its own local record. Present on the parked row
   * itself and on a project's local copy when this project switches a
   * globally-off server back on, so the card can tell that this project is
   * the exception rather than the rule.
   */
  parkedGlobally?: boolean;
  /**
   * Other projects' records that disable this server, by absolute path.
   * A toggle writes the current project's record only — `/mcp disable` has
   * no global form — so an "enabled" row is not a global state; the card
   * shows where the server is off.
   */
  disabledInProjects?: string[];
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
  /**
   * Other projects' local copies of this parked server, by absolute path,
   * vetoing the global off for them. Shown on the User-tier parked row so a
   * global switch does not read as "off everywhere" when some projects
   * copied it back on. Only counts users that still load — a project copy
   * that is itself disabled does not.
   */
  parkedInProjects?: string[];
  /**
   * The name `claude mcp login/logout/get` uses. Plugin servers are namespaced
   * (`plugin:<plugin>:<server>`); everything else uses the server name.
   */
  cliName: string;
  /** True when this is a remote server with no static credential in its
   *  headers or URL, so Claude Code can run an OAuth login for it. */
  oauthEligible: boolean;
  /** Present only for OAuth-eligible servers. `needs-auth` drives the Auth
   *  button; `authenticated` drives Clear auth. */
  authState?: McpAuthState;
  /**
   * Set when another surface owns this server's switches ("computer-use").
   * The MCP tab still lists it — it is what the session loads — but renders it
   * read-only and points at the page that owns it.
   */
  managed?: string;
  /** File that defines the server. Absent for plugin servers. */
  filePath?: string;
  /** Raw config for the edit form. Absent for plugin servers. */
  config?: McpServerConfig;
  /**
   * Tool names the server exposed in the most recent transcript, without the
   * `mcp__<server>__` prefix. Read from the transcript rather than the config:
   * MCP tools are discovered over the protocol and are not stored in a server
   * entry. Absent when no recent session ever connected the server.
   */
  toolNames?: string[];
}

export interface McpListing {
  servers: McpEntry[];
  errors: string[];
}

function stringArray(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/**
 * The project's own record in ~/.claude.json.
 *
 * Keys are absolute paths that may differ in trailing slash, `..` segments or
 * symlinks, so compare against both the CLI-canonical key and the literal
 * folder path. The canonical entry wins when both exist: it is the one Claude
 * Code reads, and the literal one may be a record an older panel version wrote
 * where the CLI never looks.
 */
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

/**
 * Same as `projectRecord`, creating the record when the caller is writing.
 *
 * New records always go under the CLI-canonical key. A record keyed by the
 * literal folder path is only reused when that IS the canonical key (a plain
 * top-level folder); otherwise writing there would land where the CLI never
 * looks, which is exactly the bug this key exists to avoid.
 */
function projectRecordForWrite(data: any, cwd: string): any {
  const key = claudeProjectKey(cwd);
  if (!data.projects || typeof data.projects !== "object") {
    data.projects = {};
  }
  if (data.projects[key] && typeof data.projects[key] === "object") {
    return data.projects[key];
  }
  if (key === path.resolve(cwd)) {
    const existing = projectRecord(data, cwd);
    if (existing) {
      return existing;
    }
  }
  const record: any = {};
  data.projects[key] = record;
  return record;
}

/**
 * The key parked user servers live under in ~/.claude.json.
 *
 * Claude Code reads only `mcpServers` (and per-project `mcpServers`), so any
 * other top-level key is carried along by every CLI write and never loaded —
 * checked against 2.1.325 by adding and removing servers with the key present.
 * Parking under a *separate* map rather than inside `mcpServers` is what makes
 * the server vanish for every project: an entry in `mcpServers` with a
 * `disabled` flag would still be visible to `/mcp` and copied by every
 * project's record resolution.
 */
const PARKED_KEY = "mcpServersOff";

/** The parked map in ~/.claude.json, or null when nothing is parked. */
function parkedServers(cj: any): Record<string, McpServerConfig> | null {
  const map = cj?.[PARKED_KEY];
  return map && typeof map === "object" && !Array.isArray(map) ? map : null;
}

/**
 * Which other projects copied a parked server into their local record and
 * still load it, by absolute path.
 *
 * A local copy is the one way a project can opt back into a globally-off
 * server (`claude mcp add -s local` does the same), so the User row must
 * count them: "off everywhere" would otherwise hide that some projects
 * deliberately switched it on.
 */
function parkedInProjects(
  cj: any,
  cwd: string,
  parkedName: string,
): string[] {
  const out: string[] = [];
  const here = [path.resolve(cwd), claudeProjectKey(cwd)];
  const projects = cj?.projects;
  if (!projects || typeof projects !== "object") {
    return out;
  }
  for (const [key, value] of Object.entries(
    projects as Record<string, { mcpServers?: unknown; disabledMcpServers?: unknown }>,
  )) {
    try {
      if (here.includes(path.resolve(key))) {
        continue;
      }
    } catch {
      /* not a path */
    }
    const servers = value?.mcpServers;
    if (!servers || typeof servers !== "object") {
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(servers, parkedName)) {
      continue;
    }
    // A copy that this project disables is not an opt-in.
    if (stringArray(value?.disabledMcpServers).includes(parkedName)) {
      continue;
    }
    out.push(key);
  }
  return out;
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

/**
 * Whether the config already carries a static credential.
 *
 * A header such as `Authorization` or a query parameter such as
 * `tavilyApiKey` means the server is authenticated by the file itself; Claude
 * Code's OAuth flow is not what it needs. Exa's `x-exa-source` header does not
 * match, which is what leaves it eligible.
 */
function hasStaticCredential(cfg: any): boolean {
  const headers = cfg?.headers;
  if (headers && typeof headers === "object" && !Array.isArray(headers)) {
    for (const key of Object.keys(headers)) {
      if (/(key|token|secret|password|auth|credential)/i.test(key)) {
        return true;
      }
    }
  }
  if (typeof cfg?.url === "string") {
    try {
      for (const key of new URL(cfg.url).searchParams.keys()) {
        if (/(key|token|secret|password|auth|credential)/i.test(key)) {
          return true;
        }
      }
    } catch {
      /* a malformed URL cannot be an OAuth endpoint anyway */
    }
  }
  return false;
}

/** OAuth applies to HTTP/SSE servers the CLI can challenge for a token. */
function isOauthEligible(
  transport: {
    transport: McpTransport;
    typeMissing: boolean;
    unsupportedType?: string;
  },
  cfg: any,
): boolean {
  if (transport.typeMissing || transport.unsupportedType) {
    return false;
  }
  if (transport.transport !== "http" && transport.transport !== "sse") {
    return false;
  }
  if (typeof cfg?.url !== "string" || !cfg.url) {
    return false;
  }
  // An explicit `oauth: false` turns the flow off; any other oauth value
  // (true, or the object form with client id/scopes) opts into it.
  if (cfg.oauth !== undefined) {
    return cfg.oauth !== false;
  }
  return !hasStaticCredential(cfg);
}

/**
 * Which project records other than `cwd`'s disable a server, keyed by the
 * disable key.
 *
 * Claude Code stores no global disable: `/mcp disable` writes the current
 * project's record only, so the same server can be off here and on
 * elsewhere. The listing carries the other projects' paths so the card can
 * say "off in N projects" instead of an enabled row reading as global.
 */
function disabledElsewhere(cj: any, cwd: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const projects = cj?.projects;
  if (!projects || typeof projects !== "object") {
    return out;
  }
  const here = [path.resolve(cwd), claudeProjectKey(cwd)];
  for (const [key, value] of Object.entries(
    projects as Record<string, { disabledMcpServers?: unknown }>,
  )) {
    try {
      if (here.includes(path.resolve(key))) {
        continue;
      }
    } catch {
      /* not a path */
    }
    for (const name of stringArray(value?.disabledMcpServers)) {
      const paths = out.get(name);
      if (paths) {
        paths.push(key);
      } else {
        out.set(name, [key]);
      }
    }
  }
  return out;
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
    cliName: disableKey(scope, name, plugin),
    oauthEligible: isOauthEligible(transport, cfg),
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
 * Server names Claude Code has recorded as waiting for an OAuth login.
 *
 * The CLI owns this cache; the panel only reads it. Its keys are the same
 * names `claude mcp login/logout` take, including the plugin namespace.
 */
function needsAuthNames(): Set<string> {
  const data = readJsonFile(path.join(claudeHome(), "mcp-needs-auth-cache.json"));
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return new Set();
  }
  return new Set(Object.keys(data as Record<string, unknown>));
}

/**
 * Every server the selected tier can load.
 *
 * The tier names are Claude Code's own storage scopes. As with skills, the
 * User view shows the global store alone, while Project and Local show the
 * whole cascade for this project — user servers included — because their
 * toggles are already per-project (`disabledMcpServers`) and hiding the user
 * ones made it impossible to see or switch them from the project view:
 *   user    `~/.claude.json` top-level `mcpServers` (all projects)
 *   project `~/.claude.json` top-level + `<cwd>/.mcp.json` + local record
 *   local   the same three stores (toggles and `.mcp.json` approval are
 *           project-private either way)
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
  const elsewhere = disabledElsewhere(cj, cwd);
  const all = scope === "all";
  // The User store loads in every project, so every view lists it. Toggling a
  // user server writes this project's disabledMcpServers, which is what makes
  // per-project switching possible from the Project view.
  const inherited = scope !== "user";

  const userServers = cj?.mcpServers;
  if (userServers && typeof userServers === "object") {
    for (const [name, cfg] of Object.entries(userServers)) {
      const entry = makeEntry(
        name,
        cfg,
        "user",
        !disabled.has(name),
        cjPath,
        undefined,
      );
      const offIn = elsewhere.get(name);
      if (offIn) {
        entry.disabledInProjects = offIn;
      }
      servers.push(entry);
    }
  }

  // Parked user servers: global-off rows. They are shown on the User tier so
  // the global switch can be undone there (and deleted), and on Project/Local
  // so this project can opt back in — the row is the same definition, just
  // copied into this project's record instead of the user store.
  const parked = parkedServers(cj);
  if (parked) {
    for (const [name, cfg] of Object.entries(parked)) {
      // A name defined in `mcpServers` shadows a parked entry of the same
      // name from the CLI's point of view (the parked copy is never read), so
      // listing both would offer two switches for one server.
      if (userServers && typeof userServers === "object" &&
          Object.prototype.hasOwnProperty.call(userServers, name)) {
        continue;
      }
      // A project's own opt-in copy is listed by the local-store branch
      // below with the usual per-project toggle; listing the parked row as
      // well would give that server two switches. The exception is the `all`
      // lookup: edit and delete find rows by (name, scope), and a user-scope
      // parked row must stay findable even where this project copied it on.
      const hasCopy =
        scope !== "all" &&
        record?.mcpServers && typeof record.mcpServers === "object" &&
        Object.prototype.hasOwnProperty.call(record.mcpServers, name);
      if (scope === "user" || all || !hasCopy) {
        // Off everywhere. The User tier lists it so the global switch can be
        // undone; a project's cascade lists it too, because the project can
        // opt back in from its own view: enabling copies the parked
        // definition into this project's record.
        const entry = makeEntry(name, cfg, "user", false, cjPath, undefined);
        entry.parkedGlobally = true;
        const backIn = parkedInProjects(cj, cwd, name);
        if (backIn.length) {
          entry.parkedInProjects = backIn;
        }
        servers.push(entry);
      }
    }
  }

  if (all || inherited) {
    const approval = readProjectMcpApproval(cwd, cj);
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

  if (all || inherited) {
    const localServers = record?.mcpServers;
    if (localServers && typeof localServers === "object") {
      for (const [name, cfg] of Object.entries(localServers)) {
        const entry = makeEntry(
          name,
          cfg,
          "local",
          !disabled.has(name),
          cjPath,
          undefined,
        );
        const offIn = elsewhere.get(name);
        if (offIn) {
          entry.disabledInProjects = offIn;
        }
        servers.push(entry);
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
      const key = disableKey("plugin", name, plugin.name);
      const entry = makeEntry(
        name,
        cfg,
        "plugin",
        !disabled.has(key),
        undefined,
        plugin.name,
      );
      const offIn = elsewhere.get(key);
      if (offIn) {
        entry.disabledInProjects = offIn;
      }
      servers.push(entry);
    }
  }
  errors.push(...(plugins?.errors ?? []));

  // The CLI's cache is the authority on "needs authentication": it is written
  // when a server answers 401 and removed after a successful login. A remote
  // server the CLI can OAuth without a static credential is the other side of
  // the same switch, so the card can offer Clear auth.
  const needsAuth = needsAuthNames();
  for (const s of servers) {
    if (needsAuth.has(s.cliName)) {
      s.authState = "needs-auth";
    } else if (s.oauthEligible) {
      s.authState = "authenticated";
    }
  }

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
  if (scope === "user") {
    const live = d?.mcpServers?.[name];
    if (live && typeof live === "object") {
      return live;
    }
    // A parked row is still editable on the User tier; its definition is what
    // the edit form starts from.
    const parked = parkedServers(d)?.[name];
    return parked && typeof parked === "object" ? parked : null;
  }
  const container = projectRecord(d, cwd);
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
    // Editing a parked server's details gives it a live definition again, so
    // the parked copy must go or the next global-off would overwrite the
    // edit with the stale one. Editing a project's copy leaves the user
    // store's parked entry alone.
    if (input.scope === "user") {
      const parked = parkedServers(d);
      if (parked && Object.prototype.hasOwnProperty.call(parked, input.name)) {
        delete parked[input.name];
        if (!Object.keys(parked).length) {
          delete d[PARKED_KEY];
        }
      }
    }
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
    if (scope === "user") {
      // Deleting the User-tier row deletes the parked definition too — that
      // is the only row it appears as, and leaving it behind would make the
      // delete look half-done. Per-project copies are left to their projects.
      const parked = parkedServers(d);
      if (parked) {
        delete parked[name];
        if (!Object.keys(parked).length) {
          delete d[PARKED_KEY];
        }
      }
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
 * A globally-off (parked) server is opted back into by copying it into this
 * project's record; that happens in `setMcpEnabled` above.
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
    if (enabled) {
      // Opting back into a parked (globally-off) server is a LOCAL COPY, not a
      // toggle: the user store no longer defines it, so splitting the disable
      // list alone would leave this project without a definition. Copying the
      // parked entry is exactly what `claude mcp add -s local` writes.
      const parked = parkedServers(d)?.[name];
      const copy = rec.mcpServers?.[name];
      // A copy is only for a parked server this project does not have yet;
      // a server still defined at user scope is not global-off at all.
      if (parked && !copy) {
        if (!rec.mcpServers || typeof rec.mcpServers !== "object") {
          rec.mcpServers = {};
        }
        rec.mcpServers[name] = { ...parked };
      }
    } else if (parkedServers(d)?.[name] && rec.mcpServers?.[name]) {
      // Switching this project's opt-in off removes the copy: the project
      // falls back to the global off, and no dead definition is left behind.
      // A separate disabled entry would be redundant — nothing defines the
      // server here once the copy is gone.
      delete rec.mcpServers[name];
      if (!Object.keys(rec.mcpServers).length) {
        delete rec.mcpServers;
      }
    } else {
      list.push(key);
    }
    if (list.length) {
      rec.disabledMcpServers = list;
    } else {
      delete rec.disabledMcpServers;
    }
  });
}

/**
 * Switch a user-scope server off (or back on) in every project.
 *
 * Off MOVES the definition from `mcpServers` to `mcpServersOff` in
 * ~/.claude.json — nothing is deleted, so the server, its env and headers,
 * survive the switch. Turning it back on moves it to `mcpServers` again.
 * `deniedMcpServers` would be closer to a CLI-native "off everywhere", but it
 * is absolute (see the header comment), so projects could never opt back in.
 *
 * The projects' own local copies are left alone: each one is a project's
 * deliberate opt-in and only that project can decide to give it up. The User
 * row counts those copies so the global switch never claims "off everywhere"
 * while a project still runs it.
 *
 * Plugin servers are refused: they have no user definition to park, are
 * reloaded by the plugin on every session, and a plugin's own disable is
 * `enabledPlugins`.
 */
export function setMcpGlobalOff(
  name: string,
  scope: McpScope,
  off: boolean,
): void {
  if (scope !== "user") {
    throw new Error(
      "Only user-scope servers can be switched off in every project; a plugin server is switched off by disabling its plugin.",
    );
  }
  updateClaudeJson((d) => {
    if (!off) {
      const parked = parkedServers(d);
      const cfg = parked?.[name];
      if (!cfg) {
        throw new Error(`${name} is not parked; there is nothing to switch back on.`);
      }
      if (!d.mcpServers || typeof d.mcpServers !== "object") {
        d.mcpServers = {};
      }
      if (Object.prototype.hasOwnProperty.call(d.mcpServers, name)) {
        throw new Error(
          `${name} is already defined at user scope; restore the parked copy manually or delete the other definition first.`,
        );
      }
      d.mcpServers[name] = cfg;
      delete parked![name];
      if (parked && !Object.keys(parked).length) {
        delete d[PARKED_KEY];
      }
      return;
    }

    const userServers = d.mcpServers;
    const cfg = userServers?.[name];
    if (!cfg || typeof cfg !== "object") {
      throw new Error(`${name} is not defined at user scope.`);
    }
    if (!d[PARKED_KEY] || typeof d[PARKED_KEY] !== "object" || Array.isArray(d[PARKED_KEY])) {
      d[PARKED_KEY] = {};
    }
    d[PARKED_KEY][name] = cfg;
    delete userServers[name];
    if (!Object.keys(userServers).length) {
      delete d.mcpServers;
    }
  });
}
