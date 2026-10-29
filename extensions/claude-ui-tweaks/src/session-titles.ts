/**
 * Matching a session tab's title to a conversation on this machine.
 *
 * The tab API gives a session tab only a view type and a label — no URI, no
 * session id. The label is the session's title, and the official host
 * resolves that title from the session's transcript: a `custom-title` entry
 * (written by "rename session"), an `ai-title`, a `summary`, a `lastPrompt`
 * field, or the first user prompt. Every one of those lives in the
 * conversation's `.jsonl` under `~/.claude/projects/<escaped-cwd>/`, so a tab
 * can be matched to its transcript by joining the label against the titles
 * extracted from that file.
 *
 * Pure string work only; the file reading and caching are in
 * `session-tabs/projects.ts`.
 */

/**
 * The official host's project-directory encoding: every character that is not
 * alphanumeric or a dash becomes a dash, so `/a/b.c` → `-a-b-c`. Only used to
 * build a path to look up; a miss degrades to "no transcripts", never to a
 * wrong match.
 */
export function escapeProjectDir(fsPath: string): string {
  return fsPath.replace(/[^a-zA-Z0-9-]/g, "-");
}

/**
 * Every title the transcript offers for its session.
 *
 * The whole file is scanned, not a window: title entries are appended at
 * arbitrary points in a long conversation (an ai title early, a rename or a
 * summary much later), and a window around the ends misses the middle. Only
 * lines that announce one of the known entry types are parsed, so the cost is
 * one read plus a substring filter per line.
 */
export function extractTitles(text: string): string[] {
  const titles = new Set<string>();
  let sawPrompt = false;
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    const isTitle =
      trimmed.includes('"type":"custom-title"') ||
      trimmed.includes('"type":"ai-title"') ||
      trimmed.includes('"type":"summary"') ||
      trimmed.includes('"lastPrompt"');
    const isPrompt = !sawPrompt && trimmed.includes('"type":"user"');
    if (!isTitle && !isPrompt) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }
    // Sidechain (subagent) transcripts are separate sessions, not tab titles.
    if (obj.isSidechain === true) continue;
    const str = (v: unknown): string | undefined =>
      typeof v === "string" && v.trim() !== "" ? v : undefined;
    const byType = str(obj.customTitle) ?? str(obj.aiTitle) ?? str(obj.summary);
    if (byType) titles.add(byType);
    if (typeof obj.lastPrompt === "string") titles.add(obj.lastPrompt);
    if (isPrompt && obj.type === "user") {
      const text0 = firstUserText(obj.message);
      if (text0 !== undefined) {
        titles.add(text0);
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
 * The host truncates tab titles to roughly twenty characters and appends an
 * ellipsis, so a label like `C-7 变更卡片残留 through think…` must match the
 * full title `C-7 变更卡片残留 through thinking blocks …` — which no plain
 * prefix test survives: the ellipsis breaks `startsWith` exactly where the
 * truncation happened. Strip it from both sides before comparing.
 */
function normalize(s: string): string {
  return s.replace(/(?:…|\.{3})+$/gu, "").trim();
}

/**
 * The tab's label is the host's rendering of the title, truncated to a length
 * the minifier only knows, so neither side is trusted to be whole: a match is
 * a shared prefix, not an equality. Both directions are tried, over the first
 * 32 characters — long enough to be specific, short enough to survive
 * truncation on either side.
 */
export function matchesTitle(label: string, titles: readonly string[]): boolean {
  const key = normalize(label);
  if (key === "") return false;
  return titles.some((title) => {
    const other = normalize(title);
    if (other === "") return false;
    return (
      other.slice(0, 32) === key.slice(0, 32) ||
      other.startsWith(key) ||
      key.startsWith(other)
    );
  });
}
