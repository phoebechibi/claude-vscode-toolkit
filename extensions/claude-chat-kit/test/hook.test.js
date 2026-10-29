// Drives the plugin hook as Claude Code does: JSON on stdin, JSON on stdout.
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const HOOK = path.join(__dirname, '..', 'assets', 'plugin', 'scripts', 'changed-files.js');

let fails = 0;
const check = (n, c, x) => {
  console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : ''));
  if (!c) fails++;
};

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccf-hook-'));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ccf-work-'));
const stateDir = path.join(home, 'hooks', '.changed-files-state');
fs.mkdirSync(stateDir, { recursive: true });
// The hook self-mutes unless a live extension host claims the state dir.
fs.writeFileSync(path.join(stateDir, 'hosts.json'), JSON.stringify([{ pid: process.pid }]));

// The tools would have written these files by the time Stop runs.
for (const [name, body] of [['a.js', 'one\ntwo\n'], ['b.js', 'a\nb\nc\n'], ['c.js', 'x\np\nq\n']]) {
  fs.writeFileSync(path.join(work, name), body);
}

const env = {
  ...process.env,
  CLAUDE_CONFIG_DIR: home,
  CLAUDE_CODE_ENTRYPOINT: 'claude-vscode',
};

function run(input) {
  const res = cp.spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(input),
    encoding: 'utf8',
    env,
  });
  if (res.error) throw res.error;
  return (res.stdout || '').trim();
}

function post(tool, input, extra) {
  return run({
    hook_event_name: 'PostToolUse',
    session_id: 's1',
    cwd: work,
    tool_name: tool,
    tool_input: input,
    tool_response: { success: true },
    ...extra,
  });
}

function stopContext(session) {
  const out = run({ hook_event_name: 'Stop', session_id: session || 's1' });
  return out ? JSON.parse(out).hookSpecificOutput.additionalContext : null;
}

function stop(session) {
  const ctx = stopContext(session);
  const m = ctx && /```changed-files\n([\s\S]*?)\n```/.exec(ctx);
  return m ? JSON.parse(m[1]) : null;
}

const file = (payload, name) => (payload.files || []).find((f) => f.p === name);

// ---- one edit reports its own line delta ----------------------------------
post('Edit', { file_path: 'a.js', old_string: 'one\ntwo\n', new_string: 'one\nTWO\nthree\n' });
let p = stop();
check('a turn with one edit produces a payload', p && p.files.length === 1, JSON.stringify(p));
check('the edit reports +2 -1 (only the lines that differ)',
  file(p, 'a.js').add === 2 && file(p, 'a.js').del === 1,
  JSON.stringify(file(p, 'a.js')));

// ---- the next Stop is empty ----------------------------------------------
check('the same turn is not reported twice', stop() === null);

// ---- several edits to one file sum up ------------------------------------
post('Write', { file_path: 'b.js', content: 'a\nb\nc\n' });
post('Edit', { file_path: 'b.js', old_string: 'b\n', new_string: 'B\nB2\n' });
post('MultiEdit', { file_path: 'c.js', edits: [
  { old_string: 'x\n', new_string: 'y\n' },
  { old_string: 'p\nq\n', new_string: 'p\n' },
] });
const ctx2 = stopContext();
const m2 = /```changed-files\n([\s\S]*?)\n```/.exec(ctx2);
p = m2 ? JSON.parse(m2[1]) : null;
check('two writes to the same file are added together',
  file(p, 'b.js').add === 5 && file(p, 'b.js').del === 1, JSON.stringify(file(p, 'b.js')));
check('MultiEdit adds every edit it contains, and only what changed',
  file(p, 'c.js').add === 1 && file(p, 'c.js').del === 2, JSON.stringify(file(p, 'c.js')));

// ---- the fence still carries the rest of the contract --------------------
check('the fence is still v2 with a cwd and status',
  p.version === 2 && typeof p.cwd === 'string' && file(p, 'b.js').s === 'written',
  JSON.stringify(Object.keys(file(p, 'b.js'))));
check('the hook message is marked as automated and fence-only',
  /Automated hook message/.test(ctx2) && /Do not repeat/.test(ctx2) &&
  /exactly one fenced block/.test(ctx2),
  ctx2.split('\n')[0]);

// ---- the report is not repeated -------------------------------------------
check('no further turn after the payload was delivered', run({ hook_event_name: 'Stop', session_id: 's1' }) === '');

// ---- once the page can fetch cards, nothing goes back to the model -------
// The page writes capability.json when its card renderer is running. From then
// on the hook writes the payload beside the session state and stays silent,
// so a changed turn no longer costs an extra model turn.
fs.writeFileSync(path.join(stateDir, 'capability.json'),
  JSON.stringify({ cards: true, ts: Date.now(), sessions: { s1: Date.now() } }));
// The CLI has already written the turn by the time Stop runs, so the hook can
// name the message the card belongs under.
const projDir = path.join(home, 'projects', 'p1');
fs.mkdirSync(projDir, { recursive: true });
const LAST_UUID = 'aaaaaaaa-1111-2222-3333-444444444444';
fs.writeFileSync(
  path.join(projDir, 's1.jsonl'),
  [
    JSON.stringify({ type: 'user', uuid: 'u1', origin: { kind: 'human' }, message: { content: 'hi' } }),
    JSON.stringify({ type: 'assistant', uuid: LAST_UUID, message: { content: [{ type: 'text', text: 'done' }] } }),
  ].join('\n') + '\n',
);
post('Edit', { file_path: 'a.js', old_string: 'one\nTWO\nthree\n', new_string: 'one\nTWO\nTHREE\n' });
const quiet = run({ hook_event_name: 'Stop', session_id: 's1' });
check('a card-capable page gets no additionalContext', quiet === '', quiet.slice(0, 120));
const cardsPath = path.join(stateDir, 's1.cards.json');
let cards = null;
try { cards = JSON.parse(fs.readFileSync(cardsPath, 'utf8')); } catch { /* below */ }
check('the payload is written where the host reads it',
  cards && cards.cards.length === 1 && cards.cards[0].payload.files[0].p === 'a.js',
  cards ? JSON.stringify(cards.cards.map((c) => c.ts)) : 'missing');
check('the written payload carries the turn\'s line count',
  cards && cards.cards[0].payload.files[0].add === 1 && cards.cards[0].payload.files[0].del === 1,
  cards && JSON.stringify(cards.cards[0].payload.files[0]));
check('the card names the message it belongs under',
  cards && cards.cards[0].uuid === LAST_UUID, cards && cards.cards[0].uuid);

// A second turn appends rather than replacing, so a poll that started before
// the turn finished still finds its card.
post('Write', { file_path: 'b.js', content: 'a\nb\nc\n' });
run({ hook_event_name: 'Stop', session_id: 's1' });
cards = JSON.parse(fs.readFileSync(cardsPath, 'utf8'));
check('later turns append to the same file', cards.cards.length === 2,
  String(cards.cards.length));

// ---- the claim must be fresh and for this session ------------------------
const capPath = path.join(stateDir, 'capability.json');
post('Edit', { file_path: 'a.js', old_string: 'one\nTWO\nTHREE\n', new_string: 'one\nTWO\nTHREE\nfour\n' });
fs.writeFileSync(capPath, JSON.stringify({ cards: true, sessions: { s1: Date.now() - 20 * 60 * 1000 } }));
const staleCtx = stopContext();
check('an expired claim falls back to the fence', !!staleCtx && /```changed-files/.test(staleCtx),
  String(staleCtx === null));
post('Edit', { file_path: 'a.js', old_string: 'one\nTWO\nTHREE\nfour\n', new_string: 'one\nTWO\nTHREE\nfour\nfive\n' });
fs.writeFileSync(capPath, JSON.stringify({ cards: true, sessions: { 'another-session': Date.now() } }));
const foreignCtx = stopContext();
check('another window\'s claim does not silence this session\'s fence',
  !!foreignCtx && /```changed-files/.test(foreignCtx), String(foreignCtx === null));

// ---- and the marker still advances, so switching back does not replay ----
fs.unlinkSync(capPath);
check('without the capability the fence comes back', stopContext() === null);

// ---- a turn that edits through a cwd change stays one list ---------------
// The CLI follows the shell's cd, so one turn can record entries under two
// cwds. The payload keeps one display root, and every row carries the
// absolute path so clicks and the run merge cannot be misled.
const sub = path.join(work, 'sub');
fs.mkdirSync(sub, { recursive: true });
fs.writeFileSync(path.join(sub, 'd.js'), 'x\n');
post('Edit', { file_path: 'a.js', old_string: 'one\nTWO\nTHREE\nfour\nfive\n', new_string: 'one\nTWO\nTHREE\nfour\nfive\nsix\n' });
post('Edit', { file_path: 'd.js', old_string: 'x\n', new_string: 'y\n' }, { cwd: sub });
const mixed = stop();
check('a mixed-cwd turn reports every file once',
  mixed && mixed.files.length === 2, JSON.stringify(mixed && mixed.files.map((f) => f.p)));
check('display paths share the first cwd as their root',
  file(mixed, 'a.js') && file(mixed, path.join('sub', 'd.js')),
  JSON.stringify(mixed && mixed.files.map((f) => f.p)));
check('every row carries its absolute path',
  file(mixed, 'a.js').a === fs.realpathSync(path.join(work, 'a.js')) &&
    file(mixed, path.join('sub', 'd.js')).a === fs.realpathSync(path.join(sub, 'd.js')),
  JSON.stringify(mixed && mixed.files.map((f) => f.a)));

// ---- deletions through Bash reach the card -------------------------------
// `rm` never fires PostToolUse; Stop reconciles the worktree against the
// per-session baseline (taken at SessionStart) and reports what appeared
// since, struck through in the card with the line count read from git.
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'ccf-git-'));
const git = (...args) =>
  cp.spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
fs.writeFileSync(path.join(repo, 'gone.md'), 'l1\nl2\nl3\n');
fs.writeFileSync(path.join(repo, 'keep.md'), 'k\n');
git('init');
git('-c', 'user.email=t@t', '-c', 'user.name=t', 'add', '.');
git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'init');

run({ hook_event_name: 'SessionStart', session_id: 's2', cwd: repo });
fs.rmSync(path.join(repo, 'gone.md'));
post('Edit', { file_path: 'keep.md', old_string: 'k\n', new_string: 'K\n' },
  { session_id: 's2', cwd: repo });
const withDel = stop('s2');
check('a Bash rm is reported as a deleted row beside the edits',
  !!withDel && withDel.files.length === 2 &&
    file(withDel, 'gone.md').s === 'deleted' && file(withDel, 'gone.md').e === false,
  JSON.stringify(withDel && withDel.files));
check('the deleted row counts the lines git remembers',
  file(withDel, 'gone.md').del === 3 && !file(withDel, 'gone.md').add,
  JSON.stringify(file(withDel, 'gone.md')));
check('the deletion is not reported twice', stop('s2') === null);

fs.rmSync(path.join(repo, 'keep.md'));
const onlyDel = stop('s2');
check('a turn that only deletes still gets a card',
  !!onlyDel && onlyDel.files.length === 1 &&
    file(onlyDel, 'keep.md').s === 'deleted' && file(onlyDel, 'keep.md').del === 1,
  JSON.stringify(onlyDel && onlyDel.files));

run({ hook_event_name: 'SessionStart', session_id: 's3', cwd: repo });
check('a session starts from the worktree as it finds it', stop('s3') === null);

fs.rmSync(home, { recursive: true, force: true });
fs.rmSync(work, { recursive: true, force: true });
fs.rmSync(repo, { recursive: true, force: true });
console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
process.exit(fails ? 1 : 0);
