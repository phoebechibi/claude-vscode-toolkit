// Re-minification regression: rename every binding in the pristine official
// bundles (parameters, variables, function names) and assert the anchors still
// resolve exactly once. This is the closest thing to running the patch against
// a future release without waiting for one.
//
// Property names, keywords and anything inside a string are left alone, so the
// mutant is a bundle a minifier could actually have produced.
//
//   bash test/run.sh remint
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const { ART, parseError } = require('./helpers');
const ts = require('typescript');

let fails = 0;
const check = (n, c, x) => {
  console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : ''));
  if (!c) fails++;
};

// ---- the finders, exactly as the extension compiles them ------------------
const compiled = fs.readFileSync(path.join(ART, 'extension.js'), 'utf8') +
  ';globalThis.__X={ANCHOR_D_SHAPE,ANCHOR_THINK,ANCHOR_THINK_MS,HOST_SWITCH_SHAPE,' +
  'HOST_SWITCH_SHAPE_LOOSE,HOST_CASE_INSERT,findSessionComponent,findHostSwitch,applyRowCap,' +
  'ANCHOR_TPL_CALL_SHAPE,ANCHOR_TPL_KICK_SHAPE,HOST_MGR_ANCHOR};';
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

const count = (s, re) => (s.match(new RegExp(re.source, 'g')) || []).length;

// ---- rename every binding ------------------------------------------------
function collectPattern(name, out) {
  if (!name) return;
  if (ts.isIdentifier(name)) {
    out.add(name.text);
    return;
  }
  for (const el of name.elements || []) collectPattern(el.name, out);
}

function bindingNames(sf) {
  const out = new Set();
  const visit = (node) => {
    if (ts.isParameter(node) || ts.isVariableDeclaration(node) || ts.isBindingElement(node)) {
      collectPattern(node.name, out);
    } else if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) {
      if (node.name && ts.isIdentifier(node.name)) out.add(node.name.text);
    } else if (ts.isCatchClause(node) && node.variableDeclaration) {
      collectPattern(node.variableDeclaration.name, out);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

// Property names are not bindings: renaming `x.type` changes the program in a
// way a minifier never does, and the point is to emulate one.
function isPropertyName(node, parent) {
  if (!parent) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return true;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return true;
  if (ts.isMethodDeclaration(parent) && parent.name === node) return true;
  if (ts.isPropertyDeclaration(parent) && parent.name === node) return true;
  if (ts.isPropertySignature(parent) && parent.name === node) return true;
  if (ts.isQualifiedName(parent)) return true;
  return false;
}

function remint(src, file) {
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, false, ts.ScriptKind.JS);
  const names = bindingNames(sf);
  const map = new Map();
  let n = 0;
  for (const name of names) map.set(name, 'zqzz' + ++n);
  const edits = [];
  const visit = (node, parent) => {
    if (ts.isIdentifier(node) && map.has(node.text) && !isPropertyName(node, parent)) {
      edits.push([node.getStart(sf), node.getEnd(), map.get(node.text)]);
    }
    ts.forEachChild(node, (child) => visit(child, node));
  };
  visit(sf, null);
  // One linear splice: 100k+ individual slices on a 6 MB string is O(n²).
  const parts = [];
  let last = 0;
  for (const [a, b, to] of edits) {
    if (a < last) continue;
    parts.push(src.slice(last, a), to);
    last = b;
  }
  parts.push(src.slice(last));
  return { out: parts.join(''), renamed: map.size };
}

const roots = ['.vscode', '.vscode-insiders', '.cursor']
  .map((d) => path.join(os.homedir(), d, 'extensions'))
  .filter((d) => fs.existsSync(d));
const builds = [];
for (const root of roots) {
  for (const name of fs.readdirSync(root)) {
    if (!name.startsWith('anthropic.claude-code-')) continue;
    const w = path.join(root, name, 'webview', 'index.js.ccbak');
    const h = path.join(root, name, 'extension.js.ccbak');
    if (fs.existsSync(w) && fs.existsSync(h)) builds.push({ name, w, h });
  }
}
if (!builds.length) {
  console.log('SKIP no installed claude-code build with a pristine backup');
  process.exit(0);
}

for (const b of builds) {
  const webSrc = fs.readFileSync(b.w, 'utf8');
  const hostSrc = fs.readFileSync(b.h, 'utf8');
  const t0 = Date.now();
  const web = remint(webSrc, b.w);
  const host = remint(hostSrc, b.h);
  const ms = Date.now() - t0;

  check(`${b.name}: every binding was renamed (${web.renamed} web, ${host.renamed} host, ${ms}ms)`,
    web.renamed > 1000 && host.renamed > 1000);

  // Module-shaped (2.1.332 has `import.meta.url`), so use the ESM-aware gate.
  const webParse = parseError(web.out);
  const hostParse = parseError(host.out);
  if (webParse) console.log('  web: ' + webParse.split('\n')[0]);
  if (hostParse) console.log('  host: ' + hostParse.split('\n')[0]);
  check(`${b.name}: the renamed bundles still parse`, webParse === null && hostParse === null);

  // ---- the anchors the patch needs, measured on the renamed text --------
  check(`${b.name}: connection init anchor`,
    count(web.out, X.ANCHOR_D_SHAPE) === 1, count(web.out, X.ANCHOR_D_SHAPE) + '×');
  check(`${b.name}: session component finder`, X.findSessionComponent(web.out) !== null);
  check(`${b.name}: thinking label anchor`,
    count(web.out, X.ANCHOR_THINK) === 1, count(web.out, X.ANCHOR_THINK) + '×');
  check(`${b.name}: dispatcher switch`, X.findHostSwitch(host.out) !== null);
  // 2.1.337 built the record in two places and 2.1.339 folded them into one,
  // so the count is the pristine build's own, measured through the rename.
  const thinkMsSrc = count(hostSrc, X.ANCHOR_THINK_MS);
  check(`${b.name}: record copy anchor`,
    thinkMsSrc > 0 && count(host.out, X.ANCHOR_THINK_MS) === thinkMsSrc,
    count(host.out, X.ANCHOR_THINK_MS) + '× of ' + thinkMsSrc);
  // The legacy insertion point disappeared in 2.1.337 (`open_file_diffs` is
  // gone), so only require it where the pristine build still carries it; the
  // dispatcher itself is the real requirement, checked above.
  if (count(hostSrc, X.HOST_CASE_INSERT) === 1) {
    check(`${b.name}: host dispatch protocol still present`,
      host.out.split(X.HOST_CASE_INSERT).length - 1 === 1);
  }
  // The template-tab anchors ride on property names and body shapes, which
  // the rename pass leaves alone — on a renamed build they must still be
  // exactly-one, since applyShapeOnce refuses ambiguity.
  check(`${b.name}: template call-site anchor`,
    count(web.out, X.ANCHOR_TPL_CALL_SHAPE) === 1, count(web.out, X.ANCHOR_TPL_CALL_SHAPE) + '×');
  check(`${b.name}: template kick anchor`,
    count(web.out, X.ANCHOR_TPL_KICK_SHAPE) === 1, count(web.out, X.ANCHOR_TPL_KICK_SHAPE) + '×');
  check(`${b.name}: host manager capture anchor`,
    host.out.split(X.HOST_MGR_ANCHOR).length - 1 === 1,
    (host.out.split(X.HOST_MGR_ANCHOR).length - 1) + '×');

  // ---- the row cap is raised AND its gate widened on the renamed text ---
  const capped = X.applyRowCap(web.out, 1200);
  check(`${b.name}: row cap raised after re-minification`,
    capped !== web.out && capped.includes('+(window.__ccRowExtra|0)'),
    capped === web.out ? 'not raised' : (capped.includes('+(window.__ccRowExtra|0)') ? 'ok' : 'gate not widened'));

  // ---- what the minifier actually did to us in 2.1.311 -------------------
  if (b.name.includes('2.1.311')) {
    check('the old literal fr1 signature is gone (2.1.311 made it async)',
      count(hostSrc, /function fr1\(\$,J,Q\)\{/) === 0);
    check('the old Zb1 component name is gone', webSrc.includes('function Zb1(') === false);
  }
}

console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
process.exit(fails ? 1 : 0);
