/**
 * Claude UI Tweaks — VS Code extension.
 *
 * Injects a self-contained IIFE into the active Claude Code webview bundle.
 * The IIFE adjusts the session manager panel's DOM at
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
 *     "Claude Chat Kit") are unaffected.
 */
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import * as workbench from "./workbench";

const CFG = "claudeUiTweaks";
const OFFICIAL_EXTENSION = "anthropic.claude-code";
const ENABLED = "enabled";
const SEARCH_BUTTON = "searchButton";
const MODE_SWITCHER = "modeSwitcher";
const DEFAULT_MODE = "defaultMode";
const INACTIVE_INDICATOR = "inactiveIndicator";
const WORKBENCH = "workbenchLayout";
const LEGACY_WORKBENCH = "workbenchBorders";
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

const WEBVIEW_OPEN = "/*cc-session-tweaks-start*/";
const WEBVIEW_CLOSE = "/*cc-session-tweaks-end*/";

let output: vscode.OutputChannel;

function log(m: string): void {
  output.appendLine(`[${new Date().toISOString()}] ${m}`);
}

// ---------------------------------------------------------------------------
// Discovery
// ---------------------------------------------------------------------------

/**
 * Resolved through the Extension API instead of scanning well-known folders:
 * Remote-SSH, portable installs and custom extension directories do not keep
 * extensions under ~/.vscode/extensions. `extensionDependencies` guarantees
 * the official extension is installed and activated before ours, so there is
 * also no ambiguity between several installed versions.
 */
function extensionDirs(): string[] {
  const dir = vscode.extensions.getExtension(OFFICIAL_EXTENSION)?.extensionPath;
  if (!dir) {
    log(`official ${OFFICIAL_EXTENSION} extension not found; nothing to patch`);
    return [];
  }
  const file = path.join(dir, "webview", "index.js");
  if (!fs.existsSync(file)) {
    log(`no webview bundle at ${file}; nothing to patch`);
    return [];
  }
  return [dir];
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
// Compatibility check
// ---------------------------------------------------------------------------

/**
 * The host selectors the renderer keys on, read from the payload itself so
 * this check cannot drift from what actually gets injected. Class-prefix
 * selectors contribute their prefix (`sessionItem_`); the host's status-light
 * attribute contributes `data-status-dot`.
 */
function rendererAnchors(renderer: string): string[] {
  const anchors = new Set<string>();
  for (const m of renderer.matchAll(/\[class\*="([^"]+)"\]/g)) {
    anchors.add(m[1]);
  }
  if (renderer.includes("[data-status-dot]")) anchors.add("data-status-dot");
  return [...anchors];
}

function checkCompatibility(context: vscode.ExtensionContext): void {
  try {
    const official = vscode.extensions.getExtension(OFFICIAL_EXTENSION);
    const version =
      (official?.packageJSON as { version?: string } | undefined)?.version ??
      "unknown";
    const dir = official?.extensionPath;
    const file = dir ? path.join(dir, "webview", "index.js") : undefined;
    const anchors = rendererAnchors(
      fs.readFileSync(
        path.join(context.extensionPath, "media", "session-tweaks.js"),
        "utf8",
      ),
    );

    let src: string | undefined;
    if (file && fs.existsSync(file)) src = fs.readFileSync(file, "utf8");
    const missing = src
      ? anchors.filter((anchor) => !src.includes(anchor))
      : anchors;
    const patched = src ? isPatched(src) : false;

    let verdict: string;
    if (!official || !src || missing.length > 0) {
      verdict = "incompatible with this Claude Code build";
    } else if (patched) {
      verdict = "fully applied";
    } else {
      verdict = "not applied yet";
    }

    log(`compatibility check: official version ${version}`);
    log(`webview bundle: ${src ? file : "missing (webview/index.js)"}`);
    log(`marker block: ${patched ? "present" : "absent"}`);
    log(
      `DOM anchors: ${anchors.length - missing.length}/${anchors.length} present` +
        (missing.length > 0 ? ` (missing: ${missing.join(", ")})` : ""),
    );
    log(`verdict: ${verdict}`);
    log(workbench.describeWorkbench());

    void vscode.window.showInformationMessage(`UI Tweaks: ${verdict}.`);
  } catch (e) {
    log(`compatibility check failed: ${(e as Error).message}`);
    void vscode.window.showWarningMessage(
      `Session Tweaks compatibility check failed: ${(e as Error).message}. See the output channel.`,
    );
  }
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
    .showInformationMessage(`UI Tweaks: ${reason}`, "Reload Window")
    .then((choice) => {
      if (choice === "Reload Window") {
        void vscode.commands.executeCommand("workbench.action.reloadWindow");
      }
    });
}

/**
 * The workbench stylesheet and the checksum that vouches for it are read at
 * different times: the stylesheet when a window loads, the checksum when the
 * main process starts. After a stylesheet write, a window reload therefore
 * validates the new stylesheet against the checksum still held in memory and
 * VS Code reports a corrupt installation until the app itself is quit and
 * reopened. Workbench-apply prompts ask for that restart instead of offering
 * the reload that triggers the warning.
 */
function offerRestart(reason: string): void {
  void vscode.window.showInformationMessage(
    `UI Tweaks: ${reason} Quit and reopen VS Code to apply them; a window reload reports a corrupt installation until then.`,
  );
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

/**
 * Renames the setting that used to be `workbenchBorders`. A user-level or
 * workspace-level value is carried over once and the old key is removed, so an
 * existing install keeps the feature on across the rename.
 */
async function migrateLegacyWorkbenchSetting(): Promise<void> {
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
async function pinSideBarLocations(): Promise<void> {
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
function applyWorkbench(extensionPath: string, enabled: boolean): void {
  if (enabled) {
    void pinSideBarLocations();
    const result = workbench.ensureWorkbench(extensionPath, log);
    if (result === "applied") {
      offerRestart("workbench styles applied.");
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

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  output = vscode.window.createOutputChannel("Claude UI Tweaks");
  context.subscriptions.push(output);

  await migrateLegacyWorkbenchSetting();

  const cfg = vscode.workspace.getConfiguration(CFG);
  const enabled = cfg.get<boolean>(ENABLED, true);
  if (enabled) {
    installAll(context);
  } else {
    log("disabled in settings; ensuring feature is off");
    disableFeature();
  }
  applyWorkbench(context.extensionPath, enabled && cfg.get<boolean>(WORKBENCH, false));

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
        const on = vscode.workspace.getConfiguration(CFG).get<boolean>(ENABLED, true);
        applyWorkbench(
          context.extensionPath,
          on && vscode.workspace.getConfiguration(CFG).get<boolean>(WORKBENCH, false),
        );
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
      void vscode.window.showInformationMessage("UI Tweaks: re-synced.");
    }),
    vscode.commands.registerCommand(`${CFG}.checkCompatibility`, () =>
      checkCompatibility(context),
    ),
    vscode.commands.registerCommand(`${CFG}.repairWorkbench`, () => {
      // Respect the switch: a command must not write to the installation while
      // the setting that governs it says off.
      if (!vscode.workspace.getConfiguration(CFG).get<boolean>(WORKBENCH, false)) {
        void vscode.window.showInformationMessage(
          "UI Tweaks: workbench borders are off. Enable claudeUiTweaks.workbenchBorders first.",
        );
        return;
      }
      const result = workbench.ensureWorkbench(context.extensionPath, log);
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
        restoreBundles();
        const workbenchResult = workbench.removeWorkbench(log);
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
