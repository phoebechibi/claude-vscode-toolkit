// Re-minification regression: official builds rename their locals every few
// releases (Zb1→Ab1, D1→S1, fr1's parameters), and each rename has silently
// disabled a patch at least once. This test renames the identifiers that have
// broken us before — and a few neighbours — inside the pristine bundles, then
// asserts every required anchor still resolves exactly once.
//
//   bash test/run.sh rename
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const { ART } = require('./helpers');
const compiled = fs.readFileSync(path.join(ART, 'extension.js'), 'utf8') +
  ';globalThis.__X={ANCHOR_E_SHAPE,ANCHOR_THINK,ANCHOR_THINK_MS,HOST_CASE_INSERT,isPatched,isHostPatched};';

let fails = 0;
const check = (n, c, x) => {
  console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : ''));
  if (!c) fails++;
};

class EE { constructor() { this.event = () => () => ({ dispose() {} }); } fire() {} dispose() {} }
const api = {
  EventEmitter: EE, ThemeColor: class {}, Uri: { file: (p) => ({ fsPath: p }) },
  window: { registerFileDecorationProvider: () => ({ dispose() {} }) },
  workspace: { getConfiguration: () => ({ get: (_k, d) => d }) },
  extensions: { getExtension: () => undefined },
};
const stub = new Proxy(api, { get: (t, k) => (k in t ? t[k] : api) });
const sandbox = {
  require: (id) => (id === 'vscode' || id.startsWith('.') ? stub : require(id)),
  module: { exports: {} }, exports: {}, console, process, Buffer, __dirname: ART,
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(compiled, sandbox, { filename: 'e.js' });
const X = sandbox.__X;

// What the official minifier has actually done to us, plus close neighbours so
// the test is not just a list of past accidents.
const WEB_RENAMES = {
  Zb1: 'zzRen1', Ab1: 'zzRen1', O_0: 'zzRen2', X8: 'zzRen3', T0: 'zzRen4', uW: 'zzRen5', rL5: 'zzRen6',
};
const HOST_RENAMES = { fr1: 'zzRen7', D1: 'zzRen8', pC0: 'zzRen9', Ga: 'zzRen10' };

const count = (s, re) => (s.match(new RegExp(re.source, 'g')) || []).length;
function renameAll(src, map) {
  let out = src;
  for (const [from, to] of Object.entries(map)) {
    out = out.replace(new RegExp('\\b' + from + '\\b', 'g'), to);
  }
  return out;
}

const roots = ['.vscode', '.vscode-insiders', '.cursor']
  .map((d) => path.join(os.homedir(), d, 'extensions'))
  .filter((d) => fs.existsSync(d));
const builds = [];
for (const root of roots) {
  for (const name of fs.readdirSync(root)) {
    if (!name.startsWith('anthropic.claude-code-')) continue;
    const w = path.join(root, name, 'webview', 'index.js');
    const h = path.join(root, name, 'extension.js');
    if (fs.existsSync(w + '.ccbak') && fs.existsSync(h + '.ccbak')) builds.push({ name, w: w + '.ccbak', h: h + '.ccbak' });
  }
}
if (!builds.length) {
  console.log('SKIP no installed claude-code build with a pristine backup');
  process.exit(0);
}

for (const b of builds) {
  const webPristine = fs.readFileSync(b.w, 'utf8');
  const hostPristine = fs.readFileSync(b.h, 'utf8');
  const web = renameAll(webPristine, WEB_RENAMES);
  const host = renameAll(hostPristine, HOST_RENAMES);

  // The mutation must be real: a test that silently renames nothing would pass
  // for the wrong reason.
  const changed = Object.keys(WEB_RENAMES).some((k) => !new RegExp('\\b' + k + '\\b').test(web)) &&
    Object.keys(HOST_RENAMES).some((k) => !new RegExp('\\b' + k + '\\b').test(host));
  check(`${b.name}: the rename actually hit the bundles`, changed);

  let parses = true;
  try { new vm.Script(web); new vm.Script(host); } catch (e) { parses = false; console.log('  ' + e.message.split('\n')[0]); }
  check(`${b.name}: the renamed bundles still parse`, parses);

  check(`${b.name}: connection init anchor survives`,
    count(web, /(?:async\s+)?requestInit\(\)\{/) === 1, count(web, /(?:async\s+)?requestInit\(\)\{/) + '×');
  check(`${b.name}: session component anchor survives`,
    count(web, X.ANCHOR_E_SHAPE) === 1, count(web, X.ANCHOR_E_SHAPE) + '×');
  check(`${b.name}: thinking label anchor survives`,
    count(web, X.ANCHOR_THINK) === 1, count(web, X.ANCHOR_THINK) + '×');
  check(`${b.name}: host dispatch anchor survives`,
    host.split(X.HOST_CASE_INSERT).length - 1 === 1,
    (host.split(X.HOST_CASE_INSERT).length - 1) + '×');
  check(`${b.name}: record copy anchor survives`,
    count(host, X.ANCHOR_THINK_MS) >= 1, count(host, X.ANCHOR_THINK_MS) + '×');
}

console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
process.exit(fails ? 1 : 0);
