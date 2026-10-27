import * as vscode from "vscode";
import * as path from "path";
import { resolveCli, runClaude } from "./claude-cli";
import { findRepositoryRoot, git } from "./git";
import {
  Notice,
  locateRepository,
  normalizePath,
  resourceUris,
  settings,
  withProgress,
} from "./shared";
import { stripCodeFence, truncate } from "./text";

/** A single resolution is one CLI run; keep a bulk resolve bounded. */
const MAX_FILES = 10;

const SYSTEM_PROMPT = [
  "You resolve git merge conflicts.",
  "Reply with the complete resolved file contents only: no explanation, no markdown fences, no conflict markers.",
].join(" ");

function buildPrompt(file: string, languageId: string, content: string): string {
  return [
    "Resolve every merge conflict in the file below.",
    "",
    "Rules:",
    "- Return the complete file, not just the conflicted regions.",
    "- Preserve the intent of both sides. When they cannot coexist, choose the version that keeps the file consistent and explain nothing.",
    "- Keep every non-conflicting line exactly as it is: no reformatting, renaming, reordering, or unrelated clean-up.",
    "- Do not leave any <<<<<<<, =======, or >>>>>>> marker.",
    "- Output the file contents only, with no code fences and no commentary.",
    "",
    `File: ${file} (${languageId})`,
    content,
  ].join("\n");
}

function fullRange(document: vscode.TextDocument): vscode.Range {
  const last = Math.max(0, document.lineCount - 1);
  return new vscode.Range(0, 0, last, document.lineAt(last).text.length);
}

async function conflictedFiles(root: string): Promise<string[]> {
  const listed = await git(["diff", "--name-only", "--diff-filter=U", "-z"], root);
  return listed.split("\0").filter(Boolean);
}

export async function runResolveConflicts(
  output: vscode.OutputChannel,
  ...args: unknown[]
): Promise<void> {
  const uris = resourceUris(args);
  let root = uris.length
    ? await findRepositoryRoot(path.dirname(uris[0].fsPath))
    : undefined;
  root ??= await locateRepository();
  if (!root) {
    throw new Notice("open a workspace folder inside a git repository first.");
  }
  const repoRoot = root;

  const conflicted = await conflictedFiles(repoRoot);
  if (conflicted.length === 0) {
    throw new Notice("there are no merge conflicts in this repository.");
  }

  // Invoked on a specific file: resolve only the selected conflicts. Invoked
  // from the menu or palette: fall back to everything that is conflicted.
  const wanted = new Set(uris.map((uri) => normalizePath(uri.fsPath)));
  const selected = conflicted.filter((relative) =>
    wanted.has(normalizePath(path.join(repoRoot, relative))),
  );
  const targets = (selected.length > 0 ? selected : conflicted).slice(0, MAX_FILES);

  const config = settings();
  const cli = await resolveCli(config.cliPath);
  const failures: string[] = [];
  let resolved = 0;
  const started = Date.now();

  await withProgress("Claude is resolving merge conflicts…", async (token, progress) => {
    for (const [index, relative] of targets.entries()) {
      if (token.isCancellationRequested) {
        throw new Error("Cancelled.");
      }
      progress.report({ message: `${index + 1}/${targets.length} ${relative}` });

      const uri = vscode.Uri.file(path.join(repoRoot, relative));
      let document: vscode.TextDocument;
      try {
        document = await vscode.workspace.openTextDocument(uri);
      } catch (error) {
        failures.push(`${relative}: could not open (${String(error)})`);
        continue;
      }

      const original = document.getText();
      if (!/^<{7}(?: |$)/m.test(original)) {
        continue; // already resolved while we were working
      }

      const limited = truncate(original, config.maxContextCharacters, "file");
      if (limited.truncated) {
        failures.push(
          `${relative}: larger than claudeActions.maxContextCharacters; resolve it by hand or raise the setting`,
        );
        continue;
      }

      try {
        const raw = await runClaude({
          cli,
          cwd: repoRoot,
          model: config.model,
          systemPrompt: SYSTEM_PROMPT,
          userPrompt: buildPrompt(relative, document.languageId, limited.text),
          timeoutMs: config.timeoutSeconds * 1000,
          cancellation: token,
        });
        const resolvedText = stripCodeFence(raw);
        if (!resolvedText.trim()) {
          throw new Error("Claude returned an empty file.");
        }
        if (/^(?:<{7}|={7}|>{7})(?: |$)/m.test(resolvedText)) {
          throw new Error("the answer still contains conflict markers");
        }

        const withFinalNewline =
          original.endsWith("\n") && !resolvedText.endsWith("\n")
            ? `${resolvedText}\n`
            : resolvedText;
        const edit = new vscode.WorkspaceEdit();
        edit.replace(uri, fullRange(document), withFinalNewline);
        if (!(await vscode.workspace.applyEdit(edit))) {
          throw new Error("VS Code rejected the edit");
        }
        await document.save();
        resolved++;
        output.appendLine(`conflicts: resolved ${relative}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (message === "Cancelled.") {
          throw error;
        }
        failures.push(`${relative}: ${message}`);
        output.appendLine(`conflicts: failed ${relative}: ${message}`);
      }
    }
  });

  output.appendLine(
    `conflicts: ${resolved}/${targets.length} resolved in ${Date.now() - started} ms`,
  );

  if (failures.length > 0) {
    const shown = failures.slice(0, 3).join("\n");
    const more = failures.length > 3 ? `\n…and ${failures.length - 3} more` : "";
    throw new Error(`resolved ${resolved} of ${targets.length} files.\n${shown}${more}`);
  }
  if (resolved === 0) {
    throw new Notice("nothing needed resolving.");
  }

  void vscode.window.showInformationMessage(
    `Claude resolved ${resolved} conflict file${resolved === 1 ? "" : "s"}. Review them before staging.`,
  );
}
