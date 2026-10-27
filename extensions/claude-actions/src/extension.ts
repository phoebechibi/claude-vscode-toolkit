import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { addProposal, hasProposal } from "./argv";
import { runExplainChange } from "./change";
import { runCommit } from "./commit";
import { runResolveConflicts } from "./conflicts";
import { runExplain } from "./explain";
import { FixCodeActionProvider, FIX_COMMAND, runFix } from "./fix";
import { ResultDocuments } from "./result";
import { runReview } from "./review";
import { guard } from "./shared";
import { runTerminalAction, TerminalTracker } from "./terminal";

const EXTENSION_ID = "phoebechibi.claude-actions";
const COMMIT_COMMAND = "claudeActions.generate";
const REVIEW_COMMAND = "claudeActions.reviewChanges";
const EXPLAIN_SELECTION_COMMAND = "claudeActions.explainSelection";
const EXPLAIN_FILE_COMMAND = "claudeActions.explainFile";
const EXPLAIN_CHANGE_COMMAND = "claudeActions.explainChange";
const RESOLVE_CONFLICTS_COMMAND = "claudeActions.resolveConflicts";
const EXPLAIN_TERMINAL_COMMAND = "claudeActions.explainTerminal";
const FIX_TERMINAL_COMMAND = "claudeActions.fixTerminal";
const SETUP_COMMAND = "claudeActions.setupInputBox";
const HINT_SHOWN_KEY = "inputBoxHintShown";

/**
 * argv.json does not live in the user data directory: VS Code reads it from
 * `$HOME/<product.dataFolderName>/argv.json` (`.vscode` for stable,
 * `.vscode-insiders` for Insiders), or from next to the app in portable mode.
 * This mirrors the main process's own resolution.
 */
function argvPath(): string {
  const portable = process.env.VSCODE_PORTABLE;
  if (portable) {
    return path.join(portable, "argv.json");
  }

  let folder = ".vscode";
  try {
    const product = JSON.parse(
      fs.readFileSync(path.join(vscode.env.appRoot, "product.json"), "utf8"),
    ) as { dataFolderName?: unknown };
    if (typeof product.dataFolderName === "string" && product.dataFolderName) {
      folder = product.dataFolderName;
    }
  } catch {
    // Fall back to the stable build's folder name.
  }
  if (process.env.VSCODE_DEV) {
    folder += "-dev";
  }
  return path.join(os.homedir(), folder, "argv.json");
}

async function openInEditor(file: string): Promise<void> {
  const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
  await vscode.window.showTextDocument(document);
}

function proposalSnippet(): string {
  return `"enable-proposed-api": ["${EXTENSION_ID}"]`;
}

async function setupInputBox(output: vscode.OutputChannel): Promise<void> {
  const file = argvPath();
  let text = "";
  try {
    text = await fs.promises.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      output.appendLine(`could not read ${file}: ${String(error)}`);
      void vscode.window.showErrorMessage("Claude: could not read argv.json. See the output channel.");
      output.show(true);
      return;
    }
    text = `{\n\t${proposalSnippet()}\n}\n`;
  }

  if (hasProposal(text, EXTENSION_ID)) {
    const action = await vscode.window.showInformationMessage(
      "Claude: the message-box button is already enabled in argv.json. If you added it during this session, quit VS Code completely (Cmd+Q) and reopen it.",
      "Open argv.json",
    );
    if (action) {
      await openInEditor(file);
    }
    return;
  }

  const confirm = await vscode.window.showWarningMessage(
    [
      "VS Code only shows an action inside the Source Control message box for the proposed scm/inputBox menu.",
      `To enable the button, this adds ${proposalSnippet()} to argv.json.`,
      "VS Code must then be quit completely and reopened.",
    ].join("\n\n"),
    { modal: true },
    "Add to argv.json",
  );
  if (!confirm) {
    return;
  }

  const result = addProposal(text, EXTENSION_ID);
  if (result.error || result.text === undefined) {
    const action = await vscode.window.showErrorMessage(
      `Claude: ${result.error ?? "could not update argv.json"}. Add ${proposalSnippet()} manually.`,
      "Open argv.json",
    );
    if (action) {
      await openInEditor(file);
    }
    return;
  }

  try {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    await fs.promises.writeFile(file, result.text, "utf8");
  } catch (error) {
    output.appendLine(`could not write ${file}: ${String(error)}`);
    void vscode.window.showErrorMessage("Claude: could not write argv.json. See the output channel.");
    output.show(true);
    return;
  }

  output.appendLine(`argv.json updated for ${EXTENSION_ID}: ${file}`);
  await openInEditor(file);
  const restart = await vscode.window.showInformationMessage(
    "Claude: quit VS Code completely (Cmd+Q on macOS), then reopen it. The sparkle button appears inside the Source Control message box.",
    "Quit VS Code",
  );
  if (restart) {
    await vscode.commands.executeCommand("workbench.action.quit");
  }
}

async function maybeShowSetupHint(
  context: vscode.ExtensionContext,
  output: vscode.OutputChannel,
): Promise<void> {
  try {
    if (context.globalState.get<boolean>(HINT_SHOWN_KEY)) {
      return;
    }
    let text = "";
    try {
      text = await fs.promises.readFile(argvPath(), "utf8");
    } catch {
      // A missing argv.json is handled by the setup command.
    }
    if (hasProposal(text, EXTENSION_ID)) {
      return;
    }
    await context.globalState.update(HINT_SHOWN_KEY, true);
    // Modal on purpose: without the argv.json entry the button simply never
    // appears, and a toast is easy to miss.
    const action = await vscode.window.showInformationMessage(
      "Claude: the sparkle button inside the Source Control message box needs a one-time entry in argv.json and a full restart. Set it up now?",
      { modal: true },
      "Set Up",
      "Not Now",
    );
    if (action === "Set Up") {
      await setupInputBox(output);
    }
  } catch {
    // A hint is never worth surfacing an error for.
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const output = vscode.window.createOutputChannel("Claude Actions");
  const results = new ResultDocuments();
  const terminalTracker = new TerminalTracker();

  context.subscriptions.push(
    output,
    results,
    terminalTracker,
    vscode.commands.registerCommand(COMMIT_COMMAND, () => guard(output, () => runCommit(output))),
    vscode.commands.registerCommand(REVIEW_COMMAND, () =>
      guard(output, () => runReview(output, results)),
    ),
    vscode.commands.registerCommand(EXPLAIN_SELECTION_COMMAND, () =>
      guard(output, () => runExplain(output, results, "selection")),
    ),
    vscode.commands.registerCommand(EXPLAIN_FILE_COMMAND, () =>
      guard(output, () => runExplain(output, results, "file")),
    ),
    vscode.commands.registerCommand(EXPLAIN_CHANGE_COMMAND, (...args: unknown[]) =>
      guard(output, () => runExplainChange(output, results, ...args)),
    ),
    vscode.commands.registerCommand(RESOLVE_CONFLICTS_COMMAND, (...args: unknown[]) =>
      guard(output, () => runResolveConflicts(output, ...args)),
    ),
    vscode.commands.registerCommand(EXPLAIN_TERMINAL_COMMAND, (...args: unknown[]) =>
      guard(output, () => runTerminalAction(output, results, terminalTracker, "explain", ...args)),
    ),
    vscode.commands.registerCommand(FIX_TERMINAL_COMMAND, (...args: unknown[]) =>
      guard(output, () => runTerminalAction(output, results, terminalTracker, "fix", ...args)),
    ),
    vscode.commands.registerCommand(FIX_COMMAND, (uri?: vscode.Uri, diagnostics?: vscode.Diagnostic[]) =>
      guard(output, async () => {
        if (!uri || !diagnostics) {
          return;
        }
        await runFix(output, uri, diagnostics);
      }),
    ),
    vscode.commands.registerCommand(SETUP_COMMAND, () => setupInputBox(output)),
    vscode.languages.registerCodeActionsProvider(
      [{ scheme: "file" }, { scheme: "untitled" }],
      new FixCodeActionProvider(),
      FixCodeActionProvider.metadata,
    ),
  );

  void maybeShowSetupHint(context, output);
}

export function deactivate(): void {
  // Everything is registered as a subscription and disposed by VS Code.
}
