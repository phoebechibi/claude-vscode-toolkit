/**
 * Claude UI Tweaks — VS Code extension.
 *
 * Wiring only. The extension has two independent halves, each in its own
 * module with its own failure modes, and neither needs the other:
 *
 *   - `session-patch/` appends an IIFE to the installed Claude Code webview
 *     bundle so the session manager panel gets a full-width Search button, a
 *     Group/Timeline switch with date grouping, and placeholder dots that
 *     keep session titles aligned. See that module's header for why the
 *     patch is append-only and why that shape keeps co-installed patchers
 *     (notably "Claude Chat Kit") working.
 *   - `workbench/` writes a marked block into VS Code's own workbench
 *     stylesheet and re-signs the matching product.json checksum, so the
 *     floating side-bar islands read as flat panels. The only part of the
 *     extension that leaves the Claude Code sandbox.
 *
 * Shared plumbing lives beside them: `settings.ts` (the `claudeUiTweaks.*`
 * keys), `notify.ts` (the reload/restart prompts) and `log.ts` (the output
 * channel).
 */
import * as vscode from "vscode";
import { offerReload, offerRestart } from "./notify";
import * as sessionPatch from "./session-patch/install";
import {
  CFG,
  DEFAULT_MODE,
  ENABLED,
  INACTIVE_INDICATOR,
  MODE_SWITCHER,
  readEnabled,
  readWorkbenchEnabled,
  SEARCH_BUTTON,
  WORKBENCH,
} from "./settings";
import { describeWorkbench, ensureWorkbench, removeWorkbench } from "./workbench/patch";
import * as workbench from "./workbench/layout";

let output: vscode.OutputChannel;

function log(m: string): void {
  output.appendLine(`[${new Date().toISOString()}] ${m}`);
}

/** Set while restore runs, so the setting-change handler does not re-patch. */
let restoring = false;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  output = vscode.window.createOutputChannel("Claude UI Tweaks");
  context.subscriptions.push(output);

  await workbench.migrateLegacySetting(log);

  const enabled = readEnabled();
  if (enabled) {
    sessionPatch.install(context, false, log, (names) =>
      offerReload(`patch applied (${names.join(", ")}).`),
    );
  } else {
    log("disabled in settings; ensuring feature is off");
    sessionPatch.disable(log, () =>
      offerReload("feature disabled, original bundle restored."),
    );
  }
  workbench.apply(context.extensionPath, enabled && readWorkbenchEnabled(), log);

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (
        e.affectsConfiguration(`${CFG}.${ENABLED}`) ||
        e.affectsConfiguration(`${CFG}.${SEARCH_BUTTON}`) ||
        e.affectsConfiguration(`${CFG}.${MODE_SWITCHER}`) ||
        e.affectsConfiguration(`${CFG}.${DEFAULT_MODE}`) ||
        e.affectsConfiguration(`${CFG}.${WORKBENCH}`) ||
        e.affectsConfiguration(`${CFG}.${INACTIVE_INDICATOR}`)
      ) {
        const on = readEnabled();
        workbench.apply(context.extensionPath, on && readWorkbenchEnabled(), log);
        if (on) {
          // Not `force`: a sub-setting change must preserve the others, and
          // the prelude comparison is what makes this re-patch instead of
          // taking the ready skip.
          sessionPatch.install(context, false, log, (names) =>
            offerReload(`patch applied (${names.join(", ")}).`),
          );
        } else if (!restoring) {
          sessionPatch.disable(log, () =>
            offerReload("feature disabled, original bundle restored."),
          );
        }
      }
    }),
    vscode.commands.registerCommand(`${CFG}.reapply`, () => {
      sessionPatch.install(context, true, log, (names) =>
        offerReload(`patch applied (${names.join(", ")}).`),
      );
      void vscode.window.showInformationMessage("UI Tweaks: re-synced.");
    }),
    vscode.commands.registerCommand(`${CFG}.checkCompatibility`, () =>
      sessionPatch.checkCompatibility(context, log, describeWorkbench),
    ),
    vscode.commands.registerCommand(`${CFG}.repairWorkbench`, () => {
      // Respect the switch: a command must not write to the installation while
      // the setting that governs it says off.
      if (!readWorkbenchEnabled()) {
        void vscode.window.showInformationMessage(
          "UI Tweaks: workbench borders are off. Enable claudeUiTweaks.workbenchBorders first.",
        );
        return;
      }
      const result = ensureWorkbench(context.extensionPath, log);
      const text =
        {
        applied: "workbench styles applied. Quit and reopen VS Code to apply.",
        present: "workbench styles are already applied.",
        updated: "workbench styles refreshed to this build's version. Quit and reopen VS Code to apply.",
        repaired: "checksum corrected. Quit and reopen VS Code to clear the corrupt-installation warning.",
          unavailable: "not supported on this VS Code build; see the output channel.",
          error: "could not write to the VS Code installation; see the output channel.",
          removed: "",
          absent: "",
        }[result] || String(result);
      if (!text) return;
      void vscode.window.showInformationMessage(`UI Tweaks: ${text}`);
    }),
    vscode.commands.registerCommand(`${CFG}.restore`, async () => {
      restoring = true;
      try {
        await vscode.workspace
          .getConfiguration(CFG)
          .update(ENABLED, false, vscode.ConfigurationTarget.Global);
        sessionPatch.restoreBundles(log);
        const workbenchResult = removeWorkbench(log);
        if (workbenchResult === "removed") {
          offerRestart("everything restored.");
        } else {
          offerReload("everything restored. Reload to release the old webview.");
        }
      } finally {
        setTimeout(() => {
          restoring = false;
        }, 0);
      }
    }),
  );

  log("activated");
}

export function deactivate(): void {
  // Nothing runs in the background: the patch is file-level, not runtime.
}
