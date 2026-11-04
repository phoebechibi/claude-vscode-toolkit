/**
 * The settings side of the workbench tweak: migrating the renamed setting,
 * pinning the side bars the stylesheet was written for, and applying or
 * removing the block on activation and on a setting change.
 *
 * The stylesheet surgery is in `patch.ts`; this file is the `vscode.workspace`
 * writes and the prompts that go with them.
 */
import * as vscode from "vscode";
import type { Log } from "../log";
import { offerRestart } from "../notify";
import { CFG, LEGACY_WORKBENCH, WORKBENCH } from "../settings";
import * as workbench from "./patch";

const SIDEBAR_LOCATION = "sideBar.location";
// Every build so far has used one of these for the secondary side bar's side;
// the first that is actually registered wins. Only a registered key is written,
// so an unsupported build is left alone instead of gaining a stray setting.
const SECONDARY_LOCATION_KEYS = [
  "secondarySideBar.location",
  "secondarySideBar.position",
  "auxiliaryBar.location",
  "auxiliaryBar.position",
];

/**
 * Renames the setting that used to be `workbenchBorders`. A user-level or
 * workspace-level value is carried over once and the old key is removed, so an
 * existing install keeps the feature on across the rename.
 */
export async function migrateLegacySetting(log: Log): Promise<void> {
  try {
    const cfg = vscode.workspace.getConfiguration(CFG);
    // `get` also sees a key that is no longer declared in package.json, which
    // is exactly the state the old setting is in after this rename.
    const value = cfg.get<boolean>(LEGACY_WORKBENCH);
    if (value === undefined) return;
    const legacy = cfg.inspect<boolean>(LEGACY_WORKBENCH);
    const target =
      legacy?.globalValue !== undefined
        ? vscode.ConfigurationTarget.Global
        : legacy?.workspaceValue !== undefined
          ? vscode.ConfigurationTarget.Workspace
          : vscode.ConfigurationTarget.WorkspaceFolder;

    const current = cfg.inspect<boolean>(WORKBENCH);
    const alreadySet =
      current?.globalValue !== undefined ||
      current?.workspaceValue !== undefined ||
      current?.workspaceFolderValue !== undefined;
    if (!alreadySet) await cfg.update(WORKBENCH, value, target);
    await cfg.update(LEGACY_WORKBENCH, undefined, target);
    log(`migrated ${LEGACY_WORKBENCH} → ${WORKBENCH}`);
  } catch (e) {
    log(`could not migrate ${LEGACY_WORKBENCH}: ${(e as Error).message}`);
  }
}

/**
 * Pins the side bars to the sides the stylesheet was written for: primary on
 * the right, secondary on the left. Only the secondary key is uncertain across
 * builds, so it is probed for registration before anything is written; an
 * unknown build is logged and left alone rather than polluted with a stray
 * setting. Turning the feature off does not move anything back — the layout is
 * the user's window, not part of the stylesheet.
 */
async function pinSideBarLocations(log: Log): Promise<void> {
  try {
    const workbench = vscode.workspace.getConfiguration("workbench");
    if (workbench.get<string>(SIDEBAR_LOCATION) !== "right") {
      await workbench.update(
        SIDEBAR_LOCATION,
        "right",
        vscode.ConfigurationTarget.Global,
      );
      log("primary side bar pinned to the right");
    }
    for (const key of SECONDARY_LOCATION_KEYS) {
      const inspected = workbench.inspect<string>(key);
      if (!inspected || inspected.defaultValue === undefined) continue;
      if (workbench.get<string>(key) !== "left") {
        await workbench.update(key, "left", vscode.ConfigurationTarget.Global);
        log(`secondary side bar pinned to the left via workbench.${key}`);
      } else {
        log(`secondary side bar already on the left (workbench.${key})`);
      }
      return;
    }
    log(
      "secondary side bar position: no supported setting in this build; left the layout alone",
    );
  } catch (e) {
    log(`could not pin the side bar positions: ${(e as Error).message}`);
  }
}

/**
 * Workbench chrome is independent of the webview patch: it can stay on while
 * the session-panel adjustments are off, and it survives a Claude Code update.
 * It is re-applied on every activation because a VS Code update replaces the
 * stylesheet it lives in.
 */
export function apply(extensionPath: string, enabled: boolean, log: Log): void {
  if (enabled) {
    void pinSideBarLocations(log);
    const result = workbench.ensureWorkbench(extensionPath, log);
    if (result === "applied") {
      offerRestart("workbench styles applied.");
    } else if (result === "updated") {
      // The block was refreshed in place after an extension update; the
      // stylesheet is only read at startup, so the new rules need a restart
      // just as a first install does.
      offerRestart("workbench styles updated.");
    } else if (result === "repaired") {
      offerRestart("workbench styles re-synced with this VS Code build.");
    } else if (result === "error") {
      void vscode.window.showWarningMessage(
        "UI Tweaks: cannot write to the VS Code installation, so the workbench styles were not applied. See the output channel.",
      );
    } else if (result === "unavailable") {
      log("workbench styles are not supported on this build; continuing without them");
    }
  } else {
    const result = workbench.removeWorkbench(log);
    if (result === "removed") offerRestart("workbench styles removed.");
  }
}
