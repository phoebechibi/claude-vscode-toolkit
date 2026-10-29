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
 * Watches tabs until disposed. Enforcing starts only after the user touches a
 * session tab — opens one, or brings one to the front — which is also how a
 * pile of already-open sessions gets past the cap: the session list re-reveals
 * an existing tab rather than creating a new one, so "I opened it" often fires
 * no `opened` event at all. At activation the watcher has seen no activity and
 * cannot know which restored tab is the least recently used, so it closes
 * nothing on a guess; a window load never rearranges tabs by itself.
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

  // One line per registration naming every webview view type currently open.
  // If the official build renames its panel type, this is where the cap going
  // quiet shows: the session count reads 0 instead of silently never firing.
  const describeViewTypes = (): string => {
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
  };
  log(`session tab detection: ${describeViewTypes()}`);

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
    if (victims.length === 0) {
      // Only reachable when every tab is protected; say why once, so an
      // all-pinned pile is a log line rather than silence.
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
        `session tabs over cap: ${tabs.length} open (cap ${limit}), nothing closable — ` +
          [...tally].map(([reason, n]) => `${reason}×${n}`).join(", "),
      );
      return;
    }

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
