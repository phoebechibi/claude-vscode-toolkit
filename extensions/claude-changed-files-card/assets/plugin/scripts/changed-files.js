#!/usr/bin/env node
// Changed-files card feed for Claude Code.
// Part of the `changed-files-card` Claude plugin (installed by the
// "Claude Changed Files Card" VS Code extension).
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

function extensionInstalled() {
  const homes = [
    path.join(os.homedir(), '.vscode', 'extensions'),
    path.join(os.homedir(), '.vscode-insiders', 'extensions'),
    path.join(os.homedir(), '.cursor', 'extensions'),
  ];
  for (const root of homes) {
    let names;
    try {
      names = fs.readdirSync(root);
    } catch {
      continue;
    }
    let obsolete = {};
    try {
      obsolete = JSON.parse(fs.readFileSync(path.join(root, '.obsolete'), 'utf8') || '{}');
    } catch { /* absent/empty */ }
    // Match any publisher: the installed folder is "<publisher>.claude-changed-files-card-<version>".
    // Gating on a fixed publisher prefix silently disabled the hooks after the public release.
    if (names.some((n) => n.includes('.claude-changed-files-card-') && !obsolete[n])) {
      return true;
    }
  }
  return false;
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

if (
  process.env.CLAUDE_CODE_ENTRYPOINT !== 'claude-vscode' ||
  !extensionInstalled()
) {
  return;
}

const STATE_DIR = path.join(claudeHome(), 'hooks', '.changed-files-state');
if (!liveExtensionHost(STATE_DIR)) {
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
      if (!name.endsWith('.json') || name === 'hosts.json') continue;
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
    state.entries.push({ ts: Date.now(), cwd, file: abs, tool });
    saveState(file2, state);
    pruneOldState();
  });
}

function buildPayload(fresh) {
  const seen = new Map();
  for (const e of fresh) {
    if (!seen.has(e.file)) seen.set(e.file, { cwd: e.cwd, tool: e.tool });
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
      const rel = path.relative(cwd, file);
      const f = {
        p: clean(rel.startsWith('..') || path.isAbsolute(rel) ? file : rel),
        s,
        e: exists,
      };
      if (rel.startsWith('..') || path.isAbsolute(rel)) f.a = clean(file);
      return f;
    });
    groups.push({ cwd: clean(cwd), files });
  }

  const mainCwd = (groups[0] && groups[0].cwd) || '';
  const all = [];
  for (const g of groups) {
    for (const f of g.files) {
      if (g.cwd !== mainCwd) {
        f.a = f.p;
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

    state.reported = state.entries.length;
    saveState(file, state);
    pruneOldState();

    const context = [
      '[UI card payload - changed-files] Output the following changed-files fence verbatim at the end of this reply:',
      'Copy the JSON character for character, with no rewording and nothing added or removed. Do not list the files again outside the fence, and do not call any tools. Fence:',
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
