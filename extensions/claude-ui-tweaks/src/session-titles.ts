/**
 * Matching a session tab's title to a conversation on this machine.
 *
 * The tab API gives a session tab only a view type and a label — no URI, no
 * project folder. The label is the session's title, and the official host
 * resolves that title from the session's transcript: a `custom-title` entry
 * (written by "rename session"), an `ai-title`, a `summary`, a `lastPrompt`
 * field, or the first user prompt. Every one of those lives in the
 * conversation's `.jsonl` under `~/.claude/projects/<escaped-cwd>/`, so a tab
 * can be attributed to a project by joining its label against the titles
 * extracted from that project's transcripts.
 *
 * Pure string work only; the file reading is in `session-tabs/projects.ts`.
 */

/**
 * The official host's project-directory encoding: every character that is not
 * alphanumeric or a dash becomes a dash, so `/a/b.c` → `-a-b-c`. Only used to
 * build a path to look up; a miss degrades to "unattributed", never to a
 * wrong match.
 */
export function escapeProjectDir(fsPath: string): string {
  return fsPath.replace(/[^a-zA-Z0-9-]/g, "-");
}

/** The project-directory prefix for worktrees of `fsPath`. */
export function worktreeDirPrefix(fsPath: string): string {
  return escapeProjectDir(fsPath) + "-.claude-worktrees-";
}

/**
 * Every title the transcript text offers for its session. Both a head and a
 * tail window are scanned: renames, ai titles and summaries are appended
 * (tail), the first user prompt is at the top (head). Extra candidates are
 * harmless — attribution only needs one hit.
 */
export function extractTitles(headText: string, tailText: string): string[] {
  const titles = new Set<string>();
  let sawPrompt = false;
  const lines = (headText + "\n" + tailText).split("\n");
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }
    const str = (v: unknown): string | undefined =>
      typeof v === "string" && v.trim() !== "" ? v : undefined;
    const byType = str(obj.customTitle) ?? str(obj.aiTitle) ?? str(obj.summary);
    if (byType) titles.add(byType);
    if (obj.type === "custom-title" && str(obj.customTitle)) titles.add(str(obj.customTitle)!);
    if (obj.type === "ai-title" && str(obj.aiTitle)) titles.add(str(obj.aiTitle)!);
    if (obj.type === "summary" && str(obj.summary)) titles.add(str(obj.summary)!);
    if (typeof obj.lastPrompt === "string") titles.add(obj.lastPrompt);
    if (!sawPrompt && obj.type === "user") {
      const text = firstUserText(obj.message);
      if (text !== undefined) {
        titles.add(text);
        sawPrompt = true;
      }
    }
  }
  return [...titles];
}

function firstUserText(message: unknown): string | undefined {
  if (!message || typeof message !== "object") return undefined;
  const content = (message as { content?: unknown }).content;
  if (typeof content === "string") return content.trim() === "" ? undefined : content;
  if (!Array.isArray(content)) return undefined;
  for (const block of content) {
    if (
      block &&
      typeof block === "object" &&
      (block as { type?: unknown }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string" &&
      (block as { text: string }).text.trim() !== ""
    ) {
      return (block as { text: string }).text;
    }
  }
  return undefined;
}

/**
 * The tab's label is the host's rendering of the title, truncated to a length
 * the minifier only knows (`MZ($, 200)`), so neither side is trusted to be
 * whole: a match is a shared prefix, not an equality. Both directions are
 * tried, over the first 32 characters — long enough to be specific, short
 * enough to survive truncation and trailing punctuation on either side.
 */
export function matchesTitle(label: string, titles: readonly string[]): boolean {
  const key = label.trim();
  if (key === "") return false;
  return titles.some((title) => {
    const other = title.trim();
    if (other === "") return false;
    return (
      other.slice(0, 32) === key.slice(0, 32) ||
      other.startsWith(key) ||
      key.startsWith(other)
    );
  });
}
