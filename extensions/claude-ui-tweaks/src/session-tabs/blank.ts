/**
 * An empty conversation tab — recognising it, and choosing the open one to
 * bring forward.
 *
 * "New session" asks the official host for a new panel and the host always
 * creates one; it has no path that brings an already-open empty conversation
 * forward. So the duplicate is undone after the fact by the watcher in
 * `reuse.ts`, and the decision of which tabs are empty lives here.
 *
 * The tab API gives a webview session tab only its label, so that is the
 * signal: the host titles every new panel with the placeholder `Claude Code`
 * and renames it from the transcript once the session has one. A blank tab is
 * therefore that exact label with no transcript of this workspace claiming
 * it. A real session renamed to "Claude Code", or one of another project whose
 * transcript this window cannot see, is not reused: in doubt the tab is left
 * alone.
 *
 * Pure so the node suite can exercise it without VS Code.
 */
import { matchesTitle } from "../session-titles";
import type { SessionFile } from "./projects";

/**
 * The official host's placeholder tab title for a conversation that has no
 * session yet: `createPanel(undefined)` titles the webview panel this way, and
 * the title is replaced when the transcript offers one.
 */
export const BLANK_TITLE = "Claude Code";

/** True when `label` is the host's placeholder and no transcript claims it. */
export function isBlankSessionLabel(
  label: string,
  files: readonly SessionFile[],
): boolean {
  if (label !== BLANK_TITLE) return false;
  return !files.some((file) => matchesTitle(label, file.titles));
}

/** What the picker needs from a tab: its label. */
export interface BlankCandidate {
  readonly label: string;
}

/**
 * The open empty tab to bring forward, given the one that just opened.
 *
 * The host puts a new panel next to the Claude tabs of its editor group, so a
 * blank in that same group is the one the user was looking at; a blank
 * anywhere else still beats a second empty tab. `groupOf` is `tab.group` for
 * the real API, and any identity-comparable value in the tests.
 */
export function pickReusableBlank<T extends BlankCandidate>(
  opened: T,
  open: readonly T[],
  files: readonly SessionFile[],
  groupOf: (tab: T) => unknown,
): T | undefined {
  const blanks = open.filter(
    (tab) => tab !== opened && isBlankSessionLabel(tab.label, files),
  );
  const group = groupOf(opened);
  return blanks.find((tab) => groupOf(tab) === group) ?? blanks[0];
}
