import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import * as os from "os";

/**
 * Tracks the active Claude Code tab so the panel follows tab switches.
 *
 * The official extension persists its tab -> session mapping in workspaceState:
 *   - key `Anthropic.claude-code` -> `{ panelTabSessions: [{sessionId, title}] }`
 *   - key `memento/webviewView.claudeVSCodeSidebarSecondary`
 *         -> `{ webviewState: "{\"sessionID\":\"...\"}" }`  (sidebar selection)
 *
 * Claude's editor tabs are also visible at runtime through
 * `vscode.window.tabGroups`: their input is a `TabInputWebview` whose viewType
 * contains "claudeVSCodePanel". That runtime view is preferred over the db
 * because we share a process with the official extension, so a tab switch is
 * observable immediately without polling SQLite.
 *
 * `TabInputWebview` does not carry the session id, so a tab is bridged to its
 * session by matching the tab title against the persisted `panelTabSessions`
 * titles. When that match is ambiguous we report it instead of guessing.
 */

/** A tab entry persisted by the official extension. */
export interface PanelTabEntry {
  sessionId: string;
  title?: string;
  fullEditor?: boolean;
  /**
   * True when Claude Code inferred this title from the conversation rather
   * than the user naming it. The official extension excludes inferred entries
   * from title->session lookups, because an inferred title is regenerated as
   * the conversation evolves and is not a stable identity.
   */
  inferred?: boolean;
}

/** Result of resolving which session the panel should show. */
export interface ActiveSessionResolution {
  sessionId: string | null;
  /** Non-null when more than one tab could be the active one. */
  ambiguous: string[] | null;
  /** Human explanation of how the session was resolved. */
  reason: string;
  /** Every persisted Claude tab, for the manual picker. */
  knownTabs: PanelTabEntry[];
  /**
   * True when the focused tab is something other than a Claude tab (a code
   * editor, a settings page). That does not end the conversation, so the panel
   * should keep its last session rather than re-resolving to a guess.
   */
  activeTabIsOther: boolean;
  /**
   * True when the focused tab IS a Claude webview, but its title could not be
   * matched to a persisted session yet (a brand-new conversation whose tab
   * state has not been written, or a tab Claude is renaming before the memento
   * catches up).
   *
   * The caller must NOT fall through to an arbitrary live session here: that
   * showed the previous conversation (or a busier one) on a blank tab. A
   * rename is recognisable because the tab's new title equals that session's
   * generated `ai-title`; anything else is a new conversation and belongs on
   * the empty state.
   *
   * The third state — no active tab at all (focus transitioning between
   * windows) — must NOT be treated as this: doing so made the panel jump to
   * live[0] for one tick when a window was closing, which flashed the view.
   */
  activeClaudeUnknown: boolean;
  /**
   * The focused Claude tab's label, when one is focused. Lets the caller
   * recognise a tab Claude is mid-rename (its label equals the conversation's
   * generated title) without re-reading `vscode.window.tabGroups`.
   */
  activeTabTitle?: string | null;
  /**
   * True when `sessionId` came from the official sidebar memento fallback, not
   * from the focused Claude tab. This is a WEAK signal: while a window opens or
   * closes there are brief ticks with no active tab at all, and the sidebar
   * memento can name a different, older conversation. Treating it as
   * authoritative in that moment (it used to arrive with activeTabIsOther
   * =false, indistinguishable from a real active-tab hit) flipped the panel to
   * that other session for one tick and back — the flicker. A caller that is
   * already showing a live session must hold it rather than switch to this.
   */
  fromSidebar: boolean;
  /**
   * True when the focused tab itself is a Claude webview — whether or not its
   * session could be identified (exact / ambiguous / brand-new all count).
   * A fresh, not-yet-persisted session sets this with a null sessionId. The
   * caller must then show an EMPTY panel rather than holding the previous
   * session: switching onto a "New session" tab must not show old data.
   * A sidebar fallback or a non-Claude/absent active tab leaves this false.
   */
  activeIsClaude: boolean;
  /**
   * True when `sessionId` came from the focused tab's own persisted
   * `state.sessionID` rather than from matching its title.
   *
   * This is the direct binding: VS Code stores each webview tab's serialized
   * state in the editor memento, and Claude Code puts the session id there.
   * It disambiguates tabs that share a title ("Claude Code") and does not
   * change when Claude renames the tab mid-conversation.
   */
  fromTabState: boolean;
}

const PANEL_TAB_KEY = "Anthropic.claude-code";
const SIDEBAR_MEMENTO_KEYS = [
  "memento/webviewView.claudeVSCodeSidebarSecondary",
  "memento/webviewView.claudeVSCodeSidebar",
];
const CLAUDE_PANEL_VIEWTYPE = "claudeVSCodePanel";
/** VS Code's serialized editor grid, including each webview's own state. */
const EDITOR_MEMENTO_KEY = "memento/workbench.parts.editor";

interface PersistedEditorTab {
  /** 1-based editor group (view column) the tab lives in. */
  column: number;
  /** Position inside that group. */
  index: number;
  title: string;
  sessionId?: string;
}

/** The subset of `node:sqlite` this module uses. */
type SqliteModule = {
  DatabaseSync: new (p: string, opts?: { readOnly?: boolean }) => any;
};

export class TabTracker {
  private changeEmitter = new vscode.EventEmitter<void>();
  /** Fires when the active Claude tab may have changed. */
  readonly onDidChange = this.changeEmitter.event;

  private disposables: vscode.Disposable[] = [];
  /**
   * folder uri -> its state.vscdb paths, most recently written first.
   *
   * A folder can have MORE than one storage directory: VS Code leaves the old
   * one behind when the folder is retargeted or a profile is copied, and the
   * abandoned db keeps Claude's old tab list and old session bindings forever.
   * Reading whichever directory readdir happened to return first meant the
   * panel could read last week's database while the window was using this
   * week's: the focused tab was unresolvable in it and the panel fell over to
   * the busy session — in hk_stock, a `claude -p` run — instead of the tab on
   * screen. The newest mtime is the live one.
   */
  private workspaceDbCache: Map<string, string[]> | null = null;
  private dbCacheBuiltAt = 0;
  /** Set when a sqlite read failed for a non-lock reason, so we back off. */
  private sqliteBroken = false;
  /** When the last sqlite failure happened, for the retry backoff. */
  private sqliteBrokenAt = 0;
  /** undefined until first load; null once `node:sqlite` proved unloadable. */
  private sqliteModule: SqliteModule | null | undefined = undefined;
  /**
   * Sticky: `node:sqlite` is absent from this host (Node < 22.5, which is what
   * the declared VS Code engine ships). The module cannot appear while the
   * process runs, so this flag must survive the 2s `sqliteBroken` reset.
   */
  private sqliteUnavailable = false;
  /**
   * Last successfully read value per `dbPath|key`.
   *
   * VS Code locks state.vscdb while opening a new window; a single read-only
   * open then fails with SQLITE_BUSY. Returning null in that moment used to
   * make the active Claude tab unresolvable, which churned the panel's session
   * identity, cleared it and forced a full reparse when the lock cleared. A
   * value that was correct one refresh ago is a far better answer than null,
   * so the last good read survives transient lock failures.
   */
  private lastGoodDbValues = new Map<string, string>();

  constructor(private readonly log: (msg: string) => void) {}

  private started = false;

  start(): void {
    // Idempotent: resolveWebviewView runs again whenever a hidden webview is
    // recreated, and the tracker is long-lived and shared, so registering here
    // without a guard would stack one listener pair per recreation and fire
    // several refreshes per tab change.
    if (this.started) {
      return;
    }
    this.started = true;
    this.disposables.push(
      vscode.window.tabGroups.onDidChangeTabs((e) => {
        if (e.closed.length || e.changed.length || e.opened.length) {
          this.changeEmitter.fire();
        }
      }),
      vscode.window.tabGroups.onDidChangeTabGroups(() => {
        this.changeEmitter.fire();
      }),
    );
  }

  dispose(): void {
    this.disposables.forEach((d) => d.dispose());
    this.changeEmitter.dispose();
  }

  /** True when a tab input belongs to the official Claude extension. */
  static isClaudeTab(input: unknown): boolean {
    return (
      input instanceof vscode.TabInputWebview &&
      typeof input.viewType === "string" &&
      input.viewType.includes(CLAUDE_PANEL_VIEWTYPE)
    );
  }

  /**
   * Resolve the session the panel should show.
   *
   * @param cwd The active workspace folder. Tab/session mementos are read from
   * EVERY workspace's state.vscdb, but the default title "Claude Code" is
   * reused for a fresh session in every project, so matching it across
   * workspaces manufactured a false ambiguity (one real tab in this workspace
   * plus two same-titled tabs in other projects). When `cwd` is given the
   * persisted lookups are restricted to that workspace's db.
   */
  async resolveActiveSession(cwd?: string): Promise<ActiveSessionResolution> {
    const dbPaths = cwd ? this.dbPathsForCwd(cwd) : this.getWorkspaceDbPaths();
    const knownTabs = await this.readPanelTabs(dbPaths);

    // 1. Runtime: which tab is focused right now.
    const groups = vscode.window.tabGroups.all;
    const activeGroupIndex = groups.findIndex((g) => g.isActive);
    const activeGroup = activeGroupIndex >= 0 ? groups[activeGroupIndex] : undefined;
    const activeTab = activeGroup?.activeTab;
    if (activeTab && TabTracker.isClaudeTab(activeTab.input)) {
      const title = activeTab.label;

      // Direct binding first: VS Code persists each webview tab's serialized
      // input (including `state.sessionID`) in the editor memento. Two tabs
      // titled "Claude Code" are distinguishable there, and a rename does not
      // invalidate the binding.
      const direct = this.resolveTabSessionId(
        {
          column: activeGroupIndex + 1,
          index: activeGroup ? activeGroup.tabs.indexOf(activeTab) : -1,
          title,
        },
        this.readEditorTabs(dbPaths),
      );
      if (direct) {
        return {
          sessionId: direct,
          ambiguous: null,
          reason: `active tab session ${direct.slice(0, 8)}`,
          knownTabs,
          activeTabIsOther: false,
          activeClaudeUnknown: false,
          fromSidebar: false,
          activeIsClaude: true,
          fromTabState: true,
        };
      }

      // Fall back to title matching. Inferred titles are regenerated as the
      // conversation evolves, so they are not an identity — the official
      // extension excludes them for the same reason.
      const matchable = knownTabs.filter((t) => t.inferred !== true);
      const exact = matchable.filter((t) => t.title === title);
      if (exact.length === 1) {
        return {
          sessionId: exact[0].sessionId,
          ambiguous: null,
          reason: `active tab "${title}"`,
          knownTabs,
          activeTabIsOther: false,
          activeClaudeUnknown: false,
          fromSidebar: false,
          activeIsClaude: true,
          fromTabState: false,
        };
      }
      if (exact.length > 1) {
        return {
          sessionId: null,
          ambiguous: exact.map((t) => t.sessionId),
          reason: `${exact.length} tabs share the title "${title}"`,
          knownTabs,
          activeTabIsOther: false,
          activeClaudeUnknown: false,
          fromSidebar: false,
          activeIsClaude: true,
          fromTabState: false,
        };
      }
      // Title not persisted yet; try a prefix match as a fallback.
      const prefix = title.slice(0, 24);
      const fuzzy = matchable.filter((t) => t.title && t.title.startsWith(prefix));
      if (fuzzy.length === 1) {
        return {
          sessionId: fuzzy[0].sessionId,
          ambiguous: null,
          reason: `active tab "${title}" (prefix match)`,
          knownTabs,
          activeTabIsOther: false,
          activeClaudeUnknown: false,
          fromSidebar: false,
          activeIsClaude: true,
          fromTabState: false,
        };
      }
      return {
        sessionId: null,
        ambiguous: null,
        reason: `active Claude tab "${title}" has no persisted session`,
        knownTabs,
        activeTabIsOther: false,
        activeClaudeUnknown: true,
        activeTabTitle: title,
        fromSidebar: false,
        activeIsClaude: true,
        fromTabState: false,
      };
    }

    // A different tab has focus (a code editor, settings). The conversation is
    // still the one that was active; flag it so the caller keeps its session.
    const activeTabIsOther = !!activeTab;

    // 2. Whatever the official sidebar is showing (same workspace only).
    const sidebarSession = await this.readSidebarSession(dbPaths);
    if (sidebarSession) {
      return {
        sessionId: sidebarSession,
        ambiguous: null,
        reason: "official sidebar selection",
        knownTabs,
        activeTabIsOther,
        activeClaudeUnknown: false,
        fromSidebar: true,
        activeIsClaude: false,
        fromTabState: false,
      };
    }

    return {
      sessionId: null,
      ambiguous: null,
      reason: "no active Claude tab or sidebar selection",
      knownTabs,
      activeTabIsOther,
      activeClaudeUnknown: false,
      fromSidebar: false,
      activeIsClaude: false,
      fromTabState: false,
    };
  }

  /** Claude tabs visible at runtime, with their labels. */
  listRuntimeTabs(): Array<{ label: string; isActive: boolean }> {
    const out: Array<{ label: string; isActive: boolean }> = [];
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        if (TabTracker.isClaudeTab(tab.input)) {
          out.push({ label: tab.label, isActive: tab.isActive });
        }
      }
    }
    return out;
  }

  /**
   * State.vscdb paths that belong to the given workspace folder. Falls back to
   * every db when no folder matches (e.g. a multi-root .code-workspace whose
   * storage key is the workspace file, not a folder), so resolution never gets
   * stricter than the data supports. One db per folder: when a folder has a
   * leftover duplicate storage directory (see `workspaceDbCache`), only the
   * most recently written one is used.
   */
  private dbPathsForCwd(cwd: string): string[] {
    // Builds/refreshes the folder->path cache as a side effect.
    const all = this.getWorkspaceDbPaths();
    const matched: string[] = [];
    for (const [folder, paths] of this.workspaceDbCache ?? []) {
      if (folder && sameFsPath(folder, cwd) && paths.length) {
        matched.push(paths[0]);
      }
    }
    return matched.length ? matched : all;
  }

  /** Read `panelTabSessions` from the given workspace storage db paths. */
  private async readPanelTabs(dbPaths?: string[]): Promise<PanelTabEntry[]> {
    const entries: PanelTabEntry[] = [];
    // The same session can be listed in more than one db of a duplicated
    // folder. Searches read the newest db first, so its entry — the current
    // one — wins and the abandoned copy cannot add a duplicate (which would
    // turn a clean title match into a false "ambiguous" one).
    const seen = new Set<string>();
    for (const dbPath of dbPaths ?? this.getWorkspaceDbPaths()) {
      const value = this.readDbValue(dbPath, PANEL_TAB_KEY);
      if (!value) {
        continue;
      }
      try {
        const parsed = JSON.parse(value);
        const tabs = Array.isArray(parsed?.panelTabSessions)
          ? parsed.panelTabSessions
          : [];
        for (const t of tabs) {
          if (t && typeof t.sessionId === "string" && !seen.has(t.sessionId)) {
            seen.add(t.sessionId);
            entries.push({
              sessionId: t.sessionId,
              title: typeof t.title === "string" ? t.title : undefined,
              fullEditor: t.fullEditor === true,
              inferred: t.inferred === true,
            });
          }
        }
      } catch (e) {
        this.log(`panelTabSessions unparseable in ${dbPath}: ${String(e)}`);
      }
    }
    return entries;
  }

  /**
   * Claude editor tabs as VS Code persisted them, with the session id each
   * webview wrote into its own state.
   *
   * `TabInputWebview` exposes only `viewType`, but the editor memento keeps the
   * serialized input — including `state.sessionID` — for every tab. That makes
   * two tabs titled "Claude Code" distinguishable, and survives a rename.
   *
   * The memento is written on editor state changes (open/close/move/focus), so
   * it can lag a session switch inside one tab; callers validate the id against
   * the live session records before trusting it.
   */
  private readEditorTabs(dbPaths: string[]): PersistedEditorTab[] {
    for (const dbPath of dbPaths) {
      const value = this.readDbValue(dbPath, EDITOR_MEMENTO_KEY);
      if (!value) {
        continue;
      }
      let grid: any;
      try {
        grid = JSON.parse(value);
      } catch {
        continue;
      }
      const root = editorGridRoot(grid);
      if (!root) {
        continue;
      }
      const leaves: any[] = [];
      collectGridLeaves(root, leaves);
      const tabs: PersistedEditorTab[] = [];
      leaves.forEach((leaf, columnIndex) => {
        const editors = Array.isArray(leaf?.data?.editors) ? leaf.data.editors : [];
        editors.forEach((editor: any, index: number) => {
          let input = editor?.value;
          if (typeof input === "string") {
            try {
              input = JSON.parse(input);
            } catch {
              input = null;
            }
          }
          if (!input || typeof input !== "object") {
            return;
          }
          if (!String(input.viewType ?? "").includes(CLAUDE_PANEL_VIEWTYPE)) {
            return;
          }
          let state = input.state;
          if (typeof state === "string") {
            try {
              state = JSON.parse(state);
            } catch {
              state = null;
            }
          }
          const sessionId =
            state && typeof state.sessionID === "string" ? state.sessionID : undefined;
          tabs.push({
            column: columnIndex + 1,
            index,
            title: String(input.title ?? ""),
            sessionId,
          });
        });
      });
      if (tabs.length) {
        return tabs;
      }
    }
    return [];
  }

  /**
   * Match the focused runtime tab to its persisted editor entry.
   *
   * Position is tried first because the grid order is stable while the tab is
   * open; title-only matching follows for a drifted grid (a tab opened since
   * the memento was last written).
   */
  private resolveTabSessionId(
    active: { column: number; index: number; title: string },
    tabs: PersistedEditorTab[],
  ): string | null {
    const withId = tabs.filter((t) => !!t.sessionId);
    if (!withId.length) {
      return null;
    }
    const atPosition = withId.find(
      (t) => t.column === active.column && t.index === active.index && t.title === active.title,
    );
    if (atPosition?.sessionId) {
      return atPosition.sessionId;
    }
    const inColumn = withId.filter(
      (t) => t.column === active.column && t.title === active.title,
    );
    if (inColumn.length === 1) {
      return inColumn[0].sessionId!;
    }
    const byTitle = withId.filter((t) => t.title === active.title);
    if (byTitle.length === 1) {
      return byTitle[0].sessionId!;
    }
    return null;
  }

  /** Read the session id the official sidebar currently shows. */
  private async readSidebarSession(dbPaths?: string[]): Promise<string | null> {
    for (const dbPath of dbPaths ?? this.getWorkspaceDbPaths()) {
      for (const key of SIDEBAR_MEMENTO_KEYS) {
        const value = this.readDbValue(dbPath, key);
        if (!value) {
          continue;
        }
        try {
          const outer = JSON.parse(value);
          const inner = outer?.webviewState
            ? JSON.parse(outer.webviewState)
            : null;
          if (inner && typeof inner.sessionID === "string") {
            return inner.sessionID;
          }
        } catch {
          /* keep looking */
        }
      }
    }
    return null;
  }

  /**
   * Every `state.vscdb` under the workspaceStorage root.
   *
   * The directory names are opaque hashes, so we scan the root and map each db
   * back to the workspace folder named in its sibling `workspace.json`.
   * Cached briefly because this runs on every refresh.
   *
   * Searches that cannot name a folder (the no-`cwd` fallback) read every
   * match, most recently written first; `dbPathsForCwd` narrows a known
   * folder to its newest db only.
   */
  private getWorkspaceDbPaths(): string[] {
    const now = Date.now();
    // A module that cannot be loaded at all is sticky for the process, so it
    // is never retried and never reaches the backoff below.
    if (this.sqliteUnavailable) {
      return this.cachedDbPaths();
    }
    // A hard sqlite failure backs off briefly so a broken reader does not
    // throw on every refresh; transient SQLITE_BUSY never reaches this flag
    // (readDbValue retries and serves the last good value instead).
    if (this.sqliteBroken && now - this.sqliteBrokenAt < 2_000) {
      return this.cachedDbPaths();
    }
    if (this.sqliteBroken) {
      this.sqliteBroken = false;
      this.log("retrying sqlite after backoff");
    }
    if (this.workspaceDbCache && now - this.dbCacheBuiltAt < 10_000) {
      return this.cachedDbPaths();
    }

    const seen = new Map<string, Array<{ path: string; mtime: number }>>();
    const root = this.workspaceStorageRoot();
    if (root) {
      let dirs: string[] = [];
      try {
        dirs = fs.readdirSync(root);
      } catch {
        dirs = [];
      }
      for (const dir of dirs) {
        const dbPath = path.join(root, dir, "state.vscdb");
        if (!fileExists(dbPath)) {
          continue;
        }
        const folder = this.readWorkspaceFolder(path.join(root, dir)) ?? dir;
        const list = seen.get(folder) ?? [];
        // mtime, not readdir order: an abandoned duplicate can sort anywhere.
        let mtime = 0;
        try {
          mtime = fs.statSync(dbPath).mtimeMs;
        } catch {
          /* keep 0, which sorts last */
        }
        list.push({ path: dbPath, mtime });
        seen.set(folder, list);
      }
    }
    const cache = new Map<string, string[]>();
    for (const [folder, list] of seen) {
      list.sort((a, b) => b.mtime - a.mtime);
      cache.set(
        folder,
        list.map((e) => e.path),
      );
    }
    this.workspaceDbCache = cache;
    this.dbCacheBuiltAt = now;
    return this.cachedDbPaths();
  }

  /** All cached db paths, newest per folder first, flattened. */
  private cachedDbPaths(): string[] {
    if (!this.workspaceDbCache) {
      return [];
    }
    const out: string[] = [];
    for (const list of this.workspaceDbCache.values()) {
      out.push(...list);
    }
    return out;
  }

  private readWorkspaceFolder(dir: string): string | null {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(dir, "workspace.json"), "utf8"));
      const raw = parsed?.folder ?? parsed?.workspace;
      if (typeof raw === "string") {
        return raw.replace(/^file:\/\//, "");
      }
    } catch {
      /* not every entry has workspace.json */
    }
    return null;
  }

  /** Workspace storage root for the running VS Code variant. */
  private workspaceStorageRoot(): string | null {
    const home = os.homedir();
    const candidates =
      process.platform === "darwin"
        ? [
            path.join(home, "Library", "Application Support", "Code", "User", "workspaceStorage"),
            path.join(home, "Library", "Application Support", "Code - Insiders", "User", "workspaceStorage"),
            path.join(home, "Library", "Application Support", "VSCodium", "User", "workspaceStorage"),
            path.join(home, "Library", "Application Support", "Cursor", "User", "workspaceStorage"),
          ]
        : process.platform === "win32"
          ? [
              path.join(home, "AppData", "Roaming", "Code", "User", "workspaceStorage"),
              path.join(home, "AppData", "Roaming", "Code - Insiders", "User", "workspaceStorage"),
            ]
          : [
              path.join(home, ".config", "Code", "User", "workspaceStorage"),
              path.join(home, ".config", "Code - Insiders", "User", "workspaceStorage"),
              path.join(home, ".config", "VSCodium", "User", "workspaceStorage"),
            ];
    for (const c of candidates) {
      if (dirExists(c)) {
        return c;
      }
    }
    return null;
  }

  /**
   * Load `node:sqlite` once. Returns null when the module does not exist in
   * this host, which is permanent per process — so it is cached as null and
   * never retried, and the failure is logged exactly once here.
   */
  private getSqlite(): SqliteModule | null {
    if (this.sqliteModule !== undefined) {
      return this.sqliteModule;
    }
    try {
      this.sqliteModule = require("node:sqlite") as SqliteModule;
    } catch (e) {
      this.sqliteModule = null;
      this.sqliteUnavailable = true;
      this.log(`node:sqlite unavailable (${String(e)}); tab tracking degraded`);
    }
    return this.sqliteModule;
  }

  /**
   * Read a single key from a VS Code state db.
   *
   * Uses Node's built-in sqlite (`node:sqlite`, available from Node 22.5+) so
   * there is no native dependency and nothing is spawned. Where that module
   * does not exist (the declared VS Code engine ships Node 20) the load is
   * guarded: reads return the stale/empty fallback rather than throwing.
   *
   * The db is opened **read-only directly**, without copying. VS Code holds
   * these files open in WAL mode, and a read-only connection still sees the
   * committed content, so the temp-copy the first version did was pure waste:
   * it ran 3x per workspace db on every refresh (48 file copies, ~5MB) at the
   * 1s busy interval. Measured: the copy changed nothing about which keys were
   * readable.
   *
   * A single read failure backs off briefly, but it is retried on the next
   * db-cache expiry rather than being permanent. A module that cannot be
   * loaded at all is different: it is sticky for the process and never retried.
   */
  private readDbValue(dbPath: string, key: string): string | null {
    const cacheKey = dbPath + "|" + key;
    const stale = this.lastGoodDbValues.get(cacheKey) ?? null;

    // A missing module is permanent for the process; serve stale forever
    // rather than letting the require throw through resolveActiveSession().
    if (this.sqliteUnavailable) {
      return stale;
    }

    // Hard-failure backoff (e.g. an unusable reader). A transient lock never
    // sets this; but if it is set, serve stale rather than null so the active
    // tab stays resolvable while we wait.
    if (this.sqliteBroken && Date.now() - this.sqliteBrokenAt < 2_000) {
      return stale;
    }

    const sqlite = this.getSqlite();
    if (!sqlite) {
      return stale;
    }

    // VS Code takes the state.vscdb write lock while opening a new window; the
    // lock clears within milliseconds. Retry briefly instead of returning null,
    // which used to make the Claude tab unresolvable and clear/flicker the
    // panel for the whole (formerly 30s) degradation window.
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      let db: any;
      try {
        db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
        const row = db
          .prepare("SELECT value FROM ItemTable WHERE key = ? LIMIT 1")
          .get(key);
        const value = row && typeof row.value === "string" ? row.value : null;
        // Only non-null reads are cached: an absent key can appear later
        // (panelTabSessions is written the first time a tab is opened).
        if (value !== null) {
          this.lastGoodDbValues.set(cacheKey, value);
        }
        this.sqliteBroken = false;
        return value;
      } catch (e) {
        lastErr = e;
        if (!isBusyError(e) || attempt === 3) {
          break;
        }
        sleepMs(8);
      } finally {
        try {
          db?.close?.();
        } catch {
          /* ignore */
        }
      }
    }

    // A lock failure is ordinary and self-heals on the next refresh: do not
    // set the hard-failure flag (that used to disable reads for 30s), just
    // serve the last good value. Only a genuinely unusuable reader degrades.
    if (!isBusyError(lastErr)) {
      this.sqliteBroken = true;
      this.sqliteBrokenAt = Date.now();
      this.log(`sqlite read failed (${String(lastErr)}); tab tracking degraded`);
    }
    return stale;
  }
}

/** Flatten VS Code's serialized editor grid to its leaves, left to right. */
function collectGridLeaves(node: any, out: any[]): void {
  if (!node || typeof node !== "object") {
    return;
  }
  if (node.type === "branch" && Array.isArray(node.data)) {
    for (const child of node.data) {
      collectGridLeaves(child, out);
    }
    return;
  }
  if (node.type === "leaf") {
    out.push(node);
  }
}

function isBusyError(e: unknown): boolean {
  return /locked|busy/i.test(String((e as Error)?.message ?? e));
}

/** Block the current thread for a few ms; used only between lock retries. */
function sleepMs(ms: number): void {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      /* spin */
    }
  }
}

/**
 * The root of VS Code's serialized editor grid.
 *
 * The memento's outer value is a flat map whose ONLY key is the literal string
 * `"editorpart.state"` (a dot in the key, not a nested object). Dot-path access
 * (`grid.editorpart.state`) therefore never matched, so every tab lookup fell
 * through to title matching — and since every fresh session is titled "Claude
 * Code", that fallback usually failed and the panel guessed. Both shapes are
 * accepted so an older or newer VS Code that nests the object still works.
 */
function editorGridRoot(grid: any): any {
  const flat = grid?.["editorpart.state"];
  const nested = grid?.editorpart?.state;
  return flat?.serializedGrid?.root ?? nested?.serializedGrid?.root ?? null;
}

function fileExists(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function dirExists(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Canonicalise a filesystem path for comparison. workspace.json stores the
 * folder URI-encoded and with a `file://` prefix in some builds
 * (`Desktop/ai%20trading`), while the extension sees plain `/Desktop/ai
 * trading`, so decode + resolve + realpath are all required or same-workspace
 * lookups silently miss.
 */
function normFsPath(p: string): string {
  let s = p;
  try {
    s = decodeURIComponent(s);
  } catch {
    /* not URI-encoded */
  }
  s = s.replace(/^file:\/\//, "");
  try {
    return fs.realpathSync(s);
  } catch {
    return path.resolve(s);
  }
}

/**
 * Identity check for two filesystem paths, including the workspace folder
 * recorded in workspace.json.
 *
 * Windows paths are case-insensitive, so `C:\Dev\App` and `c:\dev\app` are the
 * same folder; comparing them literally used to miss the match and make
 * dbPathsForCwd() fall back to every workspace db. POSIX paths stay
 * case-sensitive because there those spellings really are different folders.
 */
function sameFsPath(a: string, b: string): boolean {
  const pa = normFsPath(a);
  const pb = normFsPath(b);
  return process.platform === "win32" ? pa.toLowerCase() === pb.toLowerCase() : pa === pb;
}
