/**
 * Is a conversation's last turn still open?
 *
 * The transcript records every message as it lands, so the last message says
 * what the session is doing: an assistant entry whose `stop_reason` is missing
 * or `"tool_use"` means the turn has not finished (text still streaming, or a
 * tool call awaiting its result), while `"end_turn"` / `"stop_sequence"` /
 * `"max_tokens"` means it has.
 *
 * A trailing user entry leaves the turn open: a prompt starts a turn and a
 * tool result continues one, and in both cases the assistant's reply is still
 * coming. The CLI writes the user entry the moment the prompt is sent, so
 * during a long first-token wait the last line of a generating conversation is
 * a prompt — reading that as "finished" made the running session look idle.
 * The one user entry that ends a turn is the CLI's own interrupt marker,
 * `[Request interrupted by user…]`, written when the user stops it. An
 * interrupted or abandoned turn still ages out through `OPEN_TURN_MS`.
 *
 * Pure string work so the node suite can exercise it; `projects.ts` feeds it
 * the tail of the file.
 */

const CLOSED = new Set(["end_turn", "stop_sequence", "max_tokens"]);

/** The CLI's marker for a turn the user stopped; it arrives as a user entry. */
const INTERRUPT = "[request interrupted by user";

/** `true` when the last message leaves a turn unfinished. */
export function isTurnOpen(tailText: string): boolean {
  let open = false;
  for (const line of tailText.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    // Cheap pre-filter: only user/assistant entries can change the verdict.
    const isAssistant = trimmed.includes('"type":"assistant"');
    const isUser = trimmed.includes('"type":"user"');
    if (!isAssistant && !isUser) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (obj.type === "user") {
      open = !isInterrupt(obj);
      continue;
    }
    if (obj.type !== "assistant") continue;
    const stop = (obj.message as { stop_reason?: unknown } | undefined)?.stop_reason;
    open = typeof stop !== "string" || !CLOSED.has(stop);
  }
  return open;
}

/** True when this user entry is the CLI's interrupt marker, not a prompt. */
function isInterrupt(obj: Record<string, unknown>): boolean {
  const content = (obj.message as { content?: unknown } | undefined)?.content;
  if (typeof content === "string") return isInterruptText(content);
  if (!Array.isArray(content)) return false;
  return content.some(
    (block) =>
      block !== null &&
      typeof block === "object" &&
      typeof (block as { text?: unknown }).text === "string" &&
      isInterruptText((block as { text: string }).text),
  );
}

function isInterruptText(text: string): boolean {
  return text.trimStart().toLowerCase().startsWith(INTERRUPT);
}
