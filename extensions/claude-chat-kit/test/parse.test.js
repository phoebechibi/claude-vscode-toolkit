// The syntax gate in front of every bundle write. 2.1.332 loads the webview as
// `<script type="module">` and carries `import.meta.url`; a classic `vm.Script`
// rejects that token as "outside a module", so the gate called the pristine
// bundle broken and rolled back every patch of that build. These checks pin the
// gate to the engine the bundle actually runs in, without letting a real
// syntax error through.
//
//   bash test/run.sh parse
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const { ART } = require('./helpers');
const compiled = fs.readFileSync(path.join(ART, 'extension.js'), 'utf8') +
  ';globalThis.__X={parses};';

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
const { parses } = sandbox.__X;
const vm_script = (code) => { try { new vm.Script(code); return true; } catch { return false; } };

const MODULE_BUNDLE =
  'const u = new URL("./x.js", import.meta.url);\n' +
  'const ready = async () => { await Promise.resolve(); return u.href; };\n' +
  'window.__ready = ready;\n';

check('a classic script bundle parses', parses('var a=1;function f(){return a}'));
check('a module bundle with import.meta parses',
  parses('const u=new URL("x",import.meta.url).href;window.__u=u'),
  'the 2.1.332 regression');
check('import.meta is accepted in every expression position',
  parses('var a=import.meta,b={u:import.meta.url},c=()=>import.meta.url;'));
check('top-level await parses', parses('const x=await Promise.resolve(1);'));
check('a real syntax error still fails', parses('function f({') === false);
check('an unbalanced insertion still fails',
  parses('var a=1;function f(){return 1') === false,
  'the gate must not turn into a rubber stamp');
check('a stray template backtick still fails', parses('var a=`x;') === false);
check('the gate is stricter than nothing on the same text',
  vm_script(MODULE_BUNDLE) === false && parses(MODULE_BUNDLE) === true,
  'classic script rejects a module; the gate accepts it');

console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
process.exit(fails ? 1 : 0);
