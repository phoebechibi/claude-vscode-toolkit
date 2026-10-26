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
mod._compile(HOST_FN + '\nmodule.exports={ccReviewDiffs,ccFileStats,ccReviewMarkers,ccHunkMarkers,ccHistRecord,ccTruncateSession,ccRowCap};\n', require('./helpers').ART + '/cc-host-fn.js');
const { ccFileStats, ccReviewMarkers, ccHistRecord, ccTruncateSession, ccRowCap } = mod.exports;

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

  // ---- the row cap the view will honour ------------------------------------
  const capDir = require('./helpers').ART;
  fs.mkdirSync(path.join(capDir, 'webview'), { recursive: true });
  const capFile = path.join(capDir, 'webview', 'index.js');
  // ccRowCap() caches on first call, so the file has to exist before it runs.
  fs.writeFileSync(capFile, 'var x=1;/*cc-cf-rowcap*/var $a=1200,Et0=300,od=100,bt0=10;');
  check('the raised row cap is read from the patched webview bundle', ccRowCap() === 1200, String(ccRowCap()));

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
    const fn = new Function('$', 'D1', 'ccReviewDiffs', 'ccFileStats', 'ccReviewMarkers', body);
    return fn.call(
      host,
      { request: { files: files, title: title } },
      D1,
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

  if (savedCfg === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedCfg;
  fs.rmSync(home, { recursive: true, force: true });

  fs.rmSync(dir, { recursive: true, force: true });
  console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
  process.exit(fails ? 1 : 0);
})();
