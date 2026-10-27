import * as vscode from "vscode";
import * as path from "path";
import { resolveCli, runClaude } from "./claude-cli";
import { resolveLanguage } from "./commit-prompt";
import { findRepositoryRoot, git } from "./git";
import { ResultDocuments } from "./result";
import {
  Notice,
  displayPath,
  locateRepository,
  resourceUris,
  settings,
  withProgress,
} from "./shared";
import { truncate } from "./text";

const SYSTEM_PROMPT = [
  "You explain code changes to a reviewer.",
  "Answer in Markdown, concisely. Do not restate the diff line by line and do not propose a full rewrite.",
].join(" ");

function buildPrompt(
  files: string[],
  diff: string,
  truncated: boolean,
  note: string,
  language: string,
): string {
  return [
    "Explain this uncommitted change to a reviewer.",
    "",
    "Cover, in this order:",
    "1. What changed, in behaviour terms.",
    "2. Why it likely changed, inferred only from the code.",
    "3. What a reviewer should check: callers, edge cases, error paths, missing tests.",
    "",
    `Write the explanation in ${language}.`,
    "",
    `Files: ${files.join(", ")}`,
    note ? `\n${note}` : "",
    truncated ? "\n(The diff was truncated; explain only what is shown.)" : "",
    "",
    "Changes:",
    diff,
  ]
    .filter(Boolean)
    .join("\n");
}

export async function runExplainChange(
  output: vscode.OutputChannel,
  results: ResultDocuments,
  ...args: unknown[]
): Promise<void> {
  const uris = resourceUris(args).filter((uri) => uri.scheme === "file");
  let root = uris.length
    ? await findRepositoryRoot(path.dirname(uris[0].fsPath))
    : undefined;
  root ??= await locateRepository();
  if (!root) {
    throw new Notice("open a workspace folder inside a git repository first.");
  }
  const repoRoot = root;

  const files = uris
    .map((uri) => path.relative(repoRoot, uri.fsPath))
    .filter((relative) => relative && !relative.startsWith(".."));
  if (files.length === 0) {
    throw new Notice("select a changed file in Source Control first.");
  }

  const config = settings();
  const started = Date.now();

  const answer = await withProgress("Claude is reading the change…", async (token) => {
    let diff = "";
    try {
      diff = (
        await git(
          ["diff", "--no-color", "--no-ext-diff", "--unified=3", "HEAD", "--", ...files],
          repoRoot,
        )
      ).trim();
    } catch {
      // A repository without commits has no HEAD to diff against.
    }

    let note = "";
    if (!diff) {
      const parts: string[] = [];
      for (const uri of uris.slice(0, 5)) {
        const document = await vscode.workspace.openTextDocument(uri);
        parts.push(`### ${displayPath(uri)}\n${document.getText()}`);
      }
      diff = parts.join("\n\n");
      note =
        "There is no diff against HEAD (new or untracked file), so the current contents are shown instead.";
    }

    const limited = truncate(diff, config.maxDiffCharacters, "diff");
    const cli = await resolveCli(config.cliPath);
    output.appendLine(
      `change: ${files.join(", ")} chars=${limited.text.length} cli=${cli}`,
    );

    return runClaude({
      cli,
      cwd: repoRoot,
      model: config.model,
      systemPrompt: SYSTEM_PROMPT,
      userPrompt: buildPrompt(
        files,
        limited.text,
        limited.truncated,
        note,
        resolveLanguage(config.language, vscode.env.language),
      ),
      timeoutMs: config.timeoutSeconds * 1000,
      cancellation: token,
    });
  });

  const heading = `# Change — ${files.map((file) => `\`${file}\``).join(", ")}`;
  await results.show("explain", `${heading}\n\n${answer.trim()}\n`);
  output.appendLine(`change: answered in ${Date.now() - started} ms`);
}
