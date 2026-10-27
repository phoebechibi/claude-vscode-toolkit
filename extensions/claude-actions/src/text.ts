// Pure string helpers. Kept free of the vscode module so the test suite can
// exercise them directly.

function cutAtLine(text: string, max: number): number {
  const newline = text.lastIndexOf("\n", max);
  return newline < max * 0.6 ? max : newline;
}

/** Keeps the beginning, where a file or diff starts. */
export function truncate(
  text: string,
  max: number,
  label: string,
): { text: string; truncated: boolean } {
  if (text.length <= max) {
    return { text, truncated: false };
  }
  const cut = cutAtLine(text, max);
  return {
    text: `${text.slice(0, cut)}\n[... ${label} truncated at ${max} characters ...]`,
    truncated: true,
  };
}

/** Keeps the end, where terminal errors and summaries are. */
export function truncateTail(
  text: string,
  max: number,
  label: string,
): { text: string; truncated: boolean } {
  if (text.length <= max) {
    return { text, truncated: false };
  }
  const cut = text.length - max;
  const nextLine = text.indexOf("\n", cut);
  const start = nextLine >= 0 && nextLine < cut + max * 0.4 ? nextLine + 1 : cut;
  return {
    text: `[... ${label} truncated; showing the end ...]\n${text.slice(start)}`,
    truncated: true,
  };
}

/** Removes a Markdown code fence if the model wrapped its answer in one. */
export function stripCodeFence(raw: string): string {
  const trimmed = raw.replace(/\r\n?/g, "\n").trim();
  const fenced = trimmed.match(/^```[^\n]*\n([\s\S]*?)\n?```$/);
  return (fenced ? fenced[1] : trimmed).replace(/\s+$/, "");
}

/** Drops ANSI colour and title sequences so terminal output is read as text. */
export function stripAnsi(text: string): string {
  return text
    // CSI sequences: colours, cursor movement, erase-line, ...
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "")
    // OSC sequences: window titles, hyperlinks (terminated by BEL or ST).
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    // Remaining two-byte escapes.
    .replace(/\u001b[@-_]/g, "");
}
