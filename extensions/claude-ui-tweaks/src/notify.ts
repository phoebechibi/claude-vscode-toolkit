/**
 * The two prompts this extension ever shows. They differ because the two
 * halves of the extension take effect at different times: a webview patch is
 * re-read by a window reload, a workbench stylesheet only by a full restart.
 */
import * as vscode from "vscode";

/** A patch only takes effect when the window re-reads the bundle. */
export function offerReload(reason: string): void {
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
export function offerRestart(reason: string): void {
  void vscode.window.showInformationMessage(
    `UI Tweaks: ${reason} Quit and reopen VS Code to apply them; a window reload reports a corrupt installation until then.`,
  );
}
