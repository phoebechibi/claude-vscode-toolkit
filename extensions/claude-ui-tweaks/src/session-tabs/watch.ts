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
 * The tab is a Claude session when its webview input uses the official
 * panel's view type, `claudeVSCodePanel` (the plan preview, `claudePlanPreview`,
 * is a different type and is never touched).
 */
import * as vscode from "vscode";
import type { Log } from "../log";
import { victimsOf } from "./select";

/** The official conversation panel's webview view type. */
const VIEW_TYPE = "claudeVSCodePanel";

export interface SessionTabsOptions {
  /** How many session tabs may stay open; 0 turns the cap off. */
  cap: () => number;
  log: Log;
}

/**
 * Watches tabs until disposed. Enforcing starts only after a session tab has
 * opened in this window: at activation the watcher has seen no activity, so
 * it cannot know which restored tab is the least recently used, and closing
 * on a guess would rearrange the window on every reload.
 */
export function watchSessionTabs({ cap, log }: SessionTabsOptions): vscode.Disposable {
  // The tab API exposes no recency and Tab objects cannot be compared across
  // events, so ordering is ours: a counter bumped when a tab opens or becomes
  // active. A Map (not a WeakMap) because the policy has to enumerate it;
  // entries for closed tabs are dropped in the same event that closes them.
  const lastUsed = new Map<vscode.Tab, number>();
  let tick = 0;
  let closing = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const isSession = (tab: vscode.Tab): boolean =>
    tab.input instanceof vscode.TabInputWebview && tab.input.viewType === VIEW_TYPE;

  const sessionTabs = (): vscode.Tab[] => {
    const tabs: vscode.Tab[] = [];
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) if (isSession(tab)) tabs.push(tab);
    }
    return tabs;
  };

  /**
   * One pass. Debounced, and the close awaits settle first: the host opens a
   * session tab and wires it up in separate steps, so acting inside the event
   * would race the tab that is about to become the one the user is looking at.
   */
  const enforce = async (): Promise<void> => {
    if (closing) return;
    const limit = cap();
    const tabs = sessionTabs();
    const facts = tabs.map((tab, index) => ({
      index,
      lastUsed: lastUsed.get(tab) ?? 0,
      isActive: tab.isActive,
      isPinned: tab.isPinned,
      isPreview: tab.isPreview,
      isDirty: tab.isDirty,
      soleInGroup: tab.group.tabs.length === 1,
    }));

    const victims = victimsOf(facts, limit).map((index) => tabs[index]);
    if (victims.length === 0) return;

    closing = true;
    try {
      for (const tab of victims) {
        if (sessionTabs().length <= limit) break;
        try {
          if (await vscode.window.tabGroups.close(tab, true)) {
            lastUsed.delete(tab);
            log(`closed session tab "${tab.label}" (cap ${limit})`);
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
    let grew = false;
    for (const tab of e.opened) {
      if (isSession(tab)) {
        lastUsed.set(tab, ++tick);
        grew = true;
      }
    }
    for (const tab of e.changed) {
      if (!isSession(tab)) continue;
      // Activation is the recency signal; anything else only fills in tabs
      // the watcher has not met yet (e.g. a tab the user just unpinned).
      if (tab.isActive || !lastUsed.has(tab)) lastUsed.set(tab, ++tick);
    }
    for (const tab of e.closed) lastUsed.delete(tab);
    if (grew) schedule();
  });

  return new vscode.Disposable(() => {
    listener.dispose();
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
  });
}
