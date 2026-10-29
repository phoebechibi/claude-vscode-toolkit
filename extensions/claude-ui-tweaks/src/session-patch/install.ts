/**
 * Applying the patch to the installed Claude Code webview bundle.
 *
 * The only module that touches the official extension's files. The string
 * surgery itself is in `splice.ts`; this file is discovery, I/O and the
 * decision of what to do with what is on disk.
 */
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import type { Log } from "../log";
import { readPatchOptions, type PatchOptions } from "../settings";
import {
  isPatched,
  patchWebview,
  preludeFor,
  rendererAnchors,
  unpatchSurgical,
  WEBVIEW_OPEN,
} from "./splice";

/** The bundle both this extension's session patch and chat-kit append to. */
export const OFFICIAL_EXTENSION = "anthropic.claude-code";

/** The injected payload, built by esbuild from `media-src/session-tweaks.ts`. */
const PAYLOAD = path.join("media", "session-tweaks.js");
const BUNDLE = path.join("webview", "index.js");

/**
 * Resolved through the Extension API instead of scanning well-known folders:
 * Remote-SSH, portable installs and custom extension directories do not keep
 * extensions under ~/.vscode/extensions. `extensionDependencies` guarantees
 * the official extension is installed and activated before ours, so there is
 * also no ambiguity between several installed versions.
 */
function extensionDirs(log: Log): string[] {
  const dir = vscode.extensions.getExtension(OFFICIAL_EXTENSION)?.extensionPath;
  if (!dir) {
    log(`official ${OFFICIAL_EXTENSION} extension not found; nothing to patch`);
    return [];
  }
  const file = path.join(dir, BUNDLE);
  if (!fs.existsSync(file)) {
    log(`no webview bundle at ${file}; nothing to patch`);
    return [];
  }
  return [dir];
}

function payloadPath(context: vscode.ExtensionContext): string {
  return path.join(context.extensionPath, PAYLOAD);
}

function bundleName(dir: string): string {
  return path.basename(dir).replace("anthropic.claude-code-", "");
}

export function patchBundles(
  renderer: string,
  opts: PatchOptions,
  log: Log,
): { patched: string[]; skipped: string[] } {
  const patched: string[] = [];
  const skipped: string[] = [];
  const prelude = preludeFor(opts);

  for (const dir of extensionDirs(log)) {
    const file = path.join(dir, BUNDLE);
    const name = bundleName(dir);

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

export function restoreBundles(log: Log): string[] {
  const restored: string[] = [];
  for (const dir of extensionDirs(log)) {
    const file = path.join(dir, BUNDLE);
    const name = bundleName(dir);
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

/**
 * Apply the payload with the current (or, when forced, the all-on) options.
 * `onPatched` is the caller's reload prompt: this module does not decide how
 * a patch gets picked up.
 */
export function install(
  context: vscode.ExtensionContext,
  force: boolean,
  log: Log,
  onPatched: (names: string[]) => void,
): void {
  try {
    const renderer = fs.readFileSync(payloadPath(context), "utf8");
    const { patched, skipped } = patchBundles(renderer, readPatchOptions(force), log);
    if (patched.length > 0) onPatched(patched);
    for (const s of skipped) log(`skipped: ${s}`);
  } catch (e) {
    log(`install failed: ${(e as Error).message}`);
    void vscode.window.showWarningMessage(
      `Session Tweaks install failed: ${(e as Error).message}. See the output channel.`,
    );
  }
}

/** Remove our segment; `onRestored` gets the bundles that actually changed. */
export function disable(log: Log, onRestored: (names: string[]) => void): void {
  try {
    const restored = restoreBundles(log);
    if (restored.length > 0) onRestored(restored);
    log("feature disabled");
  } catch (e) {
    log(`disable failed: ${(e as Error).message}`);
  }
}

/**
 * Reads the bundle on disk and reports whether the payload's anchors are
 * still there. `describeWorkbench` is passed in so this check can print the
 * other half of the extension without importing it.
 */
export function checkCompatibility(
  context: vscode.ExtensionContext,
  log: Log,
  describeWorkbench: () => string,
): void {
  try {
    const official = vscode.extensions.getExtension(OFFICIAL_EXTENSION);
    const version =
      (official?.packageJSON as { version?: string } | undefined)?.version ??
      "unknown";
    const dir = official?.extensionPath;
    const file = dir ? path.join(dir, BUNDLE) : undefined;
    const anchors = rendererAnchors(fs.readFileSync(payloadPath(context), "utf8"));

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
    log(describeWorkbench());

    void vscode.window.showInformationMessage(`UI Tweaks: ${verdict}.`);
  } catch (e) {
    log(`compatibility check failed: ${(e as Error).message}`);
    void vscode.window.showWarningMessage(
      `Session Tweaks compatibility check failed: ${(e as Error).message}. See the output channel.`,
    );
  }
}
