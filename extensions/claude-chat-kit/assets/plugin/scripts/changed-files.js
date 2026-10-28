#!/usr/bin/env node
// Changed-files card feed for Claude Code.
// Part of the `claude-chat-kit` Claude plugin (installed by the
// "Claude Chat Kit" VS Code extension).
//
// Gates (all must pass or the script exits silently):
//   1. CLAUDE_CODE_ENTRYPOINT=claude-vscode (official VS Code native UI only)
//   2. the managing VS Code extension is still installed (not .obsolete)
//   3. at least one of its extension-host processes is alive
//
// PostToolUse records edited files per session; Stop emits ONE compact v2
// payload as additionalContext, which the model echoes as a changed-files
// fence and the patched webview renders as a collapsible card.
//
// State writes are lock-serialised and atomic: parallel PostToolUse hooks
// (one assistant message can fan out several Write/Edit calls) must not lose
// entries or overwrite each other with a half-read JSON.
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

function claudeHome() {
  const cfg = process.env.CLAUDE_CONFIG_DIR;
  return cfg && cfg.trim() ? cfg : path.join(os.homedir(), '.claude');
}

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === 'EPERM';
  }
}

function liveExtensionHost(stateDir) {
  const file = path.join(stateDir, 'hosts.json');
  let hosts;
  try {
    hosts = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return false;
  }
  if (!Array.isArray(hosts)) return false;
  const alive = hosts.filter((h) => h && Number.isInteger(h.pid) && pidAlive(h.pid));
  if (alive.length !== hosts.length) {
    atomicWrite(file, JSON.stringify(alive));
  }
  return alive.length > 0;
}

// The heartbeat written by the VS Code extension is the authoritative signal.
// A folder-name scan cannot see the extension when VS Code runs with a custom
// --extensions-dir or over Remote-SSH, so it would mute the hooks exactly for
// the users whose bundle was patched successfully.
const STATE_DIR = path.join(claudeHome(), 'hooks', '.changed-files-state');
if (
  process.env.CLAUDE_CODE_ENTRYPOINT !== 'claude-vscode' ||
  !liveExtensionHost(STATE_DIR)
) {
  return;
}

const MAX_ENTRIES = 2000;
const STATE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CARD_LIMIT = 200;
const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

function readInput() {
  try {
    return JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
  } catch {
    return {};
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function atomicWrite(file, data) {
  const tmp = `${file}.tmp-${process.pid}-${(Math.random() * 1e6) | 0}`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

// Serialise concurrent hook processes for one session's state file.
// Returns undefined (event skipped) if the lock cannot be acquired.
function withLock(name, fn) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const lock = path.join(STATE_DIR, name + '.lock');
  const deadline = Date.now() + 5000;
  let acquired = false;
  while (!acquired) {
    try {
      const fd = fs.openSync(lock, 'wx');
      acquired = true;
      try { fs.writeSync(fd, String(process.pid)); } catch { /* */ }
      try { fs.closeSync(fd); } catch { /* */ }
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > 10000) {
          fs.unlinkSync(lock); // stale owner (crashed process)
          continue;
        }
      } catch { /* lock vanished: retry immediately */ }
      if (Date.now() >= deadline) return undefined;
      sleepSync(40 + Math.floor(Math.random() * 40));
    }
  }
  try {
    return fn();
  } finally {
    try { fs.unlinkSync(lock); } catch { /* */ }
  }
}

function statePath(sessionId) {
  const safe = String(sessionId || 'unknown').replace(makeSafeRegex(), '_');
  return path.join(STATE_DIR, safe + '.json');
}

function makeSafeRegex() {
  return /[^a-zA-Z0-9_.-]/g;
}

function loadState(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return { entries: [], reported: 0, fresh: true };
  }
  // An existing file that fails to parse means a torn/corrupt state. Resetting
  // here would wipe the session's record, so bail: caller skips this event.
  const s = JSON.parse(raw);
  if (!Array.isArray(s.entries) || !Number.isInteger(s.reported)) {
    throw new Error('malformed state');
  }
  return { entries: s.entries, reported: s.reported, fresh: false };
}

function saveState(file, state) {
  state.entries = state.entries.slice(-MAX_ENTRIES);
  state.reported = Math.min(state.reported, state.entries.length);
  atomicWrite(file, JSON.stringify(state));
}

function pruneOldState() {
  try {
    const now = Date.now();
    for (const name of fs.readdirSync(STATE_DIR)) {
      // capability.json is written by the page, not by a turn, so its mtime can
      // be days old while the window is still open; pruning it would put the
      // hook back on the model-echo path for no reason.
      if (!name.endsWith('.json') || name === 'hosts.json' || name === 'capability.json') continue;
      const f = path.join(STATE_DIR, name);
      try {
        if (now - fs.statSync(f).mtimeMs > STATE_TTL_MS) fs.unlinkSync(f);
      } catch { /* ignore */ }
    }
  } catch { /* no state dir yet */ }
}

function isGitRepo(cwd) {
  try {
    const r = cp.spawnSync('git', ['-C', cwd, 'rev-parse', '--is-inside-work-tree'], {
      encoding: 'utf8', timeout: 5000,
    });
    return r.status === 0 && r.stdout.trim() === 'true';
  } catch {
    return false;
  }
}

// Map of absolute path -> porcelain XY code for every changed path in the
// repo. This is intentionally a full-repo status rather than a pathspec
// query: a scoped query that names only the new path of a rename cannot pair
// it with the deleted old path and misreports it as "A" (added). Files
// outside the worktree simply miss the map and fall back to tool/existence
// labels. Output is bounded: a repo whose status is enormous (very large
// monorepo) skips git badges entirely instead of consuming memory.
function gitStatusMap(cwd) {
  const out = new Map();
  try {
    const r = cp.spawnSync('git', [
      '-C', cwd, 'status', '--porcelain', '-z', '--untracked-files=all',
    ], { encoding: 'buffer', timeout: 10000, maxBuffer: 8 * 1024 * 1024 });
    if (r.status !== 0 || !r.stdout) return out;
    const tokens = r.stdout.toString('utf8').split('\0');
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.length < 3) continue;
      const xy = t.slice(0, 2);
      // Renames/copies are emitted as "R  newpath\0oldpath\0" — the NEW path
      // comes first; that is the key our entries carry.
      const p = t.slice(3);
      if (xy[0] === 'R' || xy[0] === 'C') i++; // consume old-path token
      out.set(path.resolve(cwd, p), xy);
    }
  } catch { /* fall through to tool-based labels */ }
  return out;
}

function statusFor(xy, tool, exists) {
  if (xy) {
    const x = xy[0], y = xy[1];
    if (xy === '??' || x === 'A') return 'added';
    if (x === 'R') return 'renamed';
    if (x === 'C') return 'copied';
    if (x === 'D' || y === 'D') return 'deleted';
    if (x === 'M' || y === 'M') return 'modified';
    if ('UAD'.includes(x) && 'UAD'.includes(y)) return 'conflict';
    return xy.trim() || 'modified';
  }
  if (!exists) return 'deleted';
  return tool === 'Write' ? 'written' : 'modified';
}

// JSON-safe, length-capped; charCode test keeps this file free of literal
// control characters.
function clean(s) {
  let out = '';
  const str = String(s);
  for (let i = 0; i < str.length && out.length < 4096; i++) {
    const c = str.charCodeAt(i);
    if (c >= 32 && c !== 127) out += str[i];
  }
  return out;
}

// Lines touched by one edit call. The hook sees the tool input, so this is the
// only place that knows what this turn actually changed — git can only say what
// the working tree looks like now (and nothing once the turn is committed).
function splitLines(s) {
  if (typeof s !== 'string' || s === '') return [];
  const parts = s.split('\n');
  if (parts.length && parts[parts.length - 1] === '') parts.pop();
  return parts;
}

// An Edit carries the whole old/new fragments, so counting every line in both
// would report a 100-line block as "+100 -100" for a one-line tweak. Keep the
// shared head and tail and count only what actually differs — the same shape a
// `git diff` would report.
function changedSpan(oldStr, newStr) {
  const a = splitLines(oldStr);
  const b = splitLines(newStr);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  ) tail++;
  return { add: b.length - head - tail, del: a.length - head - tail };
}

function editSizes(tool, ti) {
  if (tool === 'Write') return { add: splitLines(ti.content).length, del: 0 };
  if (tool === 'Edit') return changedSpan(ti.old_string, ti.new_string);
  if (tool === 'MultiEdit' && Array.isArray(ti.edits)) {
    let add = 0;
    let del = 0;
    for (const e of ti.edits) {
      const span = changedSpan(e && e.old_string, e && e.new_string);
      add += span.add;
      del += span.del;
    }
    return { add, del };
  }
  return null; // NotebookEdit and friends have no meaningful line delta
}

function handlePostToolUse(input) {
  const tool = input.tool_name;
  if (!EDIT_TOOLS.has(tool)) return;
  const ti = input.tool_input || {};
  const file = ti.file_path || ti.notebook_path;
  if (!file || typeof file !== 'string') return;
  if (input.tool_response && input.tool_response.success === false) return;

  const abs = path.resolve(input.cwd || process.cwd(), file);
  const cwd = input.cwd || process.cwd();
  const file2 = statePath(input.session_id);
  withLock(String(input.session_id || 'unknown'), () => {
    let state;
    try {
      state = loadState(file2);
    } catch {
      return; // corrupt state: skip rather than overwrite
    }
    const size = editSizes(tool, ti);
    const entry = { ts: Date.now(), cwd, file: abs, tool };
    if (size && (size.add > 0 || size.del > 0)) {
      entry.add = size.add;
      entry.del = size.del;
    }
    state.entries.push(entry);
    saveState(file2, state);
    pruneOldState();
  });
}

function buildPayload(fresh) {
  const seen = new Map();
  // Every edit to the same file counts, not just the first one: a turn that
  // rewrites a file three times changed all three times' worth of lines.
  const sizes = new Map();
  for (const e of fresh) {
    if (!seen.has(e.file)) seen.set(e.file, { cwd: e.cwd, tool: e.tool });
    const cur = sizes.get(e.file) || { add: 0, del: 0 };
    cur.add += e.add || 0;
    cur.del += e.del || 0;
    sizes.set(e.file, cur);
  }
  const byCwd = new Map();
  for (const [file, meta] of seen) {
    if (!byCwd.has(meta.cwd)) byCwd.set(meta.cwd, []);
    byCwd.get(meta.cwd).push([file, meta]);
  }

  const groups = [];
  for (const [cwd, items] of byCwd) {
    const git = isGitRepo(cwd);
    const status = git ? gitStatusMap(cwd) : new Map();
    const files = items.map(([file, meta]) => {
      const exists = fs.existsSync(file);
      const s = statusFor(status.get(file), meta.tool, exists);
      // Every row carries the absolute path: a turn can edit through a cwd
      // change (the CLI follows the shell's cd), and a relative path from the
      // other cwd resolves to nothing — or to the wrong file.
      const f = { a: clean(file), s, e: exists };
      const size = sizes.get(file);
      if (size && (size.add > 0 || size.del > 0)) {
        f.add = size.add;
        f.del = size.del;
      }
      return f;
    });
    groups.push({ cwd: clean(cwd), files });
  }

  // Display paths are all relative to ONE root — the first cwd — so a mixed
  // turn reads as one list instead of splicing two relative roots together.
  // Files outside it stay absolute; they already did.
  const mainCwd = (groups[0] && groups[0].cwd) || '';
  const all = [];
  for (const g of groups) {
    for (const f of g.files) {
      if (mainCwd) {
        const rel = path.relative(mainCwd, f.a);
        f.p = clean(!rel.startsWith('..') && !path.isAbsolute(rel) ? rel : f.a);
      } else {
        f.p = f.a;
      }
      all.push(f);
    }
  }
  const more = Math.max(0, all.length - CARD_LIMIT);
  return {
    version: 2,
    cwd: mainCwd,
    files: all.slice(0, CARD_LIMIT),
    ...(more > 0 ? { more: all.length } : {}),
  };
}

// The page writes this once its card renderer is running and has the RPC to
// fetch payloads. Only then may the hook stop asking the model to echo the
// fence; without it (old webview, renderer turned off) the echo is still the
// only path that puts a card on screen.
const CAP_TTL_MS = 5 * 60 * 1000;

function cardsCapable(sessionId) {
  try {
    const cap = JSON.parse(fs.readFileSync(path.join(STATE_DIR, 'capability.json'), 'utf8'));
    const at = cap && cap.sessions && cap.sessions[String(sessionId || '')];
    // Fresh, and for THIS session: a window whose page cannot render cards
    // must not silence the fence for another window's session, and a claim
    // left behind by a page that is gone must not outlive it.
    return typeof at === 'number' && Date.now() - at < CAP_TTL_MS;
  } catch {
    return false;
  }
}

// The row this card belongs under. The view marks every message with its
// uuid, so the card can be attached to the exact turn instead of "wherever the
// transcript ends" — which is what makes it survive a reload with the right
// neighbours.
function transcriptFile(sessionId) {
  const base = path.join(claudeHome(), 'projects');
  let dirs = [];
  try {
    dirs = fs.readdirSync(base);
  } catch {
    return null;
  }
  for (const d of dirs) {
    const f = path.join(base, d, String(sessionId) + '.jsonl');
    try {
      if (fs.statSync(f).isFile()) return f;
    } catch {
      /* next directory */
    }
  }
  return null;
}

function lastAssistantUuid(sessionId) {
  const file = transcriptFile(sessionId);
  if (!file) return null;
  let fd;
  try {
    fd = fs.openSync(file, 'r');
  } catch {
    return null;
  }
  try {
    const size = fs.fstatSync(fd).size;
    const len = Math.min(size, 131072);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    const lines = buf.toString('utf8').split('\n');
    // With a partial first line, start at index 1: half a record parses as
    // nothing and would only cost a JSON.parse.
    for (let i = lines.length - 1; i >= (size > len ? 1 : 0); i--) {
      const line = lines[i];
      if (!line || line.indexOf('"type":"assistant"') < 0) continue;
      try {
        const o = JSON.parse(line);
        if (o && o.type === 'assistant' && typeof o.uuid === 'string' && o.uuid) return o.uuid;
      } catch {
        /* torn line */
      }
    }
  } catch {
    /* unreadable: the card falls back to the end of the transcript */
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      /* already closed */
    }
  }
  return null;
}

function appendCard(sessionId, payload) {
  const safe = String(sessionId || 'unknown').replace(makeSafeRegex(), '_');
  const file = path.join(STATE_DIR, safe + '.cards.json');
  let data = { cards: [] };
  try {
    const cur = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (cur && Array.isArray(cur.cards)) data = cur;
  } catch {
    /* first card, or a torn file: start over */
  }
  const entry = { ts: Date.now(), payload };
  const uuid = lastAssistantUuid(sessionId);
  if (uuid) entry.uuid = uuid;
  data.cards.push(entry);
  if (data.cards.length > 40) data.cards = data.cards.slice(-40);
  atomicWrite(file, JSON.stringify(data));
}

function handleStop(input) {
  const file = statePath(input.session_id);
  let output = null;
  withLock(String(input.session_id || 'unknown'), () => {
    let state;
    try {
      state = loadState(file);
    } catch {
      return; // corrupt state: leave marker untouched, retry next turn
    }
    const fresh = state.entries.slice(state.reported);
    if (fresh.length === 0) return;

    // Build FIRST: if git/file probing throws, the marker must not advance,
    // so the same files get another chance next Stop instead of vanishing.
    const payload = buildPayload(fresh);
    if (!payload.files.length) return;

    // Preferred path: hand the payload over on disk. Nothing goes back to the
    // model, so the turn ends where it ended. A failed write falls through to
    // the fence rather than losing the card.
    let onDisk = false;
    if (cardsCapable(input.session_id)) {
      try {
        appendCard(input.session_id, payload);
        onDisk = true;
      } catch {
        /* disk full or read-only: the fence below still delivers it */
      }
    }

    state.reported = state.entries.length;
    saveState(file, state);
    pruneOldState();
    if (onDisk) return;

    // This runs at Stop, after the answer has already been delivered. Saying so
    // explicitly is what keeps the model from restating that answer: the only
    // thing still missing is the payload the webview renders as the card.
    const context = [
      '[UI card payload - changed-files] Automated hook message, not a user request.',
      'Your previous reply has already been delivered. Do not repeat, summarise, continue or re-send it.',
      'Emit exactly one fenced block and nothing else: the fence below, character for character, with no prose before or after it and no tool calls.',
      '```changed-files',
      JSON.stringify(payload),
      '```',
    ].join('\n');
    output = JSON.stringify({
      hookSpecificOutput: { hookEventName: 'Stop', additionalContext: context },
    });
  });
  if (output) process.stdout.write(output);
}

const input = readInput();
if (input.hook_event_name === 'PostToolUse') handlePostToolUse(input);
else if (input.hook_event_name === 'Stop') handleStop(input);
