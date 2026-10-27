import * as vscode from "vscode";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { addProposal, hasProposal } from "./argv";
import { generateCommitMessage, resolveCli } from "./claude-cli";
import { collectChanges, findRepositoryRoot, type ChangeScope } from "./git";
import { buildSystemPrompt, buildUserPrompt, cleanCommitMessage, type CommitStyle } from "./prompt";

const CFG = "claudeCommitKit";
const EXTENSION_ID = "phoebechibi.claude-commit-kit";
const GENERATE_COMMAND = "claudeCommitKit.generate";
const SETUP_COMMAND = "claudeCommitKit.setupInputBox";
const HINT_SHOWN_KEY = "inputBoxHintShown";

/** An expected condition (nothing to describe, no repo) shown as information. */
class Notice extends Error {}

interface Settings {
  cliPath: string;
  model: string;
  style: CommitStyle;
  language: string;
  instructions: string;
  scope: ChangeScope;
  maxDiffCharacters: number;
  timeoutSeconds: number;
  keepExisting: boolean;
}

function settings(): Settings {
  const config = vscode.workspace.getConfiguration(CFG);
  return {
    cliPath: config.get<string>("cliPath", ""),
    model: config.get<string>("model", "haiku"),
    style: config.get<CommitStyle>("style", "conventional"),
    language: config.get<string>("language", "auto"),
    instructions: config.get<string>("instructions", ""),
    scope: config.get<ChangeScope>("scope", "auto"),
    maxDiffCharacters: config.get<number>("maxDiffCharacters", 100000),
    timeoutSeconds: config.get<number>("timeoutSeconds", 90),
    keepExisting: config.get<boolean>("keepExisting", false),
  };
}

function normalizePath(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === "darwin" || process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * The active editor decides which repository is meant when several are open;
 * workspace folders are the fallback for a command run from the palette.
 */
async function locateRepository(): Promise<string | undefined> {
  const starts: string[] = [];
  const editor = vscode.window.activeTextEditor;
  if (editor?.document.uri.scheme === "file") {
    starts.push(path.dirname(editor.document.uri.fsPath));
  }
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    if (folder.uri.scheme === "file") {
      starts.push(folder.uri.fsPath);
    }
  }
  for (const start of starts) {
    const root = await findRepositoryRoot(start);
    if (root) {
      return root;
    }
  }
  return undefined;
}

/** The subset of the built-in git extension's API that this extension uses. */
interface GitInputBox {
  value: string;
}

interface GitRepository {
  readonly rootUri: vscode.Uri;
  readonly inputBox: GitInputBox;
}

interface GitAPI {
  readonly repositories: GitRepository[];
  getRepository(uri: vscode.Uri): GitRepository | null;
}

interface GitExtension {
  getAPI(version: 1): GitAPI;
}

/**
 * The SCM API does not expose other extensions' input boxes, so the message is
 * written through the built-in git extension, which does expose them.
 */
async function findInputBox(root: string): Promise<GitInputBox | undefined> {
  const extension = vscode.extensions.getExtension<GitExtension>("vscode.git");
  if (!extension) {
    return undefined;
  }
  const gitExtension = extension.isActive ? extension.exports : await extension.activate();
  const api = gitExtension?.getAPI(1);
  if (!api) {
    return undefined;
  }
  const target = normalizePath(root);
  const repository =
    api.repositories.find((candidate) => normalizePath(candidate.rootUri.fsPath) === target) ??
    api.getRepository(vscode.Uri.file(root)) ??
    api.repositories[0];
  return repository?.inputBox;
}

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
      void vscode.window.showErrorMessage("Claude Commit: could not read argv.json. See the output channel.");
      output.show(true);
      return;
    }
    text = `{\n\t${proposalSnippet()}\n}\n`;
  }

  if (hasProposal(text, EXTENSION_ID)) {
    const action = await vscode.window.showInformationMessage(
      "Claude Commit: the message-box button is already enabled in argv.json. If you added it during this session, quit VS Code completely (Cmd+Q) and reopen it.",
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
      `Claude Commit: ${result.error ?? "could not update argv.json"}. Add ${proposalSnippet()} manually.`,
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
    void vscode.window.showErrorMessage("Claude Commit: could not write argv.json. See the output channel.");
    output.show(true);
    return;
  }

  output.appendLine(`argv.json updated for ${EXTENSION_ID}: ${file}`);
  await openInEditor(file);
  void vscode.window.showInformationMessage(
    "Claude Commit: quit VS Code completely (Cmd+Q), then reopen it. The sparkle button appears inside the Source Control message box.",
  );
}

async function generate(output: vscode.OutputChannel): Promise<void> {
  const root = await locateRepository();
  if (!root) {
    void vscode.window.showErrorMessage("Claude Commit: open a workspace folder inside a git repository first.");
    return;
  }

  const config = settings();
  const started = Date.now();

  try {
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: "Claude is writing a commit message…",
        cancellable: true,
      },
      async (_progress, token) => {
        const changes = await collectChanges(root, config.scope, config.maxDiffCharacters);
        if (!changes.hasChanges) {
          throw new Notice(
            config.scope === "staged"
              ? "Nothing is staged, so there is no message to write. Stage some changes first."
              : "There are no changes to describe in this repository.",
          );
        }

        const cli = await resolveCli(config.cliPath);
        const userPrompt = buildUserPrompt(
          {
            rootName: path.basename(root),
            branch: changes.branch,
            diff: changes.diff,
            recentSubjects: changes.recentSubjects,
            truncated: changes.truncated,
          },
          {
            style: config.style,
            language: config.language,
            instructions: config.instructions,
            uiLanguage: vscode.env.language,
          },
        );

        output.appendLine(
          `generating: root=${root} branch=${changes.branch} staged=${changes.staged} ` +
            `untracked=${changes.untrackedCount} chars=${changes.diff.length} cli=${cli}`,
        );

        const raw = await generateCommitMessage({
          cli,
          cwd: root,
          model: config.model,
          systemPrompt: buildSystemPrompt(),
          userPrompt,
          timeoutMs: config.timeoutSeconds * 1000,
          cancellation: token,
        });

        const message = cleanCommitMessage(raw);
        if (!message) {
          throw new Error("Claude returned an empty commit message.");
        }

        const inputBox = await findInputBox(root);
        if (!inputBox) {
          throw new Error("Could not find the Source Control message box for this repository.");
        }

        const existing = inputBox.value.trim();
        inputBox.value = config.keepExisting && existing ? `${message}\n\n${existing}` : message;
        await vscode.commands.executeCommand("workbench.view.scm");

        output.appendLine(`generated in ${Date.now() - started} ms, ${message.length} characters`);
      },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === "Cancelled.") {
      output.appendLine("cancelled");
      return;
    }
    output.appendLine(`error: ${message}`);
    if (error instanceof Notice) {
      void vscode.window.showInformationMessage(`Claude Commit: ${message}`);
      return;
    }
    const action = await vscode.window.showErrorMessage(`Claude Commit: ${message}`, "Show Output");
    if (action === "Show Output") {
      output.show(true);
    }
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
    const action = await vscode.window.showInformationMessage(
      "Claude Commit: turn on the sparkle button inside the Source Control message box. It needs a one-time argv.json change and a restart.",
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
  const output = vscode.window.createOutputChannel("Claude Commit");
  context.subscriptions.push(
    output,
    vscode.commands.registerCommand(GENERATE_COMMAND, () => generate(output)),
    vscode.commands.registerCommand(SETUP_COMMAND, () => setupInputBox(output)),
  );

  void maybeShowSetupHint(context, output);
}

export function deactivate(): void {
  // Nothing to tear down: the output channel and commands are subscriptions.
}
