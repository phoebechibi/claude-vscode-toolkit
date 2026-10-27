// Anchor regression: every official build installed on this machine must still
// offer the spots the patch is inserted into. This is the test that would have
// caught 2.1.311 renaming fr1's parameters and the session component (Zb1→Ab1).
//
// The pristine `.ccbak` is preferred; an unpatched live file is used when the
// backup is absent. A build we cannot read unpatched is skipped, not guessed at.
//
//   bash test/run.sh anchors
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const { ART } = require('./helpers');
const compiled = fs.readFileSync(path.join(ART, 'extension.js'), 'utf8') +
  ';globalThis.__X={ANCHOR_D_SHAPE,ANCHOR_THINK,ANCHOR_THINK_MS,HOST_CASE_INSERT,isPatched,isHostPatched,findSessionComponent,findHostSwitch,ANCHOR_TPL_CALL_SHAPE,ANCHOR_TPL_KICK_SHAPE,HOST_MGR_ANCHOR};';

let fails = 0;
const check = (n, c, x) => {
  console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : ''));
  if (!c) fails++;
};

class EE { constructor() { this.event = () => () => ({ dispose() {} }); } fire() {} dispose() {} }
const api = {
  EventEmitter: EE,
  ThemeColor: class {},
  Uri: { file: (p) => ({ fsPath: p }) },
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

const D_SHAPE = /(?:async\s+)?requestInit\(\)\{/;
const count = (s, re) => (s.match(new RegExp(re.source, 'g')) || []).length;

// The backup is the official bytes; the live file is pristine only when our
// markers are absent (it may be patched by an older generation we cannot
// strip reliably, and a strip failure would look like a missing anchor).
function pristine(file, patched) {
  const bak = file + '.ccbak';
  if (fs.existsSync(bak)) return fs.readFileSync(bak, 'utf8');
  const cur = fs.readFileSync(file, 'utf8');
  return patched(cur) ? null : cur;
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
    if (fs.existsSync(w) && fs.existsSync(h)) builds.push({ name, w, h });
  }
}

if (!builds.length) {
  console.log('SKIP no installed claude-code build to check');
  process.exit(0);
}

for (const b of builds) {
  const web = pristine(b.w, X.isPatched);
  const host = pristine(b.h, X.isHostPatched);
  if (!web || !host) {
    console.log('SKIP ' + b.name + ': no pristine copy (' + (web ? '' : 'webview ') + (host ? '' : 'host') + ')');
    continue;
  }
  const d = count(web, X.ANCHOR_D_SHAPE);
  const e = X.findSessionComponent(web) ? 1 : 0;
  const h = X.findHostSwitch(host) ? 1 : 0;
  const n = count(host, X.ANCHOR_THINK_MS);
  const t = count(web, X.ANCHOR_THINK);
  const ts = count(web, X.ANCHOR_TPL_CALL_SHAPE);
  const tk = count(web, X.ANCHOR_TPL_KICK_SHAPE);
  // A plain string, not a regex: count it literally.
  const mg = host.split(X.HOST_MGR_ANCHOR).length - 1;
  check(`${b.name}: connection init anchor`, d === 1, d + '×');
  check(`${b.name}: session component anchor`, e === 1, e + '×');
  check(`${b.name}: thinking label anchor`, t === 1, t + '×');
  check(`${b.name}: host dispatcher switch`, h === 1, h + '×');
  check(`${b.name}: record copy anchor`, n >= 1, n + '×');
  check(`${b.name}: template call-site anchor`, ts === 1, ts + '×');
  check(`${b.name}: template kick anchor`, tk === 1, tk + '×');
  check(`${b.name}: host manager capture anchor`, mg === 1, mg + '×');
}

console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
process.exit(fails ? 1 : 0);
