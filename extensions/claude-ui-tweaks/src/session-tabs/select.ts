/**
 * Which session tabs to close, and in what order.
 *
 * Pure so the node suite can exercise the policy without VS Code: no
 * `vscode` import, tab state described by plain fields, result given as
 * indices into the input.
 */

/** The facts the policy is allowed to look at, per tab. */
export interface TabFacts {
  /** Position of the tab in the snapshot; the stable tie-breaker. */
  index: number;
  /**
   * Recency as this extension tracks it — a counter bumped every time the tab
   * opened or became active. `0` means never seen (e.g. restored at startup
   * before the watcher existed): the oldest possible, closed first.
   */
  lastUsed: number;
  /** The selected tab of its group. Never closed. */
  isActive: boolean;
  /** A pinned tab is a statement by the user; never closed. */
  isPinned: boolean;
  /**
   * A preview tab is replaced in place by the next navigation, so it never
   * accumulates; leave it to the editor.
   */
  isPreview: boolean;
  /** A dirty editor asks before closing; never answer on the user's behalf. */
  isDirty: boolean;
  /**
   * True when the tab is the only one in its editor group: closing it would
   * take the group with it and rearrange the user's window.
   */
  soleInGroup: boolean;
  /**
   * True when this tab's conversation is still producing output, or its last
   * turn has not finished. Closing it would kill the turn, so recency loses
   * to this: a backgrounded session mid-run outranks the LRU.
   */
  isBusy: boolean;
  /**
   * True when the tab could not be matched to any transcript of this
   * workspace, so there is no way to know whether it is running. Unknown is
   * protected, never guessed at: the cost of keeping a tab is one tab, the
   * cost of a wrong close is a killed conversation.
   */
  isUnknown: boolean;
}

/**
 * Indices of the tabs to close, oldest first, so the count drops to `cap`.
 *
 * Protected tabs (active, pinned, preview, dirty, busy, alone in their group)
 * are never candidates, so the cap is a best effort: when everything is
 * protected, nothing is closed.
 */
export function victimsOf(tabs: readonly TabFacts[], cap: number): number[] {
  if (cap <= 0) return [];
  const excess = tabs.length - cap;
  if (excess <= 0) return [];

  const eligible = tabs
    .map((t, index) => ({ t, index }))
    .filter(
      ({ t }) =>
        !t.isActive &&
        !t.isPinned &&
        !t.isPreview &&
        !t.isDirty &&
        !t.isBusy &&
        !t.isUnknown &&
        !t.soleInGroup,
    )
    .sort((a, b) => a.t.lastUsed - b.t.lastUsed || a.index - b.index);

  return eligible.slice(0, excess).map(({ index }) => index);
}
