// Webview renderer for the Trajectory panel: a fixed-line ledger of one
// Claude Code session, one row per event, grouped into turns. Hand-written
// DOM like every webview in this repo — no framework.
//
// The extension side owns the file: it polls the transcript and posts either a
// reset (full row list) or a delta (rows from an index onward, because a tool
// row mutates when its result arrives). Rows only ever append or rewrite the
// tail, so the list is rebuilt splices, never re-rendered wholesale.
//
// Above the ledger sits a three-lane minimap (input / model / tools) like
// cc-haha's trajectory view: spans are bucketed so the DOM stays bounded,
// failures keep full-height red marks, and a click jumps to the row. A toggle
// widens slow calls by duration instead of giving every row equal width.
// Task subagent transcripts stack on top of the session source with a Back
// entry, mirroring cc-haha's agent drill-down.

import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import diff from "highlight.js/lib/languages/diff";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("javascript", typescript);
hljs.registerLanguage("json", json);
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("shell", bash);
hljs.registerLanguage("python", python);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("html", xml);
hljs.registerLanguage("yaml", yaml);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("diff", diff);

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

interface SubagentRun {
  id: string;
  file: string;
  ts?: string;
  title: string;
  size: number;
  mtime: number;
}

type InMsg =
  | {
      type: "sessions";
      list: SessionSummary[];
      currentId: string | null;
      dir: string;
      depth: number;
      parentLabel: string | null;
    }
  | { type: "reset"; rows: LedgerRow[]; totals: Totals; truncated: boolean; totalRows: number; label: string; note?: string }
  | { type: "delta"; from: number; rows: LedgerRow[]; totals: Totals }
  | { type: "subagents"; list: SubagentRun[] }
  | { type: "detail"; byteStart: number; byteEnd: number; detail: RowDetail }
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
let sourceDepth = 1;
let parentLabel: string | null = null;
let subagents: SubagentRun[] = [];
let hideTools = false;
let durationMode = false;
let foldedAll = false;
let query = "";
/** Selected row's byte range, so a late detail reply can find its pane. */
let selected: { byteStart: number; byteEnd: number } | null = null;

function emptyTotals(): Totals {
  return { calls: 0, turns: 0, tools: 0, toolErrors: 0, compactions: 0, inTokens: 0, outTokens: 0 };
}

// ---- shell -----------------------------------------------------------------

const bar = document.createElement("header");
bar.className = "bar";

const backBtn = mkBtn("←", "Back", "Back to the parent transcript");
backBtn.addEventListener("click", () => {
  vsCode.postMessage({ type: "back" });
});
backBtn.style.display = "none";

const sessionSelect = document.createElement("select");
sessionSelect.className = "sessions";
sessionSelect.title = "Session";
sessionSelect.addEventListener("change", () => {
  selected = null;
  vsCode.postMessage({ type: "pick", id: sessionSelect.value });
});

const refreshBtn = mkBtn("⟳", "Reload", "Reload the session list and the transcript");
refreshBtn.addEventListener("click", () => {
  selected = null;
  vsCode.postMessage({ type: "refresh" });
});

const hideToolsToggle = document.createElement("label");
hideToolsToggle.className = "toggle";
hideToolsToggle.title = "Hide the tool call rows";
const hideToolsBox = document.createElement("input");
hideToolsBox.type = "checkbox";
hideToolsBox.addEventListener("change", () => {
  hideTools = hideToolsBox.checked;
  app.classList.toggle("hide-tools", hideTools);
});
const hideToolsLabel = document.createElement("span");
hideToolsLabel.className = "btn-label";
hideToolsLabel.textContent = "Tools";
hideToolsToggle.append(hideToolsBox, hideToolsLabel);

const durBtn = mkBtn("⏱", "Duration", "Size minimap spans by call duration");
durBtn.setAttribute("aria-pressed", "false");
durBtn.addEventListener("click", () => {
  durationMode = !durationMode;
  durBtn.setAttribute("aria-pressed", String(durationMode));
  renderAll();
});

const foldBtn = mkBtn("⊟", "Fold all", "Fold every turn");
foldBtn.addEventListener("click", () => {
  foldedAll = !foldedAll;
  setBtnLabel(foldBtn, foldedAll ? "⊞" : "⊟", foldedAll ? "Unfold all" : "Fold all");
  foldBtn.title = foldedAll ? "Unfold every turn" : "Fold every turn";
  for (const n of nodes) {
    if (n.i === undefined) setFold(n.el, foldedAll);
  }
});

const searchWrap = document.createElement("div");
searchWrap.className = "searchwrap";
const search = document.createElement("input");
search.className = "search";
search.placeholder = "Filter…";
search.type = "search";
search.title = "Filter rows; Enter jumps to the next match";
const searchCount = document.createElement("span");
searchCount.className = "search-count";
searchWrap.append(search, searchCount);
search.addEventListener("input", () => {
  query = search.value.trim().toLowerCase();
  applyFilter();
});
search.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter") {
    ev.preventDefault();
    nextMatch(ev.shiftKey ? -1 : 1);
  }
});

bar.append(backBtn, sessionSelect, refreshBtn, hideToolsToggle, durBtn, foldBtn, searchWrap);

/** A toolbar button: a glyph plus a text label (the label hides when narrow). */
function mkBtn(glyph: string, label: string, title: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.className = "btn";
  b.title = title;
  const g = document.createElement("span");
  g.className = "btn-glyph";
  g.textContent = glyph;
  const t = document.createElement("span");
  t.className = "btn-label";
  t.textContent = label;
  b.append(g, t);
  return b;
}

function setBtnLabel(b: HTMLButtonElement, glyph: string, label: string): void {
  (b.querySelector(".btn-glyph") as HTMLElement).textContent = glyph;
  (b.querySelector(".btn-label") as HTMLElement).textContent = label;
}

/** A text-only button (tabs, close) with a tooltip. */
function mkTextBtn(text: string, title: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.className = "btn";
  b.textContent = text;
  b.title = title;
  return b;
}

// ---- list shell (declared before the minimap: its scroll listener and the
// viewport band both read it) ------------------------------------------------

const main = document.createElement("div");
main.className = "main";
const list = document.createElement("div");
list.className = "list";
main.append(list);

// ---- minimap ---------------------------------------------------------------

const minimap = document.createElement("div");
minimap.className = "minimap";
const LANES: Array<{ label: string; kinds: LedgerRow["kind"][] }> = [
  { label: "Input", kinds: ["user", "context", "compact"] },
  { label: "Model", kinds: ["assistant"] },
  { label: "Tools", kinds: ["tool"] },
];
// Labels live in their own column so the viewport band can overlay just the
// lane tracks.
const minimapLabels = document.createElement("div");
minimapLabels.className = "minimap-labels";
const minimapLanes = document.createElement("div");
minimapLanes.className = "minimap-lanes";
const laneEls = LANES.map((l) => {
  const label = document.createElement("span");
  label.className = "lane-label";
  label.textContent = l.label;
  minimapLabels.append(label);
  const lane = document.createElement("div");
  lane.className = "lane";
  minimapLanes.append(lane);
  return lane;
});
const band = document.createElement("div");
band.className = "band";
minimapLanes.append(band);
minimap.append(minimapLabels, minimapLanes);
minimapLanes.addEventListener("click", (ev) => jumpToMinimapX(ev as MouseEvent));

/** Per-row x position (fraction) under the current mode, for clicks and jumps. */
let rowX: number[] = [];
/** Rendered spans with the row range they cover, for hover highlighting. */
let spanRanges: Array<{ el: HTMLElement; i0: number; i1: number }> = [];

function buildMinimap(): void {
  for (const lane of laneEls) lane.replaceChildren();
  spanRanges = [];
  rowX = [];
  if (!rows.length) return;
  // Index mode gives every row equal width; duration mode sizes spans by the
  // call duration (stream time for responses, call-to-result for tools), with
  // a floor so zero-duration rows stay visible.
  let weights = rows.map((r) => (r.durMs !== undefined && r.durMs >= 0 ? r.durMs : 0));
  const durationTotal = weights.reduce((a, b) => a + b, 0);
  if (durationMode && durationTotal > 0) {
    const floor = (durationTotal / rows.length) * 0.15;
    weights = weights.map((w) => Math.max(w, floor));
  } else {
    weights = rows.map(() => 1);
  }
  const total = weights.reduce((a, b) => a + b, 0);
  let acc = 0;
  for (let i = 0; i < rows.length; i++) {
    rowX.push(acc / total);
    acc += weights[i];
  }
  rowX.push(1);
  const spans: Array<{ lane: number; x0: number; x1: number; error: boolean; i0: number; i1: number }> = [];
  const MERGE_GAP = 0.002;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const lane = LANES.findIndex((l) => l.kinds.includes(r.kind));
    if (lane < 0) continue;
    const x0 = rowX[i];
    const x1 = Math.max(rowX[i + 1], x0 + 0.0015);
    const last = spans[spans.length - 1];
    if (last && last.lane === lane && !last.error && !r.error && x0 - last.x1 < MERGE_GAP) {
      last.x1 = Math.max(last.x1, x1);
      last.i1 = i;
    } else {
      spans.push({ lane, x0, x1, error: r.error === true, i0: i, i1: i });
    }
  }
  for (const s of spans) {
    const el = document.createElement("span");
    el.className = `span lane-${s.lane}${s.error ? " span-error" : ""}`;
    el.style.left = `${(s.x0 * 100).toFixed(3)}%`;
    el.style.width = `${Math.max(0.15, (s.x1 - s.x0) * 100).toFixed(3)}%`;
    laneEls[s.lane].append(el);
    spanRanges.push({ el, i0: s.i0, i1: s.i1 });
  }
  updateBand();
}

/** The row under a minimap x fraction (rowX is ascending). */
function rowAtFraction(frac: number): number {
  let lo = 0;
  let hi = rows.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (rowX[mid] <= frac) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function jumpToMinimapX(ev: MouseEvent): void {
  const rect = (ev.currentTarget as HTMLElement).getBoundingClientRect();
  if (!rect.width || !rowX.length) return;
  const frac = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
  const i = rowAtFraction(frac);
  const n = nodes.find((x) => x.i === i);
  if (n) {
    n.el.scrollIntoView({ block: "center" });
    selectRow(rows[i], n.el);
  }
}

// Hover: a tooltip naming the row under the cursor, plus a highlight on the
// spans that cover it. rAF-throttled like the viewport band.
const mmTip = document.createElement("div");
mmTip.className = "mm-tip";
mmTip.style.display = "none";
document.body.append(mmTip);
let mmQueued = false;
let mmEvent: MouseEvent | null = null;

function updateMinimapHover(): void {
  mmQueued = false;
  const ev = mmEvent;
  if (!ev) return;
  const lanesRect = minimapLanes.getBoundingClientRect();
  const frac = Math.min(1, Math.max(0, (ev.clientX - lanesRect.left) / lanesRect.width));
  const i = rowAtFraction(frac);
  const r = rows[i];
  if (!r) return;
  for (const s of spanRanges) s.el.classList.toggle("span-hi", i >= s.i0 && i <= s.i1);
  const time = fmtTime(r.ts);
  const label = r.kind === "tool" ? `${r.toolName ?? "tool"} ${r.text}` : r.text || r.kind;
  mmTip.textContent = `${time ? `${time} · ` : ""}${label}`;
  mmTip.style.display = "";
  const pad = 8;
  const w = mmTip.offsetWidth || 200;
  const x = Math.min(Math.max(pad, ev.clientX - w / 2), window.innerWidth - w - pad);
  const y = minimap.getBoundingClientRect().top - mmTip.offsetHeight - 6;
  mmTip.style.left = `${x}px`;
  mmTip.style.top = `${Math.max(2, y)}px`;
}

minimapLanes.addEventListener("mousemove", (ev) => {
  mmEvent = ev as MouseEvent;
  if (!mmQueued) {
    mmQueued = true;
    requestAnimationFrame(updateMinimapHover);
  }
});
minimapLanes.addEventListener("mouseleave", () => {
  mmEvent = null;
  mmTip.style.display = "none";
  for (const s of spanRanges) s.el.classList.remove("span-hi");
});

/** Viewport band over the lanes (index mode: pixel-linear = row-linear). */
let bandQueued = false;
function updateBand(): void {
  if (durationMode) {
    band.style.display = "none";
    return;
  }
  band.style.display = "";
  const visible = nodes.filter((n) => {
    const top = n.el.offsetTop;
    return top + n.el.offsetHeight > list.scrollTop && top < list.scrollTop + list.clientHeight;
  });
  const first = visible.find((n) => n.i !== undefined) ?? visible[0];
  const last = [...visible].reverse().find((n) => n.i !== undefined) ?? visible[visible.length - 1];
  if (!first || !last || !rows.length) {
    band.style.width = "0";
    return;
  }
  const i0 = first.i !== undefined ? first.i : 0;
  const i1 = last.i !== undefined ? last.i + 1 : rows.length;
  const x0 = rowX.length ? rowX[Math.min(i0, rows.length - 1)] : 0;
  const x1 = rowX.length ? rowX[Math.min(i1, rows.length)] : 1;
  band.style.left = `${(x0 * 100).toFixed(3)}%`;
  band.style.width = `${Math.max(0.5, (x1 - x0) * 100).toFixed(3)}%`;
}

list.addEventListener("scroll", () => {
  if (bandQueued) return;
  bandQueued = true;
  requestAnimationFrame(() => {
    bandQueued = false;
    updateBand();
  });
});

// ---- stats -----------------------------------------------------------------

const stats = document.createElement("div");
stats.className = "stats";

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
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return `${m}m${s ? `${s}s` : ""}`;
}

function renderStats(): void {
  const bits = [
    `${totals.turns} turn${totals.turns === 1 ? "" : "s"}`,
    `${totals.calls} response${totals.calls === 1 ? "" : "s"}`,
    `in ${fmtTokens(totals.inTokens)} · out ${fmtTokens(totals.outTokens)}`,
    `${totals.tools} tool call${totals.tools === 1 ? "" : "s"}${totals.toolErrors ? ` · ${totals.toolErrors} failed` : ""}`,
  ];
  if (totals.compactions) bits.push(`${totals.compactions} compaction${totals.compactions === 1 ? "" : "s"}`);
  const label = document.createElement("span");
  label.textContent = bits.join(" · ");
  const range = document.createElement("span");
  range.className = "stats-range";
  range.textContent = totals.startTs ? `${fmtTime(totals.startTs)}–${fmtTime(totals.endTs)}` : "";
  stats.replaceChildren(label, range);
  if (truncated) {
    const note = document.createElement("span");
    note.className = "stats-truncated";
    note.textContent = `showing the newest ${rows.length} of ${totalRows} rows`;
    stats.append(note);
  }
}

/** One pass over rows updating every turn header's aggregate line. */
function renderTurnStats(): void {
  const agg = new Map<number, { calls: number; inTok: number; outTok: number; tools: number; errors: number; first?: string; last?: string }>();
  for (const r of rows) {
    let a = agg.get(r.turn);
    if (!a) {
      a = { calls: 0, inTok: 0, outTok: 0, tools: 0, errors: 0 };
      agg.set(r.turn, a);
    }
    if (r.kind === "assistant") {
      a.calls++;
      a.inTok += r.inTok ?? 0;
      a.outTok += r.outTok ?? 0;
    } else if (r.kind === "tool") {
      a.tools++;
      if (r.error) a.errors++;
    }
    if (r.ts) {
      if (!a.first) a.first = r.ts;
      a.last = r.ts;
    }
  }
  for (const n of nodes) {
    if (n.i !== undefined) continue;
    const el = n.el.querySelector(".turn-stats");
    if (!el) continue;
    const a = agg.get(n.turn ?? -1);
    if (!a || (!a.calls && !a.tools)) {
      el.textContent = "";
      continue;
    }
    const bits = [`${a.calls} call${a.calls === 1 ? "" : "s"}`, `in ${fmtTokens(a.inTok)} · out ${fmtTokens(a.outTok)}`];
    if (a.tools) bits.push(`${a.tools} tool${a.tools === 1 ? "" : "s"}${a.errors ? ` · ${a.errors} failed` : ""}`);
    const span = a.first && a.last ? Date.parse(a.last) - Date.parse(a.first) : NaN;
    if (Number.isFinite(span) && span > 0) bits.push(fmtDur(span));
    el.textContent = bits.join(" · ");
  }
}

// ---- ledger rendering ------------------------------------------------------

interface ListNode {
  el: HTMLElement;
  /** Row index for rows; undefined for turn headers. */
  i?: number;
  turn?: number;
}

const nodes: ListNode[] = [];
let lastTurn = 0;

app.replaceChildren(bar, minimap, stats, main);

function chip(kind: LedgerRow["kind"]): HTMLElement {
  const el = document.createElement("span");
  el.className = `chip kind-${kind}`;
  el.textContent = kind === "assistant" ? "ASSISTANT" : kind === "context" ? "CONTEXT" : kind.toUpperCase();
  return el;
}

function setFold(header: HTMLElement, fold: boolean): void {
  header.classList.toggle("collapsed", fold);
  let s = header.nextElementSibling;
  while (s && !s.classList.contains("turn")) {
    if (s.classList.contains("row")) s.classList.toggle("folded", fold);
    s = s.nextElementSibling;
  }
}

function makeTurnHeader(turn: number, ts?: string): HTMLElement {
  const el = document.createElement("div");
  el.className = "turn";
  const label = document.createElement("span");
  label.className = "turn-label";
  label.textContent = turn > 0 ? `Turn ${turn}` : "Before first prompt";
  const foldMark = document.createElement("span");
  foldMark.className = "turn-fold";
  foldMark.textContent = "▾";
  const statsEl = document.createElement("span");
  statsEl.className = "turn-stats";
  const time = document.createElement("span");
  time.className = "turn-time";
  time.textContent = ts ? fmtTime(ts) : "";
  el.append(label, foldMark, statsEl, time);
  el.title = "Click to fold or unfold this turn";
  // CSS sibling selectors cannot stop at the next header, so folding walks
  // the rows of this turn explicitly and stops at the next one.
  el.addEventListener("click", () => setFold(el, !el.classList.contains("collapsed")));
  return el;
}

/** Row text with query matches highlighted; plain text node when no query. */
function rowTextEl(r: LedgerRow): HTMLElement {
  const el = document.createElement("span");
  el.className = "row-text";
  const label =
    r.kind === "assistant" && r.toolCallsOnly ? "(tool calls only)" : r.kind === "tool" ? r.text || r.toolName || "tool" : r.text || "—";
  if (!query) {
    el.textContent = label;
  } else {
    const hay = label.toLowerCase();
    let at = hay.indexOf(query);
    if (at < 0) {
      el.textContent = label;
    } else {
      let pos = 0;
      while (at >= 0) {
        if (at > pos) el.append(label.slice(pos, at));
        const mark = document.createElement("mark");
        mark.textContent = label.slice(at, at + query.length);
        el.append(mark);
        pos = at + query.length;
        at = hay.indexOf(query, pos);
      }
      if (pos < label.length) el.append(label.slice(pos));
    }
  }
  el.title = label;
  return el;
}

function makeRow(r: LedgerRow, i: number): HTMLElement {
  const el = document.createElement("div");
  el.className = "row";
  el.dataset.kind = r.kind;
  el.dataset.i = String(i);
  el.append(chip(r.kind), rowTextEl(r));
  const meta = document.createElement("span");
  meta.className = "row-meta";
  const bits: string[] = [];
  if (r.kind === "tool" && r.result) bits.push(r.running ? "…" : r.error ? `✗ ${r.result}` : `→ ${r.result}`);
  if (r.kind === "assistant" && r.model) bits.push(r.model);
  meta.textContent = bits.join("  ");
  const tok = document.createElement("span");
  tok.className = "row-tok";
  tok.textContent = r.kind === "assistant" && (r.inTok || r.outTok) ? `↑${fmtTokens(r.inTok ?? 0)} ↓${fmtTokens(r.outTok ?? 0)}` : "";
  const dur = document.createElement("span");
  dur.className = "row-dur";
  dur.textContent = fmtDur(r.durMs);
  const time = document.createElement("span");
  time.className = "row-time";
  time.textContent = fmtTime(r.ts);
  el.append(meta, tok, dur, time);
  if (r.error) el.classList.add("errored");
  if (r.running) el.classList.add("running");
  el.addEventListener("click", () => selectRow(r, el));
  return el;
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
  renderTurnStats();
  buildMinimap();
  if (foldedAll) {
    for (const n of nodes) {
      if (n.i === undefined) setFold(n.el, true);
    }
  }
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
  renderTurnStats();
  buildMinimap();
  if (pinned) list.scrollTop = list.scrollHeight;
}

function nearBottom(): boolean {
  return list.scrollHeight - list.scrollTop - list.clientHeight < 60;
}

function rowSearchText(r: LedgerRow): string {
  return `${r.text} ${r.result ?? ""} ${r.toolName ?? ""}`.toLowerCase();
}

function applyFilter(): void {
  let shown = 0;
  for (const n of nodes) {
    if (n.i === undefined) continue;
    const r = rows[n.i];
    const hit = !query || rowSearchText(r).includes(query);
    n.el.classList.toggle("filtered", !hit);
    if (hit) shown++;
    // Rebuild the row text so <mark> highlights follow the current query.
    const text = n.el.querySelector(".row-text");
    if (text) text.replaceWith(rowTextEl(r));
  }
  searchCount.textContent = query ? `${shown}/${rows.length}` : "";
}

/** Jump to the next (or previous) row matching the query, cycling. */
function nextMatch(dir: number): void {
  if (!query) return;
  const visible = nodes.filter((n) => n.i !== undefined && !n.el.classList.contains("filtered"));
  if (!visible.length) return;
  const at = visible.findIndex((n) => n.el.classList.contains("selected"));
  const next = visible[(at + dir + visible.length * 2) % visible.length];
  const i = next.i as number;
  next.el.scrollIntoView({ block: "center" });
  selectRow(rows[i], next.el);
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
  buildMinimap();
}

// ---- detail pane -----------------------------------------------------------
// Tabs follow cc-haha's trajectory: Overview always, then Preview (text rows),
// Input/Result (tool rows) and Raw, with a meta table up top.

interface RowDetail {
  model?: string;
  stopReason?: string;
  preview?: string;
  thinking?: string;
  toolUses?: Array<{ id: string; name: string }>;
  toolInput?: string;
  toolResult?: string;
  truncated: boolean;
  raw: string;
}

type DetailTab = "overview" | "preview" | "input" | "result" | "raw";

function tabsFor(r: LedgerRow): DetailTab[] {
  switch (r.kind) {
    case "tool":
      return ["overview", "input", "result", "raw"];
    case "assistant":
      return ["overview", "preview", "raw"];
    case "compact":
      return ["overview", "raw"];
    default:
      return ["overview", "preview", "raw"];
  }
}

const TAB_LABELS: Record<DetailTab, string> = {
  overview: "Overview",
  preview: "Preview",
  input: "Input",
  result: "Result",
  raw: "Raw",
};

const detail = document.createElement("div");
detail.className = "detail";
const detailHead = document.createElement("div");
detailHead.className = "detail-head";
const detailChip = document.createElement("span");
detailChip.className = "chip";
const detailSub = document.createElement("span");
detailSub.className = "detail-title";
const tabsEl = document.createElement("div");
tabsEl.className = "detail-tabs";
const detailClose = mkTextBtn("✕", "Close the detail pane (Esc)");
detailClose.addEventListener("click", closeDetail);
detailHead.append(detailChip, detailSub, tabsEl, detailClose);
const detailBody = document.createElement("div");
detailBody.className = "detail-body";
detail.append(detailHead, detailBody);
list.after(detail);

// Drag the pane's left edge to resize (side-by-side mode only; the drawer
// covers the list). Double-click resets. The width survives reloads via the
// webview state store.
const savedState = vsCode.getState() as { detailWidth?: number } | undefined;
let detailWidth = Math.min(Math.max(savedState?.detailWidth ?? 420, 260), 640);
const resize = document.createElement("div");
resize.className = "rsz";
resize.title = "Drag to resize; double-click resets";
resize.setAttribute("role", "separator");
resize.setAttribute("aria-orientation", "vertical");
detail.append(resize);
function applyDetailWidth(): void {
  detail.style.setProperty("--detail-w", `${detailWidth}px`);
}
applyDetailWidth();
resize.addEventListener("pointerdown", (ev) => {
  ev.preventDefault();
  resize.setPointerCapture(ev.pointerId);
  const startX = ev.clientX;
  const startW = detailWidth;
  const onMove = (mv: PointerEvent) => {
    detailWidth = Math.min(Math.max(startW + startX - mv.clientX, 260), 900);
    applyDetailWidth();
  };
  const onUp = () => {
    resize.removeEventListener("pointermove", onMove);
    resize.removeEventListener("pointerup", onUp);
    vsCode.setState({ detailWidth });
  };
  resize.addEventListener("pointermove", onMove);
  resize.addEventListener("pointerup", onUp);
});
resize.addEventListener("dblclick", () => {
  detailWidth = 420;
  applyDetailWidth();
  vsCode.setState({ detailWidth });
});

let currentRow: LedgerRow | null = null;
let currentDetail: RowDetail | null = null;
let detailLoading = false;
let preferredTab: DetailTab = "overview";

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function detailSection(title: string, body: HTMLElement, cap?: number): HTMLElement {
  const s = el("div", "detail-section");
  s.append(el("div", "section-title", title));
  if (cap !== undefined && body.textContent && body.textContent.length > cap) {
    body.textContent = body.textContent.slice(0, cap) + "…";
  }
  s.append(body);
  return s;
}

function metaRow(label: string, value: HTMLElement | string): HTMLElement {
  const row = el("div", "meta-row");
  row.append(el("span", "meta-label", label));
  const v = value instanceof HTMLElement ? value : el("span", "meta-value", value);
  v.classList.add("meta-value");
  row.append(v);
  return row;
}

function metaList(items: HTMLElement[]): HTMLElement {
  const box = el("div", "meta-list");
  for (const i of items) box.append(i);
  return box;
}

function emptyNote(text: string): HTMLElement {
  return el("div", "detail-empty", text);
}

// ---- markdown ----------------------------------------------------------------

// A small, safe markdown renderer for previews: fenced code via highlight.js,
// headings, lists, quotes, and a conservative inline pass (code, bold, italics,
// links). Text always lands as text nodes — nothing is ever assigned to
// innerHTML — so transcript content cannot inject markup. Links open through
// the host (vscode.env.openExternal), never from inside the webview.

const MD_INLINE_RE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;

function mdInline(target: HTMLElement, text: string): void {
  let pos = 0;
  for (const m of text.matchAll(MD_INLINE_RE)) {
    const at = m.index ?? 0;
    if (at > pos) target.append(text.slice(pos, at));
    const tok = m[0];
    if (tok.startsWith("`")) {
      const c = el("code", "md-code", tok.slice(1, -1));
      target.append(c);
    } else if (tok.startsWith("**")) {
      target.append(el("strong", undefined, tok.slice(2, -2)));
    } else if (tok.startsWith("*")) {
      target.append(el("em", undefined, tok.slice(1, -1)));
    } else {
      const label = tok.slice(1, tok.indexOf("]"));
      const href = tok.slice(tok.indexOf("](") + 2, -1);
      const a = el("a", "md-link", label);
      a.title = href;
      a.addEventListener("click", (ev) => {
        ev.preventDefault();
        vsCode.postMessage({ type: "openUrl", url: href });
      });
      target.append(a);
    }
    pos = at + tok.length;
  }
  if (pos < text.length) target.append(text.slice(pos));
}

function mdInlineLine(par: HTMLElement, text: string): void {
  mdInline(par, text);
}

function mdBlock(out: HTMLElement, lines: string[]): void {
  const first = lines[0] ?? "";
  const heading = /^(#{1,4})\s+(.*)$/.exec(first);
  if (heading) {
    out.append(el(`h${heading[1].length}`, `md-h md-h${heading[1].length}`, heading[2]));
    if (lines.length > 1) mdBlock(out, lines.slice(1));
    return;
  }
  // Paragraphs interleave with list runs, so walk the lines: consecutive
  // bullets/numbers become lists, everything else accumulates into one
  // paragraph.
  const BULLET = /^\s*[-*]\s+/;
  const NUMBERED = /^\s*\d+[.)]\s+/;
  let textRun: string[] = [];
  const flushText = (): void => {
    if (!textRun.length) return;
    const p = el("p", "md-p");
    textRun.forEach((l, i) => {
      if (i) p.append(document.createTextNode(" "));
      mdInlineLine(p, l);
    });
    out.append(p);
    textRun = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (BULLET.test(line)) {
      flushText();
      const ul = el("ul", "md-ul");
      while (i < lines.length && BULLET.test(lines[i])) {
        const li = el("li", "md-li");
        mdInlineLine(li, lines[i].replace(BULLET, ""));
        ul.append(li);
        i++;
      }
      out.append(ul);
      i--;
      continue;
    }
    if (NUMBERED.test(line)) {
      flushText();
      const ol = el("ol", "md-ol");
      while (i < lines.length && NUMBERED.test(lines[i])) {
        const li = el("li", "md-li");
        mdInlineLine(li, lines[i].replace(NUMBERED, ""));
        ol.append(li);
        i++;
      }
      out.append(ol);
      i--;
      continue;
    }
    if (line.startsWith(">")) {
      flushText();
      const q = el("blockquote", "md-quote");
      mdInlineLine(q, line.replace(/^>\s?/, ""));
      out.append(q);
      continue;
    }
    textRun.push(line);
  }
  flushText();
}

function renderMarkdown(src: string): HTMLElement {
  const out = el("div", "md");
  const segments = src.split(/```/);
  // Even segments are prose; odd ones are fenced code (first line = language).
  segments.forEach((seg, i) => {
    if (i % 2 === 1) {
      const nl = seg.indexOf("\n");
      const lang = (nl >= 0 ? seg.slice(0, nl) : "").trim().toLowerCase();
      const code = nl >= 0 ? seg.slice(nl + 1) : seg;
      const pre = el("pre", "detail-pre md-pre");
      const codeEl = document.createElement("code");
      try {
        codeEl.innerHTML = hljs.highlight(code.replace(/\n$/, ""), { language: lang || "plaintext" }).value;
      } catch {
        codeEl.textContent = code.replace(/\n$/, "");
      }
      pre.append(codeEl);
      out.append(pre);
      return;
    }
    let para: string[] = [];
    for (const line of seg.split("\n")) {
      if (!line.trim()) {
        if (para.length) {
          mdBlock(out, para);
          para = [];
        }
        continue;
      }
      para.push(line);
    }
    if (para.length) mdBlock(out, para);
  });
  return out;
}

/** Subagent runs plausibly spawned by one tool call, newest first. */
function subagentsForCall(r: LedgerRow): SubagentRun[] {
  if (!r.ts) return [];
  const ms = Date.parse(r.ts);
  if (!Number.isFinite(ms)) return [];
  const from = ms - 5000;
  const to = ms + 15 * 60_000;
  return subagents
    .filter((s) => {
      if (s.ts === undefined) return false;
      const t = Date.parse(s.ts);
      return Number.isFinite(t) && t >= from && t <= to;
    })
    .sort((a, b) => Date.parse(b.ts ?? "") - Date.parse(a.ts ?? ""));
}

function renderTabs(): void {
  if (!currentRow) return;
  const tabs = tabsFor(currentRow);
  const tab = tabs.includes(preferredTab) ? preferredTab : tabs[0];
  tabsEl.replaceChildren();
  for (const t of tabs) {
    const b = mkTextBtn(TAB_LABELS[t], TAB_LABELS[t]);
    b.classList.add("seg");
    if (t === tab) b.classList.add("on");
    b.addEventListener("click", () => {
      preferredTab = t;
      renderTabs();
      renderDetailBody();
    });
    tabsEl.append(b);
  }
}

/** Build the whole detail body for the current tab. */
function renderDetailBody(): void {
  const r = currentRow;
  if (!r) return;
  const tabs = tabsFor(r);
  const tab = tabs.includes(preferredTab) ? preferredTab : tabs[0];
  detailBody.replaceChildren();
  if (detailLoading) {
    detailBody.append(el("div", "detail-empty", "Loading…"));
    return;
  }
  const d = currentDetail ?? { truncated: false, raw: "" };

  if (tab === "raw") {
    if (d.truncated) detailBody.append(el("div", "detail-notice", "This record was truncated; the body below is capped."));
    const pre = el("pre", "detail-pre detail-raw", d.raw || "(no record)");
    detailBody.append(pre);
    return;
  }

  if (tab === "overview") {
    const items: HTMLElement[] = [];
    if (r.ts) {
      const t = el("span", "meta-value", fmtTime(r.ts));
      t.title = r.ts;
      items.push(metaRow("Time", t));
    }
    items.push(metaRow("Turn", r.turn > 0 ? `Turn ${r.turn}` : "Before first prompt"));
    if (r.kind === "tool") {
      const status = r.running
        ? el("span", "meta-value running-note", "Running…")
        : r.error
          ? el("span", "meta-value error-note", "Failed")
          : el("span", "meta-value", r.result || d.toolResult ? "Done" : "No result");
      items.push(metaRow("Status", status));
      if (r.toolName) items.push(metaRow("Tool", el("span", "mono", r.toolName)));
    }
    if (r.kind === "assistant" && d.model) items.push(metaRow("Model", el("span", "mono", d.model)));
    if (r.kind === "assistant" && d.stopReason) items.push(metaRow("Stop reason", el("span", "mono", d.stopReason)));
    if (r.kind === "assistant" && (r.inTok || r.outTok)) {
      items.push(metaRow("Tokens", `in ${fmtTokens(r.inTok ?? 0)} · out ${fmtTokens(r.outTok ?? 0)}`));
    }
    const dur = fmtDur(r.durMs);
    if (dur) items.push(metaRow("Duration", r.kind === "assistant" ? `≈ ${dur}` : dur));
    detailBody.append(metaList(items));

    if (r.kind === "tool") {
      if (d.toolInput !== undefined) {
        detailBody.append(detailSection("Input", el("pre", "detail-pre", d.toolInput), 24 * 120));
      }
      if (d.toolResult !== undefined) {
        detailBody.append(detailSection("Result", el("pre", "detail-pre", d.toolResult || "(empty result)"), 4000));
      }
      // Task calls may have spawned subagent transcripts; offer the drill-in.
      const runs = subagentsForCall(r);
      if (runs.length) {
        const sec = detailSection(`Subagent runs (${runs.length})`, el("div", "tool-chips"));
        const chips = sec.querySelector(".tool-chips") as HTMLElement;
        for (const run of runs) {
          const b = mkTextBtn(run.title || `subagent ${run.id.slice(0, 8)}`, `Open this subagent's trajectory`);
          b.classList.add("tool-chip", "subagent-chip");
          b.addEventListener("click", () => {
            vsCode.postMessage({ type: "openSubagent", file: run.file, label: `subagent ${run.id.slice(0, 8)}` });
          });
          chips.append(b);
        }
        detailBody.append(sec);
      }
    } else if (d.preview) {
      const md = renderMarkdown(d.preview);
      if (md.textContent && md.textContent.length > 4000) {
        detailBody.append(detailSection("Preview", renderMarkdown(d.preview.slice(0, 4000) + "…")));
      } else {
        detailBody.append(detailSection("Preview", md));
      }
    } else if (r.kind === "assistant" && r.toolCallsOnly) {
      detailBody.append(emptyNote("This response only issued tool calls — see the tool rows below."));
    }
    if (r.kind === "user" || r.kind === "assistant" || r.kind === "tool") {
      const reveal = mkTextBtn("Reveal in chat", "Bring the Claude Code panel to the front");
      reveal.classList.add("reveal-btn");
      reveal.addEventListener("click", () => vsCode.postMessage({ type: "reveal" }));
      detailBody.append(reveal);
    }
    if (d.truncated) detailBody.append(el("div", "detail-notice", "Oversized record: some bodies were truncated."));
    return;
  }

  if (tab === "input") {
    if (d.toolInput === undefined) {
      detailBody.append(emptyNote("Arguments were not loaded for this call."));
    } else {
      detailBody.append(el("pre", "detail-pre", d.toolInput));
    }
    return;
  }

  if (tab === "result") {
    if (r.running) {
      detailBody.append(emptyNote("Still running — the result has not arrived yet."));
    } else if (d.toolResult !== undefined) {
      detailBody.append(el("pre", "detail-pre", d.toolResult || "(empty result)"));
    } else {
      detailBody.append(emptyNote("No result was recorded for this call."));
    }
    return;
  }

  // preview: thinking (folded) above the response text; tool chips jump to
  // the tool rows that came out of this same record.
  if (r.kind === "assistant" && d.thinking) {
    const box = el("details", "thinking-box");
    box.open = !d.preview;
    box.append(el("summary", "thinking-summary", "Thinking"));
    box.append(renderMarkdown(d.thinking));
    detailBody.append(box);
  }
  if (d.preview) {
    detailBody.append(renderMarkdown(d.preview.length > 4000 ? d.preview.slice(0, 4000) + "…" : d.preview));
  } else if (r.kind !== "assistant" || !d.thinking) {
    detailBody.append(emptyNote("Nothing to show."));
  }
  if (r.kind === "assistant" && d.toolUses?.length) {
    const sec = detailSection(`Tool calls (${d.toolUses.length})`, el("div", "tool-chips"));
    const chips = sec.querySelector(".tool-chips") as HTMLElement;
    // Tool rows of this response share the record's byte range.
    const toolRows = rows.filter((x) => x.kind === "tool" && x.byteStart === r.byteStart);
    d.toolUses.forEach((u, k) => {
      const chipBtn = mkTextBtn(u.name, `Jump to the ${u.name} call`);
      chipBtn.classList.add("tool-chip");
      chipBtn.addEventListener("click", () => {
        const target = toolRows[k] ?? toolRows[toolRows.length - 1];
        const n = target ? nodes.find((x) => x.i === rows.indexOf(target)) : undefined;
        if (n && target) {
          n.el.scrollIntoView({ block: "center" });
          selectRow(target, n.el);
        }
      });
      chips.append(chipBtn);
    });
    detailBody.append(sec);
  }
}

function renderDetailHeader(): void {
  const r = currentRow;
  if (!r) return;
  detailChip.className = `chip kind-${r.kind}`;
  detailChip.textContent = r.kind === "assistant" ? "ASSISTANT" : r.kind === "context" ? "CONTEXT" : r.kind.toUpperCase();
  const bits = [r.turn > 0 ? `Turn ${r.turn}` : "Before first prompt"];
  if (r.kind === "tool" && r.toolName) bits.push(r.toolName);
  if (r.running) bits.push("running");
  detailSub.textContent = bits.join(" · ");
  detailSub.title = r.ts ?? "";
}

function selectRow(r: LedgerRow, el_: HTMLElement): void {
  for (const n of list.querySelectorAll(".row.selected")) n.classList.remove("selected");
  el_.classList.add("selected");
  selected = { byteStart: r.byteStart, byteEnd: r.byteEnd };
  currentRow = r;
  currentDetail = null;
  detailLoading = true;
  detail.classList.add("open");
  renderDetailHeader();
  renderTabs();
  renderDetailBody();
  vsCode.postMessage({ type: "detail", byteStart: r.byteStart, byteEnd: r.byteEnd });
}

function closeDetail(): void {
  selected = null;
  currentRow = null;
  currentDetail = null;
  detail.classList.remove("open");
  for (const n of list.querySelectorAll(".row.selected")) n.classList.remove("selected");
}

// Esc closes the detail (or clears an active filter first).
window.addEventListener("keydown", (ev) => {
  if (ev.key !== "Escape") return;
  if (query) {
    query = "";
    search.value = "";
    applyFilter();
    return;
  }
  if (currentRow) closeDetail();
});

// ---- messages --------------------------------------------------------------

window.addEventListener("message", (ev: MessageEvent<InMsg>) => {
  const msg = ev.data;
  if (msg.type === "sessions") {
    sessions = msg.list;
    currentId = msg.currentId;
    dir = msg.dir;
    sourceDepth = msg.depth;
    parentLabel = msg.parentLabel;
    backBtn.style.display = sourceDepth > 1 ? "" : "none";
    backBtn.title = parentLabel ? `Back to ${parentLabel}` : "Back";
    sessionSelect.disabled = sessions.length === 0;
    renderSessions();
    if (!sessions.length) {
      emptyState("No Claude Code sessions found for this workspace", `Looked in ${dir}`);
    }
  } else if (msg.type === "subagents") {
    subagents = msg.list;
  } else if (msg.type === "reset") {
    rows.length = 0;
    rows.push(...msg.rows);
    totals = msg.totals;
    truncated = msg.truncated;
    totalRows = msg.totalRows;
    if (msg.note) {
      emptyState(msg.note);
    } else if (!msg.totalRows && !sessions.length) {
      emptyState("No Claude Code sessions found for this workspace", `Looked in ${dir}`);
    } else if (!msg.totalRows) {
      emptyState(
        msg.label ? `${msg.label} has no rows yet` : "This transcript has no rows yet",
        sourceDepth > 1 ? "" : "Send a prompt in the Claude Code panel; the ledger fills as the session runs.",
      );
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
    if (!currentRow || !selected) return;
    if (selected.byteStart !== msg.byteStart || selected.byteEnd !== msg.byteEnd) return;
    currentDetail = msg.detail;
    detailLoading = false;
    renderDetailBody();
  } else if (msg.type === "error") {
    emptyState("Could not read this session", msg.message);
  }
});

vsCode.postMessage({ type: "ready" });
