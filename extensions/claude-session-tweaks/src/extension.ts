/**
 * Claude Session Tweaks — VS Code extension.
 *
 * Injects a self-contained IIFE into each installed `anthropic.claude-code-*`
 * webview bundle. The IIFE adjusts the session manager panel's DOM at
 * runtime: a full-width Search button, a Group/Project segmented control,
 * date grouping, and placeholder dots that keep session titles aligned.
 *
 * ## Why this is append-only
 *
 * An earlier revision also spliced JSX into the panel's render function to
 * make React aware of an injected button. It crashed the whole panel:
 * `F(...)` in that bundle is not React.createElement but a typed factory that
 * reads `type.key`, so `F(null)` threw. Nothing here needs React to know
 * about us — every adjustment is plain DOM work — so this version appends the
 * IIFE and touches no existing code.
 *
 * Consequences worth knowing:
 *   - The host bundle (extension.js) is never patched.
 *   - The webview bundle is only ever appended to.
 *   - If an official update reshapes the panel, our adjustments stop applying
 *     and the panel keeps working exactly as shipped.
 *   - Removal is a single tail splice, so co-installed patchers (notably
 *     "Claude Changed Files Card") are unaffected.
 */
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";

const CFG = "claudeSessionTweaks";
const ENABLED = "enabled";
const SEARCH_BUTTON = "searchButton";
const MODE_SWITCHER = "modeSwitcher";
const DEFAULT_MODE = "defaultMode";
const INACTIVE_INDICATOR = "inactiveIndicator";

const WEBVIEW_OPEN = "/*cc-session-tweaks-start*/";
const WEBVIEW_CLOSE = "/*cc-session-tweaks-end*/";

let output: vscode.OutputChannel;

function log(m: string): void {
  output.appendLine(`[${new Date().toISOString()}] ${m}`);
}

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

function extensionDirs(): string[] {
  const homes = [
    path.join(os.homedir(), ".vscode", "extensions"),
    path.join(os.homedir(), ".vscode-insiders", "extensions"),
    path.join(os.homedir(), ".cursor", "extensions"),
  ];
  const out: string[] = [];
  for (const root of homes) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(root);
    } catch {
      continue;
    }
    for (const name of names) {
      if (
        name.startsWith("anthropic.claude-code-") &&
        fs.existsSync(path.join(root, name, "webview", "index.js"))
      ) {
        out.push(path.join(root, name));
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Patch primitives
// ---------------------------------------------------------------------------

/** The options line written ahead of the IIFE, shared with the ready-check. */
function preludeFor(opts: {
  searchButton: boolean;
  modeSwitcher: boolean;
  inactiveIndicator: boolean;
  defaultMode: string;
}): string {
  return (
    "window.__ccStweaksOpts=" +
    JSON.stringify({
      searchButton: opts.searchButton,
      modeSwitcher: opts.modeSwitcher,
      inactiveIndicator: opts.inactiveIndicator,
      defaultMode: opts.defaultMode,
    }) +
    ";"
  );
}

function isPatched(src: string): boolean {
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
 */
function unpatchSurgical(src: string): string {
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

function patchWebview(src: string, renderer: string, prelude: string): string {
  let out = src;
  if (!out.includes(WEBVIEW_OPEN)) {
    out = out.replace(/\s*$/, "") + "\n;" + prelude + renderer.trim() + "\n";
  }
  return out;
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

function patchBundles(
  renderer: string,
  opts: {
    searchButton: boolean;
    modeSwitcher: boolean;
    inactiveIndicator: boolean;
    defaultMode: string;
  },
): { patched: string[]; skipped: string[] } {
  const patched: string[] = [];
  const skipped: string[] = [];
  const prelude = preludeFor(opts);

  for (const dir of extensionDirs()) {
    const file = path.join(dir, "webview", "index.js");
    const name = path.basename(dir).replace("anthropic.claude-code-", "");

    try {
      const onDisk = fs.readFileSync(file, "utf8");

      // Pure skip when already at target: rewriting here would re-prompt on
      // every window reload forever. Options are baked in, so the prelude has
      // to match too or a sub-setting change would be silently ignored.
      const ready =
        onDisk.includes(WEBVIEW_OPEN) &&
        onDisk.includes(prelude) &&
        onDisk.includes(renderer.trim());
      if (ready) continue;

      // Baseline = whatever is on disk with only OUR segment removed. This is
      // the coexistence-critical choice: a `.ccbak` next to the bundle is
      // owned by another patcher (the changed-files card) and holds the truly
      // pristine bundle WITHOUT that extension's live segment. Reading it and
      // appending ours would silently delete their work. Surgical removal of
      // only our own marker preserves every other patcher.
      let src = isPatched(onDisk) ? unpatchSurgical(onDisk) : onDisk;
      if (isPatched(src)) {
        skipped.push(`${name} (could not remove a previous segment cleanly)`);
        log(`no clean baseline for ${name}; left untouched`);
        continue;
      }

      const out = patchWebview(src, renderer, prelude);
      if (out === src) {
        skipped.push(`${name} (no change)`);
        continue;
      }

      // We never create or read a .ccbak: the name is claimed by the
      // changed-files card, and append-only patches do not need one — removal
      // is a marker-splice, not a file restore.
      fs.writeFileSync(file, out);
      patched.push(name);
      log(`patched: ${name}`);
    } catch (e) {
      skipped.push(`${name} (${(e as Error).message})`);
      log(`patch failed for ${name}: ${(e as Error).message}`);
    }
  }
  return { patched, skipped };
}

function restoreBundles(): string[] {
  const restored: string[] = [];
  for (const dir of extensionDirs()) {
    const file = path.join(dir, "webview", "index.js");
    const name = path.basename(dir).replace("anthropic.claude-code-", "");
    try {
      const cur = fs.readFileSync(file, "utf8");
      if (!isPatched(cur)) continue;
      // Surgical only: splice our own segment and leave every other patcher
      // (the changed-files card) and the .ccbak it owns untouched.
      fs.writeFileSync(file, unpatchSurgical(cur));
      restored.push(name);
      log(`restored: ${name}`);
    } catch (e) {
      log(`restore failed for ${name}: ${(e as Error).message}`);
    }
  }
  return restored;
}

function offerReload(reason: string): void {
  void vscode.window
    .showInformationMessage(`Session Tweaks: ${reason}`, "Reload Window")
    .then((choice) => {
      if (choice === "Reload Window") {
        void vscode.commands.executeCommand("workbench.action.reloadWindow");
      }
    });
}

function installAll(context: vscode.ExtensionContext, force = false): void {
  try {
    const cfg = vscode.workspace.getConfiguration(CFG);
    const renderer = fs.readFileSync(
      path.join(context.extensionPath, "media", "session-tweaks.js"),
      "utf8",
    );
    const opts = {
      searchButton: force ? true : cfg.get<boolean>(SEARCH_BUTTON, true),
      modeSwitcher: force ? true : cfg.get<boolean>(MODE_SWITCHER, true),
      inactiveIndicator: force ? true : cfg.get<boolean>(INACTIVE_INDICATOR, true),
      defaultMode: force
        ? "timeline"
        : cfg.get<string>(DEFAULT_MODE, "timeline") === "group"
          ? "group"
          : "timeline",
    };

    const { patched, skipped } = patchBundles(renderer, opts);
    if (patched.length > 0) offerReload(`patch applied (${patched.join(", ")}).`);
    for (const s of skipped) log(`skipped: ${s}`);
  } catch (e) {
    log(`install failed: ${(e as Error).message}`);
    void vscode.window.showWarningMessage(
      `Session Tweaks install failed: ${(e as Error).message}. See the output channel.`,
    );
  }
}

/** Set while restore runs, so the setting-change handler does not re-patch. */
let restoring = false;

function disableFeature(): void {
  try {
    const restored = restoreBundles();
    if (restored.length > 0) offerReload("feature disabled, original bundle restored.");
    log("feature disabled");
  } catch (e) {
    log(`disable failed: ${(e as Error).message}`);
  }
}

export function activate(context: vscode.ExtensionContext): void {
  output = vscode.window.createOutputChannel("Claude Session Tweaks");
  context.subscriptions.push(output);

  const cfg = vscode.workspace.getConfiguration(CFG);
  if (cfg.get<boolean>(ENABLED, true)) {
    installAll(context);
  } else {
    log("disabled in settings; ensuring feature is off");
    disableFeature();
  }

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (
        e.affectsConfiguration(`${CFG}.${ENABLED}`) ||
        e.affectsConfiguration(`${CFG}.${SEARCH_BUTTON}`) ||
        e.affectsConfiguration(`${CFG}.${MODE_SWITCHER}`) ||
        e.affectsConfiguration(`${CFG}.${DEFAULT_MODE}`) ||
        e.affectsConfiguration(`${CFG}.${INACTIVE_INDICATOR}`)
      ) {
        const on = vscode.workspace.getConfiguration(CFG).get<boolean>(ENABLED, true);
        if (on) {
          // Not `force`: a sub-setting change must preserve the others, and
          // the prelude comparison is what makes this re-patch instead of
          // taking the ready skip.
          installAll(context, false);
        } else if (!restoring) {
          disableFeature();
        }
      }
    }),
    vscode.commands.registerCommand(`${CFG}.reapply`, () => {
      installAll(context, true);
      void vscode.window.showInformationMessage("Session Tweaks: re-synced.");
    }),
    vscode.commands.registerCommand(`${CFG}.restore`, async () => {
      restoring = true;
      try {
        await vscode.workspace
          .getConfiguration(CFG)
          .update(ENABLED, false, vscode.ConfigurationTarget.Global);
        restoreBundles();
        offerReload("everything restored. Reload to release the old webview.");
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
