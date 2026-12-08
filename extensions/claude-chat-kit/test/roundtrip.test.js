const fs = require('fs');
const vm = require('vm');
const path = require('path');

const HELPERS = require('./helpers');
const EXT = HELPERS.EXT;
const LIVE_DIR = HELPERS.liveExtension();
if (!LIVE_DIR) {
  console.log('SKIP no installed claude-code extension to test against');
  process.exit(0);
}
const LIVE = path.join(LIVE_DIR, 'webview', 'index.js');
const PRISTINE = LIVE + '.ccbak';

let fails = 0;
const check = (n, c, x) => { console.log((c ? 'PASS ' : 'FAIL ') + n + (x ? ' — ' + x : '')); if (!c) fails++; };

const compiled = fs.readFileSync(require('./helpers').ART + '/extension.js', 'utf8') + `
;globalThis.__X = {
  unpatchSurgical, isPatched, countOccurrences,
  PATCH_GEN, MARKER_A, MARKER_B, MARKER_C, MARKER_D,
  ANCHOR_A, ANCHOR_B, ANCHOR_C, ANCHOR_D,
  REPLACE_A, REPLACE_B, MARKER_D, D_INSERT, SESSION_CAPTURE_BODY, findSessionComponent,
  CARD_OPEN, FOREIGN_TAIL, OPEN_HEAD, MARKER_D,
  ANCHOR_THINK, THINK_EXPR, THINK_REPLACE, THINK_TAIL, MARKER_THINK_FN, THINK_FN,
  ANCHOR_THINK_MS, THINK_MS_INSERT, MARKER_THINK_MS, unpatchHost,
  hostPatchCurrent, HOST_CASE_SNIPPET, HOST_MARKER_FN, HOST_FN, HOST_MARKER_CASE, HOST_FN_ANCHOR_SHAPE,
  HOST_GUARD, HOST_GUARD_OPEN, HOST_GUARD_CLOSE,
  HOST_MARKER_CASE_END, HOST_CASE_VERSION, findHostSwitch, hostCaseSnippet,
  HOST_MGR_CAPTURE, HOST_MGR_ANCHOR, HOST_CCG_QUERY,
  MARKER_TPL_SEND, MARKER_TPL_SEND_END, MARKER_TPL_KICK, MARKER_TPL_KICK_END,
  MARKER_TPL_FN, MARKER_TPL_FN_END,
  ANCHOR_TPL_CALL_SHAPE, ANCHOR_TPL_KICK_SHAPE, tplCallReplace, tplKickInsert, TPL_FN,
  applyRowCap, stripRowCap, ROWCAP_MARK, parses, SESSION_SNIPPET,
  MARKER_LOAD, ANCHOR_LOAD_SHAPE, SESSION_LOAD_INSERT
};`;

class EventEmitter {
  constructor() { this._f = []; this.event = (fn) => { this._f.push(fn); return { dispose() {} }; }; }
  fire(v) { for (const f of this._f) f(v); }
  dispose() {}
}
const vscodeApi = {
  EventEmitter,
  ThemeColor: class { constructor(id) { this.id = id; } },
  Uri: { file: (p) => ({ scheme: 'file', fsPath: p }) },
  window: { registerFileDecorationProvider: () => ({ dispose() {} }) },
  workspace: { getConfiguration: () => ({ get: (_k, d) => d }) },
  extensions: { getExtension: () => undefined },
};
const vscodeStub = new Proxy(vscodeApi, { get: (t, k) => (k in t ? t[k] : vscodeApi) });
const sandbox = {
  require: (id) => (id === 'vscode' || id.startsWith('.') ? vscodeStub : require(id)),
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

// ---- the transcript row cap ----------------------------------------------
const CAP_SAMPLE =
  'function f(){return 1}var $a=600,Et0=300,od=100,bt0=10;' +
  'function g(){return Math.max(Et0,$a-$)}' +
  'function Lr($,J){if($.length<=$a)return{messages:$,removedIndices:[]};return 1}';
const raised = X.applyRowCap(CAP_SAMPLE, 1200);
check('the row cap is raised in the official constant',
  raised ===
    'function f(){return 1}' + X.ROWCAP_MARK + 'var $a=1200,Et0=300,od=100,bt0=10;' +
    'function g(){return Math.max(Et0,$a-$)}' +
    'function Lr($,J){if($.length<=$a+(window.__ccRowExtra|0))return{messages:$,removedIndices:[]};return 1}',
  raised.slice(0, 90));
check('spliced rows get their own headroom above the cap',
  raised.includes('if($.length<=$a+(window.__ccRowExtra|0))return{'));
check('the gate is widened even when the bundle already names the variable',
  X.applyRowCap(CAP_SAMPLE + ';window.__ccRowExtra=0;', 1200)
    .includes('if($.length<=$a+(window.__ccRowExtra|0))return{'));
check('raising it twice changes nothing', X.applyRowCap(raised, 1200) === raised);
check('the official value is left alone', X.applyRowCap(CAP_SAMPLE, 600) === CAP_SAMPLE);
check('an unfamiliar bundle is not touched',
  X.applyRowCap('var a=600;', 1200) === 'var a=600;' && X.applyRowCap(CAP_SAMPLE, 4000).includes(`${X.ROWCAP_MARK}var $a=4000,`));
const restored = X.stripRowCap(raised);
check('stripping puts the official value back', restored === CAP_SAMPLE, restored.slice(0, 80));

check('the patch carries a generation marker', /^\/\*cc-changed-files-card-gen\d+\*\/$/.test(X.PATCH_GEN), X.PATCH_GEN);

const live = fs.readFileSync(LIVE, 'utf8');
const livePatched = X.isPatched(live);
// A fresh install has no backup until activation has patched the bundle once;
// the live file is then the pristine baseline itself. Either way the suite
// patches from the official bytes and requires the strip to land back on them.
const pristine = fs.existsSync(PRISTINE)
  ? fs.readFileSync(PRISTINE, 'utf8')
  : (livePatched ? null : live);
if (pristine === null) {
  console.log('SKIP live bundle is patched but left no backup to compare against');
  process.exit(0);
}
console.log('note   live bundle is ' + (livePatched ? 'patched' : 'pristine (not patched yet)'));

const renderer = fs.readFileSync(path.join(EXT, 'media/card-renderer.js'), 'utf8').trim();
/** What activation writes, in the order patchBundles writes it. */
function patch(src) {
  let out = src;
  for (const [anchor, replacement] of [
    [X.ANCHOR_A, X.REPLACE_A], [X.ANCHOR_B, X.REPLACE_B],
  ]) {
    const n = X.countOccurrences(out, anchor);
    if (n === 1) out = out.replace(anchor, replacement);
    else if (X.countOccurrences(pristine, anchor) > 0) check('anchor ' + anchor.slice(0, 26) + ' is unique', false, String(n));
  }
  // The two live insertion points, both matched by shape.
  out = out.replace(/(?:async\s+)?requestInit\(\)\{/, (m) => m + X.D_INSERT);
  const eHit = X.findSessionComponent(out);
  if (eHit) out = out.slice(0, eHit.end) + X.SESSION_CAPTURE_BODY(eHit.caps[0]) + out.slice(eHit.end);
  out = out.replace(X.ANCHOR_LOAD_SHAPE, (m) => m + X.SESSION_LOAD_INSERT);
  out = out.replace(X.ANCHOR_THINK, (m, block, dur, official) =>
    m.slice(0, m.length - official.length) + X.THINK_REPLACE(dur, block, official));
  let tail = '';
  if (!out.includes(X.CARD_OPEN)) tail += '\n;' + renderer;
  if (!out.includes(X.PATCH_GEN)) tail += '\n;' + X.PATCH_GEN;
  if (!out.includes(X.MARKER_THINK_FN)) tail += X.THINK_TAIL;
  const foreign = out.indexOf(X.FOREIGN_TAIL);
  if (tail) {
    if (foreign >= 0) {
      const cut = out.lastIndexOf('\n;', foreign);
      const at = cut >= 0 ? cut : foreign;
      out = out.slice(0, at) + tail + out.slice(at);
    } else {
      out = out.replace(/\s*$/, '') + tail + '\n';
    }
  }
  return out;
}

const onDisk = livePatched ? live : patch(pristine);

check('live bundle carries a generation marker',
  /\/\*cc-changed-files-card-gen\d+\*\//.test(onDisk),
  (onDisk.match(/\/\*cc-changed-files-card-gen\d+\*\//g) || []).join(','));
check('backup is pristine', !X.isPatched(pristine), JSON.stringify(pristine.slice(-40)));

const stripped = X.unpatchSurgical(onDisk);
check('surgical strip removes every marker',
  !X.isPatched(stripped) && !/cc-cf-|cc-changed-files-card|cc-chat-polish/.test(stripped),
  (stripped.match(/cc-cf-|cc-changed-files-card|cc-chat-polish/g) || []).slice(0, 6).join(','));
check('surgical strip keeps the foreign segment',
  stripped.includes(X.FOREIGN_TAIL) === onDisk.includes(X.FOREIGN_TAIL));
check('surgical strip leaves the anchors intact',
  [X.ANCHOR_A, X.ANCHOR_B, X.ANCHOR_D].every(
    (a) => X.countOccurrences(pristine, a) === 0 || X.countOccurrences(stripped, a) === 1),
  [X.ANCHOR_A, X.ANCHOR_B, X.ANCHOR_D]
    .map((a) => X.countOccurrences(pristine, a) + '->' + X.countOccurrences(stripped, a)).join(','));
// The ui-tweaks segment is simply appended: stripping must not touch it and
// must not touch anything that preceded it.
check('strip lands on the pristine backup (nothing eaten)',
  stripped.trimEnd().startsWith(pristine.trimEnd()),
  JSON.stringify({ stripped: stripped.length, pristine: pristine.length }));
if (stripped.includes(X.FOREIGN_TAIL)) {
  check('only the foreign segment is left over',
    X.countOccurrences(stripped, 'window.__ccStweaksOpts') >= 1 && stripped.length - pristine.trimEnd().length < 20000,
    String(stripped.length - pristine.trimEnd().length));
} else {
  console.log('note   the live bundle carries no ui-tweaks segment');
}

// --- re-patch with the new generation, as activation would -------------------
let out = patch(stripped);

check('re-patched bundle carries the new generation', out.includes(X.PATCH_GEN));
// The store is captured inside its own loadFromServer, so a surface that never
// renders the user-message component (a full-editor tab opened by the template
// handoff) still has __ccSession for "Load earlier".
check('the store is captured before the official load runs',
  X.countOccurrences(out, X.MARKER_LOAD) === 1 &&
    out.includes('loadFromServer(e){' + X.MARKER_LOAD + 'try{window.__ccSession=this;}catch(e){}'),
  String(X.countOccurrences(out, X.MARKER_LOAD)));
check('the thinking label falls back to the stored duration',
  X.countOccurrences(out, '/*cc-think*/ccThinkLabel(') === 1 &&
  X.countOccurrences(out, 'function ccThinkLabel') === 1,
  String(X.countOccurrences(out, '/*cc-think*/ccThinkLabel(')));
// ---- the label itself: live number, restored number, or nothing ---------
const thinkLabel = new Function(X.THINK_FN + ';return ccThinkLabel;')();
check('a live duration under a second reads in milliseconds',
  thinkLabel(302, null) === 'Thought for 302ms', thinkLabel(302, null));
check('a live duration over a second reads in seconds',
  thinkLabel(3020, null) === 'Thought for 3s', thinkLabel(3020, null));
check('a restored block uses the duration on the record',
  thinkLabel(null, { thinkingDurationMs: 1500 }) === 'Thought for 2s',
  thinkLabel(null, { thinkingDurationMs: 1500 }));
check('no duration at all still says Thinking',
  thinkLabel(null, {}) === 'Thinking' && thinkLabel(null, null) === 'Thinking');
check('a zero duration is not reported as a measurement',
  thinkLabel(0, null) === 'Thinking', thinkLabel(0, null));

check('the thinking patch round-trips to the stripped baseline',
  X.unpatchSurgical(out).trimEnd() === stripped.trimEnd(),
  JSON.stringify(X.unpatchSurgical(out).length - stripped.trimEnd().length));
check('re-patched bundle embeds the current renderer',
  out.includes('data-ccf-rail') && out.includes('ccf-rail-pulse') && out.includes('scaleX('));
// The rewind entry is anchored on structure; a future rename of the official
// option must not take it out of the patched bundle again.
check('re-patched bundle places the rewind entry by structure',
  out.includes('injectRewindOption') && out.includes('popupOption_') &&
  !out.includes('var FORK_LABEL'), String(out.includes('var FORK_LABEL')));
check('the rail is embedded exactly once',
  X.countOccurrences(out, 'function railStyles') === 1 && X.countOccurrences(out, 'data-ccf-tip') >= 2,
  String(X.countOccurrences(out, 'function railStyles')));
if (out.includes(X.FOREIGN_TAIL)) {
  check('our tail sits before the foreign segment',
    out.indexOf('data-ccf-rail') < out.indexOf(X.FOREIGN_TAIL));
}
// The gate the installer uses, not a plain `vm.Script`: 2.1.332's bundle is an
// ES module with `import.meta.url`, and the classic parser called that broken.
// `parses` is read from the compiled extension so the suite tests the fix.
const parseErr = HELPERS.parseError(out);
check('re-patched bundle parses', parseErr === null, parseErr || undefined);
const xParseErr = X.parses(out);
check('the installer gate accepts the re-patched module bundle', xParseErr === true);

const twice = X.unpatchSurgical(out);
check('a re-patched bundle strips back to the same baseline', twice.trimEnd() === stripped.trimEnd(),
  twice.trimEnd() === stripped.trimEnd() ? undefined :
    JSON.stringify({ gen8: twice.length, stripped: stripped.trimEnd().length }));
check('that baseline is the pristine bundle', twice.trimEnd().startsWith(pristine.trimEnd()));
check('markers are gone after stripping the new generation', !X.isPatched(twice));

// A stale host body must not count as current, or the host stays at whatever
// was patched first while the webview keeps updating.
const staleHost = X.HOST_MARKER_CASE + 'old-case' + X.HOST_MARKER_FN + 'function old(){}' + 'function fr1($,J,Q){';
check('an older host body is not current', X.hostPatchCurrent(staleHost) === false);
// The anchor that follows the block is the official build's, not ours: the
// minifier renames its parameters every release, and judging "is this patch
// current" by that spelling made 2.1.311 look unfinished forever, which
// re-patched it and asked for a reload on every window start.
const hostWithNewSignature =
  X.MARKER_THINK_MS + X.HOST_MARKER_CASE + X.HOST_CASE_VERSION + X.HOST_CASE_SNIPPET +
  X.HOST_MARKER_CASE_END + X.HOST_MARKER_FN + X.HOST_FN + X.HOST_GUARD + X.HOST_MGR_CAPTURE +
  '.with({query:' + X.HOST_CCG_QUERY + '})' + 'function fr1($,J){';
check('a host carrying the current body is current, whatever the next function is called',
  X.hostPatchCurrent(hostWithNewSignature) === true);

// ---- the host helper anchor survives the official minifier ---------------
// 2.1.311 renamed the parameters and made the function async; inserting in
// front of "function fr1(" instead of "async function fr1(" split the keyword
// from the declaration and produced a bundle that would not parse.
const asyncHost = 'x();async function fr1($,J){y()}';
const asyncMatch = X.HOST_FN_ANCHOR_SHAPE.exec(asyncHost);
check('the helper anchor includes a leading async',
  !!asyncMatch && asyncMatch.index === 4 && asyncMatch[0] === 'async function fr1($,J){',
  asyncMatch && asyncMatch[0]);
const inserted = asyncHost.slice(0, asyncMatch.index) + X.HOST_MARKER_FN + X.HOST_FN + X.HOST_GUARD + asyncMatch[0] +
  asyncHost.slice(asyncMatch.index + asyncMatch[0].length);
check('the patched async host still parses', (() => { try { new Function(inserted.replace(/\bawait\b/g, '')); return true; } catch (e) { console.log('  syntax: ' + e.message); return false; } })());
check('and the next activation sees it as current',
  X.hostPatchCurrent(X.MARKER_THINK_MS + X.HOST_MARKER_CASE + X.HOST_CASE_VERSION +
    X.HOST_CASE_SNIPPET + X.HOST_MARKER_CASE_END + X.HOST_MGR_CAPTURE +
    '.with({query:' + X.HOST_CCG_QUERY + '})' + inserted) === true);

// ---- the template-tab inserts ---------------------------------------------
// Both pieces wrap captured minified names, so the checks build them against
// a synthetic call-site / prefill spelling and require the markers to delimit
// them exactly (that is what the strip relies on).
const callLine = 'await $.send(K1,B,k1,{kind:"human"},{inlinePastes:Y1}),N1()';
const callHit = X.ANCHOR_TPL_CALL_SHAPE.exec(callLine);
check('the tpl-call anchor matches its shape',
  !!callHit && callHit.slice(1).join(',') === '$,K1,B,k1,{inlinePastes:Y1},Y1', callHit && callHit[0]);
const callWrapped = callHit
  ? X.tplCallReplace(callHit[1], callHit[2], callHit[3], callHit[4], callHit[5], callHit[6])
  : '';
check('the wrapped call parses inside the handler', (() => {
  try {
    new Function('$', 'K1', 'B', 'k1', 'Y1', 'N1', 'ccTplAsk',
      'return (async()=>{' + callWrapped + ',N1()})');
    return true;
  } catch (e) { console.log('  syntax: ' + e.message); return false; }
})());
check('stripping the wrap restores the official call', (() => {
  const restored = ('x;(async()=>{' + callWrapped + '})')
    .replace(/await \(await ccTplAsk\([A-Za-z_$][\w$]*,[A-Za-z_$][\w$]*,[A-Za-z_$][\w$]*,[A-Za-z_$][\w$]*\)\)\?void 0:([A-Za-z_$][\w$]*)\.send\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*),\{kind:"human"\},(\{inlinePastes:[A-Za-z_$][\w$]*[^{}]*\})\)/g,
      'await $1.send($2,$3,$4,{kind:"human"},$5)');
  return restored === 'x;(async()=>{await $.send(K1,B,k1,{kind:"human"},{inlinePastes:Y1})})';
})());
check('the ccTplAsk helper parses and is marker-delimited', (() => {
  try { new Function(X.TPL_FN); return true; } catch (e) { console.log('  syntax: ' + e.message); return false; }
})());
const kickLine = 'i(()=>{if(s4)q.current?.setInputText(s4),$.initialPrompt.value=void 0},[$,s4])';
const kickHit = X.ANCHOR_TPL_KICK_SHAPE.exec(kickLine);
check('the tpl-kick anchor matches its shape', !!kickHit && kickHit[1] === 'q' && kickHit[3] === '$',
  kickHit && kickHit.slice(1).join(','));
const kickIns = kickHit ? X.tplKickInsert(kickHit[1], kickHit[2], kickHit[3]) : '';
check('the kick insert is marker-delimited',
  kickIns.startsWith(X.MARKER_TPL_KICK) && kickIns.endsWith(X.MARKER_TPL_KICK_END));
check('the kick insert parses inside the effect', (() => {
  try {
    new Function(kickLine.replace(
      'q.current?.setInputText(s4),$.initialPrompt.value=void 0',
      'q.current?.setInputText(s4),$.initialPrompt.value=void 0' + kickIns,
    ));
    return true;
  } catch (e) { console.log('  syntax: ' + e.message); return false; }
})());

// ---- the appended tail, in the exact order patchBundles writes it ---------
// card → generation → think helpers → tpl helpers → polish. A strip that eats
// one byte of a neighbour's separator (the tpl block sits right before the
// polish segment) leaves the polish splice unable to match — assert the
// layout strips back byte-for-byte.
const tailLayout =
  'PREFIX' +
  '\n;/*cc-changed-files-card-start*/BODY/*cc-changed-files-card-end*/' +
  '\n;/*cc-changed-files-card-gen55*/' +
  '\n;/*cc-think-fn*/THINKBODY/*cc-think-fn-end*/' +
  '\n;/*cc-tpl-fn*/TPLBODY/*cc-tpl-fn-end*/' +
  // Activation writes the layer flag in front of the polish segment, outside
  // its markers; the strip has to take it too or the restore leaves it behind.
  '\n;window.__ccCfMarksOnly=0;\n/*cc-chat-polish-start*/POLISHBODY/*cc-chat-polish-end*/\n';
const tailStripped = X.unpatchSurgical(tailLayout);
check('the appended tail strips back to the prefix byte-for-byte',
  tailStripped === 'PREFIX\n', JSON.stringify(tailStripped.slice(0, 80)));

// ---- the dispatcher switch, whatever the message local is called ---------
const switchHost = 'class A{async processRequest($q,$j){switch($q.request.type){case"init":{return 1}}}}';
const sw = X.findHostSwitch(switchHost);
check('the dispatcher switch is found through the method and .request.type',
  !!sw && switchHost.slice(sw.at, sw.at + 10) === 'case"init"', sw && String(sw.at));
check('the snippet follows the build\'s own message local',
  X.hostCaseSnippet('$q').includes('$q.request.files') && !X.hostCaseSnippet('$q').includes('$.request'),
  X.hostCaseSnippet('$q').slice(0, 40));
check('a second dispatcher is refused rather than guessed at',
  X.findHostSwitch(switchHost + switchHost) === null);
check('a dead protocol case is not needed', !switchHost.includes('open_file_diffs'));
const swHead = switchHost.slice(0, sw.at) + X.HOST_MARKER_CASE + X.HOST_CASE_VERSION +
  X.hostCaseSnippet(sw.local) + X.HOST_MARKER_CASE_END + switchHost.slice(sw.at);
check('the case block sits at the head of the dispatcher switch',
  swHead.includes(
    'switch($q.request.type){/*cc-cf-host-case*/' + X.HOST_CASE_VERSION + 'case"cc_review"',
  ),
  swHead.slice(sw.at - 20, sw.at + 60));
check('stripping the block restores the official text byte for byte',
  X.unpatchHost(swHead) === switchHost, JSON.stringify(X.unpatchHost(swHead).slice(0, 80)));

// 2.1.332 opens the discriminant with the trust gate as a comma expression:
// `switch(this.refuseHostRequest(e.request),e.request.type){`. The anchor must
// still land on the case head, and the strip must not depend on the prefix.
const switchHostGated =
  'class A{async processRequest(e,t){switch(this.refuseHostRequest(e.request),e.request.type){case"init":{return 1}}}}';
const swGated = X.findHostSwitch(switchHostGated);
check('the gated comma-expression switch is found too',
  !!swGated && swGated.local === 'e' &&
    switchHostGated.slice(swGated.at, swGated.at + 10) === 'case"init"',
  swGated && (swGated.local + ' @' + swGated.at));
if (swGated) {
  const gatedHead = switchHostGated.slice(0, swGated.at) + X.HOST_MARKER_CASE + X.HOST_CASE_VERSION +
    X.hostCaseSnippet(swGated.local) + X.HOST_MARKER_CASE_END + switchHostGated.slice(swGated.at);
  check('the case block lands after the gated discriminant',
    gatedHead.includes('e.request.type){/*cc-cf-host-case*/' + X.HOST_CASE_VERSION + 'case"cc_review"'),
    gatedHead.slice(swGated.at - 40, swGated.at + 40));
  check('stripping the gated block restores the official text',
    X.unpatchHost(gatedHead) === switchHostGated);
}
check('a switch on another request field is not the dispatcher',
  X.findHostSwitch('switch(e.request.kind){case"x":{}}') === null);

// ---- the page always names its session -----------------------------------
// A tab restored from the sidebar can load its transcript before requestInit
// installs the getSession wrapper, so the captured `window.__ccSessionId` can
// stay unset. The session store's own `sessionId` signal is the authoritative
// name, and without it the host cannot serve the page's cards at all.
const sent = [];
const transport = {
  __ccGsHooked: 0,
  getSession: () => Promise.resolve({ messages: [] }),
  sendRequest: (req) => { sent.push(req); return Promise.resolve({}); },
};
const bridgeWindow = {};
new Function('window', X.SESSION_SNIPPET).call(transport, bridgeWindow);
check('the bridge installs a session resolver', typeof bridgeWindow.__ccSid === 'function');
bridgeWindow.__ccSession = { sessionId: { value: 'store-session-1' } };
bridgeWindow.__ccSessionId = 'captured-stale';
bridgeWindow.__ccCards(0);
check('a card request uses the session store id, not the stale copy',
  sent[0] && sent[0].sessionId === 'store-session-1', JSON.stringify(sent[0]));
bridgeWindow.__ccSession = undefined;
bridgeWindow.__ccSessionId = 'captured-2';
bridgeWindow.__ccCardCap();
check('without a store the captured id is the fallback',
  sent[1] && sent[1].sessionId === 'captured-2', JSON.stringify(sent[1]));
bridgeWindow.__ccSessionId = undefined;
bridgeWindow.__ccToolTimes(0);
check('with neither, the request goes out unnamed and the host resolves the channel',
  sent[2] && sent[2].sessionId === undefined, JSON.stringify(sent[2]));

// ---- the record copy keeps the thinking duration -------------------------
const normSite =
  'return{type:$.type,uuid:$.uuid,session_id:$.sessionId,message:$.message,parent_tool_use_id:J??null,parent_agent_id:Q??null,...$.x}';
const normPatched = normSite.replace(X.ANCHOR_THINK_MS, (m, r) => m + X.THINK_MS_INSERT(r));
check('the host record copy carries the thinking duration',
  normPatched.includes(X.MARKER_THINK_MS + 'thinkingDurationMs:$.thinkingDurationMs,'), normPatched.slice(0, 120));
check('and stripping puts the official shape back', X.unpatchHost(normPatched) === normSite);

console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
process.exit(fails ? 1 : 0);

// ---- the guard runs the cleanup helper, not its own copy of the strip -----
// The inserted text must parse, and when the extension is missing from the
// registry it must hand the work to the installed helper with --soft. A helper
// that predates --soft is refused rather than handed a full uninstall.
{
  let called = null;
  const stubVscode = {
    extensions: { getExtension: () => undefined },
    window: { showInformationMessage: () => ({ then() {} }) },
    commands: {},
  };
  const runGuard = (helperText) => {
    called = null;
    const sandbox = {
      require: (id) => {
        if (id === 'vscode') return stubVscode;
        if (id === 'child_process') {
          return {
            execFile: (file, args, opts, cb) => {
              called = { file, args, opts };
              cb(null, '[claude-chat-kit] stripped patch from 9.9.9 webview\n');
            },
          };
        }
        if (id === 'fs') return { readFileSync: () => helperText, appendFileSync: () => {} };
        return require(id);
      },
      process: { execPath: '/tmp/fake-node', env: {}, pid: 4242 },
      setTimeout: (fn) => fn(),
      console,
    };
    sandbox.globalThis = sandbox;
    vm.runInNewContext(X.HOST_GUARD, sandbox);
    return called;
  };
  check('the guard text parses', (() => { try { new vm.Script(X.HOST_GUARD); return true; } catch (e) { console.log('  syntax: ' + e.message); return false; } })());
  check('a current helper is asked for --soft with this pid',
    (() => { const c = runGuard('//--soft\n'); return !!c && c.args[1] === '--soft' && c.args[3] === '4242' &&
      c.opts.env.ELECTRON_RUN_AS_NODE === '1'; })());
  check('an old helper without --soft is not run', runGuard('#!/usr/bin/env node\nremovePlugin();\n') === null);
}
check('an extension that is still enabled leaves the helper alone', (() => {
  let ran = false;
  const sandbox = {
    require: (id) => {
      if (id === 'vscode') return { extensions: { getExtension: () => ({ id: 'phoebechibi.claude-chat-kit' }) } };
      if (id === 'child_process') return { execFile: () => { ran = true; } };
      return require(id);
    },
    process: { execPath: '/x', env: {}, pid: 1 },
    setTimeout: (fn) => fn(),
    console,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(X.HOST_GUARD, sandbox);
  return !ran;
})());
