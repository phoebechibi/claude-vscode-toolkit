/**
 * "New session" reuses an empty conversation tab.
 *
 * The session manager's New session button asks the official host for a new
 * panel, and the host always creates one — there is no host-side way to bring
 * an already-open empty conversation forward. So this works on the result: when
 * a brand-new conversation tab opens while another empty one is already open,
 * the new tab is closed and the existing one is brought to the front.
 *
 * The trigger is the tab, not the button, because the button lives inside the
 * official panel and the public tab API is the only thing on this side that
 * sees it. That covers the same intent either way: New session in the session
 * manager, "Open in New Tab" from the editor, or any other action that creates
 * an empty conversation.
 *
 * Runtime only, like the cap: nothing is patched, so it applies immediately and
 * an official update can only change which tabs open, never break the watcher.
 * A tab that opens in the background, a batch of tabs appearing at once, and a
 * tab whose title already names a conversation are left alone; closing the last
 * tab of an editor group is avoided too, because that would close the group.
 */
import * as vscode from "vscode";
import type { Log } from "../log";
import { isBlankSessionLabel, pickReusableBlank } from "./blank";
import type { SessionFile } from "./projects";
import { openSessionTabs } from "./status";
import { isSessionTab } from "./watch";

export interface BlankReuseOptions {
  /** Read on every event, so the setting applies without a reload. */
  enabled: () => boolean;
  /** The transcripts of this window's project, for the blank check. */
  sessionFiles: () => SessionFile[];
  log: Log;
}

/**
 * The host wires its new panel up in the same turn the tab appears — tabs are
 * created before the panel's own handlers are attached — so act just after it,
 * never inside `createWebviewPanel`.
 */
const SETTLE_MS = 250;
/**
 * How long the new tab is watched for "this is the tab the host just showed".
 * `opened` and the activation that makes a tab active are separate tab events
 * whose order is not guaranteed, so the active flag is read after the settle
 * delay and polled for a moment rather than trusted at open time. A blank tab
 * that never becomes active was opened in the background and is left alone.
 */
const ACTIVATE_WATCH_MS = 3_000;
const ACTIVATE_POLL_MS = 100;

/**
 * The built-in commands that make the Nth editor group the active one. The tab
 * API can close a tab but not activate one, and the index command below always
 * acts on the active group, so a blank in another group needs its group first.
 * The editor stops naming groups at eight; beyond that focus stays put.
 */
const FOCUS_GROUP = [
  "workbench.action.focusFirstEditorGroup",
  "workbench.action.focusSecondEditorGroup",
  "workbench.action.focusThirdEditorGroup",
  "workbench.action.focusFourthEditorGroup",
  "workbench.action.focusFifthEditorGroup",
  "workbench.action.focusSixthEditorGroup",
  "workbench.action.focusSeventhEditorGroup",
  "workbench.action.focusEighthEditorGroup",
];

/** Activates the tab at a zero-based index of the active editor group. */
const OPEN_AT_INDEX = "workbench.action.openEditorAtIndex";

export function watchBlankReuse({
  enabled,
  sessionFiles,
  log,
}: BlankReuseOptions): vscode.Disposable {
  let disposed = false;
  /** Runs one reuse at a time, in the order the tabs opened. */
  let queue: Promise<void> = Promise.resolve();
  const timers = new Set<ReturnType<typeof setTimeout>>();

  /** Activate `target`'s tab; false when it cannot be done without guessing. */
  const activate = async (target: vscode.Tab): Promise<boolean> => {
    try {
      if (vscode.window.tabGroups.activeTabGroup !== target.group) {
        const group = vscode.window.tabGroups.all.indexOf(target.group);
        const command = FOCUS_GROUP[group];
        if (command === undefined) return false;
        await vscode.commands.executeCommand(command);
        // A focus command that did not land must not activate an index in the
        // group that is still active.
        if (vscode.window.tabGroups.activeTabGroup !== target.group) return false;
      }
      const index = target.group.tabs.indexOf(target);
      if (index < 0) return false;
      await vscode.commands.executeCommand(OPEN_AT_INDEX, index);
      return true;
    } catch (e) {
      log(
        `could not bring the open empty conversation tab forward: ${
          (e as Error).message
        }`,
      );
      return false;
    }
  };

  const reuse = async (opened: vscode.Tab): Promise<void> => {
    if (disposed || !enabled()) return;
    const files = sessionFiles();
    const tabs = openSessionTabs(isSessionTab);
    // The tab can close, or gain a transcript (a message was sent), while the
    // settle delay runs; re-decide on the state that exists now.
    if (!tabs.includes(opened)) return;
    if (!isBlankSessionLabel(opened.label, files)) return;
    // Only a tab the host actually showed is a New session click. The open
    // event arrives BEFORE VS Code reports the tab as active — activation is
    // its own follow-up event — so this can only be asked after the settle
    // delay, never inside the listener.
    if (!opened.isActive) {
      log("left the new empty conversation tab open: it is not the active tab");
      return;
    }
    // Closing the only tab of a group closes the group and rearranges the
    // window — never answer a question the user did not ask.
    if (
      opened.isPinned ||
      opened.isPreview ||
      opened.isDirty ||
      opened.group.tabs.length === 1
    ) {
      log("left the new empty conversation tab open: it is alone in its editor group");
      return;
    }
    const target = pickReusableBlank(opened, tabs, files, (tab) => tab.group);
    if (target === undefined) return;

    const activated = await activate(target);
    if (disposed) return;
    try {
      // Focus stays on the tab we just brought forward; without that tab the
      // close may pick the neighbour itself.
      if (await vscode.window.tabGroups.close(opened, activated)) {
        log(
          `reused the open empty conversation tab instead of a second one ` +
            `("${target.label}")`,
        );
      } else {
        log("could not close the duplicate empty conversation tab");
      }
    } catch (e) {
      log(
        `could not close the duplicate empty conversation tab: ${
          (e as Error).message
        }`,
      );
    }
  };

  /**
   * Wait for the host to finish with the tab, then decide. Polling rather than
   * listening for the activation event: `opened` and the activation arrive as
   * separate events, their order is not guaranteed, and a tab object stays
   * comparable (`isActive` is a live getter), so asking "is it the shown tab
   * yet?" every 100 ms is simpler and cannot miss an event that already fired.
   */
  const schedule = (tab: vscode.Tab): void => {
    const deadline = Date.now() + ACTIVATE_WATCH_MS;

    const tick = (): void => {
      if (disposed) return;
      if (tab.isActive) {
        queue = queue
          .then(() => reuse(tab))
          .catch((e) => {
            log(`empty conversation reuse failed: ${(e as Error).message}`);
          });
        return;
      }
      if (Date.now() >= deadline) {
        log(
          "left the new session tab open: it never became the tab the host showed",
        );
        return;
      }
      const timer = setTimeout(() => {
        timers.delete(timer);
        tick();
      }, ACTIVATE_POLL_MS);
      timers.add(timer);
    };

    const timer = setTimeout(() => {
      timers.delete(timer);
      tick();
    }, SETTLE_MS);
    timers.add(timer);
  };

  // Session tabs this watcher has already seen. Seeded with what is open at
  // registration, so a tab that merely becomes active (every `changed` event
  // on an old tab) is not mistaken for a new one.
  const seen = new Set<vscode.Tab>(openSessionTabs(isSessionTab));

  /** The tabs in this event that were not here before it. */
  const fresh = (e: vscode.TabChangeEvent): vscode.Tab[] => {
    const tabs: vscode.Tab[] = [];
    for (const tab of [...e.opened, ...e.changed]) {
      if (!isSessionTab(tab) || seen.has(tab)) continue;
      seen.add(tab);
      tabs.push(tab);
    }
    return tabs;
  };

  const listener = vscode.window.tabGroups.onDidChangeTabs((e) => {
    if (disposed || !enabled()) return;
    for (const tab of e.closed) seen.delete(tab);
    const opened = fresh(e);
    // One action, one tab. A batch is a restore or a programmatic sweep of
    // several sessions, not a New session click, and closing a member of it
    // would be guessing at what the user asked for.
    if (opened.length !== 1) return;
    const tab = opened[0];
    // One line per new session tab: with a hidden or narrow tab bar this is the
    // only way to see that New session was heard at all, and it names the
    // reason when the tab is not reused.
    log(
      `session tab opened: "${tab.label}" (active ${tab.isActive}, ` +
        `${tab.group.tabs.length} in its group)`,
    );
    // The blank check runs once the tab is the shown one (reuse): a label is
    // only final after the host has named the panel, and a session that gains
    // its transcript in the meantime is not blank any more.
    schedule(tab);
  });

  return new vscode.Disposable(() => {
    disposed = true;
    listener.dispose();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  });
}
