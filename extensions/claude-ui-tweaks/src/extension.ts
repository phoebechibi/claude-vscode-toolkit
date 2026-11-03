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
 *   - `session-tabs/` caps how many session tabs may stay open, closing the
 *     least recently active ones past `maxOpenSessionTabs`, and makes New
 *     session reuse an empty conversation tab that is already open instead of
 *     adding another. Public tab API only — no patch, applies without a
 *     reload.
 *
 * Shared plumbing lives beside them: `settings.ts` (the `claudeUiTweaks.*`
 * keys), `notify.ts` (the reload/restart prompts) and `log.ts` (the output
 * channel).
 */
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { offerReload, offerRestart } from "./notify";
import * as sessionPatch from "./session-patch/install";
import { pickSessionTabs } from "./session-tabs/inspect";
import { sessionFiles } from "./session-tabs/projects";
import type { SessionFile } from "./session-tabs/projects";
import { watchBlankReuse } from "./session-tabs/reuse";
import { describeSessionTabTypes, watchSessionTabs } from "./session-tabs/watch";
import {
  CFG,
  DEFAULT_MODE,
  ENABLED,
  INACTIVE_INDICATOR,
  MAX_OPEN_SESSION_TABS,
  MODE_SWITCHER,
  readEnabled,
  readMaxOpenSessionTabs,
  readReuseEmptySession,
  readWorkbenchEnabled,
  REUSE_EMPTY_SESSION,
  SEARCH_BUTTON,
  SEPARATE_PANEL_BACKGROUNDS,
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

/** The tab watchers, replaced whenever the master switch or their settings change. */
let tabWatch: vscode.Disposable | undefined;
let reuseWatch: vscode.Disposable | undefined;

/**
 * A live turn appends to its transcript, so the per-session title join
 * (tab label → transcript titles → that file's mtime) is the "still running"
 * signal the tab API lacks. Kept per session on purpose: a project-wide check
 * would freeze the cap while any session — including the one the user is
 * typing into — is live.
 */
function readSessionFiles(): SessionFile[] {
  const projectsRoot = path.join(os.homedir(), ".claude", "projects");
  const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
  return sessionFiles(folders, projectsRoot);
}

function syncTabWatch(): void {
  tabWatch?.dispose();
  tabWatch = undefined;
  const cap = readMaxOpenSessionTabs();
  if (readEnabled() && cap > 0) {
    tabWatch = watchSessionTabs({
      cap: () => readMaxOpenSessionTabs(),
      sessionFiles: readSessionFiles,
      log,
    });
    log(`watching session tabs (cap ${cap})`);
  }

  reuseWatch?.dispose();
  reuseWatch = undefined;
  if (readEnabled() && readReuseEmptySession()) {
    reuseWatch = watchBlankReuse({
      enabled: readReuseEmptySession,
      sessionFiles: readSessionFiles,
      log,
    });
    log("new sessions reuse an open empty conversation tab");
  }
}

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
  syncTabWatch();

  context.subscriptions.push(
    new vscode.Disposable(() => {
      tabWatch?.dispose();
      tabWatch = undefined;
      reuseWatch?.dispose();
      reuseWatch = undefined;
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (
        e.affectsConfiguration(`${CFG}.${ENABLED}`) ||
        e.affectsConfiguration(`${CFG}.${SEARCH_BUTTON}`) ||
        e.affectsConfiguration(`${CFG}.${MODE_SWITCHER}`) ||
        e.affectsConfiguration(`${CFG}.${DEFAULT_MODE}`) ||
        e.affectsConfiguration(`${CFG}.${WORKBENCH}`) ||
        e.affectsConfiguration(`${CFG}.${INACTIVE_INDICATOR}`) ||
        e.affectsConfiguration(`${CFG}.${REUSE_EMPTY_SESSION}`) ||
        e.affectsConfiguration(`${CFG}.${SEPARATE_PANEL_BACKGROUNDS}`)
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
      if (
        e.affectsConfiguration(`${CFG}.${ENABLED}`) ||
        e.affectsConfiguration(`${CFG}.${MAX_OPEN_SESSION_TABS}`) ||
        e.affectsConfiguration(`${CFG}.${REUSE_EMPTY_SESSION}`)
      ) {
        // Re-created rather than poked: the watcher holds the recency order,
        // and a changed cap should re-derive it from what it can observe, not
        // carry it across a semantics change.
        syncTabWatch();
      }
    }),
    vscode.commands.registerCommand(`${CFG}.listSessionTabs`, () =>
      pickSessionTabs({
        cap: () => readMaxOpenSessionTabs(),
        sessionFiles: readSessionFiles,
        log,
      }),
    ),
    vscode.commands.registerCommand(`${CFG}.reapply`, () => {
      sessionPatch.install(context, true, log, (names) =>
        offerReload(`patch applied (${names.join(", ")}).`),
      );
      void vscode.window.showInformationMessage("UI Tweaks: re-synced.");
    }),
    vscode.commands.registerCommand(`${CFG}.checkCompatibility`, () =>
      sessionPatch.checkCompatibility(context, log, () => {
        log(`session tabs: ${describeSessionTabTypes()}`);
        return describeWorkbench();
      }),
    ),
    vscode.commands.registerCommand(`${CFG}.repairWorkbench`, () => {
      // Respect the switch: a command must not write to the installation while
      // the setting that governs it says off.
      if (!readWorkbenchEnabled()) {
        void vscode.window.showInformationMessage(
          "UI Tweaks: workbench borders are off. Enable claudeUiTweaks.workbenchLayout first.",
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
  // Only the tab watcher is runtime; it is in context.subscriptions, so VS
  // Code disposes it. The patch and the workbench block are file-level.
}
