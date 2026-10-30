/**
 * The "Open Session Tabs" command: what is open, what it is doing, and a way
 * to close some by hand.
 *
 * With a hidden tab bar (`workbench.editor.showTabs: "none"`, or modal
 * editors) the session tabs the cap counts are invisible, so the cap can look
 * arbitrary — it closes a tab the user had forgotten was even open. This
 * command makes the same set visible, labels each tab's state with the same
 * verdict the cap uses, and lets the user close a subset.
 */
import * as vscode from "vscode";
import type { Log } from "../log";
import type { SessionFile } from "./projects";
import { classifyTab, openSessionTabs, STATE_LABELS, type TabState } from "./status";
import { isSessionTab } from "./watch";

export interface InspectOptions {
  cap: () => number;
  sessionFiles: () => SessionFile[];
  log: Log;
}

export async function pickSessionTabs({
  cap,
  sessionFiles,
  log,
}: InspectOptions): Promise<void> {
  const tabs = openSessionTabs(isSessionTab);
  if (tabs.length === 0) {
    void vscode.window.showInformationMessage("UI Tweaks: no session tabs are open.");
    return;
  }

  const files = sessionFiles();
  const now = Date.now();
  const items = tabs.map((tab) => {
    const state: TabState = classifyTab(tab, files, now);
    const detail =
      state === "running"
        ? " — still generating; closing it ends the turn"
        : state === "unidentified"
          ? " — no transcript found for this title; the cap never closes it"
          : "";
    return {
      label: tab.label,
      description: STATE_LABELS[state],
      detail: `${STATE_LABELS[state]}${detail}`,
      tab,
      state,
      picked: state === "idle",
    };
  });

  const chosen = await vscode.window.showQuickPick(items, {
    canPickMany: true,
    title: `Open session tabs — ${tabs.length} open, cap ${cap()}`,
    placeHolder:
      "Select the tabs to close (idle tabs are pre-selected). Running and unidentified tabs are never closed by the cap.",
    ignoreFocusOut: true,
  });
  if (!chosen || chosen.length === 0) return;

  let closed = 0;
  for (const item of chosen) {
    try {
      if (await vscode.window.tabGroups.close(item.tab, true)) closed++;
    } catch (e) {
      log(`could not close session tab "${item.label}": ${(e as Error).message}`);
    }
  }
  log(`closed ${closed} session tab(s) from the picker (${tabs.length} were open)`);
  void vscode.window.showInformationMessage(
    `UI Tweaks: closed ${closed} of ${tabs.length} session tab(s).`,
  );
}
