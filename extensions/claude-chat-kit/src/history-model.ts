import * as fs from "fs";
import * as os from "os";
import * as path from "path";

// Read-only view over a Claude Code session transcript. The chat view holds a
// capped window of it; this module answers "what is in this file" for the
// history panel, which has no cap to respect.

export interface Block {
  type: "text" | "thinking" | "tool";
  text?: string;
  name?: string;
  detail?: string;
  result?: string;
  error?: boolean;
}

export interface Turn {
  ts?: string;
  prompt?: string;
  blocks: Block[];
}

export interface Segment {
  index: number;
  startLine: number;
  endLine: number;
  startTs?: string;
  endTs?: string;
  prompts: number;
  tools: number;
  thoughts: number;
  rows: number;
}

export interface SessionInfo {
  id: string;
  file: string;
  mtime: number;
  size: number;
}

const RESULT_CAP = 600;
const THOUGHT_CAP = 2000;
const TEXT_CAP = 20000;

function claudeProjectsDir(): string {
  const cfg = process.env.CLAUDE_CONFIG_DIR;
  const base = cfg && cfg.trim() ? cfg.trim() : path.join(os.homedir(), ".claude");
  return path.join(base, "projects");
}

export function listSessions(limit: number): SessionInfo[] {
  const root = claudeProjectsDir();
  const out: SessionInfo[] = [];
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(root);
  } catch {
    return out;
  }
  for (const dir of dirs) {
    let names: string[] = [];
    try {
      names = fs.readdirSync(path.join(root, dir));
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith(".jsonl")) continue;
      const file = path.join(root, dir, name);
      let st: fs.Stats;
      try {
        st = fs.statSync(file);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      out.push({ id: name.slice(0, -6), file, mtime: st.mtimeMs, size: st.size });
    }
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out.slice(0, Math.max(1, limit || 20));
}

function isBoundary(o: any): boolean {
  return o && o.type === "system" && o.subtype === "compact_boundary";
}

function blocksOf(o: any): any[] {
  const c = o && o.message && o.message.content;
  return Array.isArray(c) ? c : [];
}

function textOf(blocks: any[]): string {
  let out = "";
  for (const b of blocks) {
    if (b && b.type === "text" && typeof b.text === "string") out += b.text;
  }
  return out;
}

function thinkingOf(blocks: any[]): string {
  let out = "";
  for (const b of blocks) {
    if (b && b.type === "thinking" && typeof b.thinking === "string") out += b.thinking;
  }
  return out;
}

function toolDetail(b: any): string {
  const input = b && b.input && typeof b.input === "object" ? b.input : {};
  for (const k of ["file_path", "notebook_path", "path", "command", "pattern", "url", "query", "prompt", "description"]) {
    const v = input[k];
    if (typeof v === "string" && v) return v;
  }
  try {
    return JSON.stringify(input);
  } catch {
    return "";
  }
}

function cut(s: string, n: number): string {
  return s.length > n ? s.slice(0, n) + "…" : s;
}

/** One pass: the compaction segments of a transcript, oldest first. */
export function scanSegments(file: string): Segment[] {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const lines = text.split("\n");
  const segs: Segment[] = [];
  let cur: Segment = { index: 0, startLine: 0, endLine: 0, prompts: 0, tools: 0, thoughts: 0, rows: 0 };
  const close = (endLine: number) => {
    cur.endLine = endLine;
    segs.push(cur);
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (isBoundary(o)) {
      close(i);
      cur = { index: segs.length, startLine: i + 1, endLine: i + 1, prompts: 0, tools: 0, thoughts: 0, rows: 0 };
      continue;
    }
    if (o.isSidechain || o.isCompactSummary || o.isMeta || o.isVisibleInTranscriptOnly) continue;
    const blocks = blocksOf(o);
    if (!blocks.length) continue;
    const human = o.type === "user" && o.origin && o.origin.kind === "human";
    const assistant = o.type === "assistant";
    if (!human && !assistant) continue;
    cur.rows++;
    if (human) cur.prompts++;
    const ts = typeof o.timestamp === "string" ? o.timestamp : undefined;
    if (ts) {
      if (!cur.startTs) cur.startTs = ts;
      cur.endTs = ts;
    }
    for (const b of blocks) {
      if (!b) continue;
      if (b.type === "thinking") cur.thoughts++;
      else if (b.type === "tool_use") cur.tools++;
    }
  }
  close(lines.length);
  return segs.filter((s) => s.rows > 0 || s.index === 0);
}

/** Second pass, bounded to one segment: its turns, ready to render. */
export function readSegment(file: string, seg: Segment): Turn[] {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const lines = text.split("\n");
  const turns: Turn[] = [];
  const byToolId = new Map<string, Block>();
  let cur: Turn | null = null;
  const end = Math.min(seg.endLine, lines.length);
  for (let i = seg.startLine; i < end; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o.isSidechain || o.isCompactSummary || o.isMeta || o.isVisibleInTranscriptOnly) continue;
    const blocks = blocksOf(o);
    if (!blocks.length) continue;
    const ts = typeof o.timestamp === "string" ? o.timestamp : undefined;
    if (o.type === "user" && blocks.some((b) => b && b.type === "tool_result")) {
      for (const b of blocks) {
        if (!b || b.type !== "tool_result") continue;
        const target = byToolId.get(String(b.tool_use_id || ""));
        if (!target) continue;
        const c = typeof b.content === "string" ? b.content : textOf(Array.isArray(b.content) ? b.content : []);
        target.result = cut(c || "", RESULT_CAP);
        target.error = b.is_error === true;
      }
      continue;
    }
    if (o.type === "user" && !(o.origin && o.origin.kind === "human")) continue;
    if (o.type === "user") {
      cur = { ts, prompt: textOf(blocks), blocks: [] };
      turns.push(cur);
      continue;
    }
    if (o.type !== "assistant") continue;
    if (!cur) {
      cur = { ts, blocks: [] };
      turns.push(cur);
    }
    const thinking = thinkingOf(blocks);
    if (thinking) cur.blocks.push({ type: "thinking", text: cut(thinking, THOUGHT_CAP) });
    const text2 = textOf(blocks);
    if (text2.trim()) cur.blocks.push({ type: "text", text: cut(text2, TEXT_CAP) });
    for (const b of blocks) {
      if (!b || b.type !== "tool_use") continue;
      const block: Block = { type: "tool", name: String(b.name || "tool"), detail: cut(toolDetail(b), 300) };
      cur.blocks.push(block);
      if (b.id) byToolId.set(String(b.id), block);
    }
  }
  return turns;
}

export interface Hit {
  segment: number;
  ts?: string;
  role: string;
  text: string;
}

/** Whole-file search. Newest first, capped, with the segment that holds it. */
export function findInSession(file: string, query: string, limit: number): { total: number; hits: Hit[] } {
  const q = String(query || "").trim().toLowerCase();
  const out = { total: 0, hits: [] as Hit[] };
  if (q.length < 2) return out;
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return out;
  }
  const segs = scanSegments(file);
  const lines = text.split("\n");
  const cap = limit > 0 ? Math.min(limit, 200) : 60;
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!line || line.indexOf('"type":"user"') < 0 && line.indexOf('"type":"assistant"') < 0) continue;
    let o: any;
    try {
      o = JSON.parse(line);
    } catch {
      continue;
    }
    if (o.isSidechain || o.isCompactSummary || o.isMeta || o.isVisibleInTranscriptOnly) continue;
    const blocks = blocksOf(o);
    let hay = textOf(blocks) + " " + thinkingOf(blocks);
    for (const b of blocks) if (b && b.type === "tool_use") hay += " " + String(b.name || "") + " " + toolDetail(b);
    const at = hay.toLowerCase().indexOf(q);
    if (at < 0) continue;
    out.total++;
    if (out.hits.length >= cap) continue;
    const seg = segs.find((s) => i >= s.startLine && i < s.endLine);
    out.hits.push({
      segment: seg ? seg.index : segs.length ? segs[segs.length - 1].index : 0,
      ts: typeof o.timestamp === "string" ? o.timestamp : undefined,
      role: o.type,
      text: cut(hay.slice(Math.max(0, at - 60), at + q.length + 90).replace(/\s+/g, " ").trim(), 220),
    });
  }
  return out;
}
