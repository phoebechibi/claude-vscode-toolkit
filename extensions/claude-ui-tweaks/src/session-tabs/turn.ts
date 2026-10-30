/**
 * Is a conversation's last turn still open?
 *
 * The transcript records every message as it lands, so the last message says
 * what the session is doing: an assistant entry whose `stop_reason` is missing
 * or `"tool_use"` means the turn has not finished (text still streaming, or a
 * tool call awaiting its result), while `"end_turn"` / `"stop_sequence"` /
 * `"max_tokens"` means it has. A trailing user entry means the turn is over —
 * including the interrupt case, where the interrupt arrives as a user message
 * and the assistant entry before it still carries `tool_use`.
 *
 * Pure string work so the node suite can exercise it; `projects.ts` feeds it
 * the tail of the file.
 */

const CLOSED = new Set(["end_turn", "stop_sequence", "max_tokens"]);

/** `true` when the last message is an assistant entry whose turn is unfinished. */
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
    // Any user entry (prompt or tool result) ends the previous assistant turn.
    if (obj.type === "user") {
      open = false;
      continue;
    }
    if (obj.type !== "assistant") continue;
    const stop = (obj.message as { stop_reason?: unknown } | undefined)?.stop_reason;
    open = typeof stop !== "string" || !CLOSED.has(stop);
  }
  return open;
}
