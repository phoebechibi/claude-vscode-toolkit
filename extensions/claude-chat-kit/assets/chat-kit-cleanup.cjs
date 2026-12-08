#!/usr/bin/env node
// Standalone cleanup for "Claude Chat Kit" (managed by the VS Code extension;
// safe to run after the VSIX has been uninstalled).
//
//   node ~/.claude/hooks/chat-kit-cleanup.cjs
//
// Removes both halves of the feature, including artifacts from before the
// 0.8.0 rename (extension id claude-changed-files-card, plugin
// changed-files-card@personal):
//   - Claude plugin claude-chat-kit@personal: enabled flag, installed record,
//     cache copy, personal-marketplace source entry;
//   - legacy pre-plugin design: direct settings.json hook registrations and
//     ~/.claude/hooks/changed-files.js;
//   - bundle patches in every anthropic.claude-code-* install (webview/index.js
//     and the small extension.js review helper), stripped surgically or
//     restored from the matching .ccbak;
//   - state cache, live-host markers and this script.
// Idempotent; touches nothing it cannot identify as ours.
//
// Two modes:
//
//   node ~/.claude/hooks/chat-kit-cleanup.cjs          full uninstall (above)
//   node ~/.claude/hooks/chat-kit-cleanup.cjs --soft   revert, keep the plugin
//                                                     installed but disabled
//
// `--soft` is what the host-side guard runs when the VS Code extension was
// disabled or uninstalled without going through its own restore command: it
// strips both bundle patches, flips the plugin's enabled flag to false, and
// withdraws the page's capability claim and this window's host heartbeat so
// the hooks stop. Plugin files, the marketplace entry and the state cache
// stay, so re-enabling the extension puts everything back.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');

const SOFT = process.argv.includes('--soft');
const PID_ARG = (() => {
  const i = process.argv.indexOf('--pid');
  const n = i >= 0 ? Number(process.argv[i + 1]) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
})();

const home = process.env.CLAUDE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.claude');
const settingsPath = path.join(home, 'settings.json');
const pluginsHome = path.join(home, 'plugins');
const PLUGIN_NAME = 'claude-chat-kit';
const PLUGIN_ID = PLUGIN_NAME + '@personal';
const LEGACY_PLUGIN_NAMES = ['changed-files-card'];
const LEGACY_CLEANUP = path.join(home, 'hooks', 'changed-files-card-cleanup.cjs');
const legacyHook = path.join(home, 'hooks', 'changed-files.js');
const stateDir = path.join(home, 'hooks', '.changed-files-state');
const selfPath = __filename;

function log(m) { console.log('[claude-chat-kit] ' + m); }
function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }
function writeJson(f, d) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(d, null, 2) + '\n'); }
function rmrf(p) { try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* */ } }

// Snippets must match src/extension.ts exactly: the cleanup has to work on
// bundles patched by any released version (0.2 bridges, 0.5 sessionDiffs,
// 0.6 review bridge), after which the extension itself may be gone.
const OPEN =
  'window.__ccFileOpen=(p,l)=>this.sendRequest({type:"open_file",filePath:p,location:l});';
const HISTORY =
  'window.__ccHistory=()=>this.sendRequest({type:"cc_history"},window.__ccChannelId);';
const REVIEW =
  'window.__ccReviewFiles=(f,t)=>this.sendRequest({type:"cc_review",files:f,title:t});' +
  'window.__ccFileStats=(f)=>this.sendRequest({type:"cc_stats",files:f});' +
  HISTORY;
// Appended after the review bridge from 0.11.5 on. It carries no marker of its
// own, so it has to be enumerated: the marker->OPEN cut stops before it.
const REWIND =
  'window.__ccRewind=(s,a)=>this.sendRequest({type:"cc_rewind",session:s,at:a},window.__ccChannelId);';
// 0.7.x wrote the review bridge without the history bridge.
const REVIEW_V2 =
  'window.__ccReviewFiles=(f,t)=>this.sendRequest({type:"cc_review",files:f,title:t});' +
  'window.__ccFileStats=(f)=>this.sendRequest({type:"cc_stats",files:f});';
// 0.6.x wrote the review bridge without the stats bridge.
const REVIEW_V1 =
  'window.__ccReviewFiles=(f,t)=>this.sendRequest({type:"cc_review",files:f,title:t});';
// Written at the head of requestInit from 0.9.0 on; SESSION wraps
// getSession so recovered records join the transcript the view paints.
const SESSION =
  'if(!this.__ccGsHooked){this.__ccGsHooked=1;var _ccSelf=this,_ccGs=this.getSession.bind(this);' +
  'this.getSession=function(sid,purpose){var p=_ccGs(sid,purpose);' +
  'if(!p||typeof p.then!=="function"||purpose==="diff_refresh")return p;' +
  'return p.then(function(res){' +
  'if(!res||!Array.isArray(res.messages)||!res.messages.length){window.__ccHistState="none";return res;}' +
  'return _ccSelf.sendRequest({type:"cc_history",sessionId:sid}).then(function(h){' +
  'var recs=h&&h.records;if(!recs||!recs.length){window.__ccHistState="none";return res;}' +
  "var seen=Object.create(null),add=[],i,n;" +
  "for(i=0;i<res.messages.length;i++){n=res.messages[i];if(n&&n.uuid)seen[n.uuid]=1;}" +
  "for(i=0;i<recs.length;i++){n=recs[i];if(n&&n.uuid&&seen[n.uuid])break;add.push(n);}" +
  'if(!add.length){window.__ccHistState="none";return res;}' +
  "var out={};for(var k in res)out[k]=res[k];out.messages=add.concat(res.messages);" +
  'window.__ccHistState="injected";return out;' +
  '},function(){window.__ccHistState="error";return res;});' +
  "});};}";
const CHANNEL =
  'if(!this.__ccSendHooked){this.__ccSendHooked=1;var _ccSend=this.send.bind(this);this.send=function(m){try{if(m&&typeof m.channelId==="string"&&m.channelId)window.__ccChannelId=m.channelId;}catch(e){}return _ccSend(m);};}';
const OLD_OPEN =
  'window.__ccFileOpen??=(p,l)=>this.sendRequest({type:"open_file",filePath:p,location:l});';
const OLD_REVIEW =
  'window.__ccReviewDiffs??=(d,t)=>this.sendRequest({type:"open_file_diffs",fileDiffs:t===void 0?{diffs:d}:{diffs:d,title:t}});';
const OLD_DIFFS = 'window.__ccSessionDiffs=this.sessionDiffs;';
// Host markers were introduced in 0.6.0 and the case snippet has changed
// since, so removal cuts from the marker to the anchor the patch was inserted
// before rather than matching one particular version's text.
const HOST_CASE_MARKER = '/*cc-cf-host-case*/';
// The handler's message name; what follows it is implementation detail that
// differs between official builds.
const HOST_CASE_END = 'case"open_file_diffs":';
// 0.11.46 pairs the case block with its own end marker; the protocol name
// above is only a legacy fallback.
const HOST_CASE_END_MARK = '/*cc-cf-host-case-end*/';
// Current builds put the helpers in one block at the end of the file.
const HOST_FN_END_MARK = '/*cc-cf-host-fn-end*/';
const HOST_FN_MARKER = '/*cc-cf-host-fn*/';
// The official minifier renames this function's parameters every release, so
// the end of our block is matched by shape.
const HOST_FN_END = /(?:async\s+)?function fr1\([^)]*\)\{/;

function stripBundle(src) {
  let out = src;
  // The requestInit insertion is "hooks, then the bridges"; the hook bodies
  // change between builds, so cut it by position: marker → first bridge line.
  for (;;) {
    const at = out.indexOf('/*cc-cf-open-d*/');
    if (at < 0) break;
    const to = out.indexOf(OPEN, at + 16);
    if (to < 0 || to === at + 16) break;
    // Keep the marker: the exact-match list below removes marker + bridge.
    out = out.slice(0, at) + '/*cc-cf-open-d*/' + out.slice(to);
  }
  // Longest first, so a generation without the review bridge does not leave
  // the review snippet behind when only its shorter prefix would match.
  const anchored = [];
  for (const marker of ['/*cc-cf-open-a*/', '/*cc-cf-open-b*/', '/*cc-cf-open-d*/']) {
    anchored.push(
      marker + CHANNEL + SESSION + OPEN + REVIEW + REWIND,
      marker + CHANNEL + SESSION + OPEN + REVIEW,
      marker + CHANNEL + OPEN + REVIEW + REWIND,
      marker + CHANNEL + OPEN + REVIEW,
      marker + OPEN + REVIEW,
      marker + OPEN + REVIEW_V2,
      marker + OPEN + REVIEW_V1,
      marker + OPEN,
      marker + OLD_OPEN + OLD_REVIEW,
      marker + OLD_OPEN,
    );
  }
  anchored.push(
    '/*cc-cf-open-c*/' + OPEN,
    '/*cc-cf-open-c*/' + OLD_OPEN,
    '/*cc-cf-diffs*/' + OLD_DIFFS,
    '/*cc-cf-diffs-live*/' + OLD_DIFFS,
    '/*cc-cf-open*/' + OLD_OPEN,
    '\n;/*cc-changed-files-card-gen51*/',
    '\n;/*cc-changed-files-card-gen50*/',
    '\n;/*cc-changed-files-card-gen48*/',
    '\n;/*cc-changed-files-card-gen47*/',
    '\n;/*cc-changed-files-card-gen46*/',
    '\n;/*cc-changed-files-card-gen45*/',
    '\n;/*cc-changed-files-card-gen44*/',
    '\n;/*cc-changed-files-card-gen43*/',
    '\n;/*cc-changed-files-card-gen42*/',
    '\n;/*cc-changed-files-card-gen41*/',
    '\n;/*cc-changed-files-card-gen40*/',
    '\n;/*cc-changed-files-card-gen39*/',
    '\n;/*cc-changed-files-card-gen38*/',
    '\n;/*cc-changed-files-card-gen37*/',
    '\n;/*cc-changed-files-card-gen36*/',
    '\n;/*cc-changed-files-card-gen35*/',
    '\n;/*cc-changed-files-card-gen34*/',
    '\n;/*cc-changed-files-card-gen33*/',
    '\n;/*cc-changed-files-card-gen32*/',
    '\n;/*cc-changed-files-card-gen31*/',
    '\n;/*cc-changed-files-card-gen30*/',
    '\n;/*cc-changed-files-card-gen29*/',
    '\n;/*cc-changed-files-card-gen28*/',
    '\n;/*cc-changed-files-card-gen27*/',
    '\n;/*cc-changed-files-card-gen26*/',
    '\n;/*cc-changed-files-card-gen25*/',
    '\n;/*cc-changed-files-card-gen24*/',
    '\n;/*cc-changed-files-card-gen23*/',
    '\n;/*cc-changed-files-card-gen22*/',
    '\n;/*cc-changed-files-card-gen21*/',
    '\n;/*cc-changed-files-card-gen20*/',
    '\n;/*cc-changed-files-card-gen19*/',
    '\n;/*cc-changed-files-card-gen18*/',
    '\n;/*cc-changed-files-card-gen17*/',
    '\n;/*cc-changed-files-card-gen16*/',
    '\n;/*cc-changed-files-card-gen15*/',
    '\n;/*cc-changed-files-card-gen14*/',
    '\n;/*cc-changed-files-card-gen13*/',
    '\n;/*cc-changed-files-card-gen12*/',
    '\n;/*cc-changed-files-card-gen11*/',
    '\n;/*cc-changed-files-card-gen10*/',
    '\n;/*cc-changed-files-card-gen9*/',
    '\n;/*cc-changed-files-card-gen8*/',
    '\n;/*cc-changed-files-card-gen7*/',
    '\n;/*cc-changed-files-card-gen6*/',
    '\n;/*cc-changed-files-card-gen5*/',
    '\n;/*cc-changed-files-card-gen4*/',
    '\n;/*cc-changed-files-card-gen3*/',
    '\n;/*cc-changed-files-card-gen2*/',
  );
  // Our transcript row cap: put the official number back and drop the marker.
  const capAt = out.indexOf('/*cc-cf-rowcap*/');
  if (capAt >= 0) {
    const rest = out.slice(capAt + '/*cc-cf-rowcap*/'.length);
    const hit = /^var ([A-Za-z_$][\w$]*)=\d+/.exec(rest);
    out = out.slice(0, capAt) + (hit ? 'var ' + hit[1] + '=600' + rest.slice(hit[0].length) : rest);
  }
  // ...and the headroom the splice asks for on top of it.
  out = out.replace(
    /(\$\.length<=[A-Za-z_$][\w$]*)\+\(window\.__ccRowExtra\|0\)\)return\{messages:\$,removedIndices:\[\]\}/,
    '$1)return{messages:$,removedIndices:[]}',
  );
  for (const snip of anchored) out = out.split(snip).join('');
  // Generation markers are numbered, so one pattern covers every past and
  // future bump without the list above having to grow.
  out = out.replace(/\n;\/\*cc-changed-files-card-gen\d+\*\//g, '');
  // Session capture written against whatever the component's locals were
  // called (0.11.40+), so it is removed by marker rather than by spelling.
  out = out.replace(/\/\*cc-cf-session\*\/try\{window\.__ccSession=[A-Za-z_$][\w$]*\}catch\(e\)\{\}/g, '');
  out = out.split('/*cc-cf-load-store*/try{window.__ccSession=this;}catch(e){}').join('');
  // Thinking-duration helper: a marked block at end of file (0.11.43+), and
  // the label fallback it replaced.
  for (;;) {
    const at = out.indexOf('/*cc-think-fn*/');
    if (at < 0) break;
    const end = out.indexOf('/*cc-think-fn-end*/', at);
    if (end < 0) break;
    const from = out.lastIndexOf('\n;', at);
    const tailAt = end + '/*cc-think-fn-end*/'.length;
    const next = out.slice(tailAt, tailAt + 2);
    const to = next === '\n;' ? tailAt : out.charAt(tailAt) === '\n' ? tailAt + 1 : tailAt;
    out = out.slice(0, from >= 0 && from > at - 8 ? from : at) + out.slice(to);
  }
  out = out.replace(/\/\*cc-think\*\/ccThinkAlt\([A-Za-z_$][\w$]*\)/g, '"Thinking"');
  // Current form carries this build's own label expression in a comment after
  // the call; put it back verbatim. Older forms have no comment, so the
  // original label is rebuilt from the names they used.
  out = out.replace(
    /\/\*cc-think\*\/ccThinkLabel\(([A-Za-z_$][\w$]*),[A-Za-z_$][\w$]*\)(?:\/\*cc-think-off:([\s\S]*?)\*\/)?/g,
    (_m, d, official) => official ?? (d + '!==null?`Thought for ${Math.round(' + d + '/1000)}s`' + ':"Thinking"'),
  );
  // Catch-all for a bridge this list does not spell out (the set grows every
  // release, and a marker-less line is invisible to the checks above).
  out = out.replace(
    /window\.__(?:ccFileOpen|ccReviewFiles|ccFileStats|ccHistory|ccRewind)=[^;]*;/g,
    '',
  );
  out = out.split('sendInput($,J,Z,X){/*cc-cf-open*/').join('sendInput($,J,Z,X){');
  // The composer call-site wrap (0.11.50+) rewrites one official expression in
  // place; put the original text back whatever the build called its locals.
  out = out.replace(
    /await \(await ccTplAsk\([A-Za-z_$][\w$]*,[A-Za-z_$][\w$]*,[A-Za-z_$][\w$]*,[A-Za-z_$][\w$]*\)\)\?void 0:([A-Za-z_$][\w$]*)\.send\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*),\{kind:"human"\},(\{inlinePastes:[A-Za-z_$][\w$]*[^{}]*\})\)/g,
    'await $1.send($2,$3,$4,{kind:"human"},$5)',
  );
  // ccTplAsk: an appended block at end of file (0.11.50+), separator included.
  for (;;) {
    const at = out.indexOf('/*cc-tpl-fn*/');
    if (at < 0) break;
    const end = out.indexOf('/*cc-tpl-fn-end*/', at);
    if (end < 0) break;
    const from = out.lastIndexOf('\n;', at);
    const tailAt = end + '/*cc-tpl-fn-end*/'.length;
    const next = out.slice(tailAt, tailAt + 2);
    const to = next === '\n;' ? tailAt : out.charAt(tailAt) === '\n' ? tailAt + 1 : tailAt;
    out = out.slice(0, from >= 0 && from > at - 8 ? from : at) + out.slice(to);
  }
  // The polish layer flag sits in front of the polish segment, outside its
  // markers; without this the cut below leaves the assignment behind and the
  // restored bundle is not byte-exact. (Same fix as the extension's strip.)
  out = out.replace(
    /window\.__ccCfMarksOnly=[01];\n(?=\/\*cc-chat-polish-start\*\/)/g,
    '',
  );
  // The template-tab inserts are marker-delimited blocks (0.11.47+), so the
  // cut does not depend on the names the patch captured. gen49–51 also wrote
  // a send() intercept this build no longer inserts; its pair strips those.
  for (const [open, close] of [
    ['/*cc-tpl-send*/', '/*cc-tpl-send-end*/'],
    ['/*cc-tpl-kick*/', '/*cc-tpl-kick-end*/'],
    ['/*cc-changed-files-card-start*/', '/*cc-changed-files-card-end*/'],
    ['/*cc-chat-polish-start*/', '/*cc-chat-polish-end*/'],
  ]) {
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Stop at the closing marker: consuming its trailing newline would join
    // the next appended segment to the previous line.
    out = out.replace(new RegExp('\\n;?' + esc(open) + '[\\s\\S]*?' + esc(close), 'g'), '');
  }
  return out;
}

function stripHost(src) {
  let out = src;
  const cut = (marker, end) => {
    let from = 0;
    for (;;) {
      const at = out.indexOf(marker, from);
      if (at < 0) return;
      let to;
      if (end instanceof RegExp) {
        const m = end.exec(out.slice(at + marker.length));
        if (!m || m.index === 0) return;
        to = at + marker.length + m.index;
      } else {
        to = out.indexOf(end, at + marker.length);
        if (to < 0) return;
      }
      out = out.slice(0, at) + out.slice(to);
      from = at;
    }
  };
  cut(HOST_CASE_MARKER, HOST_CASE_END_MARK);
  out = out.split(HOST_CASE_END_MARK).join('');
  cut(HOST_CASE_MARKER, HOST_CASE_END);
  // The webview script URI cache tag (0.11.51+), ours for every generation.
  // The tag carries the package version now (0.11.x wrote `ccg=genNN`), so
  // match any value — a version-shaped tag is not a generation and the old
  // regex left it behind, which made a full uninstall leave the host edited.
  out = out.replace(/\.with\(\{query:"ccg=[^"]+"\}\)/g, '');
  // The template handoff's session-manager capture: an exact one-line splice
  // in front of a stable property-name anchor (0.11.47+).
  out = out
    .split('claudeTabs(){/*cc-cf-host-mgr*/try{globalThis.__ccTplMgr=this;}catch(e){}')
    .join('claudeTabs(){');
  // Thinking duration carried through the host's field-by-field record copy.
  out = out.replace(/,?\/\*cc-think-ms\*\/thinkingDurationMs:[A-Za-z_$][\w$]*\.thinkingDurationMs/g, '');
  for (;;) {
    const at = out.indexOf(HOST_FN_MARKER);
    if (at < 0) break;
    const end = out.indexOf(HOST_FN_END_MARK, at);
    if (end < 0) break;
    // Take the separator that was written in front of the block with it.
    const from = out.lastIndexOf('\n;', at);
    const tailAt = end + HOST_FN_END_MARK.length;
    const to = out.charAt(tailAt) === '\n' ? tailAt + 1 : tailAt;
    out = out.slice(0, from >= 0 && from > at - 8 ? from : at) + out.slice(to);
  }
  cut(HOST_FN_MARKER, HOST_FN_END);
  return out;
}

function restoreOne(file, strip, markerTest, label, foreignTail) {
  if (!fs.existsSync(file)) return;
  const cur = fs.readFileSync(file, 'utf8');
  if (!markerTest.test(cur)) return; // not our patch: never touch it
  const backup = file + '.ccbak';
  const surgical = strip(cur);
  if (!markerTest.test(surgical)) {
    // Surgical removal is preferred: another extension may have patched on
    // top of us after our backup was taken, and restoring the backup would
    // silently delete its segment.
    if (surgical !== cur) fs.writeFileSync(file, surgical);
    try { fs.unlinkSync(backup); } catch { /* absent */ }
    log('stripped patch from ' + label);
    return;
  }
  if (foreignTail && surgical.includes(foreignTail)) {
    log('left ' + label + ' alone: our segment could not be removed without dropping ' + foreignTail);
    return;
  }
  if (fs.existsSync(backup)) {
    fs.copyFileSync(backup, file);
    fs.unlinkSync(backup);
    log('restored ' + label + ' from backup');
  } else {
    log('could not clean ' + label + '; left untouched');
  }
}

function restoreBundles() {
  const roots = ['.vscode', '.vscode-insiders', '.cursor'].map((d) =>
    path.join(os.homedir(), d, 'extensions'));
  for (const root of roots) {
    let names;
    try { names = fs.readdirSync(root); } catch { continue; }
    for (const name of names) {
      if (!name.startsWith('anthropic.claude-code-')) continue;
      const dir = path.join(root, name);
      const short = name.replace('anthropic.claude-code-', '');
      restoreOne(
        path.join(dir, 'webview', 'index.js'),
        stripBundle,
        /cc-cf-open|cc-cf-diffs|cc-changed-files-card|cc-chat-polish|cc-cf-rowcap/,
        short + ' webview',
        '/*cc-session-tweaks-start*/',
      );
      restoreOne(
        path.join(dir, 'extension.js'),
        stripHost,
        /cc-cf-host-/,
        short + ' host',
        '/*cc-session-tweaks-start*/',
      );
    }
  }
}

function removePlugin() {
  // settings flag
  const s = readJson(settingsPath);
  if (s && typeof s === 'object') {
    let changed = false;
    if (s.enabledPlugins && typeof s.enabledPlugins === 'object') {
      for (const id of [PLUGIN_ID, ...LEGACY_PLUGIN_NAMES.map((n) => n + '@personal')]) {
        if (id in s.enabledPlugins) {
          delete s.enabledPlugins[id];
          changed = true;
        }
      }
    }
    // legacy direct registrations
    if (s.hooks && typeof s.hooks === 'object') {
      for (const ev of Object.keys(s.hooks)) {
        const arr = s.hooks[ev];
        if (!Array.isArray(arr)) continue;
        const kept = arr
          .map((g) => ({ ...g, hooks: (g.hooks || []).filter(
            (h) => !String(h.command || '').includes('changed-files.js')) }))
          .filter((g) => g.hooks.length > 0);
        if (kept.length !== arr.length) changed = true;
        if (kept.length) s.hooks[ev] = kept; else delete s.hooks[ev];
      }
      if (s.hooks && typeof s.hooks === 'object' && Object.keys(s.hooks).length === 0) {
        delete s.hooks;
        changed = true;
      }
    }
    if (changed) writeJson(settingsPath, s);
  }

  // installed record + cache
  const ip = path.join(pluginsHome, 'installed_plugins.json');
  const installed = readJson(ip);
  if (installed?.plugins) {
    let touched = false;
    for (const id of [PLUGIN_ID, ...LEGACY_PLUGIN_NAMES.map((n) => n + '@personal')]) {
      if (id in installed.plugins) {
        delete installed.plugins[id];
        touched = true;
      }
    }
    if (touched) {
      writeJson(ip, installed);
      log('plugin install record removed');
    }
  }
  for (const name of [PLUGIN_NAME, ...LEGACY_PLUGIN_NAMES]) {
    rmrf(path.join(pluginsHome, 'cache', 'personal', name));
  }

  // personal marketplace source entry (directory marketplace is shared)
  const known = readJson(path.join(pluginsHome, 'known_marketplaces.json'));
  const marketPath =
    known?.personal?.installLocation ||
    known?.personal?.source?.path ||
    path.join(os.homedir(), '.agents', 'claude-plugins', 'personal-marketplace');
  const mj = path.join(marketPath, '.claude-plugin', 'marketplace.json');
  const m = readJson(mj);
  if (m && Array.isArray(m.plugins)) {
    const ours = [PLUGIN_NAME, ...LEGACY_PLUGIN_NAMES];
    const rest = m.plugins.filter((p) => !ours.includes(p?.name));
    if (rest.length !== m.plugins.length) {
      m.plugins = rest;
      writeJson(mj, m);
      log('marketplace entry removed');
    }
  }
  for (const name of [PLUGIN_NAME, ...LEGACY_PLUGIN_NAMES]) {
    rmrf(path.join(marketPath, 'plugins', name));
  }
}

/** Soft revert: bundles + plugin flag + live-state, plugin files kept. */
function softRevert() {
  restoreBundles();
  const s = readJson(settingsPath);
  if (s && typeof s === 'object' && s.enabledPlugins && typeof s.enabledPlugins === 'object') {
    if (PLUGIN_ID in s.enabledPlugins) {
      s.enabledPlugins[PLUGIN_ID] = false;
      writeJson(settingsPath, s);
      log('plugin disabled (files kept)');
    }
  }
  // Withdraw the page's claim and every host heartbeat, so the hook's own
  // liveness check goes quiet without waiting for a window reload. The pids
  // named here were handed over by the guard that ran this; anything else in
  // hosts.json belongs to a live window and is left alone.
  try { fs.unlinkSync(path.join(stateDir, 'capability.json')); } catch { /* absent */ }
  if (PID_ARG !== null) {
    const hostsFile = path.join(stateDir, 'hosts.json');
    const hosts = readJson(hostsFile);
    if (Array.isArray(hosts)) {
      const rest = hosts.filter((h) => h && h.pid !== PID_ARG);
      if (rest.length) writeJson(hostsFile, rest);
      else rmrf(hostsFile);
    }
  }
  log('soft revert done. Reload the VS Code window to release the old webview and host bundles.');
}

if (SOFT) {
  softRevert();
} else {
  removePlugin();
  restoreBundles();
  try {
    const head = fs.readFileSync(legacyHook, 'utf8').slice(0, 400);
    if (head.includes('managed by the')) { fs.unlinkSync(legacyHook); log('legacy hook script removed'); }
  } catch { /* absent/unmanaged */ }
  rmrf(stateDir);
  try { fs.unlinkSync(LEGACY_CLEANUP); log('removed the pre-rename cleanup script'); } catch { /* absent */ }
  try { fs.unlinkSync(selfPath); log('removed this cleanup script'); } catch { /* */ }
  log('done. Reload the VS Code window to release the old webview and host bundles.');
}
