import * as vscode from "vscode";
import * as path from "path";
import { resolveCli, runClaude } from "./claude-cli";
import { resolveLanguage } from "./commit-prompt";
import { collectChanges } from "./git";
import { ResultDocuments } from "./result";
import { Notice, locateRepository, settings, withProgress } from "./shared";

const SYSTEM_PROMPT = [
  "You review uncommitted changes as a careful senior engineer.",
  "Report defects and risks, not style preferences.",
  "Answer in Markdown.",
].join(" ");

function buildPrompt(
  rootName: string,
  branch: string,
  diff: string,
  truncated: boolean,
  language: string,
): string {
  const lines = [
    "Review the change below before it is committed.",
    "",
    "Report only real defects and risks: correctness, data loss, security, resource leaks, races, broken callers, missing error handling, or unintended behaviour changes.",
    "Do not report style, naming, or formatting preferences.",
    `Write the review in ${language}.`,
    "",
    "For each finding use exactly this shape:",
    "### [blocker|major|minor] path/to/file:line — short title",
    "What is wrong, why it matters, and the smallest fix.",
    "",
    'If you find nothing, reply with exactly: "No issues found."',
    "Do not restate the diff.",
    "",
    `Repository: ${rootName}`,
    `Branch: ${branch}`,
    "",
    "Changes:",
    diff,
  ];
  if (truncated) {
    lines.push("", "(The diff was truncated; review only what is shown.)");
  }
  return lines.join("\n");
}

export async function runReview(
  output: vscode.OutputChannel,
  results: ResultDocuments,
): Promise<void> {
  const root = await locateRepository();
  if (!root) {
    throw new Notice("open a workspace folder inside a git repository first.");
  }

  const config = settings();
  const started = Date.now();
  const rootName = path.basename(root);

  const reviewed = await withProgress("Claude is reviewing the changes…", async (token) => {
    const changes = await collectChanges(root, config.scope, config.maxDiffCharacters);
    if (!changes.hasChanges) {
      throw new Notice(
        config.scope === "staged"
          ? "nothing is staged, so there is nothing to review. Stage some changes first."
          : "there are no changes to review in this repository.",
      );
    }

    const cli = await resolveCli(config.cliPath);
    output.appendLine(
      `review: root=${root} branch=${changes.branch} staged=${changes.staged} ` +
        `untracked=${changes.untrackedCount} chars=${changes.diff.length} cli=${cli}`,
    );

    const answer = await runClaude({
      cli,
      cwd: root,
      model: config.model,
      systemPrompt: SYSTEM_PROMPT,
      userPrompt: buildPrompt(
        rootName,
        changes.branch,
        changes.diff,
        changes.truncated,
        resolveLanguage(config.language, vscode.env.language),
      ),
      timeoutMs: config.timeoutSeconds * 1000,
      cancellation: token,
    });
    return { answer, branch: changes.branch };
  });

  const heading = `# Review — \`${rootName}\` (${reviewed.branch})`;
  await results.show("review", `${heading}\n\n${reviewed.answer.trim()}\n`);
  output.appendLine(`review: answered in ${Date.now() - started} ms`);
}
