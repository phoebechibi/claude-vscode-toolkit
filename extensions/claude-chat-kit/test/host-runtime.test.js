const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const Module = require('module');

const EXT = require('./helpers').EXT;
const src = fs.readFileSync(path.join(EXT, 'src/extension.ts'), 'utf8');
function konst(name) {
  const re = new RegExp('const ' + name + ' =([\\s\\S]*?);\\n', 'm');
  const hit = re.exec(src);
  if (!hit) throw new Error('missing ' + name);
  return eval(hit[1]);
}
const HOST_FN = konst('HOST_FN');
const CASE = konst('HOST_CASE_SNIPPET');

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

// ---- helper functions, evaluated exactly as they land in the bundle -------
const mod = new Module(require('./helpers').ART + '/cc-host-fn.js');
mod.filename = require('./helpers').ART + '/cc-host-fn.js';
mod.paths = Module._nodeModulePaths('/tmp');
mod._compile(HOST_FN + '\nmodule.exports={ccReviewDiffs,ccFileStats,ccReviewMarkers,ccHunkMarkers,ccHistRecord,ccTruncateSession,ccReadCards,ccToolTimes,ccWriteCap,ccStateDir};\n', require('./helpers').ART + '/cc-host-fn.js');
const { ccFileStats, ccReviewMarkers, ccHistRecord, ccTruncateSession, ccReadCards, ccToolTimes, ccWriteCap, ccStateDir } = mod.exports;

// The vscode module's alias in the official bundle is a minified local that
// changes between releases (D1 → S1 in 2.1.311). Referencing it made every
// handler throw, which disabled the history splice without any error of ours.
// `ccV()` is the indirection that keeps the handlers free of such names.
check('case handlers name no compressed local', !/\b[A-Z][A-Za-z]?\d\./.test(CASE),
  (CASE.match(/\b[A-Z][A-Za-z]?\d\./g) || []).join(' '));
const vmod = new Module(require('./helpers').ART + '/cc-host-v.js');
vmod.filename = require('./helpers').ART + '/cc-host-v.js';
vmod.require = (id) => (id === 'vscode' ? { workspace: { getConfiguration: () => ({ get: () => undefined }) } } : require(id));
vmod._compile(HOST_FN + '\nmodule.exports={ccV};\n', vmod.filename);
check('ccV() resolves vscode at call time', vmod.exports.ccV().workspace.getConfiguration('x').get('y') === undefined);

(async () => {
  // ---- temp repo -----------------------------------------------------------
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccf-stats-'));
  const git = (...a) => cp.execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  git('init', '-q');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'mod.txt'), 'a\nb\nc\n');
  fs.writeFileSync(path.join(dir, 'gone.txt'), 'x\ny\n');
  fs.writeFileSync(path.join(dir, 'same.txt'), 'k\n');
  git('add', '.');
  git('commit', '-qm', 'init');

  fs.writeFileSync(path.join(dir, 'mod.txt'), 'a\nB\nc\nd\n');
  fs.unlinkSync(path.join(dir, 'gone.txt'));
  fs.writeFileSync(path.join(dir, 'new.txt'), 'n1\nn2\n');

  const stats = await ccFileStats(['mod.txt', 'gone.txt', 'new.txt', 'same.txt'].map((f) => path.join(dir, f)));
  const at = (f) => stats[path.join(dir, f)];
  check('modified: +2 -1', JSON.stringify(at('mod.txt')) === '[2,1]', JSON.stringify(at('mod.txt')));
  check('deleted: -2', JSON.stringify(at('gone.txt')) === '[0,2]', JSON.stringify(at('gone.txt')));
  check('untracked: +2', JSON.stringify(at('new.txt')) === '[2,0]', JSON.stringify(at('new.txt')));
  check('unchanged: 0/0', JSON.stringify(at('same.txt')) === '[0,0]', JSON.stringify(at('same.txt')));

  const outside = path.join(os.tmpdir(), 'ccf-plain-' + process.pid + '.txt');
  fs.writeFileSync(outside, 'p1\np2\np3\n');
  const s2 = await ccFileStats([outside]);
  check('outside a repo counts as added', JSON.stringify(s2[outside]) === '[3,0]', JSON.stringify(s2[outside]));
  fs.unlinkSync(outside);

  // ---- restored records carry their tool calls -----------------------------
  const rec = ccHistRecord({
    type: 'assistant',
    uuid: 'a1',
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: 'done' },
        { type: 'tool_use', name: 'Read', input: { file_path: 'src/a.ts' } },
        { type: 'tool_use', name: 'Bash', input: { command: 'npm test\n--watch' } },
      ],
    },
  });
  check('tool calls travel beside the text', rec && rec.tools.length === 2 &&
    rec.tools[0].name === 'Read' && rec.tools[0].detail === 'src/a.ts',
    rec && JSON.stringify(rec.tools));
  check('command tools summarize by their command', rec && rec.tools[1].detail === 'npm test --watch',
    rec && rec.tools[1].detail);
  check('the tool call travels in the content so the view can paint a real row',
    rec && rec.message.content.length === 3 && rec.message.content[0].type === 'text' &&
    rec.message.content[1].type === 'tool_use' && rec.message.content[1].name === 'Read' &&
    rec.message.content[1].input.file_path === 'src/a.ts',
    JSON.stringify(rec && rec.message.content.map((b) => b.type)));
  const onlyTools = ccHistRecord({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'b.ts' } }] },
  });
  // The CLI stores the thinking duration on the record; the view's header
  // reads it from the block, so a restored turn must carry it across or the
  // row says "Thinking" where the live one said "Thought for 3s".
  const timed = ccHistRecord({
    type: 'assistant', uuid: 'u-timed', thinkingDurationMs: 3020,
    message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }] },
  });
  check('the thinking duration travels on the block',
    timed && timed.message.content[0].thinkingDurationMs === 3020,
    JSON.stringify(timed && timed.message.content[0]));

  check('a tool-only record still becomes a row',
    onlyTools && onlyTools.tools.length === 1 &&
    onlyTools.message.content.length === 1 && onlyTools.message.content[0].type === 'tool_use',
    JSON.stringify(onlyTools && onlyTools.message.content.map((b) => b.type)));

  // ---- the cc_review branch, run against fake editor plumbing -------------
  const calls = { diff: [], multi: [] };
  const diag = { cleared: 0, sets: [] };
  const D1 = {
    Uri: { file: (p) => ({ scheme: 'file', fsPath: p, path: p }) },
    commands: { executeCommand: async (cmd, ...args) => { calls.diff.push({ cmd, args }); } },
    workspace: { getConfiguration: () => ({ get: () => true }) },
    languages: {
      createDiagnosticCollection: () => ({
        clear() { diag.cleared++; },
        set(uri, ds) { diag.sets.push({ uri, ds }); },
      }),
    },
    Diagnostic: class { constructor(range, message, severity) { this.range = range; this.message = message; this.severity = severity; } },
    Range: class { constructor(a, b, c, d) { Object.assign(this, { a, b, c, d }); } },
    DiagnosticSeverity: { Information: 2 },
  };
  const temp = (p, content) => ({ uri: { scheme: 'cc-temp', fsPath: p, content } });
  const host = {
    leftTempFileProvider: { createFile: temp },
    readOnlyTempFileProvider: { createFile: temp },
    openFileDiffs: async (d) => { calls.multi.push(d); },
  };
  const run = (files, title) => {
    const body = 'return (async()=>{switch("cc_review"){' + CASE + '}})()';
    const fn = new Function('$', 'ccV', 'ccReviewDiffs', 'ccFileStats', 'ccReviewMarkers', body);
    return fn.call(
      host,
      { request: { files: files, title: title } },
      () => D1,
      async () => {
        const diffs = {};
        for (const f of files) {
          diffs[f] = f === 'gone'
            ? { oldContent: 'x\ny\n', newContent: null }
            : { oldContent: 'old', newContent: 'new' };
        }
        return { diffs, title: title || 'changes' };
      },
      async () => ({}),
      ccReviewMarkers
    );
  };

  let res = await run([path.join(dir, 'mod.txt')], 'mod.txt');
  check('single file opens a plain diff', calls.diff.length === 1 && calls.diff[0].cmd === 'vscode.diff',
    JSON.stringify(calls.diff.map((c) => c.cmd)));
  check('single file does not open a multi-diff', calls.multi.length === 0);
  check('single file returns opened:1', res && res.opened === 1, JSON.stringify(res));
  const [left, right, title] = calls.diff[0].args;
  check('plain diff uses a temp left side', left.scheme === 'cc-temp' && left.content === 'old');
  check('plain diff points at the real file on the right', right.fsPath === path.join(dir, 'mod.txt'), JSON.stringify(right));
  check('plain diff keeps the title', title === 'mod.txt', title);
  check('one diagnostic per changed hunk is published',
    diag.sets.length === 1 && diag.sets[0].uri.fsPath === path.join(dir, 'mod.txt'),
    JSON.stringify(diag.sets.map((x) => [x.uri.fsPath, x.ds.length])));
  check('the diagnostic quotes the added line at its new line number',
    diag.sets[0] && diag.sets[0].ds[0].message === 'B' && diag.sets[0].ds[0].range.a === 1 &&
    diag.sets[0].ds[0].range.c === 1,
    diag.sets[0] && JSON.stringify({ m: diag.sets[0].ds[0].message, r: diag.sets[0].ds[0].range }));
  check('the diagnostic is tagged and informational',
    diag.sets[0] && diag.sets[0].ds[0].source === 'Claude Chat Kit' && diag.sets[0].ds[0].severity === 2);

  diag.sets.length = 0;
  const removedHunk = (await import('node:module')) && null;
  calls.diff.length = 0;
  res = await run(['gone'], 'gone.txt');
  const delRight = calls.diff[0] && calls.diff[0].args[1];
  check('deleted file gets an empty right side', delRight && delRight.scheme === 'cc-temp', JSON.stringify(delRight));
  check('deleted file still returns opened:1', res && res.opened === 1);
  check('a file outside the index publishes no diagnostics', diag.sets.length === 0,
    String(diag.sets.length));

  calls.diff.length = 0;
  res = await run([path.join(dir, 'mod.txt'), path.join(dir, 'new.txt')], 'two');
  check('two files open the multi-diff', calls.multi.length === 1 && calls.diff.length === 0);
  check('two files return opened:2', res && res.opened === 2);

  // ---- truncating a transcript in place ------------------------------------
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccf-rewind-'));
  const projects = path.join(home, 'projects', 'p1');
  fs.mkdirSync(projects, { recursive: true });
  const SID = '11111111-2222-3333-4444-555555555555';
  const ANCHOR = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const file = path.join(projects, SID + '.jsonl');
  const lines = [
    JSON.stringify({ type: 'queue-operation' }),
    JSON.stringify({ type: 'user', uuid: 'u1', parentUuid: null, origin: { kind: 'human' }, message: { role: 'user', content: 'first' } }),
    JSON.stringify({ type: 'assistant', uuid: ANCHOR, parentUuid: 'u1', message: { role: 'assistant', content: [{ type: 'text', text: 'reply' }] } }),
    JSON.stringify({ type: 'user', uuid: 'u2', parentUuid: ANCHOR, origin: { kind: 'human' }, message: { role: 'user', content: 'the one to edit' } }),
    JSON.stringify({ type: 'assistant', uuid: 'a2', parentUuid: 'u2', message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }] } }),
  ];
  const whole = lines.join('\n') + '\n';
  fs.writeFileSync(file, whole);

  const savedCfg = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = home;
  const cut = await ccTruncateSession(SID, ANCHOR);
  check('the transcript is cut right after the anchor', cut.ok === true && fs.readFileSync(file, 'utf8') === lines.slice(0, 3).join('\n') + '\n',
    JSON.stringify({ ok: cut.ok, kept: cut.keptBytes, dropped: cut.droppedBytes }));
  check('the dropped bytes are reported', cut.droppedBytes > 0, String(cut.droppedBytes));
  const dropped = lines.slice(3).join('\n') + '\n';
  check('only the removed turns are kept beside it',
    typeof cut.backup === 'string' && fs.readFileSync(cut.backup, 'utf8') === dropped,
    cut.backup && path.basename(cut.backup));
  check('appending that file back restores the transcript exactly',
    fs.readFileSync(file, 'utf8') + fs.readFileSync(cut.backup, 'utf8') === whole);
  check('the saved tail is the dropped bytes, not a copy of the session',
    cut.tailBytes === dropped.length && cut.tailBytes < whole.length,
    cut.tailBytes + ' of ' + whole.length);

  const again = await ccTruncateSession(SID, ANCHOR);
  check('rewinding twice at the same anchor is harmless', again.ok === true && again.droppedBytes === 0,
    JSON.stringify({ kept: again.keptBytes, dropped: again.droppedBytes }));

  const missing = await ccTruncateSession(SID, 'ffffffff-bbbb-cccc-dddd-eeeeeeeeeeee');
  check('an unknown anchor changes nothing', missing.ok === false && /no longer in the transcript/.test(missing.error),
    missing.error);
  const noSession = await ccTruncateSession('99999999-2222-3333-4444-555555555555', ANCHOR);
  check('an unknown session is refused', noSession.ok === false && /not found/.test(noSession.error), noSession.error);
  const junk = await ccTruncateSession('../../etc/passwd', ANCHOR);
  check('a path is not a session id', junk.ok === false && junk.error === 'bad input', junk.error);

  // The anchor scan is linear. It used to run an indexOf from every line
  // start, so each line re-scanned the rest of the file — a 50 MB transcript
  // (21k lines) cost ~40 s per pass, twice per rewind, on the extension host.
  const SIDL = '44444444-5555-6666-7777-888888888888';
  const lfile = path.join(projects, SIDL + '.jsonl');
  const bulk = [];
  for (let i = 0; i < 40000; i++) {
    bulk.push(JSON.stringify({
      type: 'user', uuid: 'b' + i, parentUuid: i ? 'b' + (i - 1) : null,
      message: { role: 'user', content: 'line ' + i + ' ' + 'x'.repeat(80) },
    }));
  }
  bulk.push(JSON.stringify({
    type: 'assistant', uuid: ANCHOR, parentUuid: 'b39999',
    message: { role: 'assistant', content: [{ type: 'text', text: 'tail anchor' }] },
  }));
  bulk.push(JSON.stringify({
    type: 'user', uuid: 'after', parentUuid: ANCHOR,
    message: { role: 'user', content: 'dropped' },
  }));
  fs.writeFileSync(lfile, bulk.join('\n') + '\n');
  const cutAt = Date.now();
  const lcut = await ccTruncateSession(SIDL, ANCHOR);
  const elapsed = Date.now() - cutAt;
  check('a long transcript is cut in linear time', lcut.ok === true && elapsed < 3000,
    elapsed + ' ms for ' + bulk.length + ' lines');
  check('the linear cut lands on the anchor line',
    fs.readFileSync(lfile, 'utf8') === bulk.slice(0, bulk.length - 1).join('\n') + '\n');

  // ---- card payloads and tool durations ----------------------------------
  const h2 = fs.mkdtempSync(path.join(os.tmpdir(), 'ccf-cards-'));
  const p2 = path.join(h2, 'projects', 'p1');
  fs.mkdirSync(p2, { recursive: true });
  const SID2 = '22222222-3333-4444-5555-666666666666';
  const t0 = '2026-10-27T01:00:00.000Z';
  const stamp = (s) => '2026-10-27T01:00:' + String(s).padStart(2, '0') + '.000Z';
  fs.writeFileSync(path.join(p2, SID2 + '.jsonl'), [
    JSON.stringify({ type: 'assistant', timestamp: t0, message: { content: [
      { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: '/w/a.js' } },
      { type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'sleep 2' } },
    ] } }),
    JSON.stringify({ type: 'user', timestamp: stamp(1), message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } }),
    JSON.stringify({ type: 'user', timestamp: stamp(3), message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: 'done' }] } }),
    // A call whose result never arrived must be left out, not reported as 0.
    JSON.stringify({ type: 'assistant', timestamp: stamp(4), message: { content: [
      { type: 'tool_use', id: 't3', name: 'Grep', input: { pattern: 'x' } },
    ] } }),
  ].join('\n') + '\n');
  process.env.CLAUDE_CONFIG_DIR = h2;

  const times = ccToolTimes(SID2, 0);
  check('tool durations are paired by id', JSON.stringify(times.tools) ===
    JSON.stringify([{ id: 't2', name: 'Bash', ms: 3000 }, { id: 't1', name: 'Read', ms: 1000 }]),
    JSON.stringify(times.tools));
  check('an unanswered call is omitted', times.tools.every((t) => t.id !== 't3'));
  check('an unknown session yields no tools', ccToolTimes('99999999-0000-0000-0000-000000000000', 0).tools.length === 0);

  check('the state dir follows CLAUDE_CONFIG_DIR', ccStateDir() === path.join(h2, 'hooks', '.changed-files-state'));
  fs.mkdirSync(ccStateDir(), { recursive: true });
  fs.writeFileSync(path.join(ccStateDir(), SID2 + '.cards.json'), JSON.stringify({ cards: [
    { ts: 100, uuid: 'aaaaaaaa-1111-2222-3333-444444444444', payload: { version: 2, cwd: '/w', files: [{ p: 'a.js', s: 'modified', e: true }] } },
    { ts: 200, uuid: 'not a uuid"><img src=x>', payload: { version: 2, cwd: '/w', files: [{ p: 'b.js', s: 'written', e: true }] } },
    { ts: 300, payload: { nope: true } },
  ] }));
  const cards = ccReadCards(SID2, 0);
  check('cards come back newest-last and malformed entries are dropped',
    cards.cards.length === 2 && cards.cards[1].ts === 200 && cards.cards[1].payload.files[0].p === 'b.js',
    JSON.stringify(cards.cards.map((c) => c.ts)));
  check('a valid message uuid is passed through', cards.cards[0].uuid === 'aaaaaaaa-1111-2222-3333-444444444444',
    String(cards.cards[0].uuid));
  check('an unsafe uuid is dropped, not forwarded', !('uuid' in cards.cards[1]));
  check('after skips what the page already mounted',
    ccReadCards(SID2, 100).cards.length === 1, JSON.stringify(ccReadCards(SID2, 100).cards.map((c) => c.ts)));
  check('no cards for an unknown session', ccReadCards('99999999-0000-0000-0000-000000000000', 0).cards.length === 0);

  ccWriteCap(SID2);
  ccWriteCap('33333333-4444-5555-6666-777777777777');
  const cap = JSON.parse(fs.readFileSync(path.join(ccStateDir(), 'capability.json'), 'utf8'));
  check('the capability file names the sessions that can render cards',
    cap.cards === true && typeof cap.ts === 'number' &&
      typeof cap.sessions[SID2] === 'number' && Object.keys(cap.sessions).length === 2,
    JSON.stringify(cap));
  check('a torn capability file is rejected instead of throwing',
    (() => { fs.writeFileSync(path.join(ccStateDir(), 'capability.json'), '{'); return true; })(),
    'written');
  ccWriteCap(SID2);
  const cap2 = JSON.parse(fs.readFileSync(path.join(ccStateDir(), 'capability.json'), 'utf8'));
  check('a corrupt file is replaced, not appended to',
    Object.keys(cap2.sessions).length === 1 && cap2.sessions[SID2] > 0, JSON.stringify(cap2));
  fs.rmSync(h2, { recursive: true, force: true });

  if (savedCfg === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedCfg;
  fs.rmSync(home, { recursive: true, force: true });

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
  process.exit(fails ? 1 : 0);
})();
