/**
 * The open-session-tab cap: when more session tabs are open than
 * `claudeUiTweaks.maxOpenSessionTabs` allows, close the least recently active
 * ones.
 *
 * This half of the extension patches nothing. It works through the public tab
 * API (`vscode.window.tabGroups`), so it applies immediately — no reload, no
 * dependency on how the official extension lays out its panel — and an
 * official update can only change which tabs exist, never break the watcher.
 *
 * The tab is a Claude session when its webview input reports the official
 * conversation panel's type, `claudeVSCodePanel` (the plan preview,
 * `claudePlanPreview`, is a different type and is never touched). The tab API
 * reports webview inputs by the main process's handle, which prefixes the
 * declared type — `mainThreadWebview-claudeVSCodePanel` — so both spellings
 * are accepted; `describeSessionTabTypes` is the tripwire if that format
 * changes again.
 *
 * Scoping: the tab API is per window, and the official session list queries
 * sessions by the window's workspace folder, so the session tabs of this
 * window are this window's project's sessions. Counting them all *is* the
 * project scoping; other windows are never touched.
 *
 * The LRU has a blind spot the tab API cannot see: which session is still
 * generating. The sidebar's status light knows, but it lives inside the
 * official panel's webview where no other extension can reach it, so the
 * proxy is the conversation's own transcript: a live turn appends to it
 * continuously, and `session-titles.ts` + `projects.ts` join a tab's label to
 * its file to ask "is THIS one hot?" — per session, never project-wide, or
 * the conversation the user is typing into right now would freeze the cap
 * forever.
 */
import * as vscode from "vscode";
import type { Log } from "../log";
import { matchesTitle } from "../session-titles";
import type { SessionFile } from "./projects";
import { victimsOf } from "./select";

/** The official conversation panel's declared webview view type. */
const VIEW_TYPE = "claudeVSCodePanel";
/**
 * How the tab API actually spells it: the main process's webview handle, not
 * the type the panel was created with. Accept both.
 */
const HANDLE_PREFIX = "mainThreadWebview-";

function isSessionViewType(viewType: string): boolean {
  return viewType === VIEW_TYPE || viewType === HANDLE_PREFIX + VIEW_TYPE;
}

/**
 * Every webview view type currently open, as the tab API reports it, with
 * counts. One line at registration and in the compatibility command: if the
 * cap ever goes quiet again, this is the line that says what the tabs call
 * themselves now.
 */
export function describeSessionTabTypes(): string {
  const types = new Map<string, number>();
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (tab.input instanceof vscode.TabInputWebview) {
        types.set(tab.input.viewType, (types.get(tab.input.viewType) ?? 0) + 1);
      }
    }
  }
  const parts = [...types].map(([type, n]) => `${type}×${n}`);
  return parts.length > 0 ? parts.join(", ") : "no webview tabs open";
}

export interface SessionTabsOptions {
  /** How many session tabs may stay open; 0 turns the cap off. */
  cap: () => number;
  /**
   * The transcript files of this window's project: titles and last-write per
   * session. Empty when nothing can be read — the busy check then finds no
   * session busy and the cap falls back to recency alone.
   */
  sessionFiles: () => SessionFile[];
  log: Log;
}

/** A transcript written more recently than this means a turn may be live. */
const BUSY_MS = 45_000;
/** While over the cap with only busy candidates, re-check at this cadence. */
const RETRY_MS = 8_000;

/**
 * Watches tabs until disposed. Enforcing starts only after the user touches a
 * session tab — opens one, or brings one to the front — which is also how a
 * pile of already-open sessions gets past the cap: the session list re-reveals
 * an existing tab rather than creating a new one, so "I opened it" often fires
 * no `opened` event at all. At activation the watcher has seen no activity and
 * cannot know which restored tab is the least recently used, so it closes
 * nothing on a guess; a window load never rearranges tabs by itself.
 */
export function watchSessionTabs({
  cap,
  sessionFiles,
  log,
}: SessionTabsOptions): vscode.Disposable {
  // The tab API exposes no recency and Tab objects cannot be compared across
  // events, so ordering is ours: a counter bumped when a tab opens or becomes
  // active. A Map (not a WeakMap) because the policy has to enumerate it;
  // entries for closed tabs are dropped in the same event that closes them.
  const lastUsed = new Map<vscode.Tab, number>();
  let tick = 0;
  let closing = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let lastIdleLog: string | null = null;

  const isSession = (tab: vscode.Tab): boolean =>
    tab.input instanceof vscode.TabInputWebview && isSessionViewType(tab.input.viewType);

  const sessionTabs = (): vscode.Tab[] => {
    const tabs: vscode.Tab[] = [];
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) if (isSession(tab)) tabs.push(tab);
    }
    return tabs;
  };

  /**
   * Is THIS tab's conversation still producing output? Only the matched
   * transcript's own mtime counts — a project-wide check would freeze the cap
   * whenever any session, including the one the user is typing into, is live.
   */
  const isBusy = (tab: vscode.Tab, files: readonly SessionFile[]): boolean => {
    const now = Date.now();
    return files.some(
      (file) =>
        now - file.mtimeMs < BUSY_MS && matchesTitle(tab.label, file.titles),
    );
  };

  log(`session tab detection: ${describeSessionTabTypes()}`);

  /**
   * One pass. Debounced, and the close awaits settle first: the host opens a
   * session tab and wires it up in separate steps, so acting inside the event
   * would race the tab that is about to become the one the user is looking at.
   */
  const enforce = async (): Promise<void> => {
    if (closing) return;
    const limit = cap();
    const tabs = sessionTabs();

    if (tabs.length === 0) {
      // A touch scheduled this pass, yet no tab matched. That is a detection
      // failure, not an empty desk: say what the webview tabs call themselves.
      const webviewTypes = describeSessionTabTypes();
      if (webviewTypes !== "no webview tabs open") {
        log(`session-tab cap found no session tabs; webview types seen: ${webviewTypes}`);
      }
      return;
    }

    const files = sessionFiles();
    const now = Date.now();

    // Safety net under the title join: a transcript that is hot right now but
    // matches no open tab belongs to a session whose title cannot be read —
    // a brand-new conversation mid-first-turn still shows its placeholder
    // title. Its owner cannot be identified, so nothing may be closed until
    // it is: closing the wrong tab kills a turn the LRU never saw.
    const unattributedHot = files.some(
      (file) =>
        now - file.mtimeMs < BUSY_MS &&
        !tabs.some((tab) => matchesTitle(tab.label, file.titles)),
    );
    if (unattributedHot) {
      const message =
        "session-tab cap deferred: a session of this project is still producing output, but its tab cannot be identified by title";
      if (message !== lastIdleLog) {
        log(message);
        lastIdleLog = message;
      }
      armRetry();
      return;
    }

    const facts = tabs.map((tab, index) => ({
      index,
      lastUsed: lastUsed.get(tab) ?? 0,
      isActive: tab.isActive,
      isPinned: tab.isPinned,
      isPreview: tab.isPreview,
      isDirty: tab.isDirty,
      soleInGroup: tab.group.tabs.length === 1,
      isBusy: isBusy(tab, files),
    }));

    const victims = victimsOf(facts, limit).map((index) => tabs[index]);
    if (victims.length === 0) {
      // Two ways here: at the cap (nothing to do), or over it with every tab
      // protected. Only the second deserves a log line, and only once per
      // identical state, so a pinned pile is a line rather than a stream.
      if (tabs.length > limit) {
        const tally = new Map<string, number>();
        for (const f of facts) {
          const reason = f.isActive
            ? "active"
            : f.isBusy
              ? "running"
              : f.isPinned
                ? "pinned"
                : f.isPreview
                  ? "preview"
                  : f.isDirty
                    ? "dirty"
                    : "sole in group";
          tally.set(reason, (tally.get(reason) ?? 0) + 1);
        }
        const message =
          `session tabs over cap: ${tabs.length} open (cap ${limit}), nothing closable — ` +
          [...tally].map(([reason, n]) => `${reason}×${n}`).join(", ");
        if (message !== lastIdleLog) {
          log(message);
          lastIdleLog = message;
        }
        // A running session is a temporary protection: re-check on a cadence
        // so the cap resolves itself when the turn finishes, without needing
        // another touch.
        if (facts.some((f) => f.isBusy)) armRetry();
      }
      return;
    }
    lastIdleLog = null;

    closing = true;
    try {
      for (const tab of victims) {
        if (sessionTabs().length <= limit) break;
        // A turn can start between the pass and this close; re-check per tab.
        if (isBusy(tab, sessionFiles())) {
          log(`session-tab cap deferred: "${tab.label}" started producing output`);
          armRetry();
          break;
        }
        const attributed = files.some((file) => matchesTitle(tab.label, file.titles));
        try {
          if (await vscode.window.tabGroups.close(tab, true)) {
            lastUsed.delete(tab);
            log(
              `closed session tab "${tab.label}" (cap ${limit})` +
                (attributed ? "" : " [title unmatched]"),
            );
          } else {
            log(`close was refused for session tab "${tab.label}"`);
          }
        } catch (e) {
          log(`could not close session tab "${tab.label}": ${(e as Error).message}`);
        }
      }
    } finally {
      closing = false;
    }
  };

  const schedule = (): void => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void enforce();
    }, 300);
  };

  /**
   * Over the cap with only running sessions left: re-check on a short cadence
   * instead of waiting for the next touch. Cleared by dispose and superseded
   * by any touch-scheduled pass.
   */
  const armRetry = (): void => {
    if (retryTimer || disposed) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void enforce();
    }, RETRY_MS);
  };

  const listener = vscode.window.tabGroups.onDidChangeTabs((e) => {
    if (closing) return;
    let touching = false;
    for (const tab of e.opened) {
      if (isSession(tab)) {
        lastUsed.set(tab, ++tick);
        touching = true;
      }
    }
    for (const tab of e.changed) {
      if (!isSession(tab)) continue;
      // Activation is the recency signal; anything else only fills in tabs
      // the watcher has not met yet (e.g. a tab the user just unpinned).
      if (tab.isActive || !lastUsed.has(tab)) {
        lastUsed.set(tab, ++tick);
        // Bringing a session to the front counts as opening it: the session
        // list re-reveals an existing tab instead of creating one, so a pile
        // of open sessions can grow past the cap without any `opened` event
        // ever firing. The pile is only tidied when the user touches it,
        // which is why a window load never closes tabs on its own.
        if (tab.isActive) touching = true;
      }
    }
    for (const tab of e.closed) lastUsed.delete(tab);
    if (touching) schedule();
  });

  return new vscode.Disposable(() => {
    disposed = true;
    listener.dispose();
    for (const t of [timer, retryTimer]) {
      if (t) clearTimeout(t);
    }
    timer = undefined;
    retryTimer = undefined;
  });
}
