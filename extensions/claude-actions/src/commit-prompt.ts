// Pure prompt and cleanup logic for commit messages. Kept free of the vscode
// module so the node test suite can exercise it without an editor.

export type CommitStyle = "conventional" | "plain";

export interface CommitPromptOptions {
  style: CommitStyle;
  /** `auto` or a language name. */
  language: string;
  instructions: string;
  /** VS Code's display language (`vscode.env.language`), used by `auto`. */
  uiLanguage: string;
}

export interface CommitPromptContext {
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

export function buildCommitUserPrompt(
  context: CommitPromptContext,
  options: CommitPromptOptions,
): string {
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
