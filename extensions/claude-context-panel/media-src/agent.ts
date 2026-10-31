/* Agent transcript panel renderer — bundled by esbuild from media-src/agent.ts
   into media/agent.js (build output, gitignored). The bundle inlines marked,
   DOMPurify and highlight.js for markdown rendering; see
   media/third-party-licenses.txt. Edit this file, not media/agent.js.

   The host sends a `transcript` message (full render) and `patch` messages
   (splice at `from`), each carrying the header meta. Everything is DOM APIs:
   text nodes for plain text, one sanitized innerHTML per markdown block. */
import { marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/common";

interface TextBlock {
  kind: "text";
  role: "user" | "assistant";
  text: string;
  at?: number;
  key: string;
}

interface DiffRow {
  t: "+" | "-";
  s: string;
}

interface ToolBlock {
  kind: "tool";
  name: string;
  summary: string;
  at?: number;
  key: string;
  status: "running" | "ok" | "error";
  result?: string;
  resultTruncated?: boolean;
  resultLines?: number;
  file?: string;
  diff?: { added: number; removed: number };
  diffLines?: DiffRow[];
  endedAt?: number;
}

interface ThinkingBlock {
  kind: "thinking";
  text: string;
  at?: number;
  key: string;
}

interface NoteBlock {
  kind: "note";
  text: string;
  at?: number;
  key: string;
}

type Block = TextBlock | ToolBlock | ThinkingBlock | NoteBlock;

interface MetaPayload {
  agentId: string;
  label?: string;
  phase?: string;
  subagentType?: string;
  run?: { runId: string; name: string; status: string };
  running: boolean;
  startedAt?: number;
  endedAt?: number;
  toolCounts: { name: string; count: number }[];
}

type TranscriptMessage =
  | { type: "transcript"; meta: MetaPayload; blocks: Block[]; error?: string }
  | { type: "patch"; meta: MetaPayload; from: number; blocks: Block[] };

// Markdown options once: GFM tables, hard line breaks in prose — the same
// dialect the chat panel speaks. Parsing is synchronous by contract.
marked.setOptions({ gfm: true, breaks: true, async: false });

function acquire(): { postMessage(msg: unknown): void } | null {
  try {
    const fn = (window as unknown as { acquireVsCodeApi?: () => { postMessage(msg: unknown): void } })
      .acquireVsCodeApi;
    if (typeof fn === "function") {
      return fn();
    }
  } catch {
    /* not in a webview */
  }
  return null;
}

const api = acquire();
if (api) {
  api.postMessage({ type: "ready" });
}

function el(tag: string, cls?: string, text?: string | null): HTMLElement {
  const e = document.createElement(tag);
  if (cls) {
    e.className = cls;
  }
  if (text !== undefined && text !== null) {
    e.textContent = text;
  }
  return e;
}

function fmtDuration(a?: number, b?: number): string {
  if (!a || !b || b <= a) {
    return "";
  }
  const s = Math.round((b - a) / 1000);
  if (s < 60) {
    return s + "s";
  }
  const m = Math.floor(s / 60);
  return m + "m " + (s % 60) + "s";
}

function fmtToolName(name: string): string {
  return name.replace(/^mcp__/, "").replace(/__/, ": ");
}

// ---------- state ----------

let head: HTMLElement | null = null; // sticky header, rebuilt on meta
let list: HTMLElement | null = null; // block container; children map 1:1 to blocks
let pill: HTMLButtonElement | null = null; // "N new messages" affordance
let blocks: Block[] = []; // block data behind each child of `list`
let meta: MetaPayload | null = null;
let tickTimer: ReturnType<typeof setInterval> | null = null;

const app = document.getElementById("app")!;

// Sticky-follow: true while the reader is at (or near) the bottom. Growth
// then scrolls them along; otherwise a pill counts what arrived.
let pinned = true;
let pendingNew = 0;
// Fold state per block key, so patches and re-renders keep disclosure.
const openKeys: Record<string, boolean> = {};

// ---------- markdown ----------

/**
 * Render one block of markdown into `host`.
 *
 * marked builds the HTML, DOMPurify strips anything active — the pair every
 * web-facing renderer uses, and the reason innerHTML is acceptable here
 * while everywhere else in this panel textContent is the rule. Code blocks
 * are highlighted in place, and links are routed through the host (a webview
 * anchor cannot navigate the editor).
 */
function renderMarkdown(host: HTMLElement, md: string): void {
  let html: string;
  try {
    html = DOMPurify.sanitize(marked.parse(md) as string);
  } catch {
    host.textContent = md;
    return;
  }
  host.innerHTML = html;
  host.querySelectorAll("pre code").forEach((code) => {
    try {
      hljs.highlightElement(code as HTMLElement);
    } catch {
      /* an unknown grammar is not fatal */
    }
  });
  host.querySelectorAll("a[href]").forEach((a) => {
    const href = a.getAttribute("href") ?? "";
    // Only real web URLs travel to the host; relative links would resolve
    // against the webview's own scheme and mean nothing.
    if (!/^https?:/i.test(href)) {
      a.removeAttribute("href");
      return;
    }
    a.addEventListener("click", (e) => {
      e.preventDefault();
      api?.postMessage({ type: "openUrl", url: href });
    });
  });
}

/** Assistant prose is markdown; the user's own prompt is quoted verbatim. */
function buildText(b: TextBlock): HTMLElement {
  const box = el("div", "block " + (b.role === "user" ? "user" : "assistant"));
  box.appendChild(el("div", "role", b.role));
  const body = el("div", "text");
  if (b.role === "assistant") {
    body.classList.add("md");
    renderMarkdown(body, b.text);
  } else {
    body.textContent = b.text;
  }
  box.appendChild(body);
  return box;
}

// ---------- thinking ----------

function buildThinking(b: ThinkingBlock): HTMLElement {
  const box = el("div", "block thinking" + (openKeys[b.key] ? " open" : ""));
  const toggle = el("button", "th-toggle");
  (toggle as HTMLButtonElement).type = "button";
  const firstLine = b.text.split("\n").find((l) => l.trim()) || "Thinking";
  const preview = firstLine.length > 90 ? firstLine.slice(0, 90) + "…" : firstLine;
  toggle.appendChild(el("span", "th-caret", "▸"));
  toggle.appendChild(el("span", undefined, "Thinking · " + preview));
  box.appendChild(toggle);
  box.appendChild(el("div", "text th-body", b.text));
  toggle.addEventListener("click", () => {
    const open = box.classList.toggle("open");
    openKeys[b.key] = open;
    if (open) {
      // A fold the user opened grows the page; follow if they were pinned.
      scrollAfterGrowth();
    }
  });
  return box;
}

// ---------- tool cards ----------

function buildTool(b: ToolBlock): HTMLElement {
  const box = el("div", "block tool-card is-" + b.status);
  const row = el("div", "tool-row");
  const dot = el("span", "tool-dot" + (b.status === "running" ? " pulse" : ""));
  dot.title = b.status === "running" ? "Running" : b.status === "error" ? "Failed" : "Finished";
  row.appendChild(dot);
  row.appendChild(el("span", "tool-name", fmtToolName(b.name)));
  if (b.diff && (b.diff.added || b.diff.removed)) {
    row.appendChild(el("span", "tool-diff", "+" + b.diff.added + " −" + b.diff.removed));
  }
  if (b.endedAt && b.at && b.endedAt > b.at) {
    row.appendChild(el("span", "tool-time", fmtDuration(b.at, b.endedAt)));
  }
  box.appendChild(row);

  if (b.summary) {
    const mono = b.name === "Bash" || b.name === "Shell" || !!b.file;
    box.appendChild(el("div", "tool-detail" + (mono ? " mono" : ""), b.summary));
  }
  if (b.diffLines && b.diffLines.length) {
    box.appendChild(buildDiffView(b.diffLines));
  }
  if (b.file) {
    const link = el("span", "file-link", b.file);
    link.title = "Open in the editor";
    link.tabIndex = 0;
    link.setAttribute("role", "button");
    const open = () => api?.postMessage({ type: "openFile", path: b.file });
    link.addEventListener("click", open);
    link.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        open();
      }
    });
    box.appendChild(link);
  }
  if (b.status === "running") {
    box.appendChild(el("div", "tool-wait", "Running…"));
  } else if (b.result && b.result.trim()) {
    const lines = b.result.split("\n");
    const shown = lines.slice(0, 8).join("\n");
    const folded = lines.length > 8 || b.resultTruncated;
    const pre = el("pre", "tool-result" + (b.status === "error" ? " is-error" : ""), shown);
    box.appendChild(pre);
    if (folded) {
      const more = el("button", "fold-toggle", "Show more (" + b.resultLines + " lines)");
      (more as HTMLButtonElement).type = "button";
      more.addEventListener("click", () => {
        const isOpen = pre.classList.toggle("unfolded");
        if (isOpen) {
          pre.textContent = b.result;
          more.textContent = "Show less";
          openKeys[b.key + ":r"] = true;
          scrollAfterGrowth();
        } else {
          pre.textContent = shown;
          more.textContent = "Show more (" + b.resultLines + " lines)";
          openKeys[b.key + ":r"] = false;
        }
      });
      box.appendChild(more);
      if (b.resultTruncated) {
        box.appendChild(
          el(
            "div",
            "tool-cap",
            "Result shown to 4096 of " + b.resultLines + " characters' worth of lines.",
          ),
        );
      }
    }
  }
  return box;
}

/** One unified diff: removed lines tinted, added lines tinted, mono. */
function buildDiffView(rows: DiffRow[]): HTMLElement {
  const view = el("div", "tool-diffview");
  rows.forEach((r) => {
    view.appendChild(el("div", "diff-row " + (r.t === "+" ? "add" : "del"), r.t + " " + r.s));
  });
  return view;
}

function buildNote(b: NoteBlock): HTMLElement {
  const box = el("div", "block note");
  box.appendChild(el("div", "text", b.text));
  return box;
}

function buildBlock(b: Block): HTMLElement {
  if (b.kind === "text") {
    return buildText(b);
  }
  if (b.kind === "thinking") {
    return buildThinking(b);
  }
  if (b.kind === "tool") {
    return buildTool(b);
  }
  return buildNote(b);
}

// ---------- scroll ----------

function nearBottom(): boolean {
  const d = document.documentElement;
  return d.scrollHeight - d.scrollTop - d.clientHeight < 48;
}

function scrollToBottom(): void {
  // Sentinel, not measuring: no layout read, and lands past any growth.
  document.documentElement.scrollTop = 1e9;
}

/**
 * Follow growth when pinned. Called AFTER the DOM changed; the pre-change
 * pinned flag is what decides, so a fold the user opened does not yank a
 * scrolled-up reader (their fold still grows the page — accepted, it is
 * their own action).
 */
function scrollAfterGrowth(): void {
  if (pinned) {
    scrollToBottom();
  }
}

function appendAndFollow(parent: HTMLElement, node: HTMLElement): void {
  const wasPinned = pinned;
  parent.appendChild(node);
  if (wasPinned) {
    scrollToBottom();
  }
}

function updatePill(): void {
  if (!pill) {
    return;
  }
  if (pinned || pendingNew <= 0) {
    pill.classList.remove("show");
    pill.textContent = "";
  } else {
    pill.textContent = pendingNew + " new message" + (pendingNew === 1 ? "" : "s");
    pill.classList.add("show");
  }
}

// ---------- header ----------

function applyMeta(m: MetaPayload): void {
  meta = m;
  if (!head) {
    return;
  }
  head.textContent = "";

  head.appendChild(el("h1", undefined, m.label || "agent " + String(m.agentId || "").slice(0, 8)));

  const sub = el("div", "head-sub");
  const dot = el("span", "head-dot" + (m.running ? " running" : ""));
  dot.title = m.running ? "Running — the transcript is still being written" : "Finished";
  sub.appendChild(dot);
  if (m.run && m.run.name) {
    sub.appendChild(el("span", undefined, "workflow " + m.run.name));
  } else if (m.subagentType) {
    sub.appendChild(el("span", undefined, "subagent · " + m.subagentType));
  }
  if (m.phase) {
    sub.appendChild(el("span", undefined, "phase " + m.phase));
  }
  const dur = fmtDuration(m.startedAt, m.running ? Date.now() : m.endedAt);
  const durEl = el("span", undefined, dur || "—");
  durEl.setAttribute("data-role", "elapsed");
  sub.appendChild(durEl);
  sub.appendChild(el("span", undefined, m.agentId));
  head.appendChild(sub);

  if (m.toolCounts && m.toolCounts.length) {
    const chips = el("div", "chips");
    m.toolCounts.forEach((c) => {
      chips.appendChild(el("span", "chip", fmtToolName(c.name) + " " + c.count));
    });
    head.appendChild(chips);
  }

  // While running, the elapsed line ticks on its own; when the next meta
  // says otherwise the timer is replaced.
  if (tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
  if (m.running && m.startedAt) {
    tickTimer = setInterval(() => {
      const e2 = head && head.querySelector<HTMLElement>('[data-role="elapsed"]');
      if (e2 && meta && meta.running) {
        e2.textContent = fmtDuration(meta.startedAt, Date.now());
      }
    }, 1000);
  }
}

// ---------- render / patch ----------

function ensureShell(): void {
  if (head) {
    return;
  }
  app.textContent = "";
  head = el("div", "head");
  app.appendChild(head);
  list = el("div", "blocks");
  app.appendChild(list);
  pill = el("button", "new-pill") as HTMLButtonElement;
  pill.type = "button";
  pill.addEventListener("click", () => {
    pinned = true;
    pendingNew = 0;
    updatePill();
    scrollToBottom();
  });
  app.appendChild(pill);
  window.addEventListener("scroll", () => {
    const at = nearBottom();
    if (at && !pinned) {
      pinned = true;
      pendingNew = 0;
      updatePill();
    } else if (!at && pinned) {
      // Only the user's own scroll unpins; growth scrolls them along.
      pinned = false;
      updatePill();
    }
  });
}

function resetRender(msg: { meta: MetaPayload; blocks?: Block[]; error?: string }): void {
  ensureShell();
  blocks = [];
  list!.textContent = "";
  pinned = true;
  pendingNew = 0;
  applyMeta(msg.meta);
  if (msg.error) {
    list!.appendChild(el("div", "empty", "Could not read transcript: " + msg.error));
    updatePill();
    return;
  }
  if (!msg.blocks || !msg.blocks.length) {
    list!.appendChild(el("div", "empty", "Transcript is empty."));
    updatePill();
    return;
  }
  msg.blocks.forEach((b) => {
    blocks.push(b);
    appendAndFollow(list!, buildBlock(b));
  });
  updatePill();
}

function applyPatch(msg: { meta: MetaPayload; from: number; blocks: Block[] }): void {
  ensureShell();
  applyMeta(msg.meta);
  // Belt and braces: the scroll event is the primary unpin signal, but a
  // missed or coalesced event must not yank a reader who is mid-scroll.
  // Measure where they actually are at patch time instead of trusting the
  // flag alone.
  const at = nearBottom();
  if (at && !pinned) {
    pinned = true;
    pendingNew = 0;
  } else if (!at && pinned) {
    pinned = false;
  }
  const from = Math.max(0, Math.min(msg.from || 0, blocks.length, list!.children.length));
  // Drop the replaced tail. Fold state survives: it is keyed by block key.
  while (list!.children.length > from) {
    list!.removeChild(list!.lastChild!);
  }
  blocks.length = from;
  let fresh = 0;
  (msg.blocks || []).forEach((b) => {
    blocks.push(b);
    appendAndFollow(list!, buildBlock(b));
    fresh++;
  });
  if (!pinned && fresh > 0) {
    pendingNew += fresh;
  }
  updatePill();
}

window.addEventListener("message", (event) => {
  const msg = event.data as TranscriptMessage;
  if (!msg || typeof msg.type !== "string") {
    return;
  }
  if (msg.type === "transcript") {
    resetRender(msg);
  } else if (msg.type === "patch") {
    applyPatch(msg);
  }
});
