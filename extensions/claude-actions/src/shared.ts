import * as vscode from "vscode";
import * as path from "path";
import { findRepositoryRoot, type ChangeScope } from "./git";
import type { CommitStyle } from "./commit-prompt";

export const CFG = "claudeActions";

/** An expected condition (nothing to describe, nothing selected) shown as news. */
export class Notice extends Error {}

export interface Settings {
  cliPath: string;
  model: string;
  style: CommitStyle;
  language: string;
  instructions: string;
  scope: ChangeScope;
  maxDiffCharacters: number;
  maxContextCharacters: number;
  fixContextLines: number;
  timeoutSeconds: number;
  keepExisting: boolean;
}

export function settings(): Settings {
  const config = vscode.workspace.getConfiguration(CFG);
  return {
    cliPath: config.get<string>("cliPath", ""),
    model: config.get<string>("model", "haiku"),
    style: config.get<CommitStyle>("style", "conventional"),
    language: config.get<string>("language", "auto"),
    instructions: config.get<string>("instructions", ""),
    scope: config.get<ChangeScope>("scope", "auto"),
    maxDiffCharacters: config.get<number>("maxDiffCharacters", 100000),
    maxContextCharacters: config.get<number>("maxContextCharacters", 60000),
    fixContextLines: config.get<number>("fixContextLines", 30),
    timeoutSeconds: config.get<number>("timeoutSeconds", 90),
    keepExisting: config.get<boolean>("keepExisting", false),
  };
}

export function normalizePath(value: string): string {
  const resolved = path.resolve(value);
  return process.platform === "darwin" || process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * The active editor decides which repository is meant when several are open;
 * workspace folders are the fallback for a command run from the palette.
 */
export async function locateRepository(): Promise<string | undefined> {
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

/** The directory a CLI run should use for a document. */
export function workingDirectoryFor(uri?: vscode.Uri): string | undefined {
  if (uri && uri.scheme === "file") {
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    if (folder) {
      return folder.uri.fsPath;
    }
    return path.dirname(uri.fsPath);
  }
  const first = vscode.workspace.workspaceFolders?.[0];
  return first?.uri.scheme === "file" ? first.uri.fsPath : undefined;
}

export function displayPath(uri: vscode.Uri): string {
  return vscode.workspace.asRelativePath(uri, false);
}

/** The subset of the built-in git extension's API that this extension uses. */
export interface GitInputBox {
  value: string;
  /** Present on the git extension's input box; used for transient hints. */
  placeholder?: string;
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
export async function findInputBox(root: string): Promise<GitInputBox | undefined> {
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

export function truncate(text: string, max: number, label: string): { text: string; truncated: boolean } {
  if (text.length <= max) {
    return { text, truncated: false };
  }
  let cut = text.lastIndexOf("\n", max);
  if (cut < max * 0.6) {
    cut = max;
  }
  return {
    text: `${text.slice(0, cut)}\n[... ${label} truncated at ${max} characters ...]`,
    truncated: true,
  };
}

/** Removes a Markdown code fence if the model wrapped its answer in one. */
export function stripCodeFence(raw: string): string {
  const trimmed = raw.replace(/\r\n?/g, "\n").trim();
  const fenced = trimmed.match(/^```[^\n]*\n([\s\S]*?)\n?```$/);
  return (fenced ? fenced[1] : trimmed).replace(/\s+$/, "");
}

export type ProgressReporter = vscode.Progress<{ message?: string }>;

export function withProgress<T>(
  title: string,
  task: (token: vscode.CancellationToken, progress: ProgressReporter) => Promise<T>,
): Thenable<T> {
  return vscode.window.withProgress(
    { location: vscode.ProgressLocation.Notification, title, cancellable: true },
    (progress, token) => task(token, progress),
  );
}

function looksLikeUri(value: unknown): value is vscode.Uri {
  const candidate = value as { fsPath?: unknown; scheme?: unknown } | null;
  return (
    typeof candidate === "object" &&
    candidate !== null &&
    typeof candidate.fsPath === "string" &&
    typeof candidate.scheme === "string"
  );
}

/**
 * SCM context-menu commands receive whatever the provider put in the tree:
 * a resource state, an array of them, or a Uri. Pull the files out of any mix.
 */
export function resourceUris(args: unknown[]): vscode.Uri[] {
  const found: vscode.Uri[] = [];
  const visit = (value: unknown): void => {
    if (!value) {
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        visit(entry);
      }
      return;
    }
    if (looksLikeUri(value)) {
      found.push(value);
      return;
    }
    const candidate = value as { resourceUri?: unknown; uri?: unknown };
    if (looksLikeUri(candidate.resourceUri)) {
      found.push(candidate.resourceUri);
    } else if (looksLikeUri(candidate.uri)) {
      found.push(candidate.uri);
    }
  };
  for (const arg of args) {
    visit(arg);
  }
  return found;
}

/**
 * Runs a command body and turns failures into one message: expected conditions
 * as information, everything else as an error with a link to the log.
 */
export async function guard(output: vscode.OutputChannel, body: () => Promise<void>): Promise<void> {
  const started = Date.now();
  try {
    await body();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === "Cancelled.") {
      output.appendLine("cancelled");
      return;
    }
    output.appendLine(`error: ${message} (${Date.now() - started} ms)`);
    if (error instanceof Notice) {
      void vscode.window.showInformationMessage(`Claude: ${message}`);
      return;
    }
    const action = await vscode.window.showErrorMessage(`Claude: ${message}`, "Show Output");
    if (action === "Show Output") {
      output.show(true);
    }
  }
}
