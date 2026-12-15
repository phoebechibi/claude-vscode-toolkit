import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import {
  PLUGIN_ID,
  claudeHome,
  marketRoot,
  pluginInfo,
  setPluginDisabled,
  syncPluginInstall,
  uninstallPluginArtifacts,
} from "./plugin-sync";

const APP = "/Applications/Claude Notifier for VS Code.app";
const TN = path.join(APP, "Contents", "MacOS", "terminal-notifier");
const OUTPUT = "Claude Notify";
const SETUP_PROMPTED = "setupPrompted";
const SETTINGS_SECTION = "claudeNotify";

let output: vscode.OutputChannel | undefined;

function enabled(): boolean {
  return vscode.workspace.getConfiguration(SETTINGS_SECTION).get<boolean>("enabled", true);
}

function showOutput(): void {
  output?.show(true);
}

/** The bundled helper is an arm64 build with LSMinimumSystemVersion 27. */
function helperIncompatibility(): string {
  const parts: string[] = [];
  if (process.arch !== "arm64") parts.push(`architecture ${process.arch}`);
  // process.getSystemVersion() is a Node API macOS-only; older @types/node
  // definitions do not declare it.
  const getSystemVersion = (
    process as unknown as { getSystemVersion?: () => string }
  ).getSystemVersion;
  const version =
    typeof getSystemVersion === "function" ? getSystemVersion.call(process) : "";
  const major = Number.parseInt(version.split(".")[0] ?? "", 10);
  if (Number.isFinite(major) && major < 27) parts.push(`macOS ${version}`);
  return parts.join(", ");
}

function run(
  file: string,
  args: string[],
  timeout: number,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      { timeout, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const code = error
          ? typeof error.code === "number"
            ? error.code
            : 1
          : 0;
        resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      },
    );
  });
}

async function authorization(): Promise<string> {
  if (!fs.existsSync(TN)) return "not installed";
  const r = await run(TN, ["-diagnose"], 10_000);
  // terminal-notifier prints `authorization       authorized` — aligned with
  // spaces, no colon — so accept the colon only when a version adds one.
  const m = r.stdout.match(/^\s*authorization\s*:?\s*(\S+)/m);
  if (m) return m[1];
  return r.code === 0 ? "unknown" : "unavailable";
}

function ensurePlugin(
  context: vscode.ExtensionContext,
  log: (m: string) => void,
  force: boolean,
): void {
  if (!enabled()) {
    setPluginDisabled();
    log("plugin disabled by claudeNotify.enabled");
    return;
  }
  try {
    syncPluginInstall(context, log, force);
  } catch (e) {
    log(`plugin sync failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function setup(
  context: vscode.ExtensionContext,
  log: (m: string) => void,
): Promise<void> {
  ensurePlugin(context, log, true);
  const incompatible = helperIncompatibility();
  if (incompatible) {
    const pick = await vscode.window.showWarningMessage(
      `The bundled Claude Notifier for VS Code helper was built for arm64 and macOS 27 (this Mac: ${incompatible}). Install it anyway only if you plan to replace the app with your own terminal-notifier build.`,
      { modal: true },
      "Install Anyway",
    );
    if (pick !== "Install Anyway") {
      log(`setup cancelled: helper incompatible with ${incompatible}`);
      return;
    }
  }
  const script = path.join(
    context.extensionPath,
    "assets",
    "plugin",
    "scripts",
    "setup-macos.sh",
  );
  if (!fs.existsSync(script)) {
    void vscode.window.showErrorMessage(`Claude Notify: setup script missing: ${script}`);
    return;
  }
  log(`running ${script}`);
  const r = await run("/bin/bash", [script], 120_000);
  for (const line of `${r.stdout}${r.stderr}`.split("\n")) {
    if (line.trim()) log(line);
  }
  if (r.code !== 0) {
    void vscode.window
      .showErrorMessage(
        `Claude Notify: macOS setup failed (exit ${r.code}). See the "${OUTPUT}" output.`,
        "Show Output",
      )
      .then((pick) => {
        if (pick === "Show Output") showOutput();
      });
    return;
  }
  const auth = await authorization();
  log(`authorization: ${auth}`);
  if (auth === "authorized") {
    void vscode.window.showInformationMessage(
      "Claude Notify is set up and allowed to send notifications.",
    );
    return;
  }
  void vscode.window
    .showWarningMessage(
      `Claude Notify: the notifier app is installed, but macOS notification permission is "${auth}". Allow it in System Settings → Notifications → Claude Notifier for VS Code.`,
      "Open Settings",
    )
    .then((pick) => {
      if (pick === "Open Settings") {
        void run("/usr/bin/open", [
          "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
        ], 10_000);
      }
    });
}

async function test(
  context: vscode.ExtensionContext,
  log: (m: string) => void,
): Promise<void> {
  if (!fs.existsSync(TN)) {
    const pick = await vscode.window.showWarningMessage(
      "Claude Notify: the helper app is not installed yet.",
      "Set Up",
    );
    if (pick === "Set Up") await setup(context, log);
    return;
  }
  const r = await run(
    TN,
    [
      "-title",
      "Claude Notify",
      "-message",
      "通知测试 · notification test",
      "-sound",
      "Hero",
    ],
    10_000,
  );
  log(`test notification exit=${r.code}`);
  if (r.code === 0) {
    void vscode.window.showInformationMessage("Claude Notify: test notification sent.");
  } else {
    void vscode.window.showErrorMessage(
      `Claude Notify: test notification failed (exit ${r.code}). See the "${OUTPUT}" output.`,
      "Show Output",
    ).then((pick) => {
      if (pick === "Show Output") showOutput();
    });
  }
}

async function status(
  context: vscode.ExtensionContext,
  log: (m: string) => void,
): Promise<void> {
  showOutput();
  const info = pluginInfo();
  const app = fs.existsSync(TN);
  const auth = await authorization();
  const lines = [
    `extension: ${context.extensionPath}`,
    `plugin: ${PLUGIN_ID} ${info.version}`,
    `marketplace source: ${info.sourceDir}`,
    `installed copy: ${info.cacheDir}`,
    `installed record: ${info.installed ? "yes" : "no"}`,
    `enabled flag: ${String(info.enabled)}`,
    `claude home: ${claudeHome()}`,
    `marketplace root: ${marketRoot()}`,
    `helper compatibility: ${helperIncompatibility() || "ok (arm64, macOS 27+)"}`,
    `notifier app: ${app ? TN : "missing"}`,
    `authorization: ${auth}`,
  ];
  for (const line of lines) log(line);
  void vscode.window.showInformationMessage(
    `Claude Notify: plugin ${info.installed ? "installed" : "not installed"}, app ${app ? "present" : "missing"}, permission ${auth}.`,
  );
}

async function toggle(context: vscode.ExtensionContext, log: (m: string) => void): Promise<void> {
  const next = !enabled();
  await vscode.workspace
    .getConfiguration(SETTINGS_SECTION)
    .update("enabled", next, vscode.ConfigurationTarget.Global);
  ensurePlugin(context, log, true);
  void vscode.window.showInformationMessage(
    `Claude Notify: ${next ? "enabled" : "disabled"}.`,
  );
}

async function uninstall(
  context: vscode.ExtensionContext,
  log: (m: string) => void,
): Promise<void> {
  const pick = await vscode.window.showWarningMessage(
    "Remove the claude-notify Claude Code plugin and move Claude Notifier for VS Code.app to the Trash? Notifications stop immediately.",
    { modal: true },
    "Uninstall",
  );
  if (pick !== "Uninstall") return;
  // Do not offer to reinstall on the next activation after an explicit removal.
  await context.globalState.update(SETUP_PROMPTED, true);
  uninstallPluginArtifacts(log);
  const script = path.join(
    context.extensionPath,
    "assets",
    "plugin",
    "scripts",
    "uninstall-macos.sh",
  );
  if (fs.existsSync(script)) {
    const r = await run("/bin/bash", [script], 60_000);
    for (const line of `${r.stdout}${r.stderr}`.split("\n")) {
      if (line.trim()) log(line);
    }
  }
  void vscode.window.showInformationMessage(
    "Claude Notify: plugin removed and notifier moved to the Trash.",
  );
}

async function promptSetup(
  context: vscode.ExtensionContext,
  log: (m: string) => void,
): Promise<void> {
  if (context.globalState.get<boolean>(SETUP_PROMPTED)) return;
  await context.globalState.update(SETUP_PROMPTED, true);
  const pick = await vscode.window.showInformationMessage(
    "Claude Notify needs its macOS helper app before notifications can appear.",
    "Set Up",
    "Later",
  );
  if (pick === "Set Up") await setup(context, log);
}

export function activate(context: vscode.ExtensionContext): void {
  if (process.platform !== "darwin") return;

  output = vscode.window.createOutputChannel(OUTPUT);
  context.subscriptions.push(output);
  const log = (m: string) => output?.appendLine(`${new Date().toISOString()} ${m}`);

  log(`activating; notifier ${fs.existsSync(TN) ? "present" : "missing"}`);
  ensurePlugin(context, log, false);

  context.subscriptions.push(
    vscode.commands.registerCommand("claudeNotify.setup", () => setup(context, log)),
    vscode.commands.registerCommand("claudeNotify.test", () => test(context, log)),
    vscode.commands.registerCommand("claudeNotify.status", () => status(context, log)),
    vscode.commands.registerCommand("claudeNotify.toggle", () => toggle(context, log)),
    vscode.commands.registerCommand("claudeNotify.uninstall", () => uninstall(context, log)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(`${SETTINGS_SECTION}.enabled`)) {
        ensurePlugin(context, log, true);
      }
    }),
  );

  if (!fs.existsSync(TN)) {
    void promptSetup(context, log);
  }
}
