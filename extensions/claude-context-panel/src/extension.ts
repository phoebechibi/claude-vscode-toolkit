import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";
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
  pidAlive,
} from "./scanner";
import { emptySubagentScan, SubagentUsageReader } from "./subagent-usage";
import { PricingSource } from "./pricing-source";
import {
  buildContextSources,
  buildSourceUsage,
  claudeJsonPath,
  enumerateMcpServers,
  enumeratePluginSkills,
  enumeratePlugins,
  enumerateScopedSkills,
  enumerateSkills,
  estimateCategories,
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
  type McpEntry,
  type McpScope,
  type McpTransport,
} from "./mcp-config";
import {
  deleteHook,
  listHooks,
  saveHook,
  hookTypesForEvent,
  HOOK_TYPES,
  type HookInput,
  type HookOriginal,
  type HookScope,
  type HookType,
} from "./hooks-config";
import {
  deleteCommand,
  listCommands,
  saveCommand,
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
  readPluginDetails,
  savePluginConfig,
  setPluginEnabled,
  type PluginSettingsScope,
} from "./plugin-config";
import {
  configurePluginRemote,
  hasPluginComponents,
  mergePluginDetails,
  readRemotePluginDetails,
} from "./plugin-remote";
import type {
  BackgroundTask,
  ContextSources,
  KnowledgeSnapshot,
  PanelSnapshot,
  ParseState,
  SessionInfo,
  WorkflowRun,
} from "./types";
import { KnowledgeReader, readAgentTranscript, readWorkflows, type AgentTranscript } from "./knowledge";
// The Context panel needs only the workflow/background signals out of a
// transcript, so it parses increments directly rather than going through
// KnowledgeReader — that would also read the task, plan and memory directories
// every tick for data this view never shows.
import { IncrementalTranscript } from "./knowledge-parse";
import { canMatchProcesses, killProcessGroup, matchBackgroundProcess, processTree } from "./processes";
import { TokenUsageService } from "./token-usage";
import {
  TOKEN_USAGE_COMMAND,
  TokenUsagePanel,
  TokenUsageStatusBar,
} from "./token-usage-view";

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
  const output = vscode.window.createOutputChannel("Claude Context Panel");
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
  // The knowledge view shares the usage panel's TabTracker rather than building
  // its own: both views must resolve to the same session, and a second tracker
  // would race the first on the same workspace state databases.
  const knowledgeProvider = new KnowledgeViewProvider(context, provider.trackerForShare(), log);
  // The activity-bar entry is a launcher, not a third data view: VS Code
  // demands a view under every container, so this one opens the real editor
  // and stays as a shortcut to its three tabs.
  const customizeProvider = new CustomizeLauncherProvider(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.window.registerWebviewViewProvider(KNOWLEDGE_VIEW_ID, knowledgeProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand(`${CFG}.refresh`, () => provider.refresh()),
    vscode.commands.registerCommand(`${CFG}.pickSession`, () => provider.pickSession()),
    vscode.commands.registerCommand(`${CFG}.refreshKnowledge`, () => knowledgeProvider.refresh()),
    vscode.commands.registerCommand(`${CFG}.pickKnowledgeSession`, () => knowledgeProvider.pickSession()),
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
      "Claude Customize",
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
    // back to Project here would open the Agents tab ready to write into the
    // repository without the user ever choosing that.
    this.scope = "user";
  }

  /**
   * Tier for agent FILE operations.
   *
   * Agents exist only as user and project files. The Agents tab never offers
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
<title>Claude Customize</title>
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
    };
    // The tab labels carry a count each, and only the visible tab's full list
    // is sent — sending every list in full would mean reading every skill body
    // on every toggle just to paint digits. So the other counts are computed
    // here. The MCP listing is small and is reused when MCP is the visible tab.
    const mcpListing = listMcpServers(cwd, scope);
    const commandTier: CommandScope = scope === "user" ? "user" : "project";
    const hookListing = listHooks(cwd, scope);
    const counts = {
      agents: 0,
      skills: 0,
      mcp: mcpListing.servers.length,
      hooks: hookListing.hooks.length,
      commands: listCommands(cwd, commandTier).commands.length,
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
      payload.mcp = mcpListing.servers;
      payload.mcpErrors = mcpListing.errors;
      counts.agents = this.countAgents(cwd, scope);
      counts.skills = this.countSkills(cwd, scope);
      payload.counts = counts;
    } else if (this.mode === "hooks") {
      // Only the selected tier's settings file is listed. Hooks merge across
      // tiers at load time, but each handler is edited and deleted in the file
      // that owns it, so mixing three files into one list would make "delete"
      // mean something different on every row.
      payload.hooks = hookListing.hooks;
      payload.hookErrors = hookListing.errors;
      counts.agents = this.countAgents(cwd, scope);
      counts.skills = this.countSkills(cwd, scope);
      payload.counts = counts;
    } else {
      // Commands are files, and the tier is the directory; only the selected
      // tier is listed for the same reason as agents.
      const listing = listCommands(cwd, commandTier);
      payload.commands = listing.commands;
      payload.commandErrors = listing.errors;
      counts.agents = this.countAgents(cwd, scope);
      counts.skills = this.countSkills(cwd, scope);
      counts.commands = listing.commands.length;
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
   * Agents tab offers only the first two. When no folder is open there is no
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
          : `~/.claude.json → projects["${cwd}"].mcpServers`;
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
            fail("Agent name must be non-empty and contain only letters, digits, '-' and '_'.");
            return;
          }
          // For an edit, refuse to create across scopes: the file must already
          // exist in the scope being edited (the list was filtered that way).
          const existing = listAgents(cwd, this.agentTier()).find((a) => a.name === name);
          if (msg.isNew === false && (!existing || existing.builtin)) {
            fail(`No editable agent named ${name} in ${this.scope} scope`);
            return;
          }
          // Built-ins must never be written to. Their prompt lives in the CLI
          // and cannot be read out, so any file we wrote would REPLACE them
          // (they do not merge) and lose behaviour irreversibly. Only custom
          // agents can be saved.
          const existingAgent = listAgents(cwd, this.agentTier()).find((a) => a.name === name);
          if (existingAgent && existingAgent.builtin) {
            fail(
              `${name} is a built-in agent. Only its model is editable; the panel cannot write a replacement file.`,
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
          this.log(`wrote agent ${name} -> ${p}`);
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
            fail(`No agent named ${name} in ${this.scope} scope`);
            return;
          }
          if (agent.builtin) {
            // No per-agent model setting exists (CLAUDE_CODE_SUBAGENT_MODEL_FORCE
            // is global), and a same-named file would replace the whole agent,
            // destroying its built-in prompt. So model is genuinely immutable.
            fail(
              `${name} is a built-in agent: Claude Code has no per-agent model setting, so its model cannot be changed. Create your own agent (with a different name) to use another model.`,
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
            fail(`No deletable agent named ${name} in ${this.scope} scope`);
            return;
          }
          deleteAgent(agent);
          this.log(`deleted agent ${name} (${this.scope})`);
          this.pushState();
          break;
        }

        case "setAgentEnabled": {
          const name = String(msg.name || "");
          const enabled = msg.enabled !== false;
          const agent = listAgents(cwd, this.agentTier()).find((a) => a.name === name);
          if (!agent) {
            fail(`No agent named ${name} in ${this.scope} scope`);
            return;
          }
          // Built-ins have no file on disk, so there is nothing to rename:
          // they cannot be switched off this way and the panel never shows a
          // toggle for them. A request here is a bug, not a user action.
          if (agent.builtin) {
            fail(
              `${name} is a built-in agent with no file to disable; only agents you added can be switched off.`,
            );
            return;
          }
          if (enabled) {
            enableAgent(agent);
            this.log(`enabled agent ${name} (${this.scope})`);
          } else {
            disableAgent(agent);
            this.log(`disabled agent ${name} (${this.scope})`);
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
          // Remove this scope's override so the skill reverts to inherited.
          clearSkillOverride(cwd, this.scope, name);
          this.log(`cleared skill override ${name} (${this.scope})`);
          this.pushState();
          break;
        }

        case "deleteSkill": {
          const name = String(msg.name || "");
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
          setMcpEnabled(cwd, name, scope, msg.enabled !== false, entry.plugin);
          this.log(
            `${msg.enabled === false ? "disabled" : "enabled"} MCP server ${name} (${scope}, this project)`,
          );
          this.pushState();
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
            fail("A prompt/agent hook needs a prompt.");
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
          deleteCommand(cwd, entry);
          this.log(`deleted command ${entry.invocation} (${scopeRaw})`);
          this.pushState();
          break;
        }

        default:
          break;
      }
    } catch (e) {
      fail(String(e));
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
 * The panel only manages the installed/on-off layer. Installing and adding a
 * marketplace hand the CLI command to a visible terminal, so downloads, trust
 * checks and cache writes stay in the CLI where they belong.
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
      (p) => p.spec === spec,
    );
  }

  /**
   * Hold a control locked until the CLI command it launched finishes.
   *
   * Shell integration reports the exit code the moment the process ends, which
   * is the only reliable "done" signal while the command is still painting the
   * terminal. Profiles without shell integration never fire that event, so the
   * same watcher also polls `isDone` — the registry change the command makes —
   * and a timeout unlocks the panel if neither arrives.
   */
  private watchTerminal(
    terminal: vscode.Terminal,
    match: (commandLine: string) => boolean,
    isDone: () => boolean,
    onFinish: (ok: boolean) => void,
  ): void {
    let settled = false;
    let pollTimer: NodeJS.Timeout | undefined;
    let timeoutTimer: NodeJS.Timeout | undefined;
    let shellSub: vscode.Disposable | undefined;

    const settle = (ok: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (pollTimer) {
        clearTimeout(pollTimer);
      }
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
      }
      shellSub?.dispose();
      onFinish(ok);
    };

    const poll = (): void => {
      if (settled) {
        return;
      }
      if (isDone()) {
        settle(true);
        return;
      }
      pollTimer = setTimeout(poll, 1200);
    };

    shellSub = vscode.window.onDidEndTerminalShellExecution((e) => {
      if (settled || e.terminal !== terminal) {
        return;
      }
      const line = e.execution.commandLine?.value ?? "";
      if (!match(line)) {
        return;
      }
      // Give the CLI a moment to flush the files it wrote on exit.
      setTimeout(() => settle(e.exitCode === 0 || isDone()), 400);
    });

    pollTimer = setTimeout(poll, 1200);
    timeoutTimer = setTimeout(() => settle(isDone()), 3 * 60 * 1000);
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

  private finishInstall(spec: string, ok: boolean): void {
    if (!this.installing.delete(spec) || this.disposed) {
      return;
    }
    const installed = this.isPluginInstalled(spec);
    this.log(
      `${ok ? "finished" : "did not confirm"} installing ${spec}` +
        (installed ? " (installed)" : ""),
    );
    void this.panel.webview.postMessage({
      type: ok || installed ? "operationDone" : "operationError",
      kind: "install",
      spec,
      message: installed
        ? `Installed ${spec}.`
        : ok
          ? `Installing ${spec} finished. Use Refresh if it does not appear.`
          : `Installing ${spec} did not finish. Check the terminal for the error.`,
    });
    this.pushState();
    this.refreshSoon();
  }

  private finishMarketplace(
    source: string,
    before: Set<string>,
    ok: boolean,
  ): void {
    if (this.addingMarketplace === null || this.disposed) {
      return;
    }
    this.addingMarketplace = null;
    const added = listMarketplacePlugins().marketplaces.some(
      (m) => !before.has(m.name),
    );
    this.log(
      `${ok ? "finished" : "did not confirm"} adding marketplace ${source}` +
        (added ? " (added)" : ""),
    );
    void this.panel.webview.postMessage({
      type: ok || added ? "operationDone" : "operationError",
      kind: "marketplace",
      message: added
        ? `Added marketplace ${source}.`
        : ok
          ? `Adding ${source} finished. Use Refresh if it does not appear.`
          : `Adding the marketplace ${source} did not finish. Check the terminal for the error.`,
    });
    this.pushState();
    this.refreshSoon();
  }

  private finishRemoveMarketplace(name: string, ok: boolean): void {
    if (this.removingMarketplace !== name || this.disposed) {
      return;
    }
    this.removingMarketplace = null;
    const gone = !listMarketplacePlugins().marketplaces.some(
      (m) => m.name === name,
    );
    this.log(
      `${ok ? "finished" : "did not confirm"} removing marketplace ${name}` +
        (gone ? " (removed)" : ""),
    );
    void this.panel.webview.postMessage({
      type: ok || gone ? "operationDone" : "operationError",
      kind: "marketplace",
      message: gone
        ? `Removed marketplace ${name}.`
        : ok
          ? `Removing ${name} finished. Use Refresh if it still appears.`
          : `Removing the marketplace ${name} did not finish. Check the terminal for the error.`,
    });
    this.pushState();
    this.refreshSoon();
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
          // lookup finds installs that the selected tier does not list.
          const installRoot =
            installed?.installPath ?? installedPluginPath(spec) ?? "";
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
          const root =
            listInstalledPlugins(cwd, this.viewScope()).find(
              (p) => p.spec === spec,
            )?.installPath ?? installedPluginPath(spec);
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
          // The spec becomes part of a shell command; keep it to the characters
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
                  `Runs "claude plugin install ${spec} --scope user" in a terminal. ` +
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
          const terminal = vscode.window.createTerminal({
            name: `Install ${spec}`,
          });
          terminal.show();
          this.log(`installing plugin ${spec} (user) in a terminal`);
          this.installing.add(spec);
          this.pushState();
          // Watch before sending: a command that exits immediately (already
          // installed, bad spec) must still unlock the button.
          this.watchTerminal(
            terminal,
            (line) => line.includes("plugin install") && line.includes(spec),
            () => this.isPluginInstalled(spec),
            (ok) => this.finishInstall(spec, ok),
          );
          terminal.sendText(
            `claude plugin install '${spec}' --scope user`,
            true,
          );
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
          // Single-quote for the shell so paths with spaces survive; the
          // escape sequence is the POSIX way to embed a quote.
          const quoted = `'${source.replace(/'/g, `'\\''`)}'`;
          const before = new Set(
            listMarketplacePlugins().marketplaces.map((m) => m.name),
          );
          const terminal = vscode.window.createTerminal({
            name: "Add marketplace",
          });
          terminal.show();
          this.log(`adding marketplace ${source} (user) in a terminal`);
          this.addingMarketplace = source;
          this.pushState();
          this.watchTerminal(
            terminal,
            (line) => line.includes("marketplace") && line.includes("add"),
            () =>
              listMarketplacePlugins().marketplaces.some(
                (m) => !before.has(m.name),
              ),
            (ok) => this.finishMarketplace(source, before, ok),
          );
          terminal.sendText(
            `claude plugin marketplace add ${quoted} --scope user`,
            true,
          );
          break;
        }

        case "removeMarketplace": {
          const name = String(msg.name || "").trim();
          // The name becomes part of a shell command; marketplace names use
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
          const approval = await vscode.window.showWarningMessage(
            `Remove marketplace ${name}?`,
            {
              modal: true,
              detail:
                `Runs "claude plugin marketplace remove ${name}" in a terminal. ` +
                "This removes the registration from every settings scope; plugins installed from it stay installed.",
            },
            "Remove",
          );
          if (approval !== "Remove") {
            return;
          }
          const terminal = vscode.window.createTerminal({
            name: `Remove ${name}`,
          });
          terminal.show();
          this.log(`removing marketplace ${name} in a terminal`);
          this.removingMarketplace = name;
          this.pushState();
          this.watchTerminal(
            terminal,
            (line) =>
              line.includes("marketplace") &&
              line.includes("remove") &&
              line.includes(name),
            () =>
              !listMarketplacePlugins().marketplaces.some(
                (m) => m.name === name,
              ),
            (ok) => this.finishRemoveMarketplace(name, ok),
          );
          terminal.sendText(`claude plugin marketplace remove '${name}'`, true);
          break;
        }

        default:
          break;
      }
    } catch (e) {
      fail(String(e));
    }
  }
}

/**
 * The "Claude Customize" activity-bar launcher.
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
  constructor(private readonly context: vscode.ExtensionContext) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    view.webview.options = { enableScripts: true };
    view.webview.html = this.renderShell(view.webview);
    view.webview.onDidReceiveMessage((msg) => {
      if (msg?.type !== "open") {
        return;
      }
      // Plugins is its own editor panel with Plugins/Marketplace tabs; the
      // other five share the configuration editor.
      if (msg.mode === "plugins") {
        PluginEditor.open(this.context);
        return;
      }
      ConfigEditor.open(this.context, configModeOf(msg.mode));
    });
  }

  private renderShell(webview: vscode.Webview): string {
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
<title>Claude Customize</title>
</head>
<body>
  <div class="launcher">
    <h1>Claude Customize</h1>
    <p>Choose what to configure. The editor opens in its own tab.</p>
    <div class="items">
      <button class="item" data-mode="agents">
        <span class="item-title">Agents</span>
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
        <span class="item-title">Plugins</span>
        <span class="item-desc">Installed plugins and marketplace catalogues</span>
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
 * The transcript is read once at open. It is not re-read while the panel is
 * open: the file belongs to a run that is usually already finished, and a live
 * run's agent is better followed by reopening.
 */
class AgentTranscriptPanel {
  private static openPanels = new Map<string, vscode.WebviewPanel>();

  static open(
    context: vscode.ExtensionContext,
    run: WorkflowRun,
    agentId: string,
  ): void {
    const key = `${run.runId}/${agentId}`;
    // Reveal an already-open panel rather than stacking duplicates: clicking a
    // row repeatedly would otherwise open one tab per click.
    const existing = AgentTranscriptPanel.openPanels.get(key);
    if (existing) {
      existing.reveal();
      return;
    }

    let transcript: AgentTranscript | null = null;
    let error: string | null = null;
    try {
      transcript = run.transcriptDir ? readAgentTranscript(run.transcriptDir, agentId) : null;
    } catch (e) {
      error = String(e);
    }

    const panel = vscode.window.createWebviewPanel(
      "claudeAgentTranscript",
      transcript?.label ?? `agent ${agentId.slice(0, 8)}`,
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true },
    );
    AgentTranscriptPanel.openPanels.set(key, panel);
    panel.onDidDispose(() => {
      AgentTranscriptPanel.openPanels.delete(key);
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
<title>${escapeHtml(transcript?.label ?? agentId)}</title>
</head>
<body>
  <div id="app" class="app"><div class="empty">Loading…</div></div>
  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;

    const payload = {
      type: "transcript",
      run: {
        runId: run.runId,
        name: run.name,
        status: run.status,
      },
      agentId,
      transcript,
      error,
    };
    // Post now and again on the webview's `ready`: the script loads from a
    // separate file, so a single immediate postMessage can arrive before its
    // listener is attached (the same race ConfigEditor guards against).
    void panel.webview.postMessage(payload);
    panel.webview.onDidReceiveMessage((msg) => {
      if (msg?.type === "ready") {
        void panel.webview.postMessage(payload);
      }
    });
  }
}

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
 * Actions the Workflow and Background sections trigger. Both panels once had
 * their own copy; the sections now live in the Context view but the Knowledge
 * view still opens plan and memory files, so these are module-level and take
 * whatever state they need as arguments rather than reading `this`.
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
  trackerForShare(): TabTracker {
    return this.tracker;
  }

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
      } else if (msg?.type === "openAgent") {
        this.openAgentTranscript(String(msg.runId || ""), String(msg.agentId || ""));
      } else if (msg?.type === "killTask") {
        void this.killTask(String(msg.taskId || ""), String(msg.useId || ""));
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
    if (this.refreshInFlight) {
      return;
    }
    this.refreshInFlight = true;
    try {
      const snapshot = await this.buildSnapshot();
      if (snapshot) {
        this.lastSnapshot = snapshot;
        this.post({ type: "snapshot", payload: snapshot });
      }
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

    const items: Array<vscode.QuickPickItem & { sessionId: string }> = [];
    const seen = new Set<string>();
    for (const t of tabs) {
      if (seen.has(t.sessionId)) {
        continue;
      }
      seen.add(t.sessionId);
      items.push({
        label: t.title || t.sessionId,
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
        label: s.name ? `${s.name} (${s.status})` : s.sessionId,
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
      title: "Claude Context: select session",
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
      this.pinnedTitle = pick.label;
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
      logToChannel(`agent definition scan failed: ${String(e)}`);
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

    // Live sessions for this workspace, newest activity first.
    const live = sessionsForCwd(cwd);
    const busy = live.find((s) => s.status === "busy");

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
      title = rec?.name ?? this.pinnedTitle ?? "pinned session";
      this.lastReason = "pinned by user";
      // Say so out loud: a pin that looks like normal tracking is confusing,
      // and the user needs to know a tab switch will not change the panel.
      warnings.push(
        "Pinned to this session. Use the list button in the panel title bar (or run 'Claude Context Panel: Select Session Manually' → 'Follow active tab again') to resume following tabs.",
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
          title = busy.name ?? busy.sessionId;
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
          title = busy.name ?? busy.sessionId;
          source = "process";
          this.lastReason = "following the running session instead of an empty one";
        }
      }

      // A focused Claude tab with no persisted identity is a brand-new
      // conversation. Usually it has no transcript/live record yet, so this
      // pick is empty and the panel renders the no-session state — correct for
      // a blank "New session" tab. If a live session does exist, follow it.
      // A stale persisted tab id is handled the same way: the tab it names is
      // gone, so follow what is actually running rather than showing nothing.
      if (!sessionId && (res.activeClaudeUnknown || staleDirectTab)) {
        const pick = busy ?? live[0];
        if (pick) {
          sessionId = pick.sessionId;
          title = pick.name ?? pick.sessionId;
          status = busy ? "busy" : "idle";
          source = "process";
          if (!busy && live.length) {
            warnings.push(
              "No active Claude tab; showing the most recent session for this workspace.",
            );
          }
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
      // Anchor sticky on the session we are showing. The knowledge provider
      // does this unconditionally; requiring a live record here meant a single
      // refresh where the sessions dir momentarily omitted the entry (it
      // reorders while a window opens/closes) dropped the anchor and made the
      // next build guess a different session. A transcript on disk is enough.
      if (rec || findTranscript(sessionId, cwd)) {
        this.stickySessionId = sessionId;
        this.stickyTitle = title || rec?.name || sessionId;
      }
    }

    if (!sessionId && !activeIsClaude) {
      // Last-ditch hold, ONLY when the focused tab is not itself Claude. This
      // covers transient tracker blindness and focus on a non-Claude tab (e.g.
      // a file the knowledge panel opened in a new window). When a Claude tab
      // is focused but unresolved — a brand-new empty session — we must fall
      // through and show the empty panel, not the previous conversation.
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

    const info = describeSession(
      sessionId,
      cwd,
      transcript,
      title || sessionId,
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
    // Skills/MCP that enabled plugins contribute are part of what the model
    // sees, so both the counts and the token estimate include them.
    const skills = enumerateSkills(cwd, { includePlugins: true });
    const mcpServers = enumerateMcpServers(cwd);
    const plugins = enumeratePlugins(cwd);
    // `count` excludes skills hidden by skillOverrides or
    // `disable-model-invocation`, so the number matches what Claude Code lists.
    const hiddenSkills = skills.entries.filter((e) => e.hidden).length;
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
      skills: skills.count,
      installedSkills: skills.entries.length,
      hiddenSkills,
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

    // Workflow runs and background shell processes. These are what the session
    // is *doing*, so they sit in this panel rather than the Knowledge one — but
    // only when there is something to show. Omitting the keys entirely (rather
    // than sending `[]`) is what keeps an idle session free of two empty
    // sections: the webview renders each section only when its array is
    // non-empty.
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
      session: info,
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
<title>Claude Context</title>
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
    ttftMedianSec: 0,
    ttftSamples: 0,
    tokensPerSec: 0,
    turnTokensPerSec: 0,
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

// ---------------------------------------------------------------------------
// Knowledge view
//
// A second webview view: the session's task list, plan file and loaded memory
// files. It deliberately shares nothing with the usage panel above — its own
// provider, its own timer, its own webview script — so the two can be open or
// closed independently and a bug in one cannot blank the other. What they do
// share is the session resolution, because both must show the same session:
// that lives in TabTracker and is passed in.

const KNOWLEDGE_VIEW_ID = "claudeKnowledgePanelView";

class KnowledgeViewProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | null = null;
  private timer: NodeJS.Timeout | null = null;
  private handshakeTimer: NodeJS.Timeout | null = null;
  private handshakeReceived = false;
  private refreshInFlight = false;
  /** Session pinned by the user; suppresses auto-following. */
  private pinnedSessionId: string | null = null;
  private pinnedCwd: string | undefined;
  private pinnedTitle: string | undefined;
  private current: SessionInfo | null = null;
  private planWatcher: vscode.FileSystemWatcher | null = null;
  private transcriptWatcher: vscode.FileSystemWatcher | null = null;
  private watchedTranscript: string | null = null;
  private lastBusy = false;
  /** Incremental transcript reader, so refreshes parse only new bytes. */
  private reader = new KnowledgeReader();
  /** Last built snapshot, re-posted instantly when a hidden webview is recreated. */
  private lastSnapshot:
    | (KnowledgeSnapshot & { session: SessionInfo | null; reason: string; warnings: string[]; builtAt: number })
    | null = null;
  /**
   * The last session we actually rendered, with its title. When the user clicks
   * into a code editor the active tab stops being a Claude tab; without this
   * the resolution fell back to a sidebar value or the most recent session and
   * wiped the panel to a different/empty conversation. We keep showing the
   * conversation that was in view until a real Claude tab says otherwise.
   */
  private stickySessionId: string | null = null;
  private stickyTitle: string | undefined;
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly tracker: TabTracker,
    private readonly log: (m: string) => void,
  ) {}

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _ctx: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken,
  ): void {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, "media")],
    };
    webviewView.webview.html = this.renderShell(webviewView.webview);

    webviewView.webview.onDidReceiveMessage((msg) => {
      if (msg?.type === "ready") {
        this.handshakeReceived = true;
        this.stopHandshakeWatchdog();
        // Paint the last snapshot immediately: when the webview was torn down
        // while hidden (opening a file, switching groups) a fresh `ready`
        // otherwise waits for a full rebuild before showing anything. The data
        // is at most one tick stale and refresh() corrects it right after.
        if (this.lastSnapshot) {
          this.post({ type: "snapshot", payload: this.lastSnapshot });
        }
        void this.refresh();
        this.startTimer();
      } else if (msg?.type === "refresh") {
        void this.refresh();
      } else if (msg?.type === "pickSession") {
        void this.pickSession();
      } else if (msg?.type === "openFile") {
        void openFileInEditor(String(msg.path || ""));
      }
    });

    this.startHandshakeWatchdog();

    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) {
        void this.refresh();
      }
    });

    webviewView.onDidDispose(() => {
      this.stopTimer();
      this.stopHandshakeWatchdog();
      this.planWatcher?.dispose();
      this.planWatcher = null;
      this.transcriptWatcher?.dispose();
      this.transcriptWatcher = null;
      this.view = null;
    });

    // A plan file is written by whichever session is planning right now, so the
    // plans directory is watched rather than a single file: the slug is unknown
    // until the transcript names it, and a new plan means a new slug.
    this.watchPlansDir();
  }

  /** Resolve the session, then read its task list, plan and memory files. */
  async refresh(): Promise<void> {
    if (this.refreshInFlight) {
      return;
    }
    this.refreshInFlight = true;
    try {
      const snapshot = await this.buildSnapshot();
      this.lastSnapshot = snapshot;
      this.post({ type: "snapshot", payload: snapshot });
    } catch (e) {
      // Hold the last populated panel on a transient failure (locked db during
      // a window switch) rather than flashing an error box; the next tick retries.
      this.log(`knowledge refresh failed: ${String(e)}`);
      if (!this.lastSnapshot?.session) {
        this.post({ type: "error", message: String(e) });
      }
    } finally {
      this.refreshInFlight = false;
    }
  }

  private async buildSnapshot(): Promise<KnowledgeSnapshot & { session: SessionInfo | null; reason: string; warnings: string[]; builtAt: number }> {
    const warnings: string[] = [];
    const cwd =
      this.pinnedCwd ??
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
      process.env.HOME ??
      "/";

    const live = sessionsForCwd(cwd);
    const busy = live.find((s) => s.status === "busy");
    let sessionId: string | null = null;
    let title = "";
    let status: SessionInfo["status"] = "unknown";
    let source: SessionInfo["source"] = "process";
    let reason = "";
    // True when the focused tab is itself a Claude webview (incl. a blank new
    // session). A missing transcript in that state is expected, not an error.
    let activeIsClaude = false;
    /** Persisted tab id that names no live session; fall back like an unknown tab. */
    let staleDirectTab = false;

    if (this.pinnedSessionId) {
      if (!live.some((s) => s.sessionId === this.pinnedSessionId)) {
        this.pinnedSessionId = null;
        this.pinnedTitle = undefined;
        this.pinnedCwd = undefined;
        warnings.push("The pinned session has ended; following the active tab again.");
      } else {
        sessionId = this.pinnedSessionId;
        source = "manual";
        status = "idle";
        title = this.pinnedTitle ?? "pinned session";
        reason = "pinned by user";
      }
    }

    if (!sessionId) {
      const res = await this.tracker.resolveActiveSession(cwd);
      activeIsClaude = res.activeIsClaude;

      // Same authoritative/weak split as the context provider: only a focused,
      // identifiable Claude tab is strong. Restricting reads to this workspace
      // (cwd) prevents the default "Claude Code" title of fresh sessions in
      // OTHER projects from creating a false ambiguity. The official sidebar
      // memento (fromSidebar) is a stale hint that must not switch the view to
      // an older conversation while a window opens or closes.
      const authoritative =
        !!res.sessionId &&
        !res.ambiguous &&
        !res.activeTabIsOther &&
        !res.activeClaudeUnknown &&
        !res.fromSidebar;
      if (authoritative) {
        const resolved = res.sessionId!;
        const known =
          live.some((s) => s.sessionId === resolved) || !!findTranscript(resolved, cwd);
        if (res.fromTabState && !known) {
          reason = "active tab's persisted session no longer exists";
          staleDirectTab = true;
        } else {
          sessionId = resolved;
          source = res.knownTabs.some((t) => t.sessionId === sessionId) ? "tab" : "panelTab";
          title = res.knownTabs.find((t) => t.sessionId === sessionId)?.title ?? "active session";
          reason = res.reason;
        }
      } else if (res.ambiguous && res.ambiguous.length) {
        warnings.push(`Cannot tell which tab is active (${res.reason}). Pick a session to pin it.`);
      }

      // Hold the on-screen session only when the focused tab is NOT Claude
      // (non-Claude focus, no active tab for a tick, stale sidebar hint, locked
      // db). When a focused Claude tab is unresolved — a blank new session, or
      // genuinely ambiguous same-titled tabs — showing empty states is correct
      // and the previous session must not leak through.
      if (
        !sessionId &&
        !activeIsClaude &&
        this.stickySessionId &&
        findTranscript(this.stickySessionId, cwd)
      ) {
        sessionId = this.stickySessionId;
        title = this.stickyTitle ?? "active session";
        source = "process";
        reason = res.fromSidebar
          ? "holding current session over a stale sidebar selection"
          : res.activeTabIsOther
            ? "keeping session while a non-Claude tab has focus"
            : "holding current session while tab tracking is unavailable";
      }

      // First load, no sticky, focus elsewhere: accept the weak sidebar hint,
      // unless it names a session that is neither running nor on disk.
      if (!sessionId && !activeIsClaude && res.sessionId) {
        const hintKnown =
          live.some((s) => s.sessionId === res.sessionId) ||
          !!findTranscript(res.sessionId, cwd);
        if (hintKnown || !busy) {
          sessionId = res.sessionId;
          title = "active session";
          source = res.fromSidebar ? "process" : "tab";
          reason = res.reason;
        } else {
          sessionId = busy.sessionId;
          title = busy.name ?? busy.sessionId;
          source = "process";
          reason = "following the running session over a stale sidebar selection";
        }
      }

      // A stale persisted tab id, or a title guess that landed on a
      // transcript-less tab while another session runs, must not win over the
      // session that is actually running.
      if (sessionId && busy && busy.sessionId !== sessionId && !this.pinnedSessionId) {
        const known =
          live.some((s) => s.sessionId === sessionId) || !!findTranscript(sessionId, cwd);
        const guessedOnEmptyTab = !res.fromTabState && !findTranscript(sessionId, cwd);
        if (!known || guessedOnEmptyTab) {
          warnings.push(
            `Showing the running session ${busy.sessionId.slice(0, 8)} instead of an empty one.`,
          );
          sessionId = busy.sessionId;
          title = busy.name ?? busy.sessionId;
          source = "process";
          reason = "following the running session instead of an empty one";
        }
      }

      // Brand-new active Claude tab with a live record: follow it. With none
      // (the usual blank new session) sessionId stays null -> empty panel.
      if (!sessionId && (res.activeClaudeUnknown || staleDirectTab)) {
        const pick = busy ?? live[0];
        if (pick) {
          sessionId = pick.sessionId;
          title = pick.name ?? pick.sessionId;
          status = busy ? "busy" : "idle";
          source = "process";
          if (!busy && live.length) {
            warnings.push("No active Claude tab; showing the most recent session for this workspace.");
          }
        }
      }
    }

    const emptyKnowledge: KnowledgeSnapshot = {
      todos: { items: [], source: "none", errors: [] },
      plan: null,
      memory: [],
      memoryDir: null,
      skills: [],
      background: [],
      workflows: [],
    };

    if (!sessionId) {
      this.current = null;
      return {
        ...emptyKnowledge,
        session: null,
        reason,
        // The Knowledge view's empty state explains itself; do not add a
        // banner that repeats it.
        warnings,
        builtAt: Date.now(),
      };
    }

    const rec = live.find((s) => s.sessionId === sessionId);
    // A record existing is not enough: a crashed CLI can leave its
    // sessions/*.json behind. Require the pid to still be alive.
    const isLive = rec ? pidAlive(rec.pid) : status === "busy";
    status = rec?.status === "busy" ? "busy" : rec ? "idle" : status;

    const transcript = findTranscript(sessionId, cwd);
    if (!transcript && !activeIsClaude) {
      warnings.push(`No transcript on disk for ${sessionId.slice(0, 8)}`);
    }

    this.current = describeSession(sessionId, cwd, transcript, title || sessionId, status, source);
    // Remember what we are showing so a later refresh with focus on a code
    // editor keeps this conversation instead of clearing the panel.
    this.stickySessionId = sessionId;
    this.stickyTitle = title || sessionId;
    this.watchTranscript(transcript);

    let knowledge: KnowledgeSnapshot;
    try {
      const staleMinutes = vscode.workspace
        .getConfiguration(CFG)
        .get<number>("planStaleMinutes", 30);
      knowledge = this.reader.read(sessionId, cwd, transcript, isLive, {
        planStaleMs: Math.max(1, staleMinutes) * 60 * 1000,
      });
    } catch (e) {
      this.log(`knowledge read failed for ${sessionId.slice(0, 8)}: ${String(e)}`);
      warnings.push(`Could not read the task list, plan or memory: ${String(e)}`);
      knowledge = emptyKnowledge;
    }

    // Workflow and Background no longer live here, so there is no process tree
    // to resolve: nothing in this view offers a stop button any more. That work
    // moved to the Context panel, which owns the sections now.

    // The plan's provenance is worth stating: an inferred path is a guess and
    // must not look like a confirmed one.
    if (knowledge.plan && !knowledge.plan.confirmed) {
      warnings.push(
        `Plan path inferred by recency: this session's transcript does not name it, so it may belong to another session.`,
      );
    }

    return {
      ...knowledge,
      session: this.current,
      reason,
      warnings,
      builtAt: Date.now(),
    };
  }

  /** Let the user pin a session explicitly. */
  async pickSession(): Promise<void> {
    const cwd =
      this.pinnedCwd ??
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ??
      process.env.HOME ??
      "/";
    const knownTabs = (await this.tracker.resolveActiveSession()).knownTabs;
    const live = sessionsForCwd(cwd);

    const items: Array<vscode.QuickPickItem & { sessionId: string; cwd?: string }> = [];
    const seen = new Set<string>();
    for (const t of knownTabs) {
      if (seen.has(t.sessionId)) {
        continue;
      }
      seen.add(t.sessionId);
      const rec = live.find((s) => s.sessionId === t.sessionId);
      items.push({
        label: t.title ?? t.sessionId.slice(0, 8),
        description: rec?.status === "busy" ? "running" : undefined,
        sessionId: t.sessionId,
        cwd: rec?.cwd,
      });
    }
    for (const s of live) {
      if (seen.has(s.sessionId)) {
        continue;
      }
      seen.add(s.sessionId);
      items.push({
        label: s.name ?? s.sessionId,
        description: s.status === "busy" ? "running" : undefined,
        sessionId: s.sessionId,
        cwd: s.cwd,
      });
    }

    const follow: vscode.QuickPickItem & { sessionId: string; cwd?: string } = {
      label: "Follow active tab again",
      sessionId: "",
    };
    const pick = await vscode.window.showQuickPick([follow, ...items], {
      title: "Claude Knowledge: select session",
      matchOnDescription: true,
    });
    if (!pick) {
      return;
    }
    if (!pick.sessionId) {
      this.pinnedSessionId = null;
      this.pinnedCwd = undefined;
      this.pinnedTitle = undefined;
      this.log("following active tab again");
    } else {
      this.pinnedSessionId = pick.sessionId;
      this.pinnedTitle = pick.label;
      this.pinnedCwd = pick.cwd;
      this.log(`knowledge pinned to ${pick.sessionId}`);
    }
    await this.refresh();
  }

  private watchPlansDir(): void {
    this.planWatcher?.dispose();
    this.planWatcher = null;
    const dir = path.join(claudeHomeDir(), "plans");
    try {
      const w = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(dir, "*.md"),
      );
      w.onDidChange(() => void this.refresh());
      w.onDidCreate(() => void this.refresh());
      w.onDidDelete(() => void this.refresh());
      this.planWatcher = w;
    } catch (e) {
      // A missing plans directory is normal: not every machine has planned yet.
      this.log(`no plans watcher: ${String(e)}`);
    }
  }

  /**
   * Watch the current session's transcript. Background-task notifications land
   * as queue-operation records, so without this the panel would lag by up to
   * the idle poll interval when an agent finishes.
   */
  private watchTranscript(transcript: string | null): void {
    if (!transcript || this.watchedTranscript === transcript) {
      return;
    }
    this.transcriptWatcher?.dispose();
    this.transcriptWatcher = null;
    this.watchedTranscript = transcript;
    try {
      const w = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(path.dirname(transcript), path.basename(transcript)),
      );
      w.onDidChange(() => void this.refresh());
      w.onDidCreate(() => void this.refresh());
      this.transcriptWatcher = w;
    } catch (e) {
      this.log(`no transcript watcher: ${String(e)}`);
    }
  }

  private startTimer(): void {
    this.stopTimer();
    const tick = async () => {
      const busy = this.lastBusy;
      const cfg = vscode.workspace.getConfiguration(CFG);
      const secs = busy
        ? cfg.get<number>("refreshIntervalBusy", 1)
        : cfg.get<number>("refreshIntervalIdle", 5);
      await this.refresh();
      this.timer = setTimeout(tick, Math.max(1, secs) * 1000);
    };
    this.timer = setTimeout(tick, 1000);
  }

  private startHandshakeWatchdog(): void {
    this.stopHandshakeWatchdog();
    this.handshakeReceived = false;
    this.handshakeTimer = setTimeout(() => {
      if (this.handshakeReceived) {
        return;
      }
      this.log("no ready handshake from knowledge webview; starting refresh anyway");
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

  private stopTimer(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private post(msg: unknown): void {
    const snapshot = msg as { payload?: { session?: { status?: string } } };
    this.lastBusy = snapshot?.payload?.session?.status === "busy";
    void this.view?.webview.postMessage(msg);
  }

  private renderShell(webview: vscode.Webview): string {
    const nonce = nonceOf();
    // shared.css first: the shell, section chrome and theme variables are
    // defined once there, and knowledge.css builds on them.
    const sharedUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "shared.css"),
    );
    const cssUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "knowledge.css"),
    );
    const jsUri = webview.asWebviewUri(
      vscode.Uri.joinPath(this.context.extensionUri, "media", "knowledge.js"),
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
<title>Claude Knowledge</title>
</head>
<body>
  <div id="app" class="app">
    <div class="loading">Waiting for Claude Code…</div>
  </div>
  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;
  }
}
