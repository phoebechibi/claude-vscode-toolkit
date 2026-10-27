import * as vscode from "vscode";
import { resolveCli, runClaude } from "./claude-cli";
import { resolveLanguage } from "./commit-prompt";
import { ResultDocuments } from "./result";
import {
  Notice,
  displayPath,
  settings,
  withProgress,
  workingDirectoryFor,
} from "./shared";
import { truncate } from "./text";

export type ExplainMode = "selection" | "file";

const SYSTEM_PROMPT = [
  "You explain source code to a developer who already knows the language.",
  "Be concrete and brief: purpose, control flow, and anything surprising.",
  "Use Markdown. Do not restate the code line by line and do not propose changes.",
].join(" ");

function buildPrompt(
  mode: ExplainMode,
  file: string,
  languageId: string,
  text: string,
  lineRange: string,
  truncated: boolean,
  language: string,
): string {
  const body = ["```" + languageId, text, "```"].join("\n");
  if (mode === "selection") {
    return [
      `Explain selected code in ${file} (${languageId}), ${lineRange}.`,
      body,
      truncated ? "(The selection was truncated; explain what is shown.)" : "",
      "Cover what it does, how it does it, and anything a reader would trip over: side effects, edge cases, error handling, hidden coupling.",
      `Write the explanation in ${language}.`,
    ]
      .filter(Boolean)
      .join("\n\n");
  }
  return [
    `Explain the file ${file} (${languageId}).`,
    body,
    truncated ? "(The file was truncated; explain what is shown.)" : "",
    "Summarize its role, the main parts, and how they fit together. Note anything a new reader would trip over.",
    `Write the explanation in ${language}.`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export async function runExplain(
  output: vscode.OutputChannel,
  results: ResultDocuments,
  mode: ExplainMode,
): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    throw new Notice("open a file first.");
  }

  const document = editor.document;
  const selection = editor.selection;
  if (mode === "selection" && selection.isEmpty) {
    throw new Notice("select some code first, or run Explain File.");
  }

  const range =
    mode === "selection"
      ? selection
      : new vscode.Range(
          0,
          0,
          Math.max(0, document.lineCount - 1),
          document.lineAt(Math.max(0, document.lineCount - 1)).text.length,
        );

  const config = settings();
  const limited = truncate(document.getText(range), config.maxContextCharacters, "code");
  const shownLines = `${range.start.line + 1}-${range.end.line + 1}`;
  const file = displayPath(document.uri);
  const started = Date.now();

  const answer = await withProgress("Claude is reading the code…", async (token) => {
    const cli = await resolveCli(config.cliPath);
    const cwd = workingDirectoryFor(document.uri);
    output.appendLine(
      `explain: ${mode} ${file}:${shownLines} chars=${limited.text.length} cli=${cli}`,
    );
    return runClaude({
      cli,
      cwd: cwd ?? process.cwd(),
      model: config.model,
      systemPrompt: SYSTEM_PROMPT,
      userPrompt: buildPrompt(
        mode,
        file,
        document.languageId,
        limited.text,
        `lines ${shownLines}`,
        limited.truncated,
        resolveLanguage(config.language, vscode.env.language),
      ),
      timeoutMs: config.timeoutSeconds * 1000,
      cancellation: token,
    });
  });

  const heading =
    mode === "selection"
      ? `# Explain \`${file}\` — lines ${shownLines}`
      : `# Explain \`${file}\``;
  await results.show("explain", `${heading}\n\n${answer.trim()}\n`);
  output.appendLine(`explain: answered in ${Date.now() - started} ms`);
}
