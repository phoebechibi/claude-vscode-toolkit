/**
 * The webview patch: string in, string out.
 *
 * Everything here is pure so the node suite can exercise the tail splice
 * without a VS Code installation. Nothing imports `vscode` — the I/O lives in
 * `install.ts`.
 */

export const WEBVIEW_OPEN = "/*cc-session-tweaks-start*/";
export const WEBVIEW_CLOSE = "/*cc-session-tweaks-end*/";

/** The options the injected IIFE reads from `window.__ccStweaksOpts`. */
export interface PatchOptions {
  searchButton: boolean;
  modeSwitcher: boolean;
  inactiveIndicator: boolean;
  separatePanelBackgrounds: boolean;
  defaultMode: string;
}

/**
 * The options line written ahead of the IIFE, shared with the ready-check.
 *
 * Key order is part of the contract: the ready-check compares this string
 * against what is on disk, so a reordered object would look like a change and
 * re-prompt for a reload on every activation.
 */
export function preludeFor(opts: PatchOptions): string {
  return (
    "window.__ccStweaksOpts=" +
    JSON.stringify({
      searchButton: opts.searchButton,
      modeSwitcher: opts.modeSwitcher,
      inactiveIndicator: opts.inactiveIndicator,
      separatePanelBackgrounds: opts.separatePanelBackgrounds,
      defaultMode: opts.defaultMode,
    }) +
    ";"
  );
}

export function isPatched(src: string): boolean {
  return src.includes(WEBVIEW_OPEN) || src.includes(WEBVIEW_CLOSE);
}

/**
 * Drop every appended segment of ours from the tail. The match starts at the
 * first `\n;` + optional prelude + open marker and runs lazily to the close
 * marker at end-of-file, so several segments accidentally stacked on top of
 * each other (only the first of which ever executes, thanks to the IIFE
 * guard) are all removed in one splice. Whitespace is tolerated around the
 * prelude and its marker because a hand-applied patch may insert a newline
 * there. The match is anchored to the end so the lazy middle cannot run back
 * across the whole bundle.
 *
 * The trailing `$` is what keeps this safe to run beside another patcher —
 * and also what makes `install` refuse to continue when a second patcher has
 * appended after us: the anchor no longer matches, `isPatched` still reports
 * true, and the caller logs a skip instead of guessing at a splice.
 */
export function unpatchSurgical(src: string): string {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const segment = new RegExp(
    "\\n\\s*;\\s*(?:window\\.__ccStweaksOpts=\\{[^{}]*\\};\\s*)?" +
      esc(WEBVIEW_OPEN) +
      "[\\s\\S]*?" +
      esc(WEBVIEW_CLOSE) +
      "\\s*\\n?$",
  );
  const m = src.match(segment);
  return m ? src.slice(0, m.index) + "\n" : src;
}

export function patchWebview(src: string, renderer: string, prelude: string): string {
  let out = src;
  if (!out.includes(WEBVIEW_OPEN)) {
    out = out.replace(/\s*$/, "") + "\n;" + prelude + renderer.trim() + "\n";
  }
  return out;
}

/**
 * The host selectors the renderer keys on, read from the payload itself so
 * the compatibility check cannot drift from what actually gets injected.
 * Class-prefix selectors contribute their prefix (`sessionItem_`); the host's
 * status-light attribute contributes `data-status-dot`.
 */
export function rendererAnchors(renderer: string): string[] {
  const anchors = new Set<string>();
  for (const m of renderer.matchAll(/\[class\*="([^"]+)"\]/g)) {
    anchors.add(m[1]);
  }
  if (renderer.includes("[data-status-dot]")) anchors.add("data-status-dot");
  return [...anchors];
}
