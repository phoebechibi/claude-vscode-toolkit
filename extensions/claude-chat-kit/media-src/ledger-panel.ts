// Webview renderer for the Session History panel: a fixed-line ledger of one
// Claude Code session, one row per event, grouped into turns. Hand-written
// DOM like every webview in this repo — no framework.
//
// The extension side owns the file: it polls the transcript and posts either a
// reset (full row list) or a delta (rows from an index onward, because a tool
// row mutates when its result arrives). Rows only ever append or rewrite the
// tail, so the list is rebuilt splices, never re-rendered wholesale.

interface LedgerRow {
  kind: "user" | "context" | "assistant" | "tool" | "compact";
  turn: number;
  ts?: string;
  text: string;
  result?: string;
  error?: boolean;
  running?: boolean;
  durMs?: number;
  model?: string;
  inTok?: number;
  outTok?: number;
  toolCallsOnly?: boolean;
  toolName?: string;
  byteStart: number;
  byteEnd: number;
}

interface Totals {
  calls: number;
  turns: number;
  tools: number;
  toolErrors: number;
  compactions: number;
  inTokens: number;
  outTokens: number;
  startTs?: string;
  endTs?: string;
}

interface SessionSummary {
  id: string;
  file: string;
  mtime: number;
  size: number;
  title: string;
}

type InMsg =
  | { type: "sessions"; list: SessionSummary[]; currentId: string | null; dir: string }
  | { type: "reset"; rows: LedgerRow[]; totals: Totals; truncated: boolean; totalRows: number }
  | { type: "delta"; from: number; rows: LedgerRow[]; totals: Totals }
  | { type: "detail"; byteStart: number; byteEnd: number; text: string }
  | { type: "error"; message: string };

const vsCode = acquireVsCodeApi();

const app = document.getElementById("app") as HTMLDivElement;

// ---- state -----------------------------------------------------------------

const rows: LedgerRow[] = [];
let totals: Totals = emptyTotals();
let truncated = false;
let totalRows = 0;
let sessions: SessionSummary[] = [];
let currentId: string | null = null;
let dir = "";
let hideTools = false;
let query = "";
/** Selected row's byte range, so a late detail reply can find its pane. */
let selected: { byteStart: number; byteEnd: number } | null = null;

function emptyTotals(): Totals {
  return { calls: 0, turns: 0, tools: 0, toolErrors: 0, compactions: 0, inTokens: 0, outTokens: 0 };
}

// ---- shell -----------------------------------------------------------------

const bar = document.createElement("header");
bar.className = "bar";

const sessionSelect = document.createElement("select");
sessionSelect.className = "sessions";
sessionSelect.title = "Session";
sessionSelect.addEventListener("change", () => {
  selected = null;
  vsCode.postMessage({ type: "pick", id: sessionSelect.value });
});

const refreshBtn = document.createElement("button");
refreshBtn.className = "btn";
refreshBtn.title = "Reload the session list and the transcript";
refreshBtn.textContent = "⟳ Reload";

const hideToolsToggle = document.createElement("label");
hideToolsToggle.className = "toggle";
const hideToolsBox = document.createElement("input");
hideToolsBox.type = "checkbox";
hideToolsBox.checked = false;
hideToolsBox.addEventListener("change", () => {
  hideTools = hideToolsBox.checked;
  app.classList.toggle("hide-tools", hideTools);
});
hideToolsToggle.append(hideToolsBox, document.createTextNode("Tool rows"));

const search = document.createElement("input");
search.className = "search";
search.placeholder = "Filter rows…";
search.type = "search";
search.addEventListener("input", () => {
  query = search.value.trim().toLowerCase();
  applyFilter();
});

bar.append(sessionSelect, refreshBtn, hideToolsToggle, search);

const stats = document.createElement("div");
stats.className = "stats";

const main = document.createElement("div");
main.className = "main";

const list = document.createElement("div");
list.className = "list";

const detail = document.createElement("div");
detail.className = "detail";
const detailHead = document.createElement("div");
detailHead.className = "detail-head";
const detailTitle = document.createElement("span");
detailTitle.className = "detail-title";
const detailClose = document.createElement("button");
detailClose.className = "btn";
detailClose.textContent = "✕";
detailClose.addEventListener("click", () => {
  selected = null;
  detail.classList.remove("open");
  for (const n of list.querySelectorAll(".row.selected")) n.classList.remove("selected");
});
const detailBody = document.createElement("pre");
detailBody.className = "detail-body";
detailHead.append(detailTitle, detailClose);
detail.append(detailHead, detailBody);

main.append(list, detail);
app.replaceChildren(bar, stats, main);

refreshBtn.addEventListener("click", () => {
  selected = null;
  vsCode.postMessage({ type: "refresh" });
});

// ---- rendering -------------------------------------------------------------

interface ListNode {
  el: HTMLElement;
  /** Row index for rows; undefined for turn headers. */
  i?: number;
  turn?: number;
}

const nodes: ListNode[] = [];
let lastTurn = 0;

function fmtTime(ts?: string): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function fmtTokens(n: number): string {
  if (!n) return "0";
  return n >= 10000 ? `${Math.round(n / 1000)}k` : String(n);
}

function fmtDur(ms?: number): string {
  if (ms === undefined || ms < 0) return "";
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function rowSearchText(r: LedgerRow): string {
  return `${r.text} ${r.result ?? ""} ${r.toolName ?? ""}`.toLowerCase();
}

function chip(kind: LedgerRow["kind"]): HTMLElement {
  const el = document.createElement("span");
  el.className = `chip kind-${kind}`;
  el.textContent = kind === "assistant" ? "ASSISTANT" : kind === "context" ? "CONTEXT" : kind.toUpperCase();
  return el;
}

function makeTurnHeader(turn: number, ts?: string): HTMLElement {
  const el = document.createElement("div");
  el.className = "turn";
  const label = document.createElement("span");
  label.textContent = turn > 0 ? `Turn ${turn}` : "Before first prompt";
  const time = document.createElement("span");
  time.className = "turn-time";
  time.textContent = ts ? fmtTime(ts) : "";
  el.append(label, time);
  // CSS sibling selectors cannot stop at the next header, so folding walks
  // the rows of this turn explicitly and stops at the next one.
  el.addEventListener("click", () => {
    const fold = !el.classList.contains("collapsed");
    el.classList.toggle("collapsed", fold);
    let s = el.nextElementSibling;
    while (s && !s.classList.contains("turn")) {
      if (s.classList.contains("row")) s.classList.toggle("folded", fold);
      s = s.nextElementSibling;
    }
  });
  return el;
}

function makeRow(r: LedgerRow, i: number): HTMLElement {
  const el = document.createElement("div");
  el.className = "row";
  el.dataset.kind = r.kind;
  el.dataset.i = String(i);
  const left = chip(r.kind);
  const body = document.createElement("span");
  body.className = "row-text";
  const label =
    r.kind === "assistant" && r.toolCallsOnly ? "(tool calls only)" : r.kind === "tool" ? r.text || r.toolName || "tool" : r.text || "—";
  body.textContent = label;
  body.title = label;
  const meta = document.createElement("span");
  meta.className = "row-meta";
  const bits: string[] = [];
  if (r.kind === "tool" && r.result) bits.push(r.running ? "…" : r.error ? `✗ ${r.result}` : `→ ${r.result}`);
  if (r.kind === "assistant" && r.model) bits.push(r.model);
  if (r.kind === "assistant" && (r.inTok || r.outTok)) bits.push(`in ${fmtTokens(r.inTok ?? 0)} · out ${fmtTokens(r.outTok ?? 0)}`);
  const dur = fmtDur(r.durMs);
  if (dur) bits.push(dur);
  if (r.ts) bits.push(fmtTime(r.ts));
  meta.textContent = bits.join("  ");
  el.append(left, body, meta);
  if (r.error) el.classList.add("errored");
  if (r.running) el.classList.add("running");
  el.addEventListener("click", () => selectRow(r, el));
  return el;
}

function selectRow(r: LedgerRow, el: HTMLElement): void {
  for (const n of list.querySelectorAll(".row.selected")) n.classList.remove("selected");
  el.classList.add("selected");
  selected = { byteStart: r.byteStart, byteEnd: r.byteEnd };
  detail.classList.add("open");
  const t = r.kind === "tool" ? `Tool — ${r.toolName ?? "tool"}` : r.kind === "assistant" ? "Assistant response" : r.kind === "user" ? "User prompt" : r.kind === "compact" ? "Compaction" : "Context";
  detailTitle.textContent = `${t}${r.ts ? ` · ${fmtTime(r.ts)}` : ""}`;
  detailBody.textContent = "Loading…";
  vsCode.postMessage({ type: "detail", byteStart: r.byteStart, byteEnd: r.byteEnd });
}

function renderStats(): void {
  const bits = [
    `${totals.turns} turn${totals.turns === 1 ? "" : "s"}`,
    `${totals.calls} response${totals.calls === 1 ? "" : "s"}`,
    `in ${fmtTokens(totals.inTokens)} · out ${fmtTokens(totals.outTokens)}`,
    `${totals.tools} tool call${totals.tools === 1 ? "" : "s"}${totals.toolErrors ? ` · ${totals.toolErrors} failed` : ""}`,
  ];
  if (totals.compactions) bits.push(`${totals.compactions} compaction${totals.compactions === 1 ? "" : "s"}`);
  const span = totals.startTs ? `${fmtTime(totals.startTs)}–${fmtTime(totals.endTs)}` : "";
  const label = document.createElement("span");
  label.textContent = bits.join(" · ");
  const range = document.createElement("span");
  range.className = "stats-range";
  range.textContent = span;
  stats.replaceChildren(label, range);
  if (truncated) {
    const note = document.createElement("span");
    note.className = "stats-truncated";
    note.textContent = `showing the newest ${rows.length} of ${totalRows} rows`;
    stats.append(note);
  }
}

function renderSessions(): void {
  sessionSelect.replaceChildren();
  for (const s of sessions) {
    const opt = document.createElement("option");
    opt.value = s.id;
    const when = new Date(s.mtime);
    const whenText = Number.isNaN(when.getTime()) ? "" : ` — ${fmtDate(when)}`;
    opt.textContent = `${s.title}${whenText}`;
    if (s.id === currentId) opt.selected = true;
    sessionSelect.append(opt);
  }
  sessionSelect.disabled = sessions.length === 0;
}

/** Rebuild the whole list from `rows`. */
function renderAll(): void {
  nodes.length = 0;
  lastTurn = 0;
  const frag = document.createDocumentFragment();
  rows.forEach((r, i) => {
    if (r.turn !== lastTurn) {
      const h: ListNode = { el: makeTurnHeader(r.turn, r.ts), turn: r.turn };
      nodes.push(h);
      frag.append(h.el);
      lastTurn = r.turn;
    }
    const n: ListNode = { el: makeRow(r, i), i };
    nodes.push(n);
    frag.append(n.el);
  });
  list.replaceChildren(frag);
  renderStats();
  applyFilter();
}

/** Splice: rows below `from` are unchanged, then re-append from `rows[from]`. */
function renderFrom(from: number): void {
  const keepTurn = from > 0 ? rows[from - 1].turn : 0;
  // Drop nodes for i >= from and turn headers deeper than the kept turn.
  while (nodes.length) {
    const n = nodes[nodes.length - 1];
    if (n.i !== undefined && n.i >= from) {
      nodes.pop();
      n.el.remove();
    } else if (n.i === undefined && (n.turn ?? 0) > keepTurn) {
      nodes.pop();
      n.el.remove();
      lastTurn = Math.min(lastTurn, keepTurn);
    } else {
      break;
    }
  }
  const pinned = nearBottom();
  for (let i = from; i < rows.length; i++) {
    const r = rows[i];
    if (r.turn !== lastTurn) {
      const h: ListNode = { el: makeTurnHeader(r.turn, r.ts), turn: r.turn };
      nodes.push(h);
      list.append(h.el);
      lastTurn = r.turn;
    }
    const n: ListNode = { el: makeRow(r, i), i };
    nodes.push(n);
    list.append(n.el);
  }
  renderStats();
  applyFilter();
  if (pinned) list.scrollTop = list.scrollHeight;
}

function nearBottom(): boolean {
  return list.scrollHeight - list.scrollTop - list.clientHeight < 60;
}

function applyFilter(): void {
  for (const n of nodes) {
    if (n.i === undefined) continue;
    const r = rows[n.i];
    const hit = !query || rowSearchText(r).includes(query);
    n.el.classList.toggle("filtered", !hit);
  }
}

function emptyState(title: string, sub?: string): void {
  const el = document.createElement("div");
  el.className = "empty";
  const h = document.createElement("div");
  h.textContent = title;
  el.append(h);
  if (sub) {
    const p = document.createElement("div");
    p.className = "empty-sub";
    p.textContent = sub;
    el.append(p);
  }
  list.replaceChildren(el);
  stats.replaceChildren();
  nodes.length = 0;
}

// ---- messages --------------------------------------------------------------

window.addEventListener("message", (ev: MessageEvent<InMsg>) => {
  const msg = ev.data;
  if (msg.type === "sessions") {
    sessions = msg.list;
    currentId = msg.currentId;
    dir = msg.dir;
    renderSessions();
    if (!sessions.length) {
      emptyState("No Claude Code sessions found for this workspace", `Looked in ${dir}`);
    }
  } else if (msg.type === "reset") {
    rows.length = 0;
    rows.push(...msg.rows);
    totals = msg.totals;
    truncated = msg.truncated;
    totalRows = msg.totalRows;
    if (!msg.totalRows && !sessions.length) {
      emptyState("No Claude Code sessions found for this workspace", `Looked in ${dir}`);
    } else if (!msg.totalRows) {
      emptyState("This session has no rows yet", "Send a prompt in the Claude Code panel; the ledger fills as the session runs.");
    } else {
      renderAll();
      list.scrollTop = list.scrollHeight;
    }
  } else if (msg.type === "delta") {
    // Deltas index into the row order the client holds. A gap (a lost message)
    // would splice undefined rows in; rebuild from the delta tail instead.
    if (msg.from > rows.length) {
      rows.length = 0;
      rows.push(...msg.rows);
      totals = msg.totals;
      renderAll();
      list.scrollTop = list.scrollHeight;
    } else {
      rows.splice(msg.from, rows.length - msg.from, ...msg.rows);
      totals = msg.totals;
      if (nodes.length === 0) renderAll();
      else renderFrom(msg.from);
    }
  } else if (msg.type === "detail") {
    if (!selected) return;
    if (selected.byteStart !== msg.byteStart || selected.byteEnd !== msg.byteEnd) return;
    detailBody.textContent = msg.text;
  } else if (msg.type === "error") {
    emptyState("Could not read this session", msg.message);
  }
});

vsCode.postMessage({ type: "ready" });
