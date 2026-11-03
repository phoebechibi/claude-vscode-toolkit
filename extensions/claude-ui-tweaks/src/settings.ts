/**
 * Setting names and the one place they are read from.
 *
 * The webview patch bakes its options into the bundle as a prelude line, so
 * these keys also appear in `preludeFor()` — the string has to match on disk
 * byte for byte for the patch to recognise itself as current.
 */
import * as vscode from "vscode";
import type { PatchOptions } from "./session-patch/splice";

export const CFG = "claudeUiTweaks";
export const ENABLED = "enabled";
export const SEARCH_BUTTON = "searchButton";
export const MODE_SWITCHER = "modeSwitcher";
export const DEFAULT_MODE = "defaultMode";
export const INACTIVE_INDICATOR = "inactiveIndicator";
export const SEPARATE_PANEL_BACKGROUNDS = "separatePanelBackgrounds";
export const WORKBENCH = "workbenchLayout";
export const LEGACY_WORKBENCH = "workbenchBorders";
export const MAX_OPEN_SESSION_TABS = "maxOpenSessionTabs";
export const REUSE_EMPTY_SESSION = "reuseEmptySession";

/** The open-session-tab cap; 0 disables it. */
export function readMaxOpenSessionTabs(): number {
  const raw = vscode.workspace.getConfiguration(CFG).get<number>(MAX_OPEN_SESSION_TABS, 3);
  return typeof raw === "number" && Number.isFinite(raw) ? Math.floor(raw) : 3;
}

/**
 * Whether New session reuses an already-open empty conversation tab. This is
 * a host-bundle patch: read when the install runs, and a change needs a
 * window reload to take effect.
 */
export function readReuseEmptySession(): boolean {
  return vscode.workspace
    .getConfiguration(CFG)
    .get<boolean>(REUSE_EMPTY_SESSION, true);
}

/** The options the injected IIFE reads from `window.__ccStweaksOpts`. */
export type { PatchOptions } from "./session-patch/splice";

export function readEnabled(): boolean {
  return vscode.workspace.getConfiguration(CFG).get<boolean>(ENABLED, true);
}

export function readWorkbenchEnabled(): boolean {
  return vscode.workspace.getConfiguration(CFG).get<boolean>(WORKBENCH, false);
}

/**
 * `force` is the re-apply command's "put everything on": every sub-setting is
 * treated as on so an official update cannot leave a half-patched panel.
 */
export function readPatchOptions(force = false): PatchOptions {
  const cfg = vscode.workspace.getConfiguration(CFG);
  return {
    searchButton: force ? true : cfg.get<boolean>(SEARCH_BUTTON, true),
    modeSwitcher: force ? true : cfg.get<boolean>(MODE_SWITCHER, true),
    inactiveIndicator: force ? true : cfg.get<boolean>(INACTIVE_INDICATOR, true),
    separatePanelBackgrounds: force
      ? true
      : cfg.get<boolean>(SEPARATE_PANEL_BACKGROUNDS, true),
    defaultMode: force
      ? "timeline"
      : cfg.get<string>(DEFAULT_MODE, "timeline") === "group"
        ? "group"
        : "timeline",
  };
}
