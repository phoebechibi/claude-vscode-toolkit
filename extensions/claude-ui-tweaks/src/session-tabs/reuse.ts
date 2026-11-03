/**
 * "New session" reuses an empty conversation tab.
 *
 * The session manager's New session button asks the official host for a new
 * panel, and the host always creates one — there is no host-side way to bring
 * an already-open empty conversation forward, and no public API that vetoes a
 * tab before it exists. So this works on the result: when a brand-new
 * conversation tab opens while another empty one is already open, the new tab
 * is closed and the existing one is brought to the front. The close happens as
 * soon as VS Code reports the tab as the shown one (its activation is a
 * separate event, usually the very next one), so the tab is visible for about
 * a frame rather than for as long as the user reads it.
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
import { BLANK_TITLE, isBlankSessionLabel, pickReusableBlank } from "./blank";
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
 * How long a new tab is watched for "this is the tab the host just showed".
 * `opened` and the activation that makes a tab active are separate tab events
 * whose order is not guaranteed, so the reuse waits for the activation rather
 * than trusting the open event. A blank tab that never becomes active was
 * opened in the background and is left alone.
 */
const PENDING_TTL_MS = 3_000;
/**
 * How long a tab that looks empty is watched for a transcript before it is
 * closed. A conversation opened with a first prompt (the template-tab handoff,
 * the fork flows) writes its transcript within a beat, so the wait is what
 * tells "New session clicked into an empty window" apart from "a conversation
 * is starting". Only the tab-API fallback pays it: while the host snippet is
 * in place, the duplicate tab is never created.
 */
const GRACE_MS = 2_000;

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
    const tabs = openSessionTabs(isSessionTab);
    // The tab can close, or gain a transcript (a message was sent), between
    // the open and this decision; re-decide on the state that exists now.
    if (!tabs.includes(opened)) return;
    // Label-only first: the disk join below is the only expensive part, and
    // without another placeholder-named tab there is nothing to reuse anyway.
    if (
      opened.label !== BLANK_TITLE ||
      !tabs.some((tab) => tab !== opened && tab.label === BLANK_TITLE)
    ) {
      return;
    }
    const files = sessionFiles();
    if (!isBlankSessionLabel(opened.label, files)) return;
    // Only a tab the host actually showed is a New session click; one that
    // never became active is expired by its own timer instead.
    if (!opened.isActive) return;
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

  // Session tabs this watcher has already seen. Seeded with what is open at
  // registration, so a tab that merely becomes active (every `changed` event
  // on an old tab) is not mistaken for a new one.
  const seen = new Set<vscode.Tab>(openSessionTabs(isSessionTab));
  // New tabs waiting for VS Code to report them as the shown tab.
  const pending = new Set<vscode.Tab>();

  /** Drop a tab that never became the shown one, saying why in the log. */
  const expire = (tab: vscode.Tab): void => {
    if (!pending.delete(tab)) return;
    if (!isBlankSessionLabel(tab.label, sessionFiles())) return;
    log(
      `left the new session tab open: it never became the shown tab ` +
        `("${tab.label}")`,
    );
  };

  /** Reuse `tab` as soon as it is known to be the tab the host showed. */
  const settle = (tab: vscode.Tab): void => {
    if (!pending.delete(tab)) return;
    // One grace beat before deciding: a conversation that opened with a first
    // prompt — chat-kit's template-tab handoff, the fork and rewind flows —
    // looks blank until its transcript is written, which happens within a beat
    // of the panel. Closing on the activation event would kill exactly those.
    // The delay costs nothing while the host snippet is in place, because
    // there the duplicate tab is never created at all.
    const timer = setTimeout(() => {
      timers.delete(timer);
      queue = queue
        .then(() => reuse(tab))
        .catch((e) => {
          log(`empty conversation reuse failed: ${(e as Error).message}`);
        });
    }, GRACE_MS);
    timers.add(timer);
  };

  const listener = vscode.window.tabGroups.onDidChangeTabs((e) => {
    if (disposed || !enabled()) return;
    for (const tab of e.closed) {
      seen.delete(tab);
      pending.delete(tab);
    }

    // A batch is a restore or a programmatic sweep of several sessions, not a
    // New session click, and closing a member of it would be guessing at what
    // the user asked for: track them, but act on none.
    const fresh: vscode.Tab[] = [];
    for (const tab of [...e.opened, ...e.changed]) {
      if (!isSessionTab(tab) || seen.has(tab)) continue;
      seen.add(tab);
      fresh.push(tab);
      // The tab can be active already, or become active in the very next
      // event; either way it is reused as soon as it is the shown tab.
      pending.add(tab);
      const timer = setTimeout(() => {
        timers.delete(timer);
        expire(tab);
      }, PENDING_TTL_MS);
      timers.add(timer);
      log(
        `session tab opened: "${tab.label}" (active ${tab.isActive}, ` +
          `${tab.group.tabs.length} in its group)`,
      );
    }

    if (fresh.length > 1) {
      log(`ignored ${fresh.length} session tabs opened at once`);
      for (const tab of fresh) pending.delete(tab);
      return;
    }

    // The activation that makes a new tab the shown one is its own event, so
    // reuse happens on the event that carries it, not on a timer.
    for (const tab of [...e.opened, ...e.changed]) {
      if (pending.has(tab) && tab.isActive) settle(tab);
    }
  });

  return new vscode.Disposable(() => {
    disposed = true;
    listener.dispose();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  });
}
