import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
import { execFile } from "node:child_process";
import { TabTracker, type PanelTabEntry } from "./tabTracker";
import {
  buildCostBreakdown,
  buildTokenBreakdown,
  describeSession,
  emptyCostBreakdown,
  emptyTokenBreakdown,
  findTranscript,
  lastUsageOf,
  newParseState,
  parseIncremental,
  sessionsForCwd,
  transcriptTitle,
  pidAlive,
} from "./scanner";
import { emptySubagentScan, SubagentUsageReader } from "./subagent-usage";
import { PricingSource } from "./pricing-source";
import {
  buildContextSources,
  buildSourceUsage,
  claudeJsonPath,
  claudeProjectKey,
  enumerateMcpServers,
  enumeratePluginSkills,
  enumeratePlugins,
  enumerateScopedSkills,
  enumerateSkills,
  estimateCategories,
  summariseSkills,
} from "./estimate";
import {
  claudeHomeDir,
  deleteAgent,
  deleteSkill,
  listAgents,
  listPluginAgents,
  readSkillOverridesFrom,
  readSkillOverridesUpTo,
  setAgentModel,
  setSkillOverride,
  clearSkillOverride,
  writeAgent,
  disableAgent,
  enableAgent,
} from "./config";
import {
  deleteMcpServer,
  listMcpServers,
  saveMcpServer,
  setMcpEnabled,
  setMcpGlobalOff,
  type McpAuthState,
  type McpEntry,
  type McpScope,
  type McpTransport,
} from "./mcp-config";
import { mcpToolServerKey, readMcpToolInventory } from "./mcp-tools";
import {
  deleteHook,
  listHooks,
  saveHook,
  hookTypesForEvent,
  HOOK_TYPES,
  type HookEntry,
  type HookInput,
  type HookOriginal,
  type HookScope,
  type HookType,
} from "./hooks-config";
import {
  deleteCommand,
  listCommands,
  saveCommand,
  type CommandEntry,
  type CommandInput,
  type CommandScope,
} from "./commands-config";
import {
  installedPluginPath,
  listInstalledPlugins,
  listMarketplacePlugins,
  listPlugins,
  pluginConfigFor,
  readCatalogPluginDetails,
  readPluginCommands,
  readPluginDetails,
  readPluginHooks,
  savePluginConfig,
  setPluginEnabled,
  type PluginCommandInfo,
  type PluginHookInfo,
  type PluginInstallScope,
  type PluginSettingsScope,
} from "./plugin-config";
import {
  configurePluginRemote,
  hasPluginComponents,
  mergePluginDetails,
  readRemotePluginDetails,
} from "./plugin-remote";
import {
  commandSourceAcceptance,
  runClaudePlugin,
  type PluginCliResult,
} from "./plugin-cli";
import type {
  BackgroundTask,
  ContextSources,
  PanelSnapshot,
  ParseState,
  SessionInfo,
  SessionSignal,
  SubagentInfo,
  WorkflowRun,
} from "./types";
import {
  AGENT_DESKTOP_DOCS_URL,
  AGENT_DESKTOP_INSTALL_COMMAND,
  AGENT_DESKTOP_SKILL_NAME,
  AGENT_DESKTOP_UPDATE_COMMAND,
  agentDesktopPrivacyPaneUrl,
  agentDesktopSkillCommand,
  isNewerVersion,
  readAgentDesktopState,
  readLatestAgentDesktopVersion,
  startAgentDesktopPermissionGuide,
  setAgentDesktopSkillEnabled,
  type AgentDesktopState,
} from "./agent-desktop";
import {
  AGENT_BROWSER_BROWSER_INSTALL_COMMAND,
  AGENT_BROWSER_DOCS_URL,
  AGENT_BROWSER_INSTALL_COMMAND,
  AGENT_BROWSER_MANAGED_BY,
  AGENT_BROWSER_UPDATE_COMMAND,
  AGENT_BROWSER_SKILL_NAME,
  agentBrowserSkillCommand,
  checkAgentBrowserCli,
  findAgentBrowserCli,
  readAgentBrowserState,
  readLatestAgentBrowserVersion,
  setAgentBrowserSkillEnabled,
  type AgentBrowserState,
} from "./browser-use";

import {
  AgentTranscriptReader,
  buildAgentTranscript,
  readMemory,
  readTranscriptMeta,
  readWorkflows,
  type AgentTranscript,
  type TranscriptBlock,
} from "./knowledge";
// The Context panel needs only the workflow/background signals out of a
// transcript, so it parses increments directly rather than going through
// KnowledgeReader — that would also read the task and plan directories every
// tick for data this view never shows.
import { IncrementalTranscript } from "./knowledge-parse";
import { canMatchProcesses, killProcessGroup, matchBackgroundProcess, processTree } from "./processes";
import { TokenUsageService } from "./token-usage";
import {
  TOKEN_USAGE_COMMAND,
  TokenUsagePanel,
  TokenUsageStatusBar,
} from "./token-usage-view";

/**
 * The Computer Use page owns one provider's skill. The marker keeps the Skills
 * tab from offering a second switch; the page also refuses edits aimed at the
 * name, even from a stale webview.
 */
const COMPUTER_USE_MANAGED_BY = "computer-use";
const COMPUTER_USE_MANAGED_SKILLS: ReadonlySet<string> = new Set([
  AGENT_DESKTOP_SKILL_NAME,
]);

const VIEW_ID = "claudeContextPanelView";
const CUSTOMIZE_VIEW_ID = "claudeCustomizePanelView";
const CFG = "claudeContextPanel";
/** The official extension whose tabs the panel auto-follows when present. */
const CLAUDE_CODE_EXTENSION_ID = "anthropic.claude-code";
/** globalState key for the one-time "official extension missing" notice. */
const MISSING_CLAUDE_EXTENSION_KEY = "missingClaudeCodeNoticeDismissed";

/** Shared output channel so nested classes can log without threading it through. */
let outputChannel: vscode.OutputChannel | null = null;

/** The one panel provider, held for deactivate-time disposal. */
let panelProvider: PanelViewProvider | null = null;

/** Cross-project token history and its status-bar brief. */
let tokenUsageService: TokenUsageService | null = null;
let tokenUsageStatusBar: TokenUsageStatusBar | null = null;

/** Log from module-level helpers, which have no `this.log` to call. */
function logToChannel(m: string): void {
  outputChannel?.appendLine(`[${new Date().toISOString()}] ${m}`);
}

/**
 * Whether this extension set CLAUDE_CONFIG_DIR itself. Only a value we own may
 * be replaced or cleared by a later settings change; an environment variable
 * the user exported before launch always wins.
 */
let claudeHomeEnvOwned = false;

/**
 * Push the `claudeHome` setting into CLAUDE_CONFIG_DIR, which every config
 * reader resolves against.
 *
 * A leading "~" is expanded against the real home directory here: the value
 * reaches Node as a path, not a shell word, so "~/x" would otherwise name a
 * literal directory called "~". Running this on setting changes as well as on
 * activation means a new path applies without reloading the window.
 */
function syncClaudeHomeEnv(): void {
  const configured = vscode.workspace
    .getConfiguration(CFG)
    .get<string>("claudeHome", "")
    .trim();
  const defaultHome = path.join(os.homedir(), ".claude");
  let resolved = configured;
  if (configured === "~") {
    resolved = os.homedir();
  } else if (configured.startsWith("~/")) {
    resolved = path.join(os.homedir(), configured.slice(2));
  }

  // The default is where every reader already looks, so leaving the variable
  // unset keeps an explicitly exported environment in charge.
  if (!resolved || resolved === defaultHome) {
    if (claudeHomeEnvOwned) {
      delete process.env.CLAUDE_CONFIG_DIR;
      claudeHomeEnvOwned = false;
    }
    return;
  }
  if (process.env.CLAUDE_CONFIG_DIR && !claudeHomeEnvOwned) {
    return;
  }
  process.env.CLAUDE_CONFIG_DIR = resolved;
  claudeHomeEnvOwned = true;
}

/**
 * Tell the user once that auto-following tabs needs the official extension.
 *
 * The panel still works without it (sessions can be picked manually), so this
 * is an informational notice rather than a dependency failure. Both the
 * dismissal and the extension's presence suppress it for good.
 */
function notifyMissingClaudeExtension(context: vscode.ExtensionContext): void {
  if (vscode.extensions.getExtension(CLAUDE_CODE_EXTENSION_ID)) {
    return;
  }
  if (context.globalState.get<boolean>(MISSING_CLAUDE_EXTENSION_KEY)) {
    return;
  }
  void vscode.window
    .showInformationMessage(
      "No Claude Code VS Code extension found. Session auto-follow is off; sessions can still be picked manually.",
      "Install Claude Code",
      "Don't show again",
    )
    .then((choice) => {
      if (choice === "Install Claude Code") {
        void vscode.commands.executeCommand(
          "workbench.extensions.installExtension",
          CLAUDE_CODE_EXTENSION_ID,
        );
      } else if (choice === "Don't show again") {
        void context.globalState.update(MISSING_CLAUDE_EXTENSION_KEY, true);
      }
    });
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("Claude Cockpit");
  outputChannel = output;
  const log = (m: string) => {
    const line = `[${new Date().toISOString()}] ${m}`;
    output.appendLine(line);
  };

  // Honour the `claudeHome` setting. Every reader resolves the config dir as
  // CLAUDE_CONFIG_DIR ?? ~/.claude, so exporting the setting as that env var
  // wires it in one place. An explicitly set environment still wins.
  syncClaudeHomeEnv();
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(`${CFG}.claudeHome`)) {
        syncClaudeHomeEnv();
      }
    }),
  );
  notifyMissingClaudeExtension(context);

  const provider = new PanelViewProvider(context, log);
  panelProvider = provider;

  // Today's token usage is a machine-wide figure, not a per-session one, so it
  // has its own scanner and cache rather than riding the panel's session
  // parser. The status-bar item is its always-visible surface; the editor page
  // is the detail view behind a click.
  const tokenUsage = new TokenUsageService(context, log, provider.pricingForShare());
  tokenUsageService = tokenUsage;
  const tokenStatus = new TokenUsageStatusBar(tokenUsage);
  tokenUsageStatusBar = tokenStatus;
  context.subscriptions.push(
    tokenUsage,
    tokenStatus,
    vscode.commands.registerCommand(TOKEN_USAGE_COMMAND, () => {
      TokenUsagePanel.open(context, tokenUsage);
      void tokenUsage.refresh();
    }),
  );
  tokenStatus.start();
  // The activity-bar entry is a launcher, not a third data view: VS Code
  // demands a view under every container, so this one opens the real editor
  // and stays as a shortcut to its three tabs.
  const customizeProvider = new CustomizeLauncherProvider(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand(`${CFG}.refresh`, () => provider.refresh()),
    vscode.commands.registerCommand(`${CFG}.pickSession`, () => provider.pickSession()),
    // One button in the Context panel's title bar (see package.json) opens the
    // editor; the tab it lands on is the icon's own.
    vscode.commands.registerCommand(`${CFG}.editAgents`, () => {
      ConfigEditor.open(context, "agents");
    }),
    // Still registered and still in the command palette, just not in the title
    // bar: they are the direct routes to the other two tabs. Keeping them costs
    // one line each and means a keybinding or a palette search can reach them.
    vscode.commands.registerCommand(`${CFG}.editSkills`, () => {
      ConfigEditor.open(context, "skills");
    }),
    vscode.commands.registerCommand(`${CFG}.editMcp`, () => {
      ConfigEditor.open(context, "mcp");
    }),
    vscode.commands.registerCommand(`${CFG}.editPlugins`, () => {
      PluginEditor.open(context, "installed");
    }),
    vscode.commands.registerCommand(`${CFG}.editHooks`, () => {
      ConfigEditor.open(context, "hooks");
    }),
    vscode.commands.registerCommand(`${CFG}.editCommands`, () => {
      ConfigEditor.open(context, "commands");
    }),
    vscode.window.registerWebviewViewProvider(CUSTOMIZE_VIEW_ID, customizeProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    output,
  );
  // Changed-files card feature is owned by the separate "Claude Changed Files
  // Card" extension since 0.1.2; this extension no longer patches anything.

  log("activated");
}

/** The configuration surfaces the editor's tab strip switches between. */
type ConfigMode = "agents" | "skills" | "mcp" | "hooks" | "commands";

const CONFIG_MODES: readonly ConfigMode[] = [
  "agents",
  "skills",
  "mcp",
  "hooks",
  "commands",
];

function configModeOf(v: unknown): ConfigMode {
  return typeof v === "string" && (CONFIG_MODES as readonly string[]).includes(v)
    ? (v as ConfigMode)
    : "agents";
}

function mcpScopeOf(v: unknown): McpScope | null {
  return v === "user" || v === "project" || v === "local" || v === "plugin"
    ? v
    : null;
}

function mcpTransportOf(v: unknown): McpTransport | null {
  return v === "stdio" || v === "http" || v === "sse" || v === "ws" ? v : null;
}

/**
 * Commands shipped by enabled plugins, as read-only rows for the Commands tab.
 *
 * A disabled plugin contributes nothing to the session, so its commands are
 * not listed here; the Plugins tab is where it is switched on. The plugin cache
 * is replaced wholesale on update, so these rows are never written. They appear
 * in every tier because they belong to the plugin, not to the settings scope
 * the selector edits.
 */
function pluginCommandEntries(cwd: string): CommandEntry[] {
  const out: CommandEntry[] = [];
  for (const plugin of enumeratePlugins(cwd).enabled) {
    let commands: PluginCommandInfo[] = [];
    try {
      commands = readPluginCommands(plugin.installPath);
    } catch {
      continue;
    }
    for (const c of commands) {
      out.push({
        name: c.name,
        invocation: "/" + c.name,
        description: c.description,
        descriptionExplicit: !!c.description,
        argumentHint: c.argumentHint ?? "",
        allowedTools: "",
        model: "",
        disableModelInvocation: false,
        userInvocable: true,
        extras: {},
        body: "",
        scope: "user",
        filePath: path.join(plugin.installPath, c.file),
        plugin: plugin.name,
      });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Hooks shipped by enabled plugins, as read-only rows for the Hooks tab.
 *
 * A plugin hook file groups several commands under one event/matcher, so each
 * command becomes its own row — the same shape a settings handler has. These
 * rows are never written: the plugin cache replaces its own files on update.
 */
function pluginHookEntries(cwd: string): HookEntry[] {
  const out: HookEntry[] = [];
  for (const plugin of enumeratePlugins(cwd).enabled) {
    let hooks: PluginHookInfo[] = [];
    try {
      hooks = readPluginHooks(plugin.installPath);
    } catch {
      continue;
    }
    let seq = 0;
    for (const h of hooks) {
      if (!h.commands.length) {
        continue;
      }
      h.commands.forEach((command) => {
        out.push({
          id: `plugin:${plugin.name}:${seq++}`,
          event: h.event,
          matcher: h.matcher ?? "",
          type: "command",
          command,
          args: [],
          argsPresent: false,
          shell: "",
          async: false,
          asyncRewake: false,
          onFailure: "",
          ifRule: "",
          timeout: null,
          statusMessage: "",
          url: "",
          headers: {},
          allowedEnvVars: [],
          server: "",
          tool: "",
          input: null,
          prompt: "",
          model: "",
          extras: {},
          siblings: h.commands.length,
          fingerprint: "",
          scope: "user",
          filePath: "",
          plugin: plugin.name,
        });
      });
    }
  }
  return out;
}

/**
 * Validate a JSON-object field from the form.
 *
 * Values are coerced to strings (env/headers are string maps in Claude Code's
 * schema) and nested structures are rejected rather than silently written:
 * a server whose env contains an object would fail to start with an opaque
 * error later.
 */
function mcpStringMap(
  v: unknown,
  label: string,
): Record<string, string> | undefined {
  if (v === undefined || v === null) {
    return undefined;
  }
  if (typeof v !== "object" || Array.isArray(v)) {
    throw new Error(`${label}s must be a JSON object.`);
  }
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(v as Record<string, unknown>)) {
    if (value === null || value === undefined) {
      continue;
    }
    if (typeof value === "string") {
      out[key] = value;
    } else if (typeof value === "number" || typeof value === "boolean") {
      out[key] = String(value);
    } else {
      throw new Error(`${label} "${key}" must be a string.`);
    }
  }
  return out;
}

function hookScopeOf(v: unknown): HookScope | null {
  return v === "user" || v === "project" || v === "local" ? v : null;
}

function hookTypeOf(v: unknown): HookType | null {
  return typeof v === "string" && (HOOK_TYPES as readonly string[]).includes(v)
    ? (v as HookType)
    : null;
}

/** A JSON object from the form; arrays and scalars are rejected. */
function jsonObjectField(v: unknown, label: string): unknown {
  if (v === undefined || v === null) {
    return undefined;
  }
  if (typeof v !== "object" || Array.isArray(v)) {
    throw new Error(`${label} must be a JSON object.`);
  }
  return v;
}

function stringListField(v: unknown): string[] {
  return Array.isArray(v)
    ? v.map((x) => String(x).trim()).filter(Boolean)
    : [];
}

/**
 * Editor panel for subagents, skills, MCP servers, hooks and commands.
 *
 * Since 0.7.0 the configuration surfaces are ONE panel with a tab switcher
 * rather than separate editor tabs. They share a scope selector, and switching
 * between them is far more common than having several open at once — separate
 * tabs that did nothing but restyle the same list were one window too many.
 *
 * MCP joined the strip in 0.14.0. It has its own three on-disk scopes
 * (user/local/project), which the row chips and the new-server form's scope
 * field name explicitly rather than pretending they map onto the agents/skills
 * User/Project selector one-to-one. Hooks (settings-file handlers) and commands
 * (markdown files) joined in 0.20.0 on the same principle: each tab edits the
 * files Claude Code itself reads, in the tier the selector names.
 *
 * Opened as its own webview panel rather than a QuickPick: the card layout,
 * the search box and the multi-line system-prompt editor cannot be expressed
 * as a picker, and a separate panel keeps the usage panel untouched.
 *
 * Placement is left to VS Code. Earlier this forced
 * `workbench.action.moveEditorToNewWindow`, but that spawns a separate OS
 * window (and raced the active tab), whereas the intended behaviour is the
 * floating "modal editor": a stable extension API to request that does not
 * exist, and there is no move-into-modal command. The modal is chosen by the
 * user's `workbench.editor.useModal` setting (off|some|all), so opening a
 * normal editor tab and letting that setting route it is both the bug fix and
 * the only supported path.
 */
class ConfigEditor {
  /**
   * The one open editor, if any.
   *
   * Both commands (`Subagents` and `Skills`) now target this instance: they
   * are entry points that choose the initial tab, not separate surfaces.
   * Without this, clicking each icon stacked two editor tabs showing the same
   * files under different titles.
   */
  private static current: ConfigEditor | null = null;

  /** Open (or reveal) the editor on a tab. */
  static open(context: vscode.ExtensionContext, mode: ConfigMode): void {
    const existing = ConfigEditor.current;
    if (existing) {
      // Already open: reveal it and move to the requested tab. Nothing is
      // re-read when the tab is unchanged, so a repeat click is a no-op.
      existing.panel.reveal();
      existing.setMode(mode);
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      "claudeContextConfig",
      // One title for every tab. Per-tab titles would imply different things
      // to configure, and the tab strip inside already says which is showing.
      "Claude Cockpit: Customize",
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    const editor = new ConfigEditor(context, panel, mode);
    ConfigEditor.current = editor;
    editor.pushState();
  }

  /**
   * The settings tier being edited.
   *
   * These are Claude Code's three tiers, listed most specific first (Local,
   * Project, User); `availableScopes` decides which ones a tab has. Agents only
   * have Project and User (there is no local agents directory), so the selector
   * is rebuilt per tab and Local never appears where it would address nothing.
   * The initial value is Local, matching `claude mcp add`'s default scope;
   * `normalizeScope` falls back to User wherever Local does not exist.
   */
  private scope: "user" | "project" | "local" = "local";

  /**
   * Auth state changed by this panel, applied on top of the CLI's cache.
   *
   * Logout is optimistic: the button flips to Auth immediately, and the
   * chained `mcp get` writes the CLI's needs-auth cache. Login leaves the
   * cache in charge, because the CLI removes the entry only after it has
   * actually stored the credential.
   */
  private readonly authOverrides = new Map<string, McpAuthState>();

  /**
   * The one MCP login/logout the panel has launched, if any.
   *
   * The CLI flow opens a browser and can take a while; without this lock every
   * click starts another flow, which is how a slow first click ends up opening
   * several tabs. It is also sent to the webview so the button can show a
   * loading state instead of accepting a second press.
   */
  private mcpAuthInFlight: {
    cliName: string;
    mode: "login" | "logout";
  } | null = null;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly panel: vscode.WebviewPanel,
    private mode: ConfigMode,
  ) {
    this.panel.webview.html = this.renderShell();
    this.panel.webview.onDidReceiveMessage((msg) => void this.handle(msg));
    this.panel.onDidDispose(() => {
      if (ConfigEditor.current === this) {
        ConfigEditor.current = null;
      }
    });
  }

  /**
   * Switch which tab the panel shows.
   *
   * The webview has already moved optimistically by the time this runs; what
   * matters here is that the HOST's mode follows, because `pushState` sends it
   * back and a stale mode would yank the panel to the other tab on the next
   * write.
   */
  private setMode(mode: ConfigMode): void {
    if (this.mode === mode) {
      return;
    }
    this.mode = mode;
    this.normalizeScope();
    this.pushState();
  }

  /**
   * Scopes that actually exist for a tab, in Claude Code's own order.
   *
   * Claude documents its MCP scopes as Local, Project, User (most specific
   * first, local being the `claude mcp add` default); the settings reference
   * uses the same precedence, local > project > user. The selector follows
   * that instead of the old user-first order, which read like a precedence
   * list running the wrong way.
   */
  private availableScopes(mode: ConfigMode): Array<"user" | "project" | "local"> {
    const folderOpen = !!vscode.workspace.workspaceFolders?.length;
    const out: Array<"user" | "project" | "local"> = [];
    if (folderOpen) {
      // Claude Code has no local agents directory and no local commands
      // directory: those are project or user files only. Skills, MCP and
      // hooks all have a real local tier.
      if (mode !== "agents" && mode !== "commands") {
        out.push("local");
      }
      out.push("project");
    }
    out.push("user");
    return out;
  }

  /** Keep the selected tier valid when the tab (or the folder) changes. */
  private normalizeScope(): void {
    if (this.availableScopes(this.mode).includes(this.scope)) {
      return;
    }
    // User always exists, so it is the safe landing spot: Local has no agents
    // tier and no folder means it has no project to be private to. Falling
    // back to Project here would open the Subagents tab ready to write into the
    // repository without the user ever choosing that.
    this.scope = "user";
  }

  /**
   * Tier for agent FILE operations.
   *
   * Subagents exist only as user and project files. The Subagents tab never offers
   * Local, but a message racing a tab switch could still carry it; treating it
   * as project is safer than letting a write fall through to `~/.claude`.
   */
  private agentTier(): "user" | "project" {
    return this.scope === "user" ? "user" : "project";
  }

  private workspaceCwd(): string {
    return (
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
      process.env.HOME ??
      "/"
    );
  }

  /**
   * Ask before a destructive edit.
   *
   * The confirmation has to live in the host: a webview cannot show
   * `window.confirm` — VS Code's iframe sandbox omits allow-modals, so the
   * call returns false without ever asking, which made every delete button in
   * this editor look dead.
   */
  private async confirmDelete(title: string, detail: string): Promise<boolean> {
    const picked = await vscode.window.showWarningMessage(
      title,
      { modal: true, detail },
      "Delete",
    );
    return picked === "Delete";
  }

  private renderShell(): string {
    const nonce = nonceOf();
    const webview = this.panel.webview;
    const base = vscode.Uri.joinPath(this.context.extensionUri, "media");
    const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(base, "agents.css"));
    const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(base, "agents.js"));
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';" />
<link rel="stylesheet" href="${cssUri}" />
<title>Claude Cockpit: Customize</title>
</head>
<body>
  <div id="app" class="app"><div class="empty">Loading…</div></div>
  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;
  }

  /** Agents have no local tier, so Local counts what Project would show. */
  private countAgents(cwd: string, scope: "user" | "project" | "local"): number {
    const tier = scope === "user" ? "user" : "project";
    return listAgents(cwd, tier).length + listPluginAgents(cwd).length;
  }

  private countSkills(cwd: string, scope: "user" | "project" | "local"): number {
    const inScope = readSkillOverridesFrom(cwd, scope);
    const effective = readSkillOverridesUpTo(cwd, scope);
    return (
      enumerateScopedSkills(cwd, scope, inScope, effective).skills.length +
      enumeratePluginSkills(cwd, inScope, effective).length
    );
  }

  /**
   * Look a server up by name AND scope.
   *
   * The name alone is not unique: the same key can exist in the global file,
   * in a project's local record and in `.mcp.json` at once. Each row is
   * addressed by the pair so a toggle writes to the file the user is looking
   * at, not to whichever duplicate happened to sort first.
   */
  private findMcp(
    cwd: string,
    name: string,
    scope: McpScope | null,
  ): McpEntry | undefined {
    if (!scope) {
      return undefined;
    }
    // "all", not the current view: the form may still be open after a scope
    // switch, and the row has to be found in whichever store owns it.
    return listMcpServers(cwd, "all").servers.find(
      (e) => e.name === name && e.scope === scope,
    );
  }

  /** Send the active tab's list, plus every tab's count, to the webview. */
  private pushState(): void {
    this.normalizeScope();
    const cwd = this.workspaceCwd();
    const scope = this.scope;
    const payload: Record<string, unknown> = {
      type: "state",
      mode: this.mode,
      cwd,
      scope,
      scopes: this.scopeOptions(cwd),
      mcpAuthBusy: this.mcpAuthInFlight,
    };
    // The tab labels carry a count each, and only the visible tab's full list
    // is sent — sending every list in full would mean reading every skill body
    // on every toggle just to paint digits. So the other counts are computed
    // here. The MCP listing is small and is reused when MCP is the visible tab.
    const mcpListing = listMcpServers(cwd, scope);
    // A logout the user just performed is not in the CLI's cache until the
    // chained `mcp get` finishes; keep the card truthful in the meantime.
    for (const server of mcpListing.servers) {
      const override = this.authOverrides.get(server.cliName);
      if (override) {
        server.authState = override;
      }
    }
    const commandTier: CommandScope = scope === "user" ? "user" : "project";
    const hookListing = listHooks(cwd, scope);
    // Enabled plugins' components belong to the plugin, not to the selected
    // tier, so they are listed in every scope and counted with their tab's
    // total. A disabled plugin contributes nothing and is not listed.
    const pluginCommands = pluginCommandEntries(cwd);
    const pluginHooks = pluginHookEntries(cwd);
    const counts = {
      agents: 0,
      skills: 0,
      mcp: mcpListing.servers.length,
      hooks: hookListing.hooks.length + pluginHooks.length,
      commands:
        listCommands(cwd, commandTier).commands.length + pluginCommands.length,
    };

    if (this.mode === "agents") {
      // listAgents filters by scope: user view is global files + built-ins;
      // project view is this project's files only. Agents have no local tier,
      // so Local (which this tab never offers) would fall back to project.
      // `disabled` travels on each entry: whether the agent is switched off is
      // a property of its file (the `.disabled` tail), not of a settings key.
      // Plugin agents are shown in both scopes: they belong to the plugin, not
      // to the settings tier the scope selector edits. They are read-only.
      const agentTier = scope === "user" ? "user" : "project";
      const agents = [...listAgents(cwd, agentTier), ...listPluginAgents(cwd)];
      payload.agents = agents;
      counts.agents = agents.length;
      counts.skills = this.countSkills(cwd, scope);
      payload.counts = counts;
    } else if (this.mode === "skills") {
      const inScope = readSkillOverridesFrom(cwd, scope);
      // Each tier shows the cascade up to itself — what Claude Code applies at
      // that tier. User is global alone; Project adds the checked-in file;
      // Local adds the private one and is therefore the true effective value.
      const effective = readSkillOverridesUpTo(cwd, scope);
      const { skills } = enumerateScopedSkills(cwd, scope, inScope, effective);
      // Plugin skills are listed under their plugin in every tier; only the
      // override they show (and where a toggle writes) follows the tier.
      const pluginSkills = enumeratePluginSkills(cwd, inScope, effective);
      const order = ["user", "project", "local"] as const;
      const folderOpen = !!vscode.workspace.workspaceFolders?.length;
      const maps = {
        user: readSkillOverridesFrom(cwd, "user"),
        project: folderOpen ? readSkillOverridesFrom(cwd, "project") : {},
        local: folderOpen ? readSkillOverridesFrom(cwd, "local") : {},
      };
      const upTo = order.indexOf(scope);
      for (const s of [...skills, ...pluginSkills]) {
        // Where an inherited value actually came from, so the card can say
        // "from project settings: off" instead of a blanket "default on".
        const from = [...order]
          .reverse()
          .filter((t) => order.indexOf(t) <= upTo)
          .find((t) => maps[t][s.name] !== undefined);
        s.effectiveFrom = from ?? "default";
        // In User scope, a project or local value shadows the global one.
        // Surface it rather than letting a global toggle look broken.
        if (scope === "user") {
          const higher = maps.local[s.name] ?? maps.project[s.name];
          if (higher && higher !== s.effective) {
            s.higherOverride = {
              scope: maps.local[s.name] ? "local" : "project",
              value: higher,
            };
          }
        }
      }
      skills.push(...pluginSkills);
      // The driver's skill is installed and switched on by the Computer Use
      // page, which also knows whether the driver is present. Mark it so this
      // tab shows it read-only instead of offering a second, conflicting
      // switch. Only the user tier can own it: the page installs it there.
      for (const s of skills) {
        if (s.installScope === "user" && COMPUTER_USE_MANAGED_SKILLS.has(s.name)) {
          s.managed = COMPUTER_USE_MANAGED_BY;
        }
        if (s.installScope === "user" && s.name === AGENT_BROWSER_SKILL_NAME) {
          s.managed = AGENT_BROWSER_MANAGED_BY;
        }
      }
      payload.skills = skills;
      counts.agents = this.countAgents(cwd, scope);
      counts.skills = skills.length;
      payload.counts = counts;
    } else if (this.mode === "mcp") {
      // MCP: each tier lists the servers defined in that store (user record,
      // `.mcp.json`, private project record), plus plugin servers, which
      // belong to an installed plugin rather than to a settings file.
      // `mcpErrors` is separate from the list so one unreadable file does not
      // blank the whole tab.
      // A server's tool list is not in its config; the most recent transcript
      // records what Claude Code loaded from it, so each row can show it the
      // way the CLI's own /mcp panel does.
      const toolInventory = readMcpToolInventory(
        cwd,
        mcpListing.servers.map((m) => mcpToolServerKey(m.cliName)),
      );
      payload.mcp = mcpListing.servers.map((m) => {
        const tools = toolInventory.get(mcpToolServerKey(m.cliName));
        return tools && tools.length ? { ...m, toolNames: tools } : m;
      });
      payload.mcpErrors = mcpListing.errors;
      counts.agents = this.countAgents(cwd, scope);
      counts.skills = this.countSkills(cwd, scope);
      payload.counts = counts;
    } else if (this.mode === "hooks") {
      // Only the selected tier's settings file is listed. Hooks merge across
      // tiers at load time, but each handler is edited and deleted in the file
      // that owns it, so mixing three files into one list would make "delete"
      // mean something different on every row. Plugin hooks are appended
      // read-only: they belong to the plugin, not to a settings file.
      payload.hooks = [...hookListing.hooks, ...pluginHooks];
      payload.hookErrors = hookListing.errors;
      counts.agents = this.countAgents(cwd, scope);
      counts.skills = this.countSkills(cwd, scope);
      payload.counts = counts;
    } else {
      // Commands are files, and the tier is the directory; only the selected
      // tier is listed for the same reason as agents. Plugin commands follow,
      // read-only and grouped by plugin in the webview.
      const listing = listCommands(cwd, commandTier);
      payload.commands = [...listing.commands, ...pluginCommands];
      payload.commandErrors = listing.errors;
      counts.agents = this.countAgents(cwd, scope);
      counts.skills = this.countSkills(cwd, scope);
      counts.commands = listing.commands.length + pluginCommands.length;
      payload.counts = counts;
    }
    // Sent alongside the list so ALL tab labels can show a real number. The
    // webview must use these rather than `state.X.length`: the hidden tab's
    // list is deliberately not sent, so reading its length showed 0.
    void this.panel.webview.postMessage(payload);
  }

  /**
   * Which tiers are actually available, with their real paths.
   *
   * The names and order are Claude Code's own: User (global, applies to every
   * project), Project (checked into the repository), Local (private to this
   * checkout, sorted above project). Agents have no local directory, so the
   * Subagents tab offers only the first two. When no folder is open there is no
   * project/local tier to offer, and saying so beats writing into $HOME.
   */
  private scopeOptions(
    cwd: string,
  ): Array<{ v: "user" | "project" | "local"; t: string; path: string }> {
    const claudeTier: Record<"user" | "project" | "local", string> = {
      local: "Local (this project, private)",
      project: "Project (shared in the repo)",
      user: "User (all projects)",
    };
    const pathFor = (tier: "user" | "project" | "local"): string => {
      if (this.mode === "mcp") {
        // User MCP servers live in ~/.claude.json, not in the ~/.claude
        // settings directory the other tabs edit.
        if (tier === "user") {
          return claudeJsonPath();
        }
        return tier === "project"
          ? path.join(cwd, ".mcp.json")
          : `~/.claude.json → projects["${claudeProjectKey(cwd)}"].mcpServers`;
      }
      if (this.mode === "commands") {
        return tier === "project"
          ? path.join(cwd, ".claude", "commands")
          : path.join(claudeHomeDir(), "commands");
      }
      if (this.mode === "hooks") {
        return tier === "user"
          ? path.join(claudeHomeDir(), "settings.json")
          : tier === "project"
            ? path.join(cwd, ".claude", "settings.json")
            : path.join(cwd, ".claude", "settings.local.json");
      }
      if (tier === "user") {
        return claudeHomeDir();
      }
      return tier === "project"
        ? path.join(cwd, ".claude")
        : path.join(cwd, ".claude", "settings.local.json");
    };
    // availableScopes() already decides which tiers this tab has and puts them
    // in Claude's Local / Project / User order.
    return this.availableScopes(this.mode).map((tier) => ({
      v: tier,
      t: claudeTier[tier],
      path: pathFor(tier),
    }));
  }

  private async handle(msg: any): Promise<void> {
    const cwd = this.workspaceCwd();
    const webview = this.panel.webview;
    const fail = (m: string) => {
      this.log(`config editor: ${m}`);
      void webview.postMessage({ type: "error", message: m });
    };

    try {
      switch (msg?.type) {
        case "ready":
          this.pushState();
          break;

        case "setMode":
          // The webview switched tabs optimistically; adopt the value so the
          // state we echo back matches what the user is looking at.
          this.setMode(configModeOf(msg.mode));
          break;

        case "setScope":
          if (msg.scope === "user" || msg.scope === "project" || msg.scope === "local") {
            // Only accept project/local when a folder is open; otherwise cwd
            // falls back to $HOME and a "project" write would silently land in
            // the user's global config. normalizeScope() rejects a tier the
            // active tab does not have (Local on Agents, for example).
            this.scope = msg.scope;
            this.normalizeScope();
            this.pushState();
          }
          break;

        case "reload":
          this.pushState();
          break;

        case "saveAgent": {
          const name = String(msg.name || "").trim();
          if (!name || !/^[A-Za-z0-9_-]+$/.test(name)) {
            fail("Subagent name must be non-empty and contain only letters, digits, '-' and '_'.");
            return;
          }
          // For an edit, refuse to create across scopes: the file must already
          // exist in the scope being edited (the list was filtered that way).
          const existing = listAgents(cwd, this.agentTier()).find((a) => a.name === name);
          if (msg.isNew === false && (!existing || existing.builtin)) {
            fail(`No editable subagent named ${name} in ${this.scope} scope`);
            return;
          }
          // Built-ins must never be written to. Their prompt lives in the CLI
          // and cannot be read out, so any file we wrote would REPLACE them
          // (they do not merge) and lose behaviour irreversibly. Only custom
          // agents can be saved.
          const existingAgent = listAgents(cwd, this.agentTier()).find((a) => a.name === name);
          if (existingAgent && existingAgent.builtin) {
            fail(
              `${name} is a built-in subagent. Only its model is editable; the panel cannot write a replacement file.`,
            );
            return;
          }
          const tools = Array.isArray(msg.tools)
            ? msg.tools.map((t: unknown) => String(t).trim()).filter(Boolean)
            : null;
          const p = writeAgent(
            cwd,
            this.agentTier(),
            name,
            {
              description: String(msg.description || ""),
              model: String(msg.model || "inherit"),
              tools: msg.allTools ? null : tools,
              color: String(msg.color || ""),
              omitClaudeMd: Boolean(msg.omitClaudeMd),
              extras: msg.extras && typeof msg.extras === "object" ? msg.extras : undefined,
            },
            String(msg.body || ""),
          );
          this.log(`wrote subagent ${name} -> ${p}`);
          // Tell the webview the save succeeded so it leaves the form; the
          // following pushState then renders the list with the new agent.
          // (On failure we post an error instead and leave the form open so
          // the typed content is not lost.)
          void webview.postMessage({ type: "agentSaved", name });
          this.pushState();
          break;
        }

        case "setModel": {
          // Only custom agents: changing a built-in's model used to write an
          // empty-bodied file that REPLACED the built-in (they do not merge),
          // producing a hollow agent. That path now goes through saveAgent
          // with a required prompt, so a bare setModel on a built-in is a bug
          // and is rejected rather than silently creating junk.
          const name = String(msg.name || "");
          const model = String(msg.model || "inherit");
          const agent = listAgents(cwd, this.agentTier()).find((a) => a.name === name);
          if (!agent) {
            fail(`No subagent named ${name} in ${this.scope} scope`);
            return;
          }
          if (agent.builtin) {
            // No per-agent model setting exists (CLAUDE_CODE_SUBAGENT_MODEL_FORCE
            // is global), and a same-named file would replace the whole agent,
            // destroying its built-in prompt. So model is genuinely immutable.
            fail(
              `${name} is a built-in subagent: Claude Code has no per-subagent model setting, so its model cannot be changed. Create your own subagent (with a different name) to use another model.`,
            );
            return;
          }
          setAgentModel(agent, model);
          this.log(`set model for ${name} (${this.scope})`);
          this.pushState();
          break;
        }

        case "deleteAgent": {
          const name = String(msg.name || "");
          const agent = listAgents(cwd, this.agentTier()).find((a) => a.name === name);
          if (!agent || agent.builtin) {
            fail(`No deletable subagent named ${name} in ${this.scope} scope`);
            return;
          }
          if (
            !(await this.confirmDelete(
              `Delete subagent "${name}"?`,
              `Removes ${agent.filePath} from disk. This cannot be undone.`,
            ))
          ) {
            return;
          }
          deleteAgent(agent);
          this.log(`deleted subagent ${name} (${this.scope})`);
          this.pushState();
          break;
        }

        case "setAgentEnabled": {
          const name = String(msg.name || "");
          const enabled = msg.enabled !== false;
          const agent = listAgents(cwd, this.agentTier()).find((a) => a.name === name);
          if (!agent) {
            fail(`No subagent named ${name} in ${this.scope} scope`);
            return;
          }
          // Built-ins have no file on disk, so there is nothing to rename:
          // they cannot be switched off this way and the panel never shows a
          // toggle for them. A request here is a bug, not a user action.
          if (agent.builtin) {
            fail(
              `${name} is a built-in subagent with no file to disable; only subagents you added can be switched off.`,
            );
            return;
          }
          if (enabled) {
            enableAgent(agent);
            this.log(`enabled subagent ${name} (${this.scope})`);
          } else {
            disableAgent(agent);
            this.log(`disabled subagent ${name} (${this.scope})`);
          }
          this.pushState();
          break;
        }

        case "setSkill": {
          const name = String(msg.name || "");
          const value = String(msg.value || "on");
          if (!["on", "name-only", "user-invocable-only", "off"].includes(value)) {
            fail(`Invalid skill override "${value}"`);
            return;
          }
          // The page installs this skill together with the driver and the MCP
          // server; a stray override from a stale webview would leave the
          // three disagreeing.
          if (COMPUTER_USE_MANAGED_SKILLS.has(name)) {
            fail("That skill is managed by the Computer Use settings page.");
            return;
          }
          // agent-browser's switch lives on the Browser Use page, which also
          // knows whether the CLI and its browser are present.
          if (name === AGENT_BROWSER_SKILL_NAME) {
            fail("That skill is managed by the Browser Use settings page.");
            return;
          }
          // Write to the scope the user is editing — the selected tab, never
          // the skill's install directory. That distinction is what made the
          // Project toggle apply globally before.
          setSkillOverride(cwd, this.scope, name, value as any);
          this.log(`skill ${name} -> ${value} (${this.scope})`);
          this.pushState();
          break;
        }

        case "clearSkill": {
          const name = String(msg.name || "");
          if (COMPUTER_USE_MANAGED_SKILLS.has(name)) {
            fail("That skill is managed by the Computer Use settings page.");
            return;
          }
          if (name === AGENT_BROWSER_SKILL_NAME) {
            fail("That skill is managed by the Browser Use settings page.");
            return;
          }
          // Remove this scope's override so the skill reverts to inherited.
          clearSkillOverride(cwd, this.scope, name);
          this.log(`cleared skill override ${name} (${this.scope})`);
          this.pushState();
          break;
        }

        case "deleteSkill": {
          const name = String(msg.name || "");
          if (COMPUTER_USE_MANAGED_SKILLS.has(name)) {
            fail("That skill is managed by the Computer Use settings page.");
            return;
          }
          if (name === AGENT_BROWSER_SKILL_NAME) {
            fail("That skill is managed by the Browser Use settings page.");
            return;
          }
          const { entries } = enumerateSkills(cwd);
          const entry = entries.find((e) => e.name === name);
          if (!entry) {
            fail(`No skill named ${name}`);
            return;
          }
          // Only delete files that belong to the scope being edited, so a
          // global skill cannot be removed from the project tab.
          if (entry.installScope !== this.scope) {
            fail(
              `${name} is installed at ${entry.installScope} scope; switch scope to delete its files. To hide it here instead, turn the toggle off.`,
            );
            return;
          }
          if (
            !(await this.confirmDelete(
              `Delete skill "${name}"?`,
              `Removes ${entry.root} from disk. This cannot be undone.`,
            ))
          ) {
            return;
          }
          deleteSkill(entry);
          this.log(`deleted skill ${name} (${this.scope})`);
          this.pushState();
          break;
        }

        case "saveMcp": {
          const scope = mcpScopeOf(msg.mcpScope);
          const transport = mcpTransportOf(msg.transport);
          if (!scope || scope === "plugin" || !transport) {
            fail("MCP servers can only be saved at user, project or local scope.");
            return;
          }
          const name = String(msg.name || "").trim();
          if (!name) {
            fail("MCP server name is required.");
            return;
          }
          const urlPattern = transport === "ws" ? /^wss?:\/\//i : /^https?:\/\//i;
          if (transport !== "stdio" && !urlPattern.test(String(msg.url || ""))) {
            fail(
              transport === "ws"
                ? "A ws MCP server needs a ws:// or wss:// URL."
                : "A remote MCP server needs an http:// or https:// URL.",
            );
            return;
          }
          if (transport === "stdio" && !String(msg.command || "").trim()) {
            fail("A stdio MCP server needs a command to run.");
            return;
          }
          // `timeout` is milliseconds per tool call. Claude Code silently
          // ignores values below 1000, so reject them here rather than write a
          // number that has no effect.
          const timeoutRaw = String(msg.timeout ?? "").trim();
          let timeout: number | undefined;
          if (timeoutRaw) {
            const parsed = Number(timeoutRaw);
            if (!Number.isFinite(parsed) || parsed <= 0) {
              fail("Timeout must be a positive number of milliseconds.");
              return;
            }
            if (parsed < 1000) {
              fail("Claude Code ignores timeouts below 1000 ms; leave it blank or use at least 1000.");
              return;
            }
            timeout = Math.round(parsed);
          }
          // An edit must target a server that is on screen; that also stops a
          // stale form from overwriting a file the user changed elsewhere.
          const originalScope = mcpScopeOf(msg.originalScope);
          const original = msg.isNew
            ? null
            : originalScope
              ? this.findMcp(cwd, String(msg.originalName || ""), originalScope)
              : undefined;
          if (!msg.isNew && !original) {
            fail(`No editable MCP server named ${msg.originalName}`);
            return;
          }
          const file = saveMcpServer(
            cwd,
            {
              name,
              scope,
              transport,
              command: String(msg.command || ""),
              args: Array.isArray(msg.args)
                ? msg.args.map((a: unknown) => String(a)).filter(Boolean)
                : [],
              url: String(msg.url || ""),
              env: mcpStringMap(msg.env, "Environment variable"),
              headers: mcpStringMap(msg.headers, "Header"),
              timeout,
              alwaysLoad: Boolean(msg.alwaysLoad),
            },
            original ? { name: original.name, scope: original.scope } : null,
          );
          this.log(`wrote MCP server ${name} -> ${file}`);
          void webview.postMessage({ type: "mcpSaved", name });
          this.pushState();
          break;
        }

        case "setMcpEnabled": {
          const name = String(msg.name || "");
          const scope = mcpScopeOf(msg.mcpScope);
          if (!scope) {
            fail("Unknown MCP scope.");
            return;
          }
          const entry = this.findMcp(cwd, name, scope);
          if (!entry) {
            fail(`No MCP server named ${name} (${scope})`);
            return;
          }
          // The User tier's own switch is the global one. A parked row there
          // is off everywhere, so its switch restores the definition; the
          // same server on a project's row stays project-scoped.
          const isGlobal = entry.scope === "user" && this.scope === "user";
          try {
            if (isGlobal) {
              setMcpGlobalOff(name, scope, msg.enabled === false);
            } else {
              setMcpEnabled(cwd, name, scope, msg.enabled !== false, entry.plugin);
            }
          } catch (e) {
            fail(String(e instanceof Error ? e.message : e));
            this.pushState();
            return;
          }
          this.log(
            `${msg.enabled === false ? "disabled" : "enabled"} MCP server ${name} (${scope}, ${isGlobal ? "every project" : "this project"})`,
          );
          this.pushState();
          break;
        }

        case "mcpAuth": {
          if (this.mcpAuthInFlight) {
            fail(
              "An MCP authentication is already running. Finish or cancel it first.",
            );
            // Clear any optimistic lock the webview painted for this click.
            this.pushState();
            return;
          }
          const cliName = String(msg.cliName || "");
          const mode = msg.mode === "logout" ? "logout" : "login";
          const entry = listMcpServers(cwd, "all").servers.find(
            (s) => s.cliName === cliName,
          );
          if (!entry) {
            fail(`No MCP server named ${cliName}.`);
            this.pushState();
            return;
          }
          if (!entry.authState) {
            fail(`${entry.name} does not use Claude Code's OAuth login.`);
            this.pushState();
            return;
          }
          this.runMcpAuth(entry.cliName, mode);
          break;
        }

        case "deleteMcp": {
          const name = String(msg.name || "");
          const scope = mcpScopeOf(msg.mcpScope);
          if (!scope) {
            fail("Unknown MCP scope.");
            return;
          }
          if (scope === "plugin") {
            fail(`${name} is shipped by a plugin; disable the plugin instead.`);
            return;
          }
          const entry = this.findMcp(cwd, name, scope);
          if (!entry) {
            fail(`No MCP server named ${name} (${scope})`);
            return;
          }
          const where = entry.filePath
            ? `Removes it from ${entry.filePath}.`
            : `Removes it from the ${scope} tier's MCP store.`;
          if (
            !(await this.confirmDelete(
              `Delete MCP server "${name}"?`,
              `${where} This cannot be undone.`,
            ))
          ) {
            return;
          }
          deleteMcpServer(cwd, name, scope);
          this.log(`deleted MCP server ${name} (${scope})`);
          this.pushState();
          break;
        }

        case "saveHook": {
          const scope = hookScopeOf(msg.hookScope);
          const type = hookTypeOf(msg.hookType);
          const event = String(msg.event || "").trim();
          if (!scope) {
            fail("Hooks can be saved at user, project or local scope.");
            return;
          }
          if (scope !== "user" && !vscode.workspace.workspaceFolders?.length) {
            // cwd falls back to $HOME with no folder, so a "project" write
            // would land in the global config directory.
            fail("Open a folder to save a project or local hook.");
            return;
          }
          // Unknown events are accepted: a newer CLI may have added one and
          // the file already holds it. Only the name's shape is checked.
          if (!/^[A-Za-z][A-Za-z0-9]*$/.test(event)) {
            fail(`Invalid hook event name "${event}".`);
            return;
          }
          if (!type) {
            fail("Pick a hook type.");
            return;
          }
          if (!hookTypesForEvent(event).includes(type)) {
            fail(
              `Claude Code does not run ${type} hooks on ${event}. Supported: ${hookTypesForEvent(event).join(", ")}.`,
            );
            return;
          }
          const command = String(msg.command || "");
          const url = String(msg.url || "").trim();
          const server = String(msg.server || "").trim();
          const tool = String(msg.tool || "").trim();
          const prompt = String(msg.prompt || "");
          if (type === "command" && !command.trim()) {
            fail("A command hook needs a command to run.");
            return;
          }
          if (type === "http" && !/^https?:\/\//i.test(url)) {
            fail("An HTTP hook needs an http:// or https:// URL.");
            return;
          }
          if (type === "mcp_tool" && (!server || !tool)) {
            fail("An MCP tool hook needs both a server and a tool name.");
            return;
          }
          if ((type === "prompt" || type === "agent") && !prompt.trim()) {
            fail("A prompt/subagent hook needs a prompt.");
            return;
          }
          // `if` takes exactly one permission rule; combining rules silently
          // runs the hook in cases the user did not intend.
          const ifRule = String(msg.ifRule || "").trim();
          if (/&&|\|\|/.test(ifRule)) {
            fail('The "if" filter accepts one permission rule only (no && or ||).');
            return;
          }
          let timeout: number | null = null;
          const timeoutRaw = String(msg.timeout ?? "").trim();
          if (timeoutRaw) {
            const parsed = Number(timeoutRaw);
            // Round before the positivity check: 0.4 is positive but would be
            // written as timeout: 0, which Claude Code treats as no timeout.
            const rounded = Math.round(parsed);
            if (!Number.isFinite(parsed) || rounded < 1) {
              fail("Timeout must be at least 1 second.");
              return;
            }
            timeout = rounded;
          }
          const original: HookOriginal | null = msg.isNew
            ? null
            : {
                id: String(msg.originalId || ""),
                event: String(msg.originalEvent || ""),
                matcher: String(msg.originalMatcher ?? ""),
                fingerprint: String(msg.originalFingerprint || ""),
              };
          if (!msg.isNew && (!original?.id || !original.fingerprint)) {
            fail("The hook being edited could not be identified; reload and try again.");
            return;
          }
          const shellRaw = String(msg.shell || "");
          const onFailureRaw = String(msg.onFailure || "");
          const input: HookInput = {
            event,
            matcher: String(msg.matcher || ""),
            type,
            command,
            args: stringListField(msg.args),
            argsPresent: Boolean(msg.argsPresent),
            shell:
              shellRaw === "bash" || shellRaw === "powershell"
                ? shellRaw
                : "",
            async: Boolean(msg.async),
            asyncRewake: Boolean(msg.asyncRewake),
            onFailure:
              onFailureRaw === "continue" || onFailureRaw === "block"
                ? onFailureRaw
                : "",
            ifRule,
            timeout,
            statusMessage: String(msg.statusMessage || ""),
            url,
            headers:
              type === "http"
                ? mcpStringMap(msg.headers, "Header") ?? {}
                : {},
            allowedEnvVars: type === "http" ? stringListField(msg.allowedEnvVars) : [],
            server,
            tool,
            input:
              type === "mcp_tool"
                ? jsonObjectField(msg.input, "Tool input")
                : undefined,
            prompt,
            model: String(msg.model || ""),
            extras:
              (jsonObjectField(msg.extras, "Additional fields") as
                | Record<string, unknown>
                | undefined) ?? {},
          };
          const file = saveHook(cwd, scope, input, original);
          this.log(`wrote ${type} hook for ${event} (${scope}) -> ${file}`);
          void webview.postMessage({ type: "hookSaved", event });
          this.pushState();
          break;
        }

        case "deleteHook": {
          if (msg.plugin) {
            fail(`${msg.plugin} ships this hook; edit or disable the plugin instead.`);
            return;
          }
          const scope = hookScopeOf(msg.hookScope);
          const original: HookOriginal = {
            id: String(msg.id || ""),
            event: String(msg.event || ""),
            matcher: String(msg.matcher ?? ""),
            fingerprint: String(msg.fingerprint || ""),
          };
          if (!scope || !original.id || !original.fingerprint) {
            fail("That hook could not be identified; reload and try again.");
            return;
          }
          const target = listHooks(cwd, scope).hooks.find(
            (h) =>
              h.id === original.id &&
              h.event === original.event &&
              h.fingerprint === original.fingerprint,
          );
          const filePath = target?.filePath ?? String(msg.filePath || "");
          const siblings = target?.siblings ?? (Number(msg.siblings) || 0);
          const shared =
            siblings > 1
              ? ` ${siblings - 1} other handler(s) in the same matcher group are kept.`
              : "";
          if (
            !(await this.confirmDelete(
              `Delete this ${original.event} hook?`,
              (filePath
                ? `Removes it from ${filePath}.`
                : "Removes this handler from its settings file.") +
                shared +
                " This cannot be undone.",
            ))
          ) {
            return;
          }
          deleteHook(cwd, scope, original);
          this.log(`deleted ${original.event} hook (${scope})`);
          this.pushState();
          break;
        }

        case "saveCommand": {
          const scopeRaw = String(msg.commandScope || "");
          if (scopeRaw !== "user" && scopeRaw !== "project") {
            fail("Commands can only be saved at user or project scope.");
            return;
          }
          const scope: CommandScope = scopeRaw;
          if (scope === "project" && !vscode.workspace.workspaceFolders?.length) {
            fail("Open a folder to save a project command.");
            return;
          }
          const name = String(msg.name || "").trim();
          const originalName =
            msg.isNew === false && msg.originalName
              ? String(msg.originalName)
              : null;
          const extras: Record<string, string> = {};
          const rawExtras = jsonObjectField(msg.extras, "Additional frontmatter");
          if (rawExtras) {
            for (const [k, val] of Object.entries(
              rawExtras as Record<string, unknown>,
            )) {
              if (typeof val === "string") {
                extras[k] = val;
              } else if (typeof val === "number" || typeof val === "boolean") {
                extras[k] = String(val);
              } else {
                fail(`Frontmatter field "${k}" must be a string.`);
                return;
              }
            }
          }
          const fields: CommandInput = {
            description: String(msg.description || ""),
            argumentHint: String(msg.argumentHint || ""),
            allowedTools: String(msg.allowedTools || ""),
            model: String(msg.model || ""),
            disableModelInvocation: Boolean(msg.disableModelInvocation),
            userInvocable: msg.userInvocable !== false,
            extras,
          };
          const file = saveCommand(
            cwd,
            scope,
            name,
            fields,
            String(msg.body || ""),
            originalName,
          );
          this.log(`wrote command /${name.replace(/\//g, ":")} (${scope}) -> ${file}`);
          void webview.postMessage({
            type: "commandSaved",
            name: name.replace(/\//g, ":"),
          });
          this.pushState();
          break;
        }

        case "deleteCommand": {
          if (msg.plugin) {
            fail(
              `${msg.plugin} ships this command; edit or disable the plugin instead.`,
            );
            return;
          }
          const scopeRaw = String(msg.commandScope || "");
          if (scopeRaw !== "user" && scopeRaw !== "project") {
            fail("Unknown command scope.");
            return;
          }
          const name = String(msg.name || "");
          const entry = listCommands(cwd, scopeRaw as CommandScope).commands.find(
            (c) => c.name === name,
          );
          if (!entry) {
            fail(`No command named ${name} in ${scopeRaw} scope.`);
            return;
          }
          if (
            !(await this.confirmDelete(
              `Delete command ${entry.invocation}?`,
              `Removes ${entry.filePath}. This cannot be undone.`,
            ))
          ) {
            return;
          }
          deleteCommand(cwd, entry);
          this.log(`deleted command ${entry.invocation} (${scopeRaw})`);
          this.pushState();
          break;
        }

        default:
          break;
      }
    } catch (e) {
      // A throw while starting an auth flow must not leave the button locked.
      if (msg?.type === "mcpAuth") {
        this.mcpAuthInFlight = null;
        this.pushState();
      }
      fail(String(e));
    }
  }

  /**
   * Run `claude mcp login|logout` for one server in a background terminal.
   *
   * The CLI owns the OAuth flow and the credential store, so the panel hands
   * it the terminal rather than reimplementing either. The terminal is created
   * without `show()`, so the browser flow does not yank focus away from the
   * editor; it remains in the terminal list if its output is needed. The chain
   * ends with `claude mcp get`, which rewrites the CLI's needs-auth cache and
   * lets the card refresh from the same source it read before. The separator
   * deliberately does not short-circuit, so a cancelled login still refreshes
   * the card instead of leaving a stale button.
   */
  private runMcpAuth(cliName: string, mode: "login" | "logout"): void {
    this.mcpAuthInFlight = { cliName, mode };
    const shell = vscode.env.shell;
    const isCmd = /cmd\.exe$/i.test(shell);
    const isPowerShell = /(pwsh|powershell)\.exe$/i.test(shell);
    // cmd.exe does not understand single quotes; PowerShell accepts either.
    const quoted =
      isCmd || isPowerShell
        ? `"${cliName.replace(/"/g, '""')}"`
        : `'${cliName.replace(/'/g, `'\\''`)}'`;
    if (mode === "logout") {
      // The CLI's cache is only rewritten by the `mcp get` at the end of the
      // chain; flip the card now so the action reads as complete.
      this.authOverrides.set(cliName, "needs-auth");
    } else {
      // Let the cache decide: a cancelled login must not look authenticated.
      this.authOverrides.delete(cliName);
    }
    this.pushState();

    const separator = isCmd ? " & " : " ; ";
    // `mcp get` only needs to rewrite the cache. Its output can include the
    // server's headers, so keep it out of the terminal; the login/logout
    // output remains visible.
    const quiet = isCmd
      ? " >NUL 2>&1"
      : isPowerShell
        ? " > $null 2>&1"
        : " >/dev/null 2>&1";
    const terminal = vscode.window.createTerminal({
      name: `Claude MCP ${mode}: ${cliName}`,
    });
    // Deliberately no terminal.show(): the CLI opens the browser itself, and
    // the button plus the status bar carry the progress. The named terminal
    // stays available for the headless/redirect-URL path.
    this.log(`mcp ${mode} ${cliName} in a background terminal`);
    terminal.sendText(
      `claude mcp ${mode} ${quoted}${separator}claude mcp get ${quoted}${quiet}`,
      true,
    );
    const status = vscode.window.setStatusBarMessage(
      mode === "login"
        ? `Claude MCP: authenticating ${cliName}…`
        : `Claude MCP: clearing auth for ${cliName}…`,
    );

    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let sub: vscode.Disposable | undefined;
    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer) {
        clearTimeout(timer);
      }
      sub?.dispose();
      status.dispose();
      this.mcpAuthInFlight = null;
      this.log(`mcp ${mode} ${cliName} finished; refreshing`);
      if (ConfigEditor.current === this) {
        this.pushState();
        this.refreshSoon();
      }
    };
    sub = vscode.window.onDidEndTerminalShellExecution((e) => {
      if (settled || e.terminal !== terminal) {
        return;
      }
      const line = e.execution.commandLine?.value ?? "";
      if (!line.includes(`mcp ${mode}`)) {
        return;
      }
      // Let the CLI flush the cache before the first re-read.
      setTimeout(finish, 500);
    });
    // Profiles without shell integration never fire that event. This keeps the
    // button from staying locked forever; the user can always press Refresh.
    timer = setTimeout(finish, 5 * 60 * 1000);
  }

  /** Re-read a few times after a CLI write that may lag the process exit. */
  private refreshSoon(): void {
    for (const delay of [800, 2500, 5000]) {
      setTimeout(() => {
        if (ConfigEditor.current === this) {
          this.pushState();
        }
      }, delay);
    }
  }

  private log(m: string): void {
    outputChannel?.appendLine(`[${new Date().toISOString()}] ${m}`);
  }
}

/** The two tabs of the standalone plugin editor. */
type PluginView = "installed" | "marketplace";

/**
 * Editor panel for Claude Code plugins.
 *
 * Plugins are their own surface, not a fourth tab in the agents/skills/MCP
 * editor: they come from a different data model (installed_plugins.json plus
 * marketplace catalogues), they are installed rather than authored, and the
 * marketplace catalogue is large enough to deserve its own tab.
 *
 * The panel only manages the installed/on-off layer. Install, update,
 * uninstall and marketplace add/remove run the `claude plugin` CLI directly as
 * a child process and read its `--json` result, so downloads, trust checks and
 * cache writes stay in the CLI where they belong and the panel reports the
 * CLI's own error instead of waiting on a background terminal.
 */
class PluginEditor {
  private static current: PluginEditor | null = null;

  /**
   * CLI runs in flight. The webview locks the matching controls and shows a
   * pending banner until the command ends and the panel re-reads the registry,
   * so a slow install cannot be launched twice from a panel that still says
   * "Install".
   */
  private readonly installing = new Set<string>();
  /** Uninstalls in flight, keyed `${scope}:${spec}` like the controls. */
  private readonly uninstalling = new Set<string>();
  /** Updates in flight, keyed `${scope}:${spec}` like the controls. */
  private readonly updating = new Set<string>();
  /** Requests waiting on the trust dialog; these lock the button too. */
  private readonly approving = new Set<string>();
  private addingMarketplace: string | null = null;
  private removingMarketplace: string | null = null;
  private disposed = false;

  /**
   * Open (or reveal) the plugin panel. `view` is optional so the launcher can
   * bring back the panel on the tab the user last used.
   */
  static open(
    context: vscode.ExtensionContext,
    view?: PluginView,
    scope: PluginSettingsScope = "local",
  ): void {
    const existing = PluginEditor.current;
    if (existing) {
      existing.panel.reveal();
      if (view) {
        existing.setView(view);
      }
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      "claudePlugins",
      "Claude Plugins",
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    const editor = new PluginEditor(context, panel, view ?? "installed", scope);
    PluginEditor.current = editor;
    editor.pushState();
  }

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly panel: vscode.WebviewPanel,
    private view: PluginView,
    private scope: PluginSettingsScope,
  ) {
    // Local and Project need a folder; without one there is nothing to scope
    // them to, so User is the only valid tier.
    if (!vscode.workspace.workspaceFolders?.length) {
      this.scope = "user";
    }
    this.panel.webview.html = this.renderShell();
    this.panel.webview.onDidReceiveMessage((msg) => void this.handle(msg));
    this.panel.onDidDispose(() => {
      this.disposed = true;
      if (PluginEditor.current === this) {
        PluginEditor.current = null;
      }
    });
  }

  private setView(view: PluginView): void {
    if (this.view === view) {
      return;
    }
    this.view = view;
    this.pushState();
  }

  private workspaceCwd(): string {
    return (
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
      process.env.HOME ??
      "/"
    );
  }

  private scopeOptions(
    cwd: string,
  ): Array<{ v: PluginSettingsScope; t: string; path: string }> {
    const opts: Array<{ v: PluginSettingsScope; t: string; path: string }> = [];
    if (vscode.workspace.workspaceFolders?.length) {
      opts.push(
        {
          v: "local",
          t: "Local (this project, private)",
          path: path.join(cwd, ".claude", "settings.local.json"),
        },
        {
          v: "project",
          t: "Project (shared in the repo)",
          path: path.join(cwd, ".claude", "settings.json"),
        },
      );
    }
    opts.push({ v: "user", t: "User (all projects)", path: claudeHomeDir() });
    return opts;
  }

  private renderShell(): string {
    const nonce = nonceOf();
    const webview = this.panel.webview;
    const base = vscode.Uri.joinPath(this.context.extensionUri, "media");
    // agents.css carries the shared chrome (header, cards, chips, toggles,
    // buttons, notes); plugins.css adds only the marketplace modal.
    const sharedCss = webview.asWebviewUri(vscode.Uri.joinPath(base, "agents.css"));
    const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(base, "plugins.css"));
    const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(base, "plugins.js"));
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';" />
<link rel="stylesheet" href="${sharedCss}" />
<link rel="stylesheet" href="${cssUri}" />
<title>Claude Plugins</title>
</head>
<body>
  <div id="app" class="app"><div class="empty">Loading…</div></div>
  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;
  }

  /**
   * The tier the active tab edits.
   *
   * The Marketplace installs at the user tier only, so that tab has no tier to
   * choose: lookups and installs there always resolve against User, and the
   * scope list it receives has a single entry. The Plugins tab keeps the full
   * selector so per-tier enablement stays editable.
   */
  private viewScope(): PluginSettingsScope {
    return this.view === "marketplace" ? "user" : this.scope;
  }

  private pushState(): void {
    if (this.disposed) {
      return;
    }
    const cwd = this.workspaceCwd();
    const scope = this.viewScope();
    const listing = listPlugins(cwd, scope);
    void this.panel.webview.postMessage({
      type: "state",
      view: this.view,
      scope,
      scopes:
        this.view === "marketplace"
          ? [{ v: "user", t: "User (all projects)", path: claudeHomeDir() }]
          : this.scopeOptions(cwd),
      installed: listing.installed,
      marketplace: listing.marketplace,
      marketplaces: listing.marketplaces,
      errors: listing.errors,
      installing: [...this.approving, ...this.installing],
      updating: [...this.updating],
      removing: [...this.uninstalling],
      addingMarketplace: this.addingMarketplace !== null,
      removingMarketplace: this.removingMarketplace ?? "",
      addSource: this.addingMarketplace ?? "",
    });
  }

  private log(m: string): void {
    outputChannel?.appendLine(`[${new Date().toISOString()}] ${m}`);
  }

  private isPluginInstalled(spec: string): boolean {
    return listInstalledPlugins(this.workspaceCwd(), this.viewScope()).some(
      (p) => p.spec === spec && !p.missing,
    );
  }

  /**
   * Whether the plugin still has an install record at a specific tier.
   *
   * The view scope lists inherited installs too, so asking `isPluginInstalled`
   * would keep reporting true after removing a project install when a user
   * install of the same spec exists.
   */
  private isPluginInstalledAt(
    spec: string,
    scope: PluginInstallScope,
  ): boolean {
    return listInstalledPlugins(this.workspaceCwd(), scope).some(
      (p) => p.spec === spec && p.installScope === scope,
    );
  }

  /** The installed version at one tier, or undefined when it is not there. */
  private installedVersionAt(
    spec: string,
    scope: PluginInstallScope,
  ): string | undefined {
    return listInstalledPlugins(this.workspaceCwd(), scope).find(
      (p) => p.spec === spec && p.installScope === scope,
    )?.version;
  }

  /**
   * The CLI can write its registry a moment after the process exits. Re-read
   * a few times so the list settles without the user pressing Refresh.
   */
  private refreshSoon(): void {
    for (const delay of [800, 2500, 5000]) {
      setTimeout(() => this.pushState(), delay);
    }
  }

  /** Collapse the CLI's multi-line human output into one flash line. */
  private oneLine(text: string): string {
    return text.replace(/\s+/g, " ").trim();
  }

  /** One CLI failure line: its own message plus the machine failureCode. */
  private cliFailure(result: PluginCliResult): string {
    const code =
      result.result && typeof result.result.failureCode === "string"
        ? ` [${result.result.failureCode}]`
        : "";
    const message =
      this.oneLine(result.message) ||
      "The Claude Code CLI reported a failure.";
    return `${message}${code}`;
  }

  /** Run one `claude plugin ...` command directly and log its result. */
  private async runPluginCommand(
    args: string[],
    cwd: string,
  ): Promise<PluginCliResult> {
    this.log(`running: claude plugin ${args.join(" ")}`);
    const result = await runClaudePlugin(args, { cwd });
    this.log(
      `claude plugin ${args.slice(0, 2).join(" ")} ` +
        `${result.ok ? "ok" : "failed"}: ${this.oneLine(result.message)}`,
    );
    return result;
  }

  /**
   * A command-source refusal names the exact command and hash the CLI will run
   * for this plugin and marketplace catalogue. Show that command to the user
   * once; only an explicit acceptance re-runs the same plugin command with
   * `--accept-command <sha>`. Returns the retried result, or null when the
   * user declines (or the refusal carries no shownCommand).
   */
  private async acceptShownCommand(
    args: string[],
    cwd: string,
    refused: PluginCliResult,
    title: string,
  ): Promise<PluginCliResult | null> {
    const shown = commandSourceAcceptance(refused.result);
    if (!shown) {
      return null;
    }
    const approval = await vscode.window.showWarningMessage(
      title,
      {
        modal: true,
        detail:
          "This marketplace installs the plugin by running a command on this machine:\n\n" +
          `${shown.command}\n\n` +
          "Only accept commands you trust. Accepting runs it for this plugin and the marketplace catalogue it was shown for; " +
          "if either changed since, the CLI refuses and shows the command again.",
      },
      "Run command",
    );
    if (approval !== "Run command") {
      return null;
    }
    return this.runPluginCommand(
      [...args, "--accept-command", shown.sha256],
      cwd,
    );
  }

  private finishPluginOperation(
    type: "operationDone" | "operationError",
    payload: {
      kind: "install" | "update" | "uninstall" | "marketplace";
      spec?: string;
      message: string;
    },
  ): void {
    if (this.disposed) {
      return;
    }
    void this.panel.webview.postMessage({ type, ...payload });
    this.pushState();
    this.refreshSoon();
    CustomizeLauncherProvider.refreshBadge();
  }

  private async handle(msg: any): Promise<void> {
    const cwd = this.workspaceCwd();
    const webview = this.panel.webview;
    const fail = (m: string) => {
      this.log(`plugin editor: ${m}`);
      void webview.postMessage({ type: "error", message: m });
    };

    try {
      switch (msg?.type) {
        case "ready":
        case "reload":
          this.pushState();
          break;

        case "setView":
          this.setView(msg.view === "marketplace" ? "marketplace" : "installed");
          break;

        case "setScope":
          if (msg.scope === "user") {
            this.scope = "user";
            this.pushState();
          } else if (
            (msg.scope === "project" || msg.scope === "local") &&
            vscode.workspace.workspaceFolders?.length
          ) {
            // No folder means cwd falls back to $HOME; a page-scoped write
            // there would silently edit the global config instead.
            this.scope = msg.scope;
            this.pushState();
          }
          break;

        case "openPlugin": {
          const spec = String(msg.spec || "");
          // VS Code's own proxy setting is the one a user configures for the
          // editor; the helper falls back to HTTPS_PROXY/HTTP_PROXY.
          configurePluginRemote({
            proxyUrl:
              vscode.workspace.getConfiguration("http").get<string>("proxy") ??
              "",
          });
          const installed = listInstalledPlugins(cwd, this.viewScope()).find(
            (p) => p.spec === spec,
          );
          const market = listMarketplacePlugins().plugins.find(
            (p) => p.spec === spec,
          );
          // An installed copy is authoritative: the marketplace checkout can
          // lag behind the version the CLI actually installed. The unscoped
          // lookup finds installs that the selected tier does not list. A stale
          // record's missing directory falls through to the marketplace copy.
          const installRoot =
            (installed && !installed.missing ? installed.installPath : "") ||
            installedPluginPath(spec) ||
            "";
          const root = installRoot || market?.sourcePath || "";
          if (root && fs.existsSync(root)) {
            const details = readPluginDetails(root);
            if (installRoot) {
              // Declared `userConfig` values are shown and edited only for an
              // installed plugin; the CLI reads them from user settings only.
              details.config = pluginConfigFor(spec, root);
            }
            void webview.postMessage({ type: "pluginDetails", spec, details });
            break;
          }

          // Remote marketplace entries have no local files. The catalogue
          // knows the component names, so paint those first; then fetch the
          // plugin's own files from its repository for descriptions.
          const catalog = readCatalogPluginDetails(spec);
          if (catalog) {
            void webview.postMessage({
              type: "pluginDetails",
              spec,
              details: { ...catalog, fetchingRemote: !!market },
            });
          }
          const remote = market ? await readRemotePluginDetails(spec) : null;
          if (remote && hasPluginComponents(remote)) {
            void webview.postMessage({
              type: "pluginDetails",
              spec,
              details: mergePluginDetails(remote, catalog),
            });
            break;
          }
          if (catalog) {
            // The fetch failed or found nothing: clear the "fetching" hint so
            // the catalogue-only note replaces it.
            void webview.postMessage({
              type: "pluginDetails",
              spec,
              details: { ...catalog, fetchingRemote: false },
            });
          } else {
            void webview.postMessage({
              type: "pluginDetails",
              spec,
              details: null,
              error: market
                ? "Could not fetch this plugin's components from its repository, and the marketplace catalogue has no metadata for it. Install it to see what it ships."
                : "This plugin's install directory is missing.",
            });
          }
          break;
        }

        case "setPluginEnabled": {
          const spec = String(msg.spec || "");
          const enabled = msg.enabled !== false;
          const scope = this.viewScope();
          const installed = listInstalledPlugins(cwd, scope).find(
            (p) => p.spec === spec,
          );
          if (!installed) {
            fail(`No installed plugin named ${spec} in ${scope} scope`);
            return;
          }
          if (installed.missing) {
            fail(
              `${spec}'s install directory is missing; reinstall it from the marketplace or uninstall the stale record.`,
            );
            return;
          }
          const file = setPluginEnabled(cwd, scope, spec, enabled);
          this.log(
            `${enabled ? "enabled" : "disabled"} plugin ${spec} (${scope}, ${file})`,
          );
          this.pushState();
          break;
        }

        case "savePluginConfig": {
          const spec = String(msg.spec || "");
          // Options live at the user tier regardless of where the plugin is
          // installed, so look beyond the selected tier as the detail page did.
          const listed = listInstalledPlugins(cwd, this.viewScope()).find(
            (p) => p.spec === spec,
          );
          const root =
            (listed && !listed.missing ? listed.installPath : "") ||
            installedPluginPath(spec);
          if (!root) {
            void webview.postMessage({
              type: "pluginConfigError",
              spec,
              message: `No installed plugin named ${spec}`,
            });
            return;
          }
          const values =
            msg.values &&
            typeof msg.values === "object" &&
            !Array.isArray(msg.values)
              ? (msg.values as Record<string, unknown>)
              : {};
          try {
            const file = savePluginConfig(spec, values, root);
            this.log(`updated ${spec} configuration (user, ${file})`);
            void webview.postMessage({
              type: "pluginConfigSaved",
              spec,
              file,
              config: pluginConfigFor(spec, root),
            });
          } catch (e) {
            const message = e instanceof Error ? e.message : String(e);
            this.log(`plugin configuration rejected: ${message}`);
            void webview.postMessage({
              type: "pluginConfigError",
              spec,
              message,
            });
          }
          break;
        }

        case "installPlugin": {
          const spec = String(msg.spec || "");
          // The spec becomes part of a CLI argument; keep it to the characters
          // plugin ids actually use.
          if (!/^[A-Za-z0-9._@/-]+$/.test(spec)) {
            fail("Invalid plugin id.");
            return;
          }
          const available = listMarketplacePlugins().plugins.find(
            (p) => p.spec === spec,
          );
          if (!available) {
            fail(`No marketplace plugin named ${spec}`);
            return;
          }
          if (available.installed) {
            fail(`${spec} is already installed.`);
            return;
          }
          if (this.installing.has(spec) || this.approving.has(spec)) {
            fail(`${spec} is already installing.`);
            return;
          }
          // Lock from the click, not from the approval: the dialog is async,
          // and a second click would otherwise start a second install.
          this.approving.add(spec);
          this.pushState();
          let approval: string | undefined;
          try {
            approval = await vscode.window.showWarningMessage(
              `Install ${spec}?`,
              {
                modal: true,
                detail:
                  `Runs "claude plugin install ${spec} --scope user". ` +
                  "A plugin ships code that can run with your permissions; only install ones you trust.",
              },
              "Install",
            );
          } finally {
            this.approving.delete(spec);
          }
          if (approval !== "Install") {
            this.pushState();
            return;
          }
          this.installing.add(spec);
          this.pushState();
          try {
            let result = await this.runPluginCommand(
              ["plugin", "install", spec, "--scope", "user"],
              cwd,
            );
            if (!result.ok && commandSourceAcceptance(result.result)) {
              const retried = await this.acceptShownCommand(
                ["plugin", "install", spec, "--scope", "user"],
                cwd,
                result,
                `Install ${spec}?`,
              );
              result = retried ?? {
                ok: false,
                result: result.result,
                message:
                  "The command source was not accepted, so nothing was installed.",
              };
            }
            this.installing.delete(spec);
            if (result.ok) {
              const installed = this.isPluginInstalled(spec);
              this.log(`installed plugin ${spec} (user)${installed ? "" : " (not in registry)"}`);
              this.finishPluginOperation("operationDone", {
                kind: "install",
                spec,
                message: installed
                  ? `Installed ${spec}.`
                  : `Installing ${spec} finished. Use Refresh if it does not appear.`,
              });
            } else {
              const message = `Could not install ${spec}: ${this.cliFailure(result)}`;
              this.log(message);
              this.finishPluginOperation("operationError", {
                kind: "install",
                spec,
                message,
              });
            }
          } finally {
            this.installing.delete(spec);
            this.pushState();
          }
          break;
        }

        case "updatePlugin": {
          const spec = String(msg.spec || "");
          if (!/^[A-Za-z0-9._@/-]+$/.test(spec)) {
            fail("Invalid plugin id.");
            return;
          }
          const scopeRaw = String(msg.scope || "");
          if (
            scopeRaw !== "user" &&
            scopeRaw !== "project" &&
            scopeRaw !== "local"
          ) {
            fail("Unknown plugin scope.");
            return;
          }
          const scope = scopeRaw as PluginInstallScope;
          if (scope !== "user" && !vscode.workspace.workspaceFolders?.length) {
            fail("Open a folder to update a project or local plugin.");
            return;
          }
          // Recompute rather than trusting the button: the marketplace may
          // have moved since the webview was painted.
          const installed = listPlugins(cwd, scope).installed.find(
            (p) => p.spec === spec && p.installScope === scope,
          );
          if (!installed) {
            fail(`No plugin named ${spec} installed at ${scope} scope.`);
            return;
          }
          if (installed.missing) {
            fail(
              `${spec} has no installed files to update at ${scope} scope; reinstall it from the marketplace.`,
            );
            return;
          }
          const toVersion = installed.updateTo;
          if (!toVersion) {
            fail(`${spec} has no comparable update at ${scope} scope.`);
            return;
          }
          const key = `${scope}:${spec}`;
          if (this.updating.has(key)) {
            fail(`${spec} is already updating.`);
            return;
          }
          // Lock from the click, like installPlugin: the dialog is async and
          // a second click would otherwise queue a second update.
          this.updating.add(key);
          this.pushState();
          let approval: string | undefined;
          try {
            approval = await vscode.window.showWarningMessage(
              `Update ${spec} to ${toVersion}?`,
              {
                modal: true,
                detail:
                  `Installed ${installed.version ?? "version unknown"}; ${installed.marketplace} offers ${toVersion}.\n\n` +
                  `Runs "claude plugin update ${spec} --scope ${scope}". ` +
                  "An update replaces the plugin's files; start a new session to apply it.",
              },
              "Update",
            );
          } catch (e) {
            this.updating.delete(key);
            throw e;
          }
          if (approval !== "Update") {
            this.updating.delete(key);
            this.pushState();
            return;
          }
          try {
            const args = ["plugin", "update", spec, "--scope", scope];
            let result = await this.runPluginCommand(args, cwd);
            if (!result.ok && commandSourceAcceptance(result.result)) {
              const retried = await this.acceptShownCommand(
                args,
                cwd,
                result,
                `Update ${spec}?`,
              );
              result = retried ?? {
                ok: false,
                result: result.result,
                message:
                  "The command source was not accepted, so nothing was updated.",
              };
            }
            this.updating.delete(key);
            if (result.ok) {
              const now = this.installedVersionAt(spec, scope);
              const updateOutcome =
                typeof result.result?.updateOutcome === "string"
                  ? result.result.updateOutcome
                  : "";
              const newVersion =
                typeof result.result?.newVersion === "string"
                  ? result.result.newVersion
                  : now;
              const changed =
                updateOutcome === "updated" ||
                (!!now && now !== installed.version);
              this.log(
                `updated plugin ${spec} (${scope})` +
                  (changed ? ` -> ${newVersion ?? now}` : " (already up to date)"),
              );
              this.finishPluginOperation("operationDone", {
                kind: "update",
                spec,
                message: changed
                  ? `Updated ${spec} to ${newVersion ?? now}. Start a new session to apply it.`
                  : `Updating ${spec} finished; it is still ${now ?? installed.version ?? "at its previous version"}.`,
              });
            } else {
              const message = `Could not update ${spec}: ${this.cliFailure(result)}`;
              this.log(message);
              this.finishPluginOperation("operationError", {
                kind: "update",
                spec,
                message,
              });
            }
          } finally {
            this.updating.delete(key);
            this.pushState();
          }
          break;
        }

        case "uninstallPlugin": {
          const spec = String(msg.spec || "");
          if (!/^[A-Za-z0-9._@/-]+$/.test(spec)) {
            fail("Invalid plugin id.");
            return;
          }
          const scopeRaw = String(msg.scope || "");
          if (
            scopeRaw !== "user" &&
            scopeRaw !== "project" &&
            scopeRaw !== "local"
          ) {
            fail("Unknown plugin scope.");
            return;
          }
          const scope = scopeRaw as PluginInstallScope;
          if (scope !== "user" && !vscode.workspace.workspaceFolders?.length) {
            fail("Open a folder to uninstall a project or local plugin.");
            return;
          }
          const installed = listInstalledPlugins(cwd, scope).find(
            (p) => p.spec === spec && p.installScope === scope,
          );
          if (!installed) {
            fail(`No plugin named ${spec} installed at ${scope} scope.`);
            return;
          }
          const key = `${scope}:${spec}`;
          if (this.uninstalling.has(key)) {
            fail(`${spec} is already uninstalling.`);
            return;
          }
          // Lock from the click, like installPlugin: the dialog is async and
          // a second click would otherwise queue a second uninstall.
          this.uninstalling.add(key);
          this.pushState();
          let approval: string | undefined;
          try {
            const pathDetail = installed.missing
              ? installed.installPath
                ? `The registered install directory ${installed.installPath} is missing; this removes its stale registry entry. `
                : "The registry record has no install directory; this removes its stale registry entry. "
              : `This removes ${installed.installPath} and its registry entry. `;
            approval = await vscode.window.showWarningMessage(
              `Uninstall ${spec}?`,
              {
                modal: true,
                detail:
                  `Runs "claude plugin uninstall ${spec} --scope ${scope}". ` +
                  pathDetail +
                  "The CLI also removes the plugin's persistent data directory unless it is run with --keep-data.",
              },
              "Uninstall",
            );
          } catch (e) {
            this.uninstalling.delete(key);
            throw e;
          }
          if (approval !== "Uninstall") {
            this.uninstalling.delete(key);
            this.pushState();
            return;
          }
          try {
            const result = await this.runPluginCommand(
              ["plugin", "uninstall", spec, "--scope", scope],
              cwd,
            );
            this.uninstalling.delete(key);
            if (result.ok) {
              const gone = !this.isPluginInstalledAt(spec, scope);
              this.log(
                `uninstalled plugin ${spec} (${scope})${gone ? "" : " (still in registry)"}`,
              );
              this.finishPluginOperation("operationDone", {
                kind: "uninstall",
                spec,
                message: gone
                  ? `Uninstalled ${spec}.`
                  : `Uninstalling ${spec} finished. Use Refresh if it still appears.`,
              });
            } else {
              const message = `Could not uninstall ${spec}: ${this.cliFailure(result)}`;
              this.log(message);
              this.finishPluginOperation("operationError", {
                kind: "uninstall",
                spec,
                message,
              });
            }
          } finally {
            this.uninstalling.delete(key);
            this.pushState();
          }
          break;
        }

        case "chooseMarketplaceDir": {
          const picked = await vscode.window.showOpenDialog({
            canSelectFiles: true,
            canSelectFolders: true,
            canSelectMany: false,
            openLabel: "Add as marketplace",
            title: "Choose a marketplace directory or file",
          });
          if (picked?.[0]) {
            void webview.postMessage({
              type: "marketplaceDir",
              path: picked[0].fsPath,
            });
          }
          break;
        }

        case "addMarketplace": {
          const source = String(msg.source || "").trim();
          if (!source) {
            fail("A marketplace source is required.");
            return;
          }
          if (/[\u0000-\u001f]/.test(source)) {
            fail("The marketplace source contains control characters.");
            return;
          }
          if (this.addingMarketplace !== null) {
            fail("A marketplace is already being added.");
            return;
          }
          this.addingMarketplace = source;
          this.pushState();
          try {
            const result = await this.runPluginCommand(
              ["plugin", "marketplace", "add", source, "--scope", "user"],
              cwd,
            );
            this.addingMarketplace = null;
            if (result.ok) {
              const added =
                typeof result.result?.marketplace === "string" &&
                result.result.marketplace;
              this.log(`added marketplace ${source}${added ? ` (${added})` : ""}`);
              this.finishPluginOperation("operationDone", {
                kind: "marketplace",
                message: added
                  ? `Added marketplace ${added}.`
                  : `Added marketplace ${source}.`,
              });
            } else {
              const message = `Could not add marketplace ${source}: ${this.cliFailure(result)}`;
              this.log(message);
              this.finishPluginOperation("operationError", {
                kind: "marketplace",
                message,
              });
            }
          } finally {
            this.addingMarketplace = null;
            this.pushState();
          }
          break;
        }

        case "removeMarketplace": {
          const name = String(msg.name || "").trim();
          // The name becomes part of a CLI argument; marketplace names use
          // this alphabet.
          if (!/^[A-Za-z0-9._-]+$/.test(name)) {
            fail("Invalid marketplace name.");
            return;
          }
          if (
            !listMarketplacePlugins().marketplaces.some((m) => m.name === name)
          ) {
            fail(`No marketplace named ${name}.`);
            return;
          }
          if (this.removingMarketplace !== null) {
            fail("A marketplace is already being removed.");
            return;
          }
          this.removingMarketplace = name;
          this.pushState();
          let approval: string | undefined;
          try {
            approval = await vscode.window.showWarningMessage(
              `Remove marketplace ${name}?`,
              {
                modal: true,
                detail:
                  `Runs "claude plugin marketplace remove ${name}". ` +
                  "This removes the registration from every settings scope and also uninstalls every plugin installed from it, deleting their saved options, secrets and data where the CLI can. " +
                  "To use a plugin again, add the marketplace back and reinstall it.",
              },
              "Remove",
            );
          } catch (e) {
            this.removingMarketplace = null;
            throw e;
          }
          if (approval !== "Remove") {
            this.removingMarketplace = null;
            this.pushState();
            return;
          }
          try {
            const result = await this.runPluginCommand(
              ["plugin", "marketplace", "remove", name],
              cwd,
            );
            this.removingMarketplace = null;
            if (result.ok) {
              this.log(`removed marketplace ${name}`);
              const detail = this.oneLine(result.message);
              const removedMatch = detail.match(
                /also uninstalled (\d+) plugins?/i,
              );
              const removedCount = removedMatch ? Number(removedMatch[1]) : 0;
              this.finishPluginOperation("operationDone", {
                kind: "marketplace",
                message: removedCount
                  ? `Removed marketplace ${name} and uninstalled ${removedCount} plugin${removedCount === 1 ? "" : "s"} from it.`
                  : `Removed marketplace ${name}.`,
              });
            } else {
              const message = `Could not remove marketplace ${name}: ${this.cliFailure(result)}`;
              this.log(message);
              this.finishPluginOperation("operationError", {
                kind: "marketplace",
                message,
              });
            }
          } finally {
            this.removingMarketplace = null;
            this.pushState();
          }
          break;
        }

        default:
          break;
      }
    } catch (e) {
      // A throw before the direct CLI call must not leave the control locked:
      // the webview paints `updating`/`removing` from the state pushed above.
      const key = `${String(msg?.scope || "")}:${String(msg?.spec || "")}`;
      if (msg?.type === "installPlugin") {
        this.installing.delete(String(msg?.spec || ""));
        this.approving.delete(String(msg?.spec || ""));
        this.pushState();
      }
      if (msg?.type === "uninstallPlugin") {
        this.uninstalling.delete(key);
        this.pushState();
      }
      if (msg?.type === "updatePlugin") {
        this.updating.delete(key);
        this.pushState();
      }
      if (msg?.type === "addMarketplace") {
        this.addingMarketplace = null;
        this.pushState();
      }
      if (msg?.type === "removeMarketplace") {
        this.removingMarketplace = null;
        this.pushState();
      }
      fail(String(e));
    }
  }
}

/**
 * The Computer Use settings page.
 *
 * A settings surface, not a data panel. agent-desktop is the one provider the
 * page manages — a skill plus a CLI, no MCP server — and every fact it shows
 * comes from the tool itself (`agent-desktop status`/`version`, the skill on
 * disk, the override Claude Code obeys), so the page can never disagree with
 * what the agent will call. Its macOS grants belong to the app that launches
 * the CLI, and the page says so rather than implying a helper holds them.
 *
 * The page manages one provider: agent-desktop — a skill plus a CLI, no MCP
 * server — and every fact it shows comes from the tool itself
 * (`agent-desktop status`/`version`, the skill on disk, the override Claude
 * Code obeys), so the page can never disagree with what the agent will call.
 * Its macOS grants belong to the app that launches the CLI, and the page says
 * so rather than implying a helper holds them.
 *
 * Updates are checked on demand, not on a timer: the registry request only
 * runs when the page asks, so opening the page stays a local read.
 */
/** What the user should look for once the pane is open. */
function permissionPaneHint(
  pane: "accessibility" | "screen-recording" | "automation",
): string {
  const name =
    pane === "screen-recording"
      ? "Screen Recording"
      : pane === "automation"
        ? "Automation"
        : "Accessibility";
  return `Opened System Settings → Privacy & Security → ${name}. Switch on ${
    pane === "automation" ? "the app that asks" : "the app that launches the CLI (VS Code)"
  }, then press Refresh.`;
}

class ComputerUseEditor {
  private static current: ComputerUseEditor | null = null;

  private pendingAgentDesktopSkill = false;
  private busy: string | null = null;
  private flash: { text: string; tone: "ok" | "error" } | null = null;
  private disposed = false;
  private flashTimer: NodeJS.Timeout | null = null;
  /** Newest version npm reports, once the page has asked for a check. */
  private latest: { version: string; error: string } | null = null;
  /** Discards a state read that a newer one superseded. */
  private stateSeq = 0;

  static open(context: vscode.ExtensionContext): void {
    const existing = ComputerUseEditor.current;
    if (existing) {
      existing.panel.reveal();
      void existing.pushState();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      "claudeComputerUse",
      "Claude Computer Use",
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    const editor = new ComputerUseEditor(context, panel);
    ComputerUseEditor.current = editor;
    void editor.pushState();
  }

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly panel: vscode.WebviewPanel,
  ) {
    this.panel.webview.html = this.renderShell();
    this.panel.webview.onDidReceiveMessage((msg) => void this.handle(msg));
    this.panel.onDidDispose(() => {
      this.disposed = true;
      if (this.flashTimer) {
        clearTimeout(this.flashTimer);
      }
      if (ComputerUseEditor.current === this) {
        ComputerUseEditor.current = null;
      }
    });
  }

  private workspaceCwd(): string {
    return (
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
      process.env.HOME ??
      "/"
    );
  }

  private renderShell(): string {
    const nonce = nonceOf();
    const webview = this.panel.webview;
    const base = vscode.Uri.joinPath(this.context.extensionUri, "media");
    const cssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(base, "settings.css"),
    );
    const jsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(base, "computer-use.js"),
    );
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';" />
<link rel="stylesheet" href="${cssUri}" />
<title>Computer Use</title>
</head>
<body>
  <div id="app" class="page"><div class="empty">Loading…</div></div>
  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;
  }

  private async pushState(): Promise<void> {
    if (this.disposed) {
      return;
    }
    const seq = ++this.stateSeq;
    let state: AgentDesktopState;
    try {
      state = await readAgentDesktopState(this.workspaceCwd());
    } catch (e) {
      if (seq !== this.stateSeq) {
        return;
      }
      void this.panel.webview.postMessage({
        type: "stateError",
        message: (e as Error).message,
      });
      return;
    }
    if (this.disposed || seq !== this.stateSeq) {
      return;
    }
    // The installer runs in a terminal the extension cannot watch; the first
    // read that sees the files is the one that clears the notice.
    if (state.skill.present) {
      this.pendingAgentDesktopSkill = false;
    }
    void this.panel.webview.postMessage({
      type: "state",
      platform: state.platform,
      cli: state.cli,
      skill: state.skill,
      permissions: state.permissions,
      latest: this.latest,
      pending: { agentDesktopSkill: this.pendingAgentDesktopSkill },
      busy: this.busy,
      flash: this.flash,
    });
  }

  private setFlash(text: string, tone: "ok" | "error"): void {
    this.flash = { text, tone };
    this.pushState();
    if (this.flashTimer) {
      clearTimeout(this.flashTimer);
    }
    this.flashTimer = setTimeout(() => {
      this.flash = null;
      void this.pushState();
    }, 8000);
  }

  private runInTerminal(title: string, command: string): void {
    const terminal = vscode.window.createTerminal({ name: title });
    terminal.show();
    terminal.sendText(command, true);
  }

  /**
   * Open a System Settings pane directly. `vscode.env.openExternal` hands an
   * `x-apple.systempreferences:` URL to LaunchServices and macOS opens nothing
   * for it, so the request goes through `open`, which does honour the scheme.
   */
  private openSystemSettingsPane(
    pane: "accessibility" | "screen-recording" | "automation",
  ): Promise<void> {
    const url = agentDesktopPrivacyPaneUrl(pane);
    return new Promise((resolve) => {
      execFile("/usr/bin/open", [url], () => resolve());
    });
  }

  /**
   * Run agent-desktop's own guide, which draws a floating panel over System
   * Settings that names the app to add and walks the missing grants one at a
   * time. It is the tool's own answer to this problem, so it goes first; the
   * plain pane and a written explanation are only the fallback for a guide
   * that is already running, not needed, or cannot start.
   */
  private async guideToPane(
    pane: "accessibility" | "screen-recording" | "automation",
  ): Promise<void> {
    if (pane === "automation") {
      // The guide covers Accessibility and Screen Recording only.
      const approval = await vscode.window.showInformationMessage(
        "Automation is granted per app",
        {
          modal: true,
          detail:
            "macOS asks for Automation the first time VS Code controls another app, so there is no switch to flip in advance — agent-desktop's own guide does not cover it either.\n\n" +
            "The pane lists which apps VS Code may already control. If the app you want is missing there, let the agent drive it once and approve the prompt.\n\n" +
            "Automation stays unknown until then; Accessibility and Screen Recording are the grants that can be fixed here.",
        },
        "Open Settings",
      );
      if (approval === "Open Settings") {
        await this.openSystemSettingsPane(pane);
        this.setFlash(permissionPaneHint(pane), "ok");
      }
      return;
    }
    const result = await startAgentDesktopPermissionGuide();
    if (result.state === "started" || result.state === "already_running") {
      this.setFlash(
        result.state === "started"
          ? "agent-desktop's guide is open over System Settings — follow its panel, then press Refresh."
          : "agent-desktop's guide is already open — follow its panel, then press Refresh.",
        "ok",
      );
      return;
    }
    // not_needed, or the guide could not run: say what to do and open the pane.
    const name = pane === "screen-recording" ? "Screen Recording" : "Accessibility";
    const detail =
      result.state === "not_needed"
        ? `agent-desktop reports no missing grant it can walk you through, but ${name} still reads as not granted here.\n\n` +
          `System Settings opens on Privacy & Security → ${name}. Find "Visual Studio Code" in the list and switch it on, then press Refresh.`
        : `agent-desktop's guide could not start${result.error ? ` (${result.error})` : ""}.\n\n` +
          `System Settings opens on Privacy & Security → ${name}. Find "Visual Studio Code" in the list and switch it on, then press Refresh.`;
    const approval = await vscode.window.showWarningMessage(
      `Grant ${name} to VS Code?`,
      { modal: true, detail },
      "Open Settings",
    );
    if (approval !== "Open Settings") {
      return;
    }
    await this.openSystemSettingsPane(pane);
    this.setFlash(permissionPaneHint(pane), "ok");
  }

  /**
   * Turn Agent Desktop on, retiring any leftover old-provider wiring.
   *
   * The modal appears only when there is something to confirm (a retirement,
   * an install, or both); the ordinary case — the skill is already on and
   * nothing else is wired — just flips the override and says so.
   */
  private async activate(): Promise<void> {
    if (this.busy) {
      return;
    }
    this.busy = "activate";
    void this.pushState();
    try {
      const cwd = this.workspaceCwd();
      const state = await readAgentDesktopState(cwd, { detail: false });
      if (!state.cli) {
        this.setFlash(
          `Agent Desktop is not installed. Run "${AGENT_DESKTOP_INSTALL_COMMAND}" first.`,
          "error",
        );
        return;
      }
      const runInstall = !state.skill.present;
      if (runInstall) {
        const approval = await vscode.window.showWarningMessage(
          "Enable Agent Desktop?",
          {
            modal: true,
            detail:
              "Installs the agent-desktop skill by running this in a terminal — a network download that may ask which agents to install into:\n" +
              agentDesktopSkillCommand().command +
              "\n\nThe change takes effect in a new conversation.",
          },
          "Install and enable",
        );
        if (approval !== "Install and enable") {
          return;
        }
      }
      setAgentDesktopSkillEnabled(cwd, true);
      if (runInstall) {
        const { command } = agentDesktopSkillCommand();
        this.runInTerminal("Install agent-desktop skill", command);
        this.pendingAgentDesktopSkill = true;
        this.setFlash(
          "Agent Desktop switched on. Its skill is installing in a terminal — press Refresh when it finishes.",
          "ok",
        );
      } else {
        this.setFlash(
          "Agent Desktop enabled — new sessions load the agent-desktop skill.",
          "ok",
        );
      }
    } catch (e) {
      this.setFlash((e as Error).message, "error");
    } finally {
      this.busy = null;
      void this.pushState();
    }
  }

  private deactivate(): void {
    if (this.busy) {
      return;
    }
    this.busy = "deactivate";
    void this.pushState();
    try {
      this.setFlash(
        setAgentDesktopSkillEnabled(this.workspaceCwd(), false),
        "ok",
      );
    } catch (e) {
      this.setFlash((e as Error).message, "error");
    } finally {
      this.busy = null;
      void this.pushState();
    }
  }

  private async installCli(): Promise<void> {
    if (this.busy) {
      return;
    }
    const approval = await vscode.window.showWarningMessage(
      "Install Agent Desktop?",
      {
        modal: true,
        detail: `Runs this in a terminal:\n${AGENT_DESKTOP_INSTALL_COMMAND}\n\nCome back and switch it on when the installer finishes.`,
      },
      "Install",
    );
    if (approval !== "Install") {
      return;
    }
    this.runInTerminal("Install Agent Desktop", AGENT_DESKTOP_INSTALL_COMMAND);
    this.setFlash(
      "Installer started in a terminal. Press Refresh when it finishes.",
      "ok",
    );
  }

  /** Ask npm for the newest release and remember it for the row. */
  private async checkUpdate(): Promise<void> {
    if (this.busy) {
      return;
    }
    this.busy = "checkUpdate";
    void this.pushState();
    try {
      const [latest, state] = await Promise.all([
        readLatestAgentDesktopVersion(),
        readAgentDesktopState(this.workspaceCwd()),
      ]);
      if (!latest) {
        this.latest = { version: "", error: "unreachable" };
        this.setFlash(
          "Could not reach the npm registry to check for updates.",
          "error",
        );
        return;
      }
      this.latest = { version: latest, error: "" };
      const current = state.cli?.version ?? "";
      this.setFlash(
        current && isNewerVersion(latest, current)
          ? `agent-desktop ${latest} is available — Update installs it.`
          : `agent-desktop ${current || "?"} is the latest release.`,
        "ok",
      );
    } catch (e) {
      this.setFlash((e as Error).message, "error");
    } finally {
      this.busy = null;
      void this.pushState();
    }
  }

  private async updateCli(): Promise<void> {
    if (this.busy) {
      return;
    }
    const target = this.latest?.version;
    const approval = await vscode.window.showWarningMessage(
      target ? `Update Agent Desktop to ${target}?` : "Update Agent Desktop?",
      {
        modal: true,
        detail: `Runs this in a terminal:\n${AGENT_DESKTOP_UPDATE_COMMAND}\n\nThe skill is bundled with the binary, so it updates with it.`,
      },
      "Update",
    );
    if (approval !== "Update") {
      return;
    }
    this.runInTerminal("Update Agent Desktop", AGENT_DESKTOP_UPDATE_COMMAND);
    this.latest = null;
    this.setFlash(
      "Update started in a terminal. Press Refresh when it finishes.",
      "ok",
    );
  }

  private async handle(msg: any): Promise<void> {
    if (!msg || typeof msg !== "object") {
      return;
    }
    try {
      switch (msg.type) {
        case "ready":
        case "refresh":
          void this.pushState();
          break;

        case "activate":
          await this.activate();
          break;

        case "deactivate":
          this.deactivate();
          break;

        case "installCli":
          await this.installCli();
          break;

        case "checkUpdate":
          await this.checkUpdate();
          break;

        case "updateCli":
          await this.updateCli();
          break;

        case "openPrivacySettings": {
          if (process.platform !== "darwin") {
            this.setFlash(
              "Accessibility grants are macOS-only; this system asks at run time.",
              "error",
            );
            return;
          }
          const pane =
            msg.pane === "screen-recording" || msg.pane === "automation"
              ? msg.pane
              : "accessibility";
          await this.guideToPane(pane);
          break;
        }

        case "openPermissionGuide": {
          if (process.platform !== "darwin") {
            this.setFlash(
              "Accessibility grants are macOS-only; this system asks at run time.",
              "error",
            );
            return;
          }
          // The footer link is a "guide" without a terminal: open the first
          // pane that still needs a switch, or say there is nothing to do.
          const state = await readAgentDesktopState(this.workspaceCwd());
          const pane =
            state.permissions.accessibility !== true
              ? ("accessibility" as const)
              : state.permissions.screenRecording !== true
                ? ("screen-recording" as const)
                : null;
          if (!pane) {
            const answer = await vscode.window.showInformationMessage(
              "Nothing to grant",
              {
                modal: true,
                detail:
                  "Accessibility and Screen Recording are both granted to VS Code, so agent-desktop has everything the page can open for it.\n\nAutomation is asked for the first time the agent drives another app; it is not a switch in advance.",
              },
              "Open Accessibility",
            );
            if (answer === "Open Accessibility") {
              await this.openSystemSettingsPane("accessibility");
            }
            return;
          }
          await this.guideToPane(pane);
          break;
        }

        case "openDocs":
          await vscode.env.openExternal(
            vscode.Uri.parse(AGENT_DESKTOP_DOCS_URL),
          );
          break;

        default:
          break;
      }
    } catch (e) {
      this.setFlash((e as Error).message, "error");
    }
  }
}
/**
 * The Browser Use settings page.
 *
 * A sibling of the Computer Use page with the same shape — install, configure,
 * one switch — but a different subject: agent-browser is a native CLI that gives
 * the agent a browser it drives one command at a time, and it has no MCP server
 * and no OS grant to report. The facts it does have are the CLI on PATH, the
 * browser `agent-browser doctor` says it will drive, the live sessions it lists,
 * and the skill Claude Code loads.
 *
 * There is no desktop app to open: agent-browser downloads Chrome for Testing
 * on `agent-browser install`, or attaches to a running Chrome over CDP. The
 * page says so rather than offering an "Open app" button that has nothing to
 * open.
 *
 * The switch writes a `skillOverrides` entry in user settings rather than
 * touching the skill files: the directory is shared with every other agent on
 * the machine and the installer can recreate it, while the override is what
 * this session's agent actually obeys.
 */
class BrowserUseEditor {
  private static current: BrowserUseEditor | null = null;

  private busy: string | null = null;
  private flash: { text: string; tone: "ok" | "error" } | null = null;
  private disposed = false;
  private flashTimer: NodeJS.Timeout | null = null;
  /** The npm `latest` answer, remembered for the row after a Check. */
  private latest: { version: string; error: "" | "unreachable" } | null = null;
  /** The skill install was handed to a terminal this page cannot watch. */
  private pendingSkill = false;

  static open(context: vscode.ExtensionContext): void {
    const existing = BrowserUseEditor.current;
    if (existing) {
      existing.panel.reveal();
      void existing.pushState();
      return;
    }
    const panel = vscode.window.createWebviewPanel(
      "claudeBrowserUse",
      "Claude Browser Use",
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    const editor = new BrowserUseEditor(context, panel);
    BrowserUseEditor.current = editor;
    void editor.pushState();
  }

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly panel: vscode.WebviewPanel,
  ) {
    this.panel.webview.html = this.renderShell();
    this.panel.webview.onDidReceiveMessage((msg) => void this.handle(msg));
    this.panel.onDidDispose(() => {
      this.disposed = true;
      if (this.flashTimer) {
        clearTimeout(this.flashTimer);
      }
      if (BrowserUseEditor.current === this) {
        BrowserUseEditor.current = null;
      }
    });
  }

  private renderShell(): string {
    const nonce = nonceOf();
    const webview = this.panel.webview;
    const base = vscode.Uri.joinPath(this.context.extensionUri, "media");
    const cssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(base, "settings.css"),
    );
    const jsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(base, "browser-use.js"),
    );
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';" />
<link rel="stylesheet" href="${cssUri}" />
<title>Browser Use</title>
</head>
<body>
  <div id="app" class="page"><div class="empty">Loading…</div></div>
  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;
  }

  private workspaceCwd(): string {
    return (
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
      process.env.HOME ??
      "/"
    );
  }

  private runInTerminal(title: string, command: string): void {
    const terminal = vscode.window.createTerminal({ name: title });
    terminal.show();
    terminal.sendText(command, true);
  }

  private async pushState(): Promise<void> {
    if (this.disposed) {
      return;
    }
    let state: AgentBrowserState;
    try {
      state = await readAgentBrowserState(this.workspaceCwd());
    } catch (e) {
      void this.panel.webview.postMessage({
        type: "stateError",
        message: (e as Error).message,
      });
      return;
    }
    if (this.disposed) {
      return;
    }
    // The installer runs in a terminal the extension cannot watch; the first
    // read that sees the skill is the one that clears the notice.
    if (state.skill.present && state.skill.claudeLinked) {
      this.pendingSkill = false;
    }
    void this.panel.webview.postMessage({
      type: "state",
      platform: state.platform,
      cli: state.cli,
      browser: state.browser,
      sessions: state.sessions,
      skill: state.skill,
      latest: this.latest,
      pending: { skill: this.pendingSkill },
      busy: this.busy,
      flash: this.flash,
    });
  }

  private setFlash(text: string, tone: "ok" | "error"): void {
    this.flash = { text, tone };
    this.pushState();
    if (this.flashTimer) {
      clearTimeout(this.flashTimer);
    }
    this.flashTimer = setTimeout(() => {
      this.flash = null;
      void this.pushState();
    }, 8000);
  }

  private async handle(msg: any): Promise<void> {
    if (!msg || typeof msg !== "object") {
      return;
    }
    try {
      switch (msg.type) {
        case "ready":
        case "refresh":
          void this.pushState();
          break;

        case "setEnabled": {
          const enabled = msg.enabled === true;
          this.busy = enabled ? "enable" : "disable";
          void this.pushState();
          try {
            this.setFlash(
              setAgentBrowserSkillEnabled(this.workspaceCwd(), enabled),
              "ok",
            );
          } catch (e) {
            this.setFlash((e as Error).message, "error");
          } finally {
            this.busy = null;
            void this.pushState();
          }
          break;
        }

        case "installSkill": {
          const approval = await vscode.window.showWarningMessage(
            "Install the agent-browser skill?",
            {
              modal: true,
              detail:
                "Runs this in a terminal — a network download through the skills.sh installer:\n" +
                agentBrowserSkillCommand().command +
                "\n\nThe change takes effect in a new conversation.",
            },
            "Install",
          );
          if (approval !== "Install") {
            return;
          }
          const { command } = agentBrowserSkillCommand();
          this.runInTerminal("Install agent-browser skill", command);
          this.pendingSkill = true;
          this.setFlash(
            "The skill is installing in a terminal — press Refresh when it finishes.",
            "ok",
          );
          break;
        }

        case "installCli": {
          const approval = await vscode.window.showWarningMessage(
            "Install agent-browser?",
            {
              modal: true,
              detail:
                "Runs these in a terminal, then downloads Chrome for Testing (about 200 MB):\n" +
                `${AGENT_BROWSER_INSTALL_COMMAND}\n${AGENT_BROWSER_BROWSER_INSTALL_COMMAND}`,
            },
            "Install",
          );
          if (approval !== "Install") {
            return;
          }
          this.runInTerminal(
            "Install agent-browser",
            `${AGENT_BROWSER_INSTALL_COMMAND} && ${AGENT_BROWSER_BROWSER_INSTALL_COMMAND}`,
          );
          this.setFlash(
            "Installer started in a terminal. Press Refresh when it finishes.",
            "ok",
          );
          break;
        }

        case "checkCli": {
          this.busy = "check";
          void this.pushState();
          try {
            this.setFlash(await checkAgentBrowserCli(), "ok");
          } catch (e) {
            this.setFlash((e as Error).message, "error");
          } finally {
            this.busy = null;
            void this.pushState();
          }
          break;
        }

        case "checkUpdate": {
          this.busy = "checkUpdate";
          void this.pushState();
          try {
            const latest = await readLatestAgentBrowserVersion();
            this.latest = latest
              ? { version: latest, error: "" }
              : { version: "", error: "unreachable" };
            const current = await readAgentBrowserState(this.workspaceCwd(), {
              detail: false,
            });
            const versionNow = current.cli?.version ?? "";
            this.setFlash(
              latest && versionNow && isNewerVersion(latest, versionNow)
                ? `agent-browser ${latest} is available — Update installs it.`
                : latest
                  ? `agent-browser ${versionNow || "?"} is the latest release.`
                  : "Could not reach the npm registry to check for updates.",
              latest ? "ok" : "error",
            );
          } catch (e) {
            this.setFlash((e as Error).message, "error");
          } finally {
            this.busy = null;
            void this.pushState();
          }
          break;
        }

        case "updateCli": {
          const target = this.latest?.version;
          const approval = await vscode.window.showWarningMessage(
            target
              ? `Update agent-browser to ${target}?`
              : "Update agent-browser?",
            {
              modal: true,
              detail:
                "Runs this in a terminal:\n" + AGENT_BROWSER_UPDATE_COMMAND,
            },
            "Update",
          );
          if (approval !== "Update") {
            return;
          }
          this.runInTerminal("Update agent-browser", AGENT_BROWSER_UPDATE_COMMAND);
          this.latest = null;
          this.setFlash(
            "Update started in a terminal. Press Refresh when it finishes.",
            "ok",
          );
          break;
        }

        case "installBrowser": {
          const bin = findAgentBrowserCli();
          if (!bin) {
            this.setFlash("agent-browser is not on PATH.", "error");
            break;
          }
          const quoted = `'${bin.replace(/'/g, `'\\''`)}'`;
          const approval = await vscode.window.showWarningMessage(
            "Download a browser for agent-browser?",
            {
              modal: true,
              detail:
                `Runs ${quoted} install in a terminal — it downloads Chrome for Testing (about 200 MB). A system Chrome is also used when one is already installed.`,
            },
            "Download",
          );
          if (approval !== "Download") {
            return;
          }
          this.runInTerminal("agent-browser install", `${quoted} install`);
          this.setFlash(
            "Download started in a terminal. Press Refresh when it finishes.",
            "ok",
          );
          break;
        }

        case "openDocs":
          await vscode.env.openExternal(
            vscode.Uri.parse(AGENT_BROWSER_DOCS_URL),
          );
          break;

        case "openSessionTerminal": {
          // A session is a daemon, not a window: the page can stop one but
          // has nothing to open for it. Say where the sessions live instead.
          this.setFlash(
            "Sessions live behind the CLI's daemon; run agent-browser session list in a terminal.",
            "ok",
          );
          break;
        }

        default:
          break;
      }
    } catch (e) {
      this.setFlash((e as Error).message, "error");
    }
  }
}

/**
 * The Customize activity-bar launcher.
 *
 * VS Code always renders a view when its container icon is clicked, and there
 * is no stable API for an activity-bar icon that directly opens an editor. So
 * this view is deliberately a launcher, not a third data panel: clicking the
 * icon only shows the three buttons, and choosing one opens the configuration
 * editor as a real editor tab. It deliberately does NOT open the editor on its
 * own — an activity-bar click that unexpectedly spawns an editor window feels
 * disconnected from the sidebar it was clicked in.
 */
class CustomizeLauncherProvider implements vscode.WebviewViewProvider {
  private static current: CustomizeLauncherProvider | null = null;

  private view: vscode.WebviewView | null = null;

  constructor(private readonly context: vscode.ExtensionContext) {}

  /**
   * Repaint the Plugins badge after a plugin operation changed the answer.
   *
   * The launcher and the plugin editor are separate panels; the editor calls
   * this when an install, update or uninstall finishes so the count does not
   * wait for the view to be hidden and shown again.
   */
  static refreshBadge(): void {
    CustomizeLauncherProvider.current?.refresh();
  }

  private refresh(): void {
    if (!this.view) {
      return;
    }
    void this.view.webview.postMessage({
      type: "updates",
      count: this.updateCount(),
    });
  }

  /**
   * Installed plugins with a newer marketplace version.
   *
   * The editor's default scope is used (Local with a folder, User without),
   * so the badge counts what the editor would list for this workspace.
   */
  private updateCount(): number {
    const cwd =
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
      process.env.HOME ??
      "/";
    const scope: PluginSettingsScope = vscode.workspace.workspaceFolders?.length
      ? "local"
      : "user";
    try {
      return listPlugins(cwd, scope).installed.filter((p) => p.updateTo).length;
    } catch {
      // A broken marketplace manifest must not take the launcher down.
      return 0;
    }
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    CustomizeLauncherProvider.current = this;
    view.onDidDispose(() => {
      if (CustomizeLauncherProvider.current === this) {
        CustomizeLauncherProvider.current = null;
      }
      if (this.view === view) {
        this.view = null;
      }
    });
    view.webview.options = { enableScripts: true };
    view.webview.html = this.renderShell(view.webview, this.updateCount());
    // A view is resolved once; recompute whenever it is revealed again, so an
    // update detected by the editor (or by the CLI) shows up on return.
    view.onDidChangeVisibility(() => {
      if (view.visible) {
        this.refresh();
      }
    });
    view.webview.onDidReceiveMessage((msg) => {
      if (msg?.type !== "open") {
        return;
      }
      // Plugins is its own editor panel with Plugins/Marketplace tabs;
      // Computer Use is a settings page for an external driver rather than a
      // Claude Code config file; the other five share the configuration
      // editor.
      if (msg.mode === "plugins") {
        PluginEditor.open(this.context);
        return;
      }
      if (msg.mode === "computer-use") {
        ComputerUseEditor.open(this.context);
        return;
      }
      if (msg.mode === "browser-use") {
        BrowserUseEditor.open(this.context);
        return;
      }
      ConfigEditor.open(this.context, configModeOf(msg.mode));
    });
  }

  private renderShell(webview: vscode.Webview, updateCount: number): string {
    const nonce = nonceOf();
    const cssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "customize.css"),
    );
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';" />
<link rel="stylesheet" href="${cssUri}" />
<title>Claude Cockpit: Customize</title>
</head>
<body>
  <div class="launcher">
    <h1>Customize</h1>
    <p>Choose what to configure. The editor opens in its own tab.</p>
    <div class="items">
      <button class="item" data-mode="agents">
        <span class="item-title">Subagents</span>
        <span class="item-desc">Subagents, their models, tools and prompts</span>
      </button>
      <button class="item" data-mode="skills">
        <span class="item-title">Skills</span>
        <span class="item-desc">Enable, disable and change how skills are listed</span>
      </button>
      <button class="item" data-mode="mcp">
        <span class="item-title">MCP servers</span>
        <span class="item-desc">User, project and local MCP servers</span>
      </button>
      <button class="item" data-mode="hooks">
        <span class="item-title">Hooks</span>
        <span class="item-desc">Commands, HTTP calls, MCP tools and prompts run on lifecycle events</span>
      </button>
      <button class="item" data-mode="commands">
        <span class="item-title">Commands</span>
        <span class="item-desc">Custom slash commands and their prompts</span>
      </button>
      <button class="item" data-mode="plugins">
        <span class="item-badge" id="plugins-badge" data-count="${updateCount}"${updateCount > 0 ? "" : " hidden"}></span>
        <span class="item-title">Plugins</span>
        <span class="item-desc">Installed plugins and marketplace catalogues</span>
      </button>
      <button class="item" data-mode="computer-use">
        <span class="item-title">Computer Use</span>
        <span class="item-desc">Let an agent drive desktop apps in the background with agent-desktop</span>
      </button>
      <button class="item" data-mode="browser-use">
        <span class="item-title">Browser Use</span>
        <span class="item-desc">Let an agent drive a browser with agent-browser</span>
      </button>
    </div>
    <p class="hint">Closing the editor leaves this launcher here.</p>
  </div>
  <script nonce="${nonce}">
    (function () {
      var api = acquireVsCodeApi();
      var buttons = document.querySelectorAll("[data-mode]");
      for (var i = 0; i < buttons.length; i++) {
        buttons[i].addEventListener("click", function () {
          api.postMessage({ type: "open", mode: this.getAttribute("data-mode") });
        });
      }
      var badge = document.getElementById("plugins-badge");
      function setUpdateBadge(value) {
        var count = Number(value) || 0;
        if (count > 0) {
          badge.textContent = String(count);
          badge.setAttribute(
            "aria-label",
            count === 1 ? "1 update available" : count + " updates available",
          );
          badge.title =
            count === 1
              ? "1 installed plugin has a newer version in its marketplace"
              : count +
                " installed plugins have a newer version in their marketplace";
          badge.hidden = false;
        } else {
          badge.textContent = "";
          badge.removeAttribute("aria-label");
          badge.removeAttribute("title");
          badge.hidden = true;
        }
      }
      window.addEventListener("message", function (event) {
        if (event.data && event.data.type === "updates") {
          setUpdateBadge(event.data.count);
        }
      });
      setUpdateBadge(badge.getAttribute("data-count"));
    })();
  </script>
</body>
</html>`;
  }
}

/**
 * An editor panel showing one workflow agent's transcript.
 *
 * Why an editor and not the sidebar: a run's agents do work worth reading in
 * full — the prompt it was handed, every tool call it made, the structured
 * result it returned. Squeezed into a 280px sidebar that is unreadable, and
 * opening the raw `.jsonl` is worse (thousands of lines of JSON, most of it
 * repeated prompt).
 *
 * The panel is LIVE: a reader polls the file once a second and the webview
 * only hears about what changed, so a running agent is followed as it works —
 * sticky to the bottom until the reader scrolls away, then a "N new messages"
 * pill. The renderer is hand-written DOM (media/agent.js): tool calls are
 * cards with their result folded inside, thinking blocks fold, paths open in
 * the editor.
 */
interface TranscriptPanelOptions {
  /** Fallback tab title until the meta file's description is known. */
  title: string;
  agentId: string;
  subagentType?: string;
  run?: { runId: string; name: string; status: string };
  /** Directory holding `agent-<id>.meta.json`, for label/phase. */
  metaDir: string | null;
}

/** The header state the webview renders; identical on transcript and patch. */
interface TranscriptMetaPayload {
  agentId: string;
  label?: string;
  phase?: string;
  subagentType?: string;
  run?: { runId: string; name: string; status: string };
  running: boolean;
  startedAt?: number;
  endedAt?: number;
  toolCounts: { name: string; count: number }[];
}

interface LiveTranscript {
  key: string;
  panel: vscode.WebviewPanel;
  opts: TranscriptPanelOptions;
  /** Null when there was no file to read at all; the panel shows why. */
  reader: AgentTranscriptReader | null;
  label?: string;
  phase?: string;
  timer: ReturnType<typeof setInterval> | null;
  /** The blocks last sent, for the prefix diff. */
  lastBlocks: TranscriptBlock[];
  lastMetaSig: string;
  disposed: boolean;
}

/**
 * Fingerprint of one block's visible content — key equality alone would miss
 * a streaming message growing in place, full equality would stringify every
 * poll. Length-based: content that changes without changing length does not
 * happen in practice.
 */
function blockFingerprint(b: TranscriptBlock): string {
  switch (b.kind) {
    case "text":
    case "thinking":
    case "note":
      return String(b.text.length);
    case "tool":
      return `${b.summary.length}:${b.result?.length ?? -1}:${b.status}:${b.resultLines ?? 0}:${
        b.diff ? b.diff.added + "/" + b.diff.removed : ""
      }`;
  }
}

/** How much of two block lists is identical, for the patch's splice point. */
function commonPrefixLen(a: TranscriptBlock[], b: TranscriptBlock[]): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (
    i < n &&
    a[i].key === b[i].key &&
    a[i].kind === b[i].kind &&
    blockFingerprint(a[i]) === blockFingerprint(b[i])
  ) {
    i++;
  }
  return i;
}

function metaOf(model: AgentTranscript, opts: TranscriptPanelOptions): TranscriptMetaPayload {
  return {
    agentId: model.agentId,
    label: model.label,
    phase: model.phase,
    subagentType: opts.subagentType,
    run: opts.run,
    running: model.running,
    startedAt: model.startedAt,
    endedAt: model.endedAt,
    toolCounts: model.toolCounts,
  };
}

/** Open a path a transcript block names. Absolute and existing, or nothing. */
async function openTranscriptFile(p: string): Promise<void> {
  if (!p || !path.isAbsolute(p) || !fs.existsSync(p)) {
    return;
  }
  await openFileInEditor(p);
}

/**
 * Open a link the markdown renderer routed here. Web URLs only: a relative
 * href would resolve against the webview's own scheme and mean nothing.
 */
async function openTranscriptUrl(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) {
    return;
  }
  await vscode.env.openExternal(vscode.Uri.parse(url));
}

class AgentTranscriptPanel {
  private static openPanels = new Map<string, vscode.WebviewPanel>();
  /** Live state per panel: the reader, the poll timer, what was last sent. */
  private static live = new Map<string, LiveTranscript>();

  /** One workflow agent's transcript. */
  static open(
    context: vscode.ExtensionContext,
    run: WorkflowRun,
    agentId: string,
  ): void {
    const file = run.transcriptDir
      ? path.join(run.transcriptDir, `agent-${agentId}.jsonl`)
      : null;
    AgentTranscriptPanel.start(context, `agent:${run.runId}/${agentId}`, file, {
      title: `subagent ${agentId.slice(0, 8)}`,
      agentId,
      run: { runId: run.runId, name: run.name, status: run.status },
      metaDir: run.transcriptDir ?? null,
    });
  }

  /**
   * One Task subagent's transcript — the same live panel a workflow agent
   * gets. The file layout is identical (`agent-<id>.jsonl` beside an optional
   * `.meta.json`); only the header names the agent type instead of a workflow.
   */
  static openSubagent(
    context: vscode.ExtensionContext,
    sub: SubagentInfo,
    transcriptDir: string,
  ): void {
    const file = path.join(transcriptDir, `agent-${sub.agentId}.jsonl`);
    AgentTranscriptPanel.start(context, `subagent:${transcriptDir}/${sub.agentId}`, file, {
      title: sub.description || `subagent ${sub.agentId.slice(0, 8)}`,
      agentId: sub.agentId,
      subagentType: sub.agentType,
      metaDir: transcriptDir,
    });
  }

  /**
   * Create the panel and keep it live.
   *
   * A 1s poll costs one statSync and, while the agent works, the appended
   * bytes; the webview only hears about what changed (the prefix diff), so a
   * live transcript appends DOM instead of re-rendering. Clicking a row
   * repeatedly reveals the existing panel rather than stacking tabs.
   */
  private static start(
    context: vscode.ExtensionContext,
    key: string,
    file: string | null,
    opts: TranscriptPanelOptions,
  ): void {
    const existing = AgentTranscriptPanel.openPanels.get(key);
    if (existing) {
      existing.reveal();
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      "claudeAgentTranscript",
      opts.title,
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    const meta = file ? readTranscriptMeta(path.dirname(file), opts.agentId) : {};
    const live: LiveTranscript = {
      key,
      panel,
      opts,
      reader: file ? new AgentTranscriptReader(file) : null,
      label: meta.label,
      phase: meta.phase,
      timer: null,
      lastBlocks: [],
      lastMetaSig: "",
      disposed: false,
    };
    AgentTranscriptPanel.openPanels.set(key, panel);
    AgentTranscriptPanel.live.set(key, live);
    panel.onDidDispose(() => {
      live.disposed = true;
      if (live.timer) {
        clearInterval(live.timer);
      }
      AgentTranscriptPanel.openPanels.delete(key);
      AgentTranscriptPanel.live.delete(key);
    });

    const nonce = nonceOf();
    const media = vscode.Uri.joinPath(context.extensionUri, "media");
    // Shared theme variables, so a transcript opened from the sidebar uses the
    // same colours as the panel it came from.
    const sharedUri = panel.webview.asWebviewUri(vscode.Uri.joinPath(media, "shared.css"));
    const cssUri = panel.webview.asWebviewUri(vscode.Uri.joinPath(media, "agent.css"));
    const jsUri = panel.webview.asWebviewUri(vscode.Uri.joinPath(media, "agent.js"));
    panel.webview.html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src ${panel.webview.cspSource}; script-src 'nonce-${nonce}';" />
<link rel="stylesheet" href="${sharedUri}" />
<link rel="stylesheet" href="${cssUri}" />
<title>${escapeHtml(opts.title)}</title>
</head>
<body>
  <div id="app" class="app"><div class="empty">Loading…</div></div>
  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;

    // Post now and again on the webview's `ready`: the script loads from a
    // separate file, so a single immediate postMessage can arrive before its
    // listener is attached (the same race ConfigEditor guards against).
    panel.webview.onDidReceiveMessage((msg: { type?: string; path?: string; url?: string }) => {
      if (msg?.type === "ready") {
        AgentTranscriptPanel.postCurrent(live);
      } else if (msg?.type === "openFile" && typeof msg.path === "string") {
        void openTranscriptFile(msg.path);
      } else if (msg?.type === "openUrl" && typeof msg.url === "string") {
        void openTranscriptUrl(msg.url);
      }
    });
    AgentTranscriptPanel.postCurrent(live);
    live.timer = setInterval(() => AgentTranscriptPanel.poll(live), 1000);
  }

  private static buildModel(live: LiveTranscript): AgentTranscript | null {
    if (!live.reader) {
      return null;
    }
    return buildAgentTranscript(live.reader, {
      agentId: live.opts.agentId,
      label: live.label,
      phase: live.phase,
    });
  }

  /** Full (re)send: the webview clears and renders everything. */
  private static postCurrent(live: LiveTranscript): void {
    if (live.disposed) {
      return;
    }
    if (!live.reader) {
      void live.panel.webview.postMessage({
        type: "transcript",
        meta: metaOf(
          {
            agentId: live.opts.agentId,
            running: false,
            blocks: [],
            toolCounts: [],
          },
          live.opts,
        ),
        blocks: [],
        error: "no transcript file was found for this agent",
      } satisfies TranscriptMessage);
      return;
    }
    const model = AgentTranscriptPanel.buildModel(live);
    if (!model) {
      return;
    }
    if (model.label && live.panel.title !== model.label) {
      live.panel.title = model.label;
    }
    void live.panel.webview.postMessage({
      type: "transcript",
      meta: metaOf(model, live.opts),
      blocks: model.blocks,
    } satisfies TranscriptMessage);
    live.lastBlocks = model.blocks;
    live.lastMetaSig = JSON.stringify(metaOf(model, live.opts));
  }

  /**
   * One poll: read what appeared, rebuild, and send only the delta. A quiet
   * transcript posts nothing at all.
   */
  private static poll(live: LiveTranscript): void {
    if (live.disposed || !live.reader) {
      return;
    }
    live.reader.read();
    const model = AgentTranscriptPanel.buildModel(live);
    if (!model) {
      return;
    }
    const meta = metaOf(model, live.opts);
    const sig = JSON.stringify(meta);
    const from = commonPrefixLen(live.lastBlocks, model.blocks);
    if (from === live.lastBlocks.length && from === model.blocks.length && sig === live.lastMetaSig) {
      return; // nothing changed
    }
    if (model.label && live.panel.title !== model.label) {
      live.panel.title = model.label;
    }
    void live.panel.webview.postMessage({
      type: "patch",
      meta,
      from,
      blocks: model.blocks.slice(from),
    } satisfies TranscriptMessage);
    live.lastBlocks = model.blocks;
    live.lastMetaSig = sig;
  }
}

/** Either message the transcript panel understands. */
type TranscriptMessage =
  | { type: "transcript"; meta: TranscriptMetaPayload; blocks: TranscriptBlock[]; error?: string }
  | { type: "patch"; meta: TranscriptMetaPayload; from: number; blocks: TranscriptBlock[] };

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;",
  );
}


export function deactivate(): void {
  // The panel's tracker listener outlives the webview, so it is not covered by
  // the view's own onDidDispose when the extension itself goes away.
  panelProvider?.dispose();
  panelProvider = null;
  TokenUsagePanel.disposeCurrent();
  tokenUsageStatusBar?.dispose();
  tokenUsageStatusBar = null;
  tokenUsageService?.dispose();
  tokenUsageService = null;
}

/**
 * Actions the panel's sections trigger (opening a plan, a memory file or a
 * task-output file, and the Workflow/Background ones). Module-level so they
 * take whatever state they need as arguments rather than reading `this`.
 */

/**
 * Open a plan, memory or task-output file in an editor tab.
 *
 * No `viewColumn` is given on purpose: these files live outside the workspace
 * (`~/.claude/plans`, `~/.claude/tasks`), and the user's
 * `window.openFilesInNewWindow` setting decides whether a loose file opens in
 * a new window. The panel must survive that focus/window change on its own
 * (sticky session + tracker stale-value fallback), not fight the user's window
 * preference.
 */
async function openFileInEditor(p: string): Promise<void> {
  if (!p) {
    return;
  }
  try {
    const doc = await vscode.workspace.openTextDocument(p);
    await vscode.window.showTextDocument(doc, { preview: true });
  } catch (e) {
    logToChannel(`could not open ${p}: ${String(e)}`);
    vscode.window.showErrorMessage(`Could not open ${p}`);
  }
}

/**
 * Reveal a file in the OS file manager, from the memory rows' context menu.
 *
 * VS Code's own `revealFileInOS` command picks the right surface per platform
 * (Finder on macOS, Explorer on Windows, the desktop's file manager on Linux)
 * and selects the file, so there is no per-OS shell-out here. Only the menu
 * label differs, and that lives in the webview next to the menu itself.
 */
async function revealFileInFileManager(p: string): Promise<void> {
  if (!p) {
    return;
  }
  try {
    await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(p));
  } catch (e) {
    logToChannel(`could not reveal ${p}: ${String(e)}`);
    vscode.window.showErrorMessage(`Could not reveal ${p}`);
  }
}

/**
 * Open one workflow agent's transcript in an editor panel.
 *
 * An agent's work does not fit a 280px sidebar: the prompt, every tool call
 * and the final structured result need room to be readable, so it gets a real
 * editor (a plain text document would be unreadable JSONL).
 *
 * `run` comes from the last rendered snapshot, never from the webview: the
 * webview must not be able to choose which file is read.
 */
function openAgentTranscriptPanel(
  context: vscode.ExtensionContext,
  run: WorkflowRun | undefined,
  agentId: string,
): void {
  if (!run || !agentId) {
    return;
  }
  AgentTranscriptPanel.open(context, run, agentId);
}

/**
 * Force-stop a running background shell task.
 *
 * Best-effort and OS-level: there is no supported API to stop another
 * launcher's task (the CLI's stop_task needs its own stdio channel), so this
 * re-resolves the command to a live process group and kills that, always
 * behind a confirmation naming the pid and command.
 *
 * `task` is resolved from the LAST RENDERED snapshot by the caller: a focus
 * change between render and click must not make us look the task up in another
 * session's process tree. The process tree itself is read fresh below so the
 * kill targets what is alive right now.
 */
async function killBackgroundTask(
  task: BackgroundTask | undefined,
  sessionId: string | undefined,
  cwd: string,
  onDone: () => void,
): Promise<void> {
  if (!canMatchProcesses()) {
    vscode.window.showWarningMessage("Stopping tasks is supported on macOS/Linux only.");
    return;
  }
  if (!task || task.status !== "running") {
    vscode.window.showInformationMessage("That task is no longer running.");
    onDone();
    return;
  }
  const rec = sessionsForCwd(cwd).find((s) => s.sessionId === sessionId);
  if (!rec?.pid) {
    vscode.window.showWarningMessage("The session process is gone; cannot resolve the task to kill.");
    return;
  }
  // Fresh tree, bypassing the short-lived cache, so we never kill a stale group.
  const tree = processTree(rec.pid);
  const match = matchBackgroundProcess(rec.pid, task.command, tree);
  if (!match) {
    vscode.window.showWarningMessage(
      "Could not identify a unique live process for this command, so it was not stopped. It may already have finished.",
    );
    onDone();
    return;
  }
  const confirm = await vscode.window.showWarningMessage(
    `Stop background process (leader pid ${match.pid})?`,
    {
      modal: true,
      detail:
        `Process group ${match.pgid} under session ${sessionId?.slice(0, 8)}.\n` +
        `Command:\n${task.command.slice(0, 600)}`,
    },
    "Stop",
  );
  if (confirm !== "Stop") {
    return;
  }
  const result = await killProcessGroup(match.pgid);
  logToChannel(`kill ${task.taskId ?? task.useId} pgid ${match.pgid}: ${result.detail}`);
  if (result.ok) {
    vscode.window.showInformationMessage(`Background task stopped (${result.detail}).`);
  } else {
    vscode.window.showErrorMessage(`Could not stop the task: ${result.detail}`);
  }
  onDone();
}

class PanelViewProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | null = null;
  private tracker: TabTracker;
  private timer: NodeJS.Timeout | null = null;
  private fileWatcher: vscode.FileSystemWatcher | null = null;
  /**
   * The tracker listener is attached per resolved view, so it is replaced on
   * every resolve and kept here to dispose the previous one.
   */
  private trackerListener: vscode.Disposable | null = null;

  /** Session the user pinned manually; suppresses auto-following. */
  private pinnedSessionId: string | null = null;
  /** Label the user picked from, so the header can show a real name. */
  private pinnedTitle: string | undefined;
  /** Current session being displayed. */
  private current: SessionInfo | null = null;
  private state: ParseState | null = null;
  private lastSnapshot: PanelSnapshot | null = null;
  /**
   * Incremental reader for the Workflow/Background signals only. Kept separate
   * from `state` (which folds the same transcript into usage metrics) because
   * the two want different things out of it and resetting one must not reset
   * the other.
   */
  private sigParser: IncrementalTranscript | null = null;
  private sigPath: string | null = null;
  /** Cached process tree for the stop-button matcher, to avoid a ps scan per tick. */
  private processTree: ReturnType<typeof processTree> = [];
  private processTreePid: number | undefined;
  private processTreeAt = 0;
  private refreshInFlight = false;
  /** Set when a refresh is requested while one is already running. */
  private refreshQueued = false;
  private lastReason = "";
  /** Last session rendered; kept while focus is on a non-Claude tab. */
  private stickySessionId: string | null = null;
  private stickyTitle: string | undefined;
  /** Incremental reader for the session's subagent transcripts. */
  private subagents = new SubagentUsageReader();
  /**
   * agentType -> configured model from its definition, cached per cwd.
   *
   * Definitions are small files that change rarely, while the panel refreshes
   * once a second; a 30-second cache keeps that off the refresh path.
   */
  private agentModelCache = new Map<
    string,
    { at: number; map: Map<string, string> }
  >();
  /** User/fetched price table for third-party models. */
  private readonly pricing: PricingSource;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly log: (m: string) => void,
  ) {
    this.tracker = new TabTracker(log);
    this.pricing = new PricingSource(context, log);
  }

  /**
   * The tab tracker, for a second view that must resolve the same session.
   *
   * The tracker is safe to share: it only reads, it caches its workspace-db
   * listing, and its change event is multicast. What must not happen is two
   * trackers polling the same state databases on two timers.
   */
  /**
   * The price table, for the machine-wide token-history scanner. Both read the
   * same overrides and share one cache, so sharing the source also avoids a
   * second fetch of the public model list.
   */
  pricingForShare(): PricingSource {
    return this.pricing;
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _ctx: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, "media"),
      ],
    };
    webviewView.webview.html = this.renderShell(webviewView.webview);

    webviewView.webview.onDidReceiveMessage((msg) => {
      if (msg?.type === "ready") {
        this.handshakeReceived = true;
        this.stopHandshakeWatchdog();
        // Paint instantly so a hidden-then-recreated webview does not wait for
        // a full rebuild; refresh() corrects the data right after.
        if (this.lastSnapshot) {
          this.post({ type: "snapshot", payload: this.lastSnapshot });
        }
        void this.refresh();
        this.startTimer();
      } else if (msg?.type === "pickSession") {
        void this.pickSession();
      } else if (msg?.type === "refresh") {
        void this.refresh();
      } else if (msg?.type === "openFile") {
        void openFileInEditor(String(msg.path || ""));
      } else if (msg?.type === "revealFile") {
        void revealFileInFileManager(String(msg.path || ""));
      } else if (msg?.type === "openAgent") {
        this.openAgentTranscript(String(msg.runId || ""), String(msg.agentId || ""));
      } else if (msg?.type === "openSubagent") {
        this.openSubagentTranscript(String(msg.agentId || ""));
      } else if (msg?.type === "killTask") {
        void this.killTask(String(msg.taskId || ""), String(msg.useId || ""));
      } else if (msg?.type === "deleteMemory") {
        void this.deleteMemoryFile(String(msg.path || ""));
      }
    });

    // The webview's `ready` handshake is what starts the refresh timer. If it
    // never arrives the panel would sit on "Waiting for Claude Code…" forever
    // with no diagnostic, which is exactly how this shipped. Start the timer
    // anyway after a grace period so the panel is never permanently blank.
    this.startHandshakeWatchdog();

    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) {
        void this.refresh();
      }
    });

    webviewView.onDidDispose(() => {
      this.stopTimer();
      this.stopHandshakeWatchdog();
      this.fileWatcher?.dispose();
      this.fileWatcher = null;
      this.trackerListener?.dispose();
      this.trackerListener = null;
      this.view = null;
    });

    this.tracker.start();
    context_subscribe(this.context, this.tracker);
    // The tracker is shared and long-lived, so its listener outlives this
    // webview. Recreating the view (hide/show, move, reload) resolves again;
    // without dropping the previous listener each recreation would stack
    // another refresh per tab change.
    this.trackerListener?.dispose();
    this.trackerListener = this.tracker.onDidChange(() => {
      // A pinned session keeps following its own transcript (the file watcher
      // handles that), but we still refresh so its status and numbers update.
      void this.refresh();
    });
  }

  /** Release the tracker listener; called on deactivate via subscriptions. */
  dispose(): void {
    this.trackerListener?.dispose();
    this.trackerListener = null;
    this.stopTimer();
    this.stopHandshakeWatchdog();
    this.fileWatcher?.dispose();
    this.fileWatcher = null;
  }

  /** Force a refresh now. */
  async refresh(): Promise<void> {
    // A refresh already running cannot be cancelled, but its result would be
    // stale the moment it lands: a tab switch or a transcript write arrived
    // while it was working. Dropping the request (the old behaviour) meant the
    // panel showed the previous session until the next timer tick — up to five
    // seconds when idle, which is exactly the "switching is very slow" symptom.
    // Queue one follow-up run instead, so a burst of events costs one extra pass.
    if (this.refreshInFlight) {
      this.refreshQueued = true;
      return;
    }
    this.refreshInFlight = true;
    try {
      do {
        this.refreshQueued = false;
        const snapshot = await this.buildSnapshot();
        if (snapshot) {
          this.lastSnapshot = snapshot;
          this.post({ type: "snapshot", payload: snapshot });
        }
      } while (this.refreshQueued);
    } catch (e) {
      // A single failed rebuild (e.g. a locked sqlite db during a window
      // switch) must not wipe a populated panel to an error box; the next tick
      // rebuilds. Surface the error only when there is no prior content to hold.
      this.log(`refresh failed: ${String(e)}`);
      if (!this.lastSnapshot?.session) {
        this.post({ type: "error", message: String(e) });
      }
    } finally {
      this.refreshInFlight = false;
    }
  }

  /** Let the user choose a session explicitly; pins it until cleared. */
  async pickSession(): Promise<void> {
    const cwd =
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
      process.env.HOME ??
      "/";
    const tabs: PanelTabEntry[] = (await this.tracker.resolveActiveSession())
      .knownTabs;
    const live = sessionsForCwd(cwd);

    // The picker's labels are for a human, in the same order as the header:
    // a real tab title (the user may have renamed the session), else the
    // CLI's generated title from the transcript — which names even a fresh
    // tab that still reads "Claude Code" — else a name the user chose. The
    // live record's `name` is a derived slug and only stands in when nothing
    // better exists, so no choice in the list reads as an identifier.
    const titleOf = (sessionId: string): string | null => {
      const tab = tabs.find((t) => t.sessionId === sessionId)?.title;
      if (tab && tab !== "Claude Code") {
        return tab;
      }
      const rec = live.find((s) => s.sessionId === sessionId);
      // The record's cwd, not the workspace's: a live session may belong to
      // another project, and its transcript is under that project's dir.
      const own = transcriptTitle(sessionId, rec?.cwd ?? cwd);
      if (own) {
        return own;
      }
      return rec?.name && rec.nameSource !== "derived" ? rec.name : null;
    };

    const items: Array<vscode.QuickPickItem & { sessionId: string }> = [];
    const seen = new Set<string>();
    for (const t of tabs) {
      if (seen.has(t.sessionId)) {
        continue;
      }
      seen.add(t.sessionId);
      items.push({
        label: titleOf(t.sessionId) ?? t.sessionId.slice(0, 8),
        description: "open tab",
        sessionId: t.sessionId,
      });
    }
    for (const s of live) {
      if (seen.has(s.sessionId)) {
        continue;
      }
      seen.add(s.sessionId);
      items.push({
        label: `${titleOf(s.sessionId) ?? s.sessionId.slice(0, 8)} (${s.status})`,
        description: `${s.status} · ${path.basename(s.cwd)}`,
        sessionId: s.sessionId,
      });
    }

    if (!items.length) {
      vscode.window.showInformationMessage("No Claude Code sessions found.");
      return;
    }

    items.push({ label: "Follow active tab again", description: "", sessionId: "" });

    const pick = await vscode.window.showQuickPick(items, {
      title: "Claude Cockpit: select session",
      placeHolder: "Choose a session to monitor",
    });
    if (!pick) {
      return;
    }
    if (pick.sessionId === "") {
      this.pinnedSessionId = null;
      this.pinnedTitle = undefined;
      this.pinnedCwd = undefined;
      this.log("unpinned; following active tab");
    } else {
      this.pinnedSessionId = pick.sessionId;
      // The label carries the picker's own decoration ("(busy)", a status
      // description); the header should show the bare name it resolved to.
      this.pinnedTitle = titleOf(pick.sessionId) ?? undefined;
      this.log(`pinned to ${pick.sessionId}`);
      // A pinned session may live under a different cwd than the workspace.
      const rec = live.find((s) => s.sessionId === pick.sessionId);
      this.pinnedCwd = rec?.cwd;
    }
    await this.refresh();
  }

  private pinnedCwd: string | undefined;

  /** Open one workflow agent's transcript, resolved from the rendered snapshot. */
  private openAgentTranscript(runId: string, agentId: string): void {
    if (!runId || !agentId) {
      return;
    }
    openAgentTranscriptPanel(
      this.context,
      this.lastSnapshot?.workflows?.find((w) => w.runId === runId),
      agentId,
    );
  }

  /**
   * Open one Task subagent's transcript from the Subagents section.
   *
   * The subagent and its transcript directory are resolved from the LAST
   * RENDERED snapshot, like every other click: a refresh between render and
   * click must not open a different agent than the row on screen. The
   * directory rule mirrors SubagentUsageReader's — sibling of the main
   * transcript, `<sessionId>/subagents/` — so the panel reads exactly the
   * file the row's figures came from.
   */
  private openSubagentTranscript(agentId: string): void {
    const session = this.lastSnapshot?.session ?? null;
    const sub = this.lastSnapshot?.subagents?.find((s) => s.agentId === agentId);
    if (!session?.sessionId || !session.transcriptPath || !sub) {
      return;
    }
    const dir = path.join(path.dirname(session.transcriptPath), session.sessionId, "subagents");
    AgentTranscriptPanel.openSubagent(this.context, sub, dir);
  }

  /**
   * Delete a memory file, from the rows' context menu.
   *
   * The modal is the only confirmation: a webview cannot show
   * `window.confirm` (VS Code's iframe sandbox omits allow-modals), so asking
   * there would look like a dead menu item. The target must also be a path the
   * last snapshot listed — the webview never gets to name an arbitrary file
   * (the same contract killTask uses to resolve tasks). The delete itself
   * moves the file to the OS trash, so an accidental yes is recoverable; a
   * trash that is unavailable (some Linux setups) is reported, never silently
   * hardened into an unlink.
   */
  private async deleteMemoryFile(p: string): Promise<void> {
    if (!p) {
      return;
    }
    const entry = this.lastSnapshot?.memory?.find((m) => m.path === p);
    if (!entry) {
      logToChannel(`refusing to delete ${p}: not a memory file in the last snapshot`);
      return;
    }
    const picked = await vscode.window.showWarningMessage(
      `Delete memory file "${entry.relative}"?`,
      {
        modal: true,
        detail: `${entry.path}\n\nThe file moves to the trash, so it can be restored from there.`,
      },
      "Delete",
    );
    if (picked !== "Delete") {
      return;
    }
    try {
      await vscode.workspace.fs.delete(vscode.Uri.file(entry.path), {
        useTrash: true,
      });
    } catch (e) {
      logToChannel(`could not trash ${entry.path}: ${String(e)}`);
      vscode.window.showErrorMessage(
        `Could not move ${entry.relative} to the trash.`,
      );
      return;
    }
    void this.refresh();
  }

  /** Force-stop a background shell task the user clicked stop on. */
  private async killTask(taskId: string, useId: string): Promise<void> {
    const task = this.lastSnapshot?.background?.find(
      (t) => (taskId && t.taskId === taskId) || (!taskId && t.useId === useId),
    );
    const cwd =
      this.pinnedCwd ??
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
      process.env.HOME ??
      "/";
    await killBackgroundTask(
      task,
      this.lastSnapshot?.session?.sessionId ?? this.current?.sessionId,
      cwd,
      // Drop the cached tree so the next refresh re-resolves and removes the
      // button when the process is gone.
      () => {
        this.processTreeAt = 0;
        void this.refresh();
      },
    );
  }

  /**
   * Resolve an agent type to the model its definition pins.
   *
   * The subagent meta file only records a spawn-time `model` override, so an
   * agent that pins `model: opus` but is spawned with defaults has no model
   * anywhere in that file. Reading the definitions is what lets the panel show
   * the configured tier instead of a blank.
   */
  private agentModelFor(cwd: string): (agentType: string) => string | undefined {
    const now = Date.now();
    const hit = this.agentModelCache.get(cwd);
    if (hit && now - hit.at < 30_000) {
      return (agentType) => hit.map.get(agentType);
    }
    const map = new Map<string, string>();
    try {
      // User scope also lists the built-ins; project files shadow user files
      // of the same name, so they are written last.
      for (const a of listAgents(cwd, "user")) {
        map.set(a.name, a.model);
      }
      for (const a of listAgents(cwd, "project")) {
        map.set(a.name, a.model);
      }
      for (const a of listPluginAgents(cwd)) {
        map.set(`${a.plugin}:${a.name}`, a.model);
      }
    } catch (e) {
      logToChannel(`subagent definition scan failed: ${String(e)}`);
    }
    this.agentModelCache.set(cwd, { at: now, map });
    return (agentType) => map.get(agentType);
  }

  /** Determine which session to show, then parse its transcript. */
  private async buildSnapshot(): Promise<PanelSnapshot | null> {
    // Cost is priced per message at ingest, so a new price table (the user
    // edited the file, or a fetch completed) only takes effect on a reparse.
    if (this.pricing.update()) {
      this.state = null;
      this.subagents.reset();
      this.log("pricing table changed; reparsing for new costs");
    }

    const cwd =
      this.pinnedCwd ??
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
      process.env.HOME ??
      "/";

    let sessionId: string | null = null;
    let title = "";
    let status: SessionInfo["status"] = "unknown";
    let source: SessionInfo["source"] = "process";
    // True once this build deliberately held the previous session instead of
    // resolving fresh. Guards the resolved value against the busy/live[0]
    // overrides below, which must not switch a session we intentionally kept.
    let held = false;
    const warnings: string[] = [];

    // Live sessions for this workspace, newest activity first. A headless run
    // (`claude -p`, an SDK caller) writes a live record too, and while it works
    // it is "busy". It has no tab, so it must never win the busy/live fallbacks
    // below: those exist to follow the conversation on screen. In hk_stock the
    // panel kept jumping to the `claude -p` analyst run and, when it ended,
    // settled on its transcript — whose header bore a bare session id.
    const live = sessionsForCwd(cwd);
    const busy = live.find((s) => s.status === "busy" && !s.headless);

    // A pin survives restarts of the panel but not of the window, so a stale
    // pin is only reachable within one window's lifetime. Still, a pinned
    // session that has vanished (ended, or belongs to a closed workspace) is a
    // dead end: drop the pin rather than showing a frozen, nameless panel.
    if (this.pinnedSessionId && !live.some((s) => s.sessionId === this.pinnedSessionId)) {
      warnings.push(
        `Pinned session ${this.pinnedSessionId.slice(0, 8)} is no longer running; following the active tab again.`,
      );
      this.log(`dropping stale pin ${this.pinnedSessionId}`);
      this.pinnedSessionId = null;
      this.pinnedTitle = undefined;
      this.pinnedCwd = undefined;
    }

    // Set inside the non-pinned branch: the focused tab is itself a Claude
    // webview (even if its session is brand-new / unidentifiable). In that
    // state the panel must follow that tab — an empty panel for a new session
    // — and must NOT hold the previous conversation.
    let activeIsClaude = false;
    // A persisted tab id that names no live session and no transcript (a tab
    // restored from an older extension build). Treated like an unidentified
    // Claude tab so the live-session fallback below can still run.
    let staleDirectTab = false;

    if (this.pinnedSessionId) {
      sessionId = this.pinnedSessionId;
      source = "manual";
      const rec = live.find((s) => s.sessionId === sessionId);
      status = rec?.status === "busy" ? "busy" : "idle";
      // Show the real session name when we have it; "pinned session" as a label
      // told the user nothing about which conversation they were looking at.
      // A derived slug is not a name: it reads as a bare identifier.
      const recName = rec?.name && rec.nameSource !== "derived" ? rec.name : undefined;
      title = recName ?? this.pinnedTitle ?? "pinned session";
      this.lastReason = "pinned by user";
      // Say so out loud: a pin that looks like normal tracking is confusing,
      // and the user needs to know a tab switch will not change the panel.
      warnings.push(
        "Pinned to this session. Use the list button in the panel title bar (or run 'Claude Cockpit: Select Session Manually' → 'Follow active tab again') to resume following tabs.",
      );
    } else {
      const res = await this.tracker.resolveActiveSession(cwd);
      activeIsClaude = res.activeIsClaude;
      if (res.ambiguous && res.ambiguous.length) {
        warnings.push(
          `Cannot tell which tab is active (${res.reason}). Pick a session to pin it.`,
        );
      }

      // A focused Claude tab whose session we could name is the ONLY strong
      // signal. Restricting tracker reads to this workspace (cwd) matters:
      // every fresh session shares the title "Claude Code", so cross-workspace
      // matches manufactured a false 3-way ambiguity. A fresh session that
      // resolved exactly is kept even WITHOUT a transcript yet — that is the
      // empty new-session state the user switched onto, not a stale memento.
      const authoritative =
        !!res.sessionId &&
        !res.ambiguous &&
        !res.activeTabIsOther &&
        !res.activeClaudeUnknown &&
        !res.fromSidebar;
      if (authoritative) {
        const resolved = res.sessionId!;
        // A tab id read from VS Code's persisted editor state can outlive the
        // session it names (a tab restored from an older extension build). A
        // genuinely new session is still a live record, so only an id that is
        // neither running nor on disk is treated as stale.
        const known =
          live.some((s) => s.sessionId === resolved) || !!findTranscript(resolved, cwd);
        if (res.fromTabState && !known) {
          this.lastReason = "active tab's persisted session no longer exists";
          staleDirectTab = true;
        } else {
          sessionId = resolved;
          source = res.knownTabs.some((t) => t.sessionId === sessionId)
            ? "tab"
            : res.fromTabState
              ? "tab"
              : "panelTab";
          title =
            res.knownTabs.find((t) => t.sessionId === sessionId)?.title ??
            "active session";
          this.lastReason = res.reason;
        }
      }

      // Hold the on-screen session only when the focused tab is NOT Claude:
      // focus on a code editor, no active tab during a window transition, a
      // stale sidebar memento, or tracker blindness. When the focused tab IS
      // Claude but unresolved (ambiguous brand-new tabs), we deliberately do
      // NOT hold — that is what showed the previous session's data on a blank
      // new session.
      const canHoldSticky =
        !sessionId &&
        !activeIsClaude &&
        this.stickySessionId !== null;
      if (canHoldSticky && findTranscript(this.stickySessionId!, cwd)) {
        sessionId = this.stickySessionId;
        title = this.stickyTitle ?? "active session";
        source = "process";
        held = true;
        this.lastReason = res.fromSidebar
          ? "holding current session over a stale sidebar selection"
          : res.activeTabIsOther
            ? "keeping session while a non-Claude tab has focus"
            : "holding current session while tab tracking is unavailable";
      }

      // First load, no sticky yet, focus elsewhere: accept the weak sidebar
      // hint so an empty panel does not appear. Never when a Claude tab is
      // focused and unresolved — there the answer is an empty panel. A hint
      // that names no live session and has no transcript (the memento keeps a
      // `sessionWithNoTranscript` id long after the tab is gone) is worse than
      // following what is actually running.
      if (!sessionId && !activeIsClaude && res.sessionId) {
        const hintKnown =
          live.some((s) => s.sessionId === res.sessionId) ||
          !!findTranscript(res.sessionId, cwd);
        if (hintKnown || !busy) {
          sessionId = res.sessionId;
          title = "active session";
          source = res.fromSidebar ? "process" : "tab";
          this.lastReason = res.reason;
        } else {
          warnings.push(
            `Sidebar points at ${res.sessionId.slice(0, 8)} but it has no transcript; showing the running session ${busy.sessionId.slice(0, 8)} instead.`,
          );
          sessionId = busy.sessionId;
          // No title here: the record's name is a derived slug. The display
          // title prefers the transcript's own generated title instead.
          source = "process";
          this.lastReason = "following the running session over a stale sidebar selection";
        }
      }

      // A resolution nobody can vouch for (a stale tab id, an ended session) must
      // not win over a session that is actually running. A focused-Claude hit
      // that names a LIVE session is kept even without a transcript: that is the
      // empty new-session state the user deliberately switched onto.
      if (sessionId && busy && busy.sessionId !== sessionId && !held) {
        const known =
          live.some((s) => s.sessionId === sessionId) || !!findTranscript(sessionId, cwd);
        // A title match cannot tell two same-titled tabs apart. When it lands on
        // a session with no transcript and the focus did not carry a direct id,
        // the user is almost certainly looking at the other "Claude Code" tab —
        // follow what is running instead of showing zeros for a conversation
        // they are not in.
        const guessedOnEmptyTab = !res.fromTabState && !findTranscript(sessionId, cwd);
        if (!known || guessedOnEmptyTab) {
          warnings.push(
            `Tab points at ${sessionId.slice(0, 8)} but it has no transcript; showing the active session ${busy.sessionId.slice(0, 8)} instead.`,
          );
          sessionId = busy.sessionId;
          source = "process";
          this.lastReason = "following the running session instead of an empty one";
        }
      }

      // A focused Claude tab with no persisted identity is either a brand-new
      // conversation or a tab Claude is still renaming. It must NOT fall back
      // to an arbitrary live session: that is what showed the previous
      // conversation on a blank "New session" tab. An empty panel is the
      // correct answer for a new conversation. A stale persisted tab id is
      // treated the same way — its tab is gone, so an empty panel beats
      // guessing at what is running.
      //
      // The one identifiable case is a rename in flight: the tab's label is
      // the session's generated title (or its truncated form — VS Code shows
      // long labels with a trailing "…"), so the panel can name that session
      // rather than sit empty while the memento catches up.
      if (!sessionId && (res.activeClaudeUnknown || staleDirectTab)) {
        // "Claude Code" is every fresh tab's title and therefore never a
        // rename; only a real, distinct label can identify a session.
        const label = res.activeTabTitle ?? "";
        const truncated = label.endsWith("…") || label.endsWith("...");
        const prefix = truncated ? label.replace(/(…|\.\.\.)$/, "") : label;
        const byLabel =
          !!label && label !== "Claude Code"
            ? live.filter((s) => {
                if (s.headless) {
                  return false;
                }
                const own = transcriptTitle(s.sessionId, s.cwd);
                if (!own) {
                  return false;
                }
                return truncated
                  ? own.startsWith(prefix)
                  : own === label;
              })
            : [];
        // More than one candidate means the truncated label cannot identify
        // the session; an empty panel is better than the wrong conversation.
        const renamedNow = byLabel.length === 1 ? byLabel[0] : undefined;
        if (renamedNow) {
          sessionId = renamedNow.sessionId;
          title = transcriptTitle(renamedNow.sessionId, renamedNow.cwd) ?? label;
          source = "tab";
          this.lastReason = `active Claude tab "${title}" (rename in flight)`;
        }
      }
    }

    // Whatever path resolved the session, the status dot must reflect the live
    // session record. The tab-resolved branch above never set it, so a busy
    // session reached from a tab showed an idle dot — the light looked dead
    // while the conversation was running.
    if (sessionId) {
      const rec = live.find((s) => s.sessionId === sessionId);
      status = rec?.status === "busy" ? "busy" : rec ? "idle" : status;
      // Anchor sticky on the session we are showing. Requiring a live record
      // here meant a single refresh where the sessions dir momentarily omitted
      // the entry (it reorders while a window opens/closes) dropped the anchor
      // and made the next build guess a different session. A transcript on
      // disk is enough.
      if (rec || findTranscript(sessionId, cwd)) {
        this.stickySessionId = sessionId;
        // Never anchor on the derived slug: it reads as an identifier, and a
        // refresh that briefly loses the tab title would then show it for the
        // rest of the session. Leave the title empty and let the display title
        // fall through to the transcript's ai-title, or the short id.
        this.stickyTitle =
          title || (rec?.nameSource === "derived" ? undefined : rec?.name);
      }
    }

    if (!sessionId && !activeIsClaude) {
      // Last-ditch hold, ONLY when the focused tab is not itself Claude. This
      // covers transient tracker blindness and focus on a non-Claude tab (e.g.
      // a plan or memory file the panel opened in a new window). When a Claude
      // tab is focused but unresolved — a brand-new empty session — we must
      // fall through and show the empty panel, not the previous conversation.
      const priorSession =
        this.stickySessionId ?? this.lastSnapshot?.session?.sessionId ?? null;
      if (priorSession && findTranscript(priorSession, cwd)) {
        sessionId = priorSession;
        title =
          this.stickyTitle ??
          this.lastSnapshot?.session?.title ??
          "active session";
        source = "process";
        this.lastReason = "holding previous session while no tab resolves";
      }
    }

    if (!sessionId) {
      this.current = null;
      this.state = null;
      return {
        session: null,
        signal: "stopped" as SessionSignal,
        last: null,
        totals: emptyTotals(),
        tokens: emptyTokenBreakdown(),
        timing: emptyTiming(),
        categories: [],
        sources: buildContextSources(cwd),
        costUsd: null,
        unpricedModels: [],
        cost: emptyCostBreakdown(),
        pricing: this.pricing.status(),
        // The empty state renders its own explanatory text; the generic
        // "no session found" banner only repeated it. Real resolution
        // warnings (ambiguity, a dropped pin) still travel.
        warnings,
        reason: this.lastReason,
        // A focused Claude tab with no session behind it is a settled empty
        // answer — a blank "New session" tab. The webview may clear at once
        // instead of holding the previous conversation for another tick. An
        // empty snapshot with no Claude tab focused is a transient gap (window
        // opening/closing, focus moving), and keeps the two-tick rule.
        emptyConfirmed: activeIsClaude || staleDirectTab,
        builtAt: Date.now(),
      };
    }

    const transcript = findTranscript(sessionId, cwd);
    // A focused Claude tab with no transcript is a brand-new session that has
    // not sent its first message — expected, so no warning.
    if (!transcript && !activeIsClaude) {
      warnings.push(`No transcript on disk for ${sessionId.slice(0, 8)}`);
    }

    if (!this.state || this.state.transcriptPath !== transcript || this.current?.sessionId !== sessionId) {
      this.state = transcript ? newParseState(transcript) : null;
    }
    if (this.state) {
      try {
        parseIncremental(this.state);
      } catch (e) {
        warnings.push(`Transcript parse failed: ${String(e)}`);
      }
      if (this.state.badLines > 0) {
        const pct = (this.state.badLines / Math.max(1, this.state.totalLines)) * 100;
        if (pct > 5) {
          warnings.push(
            `${this.state.badLines} unreadable transcript lines (${pct.toFixed(0)}%); totals may be low.`,
          );
        }
      }
    }

    // The header title, most human first:
    //   1. the CLI's generated title from the transcript (what the official
    //      tab and session list show);
    //   2. the tab's own persisted title, when the tracker could name one;
    //   3. the live record's name — but ONLY when the user chose it. That
    //      field is otherwise a derived slug (`<project>-<2 hex>`), which is
    //      the bare identifier the header used to show for a running session;
    //   4. the short session id, so the panel never renders an empty name.
    const tabTitle = title && title !== "active session" ? title : "";
    const liveName = live.find((s) => s.sessionId === sessionId);
    const recordName =
      liveName?.name && liveName.nameSource !== "derived"
        ? liveName.name
        : this.pinnedTitle;
    const displayTitle =
      this.state?.aiTitle ||
      tabTitle ||
      (source === "manual" ? recordName : undefined) ||
      sessionId.slice(0, 8);

    const info = describeSession(
      sessionId,
      cwd,
      transcript,
      displayTitle,
      status,
      source,
    );
    this.current = info;
    this.watchTranscript(transcript);

    const totals = this.state?.totals ?? emptyTotals();
    const last = this.state ? lastUsageOf(this.state) : null;

    // Re-resolve the live record here: the `rec` bound while resolving the
    // session is inside a narrower block, and both the liveness test and the
    // process matching below need the pid.
    const liveRec = live.find((s) => s.sessionId === sessionId);
    const isLive = liveRec ? pidAlive(liveRec.pid) : status === "busy";
    const busyNow = isLive && status === "busy";
    // The header dot, in Claude Code's own vocabulary. A busy status whose
    // process is gone is a crashed turn, not a running one: the record said
    // busy, `pidAlive` says otherwise. Everything else that is not working is
    // stopped; an idle-but-live session is not distinguished, because a
    // permission prompt cannot be seen from here.
    const signal: SessionSignal =
      status === "busy" && !isLive ? "error" : busyNow ? "running" : "stopped";

    // Main transcript signals first: their Task-agent completion notifications
    // are what tell the subagent scan which agents are still running.
    let mainSignals: ReturnType<IncrementalTranscript["signals"]> | null = null;
    if (transcript && fs.existsSync(transcript)) {
      if (!this.sigParser || this.sigPath !== transcript) {
        this.sigParser = new IncrementalTranscript(transcript);
        this.sigPath = transcript;
      }
      this.sigParser.update();
      mainSignals = this.sigParser.signals(isLive);
    }

    // Subagents run in their own transcripts, so the main file's totals cannot
    // see them. Scan them incrementally: this is what keeps the panel moving
    // while the main conversation is idle waiting on a delegated task.
    const subScan = transcript
      ? this.subagents.scan(
          sessionId,
          transcript,
          busyNow,
          isLive,
          mainSignals?.agentCompletions ?? [],
          this.agentModelFor(cwd),
        )
      : emptySubagentScan();
    const subagentUsage = subScan.usage;
    const tokens = buildTokenBreakdown(totals, subagentUsage);

    // Timing is a wall-clock decomposition of the MAIN conversation. Subagent
    // time is nested inside its tool time, so it is deliberately not summed
    // here; it is reported per agent in the Subagents section instead.
    // Elapsed stays record-bounded (first -> last), so it does not jump
    // backwards when a turn ends. The in-flight interval is shown where it
    // belongs: tool time (below) and each running subagent's own timer.
    const timing = { ...(this.state?.timing ?? emptyTiming()) };
    if (busyNow && this.state?.lastTs) {
      const now = Date.now();
      const lastEvent = this.state.events[this.state.events.length - 1];
      const waitingOnTool =
        subScan.agents.some((a) => a.running) || lastEvent?.kind === "assistant";
      if (waitingOnTool && lastEvent?.ts) {
        // The turn is still open: the interval since the last record is tool
        // time (a running subagent, or a tool call in flight).
        timing.toolTimeSec += Math.min(
          3600,
          Math.max(0, (now - lastEvent.ts) / 1000),
        );
      }
    }
    // Idle is the complement of the parsed intervals. Moving the in-flight wait
    // into tool time must move the same amount out of idle, and elapsed stays
    // record-bounded, so clamp rather than report a negative remainder.
    timing.idleSec = Math.max(
      0,
      timing.elapsedSec - timing.modelTimeSec - timing.toolTimeSec - timing.humanTimeSec,
    );
    // Skills/MCP that enabled plugins contribute are part of what the model
    // sees, so both the counts and the token estimate include them.
    const skills = enumerateSkills(cwd, { includePlugins: true });
    const mcpServers = enumerateMcpServers(cwd);
    const plugins = enumeratePlugins(cwd);
    // Enabled/off and listed/unlisted are separate questions: the row's
    // fraction counts enabled skills, matching the Skills editor, while the
    // model-listing gap (`disable-model-invocation`) is called out in its
    // tooltip instead of being subtracted from the numerator.
    const skillCounts = summariseSkills(skills.entries);
    // What this session actually used, main transcript plus its subagents,
    // attributed back onto the sources listed above.
    const usage = buildSourceUsage(
      {
        skills: this.state?.skillUses,
        skillSizes: this.state?.skillSizes,
        skillDirs: this.state?.skillDirs,
        mcp: this.state?.mcpUses,
        mcpPayload: this.state?.mcpPayload,
      },
      {
        skills: subScan.skillUses,
        skillSizes: subScan.skillSizes,
        skillDirs: subScan.skillDirs,
        mcp: subScan.mcpUses,
        mcpPayload: subScan.mcpPayload,
      },
      plugins.enabled,
    );
    const sources: ContextSources = {
      skills: skillCounts.enabled,
      listedSkills: skillCounts.listed,
      unlistedSkills: skillCounts.unlisted.length,
      unlistedSkillNames: skillCounts.unlisted,
      installedSkills: skills.entries.length,
      hiddenSkills: skillCounts.hidden,
      mcpServers: mcpServers.count,
      installedMcpServers: mcpServers.total,
      plugins: plugins.enabled.length,
      installedPlugins: plugins.installed,
      pluginSkills: skills.entries.filter(
        (e) => e.installScope === "plugin" && !e.hidden,
      ).length,
      pluginMcpServers: mcpServers.pluginCount,
      pluginNames: plugins.enabled.map((p) => p.name),
      errors: [...skills.errors, ...mcpServers.errors, ...plugins.errors],
      usedSkills: usage.usedSkills,
      usedMcpServers: usage.usedMcpServers,
      usedPlugins: usage.usedPlugins,
    };
    const cost = buildCostBreakdown(totals, subagentUsage);
    const pricing = this.pricing.status();
    const contextTokens = last
      ? last.inputTokens + last.cacheRead + last.cacheCreation
      : 0;

    const cfg = vscode.workspace.getConfiguration(CFG);
    const showEstimates = cfg.get<boolean>("showEstimates", true);
    const messageTokens = this.state?.messageTokens ?? 0;
    const categories = showEstimates
      ? estimateCategories({
          messageTokens,
          totalContext: contextTokens,
          cwd,
          skills,
          mcpServers,
        })
      : [];
    // The conversation estimate can exceed the API-reported context; that is
    // surfaced as a tooltip on the Messages category, not a banner.

    // Workflow runs and background shell processes: what the session is
    // *doing*. Only when there is something to show — omitting the keys
    // entirely (rather than sending `[]`) is what keeps an idle session free
    // of two empty sections, since the webview renders each section only when
    // its array is non-empty.
    let background: BackgroundTask[] = mainSignals ? mainSignals.background : [];
    let workflows: WorkflowRun[] = [];
    if (mainSignals) {
      // A subagent can launch shell tasks and workflows of its own; they belong
      // to the same session and its process tree, so fold them in. The main
      // transcript wins on duplicate ids.
      const seen = new Set(background.map((t) => t.taskId ?? t.useId));
      for (const task of subScan.background) {
        const key = task.taskId ?? task.useId;
        if (!seen.has(key)) {
          background.push(task);
          seen.add(key);
        }
      }
      workflows = readWorkflows(
        sessionId,
        cwd,
        [...mainSignals.workflowLaunches, ...subScan.workflowLaunches],
        isLive,
        subScan.byAgentId,
      );
    }

    // Memory files, which moved here when the Knowledge view was retired. The
    // session's own `instructions` attachment is what says which files it
    // actually loaded; the directory listing only fills in what else is there.
    const memory = readMemory(cwd, mainSignals?.loadedInstructionFiles ?? []);

    // Resolve running shell tasks to live processes so the panel can offer a
    // stop button, and re-verify already-matched ones so a button disappears
    // when its process exits. Matching is deliberately strict (processes.ts).
    //
    // A full `ps -ax` walk costs ~50ms, which on a 1-second busy poll is the
    // whole refresh budget. So the tree is cached briefly and only read when
    // there is at least one running task to (re)verify.
    const sessionPid = liveRec?.pid;
    const hasRunning = background.some((t) => t.status === "running" && !t.stale);
    const matchCacheStale = Date.now() - this.processTreeAt > 2500;
    if (isLive && sessionPid && hasRunning) {
      const needsFreshTree =
        !this.processTree.length ||
        this.processTreePid !== sessionPid ||
        matchCacheStale;
      if (needsFreshTree) {
        try {
          this.processTree = processTree(sessionPid);
          this.processTreePid = sessionPid;
          this.processTreeAt = Date.now();
        } catch (e) {
          logToChannel(`process tree read failed: ${String(e)}`);
          this.processTree = [];
        }
      }
      for (const task of background) {
        if (task.status !== "running" || task.stale) {
          continue;
        }
        // Re-verify an existing match only against a fresh tree, otherwise the
        // button is kept (a cached tree cannot prove the process exited).
        if (task.liveProcess && !needsFreshTree) {
          continue;
        }
        try {
          const match = matchBackgroundProcess(sessionPid, task.command, this.processTree);
          if (match) {
            task.pid = match.pid;
            task.liveProcess = true;
          } else {
            // Unmatched on a fresh tree: the process is not there, so do not
            // show a stop button for something we cannot resolve.
            task.liveProcess = false;
            task.pid = undefined;
          }
        } catch (e) {
          logToChannel(`process match failed for ${task.taskId ?? task.useId}: ${String(e)}`);
        }
      }
    }

    return {
      ...(background.length ? { background } : {}),
      ...(workflows.length ? { workflows } : {}),
      ...(subScan.agents.length ? { subagents: subScan.agents.slice(0, 30) } : {}),
      // Omitted entirely for a project with no memory directory and no loaded
      // files, so an idle panel is not padded with an empty section.
      ...(memory.files.length || memory.memoryDir
        ? { memory: memory.files, memoryDir: memory.memoryDir }
        : {}),
      session: info,
      signal,
      last,
      totals,
      tokens,
      timing,
      categories,
      sources,
      costUsd: cost.totalUsd,
      unpricedModels: cost.unpricedModels,
      cost,
      pricing,
      warnings,
      reason: this.lastReason,
      builtAt: Date.now(),
    };
  }

  private watchTranscript(transcript: string | null): void {
    const target = transcript ? path.dirname(transcript) : null;
    if (this.fileWatcher && this.watchedDir === target) {
      return;
    }
    this.fileWatcher?.dispose();
    this.fileWatcher = null;
    this.watchedDir = target;
    if (!target) {
      return;
    }
    try {
      const pattern = new vscode.RelativePattern(target, "*.jsonl");
      const w = vscode.workspace.createFileSystemWatcher(pattern);
      w.onDidChange(() => void this.refresh());
      w.onDidCreate(() => void this.refresh());
      this.fileWatcher = w;
    } catch (e) {
      this.log(`could not watch ${target}: ${String(e)}`);
    }
  }
  private watchedDir: string | null = null;

  private startTimer(): void {
    this.stopTimer();
    const tick = async () => {
      const busy = this.lastSnapshot?.session?.status === "busy";
      const cfg = vscode.workspace.getConfiguration(CFG);
      const secs = busy
        ? cfg.get<number>("refreshIntervalBusy", 1)
        : cfg.get<number>("refreshIntervalIdle", 5);
      await this.refresh();
      this.timer = setTimeout(tick, Math.max(1, secs) * 1000);
    };
    this.timer = setTimeout(tick, 1000);
  }

  /**
   * Backstop for a missing `ready` handshake.
   *
   * `startTimer` is normally driven by the webview's first message. If that
   * message is lost (webview reloaded, API acquisition failed) the panel would
   * freeze on its loading state with nothing in the log to say why. This gives
   * it a few seconds, then starts refreshing regardless and records a warning.
   */
  private startHandshakeWatchdog(): void {
    this.stopHandshakeWatchdog();
    this.handshakeReceived = false;
    this.handshakeTimer = setTimeout(() => {
      if (this.handshakeReceived) {
        return;
      }
      this.log("no ready handshake from webview; starting refresh anyway");
      void this.refresh();
      this.startTimer();
    }, 3000);
  }

  private stopHandshakeWatchdog(): void {
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
  }

  private handshakeTimer: NodeJS.Timeout | null = null;
  private handshakeReceived = false;

  private stopTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private post(msg: unknown): void {
    void this.view?.webview.postMessage(msg);
  }

  /** Static page shell; all content arrives via postMessage. */
  private renderShell(webview: vscode.Webview): string {
    const nonce = nonceOf();
    // shared.css first: it defines the shell, section chrome and theme
    // variables both panels use, and panel.css must be able to rely on them.
    const sharedUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "shared.css"),
    );
    const cssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "panel.css"),
    );
    // The Workflow/Background sections came from the Knowledge view and bring
    // their own stylesheet and renderer. Both must load BEFORE panel.js: the
    // renderer publishes window.ClaudeKnowledgeSections, which panel.js reads
    // at the top of its IIFE.
    const sectionCssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "knowledge-section.css"),
    );
    const sectionJsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "knowledge-section.js"),
    );
    const jsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "panel.js"),
    );
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<meta http-equiv="Content-Security-Policy"
  content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';" />
<link rel="stylesheet" href="${sharedUri}" />
<link rel="stylesheet" href="${cssUri}" />
<link rel="stylesheet" href="${sectionCssUri}" />
<title>Claude Cockpit</title>
</head>
<body>
  <div id="app" class="app">
    <div class="loading">Waiting for Claude Code…</div>
  </div>
  <script nonce="${nonce}" src="${sectionJsUri}"></script>
  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;
  }
}

function context_subscribe(
  context: vscode.ExtensionContext,
  tracker: TabTracker,
): void {
  context.subscriptions.push({ dispose: () => tracker.dispose() });
}

function emptyTotals() {
  return {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheRead: 0,
    cacheCreation: 0,
    modelTimeMs: 0,
    modelTimeSamples: 0,
    cacheHitRate: 0,
    cacheHitSamples: 0,
    costByModel: {},
    requestsByModel: {},
    unpricedModels: [],
  };
}

function emptyTiming() {
  return {
    elapsedSec: 0,
    modelTimeSec: 0,
    toolTimeSec: 0,
    humanTimeSec: 0,
    idleSec: 0,
    tokensPerSec: 0,
    turnTokensPerSec: 0,
    decode: {
      rate: null,
      overheadSec: 0,
      samples: 0,
      promptTokens: 0,
      aggregateRate: 0,
      thinkingCoverage: 0,
      totalSec: 0,
      totalOut: 0,
      source: "none" as const,
      latestRate: null,
      latestPromptTokens: 0,
      latestEndToEnd: false,
      latestSec: 0,
      latestDecodeSec: 0,
      windowRate: null,
      windowSamples: 0,
      windowEndToEnd: null,
    },
    speedSamples: 0,
  };
}

function nonceOf(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  for (let i = 0; i < 32; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

