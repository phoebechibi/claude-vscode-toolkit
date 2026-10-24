/**
 * Claude Changed Files Card — VS Code extension.
 *
 * Owns two halves of one feature and keeps them in sync:
 *
 *   Claude side — the `changed-files-card@personal` plugin (installed into the
 *   user's local directory marketplace by plugin-sync.ts). It contributes the
 *   Stop/PostToolUse hooks that emit a ```changed-files JSON fence. Hooks can
 *   be enabled/disabled/uninstalled through Claude's native plugin UI too; the
 *   plugin's own script additionally self-mutes unless this extension's host
 *   process is alive, so disabling the VS Code extension silences it even
 *   before the plugin state catches up.
 *
 *   VS Code side — an anchor-gated patch of each installed
 *   anthropic.claude-code-* chat webview bundle: a window.__ccFileOpen bridge
 *   (open_file RPC) plus the card renderer. This is the only piece that needs
 *   a window reload; the pristine bundle is kept as index.js.ccbak.
 *
 * Lifecycle via `claudeChangedFilesCard.enabled`: on → install/enable plugin +
 * patch bundles; off → disable plugin + restore bundles (plugin files stay,
 * matching native "disabled" semantics). The restore command performs a full
 * physical uninstall of both halves.
 */
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import {
  migrateLegacyHooks,
  setPluginDisabled,
  syncPluginInstall,
  uninstallPluginArtifacts,
  claudeHome,
  PLUGIN_ID,
} from "./plugin-sync";

const CFG = "claudeChangedFilesCard";
const ENABLED = "enabled";
const CLEANUP_FILE = "changed-files-card-cleanup.cjs";

const MARKER_A = "/*cc-cf-open-a*/";
const MARKER_B = "/*cc-cf-open-b*/";
const MARKER_C = "/*cc-cf-open-c*/";
const CARD_OPEN = "/*cc-changed-files-card-start*/";
const CARD_CLOSE = "/*cc-changed-files-card-end*/";
const POLISH_OPEN = "/*cc-chat-polish-start*/";
const POLISH_CLOSE = "/*cc-chat-polish-end*/";

const CHAT_POLISH = "chatPolish";

const ANCHOR_A = 'sendInput($,J,Z,X){this.send({type:"io_message"';
const REPLACE_A =
  'sendInput($,J,Z,X){' +
  MARKER_A +
  'window.__ccFileOpen??=(p,l)=>this.sendRequest({type:"open_file",filePath:p,location:l});' +
  'this.send({type:"io_message"';
const ANCHOR_B =
  'openFile($,J){return this.sendRequest({type:"open_file",filePath:$,location:J})}';
const REPLACE_B =
  "openFile($,J){" +
  MARKER_B +
  "window.__ccFileOpen??=(p,l)=>this.sendRequest({type:\"open_file\",filePath:p,location:l});" +
  "return this.sendRequest({type:\"open_file\",filePath:$,location:J})}";
// Early-binding anchor: sendRequest is the RPC funnel; requestInit() calls it
// with {type:"init"} during view startup, so the bridge exists before any
// transcript card (including resumed-session history cards) can be clicked.
const ANCHOR_C = "sendRequest($,J,Z,X=d$1()){";
const REPLACE_C =
  ANCHOR_C +
  MARKER_C +
  'window.__ccFileOpen??=(p,l)=>this.sendRequest({type:"open_file",filePath:p,location:l});';

const LEGACY_SNIPPET =
  "/*cc-cf-open*/" +
  'window.__ccFileOpen??=(p,l)=>this.sendRequest({type:"open_file",filePath:p,location:l});';
const V1_ANCHOR = 'sendInput($,J,Z,X){/*cc-cf-open*/';

let output: vscode.OutputChannel;

function log(m: string): void {
  output.appendLine(`[${new Date().toISOString()}] ${m}`);
}

function hooksDir(): string {
  return path.join(claudeHome(), "hooks");
}

// ---------------------------------------------------------------------------
// Live-host marker: lets the plugin hook follow the extension's enable state.
// ---------------------------------------------------------------------------

function hostsFile(): string {
  return path.join(hooksDir(), ".changed-files-state", "hosts.json");
}

/** Same tmp+rename idiom as plugin-sync: the hook treats an unparseable
 *  hosts.json as "no live host", so a reader must never see a torn write. */
function writeHostsAtomic(file: string, hosts: Array<{ pid: number }>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
  fs.writeFileSync(tmp, JSON.stringify(hosts));
  fs.renameSync(tmp, file);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function claimHost(): void {
  try {
    const file = hostsFile();
    let hosts: Array<{ pid: number }> = [];
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (Array.isArray(parsed)) hosts = parsed;
    } catch {
      /* absent/corrupt */
    }
    hosts = hosts.filter(
      (h) => h && Number.isInteger(h.pid) && h.pid !== process.pid && pidAlive(h.pid),
    );
    if (!hosts.some((h) => h.pid === process.pid)) {
      hosts.push({ pid: process.pid });
    }
    writeHostsAtomic(file, hosts);
  } catch (e) {
    log(`host claim failed: ${(e as Error).message}`);
  }
}

function releaseHost(): void {
  try {
    const file = hostsFile();
    let hosts: Array<{ pid: number }> = [];
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (Array.isArray(parsed)) hosts = parsed;
    } catch {
      return;
    }
    const rest = hosts.filter((h) => h && h.pid !== process.pid);
    if (rest.length > 0) {
      writeHostsAtomic(file, rest);
    } else {
      fs.rmSync(file, { force: true });
    }
  } catch {
    /* best effort */
  }
}

// ---------------------------------------------------------------------------
// Standalone cleanup helper (also usable after this VSIX is uninstalled).
// ---------------------------------------------------------------------------

function installCleanupHelper(context: vscode.ExtensionContext): void {
  const src = path.join(context.extensionPath, "assets", CLEANUP_FILE);
  const dst = path.join(hooksDir(), CLEANUP_FILE);
  const wanted = fs.readFileSync(src, "utf8");
  let current = "";
  try {
    current = fs.readFileSync(dst, "utf8");
  } catch {
    /* absent */
  }
  if (current !== wanted) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, wanted);
  }
}

function removeCleanupHelper(): void {
  const f = path.join(hooksDir(), CLEANUP_FILE);
  try {
    const head = fs.readFileSync(f, "utf8").slice(0, 400);
    if (head.includes("managed by the")) {
      fs.unlinkSync(f);
    }
  } catch {
    /* gone / unmanaged */
  }
}

// ---------------------------------------------------------------------------
// Webview bundle patch
// ---------------------------------------------------------------------------

const CLAUDE_CODE_ID = "anthropic.claude-code";

/**
 * The official extension's install dir, resolved through the extension
 * registry so custom --extensions-dir, portable and remote installs work.
 * Absent or without a webview bundle: log and leave the patch alone.
 */
function extensionDirs(): string[] {
  const ext = vscode.extensions.getExtension(CLAUDE_CODE_ID);
  if (!ext) {
    log(`${CLAUDE_CODE_ID} not found; webview patch skipped`);
    return [];
  }
  if (!fs.existsSync(path.join(ext.extensionPath, "webview", "index.js"))) {
    log(`webview/index.js missing in ${ext.extensionPath}; webview patch skipped`);
    return [];
  }
  return [ext.extensionPath];
}

function countOccurrences(s: string, sub: string): number {
  return s.split(sub).length - 1;
}

function unpatchSurgical(src: string): string {
  let out = src;
  const openSnippet =
    'window.__ccFileOpen??=(p,l)=>this.sendRequest({type:"open_file",filePath:p,location:l});';
  for (const snip of [
    MARKER_A + openSnippet,
    MARKER_B + openSnippet,
    MARKER_C + openSnippet,
    LEGACY_SNIPPET,
  ]) {
    out = out.split(snip).join("");
  }
  out = out.split(V1_ANCHOR).join('sendInput($,J,Z,X){');
  for (const [open, close] of [
    [CARD_OPEN, CARD_CLOSE],
    [POLISH_OPEN, POLISH_CLOSE],
  ]) {
    const closeEscaped = close.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(
      new RegExp("\\n;?" + open.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[\\s\\S]*?" + closeEscaped + "\\s*\\n?", "g"),
      "\n",
    );
  }
  return out;
}

function isPatched(src: string): boolean {
  return (
    src.includes(MARKER_A) ||
    src.includes(MARKER_B) ||
    src.includes(MARKER_C) ||
    src.includes(CARD_OPEN) ||
    src.includes(POLISH_OPEN) ||
    src.includes("/*cc-cf-open*/")
  );
}

function patchBundles(renderer: string, polish: string | null): {
  patched: string[];
  skipped: string[];
} {
  const patched: string[] = [];
  const skipped: string[] = [];
  const wanted = renderer.trim();
  const polishWanted = polish ? polish.trim() : "";

  for (const dir of extensionDirs()) {
    const file = path.join(dir, "webview", "index.js");
    const backup = file + ".ccbak";
    const name = path.basename(dir).replace("anthropic.claude-code-", "");

    const onDisk = fs.readFileSync(file, "utf8");

    // Pure skip when already at target — rewriting here would re-prompt on
    // every window reload forever. Any generation of opener marker counts;
    // the polish segment must match the setting (present when on, absent off).
    const hasOpener =
      onDisk.includes(MARKER_A) || onDisk.includes(MARKER_B) || onDisk.includes(MARKER_C);
    const polishOk = polishWanted
      ? onDisk.includes(polishWanted)
      : !onDisk.includes(POLISH_OPEN);
    if (hasOpener && onDisk.includes(wanted) && polishOk) {
      continue;
    }

    let src = onDisk;
    if (isPatched(src)) {
      src = fs.existsSync(backup) ? fs.readFileSync(backup, "utf8") : unpatchSurgical(src);
    }
    if (isPatched(src)) {
      skipped.push(`${name} (could not establish pristine baseline)`);
      continue;
    }

    let out = src;
    let anchorHit = false;
    for (const [anchor, replacement, marker] of [
      [ANCHOR_A, REPLACE_A, MARKER_A],
      [ANCHOR_B, REPLACE_B, MARKER_B],
      [ANCHOR_C, REPLACE_C, MARKER_C],
    ] as const) {
      if (countOccurrences(out, anchor) === 1) {
        out = out.replace(anchor, replacement);
        anchorHit = true;
      } else {
        log(`webview anchor ${marker} ${countOccurrences(out, anchor)}× in ${name}`);
      }
    }
    if (!anchorHit) {
      skipped.push(`${name} (anchor missing — update the extension)`);
      log(`webview: no usable anchor in ${name}; left untouched`);
      continue;
    }
    let tail = "";
    if (!out.includes(CARD_OPEN)) tail += "\n;" + wanted;
    if (polishWanted && !out.includes(POLISH_OPEN)) tail += "\n;" + polishWanted;
    if (tail) {
      out = out.replace(/\s*$/, "") + tail + "\n";
    }
    if (!fs.existsSync(backup)) {
      fs.writeFileSync(backup, src);
    }
    fs.writeFileSync(file, out);
    patched.push(name);
    log(`webview patched: ${name}`);
  }
  return { patched, skipped };
}

function restoreBundles(): string[] {
  const restored: string[] = [];
  for (const dir of extensionDirs()) {
    const file = path.join(dir, "webview", "index.js");
    const backup = file + ".ccbak";
    const name = path.basename(dir).replace("anthropic.claude-code-", "");
    try {
      const cur = fs.readFileSync(file, "utf8");
      if (!isPatched(cur)) {
        // Not ours: never overwrite a live bundle with a stale backup.
        continue;
      }
      if (fs.existsSync(backup)) {
        fs.copyFileSync(backup, file);
        fs.unlinkSync(backup);
        restored.push(name);
        log(`webview restored: ${name}`);
      } else {
        fs.writeFileSync(file, unpatchSurgical(cur));
        restored.push(name);
      }
    } catch (e) {
      log(`restore failed for ${name}: ${(e as Error).message}`);
    }
  }
  return restored;
}

// ---------------------------------------------------------------------------
// Compatibility check
// ---------------------------------------------------------------------------

/** Read-only view of the Claude-side half at the paths plugin-sync owns. */
function pluginState(): { installed: boolean; enabled: boolean } {
  let enabled = false;
  try {
    const d = JSON.parse(
      fs.readFileSync(path.join(claudeHome(), "settings.json"), "utf8"),
    );
    enabled = d?.enabledPlugins?.[PLUGIN_ID] === true;
  } catch {
    /* absent/unreadable */
  }
  let installed = false;
  try {
    const d = JSON.parse(
      fs.readFileSync(
        path.join(claudeHome(), "plugins", "installed_plugins.json"),
        "utf8",
      ),
    );
    installed = Boolean(d?.plugins?.[PLUGIN_ID]?.length);
  } catch {
    /* absent/unreadable */
  }
  return { installed, enabled };
}

function compatibilityReport(): { lines: string[]; verdict: string } {
  const lines: string[] = [];
  let verdict = "incompatible";
  const ext = vscode.extensions.getExtension(CLAUDE_CODE_ID);
  if (!ext) {
    lines.push(`official Claude Code: not installed (${CLAUDE_CODE_ID})`);
  } else {
    const version = String(ext.packageJSON?.version ?? "unknown");
    const file = path.join(ext.extensionPath, "webview", "index.js");
    lines.push(`official Claude Code: ${version} (${ext.extensionPath})`);
    if (!fs.existsSync(file)) {
      lines.push("webview/index.js: missing");
    } else {
      const onDisk = fs.readFileSync(file, "utf8");
      // Anchors are measured against the bundle without our insertions, so a
      // patched install reports the same anchor health as a pristine one.
      const baseline = isPatched(onDisk) ? unpatchSurgical(onDisk) : onDisk;
      const cardMarkers =
        onDisk.includes(CARD_OPEN) && onDisk.includes(CARD_CLOSE);
      const bridgeMarkers =
        onDisk.includes(MARKER_A) ||
        onDisk.includes(MARKER_B) ||
        onDisk.includes(MARKER_C);
      const anchorCounts = [ANCHOR_A, ANCHOR_B, ANCHOR_C].map((a) =>
        countOccurrences(baseline, a),
      );
      const patchable = anchorCounts.some((n) => n === 1);
      lines.push("webview/index.js: present");
      lines.push(
        `card-renderer markers: ${cardMarkers ? "present" : "missing"}`,
      );
      lines.push(`RPC bridge markers: ${bridgeMarkers ? "present" : "missing"}`);
      lines.push(
        `RPC bridge anchors: A ${anchorCounts[0]}×, B ${anchorCounts[1]}×, ` +
          `C ${anchorCounts[2]}×${patchable ? "" : " (no usable anchor)"}`,
      );
      verdict = !patchable
        ? "incompatible"
        : cardMarkers && bridgeMarkers
          ? "applied"
          : "not applied";
      if (patchable && isPatched(onDisk) && !(cardMarkers && bridgeMarkers)) {
        lines.push("partial patch detected; run Re-apply");
      }
    }
  }
  const plugin = pluginState();
  lines.push(
    `Claude plugin: ${plugin.installed ? "installed" : "not installed"}, ` +
      `${plugin.enabled ? "enabled" : "not enabled"}`,
  );
  if (verdict === "applied" && !(plugin.installed && plugin.enabled)) {
    lines.push("note: cards stay empty until the plugin is installed and enabled");
  }
  lines.push(`verdict: ${verdict}`);
  return { lines, verdict };
}

function checkCompatibility(): void {
  try {
    const { lines, verdict } = compatibilityReport();
    for (const line of lines) log(line);
    output.show(true);
    void vscode.window.showInformationMessage(
      `Changed Files Card: ${verdict}. See the output channel for details.`,
    );
  } catch (e) {
    log(`compatibility check failed: ${(e as Error).message}`);
    void vscode.window.showWarningMessage(
      `Changed Files Card: compatibility check failed: ${(e as Error).message}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

function offerReload(reason: string): void {
  void vscode.window
    .showInformationMessage(`Changed Files Card: ${reason}`, "Reload Window")
    .then((choice) => {
      if (choice === "Reload Window") {
        void vscode.commands.executeCommand("workbench.action.reloadWindow");
      }
    });
}

let heartbeat: ReturnType<typeof setInterval> | null = null;

function startHeartbeat(): void {
  if (heartbeat) return;
  claimHost();
  heartbeat = setInterval(claimHost, 30_000);
}

function stopHeartbeat(): void {
  if (heartbeat) {
    clearInterval(heartbeat);
    heartbeat = null;
  }
  releaseHost();
}

function installAll(context: vscode.ExtensionContext, force = false): void {
  try {
    startHeartbeat();
    installCleanupHelper(context);
    migrateLegacyHooks(log);
    syncPluginInstall(context, log, force);
    const renderer = fs.readFileSync(
      path.join(context.extensionPath, "media", "card-renderer.js"),
      "utf8",
    );
    let polish: string | null = null;
    if (vscode.workspace.getConfiguration(CFG).get<boolean>(CHAT_POLISH, true)) {
      polish = fs.readFileSync(
        path.join(context.extensionPath, "media", "chat-polish.js"),
        "utf8",
      );
    }
    const { patched, skipped } = patchBundles(renderer, polish);
    if (patched.length > 0) {
      offerReload(`webview patch applied (${patched.join(", ")}).`);
    }
    // Anchor drift after an official update otherwise fails silently and the
    // card quietly turns back into a JSON block — say so, once per version.
    for (const s of skipped) {
      log(`skipped: ${s}`);
      if (s.includes("anchor missing")) {
        const key = `anchorWarn:${s}`;
        if (!context.globalState.get(key)) {
          void context.globalState.update(key, true);
          void vscode.window.showWarningMessage(
            `Changed Files Card: ${s}. Cards stay disabled for that build until this extension is updated.`,
          );
        }
      }
    }
  } catch (e) {
    log(`install failed: ${(e as Error).message}`);
    void vscode.window.showWarningMessage(
      `Changed Files Card install failed: ${(e as Error).message}. See the output channel.`,
    );
  }
}

/** Set while the restore command performs its physical uninstall, so the
 *  setting-change handler does not re-write the disabled plugin flag. */
let restoring = false;

/** Setting off: functional disable — plugin flagged off, bundles restored. */
function disableFeature(): void {
  try {
    stopHeartbeat();
    const restored = restoreBundles();
    setPluginDisabled();
    if (restored.length > 0) {
      offerReload("feature disabled, original webview restored.");
    }
    log("feature disabled");
  } catch (e) {
    log(`disable failed: ${(e as Error).message}`);
  }
}

/** Restore command: physical uninstall of both halves (keeps the VSIX). */
function fullUninstall(): void {
  try {
    stopHeartbeat();
    restoreBundles();
    uninstallPluginArtifacts(log);
    migrateLegacyHooks(log);
    removeCleanupHelper();
    try {
      fs.rmSync(path.join(hooksDir(), ".changed-files-state"), {
        recursive: true,
        force: true,
      });
    } catch {
      /* ignore */
    }
    offerReload("everything restored. Reload to release the old webview.");
  } catch (e) {
    log(`uninstall failed: ${(e as Error).message}`);
  }
}

export function activate(context: vscode.ExtensionContext): void {
  output = vscode.window.createOutputChannel("Claude Changed Files Card");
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
      if (e.affectsConfiguration(`${CFG}.${ENABLED}`)) {
        const on = vscode.workspace.getConfiguration(CFG).get<boolean>(ENABLED, true);
        if (on) {
          installAll(context, true); // explicit user toggle: force enable
        } else if (!restoring) {
          disableFeature();
        }
      } else if (e.affectsConfiguration(`${CFG}.${CHAT_POLISH}`)) {
        // Polish is bundle-only; the plugin/hook half is untouched, and a
        // native plugin opt-out must not be overridden (force = false).
        if (vscode.workspace.getConfiguration(CFG).get<boolean>(ENABLED, true)) {
          installAll(context, false);
        }
      }
    }),
    vscode.commands.registerCommand(`${CFG}.toggle`, async () => {
      const c = vscode.workspace.getConfiguration(CFG);
      const on = c.get<boolean>(ENABLED, true);
      await c.update(ENABLED, !on, vscode.ConfigurationTarget.Global);
    }),
    vscode.commands.registerCommand(`${CFG}.togglePolish`, async () => {
      const c = vscode.workspace.getConfiguration(CFG);
      const on = c.get<boolean>(CHAT_POLISH, true);
      await c.update(CHAT_POLISH, !on, vscode.ConfigurationTarget.Global);
    }),
    vscode.commands.registerCommand(`${CFG}.reapply`, () => {
      installAll(context, true);
      void vscode.window.showInformationMessage("Changed Files Card: re-synced.");
    }),
    vscode.commands.registerCommand("claudeChangedFilesCard.checkCompatibility", () => {
      checkCompatibility();
    }),
    vscode.commands.registerCommand(`${CFG}.restore`, async () => {
      // Flip first so the change handler performs the functional disable,
      // then remove the physical artifacts without that handler re-adding
      // the enabledPlugins flag.
      restoring = true;
      try {
        await vscode.workspace
          .getConfiguration(CFG)
          .update(ENABLED, false, vscode.ConfigurationTarget.Global);
        fullUninstall();
      } finally {
        setTimeout(() => {
          restoring = false;
        }, 0);
      }
    }),
  );

  // Heartbeat lifecycle is owned by installAll/disableFeature so runtime
  // toggles start/stop it instead of leaving a stale interval that would
  // resurrect hosts.json after a physical uninstall.
  log("activated");
}

export function deactivate(): void {
  // Release THIS window's host. Other windows keep their PIDs; the hook prunes
  // dead entries. Bundle/plugin removal happens only via the setting toggle or
  // the restore command, not on every reload/quit.
  stopHeartbeat();
}
