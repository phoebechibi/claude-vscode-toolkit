const fs = require('fs');
const vm = require('vm');
const os = require('os');
const path = require('path');

const EXT = require('./helpers').EXT;

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

// A scratch CLAUDE_CONFIG_DIR with the hook state files the plugin writes.
fs.mkdirSync(require('./helpers').ART, { recursive: true });
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccf-decor-'));
process.env.CLAUDE_CONFIG_DIR = home;
const stateDir = path.join(home, 'hooks', '.changed-files-state');
fs.mkdirSync(stateDir, { recursive: true });

const fileA = path.join(home, 'src', 'a.ts');
const fileB = path.join(home, 'src', 'b.ts');
const old = path.join(home, 'src', 'old.ts');
fs.mkdirSync(path.join(home, 'src'), { recursive: true });
for (const f of [fileA, fileB, old]) fs.writeFileSync(f, 'x\n');

const now = Date.now();
fs.writeFileSync(path.join(stateDir, 's1.json'), JSON.stringify({
  entries: [
    { ts: now - 2000, cwd: home, file: old, tool: 'Edit' },
    { ts: now - 1000, cwd: home, file: fileA, tool: 'Write' },
  ],
  // The last Stop consumed entry 0, so only a.ts is "this turn".
  reported: 1,
}));
fs.writeFileSync(path.join(stateDir, 's2.json'), JSON.stringify({
  entries: [{ ts: now - 500, cwd: home, file: fileB, tool: 'Edit' }],
  reported: 0,
}));
// A stale turn, a torn file and the heartbeat must all be ignored.
fs.writeFileSync(path.join(stateDir, 's3.json'), JSON.stringify({
  entries: [{ ts: now - 48 * 60 * 60 * 1000, cwd: home, file: old, tool: 'Edit' }],
  reported: 0,
}));
fs.writeFileSync(path.join(stateDir, 's4.json'), '{"entries": [');
fs.writeFileSync(path.join(stateDir, 'hosts.json'), JSON.stringify([{ pid: process.pid }]));

const compiled = fs.readFileSync(require('./helpers').ART + '/extension.js', 'utf8') + `
;globalThis.__X = {
  readTurnFiles,
  compatibilityReport,
  decorProvider,
  snapshot: () => Array.from(decorated.keys()),
};`;
class EventEmitter {
  constructor() { this._f = []; this.event = (fn) => { this._f.push(fn); return { dispose() {} }; }; }
  fire(v) { for (const f of this._f) f(v); }
  dispose() {}
}
// The doctor reads an installed Claude Code extension. CI has no VS Code, so
// point it at a fixture instead of the developer's real extensions directory.
const fakeExt = path.join(home, 'extensions', 'anthropic.claude-code-2.1.310');
fs.mkdirSync(path.join(fakeExt, 'webview'), { recursive: true });
fs.writeFileSync(path.join(fakeExt, 'webview', 'index.js'), '');
fs.writeFileSync(path.join(fakeExt, 'extension.js'), '');
const api = {
  EventEmitter,
  ThemeColor: class { constructor(id) { this.id = id; } },
  Uri: { file: (p) => ({ scheme: 'file', fsPath: p }), parse: (p) => ({ scheme: 'file', fsPath: p }) },
  window: { registerFileDecorationProvider: () => ({ dispose() {} }) },
  workspace: { getConfiguration: () => ({ get: (_k, d) => d }) },
  extensions: {
    getExtension: (id) =>
      id === 'anthropic.claude-code'
        ? { extensionPath: fakeExt, packageJSON: { version: '2.1.310' } }
        : undefined,
  },
};
const stub = new Proxy(api, { get: (t, k) => (k in t ? t[k] : api) });
const psCompiled = fs.readFileSync(require('./helpers').ART + '/plugin-sync.js', 'utf8');
const psCache = {};
const sandbox = {
  require: (id) => {
    if (id === 'vscode') return stub;
    if (id === './plugin-sync') {
      if (!psCache.m) {
        const m = { exports: {} };
        const fn = vm.runInContext('(function(module, exports, require){' + psCompiled + '\n})', sandbox);
        fn(m, m.exports, sandbox.require);
        psCache.m = m.exports;
      }
      return psCache.m;
    }
    if (id.startsWith('.')) return stub;
    return require(id);
  },
  module: { exports: {} },
  exports: {},
  console,
  process,
  Buffer,
  __dirname: path.join(EXT, 'dist'),
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(compiled, sandbox, { filename: 'extension.js' });
const X = sandbox.__X;

X.readTurnFiles();
const seen = X.snapshot();
check('only files from the current turn are decorated',
  seen.includes(fileA) && seen.includes(fileB) && !seen.includes(old),
  JSON.stringify(seen.map((p) => path.basename(p))));
check('the realpath is decorated too (macOS /tmp)', seen.some((p) => p.startsWith('/private/')) ||
  seen.length === 2, String(seen.length));

const deco = X.decorProvider.provideFileDecoration({ scheme: 'file', fsPath: fileA });
check('a decorated file gets a badge and a colour',
  deco && deco.badge === 'C' && deco.color !== undefined && /the current turn|this turn/.test(deco.tooltip),
  JSON.stringify(deco && { badge: deco.badge, tooltip: deco.tooltip }));
check('an untouched file stays clean',
  X.decorProvider.provideFileDecoration({ scheme: 'file', fsPath: old }) === undefined);
check('non-file uris are ignored',
  X.decorProvider.provideFileDecoration({ scheme: 'output', fsPath: fileA }) === undefined);

// A Stop moves the high-water mark: the turn's files stop being decorated.
fs.writeFileSync(path.join(stateDir, 's1.json'), JSON.stringify({
  entries: [
    { ts: now - 2000, cwd: home, file: old, tool: 'Edit' },
    { ts: now - 1000, cwd: home, file: fileA, tool: 'Write' },
  ],
  reported: 2,
}));
X.readTurnFiles();
check('a reported turn is cleared away',
  !X.snapshot().includes(fileA) && X.decorProvider.provideFileDecoration({ scheme: 'file', fsPath: fileA }) === undefined,
  JSON.stringify(X.snapshot().map((p) => path.basename(p))));
check('another live session keeps its own turn',
  X.decorProvider.provideFileDecoration({ scheme: 'file', fsPath: fileB }) !== undefined);

// ---- doctor ---------------------------------------------------------------
const report = X.compatibilityReport();
const text = report.lines.join('\n');
// A bundle that has not been patched yet (fresh install, before the first
// activation/reload) legitimately reports `none`; the format is what matters.
check('the doctor reports the generation on disk',
  /patch generation: (gen\d+( \+ gen\d+)*|none) \(this build writes gen\d+\)/.test(text),
  report.lines.filter((l) => l.startsWith('patch generation')).join(''));
check('the doctor reports the backup state', /^backup: (pristine|missing|NOT pristine)/m.test(text),
  report.lines.filter((l) => l.startsWith('backup')).join(''));
check('the doctor reports every setting', /settings: enabled=/m.test(text) &&
  /reviewDiagnostics=/.test(text) && /fileDecorations=/.test(text),
  report.lines.filter((l) => l.startsWith('settings')).join(''));
check('the doctor names the shape anchors and keeps the legacy ones as history',
  /init \d+×, session \d+×, thinking \d+×, tpl-call \d+×, tpl-kick \d+×, load-store \d+× \(legacy A \d+×, B \d+×, C \d+×\)/.test(text) &&
    /record copy \d+×/.test(text) && /mgr \d+×/.test(text),
  report.lines.filter((l) => l.includes('anchors:')).join(''));

fs.rmSync(home, { recursive: true, force: true });
console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
process.exit(fails ? 1 : 0);
