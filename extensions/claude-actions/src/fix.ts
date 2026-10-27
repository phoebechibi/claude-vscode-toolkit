import * as vscode from "vscode";
import { resolveCli, runClaude } from "./claude-cli";
import {
  Notice,
  displayPath,
  settings,
  withProgress,
  workingDirectoryFor,
} from "./shared";
import { stripCodeFence, truncate } from "./text";

export const FIX_COMMAND = "claudeActions.fixDiagnostic";

const SYSTEM_PROMPT = [
  "You fix compiler, linter and analyzer diagnostics in source code.",
  "Reply with the corrected code only: no explanation, no markdown fences, no line numbers, no surrounding quotes.",
].join(" ");

function severityName(severity: vscode.DiagnosticSeverity): string {
  switch (severity) {
    case vscode.DiagnosticSeverity.Error:
      return "error";
    case vscode.DiagnosticSeverity.Warning:
      return "warning";
    case vscode.DiagnosticSeverity.Information:
      return "info";
    default:
      return "hint";
  }
}

function buildPrompt(
  file: string,
  languageId: string,
  diagnostics: vscode.Diagnostic[],
  block: string,
  firstLine: number,
  lastLine: number,
): string {
  const described = diagnostics
    .map((diagnostic) => {
      const source = diagnostic.source ? ` (${diagnostic.source})` : "";
      return `- line ${diagnostic.range.start.line + 1}: [${severityName(diagnostic.severity)}] ${diagnostic.message}${source}`;
    })
    .join("\n");

  return [
    `Fix the diagnostic in ${file} (${languageId}).`,
    "Diagnostics:",
    described,
    "",
    `Rewrite the block below (file lines ${firstLine + 1}-${lastLine + 1}) so the diagnostics are resolved.`,
    "Return the replacement code for the whole block, with no line numbers and no markdown fences.",
    "Preserve the indentation style and leave the code outside the block unchanged.",
    "",
    "```" + languageId,
    block,
    "```",
  ].join("\n");
}

/** Offers "Fix with Claude" on errors and warnings in the editor's lightbulb. */
export class FixCodeActionProvider implements vscode.CodeActionProvider {
  static readonly metadata: vscode.CodeActionProviderMetadata = {
    providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
  };

  provideCodeActions(
    document: vscode.TextDocument,
    _range: vscode.Range,
    context: vscode.CodeActionContext,
  ): vscode.CodeAction[] {
    const diagnostics = context.diagnostics.filter(
      (diagnostic) =>
        diagnostic.severity === vscode.DiagnosticSeverity.Error ||
        diagnostic.severity === vscode.DiagnosticSeverity.Warning,
    );
    if (diagnostics.length === 0) {
      return [];
    }

    const action = new vscode.CodeAction("Fix with Claude", vscode.CodeActionKind.QuickFix);
    action.diagnostics = diagnostics;
    action.command = {
      command: FIX_COMMAND,
      title: "Fix with Claude",
      arguments: [document.uri, diagnostics],
    };
    return [action];
  }
}

export async function runFix(
  output: vscode.OutputChannel,
  uri: vscode.Uri,
  diagnostics: vscode.Diagnostic[],
): Promise<void> {
  if (!uri || !diagnostics || diagnostics.length === 0) {
    throw new Notice("no diagnostic to fix.");
  }

  const document = await vscode.workspace.openTextDocument(uri);
  const version = document.version;
  const config = settings();

  const firstLine = Math.min(...diagnostics.map((diagnostic) => diagnostic.range.start.line));
  const lastLine = Math.max(...diagnostics.map((diagnostic) => diagnostic.range.end.line));
  const startLine = Math.max(0, firstLine - config.fixContextLines);
  const endLine = Math.min(document.lineCount - 1, lastLine + config.fixContextLines);
  const range = new vscode.Range(startLine, 0, endLine, document.lineAt(endLine).text.length);

  const original = document.getText(range);
  const limited = truncate(original, config.maxContextCharacters, "code");
  if (limited.truncated) {
    throw new Notice(
      "the block around this diagnostic is larger than claudeActions.maxContextCharacters, so it is not safe to rewrite automatically.",
    );
  }

  const file = displayPath(uri);
  const started = Date.now();
  const cli = await resolveCli(config.cliPath);
  output.appendLine(
    `fix: ${file}:${firstLine + 1}-${lastLine + 1} diagnostics=${diagnostics.length} cli=${cli}`,
  );

  const raw = await withProgress("Claude is fixing the problem…", (token) =>
    runClaude({
      cli,
      cwd: workingDirectoryFor(uri) ?? process.cwd(),
      model: config.model,
      systemPrompt: SYSTEM_PROMPT,
      userPrompt: buildPrompt(
        file,
        document.languageId,
        diagnostics,
        limited.text,
        startLine,
        endLine,
      ),
      timeoutMs: config.timeoutSeconds * 1000,
      cancellation: token,
    }),
  );

  const fixed = stripCodeFence(raw).replace(/\n+$/, "");
  if (!fixed.trim()) {
    throw new Error("Claude returned an empty fix.");
  }
  if (document.version !== version) {
    throw new Notice("the file changed while Claude was working; run the fix again.");
  }

  const edit = new vscode.WorkspaceEdit();
  edit.replace(uri, range, fixed);
  if (!(await vscode.workspace.applyEdit(edit))) {
    throw new Error("VS Code rejected the edit.");
  }

  await vscode.window.showTextDocument(document, { preview: false, preserveFocus: false });
  output.appendLine(`fix: applied after ${Date.now() - started} ms`);
  const choice = await vscode.window.showInformationMessage(
    "Claude applied a fix. Undo if it is not right.",
    "Undo",
  );
  if (choice === "Undo") {
    await vscode.commands.executeCommand("undo");
  }
}
