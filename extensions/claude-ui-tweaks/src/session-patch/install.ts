/**
 * Applying the patches to the installed Claude Code extension: the session
 * list webview bundle and, for New session reuse, the host bundle.
 *
 * The only module that touches the official extension's files. The string
 * surgery itself is in `splice.ts` (webview) and `host.ts` (extension.js);
 * this file is discovery, I/O and the decision of what to do with what is on
 * disk.
 */
import * as fs from "fs";
import * as path from "path";
import * as vm from "vm";
import * as vscode from "vscode";
import type { Log } from "../log";
import { readPatchOptions, readReuseEmptySession, type PatchOptions } from "../settings";
import { HOST_ANCHOR, HOST_GEN, patchHostText, stripHost } from "./host";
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
/** The official extension's host bundle; New session reuse is patched here. */
const HOST_BUNDLE = "extension.js";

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
  restored.push(...restoreHostBundles(log));
  return restored;
}

/** Does this build still have the anchor the host snippet needs? */
function parses(src: string): boolean {
  try {
    new vm.Script(src);
    return true;
  } catch {
    return false;
  }
}

/**
 * Write only when nobody else has written since `seen`. chat-kit patches the
 * same file and both extensions activate at window start, so a blind write
 * could drop whichever segment landed first.
 */
function writeIfUnchanged(file: string, seen: fs.Stats, text: string): boolean {
  const now = fs.statSync(file);
  if (now.mtimeMs !== seen.mtimeMs || now.size !== seen.size) return false;
  fs.writeFileSync(file, text);
  return true;
}

/**
 * Splice the host snippet into `extension.js`. Returns the names that changed;
 * a build whose anchor moved is named in `skipped` rather than guessed at.
 */
export function patchHostBundles(log: Log): {
  patched: string[];
  skipped: string[];
} {
  const patched: string[] = [];
  const skipped: string[] = [];
  for (const dir of extensionDirs(log)) {
    const file = path.join(dir, HOST_BUNDLE);
    const name = bundleName(dir);
    if (!fs.existsSync(file)) {
      skipped.push(`${name} (host: extension.js missing)`);
      continue;
    }
    let written = false;
    let reason = "";
    // Two attempts: the second re-reads after a concurrent writer touched the
    // file, so our segment is inserted into what is actually there.
    for (let attempt = 0; attempt < 2 && !written && reason === ""; attempt++) {
      try {
        const seen = fs.statSync(file);
        const onDisk = fs.readFileSync(file, "utf8");
        const result = patchHostText(onDisk);
        if (result.status === "current") break;
        if (result.status !== "patched") {
          reason = result.status;
          break;
        }
        if (!parses(result.text)) {
          reason = "patched host would not parse";
          break;
        }
        written = writeIfUnchanged(file, seen, result.text);
        if (!written) reason = attempt === 0 ? "" : "bundle changed while patching";
      } catch (e) {
        reason = (e as Error).message;
      }
    }
    if (written) {
      patched.push(`${name} (host)`);
      log(`host patched: ${name}`);
    } else if (reason) {
      skipped.push(`${name} (host: ${reason})`);
      log(`host: ${reason} in ${name}; left untouched`);
    }
  }
  return { patched, skipped };
}

/** Remove our host segment; returns the names that changed. */
export function restoreHostBundles(log: Log): string[] {
  const restored: string[] = [];
  for (const dir of extensionDirs(log)) {
    const file = path.join(dir, HOST_BUNDLE);
    const name = bundleName(dir);
    try {
      if (!fs.existsSync(file)) continue;
      const cur = fs.readFileSync(file, "utf8");
      const out = stripHost(cur);
      if (out === cur) continue;
      fs.writeFileSync(file, out);
      restored.push(`${bundleName(dir)} (host)`);
      log(`restored host: ${name}`);
    } catch (e) {
      log(`host restore failed for ${name}: ${(e as Error).message}`);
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
    // The host snippet is what keeps the duplicate tab from being created at
    // all; the tab watcher stays as the fallback for a build it cannot patch.
    const host = force || readReuseEmptySession()
      ? patchHostBundles(log)
      : { patched: restoreHostBundles(log), skipped: [] as string[] };
    const changed = [...patched, ...host.patched];
    if (changed.length > 0) onPatched(changed);
    for (const s of [...skipped, ...host.skipped]) log(`skipped: ${s}`);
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

    // The host snippet is optional (the tab watcher covers the same click),
    // so it is reported without changing the verdict.
    const hostFile = dir ? path.join(dir, HOST_BUNDLE) : undefined;
    let host: string | undefined;
    if (hostFile && fs.existsSync(hostFile)) host = fs.readFileSync(hostFile, "utf8");
    const hostAnchors = host ? host.split(HOST_ANCHOR).length - 1 : 0;

    log(`compatibility check: official version ${version}`);
    log(`webview bundle: ${src ? file : "missing (webview/index.js)"}`);
    log(`marker block: ${patched ? "present" : "absent"}`);
    log(
      `DOM anchors: ${anchors.length - missing.length}/${anchors.length} present` +
        (missing.length > 0 ? ` (missing: ${missing.join(", ")})` : ""),
    );
    log(`host extension.js: ${host ? hostFile : "missing"}`);
    log(
      `host marker block: ${host && host.includes(HOST_GEN) ? "present" : "absent"}` +
        `; anchor ${HOST_ANCHOR} ${hostAnchors}×`,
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
