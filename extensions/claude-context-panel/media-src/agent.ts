/* Agent transcript panel renderer — bundled by esbuild from media-src/agent.ts
   into media/agent.js (build output, gitignored). The bundle inlines marked,
   DOMPurify and highlight.js for markdown rendering; see
   media/third-party-licenses.txt. Edit this file, not media/agent.js.

   The host sends a `transcript` message (full render) and `patch` messages
   (splice at `from`), each carrying the header meta. Everything is DOM APIs:
   text nodes for plain text, one sanitized innerHTML per markdown block. */
import { marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js/lib/core";
import typescript from "highlight.js/lib/languages/typescript";
import javascript from "highlight.js/lib/languages/javascript";
import python from "highlight.js/lib/languages/python";
import json from "highlight.js/lib/languages/json";
import bash from "highlight.js/lib/languages/bash";
import xml from "highlight.js/lib/languages/xml";
import css from "highlight.js/lib/languages/css";
import markdown from "highlight.js/lib/languages/markdown";
import sql from "highlight.js/lib/languages/sql";
import yaml from "highlight.js/lib/languages/yaml";
import go from "highlight.js/lib/languages/go";
import rust from "highlight.js/lib/languages/rust";
import java from "highlight.js/lib/languages/java";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import ruby from "highlight.js/lib/languages/ruby";
import php from "highlight.js/lib/languages/php";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import ini from "highlight.js/lib/languages/ini";
import diff from "highlight.js/lib/languages/diff";
import plaintext from "highlight.js/lib/languages/plaintext";
import kotlin from "highlight.js/lib/languages/kotlin";
import swift from "highlight.js/lib/languages/swift";
import powershell from "highlight.js/lib/languages/powershell";

// The exact language set the chat-kit extension's Chat Polish ships, so a
// fence highlights identically in the chat window and in this panel.
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("python", python);
hljs.registerLanguage("json", json);
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("css", css);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("yaml", yaml);
hljs.registerLanguage("go", go);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("java", java);
hljs.registerLanguage("c", c);
hljs.registerLanguage("cpp", cpp);
hljs.registerLanguage("csharp", csharp);
hljs.registerLanguage("ruby", ruby);
hljs.registerLanguage("php", php);
hljs.registerLanguage("dockerfile", dockerfile);
hljs.registerLanguage("ini", ini);
hljs.registerLanguage("toml", ini); // highlight.js has no TOML grammar; INI is the closest neutral fallback
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("plaintext", plaintext);
hljs.registerLanguage("kotlin", kotlin);
hljs.registerLanguage("swift", swift);
hljs.registerLanguage("powershell", powershell);

hljs.registerAliases(["ts", "tsx", "mts", "cts"], { languageName: "typescript" });
hljs.registerAliases(["js", "jsx", "mjs", "cjs", "node"], { languageName: "javascript" });
hljs.registerAliases(["sh", "shell", "zsh", "fish"], { languageName: "bash" });
hljs.registerAliases(["py", "python3"], { languageName: "python" });
hljs.registerAliases(["yml"], { languageName: "yaml" });
hljs.registerAliases(["html", "htm", "vue", "svelte", "svg", "xhtml"], { languageName: "xml" });
hljs.registerAliases(["md", "mdx"], { languageName: "markdown" });
hljs.registerAliases(["cs"], { languageName: "csharp" });
hljs.registerAliases(["c++", "cc", "cxx", "hpp"], { languageName: "cpp" });
hljs.registerAliases(["rb", "erb"], { languageName: "ruby" });
hljs.registerAliases(["ps1", "pwsh"], { languageName: "powershell" });
hljs.registerAliases(["docker"], { languageName: "dockerfile" });
hljs.registerAliases(["text", "txt", "conf"], { languageName: "plaintext" });
hljs.registerAliases(["jsonc"], { languageName: "json" });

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
function renderMarkdown(host: HTMLElement, md: string, foldKey: string): void {
  let html: string;
  try {
    html = DOMPurify.sanitize(marked.parse(md) as string);
  } catch {
    host.textContent = md;
    return;
  }
  host.innerHTML = html;
  host.querySelectorAll("pre code").forEach((code, i) => {
    decorateCode(code.parentElement as HTMLElement, code as HTMLElement, foldKey + ":c" + i);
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

/**
 * Dress one fenced code block the way Chat Polish does: a language label in
 * the top-left corner, and — past FOLD_MIN lines — the block starts folded to
 * about twelve lines behind a gradient, with the label as the toggle. Fold
 * state rides openKeys, keyed per block and per code block, so a patch that
 * rebuilds this node does not re-open what the reader closed. An unknown
 * grammar still gets its label but never autodetection (wrong colours).
 */
const FOLD_MIN = 20;

function lineCount(text: string): number {
  const body = text.replace(/\s+$/, "");
  if (!body) return 0;
  let n = 1;
  for (let i = 0; i < body.length; i++) if (body.charCodeAt(i) === 10) n++;
  return n;
}

function decorateCode(pre: HTMLElement, code: HTMLElement, foldKey: string): void {
  if (!pre || pre.tagName !== "PRE") {
    return;
  }
  const m = /(?:^|\s)language-([\w#+-]+)(?:\s|$)/.exec(code.className || "");
  const lang = m ? m[1].toLowerCase() : null;
  const known = lang ? hljs.getLanguage(lang) : null;
  const rawText = code.textContent ?? "";
  const lines = lineCount(rawText);

  let label = pre.querySelector(":scope > .cc-codelabel") as HTMLElement | null;
  if (!label) {
    label = el("span", "cc-codelabel");
    pre.insertBefore(label, pre.firstChild);
    pre.classList.add("cc-codelabelled");
  }
  label.textContent = (known ? known.name : lang || "") + (lines > FOLD_MIN ? " · " + lines + " lines" : "");

  const foldable = lines > FOLD_MIN;
  pre.classList.toggle("cc-foldable", foldable);
  label.classList.toggle("cc-foldable", foldable);
  if (foldable) {
    const open = openKeys[foldKey] === true;
    pre.classList.toggle("cc-folded", !open);
    label.setAttribute("role", "button");
    label.setAttribute("aria-expanded", String(open));
    label.title = (open ? "Collapse " : "Expand ") + lines + " lines";
    label.tabIndex = 0;
    if (!label.dataset.wired) {
      label.dataset.wired = "1";
      label.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const nowOpen = openKeys[foldKey] !== true;
        openKeys[foldKey] = nowOpen;
        pre.classList.toggle("cc-folded", !nowOpen);
        label.setAttribute("aria-expanded", String(nowOpen));
        label.title = (nowOpen ? "Collapse " : "Expand ") + lines + " lines";
        scrollAfterGrowth();
      });
      label.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          (label as HTMLElement).click();
        }
      });
    }
  } else {
    pre.classList.remove("cc-folded");
    label.removeAttribute("role");
    label.removeAttribute("aria-expanded");
    label.removeAttribute("title");
    label.tabIndex = -1;
  }

  if (!known || rawText.length > 50_000) {
    return;
  }
  // textContent of an already-highlighted block recovers the exact source
  // (token spans add no characters), so signature = length + tail suffices.
  const sig = rawText.length + ":" + rawText.slice(-32);
  if (code.dataset.ccSig === sig) {
    return;
  }
  try {
    const out = hljs.highlight(rawText, { language: lang!, ignoreIllegals: true });
    code.innerHTML = out.value; // hljs output is entity-escaped; safe to assign
    code.classList.add("hljs");
    code.dataset.ccSig = sig;
  } catch {
    /* leave plain on any grammar failure */
  }
}

/** Assistant prose is markdown; the user's own prompt is quoted verbatim. */
function buildText(b: TextBlock): HTMLElement {
  const box = el("div", "block " + (b.role === "user" ? "user" : "assistant"));
  box.appendChild(el("div", "role", b.role));
  const body = el("div", "text");
  if (b.role === "assistant") {
    body.classList.add("md");
    renderMarkdown(body, b.text, b.key);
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
