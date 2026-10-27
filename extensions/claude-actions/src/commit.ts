import * as vscode from "vscode";
import * as path from "path";
import { resolveCli, runClaude } from "./claude-cli";
import { collectChanges } from "./git";
import {
  Notice,
  findInputBox,
  locateRepository,
  settings,
  withProgress,
} from "./shared";

export type CommitStyle = "conventional" | "plain";

interface PromptOptions {
  style: CommitStyle;
  /** `auto` or a language name. */
  language: string;
  instructions: string;
  /** VS Code's display language (`vscode.env.language`), used by `auto`. */
  uiLanguage: string;
}

interface PromptContext {
  rootName: string;
  branch: string;
  diff: string;
  recentSubjects: string[];
  truncated: boolean;
}

const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  "en-us": "English",
  "en-gb": "English",
  "zh-cn": "Simplified Chinese",
  "zh-tw": "Traditional Chinese",
  zh: "Simplified Chinese",
  ja: "Japanese",
  ko: "Korean",
  de: "German",
  fr: "French",
  es: "Spanish",
  pt: "Portuguese",
  "pt-br": "Portuguese",
  it: "Italian",
  ru: "Russian",
  nl: "Dutch",
  pl: "Polish",
  tr: "Turkish",
  uk: "Ukrainian",
  vi: "Vietnamese",
  th: "Thai",
  id: "Indonesian",
};

export function resolveLanguage(setting: string, uiLanguage: string): string {
  const value = setting.trim();
  if (value && value.toLowerCase() !== "auto") {
    return value;
  }
  return LANGUAGE_NAMES[uiLanguage.toLowerCase()] ?? "English";
}

export function buildCommitSystemPrompt(): string {
  return [
    "You write git commit messages.",
    "Reply with the commit message only: no preamble, no explanation, no markdown, no code fences, no surrounding quotes.",
  ].join(" ");
}

export function buildCommitUserPrompt(context: PromptContext, options: PromptOptions): string {
  const language = resolveLanguage(options.language, options.uiLanguage);
  const style =
    options.style === "conventional"
      ? "Use Conventional Commits: `type(scope): summary`, where type is one of feat, fix, docs, refactor, perf, test, build, ci, chore. Omit the scope when no single area fits."
      : "Use a plain subject line, with no type or scope prefix.";

  const lines = [
    "Write a commit message for the change below.",
    "",
    "Requirements:",
    `- ${style}`,
    "- Subject line: at most 72 characters, imperative mood, no trailing period.",
    '- Add a blank line and a body only when the change is not obvious from the subject: 1-4 bullet points starting with "- ", each wrapped at 72 columns.',
    "- Describe what changed and why, using only what the diff shows. Do not invent changes, files, or issue numbers.",
    `- Write the message in ${language}, including the body.`,
    '- Output the commit message only; no labels such as "Commit message:".',
  ];

  const extra = options.instructions.trim();
  if (extra) {
    lines.push("", "Additional instructions:", extra);
  }

  lines.push("", `Repository: ${context.rootName}`, `Branch: ${context.branch}`);

  if (context.recentSubjects.length > 0) {
    lines.push(
      "",
      "Recent commit subjects, for tone only (do not reuse them):",
      ...context.recentSubjects.map((subject) => `- ${subject}`),
    );
  }

  lines.push("", "Changes:", context.diff);
  if (context.truncated) {
    lines.push("", "(The diff was truncated; describe only what is shown.)");
  }

  return lines.join("\n");
}

/**
 * Removes the wrappers a model sometimes adds despite the instructions, and
 * normalizes the line endings the SCM input box will hold.
 */
export function cleanCommitMessage(raw: string): string {
  let message = raw.replace(/\r\n?/g, "\n").trim();

  const fenced = message.match(/^```[^\n]*\n([\s\S]*?)\n?```$/);
  if (fenced) {
    message = fenced[1].trim();
  }

  message = message.replace(/^(?:commit message|here(?:'s| is) (?:the|a) commit message)\s*:\s*/i, "");

  // A message wrapped as one quoted string is a model artifact; a subject that
  // merely starts with a quote (rare) is left alone because both ends must match.
  if (message.length > 1) {
    const first = message[0];
    const last = message[message.length - 1];
    if ((first === '"' && last === '"') || (first === "`" && last === "`")) {
      const inner = message.slice(1, -1);
      if (!inner.includes(first)) {
        message = inner.trim();
      }
    }
  }

  return message.replace(/\n{3,}/g, "\n\n").trim();
}

export async function runCommit(output: vscode.OutputChannel): Promise<void> {
  const root = await locateRepository();
  if (!root) {
    throw new Notice("open a workspace folder inside a git repository first.");
  }

  const config = settings();
  const started = Date.now();

  await withProgress("Claude is writing a commit message…", async (token) => {
    const changes = await collectChanges(root, config.scope, config.maxDiffCharacters);
    if (!changes.hasChanges) {
      throw new Notice(
        config.scope === "staged"
          ? "nothing is staged, so there is no message to write. Stage some changes first."
          : "there are no changes to describe in this repository.",
      );
    }

    const cli = await resolveCli(config.cliPath);
    const prompt = buildCommitUserPrompt(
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
      `commit: root=${root} branch=${changes.branch} staged=${changes.staged} ` +
        `untracked=${changes.untrackedCount} chars=${changes.diff.length} cli=${cli}`,
    );

    const inputBox = await findInputBox(root);
    if (!inputBox) {
      throw new Error("could not find the Source Control message box for this repository.");
    }

    // The message is drawn into the box character by character, the way
    // Copilot does it. A short message can arrive from the CLI in one burst,
    // so writing each delta verbatim would look like a single paste; the
    // reveal is paced instead, and the box fills while the request is running.
    const original = inputBox.value;
    const originalPlaceholder = inputBox.placeholder;
    const compose = (text: string): string =>
      config.keepExisting && original.trim() ? `${text}\n\n${original.trim()}` : text;

    let target = "";
    let shown = 0;
    let revealTimer: NodeJS.Timeout | undefined;
    let waitTicker: NodeJS.Timeout | undefined;
    let resultArrived = false;
    let caughtUp: (() => void) | undefined;
    const waitStarted = Date.now();

    const paint = () => {
      inputBox.value = compose(target.slice(0, shown));
    };
    const reveal = () => {
      revealTimer = undefined;
      if (shown < target.length) {
        // Catch up over roughly twenty ticks however much arrived at once:
        // visible at any length, and never longer than the deadline below.
        const chunk = Math.max(1, Math.ceil((target.length - shown) / 20));
        shown = Math.min(target.length, shown + chunk);
        paint();
      }
      if (shown < target.length) {
        revealTimer = setTimeout(reveal, 30);
      } else if (resultArrived) {
        caughtUp?.();
        caughtUp = undefined;
      }
    };
    const scheduleReveal = () => {
      if (!revealTimer) {
        revealTimer = setTimeout(reveal, 30);
      }
    };
    const stopReveal = () => {
      if (revealTimer) {
        clearTimeout(revealTimer);
        revealTimer = undefined;
      }
      if (waitTicker) {
        clearInterval(waitTicker);
        waitTicker = undefined;
      }
      caughtUp?.();
      caughtUp = undefined;
      if (originalPlaceholder !== undefined) {
        inputBox.placeholder = originalPlaceholder;
      }
    };
    const waitForReveal = () =>
      new Promise<void>((resolve) => {
        if (shown >= target.length) {
          resolve();
          return;
        }
        caughtUp = resolve;
        scheduleReveal();
        // Never hold the command open for the animation alone.
        setTimeout(() => {
          if (caughtUp) {
            caughtUp = undefined;
            resolve();
          }
        }, 1500).unref();
      });

    if (inputBox.placeholder !== undefined) {
      // The first token can take several seconds to arrive; a ticking counter
      // shows the wait is progressing instead of looking stuck.
      const describeWait = () => {
        const seconds = Math.round((Date.now() - waitStarted) / 1000);
        inputBox.placeholder = `Claude is writing a commit message… ${seconds}s`;
      };
      describeWait();
      waitTicker = setInterval(describeWait, 1000);
      waitTicker.unref?.();
    }

    let raw: string;
    try {
      raw = await runClaude({
        cli,
        cwd: root,
        model: config.model,
        systemPrompt: buildCommitSystemPrompt(),
        userPrompt: prompt,
        timeoutMs: config.timeoutSeconds * 1000,
        cancellation: token,
        onTextDelta: (textSoFar) => {
          target = textSoFar;
          scheduleReveal();
        },
      });
    } catch (error) {
      // A half-written message is not a commit message.
      stopReveal();
      inputBox.value = original;
      throw error;
    }

    const message = cleanCommitMessage(raw);
    if (!message) {
      stopReveal();
      inputBox.value = original;
      throw new Error("Claude returned an empty commit message.");
    }

    // Let the reveal catch up with the cleaned text so the box finishes
    // filling visibly instead of snapping to the result.
    resultArrived = true;
    target = message;
    shown = Math.min(shown, target.length);
    await waitForReveal();
    stopReveal();
    inputBox.value = compose(message);
    await vscode.commands.executeCommand("workbench.view.scm");

    output.appendLine(`commit: generated in ${Date.now() - started} ms, ${message.length} characters`);
  });
}
