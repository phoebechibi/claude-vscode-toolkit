/**
 * What a session tab is doing right now, and whether the cap may close it.
 *
 * One place for the verdict so the watcher and the "Open Session Tabs"
 * command cannot disagree about which tabs are protected.
 */
import * as vscode from "vscode";
import { matchesTitle } from "../session-titles";
import type { SessionFile } from "./projects";

/** A transcript written more recently than this means a turn may be live. */
export const BUSY_MS = 45_000;
/**
 * An unfinished turn keeps a session protected for this long even while its
 * transcript is quiet (a long tool call writes nothing). Older unfinished
 * states are stale — an interrupt, or a session abandoned mid-turn — and must
 * not protect a tab forever.
 */
export const OPEN_TURN_MS = 10 * 60_000;

/** Why a tab is (or is not) closable. `idle` is the only closable state. */
export type TabState =
  | "active"
  | "running"
  | "unidentified"
  | "pinned"
  | "preview"
  | "dirty"
  | "sole"
  | "idle";

/** The captions the command and the output channel use. */
export const STATE_LABELS: Record<TabState, string> = {
  active: "in use (active)",
  running: "running",
  unidentified: "unidentified",
  pinned: "pinned",
  preview: "preview",
  dirty: "unsaved",
  sole: "only tab in its group",
  idle: "idle",
};

export function classifyTab(
  tab: vscode.Tab,
  files: readonly SessionFile[],
  now: number,
): TabState {
  if (tab.isActive) return "active";

  const matched = files.filter((file) => matchesTitle(tab.label, file.titles));
  if (matched.length === 0) return "unidentified";
  const busy = matched.some(
    (file) =>
      now - file.mtimeMs < BUSY_MS ||
      (file.turnOpen && now - file.mtimeMs < OPEN_TURN_MS),
  );
  if (busy) return "running";

  if (tab.isPinned) return "pinned";
  if (tab.isPreview) return "preview";
  if (tab.isDirty) return "dirty";
  if (tab.group.tabs.length === 1) return "sole";
  return "idle";
}

/** Every open session tab, in tab order. */
export function openSessionTabs(isSession: (tab: vscode.Tab) => boolean): vscode.Tab[] {
  const tabs: vscode.Tab[] = [];
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) if (isSession(tab)) tabs.push(tab);
  }
  return tabs;
}
