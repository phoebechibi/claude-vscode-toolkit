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
 * The cap is per project: the sidebar's list can open a session of any
 * project into this window, and the tab API offers no way to tell those tabs
 * apart, so a tab is attributed by joining its label against the titles of
 * the transcripts under this window's workspace folders
 * (`session-titles.ts` / `projects.ts`). Unattributable tabs are never
 * counted and never closed.
 */
import * as vscode from "vscode";
import type { Log } from "../log";
import { matchesTitle } from "../session-titles";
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
   * Titles of the conversations that belong to this window's workspace
   * folders, or `null` when they cannot be determined. Only attributed tabs
   * count toward the cap; `null` closes nothing.
   */
  titles: () => string[] | null;
  log: Log;
}

/**
 * Watches tabs until disposed. Enforcing starts only after the user touches a
 * session tab — opens one, or brings one to the front — which is also how a
 * pile of already-open sessions gets past the cap: the session list re-reveals
 * an existing tab rather than creating a new one, so "I opened it" often fires
 * no `opened` event at all. At activation the watcher has seen no activity and
 * cannot know which restored tab is the least recently used, so it closes
 * nothing on a guess; a window load never rearranges tabs by itself.
 */
export function watchSessionTabs({ cap, titles, log }: SessionTabsOptions): vscode.Disposable {
  // The tab API exposes no recency and Tab objects cannot be compared across
  // events, so ordering is ours: a counter bumped when a tab opens or becomes
  // active. A Map (not a WeakMap) because the policy has to enumerate it;
  // entries for closed tabs are dropped in the same event that closes them.
  const lastUsed = new Map<vscode.Tab, number>();
  let tick = 0;
  let closing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let loggedIdle: string | number | null = null;

  const isSession = (tab: vscode.Tab): boolean =>
    tab.input instanceof vscode.TabInputWebview && isSessionViewType(tab.input.viewType);

  const sessionTabs = (): vscode.Tab[] => {
    const tabs: vscode.Tab[] = [];
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) if (isSession(tab)) tabs.push(tab);
    }
    return tabs;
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

    // Attribution first: without a title index for this workspace nothing may
    // be closed, because a session tab could belong to any project.
    const known = titles();
    if (known === null || known.length === 0) {
      const reason =
        known === null
          ? "transcript index unavailable (~/.claude/projects missing)"
          : "no transcripts found for this workspace yet";
      if (loggedIdle !== reason) {
        log(`session-tab cap idle: ${reason}`);
        loggedIdle = reason;
      }
      return;
    }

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

    // Only tabs whose conversation lives in this workspace count. Sessions of
    // other projects opened from the global list are neither counted nor
    // closed; an unattributable tab is left alone rather than guessed at.
    const own = tabs.filter((tab) => matchesTitle(tab.label, known));
    const foreign = tabs.length - own.length;
    if (foreign > 0 && foreign !== loggedIdle) {
      log(`${foreign} session tab(s) belong to other projects; left alone`);
      loggedIdle = foreign;
    }
    if (own.length === 0) return;

    const facts = own.map((tab, index) => ({
      index,
      lastUsed: lastUsed.get(tab) ?? 0,
      isActive: tab.isActive,
      isPinned: tab.isPinned,
      isPreview: tab.isPreview,
      isDirty: tab.isDirty,
      soleInGroup: tab.group.tabs.length === 1,
    }));

    const victims = victimsOf(facts, limit).map((index) => own[index]);
    if (victims.length === 0) {
      // Only reachable when every tab is protected; say why once, so an
      // all-pinned pile is a log line rather than silence.
      if (loggedIdle !== "protected") {
        const tally = new Map<string, number>();
        for (const f of facts) {
          const reason = f.isActive
            ? "active"
            : f.isPinned
              ? "pinned"
              : f.isPreview
                ? "preview"
                : f.isDirty
                  ? "dirty"
                  : "sole in group";
          tally.set(reason, (tally.get(reason) ?? 0) + 1);
        }
        log(
          `session tabs over cap: ${own.length} open (cap ${limit}), nothing closable — ` +
            [...tally].map(([reason, n]) => `${reason}×${n}`).join(", "),
        );
        loggedIdle = "protected";
      }
      return;
    }
    loggedIdle = null;

    closing = true;
    try {
      for (const tab of victims) {
        if (sessionTabs().length <= limit) break;
        try {
          if (await vscode.window.tabGroups.close(tab, true)) {
            lastUsed.delete(tab);
            log(`closed session tab "${tab.label}" (cap ${limit})`);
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
    listener.dispose();
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
  });
}
