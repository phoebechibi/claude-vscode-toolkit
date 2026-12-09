const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const EXT = require('./helpers').EXT;
const asset = path.join(EXT, 'assets/chat-kit-cleanup.cjs');
const text = fs.readFileSync(asset, 'utf8');
const cut = text.indexOf('if (SOFT) {');
if (cut < 0) throw new Error('invocation marker missing');
const m = new Module(asset);
m.filename = asset;
m.paths = Module._nodeModulePaths(path.dirname(asset));
m._compile(text.slice(0, cut) + '\nmodule.exports={stripBundle,stripHost};\n', asset);
const { stripBundle, stripHost } = m.exports;

const M = {
  A: '/*cc-cf-open-a*/', B: '/*cc-cf-open-b*/', C: '/*cc-cf-open-c*/', D: '/*cc-cf-open-d*/',
  GEN2: '/*cc-changed-files-card-gen2*/', GEN3: '/*cc-changed-files-card-gen3*/', GEN4: '/*cc-changed-files-card-gen4*/',
  CO: '/*cc-changed-files-card-start*/', CC: '/*cc-changed-files-card-end*/',
  PO: '/*cc-chat-polish-start*/', PC: '/*cc-chat-polish-end*/',
  FOREIGN: '/*cc-session-tweaks-start*/',
};
const OUR = /cc-cf-open|cc-cf-diffs|cc-changed-files-card|cc-chat-polish/;

let fails = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : ''));
  if (!cond) fails++;
}

// -- 1. strip the bundle that is actually installed today (0.5-era patch) ---
const HELPERS = require('./helpers');
const LIVE_DIR = HELPERS.liveExtension();
if (!LIVE_DIR) {
  console.log('SKIP no installed claude-code extension to test against');
  process.exit(0);
}
const LIVE_W = path.join(LIVE_DIR, 'webview/index.js');
const live = fs.readFileSync(LIVE_W, 'utf8');
const livePatched = OUR.test(live);
console.log('note   live bundle is ' + (livePatched ? 'patched' : 'pristine (not patched yet)'));
const liveStripped = stripBundle(live);
check('live strips clean', !OUR.test(liveStripped),
  (liveStripped.match(/cc-cf-open|cc-cf-diffs|cc-changed-files-card|cc-chat-polish/g) || []).join(','));
check('no bridge assignment survives the live strip',
  !/window\.__(?:ccFileOpen|ccReviewFiles|ccFileStats|ccHistory|ccRewind)=/.test(liveStripped),
  (liveStripped.match(/window\.__cc[A-Za-z]+=/g) || []).join(',') || 'clean');
check('live keeps ui-tweaks', liveStripped.includes('cc-session-tweaks-end') && liveStripped.includes('__ccStweaksOpts'));
check('live stripped ends with newline', /\n$/.test(liveStripped), JSON.stringify(liveStripped.slice(-6)));
const liveErr = HELPERS.parseError(liveStripped);
check('live stripped parses', liveErr === null, liveErr || undefined);
fs.writeFileSync(HELPERS.ART + '/live-stripped.js', liveStripped);

// -- 2. build a full 0.6 patch, then strip it back -------------------------
const src = fs.readFileSync(path.join(EXT, 'src/extension.ts'), 'utf8');
function konst(name) {
  const re = new RegExp('const ' + name + ' =([\\s\\S]*?);\\n', 'm');
  const hit = re.exec(src);
  if (!hit) throw new Error('missing ' + name);
  return eval(hit[1]);
}
const ANCHOR = {
  A: konst('ANCHOR_A'), B: konst('ANCHOR_B'), C: konst('ANCHOR_C'), D: konst('ANCHOR_D'),
};
const OPEN = konst('OPEN_SNIPPET');
const REVIEW = konst('REVIEW_V1_SNIPPET') + konst('STATS_SNIPPET') + konst('HISTORY_SNIPPET');
const REWIND = konst('REWIND_SNIPPET');
const CH = konst('CHANNEL_SNIPPET') + konst('SESSION_SNIPPET');
const GEN = konst('PATCH_GEN');
const card = fs.readFileSync(path.join(EXT, 'media/card-renderer.js'), 'utf8').trim();
// Exactly what activation writes: the layer flag in front of the segment.
const polish = 'window.__ccCfMarksOnly=0;\n' +
  fs.readFileSync(path.join(EXT, 'media/chat-polish.js'), 'utf8').trim();

// A fresh install has no backup yet (activation writes one when it patches);
// the live file is then the pristine baseline itself. A live bundle that is
// patched but has no backup leaves nothing to compare against, so skip.
const LIVE_BAK = LIVE_W + '.ccbak';
const base = fs.existsSync(LIVE_BAK)
  ? fs.readFileSync(LIVE_BAK, 'utf8')
  : (livePatched ? null : live);
if (base === null) {
  console.log('SKIP live bundle is patched but left no backup to compare against');
  process.exit(0);
}
const pristine = base;
let out = base;
const rep = [
  [ANCHOR.A, ANCHOR.A + M.A + OPEN + REVIEW + REWIND, 'A'],
  [ANCHOR.B, ANCHOR.B + M.B + OPEN + REVIEW + REWIND, 'B'],
  [ANCHOR.C, ANCHOR.C + M.C + OPEN, 'C'],
  [ANCHOR.D, ANCHOR.D + M.D + CH + OPEN + REVIEW + REWIND, 'D'],
];
const applied = [];
for (const [a, r, marker] of rep) {
  const n = out.split(a).length - 1;
  // A and B are the legacy entry points; current builds match D instead, so
  // their absence is normal — the patcher says the same. C may also be gone.
  const optional = marker === 'A' || marker === 'B' || marker === 'C';
  check('anchor ' + a.slice(0, 24) + (optional ? ' present-or-dead' : ' unique'), optional ? n <= 1 : n === 1, n + '×');
  if (n === 1) { out = out.replace(a, r); applied.push(marker); }
}
let tail = '\n;' + card + '\n;' + GEN + '\n;' + polish;
const foreign = out.indexOf(M.FOREIGN);
if (foreign >= 0) {
  const cutAt = out.lastIndexOf('\n;', foreign);
  const at = cutAt >= 0 ? cutAt : foreign;
  out = out.slice(0, at) + tail + out.slice(at);
} else {
  out = out.replace(/\s*$/, '') + tail + '\n';
}
// simulate ui-tweaks appending after us (it re-applies on a fresh bundle)
out = out.replace(/\s*$/, '') + '\n' + M.FOREIGN + '\n;(function(){window.__ccStweaksOpts={}})();\n';

check('built patch has all markers',
  ['D'].concat(applied).every((k) => out.includes(M[k])) && out.includes(GEN) &&
    out.includes(M.CO) && out.includes(M.PO), applied.join(''));
const back = stripBundle(out);
const expected = pristine.replace(/\s*$/, '') + '\n' + M.FOREIGN + '\n;(function(){window.__ccStweaksOpts={}})();\n';
check('built strip is byte-exact vs pristine+ui-tweaks', back === expected,
  back.length + ' vs ' + expected.length);
if (back !== expected) {
  let i = 0;
  while (i < Math.min(back.length, expected.length) && back[i] === expected[i]) i++;
  console.log('  first diff at', i, JSON.stringify(back.slice(Math.max(0, i - 100), i + 160)), '|', JSON.stringify(expected.slice(Math.max(0, i - 100), i + 160)));
}
const builtErr = HELPERS.parseError(back);
check('built stripped parses', builtErr === null, builtErr || undefined);

// -- 3. host -----------------------------------------------------------------
const HOST = path.join(LIVE_DIR, 'extension.js');
const HBACK = HOST + '.ccbak';
const hbase = fs.readFileSync(fs.existsSync(HBACK) ? HBACK : HOST, 'utf8');
const hlive = fs.readFileSync(HOST, 'utf8');
check('host backup is pristine', !/cc-cf-host-/.test(hbase));
if (/cc-cf-host-/.test(hlive)) {
  // ui-tweaks may own its own marker-delimited segment in the same host file;
  // its bytes are not ours to remove. Compare with that segment dropped from
  // both sides, and keep the tag strip (ccg) inside the comparison. It also
  // inserts a standalone guard (`/*cc-stw-guard*/…/*cc-stw-guard-end*/`) right
  // after the block's end (`\n;` + guard + guard-end), outside the host
  // segment's own markers, so that segment is dropped here too.
  const HOST_FOREIGN =
    /\/\*cc-stw-host-start\*\/[\s\S]*?\/\*cc-stw-host-end\*\//g;
  const GUARD_FOREIGN =
    /\n;\/\*cc-stw-guard\*\/[\s\S]*?\/\*cc-stw-guard-end\*\/if\(/g;
  const dropForeign = (s) =>
    s.replace(HOST_FOREIGN, "").replace(GUARD_FOREIGN, "if(");
  const hstripped = stripHost(hlive);
  check('live host keeps the ui-tweaks segment',
    hstripped.includes('/*cc-stw-host-start*/') === hlive.includes('/*cc-stw-host-start*/'));
  check('live V1 host strips back to pristine',
    dropForeign(hstripped) === dropForeign(hbase),
    dropForeign(hstripped).length + ' vs ' + dropForeign(hbase).length);
  check('the script URI cache tag is gone after the strip',
    !/query:"ccg=/.test(hstripped));
}
const HC = konst('HOST_CASE_INSERT');
// The helper anchor's parameters differ per official build, so take whatever
// the pristine bundle actually has. Newer builds (2.1.314) no longer carry a
// plain `function fr1(...)` at all, and the install has been appending the
// helpers at EOF since 0.11.40 — with no anchor there is no legacy shape to
// construct, so that one check is skipped rather than failing the suite.
const HF = (/(?:async\s+)?function fr1\([^)]*\)\{/.exec(hbase) || [])[0];
const HFN = konst('HOST_FN');
// Current form: the handler case inserted before the message name, the
// session-manager capture in front of claudeTabs(), and the helpers appended
// as one block at the end of the file.
const MGR = konst('HOST_MGR_ANCHOR') + konst('HOST_MARKER_MGR') +
  'try{globalThis.__ccTplMgr=this;}catch(e){}';
// A build without the legacy `case"open_file_diffs":` anchor (2.1.337 deleted
// that protocol) has no place to put the old-form case block: the current
// installation inserts it at the head of the dispatcher switch, which this
// suite's synthetic splice below cannot reproduce. Require the legacy shape
// only where the pristine bundle still offers it.
const hpatched = (HC && hbase.includes(HC)
  ? hbase.replace(HC, konst('HOST_MARKER_CASE') + konst('HOST_CASE_SNIPPET') + HC)
  : hbase
).replace('claudeTabs(){', MGR) +
  '\n;' + konst('HOST_MARKER_FN') + HFN + '\n;' + konst('HOST_MARKER_FN_END') + '\n';
// An install from before 0.11.40 put the helpers in front of the minified
// function instead; that shape must still be stripped exactly.
const hlegacy = HF && hbase
  .replace(HC, konst('HOST_MARKER_CASE') + konst('HOST_CASE_SNIPPET') + HC)
  .replace('claudeTabs(){', MGR)
  .replace(HF, konst('HOST_MARKER_FN') + HFN + HF);
// start, end and the case marker: the tail is a delimited block.
if (hbase.includes(HC)) {
  check('host patched markers', (hpatched.match(/cc-cf-host-/g) || []).length === 4,
    (hpatched.match(/cc-cf-host-/g) || []).length + '');
  check('host case returns opened count', hpatched.includes('opened:n'));
}
const hback = stripHost(hpatched);
check('host strip byte-exact (helpers at EOF)', hback === hbase, hback.length + ' vs ' + hbase.length);
if (HF) {
  check('host strip byte-exact (helpers before the minified function)',
    stripHost(hlegacy) === hbase, stripHost(hlegacy).length + ' vs ' + hbase.length);
}
const hostErr = HELPERS.parseError(hback);
check('host stripped parses', hostErr === null, hostErr || undefined);

console.log(fails ? '\n' + fails + ' FAILURES' : '\nall checks passed');
process.exit(fails ? 1 : 0);
