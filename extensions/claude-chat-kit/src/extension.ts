/**
 * Claude Chat Kit — VS Code extension.
 *
 * Owns two halves and keeps them in sync:
 *
 *   Claude side — the `claude-chat-kit@personal` plugin (installed into the
 *   user's local directory marketplace by plugin-sync.ts). It contributes the
 *   Stop/PostToolUse hooks that emit a ```changed-files JSON fence. Hooks can
 *   be enabled/disabled/uninstalled through Claude's native plugin UI too; the
 *   plugin's own script additionally self-mutes unless this extension's host
 *   process is alive, so disabling the VS Code extension silences it even
 *   before the plugin state catches up.
 *
 *   VS Code side — an anchor-gated patch of each installed
 *   anthropic.claude-code-* chat webview bundle (bridges + card renderer +
 *   chat polish) and of the host extension.js (git-backed review and line
 *   counts). This is the only piece that needs a window reload; pristine
 *   bundles are kept as index.js.ccbak / extension.js.ccbak.
 *
 * Lifecycle via `claudeChatKit.enabled`: on → install/enable plugin + patch
 * bundles; off → disable plugin + restore bundles (plugin files stay, matching
 * native "disabled" semantics). The restore command performs a full physical
 * uninstall of both halves.
 *
 * Everything that changes the chat window lands in this extension: one owner
 * of the host patch, so two extensions never patch extension.js against each
 * other. The patch markers keep their historical `cc-cf-*` / `cc-changed-files-card-*`
 * spelling on purpose: renaming them would strand patches already on disk.
 */
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as vm from "vm";
import * as vscode from "vscode";
import {
  migrateLegacyHooks,
  removeLegacyPlugin,
  setPluginDisabled,
  syncPluginInstall,
  uninstallPluginArtifacts,
  claudeHome,
  PLUGIN_ID,
} from "./plugin-sync";
import { openTrajectoryPanel } from "./session-history-panel";

const CFG = "claudeChatKit";
const ENABLED = "enabled";
const CLEANUP_FILE = "chat-kit-cleanup.cjs";
const LEGACY_CLEANUP_FILE = "changed-files-card-cleanup.cjs";

const MARKER_A = "/*cc-cf-open-a*/";
const MARKER_B = "/*cc-cf-open-b*/";
const MARKER_C = "/*cc-cf-open-c*/";
const MARKER_D = "/*cc-cf-open-d*/";
// The chat session object itself, captured at render time so the view can ask
// it to restart after the transcript under it was rewritten.
const MARKER_E = "/*cc-cf-session*/";
// Captured on the user-message component: it renders for every prompt, so the
// handle exists whether or not any particular popup is open. (The composer's
// restart prop was the first attempt and only renders with a slash popup.)
// Matched by the component's prop names, not by its minified name or its
// local variables: 2.1.311 renamed Zb1 to Ab1 and the anchor silently stopped
// matching, so __ccSession was never captured on that build.
//   {context:$,session:J,message:Z,containerRef:X,promptText:Y,
//    onCreateNewSession:Q,onRewindError:z}){ ... }
const ANCHOR_E_SHAPE =
  /\{context:[A-Za-z_$][\w$]*,session:([A-Za-z_$][\w$]*),[^{}]{0,240}?onRewindError:[A-Za-z_$][\w$]*\}\)\{/;
const SESSION_CAPTURE_BODY = (local: string) => MARKER_E + "try{window.__ccSession=" + local + "}catch(e){}";
// A second, unconditional capture: inside the store's own loadFromServer.
// The component above only renders on some surfaces — a full-editor tab
// opened by the template handoff paints its rows through another component
// and never runs it, so __ccSession stayed undefined there and "Load earlier"
// had no store to reload ("Could not reload the session"). Every surface loads
// its transcript through this method, and `this` inside it IS the store.
const MARKER_LOAD = "/*cc-cf-load-store*/";
const ANCHOR_LOAD_SHAPE = /loadFromServer\(([A-Za-z_$][\w$]*)\)\{/;
const SESSION_LOAD_INSERT = MARKER_LOAD + "try{window.__ccSession=this;}catch(e){}";
// What older installs wrote, so stripping stays exact.
const ANCHOR_E =
  "function Zb1({context:$,session:J,message:Z,containerRef:X,promptText:Y,onCreateNewSession:Q,onRewindError:z}){";
const REPLACE_E =
  ANCHOR_E + MARKER_E + "try{window.__ccSession=J}catch(e){}";
// The 0.11.8 spelling, so an install of it is upgraded cleanly.
const LEGACY_E_ANCHOR = "onRestartClaude:async()=>{await J.restartClaude()}";
const LEGACY_E_BODY =
  "onRestartClaude:(window.__ccSession=J,async()=>{await J.restartClaude()})";
// The thinking header prints "Thought for 12s" only for blocks this window saw
// streaming: the view model starts its clock when a partial arrives. Blocks
// read back from disk (and the ones we restore) carry the duration on the
// transcript record instead, so the label's fallback asks for it too.
const MARKER_THINK = "/*cc-think*/";
const MARKER_THINK_FN = "/*cc-think-fn*/";
const MARKER_THINK_FN_END = "/*cc-think-fn-end*/";
// Live blocks hand us the duration the view measured; restored ones only have
// the CLI's number. Under a second the official label reads "0s", so show
// milliseconds instead — the two paths then read the same way.
const THINK_FN =
  "function ccThinkLabel(dur,b){try{var d=Number(dur);" +
  "if(!(isFinite(d)&&d>0))d=b&&Number(b.thinkingDurationMs);" +
  "if(isFinite(d)&&d>0){var ms=Math.max(1,Math.round(d));" +
  'return "Thought for "+(ms<1000?ms+"ms":Math.round(d/1000)+"s");}' +
  '}catch(e){}return "Thinking";}';
// Anchored on the label's own copy plus the component's prop names, never on
// the minified locals: `Q` and `X8` are renamed every few releases. The
// official duration expression is captured whole — 2.1.337 wraps it in an
// extra `w()?…:…` branch — and carried in a comment next to the call, so the
// strip restores this build's exact bytes without knowing its wording. The
// comment is never evaluated: a webview's CSP forbids eval, and there is
// nothing to evaluate — the expression is only for the strip.
// The body span between the destructure and the label grew across 2.1.341–346
// (effect hooks and scroll handling), so the gaps are wide enough for a
// renamed build; the shape is still anchored on `thinkingBlock`/`durationMillis`
// and the `"Thinking"` literal, which no minifier renames.
const ANCHOR_THINK =
  /\{thinkingBlock:([A-Za-z_$][\w$]*),[^{}]{0,300}?durationMillis:([A-Za-z_$][\w$]*)[^{}]{0,300}?\}\)\{[\s\S]{0,1400}?(\2!==null\?[\s\S]{0,500}?:"Thinking")/;
const THINK_FALLBACK = ':"Thinking"';
const THINK_EXPR = (dur: string) =>
  dur + "!==null?`Thought for ${Math.round(" + dur + "/1000)}s`" + THINK_FALLBACK;
const THINK_OFF_OPEN = "/*cc-think-off:";
const THINK_OFF_CLOSE = "*/";
const THINK_REPLACE = (dur: string, block: string, official: string): string =>
  MARKER_THINK + "ccThinkLabel(" + dur + "," + block + ")" +
  THINK_OFF_OPEN + official + THINK_OFF_CLOSE;
const THINK_TAIL =
  "\n;" + MARKER_THINK_FN + "\n;" + THINK_FN + "\n;" + MARKER_THINK_FN_END;
// The host forwards a normalised copy of each transcript record to the view,
// built field by field, so the timing the CLI stored is dropped before the
// page can see it. Two copies of that builder exist (local and remote); both
// get the field, matched on the fields they copy rather than their names.
const MARKER_THINK_MS = "/*cc-think-ms*/";
const ANCHOR_THINK_MS =
  /\{type:([A-Za-z_$][\w$]*)\.type,uuid:\1\.uuid,session_id:\1\.sessionId,message:\1\.message,[^{}]{0,160}?parent_agent_id:[A-Za-z_$][\w$]*\?\?null,/g;
const THINK_MS_INSERT = (src: string) =>
  MARKER_THINK_MS + "thinkingDurationMs:" + src + ".thinkingDurationMs,";
/** Bumped on every change to the patched payload — bridges and the appended
 *  Chat Polish bundle alike — so an older patch is re-applied once and the
 *  doctor can tell which generation a window is running. The webview's cache
 *  tag does NOT come from here: it follows the package version below, so a
 *  release cannot forget to refresh it. */
const PATCH_GEN = "/*cc-changed-files-card-gen100*/";
/** The generation this build writes, for the doctor's report. */
const PATCH_GEN_NAME = (/gen\d+/.exec(PATCH_GEN) || ["gen?"])[0];
/** Every generation ever written, so no list has to grow each release. */
const PATCH_ANY = /\/\*cc-changed-files-card-gen\d+\*\//;
/**
 * The transcript the view paints is capped by one constant in its bundle
 * (`var $a=600,Et0=300,od=100,bt0=10;` — names are minified, the shape is not).
 * Above it the view deletes rows by class, oldest first, which is why the
 * restored history has to share the budget instead of taking all of it.
 */
const ROWCAP_MARK = "/*cc-cf-rowcap*/";
const ROWCAP_OFFICIAL = 600;
const ROWCAP_SHAPE =
  /var ([A-Za-z_$][\w$]*)=600,([A-Za-z_$][\w$]*)=300,([A-Za-z_$][\w$]*)=100,([A-Za-z_$][\w$]*)=10;/;
const ROWCAP_NOW = /\/\*cc-cf-rowcap\*\/var [A-Za-z_$][\w$]*=(\d+)/;
/**
 * Raising the constant is not enough on its own: the transcript has to fit
 * under it, and a busy turn after the compaction can fill the whole budget by
 * itself (one session had 982 live rows against a cap of 1200). The view's
 * gate is therefore also widened by the number of rows the splice added, so
 * the restored history never competes with the live rows for the budget.
 */
const ROWCAP_ROOM = "+(window.__ccRowExtra|0)";
// Both the array and the cap are minified names, so both are captured: the
// array is required to be the one the return value hands back, and the cap to
// be the constant raised above. Anything else is a different function.
const ROWCAP_GUARD =
  /([A-Za-z_$][\w$]*)\.length<=([A-Za-z_$][\w$]*)\)return\{messages:\1,removedIndices:\[\]\}/;
const ROWCAP_GUARDED =
  /([A-Za-z_$][\w$]*)\.length<=([A-Za-z_$][\w$]*)\+\(window\.__ccRowExtra\|0\)\)return\{messages:\1,removedIndices:\[\]\}/;

const countOf = (s: string, re: RegExp): number => (s.match(new RegExp(re.source, "g")) || []).length;

function applyRowCap(src: string, cap: number): string {
  if (cap <= ROWCAP_OFFICIAL) return src;
  const shape = ROWCAP_SHAPE.exec(src);
  // A second copy (or none) means this is not the tuple we know how to raise.
  if (!shape || countOf(src, ROWCAP_SHAPE) !== 1) return src;
  let out = src.includes(ROWCAP_MARK)
    ? src
    : src.replace(ROWCAP_SHAPE, `${ROWCAP_MARK}var $1=${cap},$2=300,$3=100,$4=10;`);
  // The bridge snippet mentions __ccRowExtra too, so the marker has to be the
  // guarded form itself — checking for the bare name skipped the patch in every
  // bundle that carried the snippet (which is all of them).
  if (!out.includes(ROWCAP_ROOM)) {
    const guard = ROWCAP_GUARD.exec(out);
    if (guard && countOf(out, ROWCAP_GUARD) === 1 && guard[2] === shape[1]) {
      out = out.replace(ROWCAP_GUARD, `$1.length<=$2${ROWCAP_ROOM})return{messages:$1,removedIndices:[]}`);
    }
  }
  return out;
}

function stripRowCap(src: string): string {
  let out = src;
  const at = out.indexOf(ROWCAP_MARK);
  if (at >= 0) {
    const rest = out.slice(at + ROWCAP_MARK.length);
    const hit = /^var ([A-Za-z_$][\w$]*)=\d+/.exec(rest);
    out = hit
      ? out.slice(0, at) + `var ${hit[1]}=${ROWCAP_OFFICIAL}` + rest.slice(hit[0].length)
      : out.slice(0, at) + rest;
  }
  return out.replace(ROWCAP_GUARDED, "$1.length<=$2)return{messages:$1,removedIndices:[]}");
}

const CARD_OPEN = "/*cc-changed-files-card-start*/";
const CARD_CLOSE = "/*cc-changed-files-card-end*/";
const POLISH_OPEN = "/*cc-chat-polish-start*/";
const POLISH_CLOSE = "/*cc-chat-polish-end*/";

// The host bundle gets its own, much smaller patch: an RPC case that turns the
// card's absolute paths into old/new text with `git show HEAD:<path>`. The
// official webview diff plumbing (openSessionDiffs / file_updated) is dead in
// 2.1.310 — the CLI does not emit that notification and getSessionDiffs is a
// stub — so the review data has to come from the repository itself.
const HOST_MARKER_CASE = "/*cc-cf-host-case*/";
const HOST_MARKER_FN = "/*cc-cf-host-fn*/";
const HOST_MARKER_FN_END = "/*cc-cf-host-fn-end*/";
// The cc_delegate case needs the session manager (owner of `sessionPanels` and
// `claudeTabs`), but the dispatcher it lives in is a per-panel comms object
// (class F0 extends the transport class yY) that never holds a manager
// reference. `claudeTabs()` is a one-line manager method that reads the tab
// groups and runs on every tab change, so capturing `this` there keeps a
// current reference from the first tab event after every window start —
// anchored on the property name, which minification does not rename.
const HOST_MARKER_MGR = "/*cc-cf-host-mgr*/";
const HOST_MGR_ANCHOR = "claudeTabs(){";
// VS Code's Disable button never calls this extension's deactivate(): the host
// module keeps running until the window reloads, and the next window starts
// without it. Nothing on this side would then restore the two patched bundles,
// so a disabled extension left the chat patched and the Claude plugin enabled
// forever. The guard rides inside the host patch — the official extension
// always activates — and reverts both halves through the cleanup helper once
// it finds this extension gone from the registry. It lives inside the host
// helper block, so the existing marker cut removes it with everything else.
const HOST_GUARD_OPEN = "/*cc-cf-host-guard*/";
const HOST_GUARD_CLOSE = "/*cc-cf-host-guard-end*/";
const HOST_GUARD =
  HOST_GUARD_OPEN +
  'try{var __ccGe=require("vscode").extensions;' +
  'if(__ccGe&&typeof __ccGe.getExtension==="function"&&!__ccGe.getExtension("phoebechibi.claude-chat-kit")){' +
  // Deferred: the registry is final by now, but the window is still starting
  // and a synchronous file rewrite during activation would race the chat UI.
  "setTimeout(function(){try{" +
  'var __ccGf=require("fs"),__ccGo=require("os"),__ccGp=require("path"),' +
  "__ccGh=process.env.CLAUDE_CONFIG_DIR&&process.env.CLAUDE_CONFIG_DIR.trim()?process.env.CLAUDE_CONFIG_DIR.trim():__ccGp.join(__ccGo.homedir(),\".claude\")," +
  '__ccGc=__ccGp.join(__ccGh,"hooks","chat-kit-cleanup.cjs"),' +
  '__ccGlg=__ccGp.join(__ccGo.tmpdir(),"chat-kit-selfheal.log"),__ccGt="";' +
  'try{__ccGt=__ccGf.readFileSync(__ccGc,"utf8");}catch(e){}' +
  // A helper from before this release would treat the flag as a request for
  // the full uninstall; refuse rather than delete the user's plugin records.
  'if(__ccGt.indexOf("--soft")<0){try{__ccGf.appendFileSync(__ccGlg,new Date().toISOString()+" chat-kit disabled, but the cleanup helper predates --soft; nothing restored\\n");}catch(e2){}return;}' +
  'require("child_process").execFile(process.execPath,[__ccGc,"--soft","--pid",String(process.pid)],' +
  "{env:Object.assign({},process.env,{ELECTRON_RUN_AS_NODE:\"1\"}),timeout:30000}," +
  "function(__ccGe2,__ccGo2){" +
  'var __ccGs=String(__ccGo2||"")+(__ccGe2?"\\n"+__ccGe2.message:"");' +
  'try{__ccGf.appendFileSync(__ccGlg,new Date().toISOString()+" "+__ccGs.replace(/\\n/g," | ")+"\\n");}catch(e2){}' +
  'if(/\\b(stripped|restored)\\b/.test(__ccGs)){try{' +
  'require("vscode").window.showInformationMessage("Chat Kit is disabled: the original chat has been restored. Reload the window to apply it.","Reload Window")' +
  '.then(function(__ccGc2){if(__ccGc2==="Reload Window"){try{require("vscode").commands.executeCommand("workbench.action.reloadWindow");}catch(e2){}}},function(){});' +
  "}catch(e2){}}}" +
  ");}catch(e2){}},1200);}" +
  "}catch(e){}" +
  HOST_GUARD_CLOSE;
const HOST_MGR_CAPTURE =
  HOST_MGR_ANCHOR + HOST_MARKER_MGR + "try{globalThis.__ccTplMgr=this;}catch(e){}";
// The webview's script URI is built without any version input, and VS Code's
// webview service worker caches resources by URL — so an in-place patched
// bundle (same extension path, same URL) can keep serving the copy cached
// under that URL from before the patch, no matter how current the disk is.
// Tag the URI with the package version, not a separately maintained patch
// generation: every release already bumps the version, so a new URL and a
// fresh fetch follow by construction. A second constant that had to be
// remembered on every bundle change is exactly what once left two releases
// running the code cached before them. PATCH_GEN stays as the payload's
// generation marker for re-patch detection, not as the cache key.
const CACHE_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
    return typeof pkg.version === "string" && pkg.version ? pkg.version : "0";
  } catch {
    return "0";
  }
})();
const HOST_CCG_ANCHOR = '"webview","index.js"),';
const HOST_CCG_QUERY = '"ccg=' + CACHE_VERSION + '"';
const HOST_CCG_RE = /\.with\(\{query:"ccg=[^"]+"\}\)/g;
/** claude-ui-tweaks splices its segment from end-of-file, so ours must sit before it. */
const FOREIGN_TAIL = "/*cc-session-tweaks-start*/";

const CHAT_POLISH = "chatPolish";
const REVIEW_FILE_LIST = "reviewFileList";
const COMPACT_ROWS = "compactToolRows";
const REWIND_EDIT = "rewindEdit";
const CARD_PER_TURN = "cardPerTurn";
const VSCODE_MULTI_DIFF = "multiDiffEditor";
const MULTI_DIFF_FILE_LIST = "experimental.fileList";
const FILE_LIST_OWNED = "setMultiDiffFileList";

// Unconditional assignment: requestInit runs again for every new connection,
// so the bridge must follow the current one rather than stay pinned to the
// first (a CLI restart otherwise leaves it pointing at a closed transport).
const OPEN_SNIPPET =
  'window.__ccFileOpen=(p,l)=>this.sendRequest({type:"open_file",filePath:p,location:l});';
const REVIEW_V1_SNIPPET =
  'window.__ccReviewFiles=(f,t)=>this.sendRequest({type:"cc_review",files:f,title:t});';
const STATS_SNIPPET =
  'window.__ccFileStats=(f)=>this.sendRequest({type:"cc_stats",files:f});';
// The channel id is only known once the webview sends something for that
// channel; wrapping `send` records it so cc_history can resolve the session.
const CHANNEL_SNIPPET =
  'if(!this.__ccSendHooked){this.__ccSendHooked=1;var _ccSend=this.send.bind(this);this.send=function(m){try{if(m&&typeof m.channelId==="string"&&m.channelId)window.__ccChannelId=m.channelId;}catch(e){}return _ccSend(m);};}' +
  // A panel that has not sent anything yet (just opened, or just reloaded) has
  // no channel id from `send`, and then the view cannot name its own session.
  // The launch call carries it from the very first moment.
  'if(!this.__ccLaunchHooked&&typeof this.launchClaude==="function"){this.__ccLaunchHooked=1;var _ccLaunch=this.launchClaude.bind(this);this.launchClaude=function(c){try{if(typeof c==="string"&&c)window.__ccChannelId=c;}catch(e){}return _ccLaunch.apply(null,arguments);};}';
const HISTORY_SNIPPET =
  'window.__ccHistory=()=>this.sendRequest({type:"cc_history"},window.__ccChannelId);';
// Truncates the transcript of THIS session at an assistant message and stops
// the CLI so the view's next launch resumes from the shortened file.
const REWIND_SNIPPET =
  'window.__ccRewind=(s,a)=>this.sendRequest({type:"cc_rewind",session:s,at:a},window.__ccChannelId);';
// The transcript the chat view paints comes from getSession(); wrapping it
// puts the pre-compaction records back into that array, so React renders them
// as ordinary messages. Records the host already returned are left alone, so
// this is a no-op once the transcript is complete.
const SESSION_SNIPPET =
  'if(!this.__ccGsHooked){this.__ccGsHooked=1;var _ccSelf=this,_ccGs=this.getSession.bind(this);' +
  // The card no longer travels back through the model: the hook writes it and
  // the page fetches it. These bridges are installed HERE, not inside the
  // getSession body, because a brand-new conversation never calls getSession:
  // the view only learns its session id from the CLI's init line, which it
  // writes into its own state and never re-reads through getSession. A bridge
  // defined inside that call therefore did not exist for the whole first turn
  // (and for every turn of a tab that was never reloaded), the page never
  // announced support, and the hook fell back to asking the model for the
  // fence. The session id is only a hint: the host resolves the session from
  // the request's own channel when it is missing.
  //
  // The authoritative id lives on the session store itself (`sessionId` is a
  // signal, set when the store is built). `window.__ccSessionId` is only a
  // copy written by the getSession wrapper below, and a tab restored from the
  // sidebar can load its transcript before requestInit installs that wrapper —
  // those pages then polled with no id at all, 2.1.332's dispatcher could not
  // name the channel either, and the card was delivered to neither half (the
  // hook stayed on the fence path while the page hid the fence as stale).
  // Read the store first, fall back to the captured copy.
  'window.__ccSid=function(){try{var s=window.__ccSession,v=s&&s.sessionId;' +
  'if(v&&typeof v==="object"&&typeof v.value==="string"&&v.value)return v.value;' +
  'if(typeof v==="string"&&v)return v;}catch(e){}return window.__ccSessionId;};' +
  'window.__ccCards=function(a){return _ccSelf.sendRequest({type:"cc_cards",sessionId:window.__ccSid(),after:a||0});};' +
  'window.__ccToolTimes=function(l){return _ccSelf.sendRequest({type:"cc_tool_times",sessionId:window.__ccSid(),limit:l||0});};' +
  'window.__ccCardCap=function(){try{return _ccSelf.sendRequest({type:"cc_cap",sessionId:window.__ccSid()});}catch(e){return null;}};' +
  // The splice can only be checked from inside the page: two seconds after a
  // load, report what the view's own message list ended up holding. Without
  // this every answer about "why is it empty" is a guess about minified code.
  'var _ccRp=function(info){try{setTimeout(function(){' +
  'var ms=window.__ccSession&&window.__ccSession.messages?window.__ccSession.messages.value:null,' +
  "n={rows:0,text:0,thinking:0,tool:0};" +
  "if(ms&&ms.length){n.rows=ms.length;for(var i=0;i<ms.length;i++){var cs=(ms[i]&&ms[i].content)||[];" +
  "for(var j=0;j<cs.length;j++){var t=cs[j]&&cs[j].content&&cs[j].content.type;" +
  'if(t==="text")n.text++;else if(t==="thinking")n.thinking++;else if(t==="tool_use")n.tool++;}}}' +
  'info.state=window.__ccHistState;info.extra=window.__ccRowExtra;info.view=n;' +
  'try{_ccSelf.sendRequest({type:"cc_hist_report",data:info});}catch(e){}' +
  '},2500);}catch(e){}};' +
  'this.getSession=function(sid,purpose,saved){var p=_ccGs(sid,purpose,saved);' +
  // Remembered for the bridges above, which may already have run without one
  // (the first poll after a prompt is what names the session).
  'if(sid)window.__ccSessionId=sid;' +
  'if(!p||typeof p.then!=="function"||purpose==="diff_refresh")return p;' +
  'window.__ccHistMore=false;window.__ccRowExtra=0;' +
  'return p.then(function(res){' +
  // The CLI writes the thinking duration on the record; the header reads it
  // from the block. Copy it across for the half the host loaded, so a resumed
  // session shows "Thought for Ns" on turns it did not stream in this window.
  // The block gets both names: thinkingDurationMs is our own field (the
  // ccThinkLabel patch falls back to it), durationMillis is the host's — its
  // fold builder sums durationMillis across a run to label the collapsed row,
  // and without it a restored thinking-only fold says a bare "Thinking" while
  // the block inside it says "Thought for Ns". Same number, two names, and
  // the outer row was the one left blind.
  'try{var _ms=res&&res.messages;for(var _i=0;_ms&&_i<_ms.length;_i++){var _r=_ms[_i],_d=_r&&Number(_r.thinkingDurationMs);' +
  'if(!(_d>0))continue;var _cs=_r.message&&_r.message.content;if(!Array.isArray(_cs))continue;' +
  'for(var _j=0;_j<_cs.length;_j++){var _b=_cs[_j];if(_b&&(_b.type==="thinking"||_b.type==="redacted_thinking")&&!(Number(_b.thinkingDurationMs)>0)){_b.thinkingDurationMs=_d;_b.durationMillis=_d;}}}' +
  "}catch(e){}" +
  'if(!res||!Array.isArray(res.messages)||!res.messages.length){window.__ccHistState="none";_ccRp({why:"no-messages"});return res;}' +
  'return _ccSelf.sendRequest({type:"cc_history",sessionId:sid,page:window.__ccHistPage||1}).then(function(h){' +
  // How much of the lost half is still on disk and not in this splice.
  'window.__ccHistMore=!!(h&&h.boundary&&h.boundary.more);' +
  'var recs=h&&h.records;if(!recs||!recs.length){window.__ccHistState="none";_ccRp({why:"no-records",tail:res.messages.length});return res;}' +
  "var seen=Object.create(null),add=[],i,n;" +
  "for(i=0;i<res.messages.length;i++){n=res.messages[i];if(n&&n.uuid)seen[n.uuid]=1;}" +
  "for(i=0;i<recs.length;i++){n=recs[i];if(n&&n.uuid&&seen[n.uuid])break;add.push(n);}" +
  'if(!add.length){window.__ccHistState="none";_ccRp({why:"nothing-new",tail:res.messages.length,recs:recs.length});return res;}' +
  "var out={};for(var k in res)out[k]=res[k];out.messages=add.concat(res.messages);" +
  // The rail draws its compaction divider after this many prompts; records
  // arrive oldest-first, so counting the user ones is the boundary itself.
  // Only prompts count as turns; the companion tool-result rows do not.
  "var cut=0;for(i=0;i<add.length;i++){var rec=add[i];if(!rec||rec.type!==\"user\")continue;" +
  "var cc=rec.message&&rec.message.content,isTool=false;" +
  "if(Array.isArray(cc)){for(var cj=0;cj<cc.length;cj++){if(cc[cj]&&cc[cj].type===\"tool_result\"){isTool=true;break;}}}" +
  "if(!isTool)cut++;}window.__ccHistCut=cut;" +
  // Kept so "load earlier" can rebuild the list in place, without asking the
  // CLI to launch again: the tail is the half the view already had.
  'window.__ccHistTail=res.messages;window.__ccHistPage=window.__ccHistPage||1;' +
  'window.__ccHistFetch=function(p){return _ccSelf.sendRequest({type:"cc_history",sessionId:sid,page:p});};' +
  'window.__ccHistFind=function(q){return _ccSelf.sendRequest({type:"cc_find",sessionId:sid,query:q});};' +
  'window.__ccRowExtra=add.length;window.__ccHistState="injected";' +
  '_ccRp({why:"injected",add:add.length,tail:res.messages.length,recs:recs.length,page:window.__ccHistPage||1});return out;' +
  '},function(e){window.__ccHistState="error";_ccRp({why:"rpc-error",err:String((e&&e.message)||e)});return res;});' +
  "});};}";
// Cumulative bridge sets. Every released spelling stays listed in
// unpatchSurgical so an upgrade can strip whatever an older build wrote.
const BRIDGE_V1 = OPEN_SNIPPET + REVIEW_V1_SNIPPET;
const BRIDGE_V2 = BRIDGE_V1 + STATS_SNIPPET;
const BRIDGE_V3 = BRIDGE_V2 + HISTORY_SNIPPET;
const BRIDGE = BRIDGE_V3 + REWIND_SNIPPET;
// Forms written by 0.5.0 / the earlier 0.6.x builds, kept so an upgrade can
// strip them without leaving a stale bridge behind.
const OLD_OPEN_SNIPPET =
  'window.__ccFileOpen??=(p,l)=>this.sendRequest({type:"open_file",filePath:p,location:l});';
const OLD_REVIEW_SNIPPET =
  'window.__ccReviewDiffs??=(d,t)=>this.sendRequest({type:"open_file_diffs",fileDiffs:t===void 0?{diffs:d}:{diffs:d,title:t}});';
const OLD_DIFFS_SNIPPET = "window.__ccSessionDiffs=this.sessionDiffs;";

const ANCHOR_A = 'sendInput($,J,Z,X){this.send({type:"io_message"';
const REPLACE_A =
  'sendInput($,J,Z,X){' +
  MARKER_A +
  BRIDGE +
  'this.send({type:"io_message"';
const ANCHOR_B =
  'openFile($,J){return this.sendRequest({type:"open_file",filePath:$,location:J})}';
const REPLACE_B =
  "openFile($,J){" +
  MARKER_B +
  BRIDGE +
  "return this.sendRequest({type:\"open_file\",filePath:$,location:J})}";
// 0.6.0 installed its bridge on sendRequest as well. Current builds minify that
// default argument to a different identifier every release, so the anchor is
// only kept for the compatibility report and for stripping old patches; the
// bridge now lives on requestInit (D), which is stable and runs before any
// transcript card can be clicked.
const ANCHOR_C = "sendRequest($,J,Z,X=d$1()){";

// requestInit runs once per connection during view startup, before history
// cards can be clicked, so both bridges exist even in a resumed session that
// has not sent a prompt yet.
const ANCHOR_D = "async requestInit(){";
// The method the view calls itself: no release has renamed it, and unlike the
// declaration around it, the `async` keyword may come and go.
const ANCHOR_D_SHAPE = /(?:async\s+)?requestInit\(\)\{/;
const OPEN_HEAD = "window.__ccFileOpen=(p,l)=>";
const EARLY_SNIPPET = CHANNEL_SNIPPET + SESSION_SNIPPET;
// Announce which generation this running page was built from, once per
// connection: the one honest answer to "is the window running the patched
// code the doctor says is on disk".
const GEN_REPORT =
  'try{this.sendRequest({type:"cc_gen",gen:"' + PATCH_GEN_NAME + '"}).then(function(){},function(){});}catch(e){}';
const D_INSERT = MARKER_D + GEN_REPORT + EARLY_SNIPPET + BRIDGE;

// The template tab: a pinned Claude tab in a locked group that never runs a
// session of its own. Its first prompt is handed to a fresh conversation tab
// (the official "new conversation" path, carrying the prompt as initialPrompt)
// and the template stays blank so it can launch the next one.
const MARKER_TPL_SEND = "/*cc-tpl-send*/";
const MARKER_TPL_SEND_END = "/*cc-tpl-send-end*/";
const MARKER_TPL_KICK = "/*cc-tpl-kick*/";
const MARKER_TPL_KICK_END = "/*cc-tpl-kick-end*/";
const MARKER_TPL_FN = "/*cc-tpl-fn*/";
const MARKER_TPL_FN_END = "/*cc-tpl-fn-end*/";
// The intercept lives at the one place that cannot be misidentified: the
// composer submit handler's own send call (`await $.send(text, attachments,
// ideContextFlag, {kind:"human"}, {inlinePastes, …}),scroll()`), anchored by
// the two literal argument objects. Earlier attempts hooked the store's send()
// pipeline by body shape — the only method matching it is the right pipeline,
// but nothing proved the composer reaches it, and a silent miss looks exactly
// like a refused handoff. Here the match is the call itself; whatever object
// owns it, this line is what a typed prompt executes.
// 2.1.337 renamed the first argument and added fields after `inlinePastes`
// (`canEdit`, `fromCompactButton`, `atPress`), so the options object is
// captured whole and passed through untouched; the paste value is kept as its
// own capture because that is what ccTplAsk inspects.
const ANCHOR_TPL_CALL_SHAPE =
  /await ([A-Za-z_$][\w$]*)\.send\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*),\{kind:"human"\},(\{inlinePastes:([A-Za-z_$][\w$]*)[^{}]*\})\)/;
const tplCallReplace = (r: string, t: string, a: string, q: string, opts: string, p: string): string =>
  "await (await ccTplAsk(" + r + "," + t + "," + a + "," + p + "))?void 0:" +
  r + ".send(" + t + "," + a + "," + q + ',{kind:"human"},' + opts + ")";
// The spawned tab's initialPrompt: the official view parks it in a preact
// effect that copies it into the composer and clears the signal. Matched by
// that statement's shape; 80ms later, if the session is still empty, the
// prompt is cleared from the composer and sent through the store pipeline —
// which no longer intercepts anything, so a kicked send always really sends.
// A missed anchor degrades to the official behavior: prefilled, waiting for
// Enter.
// 2.1.341 inserted `e.noteBoxFilled()` between the fill and the clear, so the
// two halves of the kick are no longer adjacent. The middle call is optional
// and never contains a brace; the three captures stay the component ref, the
// prompt text and the store.
const ANCHOR_TPL_KICK_SHAPE =
  /([A-Za-z_$][\w$]*)\.current\?\.setInputText\(([A-Za-z_$][\w$]*)\),(?:[^{}]{0,80}?,)?([A-Za-z_$][\w$]*)\.initialPrompt\.value=void 0/;
const tplKickInsert = (c: string, p: string, st: string): string =>
  MARKER_TPL_KICK +
  ";try{var _ccS=" + st + ",_ccP=" + p + ",_ccC=" + c + ";" +
  'if(_ccP&&typeof _ccP==="string"&&_ccS&&typeof _ccS.send==="function"){' +
  "setTimeout(function(){try{" +
  'if(!_ccP.trim())return;' +
  "var _ccMs=_ccS.messages&&Array.isArray(_ccS.messages.value)?_ccS.messages.value:null;" +
  'if(_ccMs&&_ccMs.some(function(m){return m&&m.type==="user";}))return;' +
  'if(_ccC&&_ccC.current&&typeof _ccC.current.setInputText==="function")_ccC.current.setInputText("");' +
  '_ccS.send(_ccP,void 0,void 0,{kind:"human"},void 0);' +
  "}catch(e){}},80);}}catch(e){}" +
  MARKER_TPL_KICK_END;
// ccTplAsk, appended at the end of the bundle next to ccThinkLabel (hoisted,
// so the mid-file call site can reference it). Only still-blank sessions
// engage: anything with history returns immediately. A blocked handoff probes
// once with the reason; an error probes too, so a broken route says itself in
// the output channel instead of failing silently.
const TPL_FN =
  "async function ccTplAsk(store,text,att,pastes){" +
  "try{" +
  'if(!store||typeof text!=="string"||!text.trim())return false;' +
  // "Blank" means no question has been asked yet — no user record in the
  // transcript — not a zero-length array: fresh pages can carry non-user
  // placeholder rows that would otherwise silently disarm the handoff.
  "var msgs=store.messages&&Array.isArray(store.messages.value)?store.messages.value:null;" +
  "var blank=!msgs||!msgs.some(function(m){return m&&m.type===\"user\";});" +
  "if(!blank){" +
  'if(!window.__ccTplNb){window.__ccTplNb=1;try{store.getConnection().then(function(l){l.sendRequest({type:"cc_delegate_probe",nonblank:msgs.length}).then(function(){},function(){});},function(){});}catch(e){}}' +
  "return false;}" +
  "var att1=att&&att.length,ip1=pastes&&pastes.inlinePastes&&pastes.inlinePastes.length," +
  "cold=!!(window.__ccTplAt&&Date.now()-window.__ccTplAt<800);" +
  "if(att1||ip1||cold){" +
  'try{store.getConnection().then(function(l){l.sendRequest({type:"cc_delegate_probe",att:att1?1:0,ip:ip1?1:0,cold:cold?1:0}).then(function(){},function(){});},function(){});}catch(e){}' +
  "return false;}" +
  "window.__ccTplAt=Date.now();" +
  "var l2=await store.getConnection();" +
  'var r=await l2.sendRequest({type:"cc_delegate",text:text});' +
  "if(r&&r.delegated)return true;" +
  "window.__ccTplAt=0;" +
  "return false;" +
  "}catch(e){" +
  "window.__ccTplAt=0;" +
  'try{if(store&&store.getConnection)store.getConnection().then(function(l){l.sendRequest({type:"cc_delegate_probe",err:1}).then(function(){},function(){});},function(){});}catch(e2){}' +
  "return false;}}";
const TPL_TAIL =
  "\n;" + MARKER_TPL_FN + "\n;" + TPL_FN + "\n;" + MARKER_TPL_FN_END;


const LEGACY_SNIPPET = "/*cc-cf-open*/" + OLD_OPEN_SNIPPET;
const V1_ANCHOR = 'sendInput($,J,Z,X){/*cc-cf-open*/';

// Where the cases go: the head of the dispatcher's own switch, found through
// the method name the host calls itself and the `.request.type` it switches
// on. The old anchor was `case"open_file_diffs":` — a protocol this project's
// own notes already call dead, and one Anthropic can delete outright.
// 2.1.332 starts the discriminant with the trust gate, as a comma expression:
// `switch(this.refuseHostRequest(e.request),e.request.type){`. The optional
// prefix accepts that without relaxing the rest: the discriminant must still
// end in this request's `.request.type`, and anything else is not our switch.
const HOST_SWITCH_SHAPE =
  /(?:async\s+)?processRequest\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)\)\{switch\((?:[^;{}]{0,200}?,)?\1\.request\.type\)\{/;
// The weaker form, used only if the method is ever renamed: still keyed on
// `.request.type`, which no minifier renames.
const HOST_SWITCH_SHAPE_LOOSE = /switch\((?:[^;{}]{0,200}?,)?([A-Za-z_$][\w$]*)\.request\.type\)\{/;
/** Legacy: what 0.6–0.11.44 inserted before, kept for stripping old installs. */
const HOST_CASE_INSERT = 'case"open_file_diffs":';
const HOST_MARKER_CASE_END = "/*cc-cf-host-case-end*/";
/** Bumped when the case bodies change, so an old install is re-patched once. */
const HOST_CASE_VERSION = "/*cc-cf-host-case-v14*/";
// Returns how many diffs were actually opened: `openFileDiffs` silently does
// nothing when every entry is unchanged, and the card turns that into
// "open the file instead" rather than a click that appears to do nothing.
const HOST_CASE_SNIPPET =
  'case"cc_review":{const d=await ccReviewDiffs($.request.files,$.request.title),ks=Object.keys(d.diffs),n=ks.length;' +
  // One file gets a plain two-way diff: the multi-diff editor would add its
  // file navigator for a single entry, which is only noise there.
  'if(n===1){const k=ks[0],c=d.diffs[k],u=ccV().Uri.file(k),' +
  'l=this.leftTempFileProvider.createFile(k,c.oldContent===null?"":c.oldContent).uri,' +
  'r=c.newContent===null?this.readOnlyTempFileProvider.createFile(k,"").uri:u;' +
  'await ccV().commands.executeCommand("vscode.diff",l,r,d.title||k,{preview:!0});}' +
  'else if(n>1){await this.openFileDiffs(d);}' +
  // Each changed hunk becomes one Information diagnostic on the new side, so
  // the review also lands in the Problems panel with clickable locations.
  'if(ccV().workspace.getConfiguration("claudeChatKit").get("reviewDiagnostics")!==false){try{' +
  'const ms=await ccReviewMarkers($.request.files);' +
  'if(!this.__ccDiag)this.__ccDiag=ccV().languages.createDiagnosticCollection("claude-chat-kit");' +
  'const col=this.__ccDiag,by=Object.create(null);col.clear();' +
  'for(let i=0;i<ms.length&&i<600;i++){const m=ms[i];' +
  'if(!by[m.file])by[m.file]=[];if(by[m.file].length>=40)continue;' +
  'const dg=new(ccV().Diagnostic)(new(ccV().Range)(m.line-1,0,m.line-1,200),m.text,ccV().DiagnosticSeverity.Information);' +
  'dg.source="Claude Chat Kit";by[m.file].push(dg);}' +
  'for(const f in by)col.set(ccV().Uri.file(f),by[f]);' +
  '}catch(e){}}' +
  'return {type:"cc_review_response",opened:n};}' +
  'case"cc_stats":return {type:"cc_stats_response",stats:await ccFileStats($.request.files)};' +
  // What the view ended up painting, sent from inside the page a couple of
  // seconds after a splice. The host can only say what it handed over; this is
  // the one place that sees what the message list actually kept.
  'case"cc_hist_report":{' +
  'ccLog("view "+JSON.stringify($.request.data||null));' +
  'return {type:"cc_hist_report_response",ok:true};}' +
  // Search the whole transcript, not just the painted window. Each hit names
  // the page that would show it, so the view can load and land on it.
  'case"cc_find":{' +
  'const g3=$.channelId||$.request.channelId,' +
  'ch3=g3&&typeof this.channels.get==="function"?this.channels.get(g3):void 0,' +
  'sid3=ch3&&ch3.sessionId||$.request.sessionId;' +
  'const fr=await ccFindHistory(sid3,$.request.query,$.request.limit);' +
  'ccLog("find "+JSON.stringify({q:$.request.query,hits:fr.matches.length,scanned:fr.scanned}));' +
  'return Object.assign({type:"cc_find_response"},fr);}' +
  // The card the Stop hook just wrote for this turn. The view polls it rather
  // than receiving a push because the hook runs in its own process, outside
  // this one. `after` is 0 in practice: the page re-asks for the tail every
  // couple of seconds so a React re-render that drops the node can be undone.
  'case"cc_cards":{' +
  'const g5=$.channelId||$.request.channelId,' +
  'ch5=g5&&typeof this.channels.get==="function"?this.channels.get(g5):void 0,' +
  'sid5=ch5&&ch5.sessionId||$.request.sessionId,' +
  'cr=ccReadCards(sid5,$.request.after);' +
  // Logged only when the count changes: the view polls this every couple of
  // seconds, and one line per poll filled the log in minutes.
  'if(cr.cards.length!==ccCardLogN){ccCardLogN=cr.cards.length;' +
  'if(cr.cards.length)ccLog("cards "+cr.cards.length+" sid "+String(sid5||"").slice(0,8));}' +
  // `sid` names the session the file was read for, or null when the host
  // could not name this page at all. The page uses it to tell "this session
  // has no cards" (fences are stale echoes, fold them away) from "I do not
  // know which session you are" (the hook is on the fence path, so the fence
  // IS the card). Without the distinction an unnamed page hid its own card.
  'return Object.assign({type:"cc_cards_response",sid:typeof sid5==="string"&&sid5?sid5:null},cr);}' +
  // Sent by the page once it is running. The hook only stops asking the model
  // for the fence while this exists, so an old webview or a turned-off
  // renderer keeps the echo path instead of silently losing the card.
  'case"cc_cap":{' +
  'const g7=$.channelId||$.request.channelId,' +
  'ch7=g7&&typeof this.channels.get==="function"?this.channels.get(g7):void 0,' +
  'sid7=ch7&&ch7.sessionId||$.request.sessionId;' +
  // ok:false means the page asked before the session had a name (a brand-new
  // conversation: the channel exists but has not been bound yet). The page
  // retries instead of waiting a full announce interval.
  'ccWriteCap(sid7);' +
  'return {type:"cc_cap_response",ok:typeof sid7==="string"&&/^[A-Za-z0-9_-]{8,64}$/.test(sid7)};}' +
  'case"cc_tool_times":{' +
  'const g6=$.channelId||$.request.channelId,' +
  'ch6=g6&&typeof this.channels.get==="function"?this.channels.get(g6):void 0,' +
  'sid6=ch6&&ch6.sessionId||$.request.sessionId,' +
  'tt=ccToolTimes(sid6,$.request.limit);' +
  'return Object.assign({type:"cc_tool_times_response"},tt);}' +
  // The view knows its channel id; the channel knows its session id; the
  // session id names the transcript on disk. ready:false means "no channel yet",
  // which the webview retries rather than treating as "nothing to show".
  'case"cc_history":{' +
  'if(ccV().workspace.getConfiguration("claudeChatKit").get("history")===false)return {type:"cc_history_response",ready:true,records:[],boundary:null};' +
  'const g=$.channelId||$.request.channelId,' +
  'ch=g&&typeof this.channels.get==="function"?this.channels.get(g):void 0,' +
  'sid=ch&&ch.sessionId||$.request.sessionId;' +
  'const hr=await ccSessionHistory(sid,$.request.page);' +
  // One line per page in the host log. When the view looks empty the first
  // question is always whether the splice had anything to splice, and this
  // answers it without a round trip through devtools.
  'ccLog("page "+($.request.page||1)+" records "+((hr&&hr.records&&hr.records.length)||0)+' +
  '" blocks "+ccBlocks(hr&&hr.records)+" boundary "+JSON.stringify((hr&&hr.boundary)||null));' +
  'return Object.assign({type:"cc_history_response"},hr);}' +
  // In-place rewind: the official fork branches into a new session, which is
  // not what "edit the prompt I already sent" wants. Cut this session's
  // transcript back to the message before the prompt, stop the process (it
  // still holds the dropped turn in memory) and let the view relaunch, which
  // resumes from the shortened file under the same session id.
  'case"cc_rewind":{' +
  'if(ccV().workspace.getConfiguration("claudeChatKit").get("rewindEdit")===false)return {type:"cc_rewind_response",error:"rewind is off in settings"};' +
  'const g=$.channelId||$.request.channelId,' +
  'ch=g&&typeof this.channels.get==="function"?this.channels.get(g):void 0,' +
  'sid=ch&&ch.sessionId||$.request.session;' +
  // Look before leaping: a missing transcript or anchor must not stop the
  // session, so the dry pass runs first and nothing else happens if it fails.
  'if(!g)return {type:"cc_rewind_response",error:"this view has no live session yet"};' +
  'const pre=await ccTruncateSession(sid,$.request.at,!0);' +
  'if(!pre.ok)return Object.assign({type:"cc_rewind_response",session:sid},pre);' +
  'try{await this.closeChannel(g,!1);}catch(e){}' +
  'await new Promise(function(r){setTimeout(r,150);});' +
  'const rw=await ccTruncateSession(sid,$.request.at);' +
  'return Object.assign({type:"cc_rewind_response",session:sid},rw);}' +
  // The template tab's handoff. The sending store asked on behalf of a still
  // empty session; the host decides with facts the webview cannot see. Every
  // refusal is conservative: the prompt just runs in the template tab as if
  // the feature were off. This dispatcher's `this` is the panel's own comms
  // (an F0), which only knows its own channels — the cross-tab census needs
  // the session manager, captured by the host mgr patch below. The census is
  // session bindings, not tab titles: `sessionPanels` gains the spawned tab's
  // session within a beat of its launch, which re-arms the next handoff
  // without waiting for a generated title.
  'case"cc_delegate":{' +
  'if(ccV().workspace.getConfiguration("claudeChatKit").get("templateTab")===false){ccLogX("template no: setting off");return {type:"cc_delegate_response",delegated:false};}' +
  // The pinned+locked shape is RECORDED, not enforced: VS Code\'s own UI can
  // show a lock and a pin on a tab whose API state reads unpinned/unlocked
  // (observed in the field), and gating on an unreadable signal just refuses
  // forever. The census below is the real gate — the sender is the single
  // blank Claude tab or the handoff does not happen.
  'const v8=ccV(),t8=v8.window.tabGroups,' +
  'c8=w8=>!!w8&&!!w8.input&&typeof w8.input.viewType==="string"&&w8.input.viewType.includes("claudeVSCodePanel"),' +
  'm8=globalThis.__ccTplMgr;' +
  'ccLogX("template shape: "+(t8.all.map(q9=>"["+(q9.lock?"L":"-")+q9.tabs.map(t9=>c8(t9)?(t9.isPinned?"P":"c"):"o").join("")+"]").join(" ")||"none"));' +
  'if(!m8||typeof m8.claudeTabs!=="function"||!(m8.sessionPanels instanceof Map)){ccLogX("template no: manager not captured yet");return {type:"cc_delegate_response",delegated:false,why:"host"};}' +
  'const n8=m8.claudeTabs().length;' +
  'if(n8<1||m8.sessionPanels.size<n8-1){ccLogX("template no: census tabs "+n8+" sessions "+m8.sessionPanels.size);return {type:"cc_delegate_response",delegated:false,why:"blank-census"};}' +
  'if(m8.__ccTplAt&&Date.now()-m8.__ccTplAt<800)return {type:"cc_delegate_response",delegated:false,why:"cooldown"};' +
  'm8.__ccTplAt=Date.now();' +
  // primaryEditor.open is the session manager\'s "New session" path: it lands
  // in the full-editor chat window (createPanel with fullEditor=true), which
  // is the clean layout the feature is meant to spawn — editor.open would
  // create the narrow panel variant instead.
  'try{await v8.commands.executeCommand("claude-vscode.primaryEditor.open",void 0,$.request.text);}' +
  'catch(e){m8.__ccTplAt=0;ccLogX("template error: "+String((e&&e.message)||e));return {type:"cc_delegate_response",delegated:false,error:String((e&&e.message)||e)};}' +
  'ccLogX("template: handed off to a new tab");' +
  // Linkage with Claude Cockpit: once the new tab exists, bring its Context
  // view forward when that extension is installed and loaded. The built-in
  // `<viewId>.focus` command accepts `{preserveFocus:true}`: it reveals the
  // view container (wherever the user has moved the view) and expands the
  // view, without pulling the keyboard away from the new tab and its running
  // prompt. A missing or older Cockpit, a disabled extension or a renamed
  // view is a no-op — never a failed handoff.
  'if(ccV().workspace.getConfiguration("claudeChatKit").get("revealContextPanel")!==false){' +
  'try{' +
  'const ce9=ccV().extensions.getExtension("phoebechibi.claude-context-panel"),' +
  'vs9=ce9&&ce9.packageJSON&&ce9.packageJSON.contributes&&ce9.packageJSON.contributes.views,' +
  'hv9=function(a){for(const k in a){const l=a[k];if(Array.isArray(l)&&l.some(function(x){return x&&x.id==="claudeContextPanelView";}))return true;}return false;};' +
  'if(ce9&&ce9.isActive&&vs9&&hv9(vs9)){' +
  'await ccV().commands.executeCommand("claudeContextPanelView.focus",{preserveFocus:true});' +
  'ccLogX("reveal context: revealed");' +
  '}else ccLogX("reveal context: "+(ce9?(ce9.isActive?"view missing":"not active"):"no cockpit"));' +
  '}catch(e){ccLogX("reveal context: "+String((e&&e.message)||e));}' +
  '}' +
  'return {type:"cc_delegate_response",delegated:true};}' +
  'case"cc_delegate_probe":{ccLogX("template ask blocked: "+JSON.stringify($.request));return {type:"cc_delegate_probe_response",ok:true};}' +
  // One line per loaded chat page, naming the generation it actually runs —
  // the ground truth about whether the window is on the patched bundle.
  'case"cc_gen":{ccLogX("webview gen: "+String($.request.gen||"?"));return {type:"cc_gen_response",ok:true};}';
/** The snippet is written against `$.request`; a build that names the message
 *  differently gets the same text with the local substituted. */
const hostCaseSnippet = (local: string): string =>
  HOST_CASE_SNIPPET.split("$.").join(local + ".");
// The official minifier renames this function's parameters every release
// (`function fr1($,J,Q)` became `function fr1($,J)` in 2.1.311), so the anchor
// is matched by shape and the matched text is written back verbatim.
const HOST_FN_ANCHOR_SHAPE = /(?:async\s+)?function fr1\([^)]*\)\{/;
const HOST_FN = [
  // The vscode module's local alias in the official bundle is minified and
  // changes between releases (D1 in 2.1.310, S1 in 2.1.311) — a handler that
  // referenced it threw on every request, which is what silently disabled the
  // history splice. `require("vscode")` is what the bundle itself calls, so it
  // cannot be renamed; lazy, because the suites evaluate this block standalone.
  "function ccV(){return require(\"vscode\");}",
  // Template verdicts also land in a file: the output channel needs the right
  // picker and a working screen, the file needs nothing.
  "function ccLogX(m){ccLog(m);try{require(\"fs\").appendFileSync(ccStateDir()+\"/template.log\",new Date().toISOString()+\" \"+m+\"\\n\");}catch(e){}}",
  "var ccCardLogN=-1;",
  "async function ccReviewDiffs(files,title){",
  'var fs=require("fs"),cp=require("child_process"),path=require("path");',
  "var list=Array.isArray(files)?files.slice(0,120):[],diffs=Object.create(null);",
  "for(var i=0;i<list.length;i++){",
  "var p=list[i];if(typeof p!==\"string\"||!p)continue;",
  "var n=null,o=null,skip=false;",
  "try{var b=fs.readFileSync(p);if(b.length>2097152||b.includes(0))skip=true;else n=b.toString(\"utf8\");}catch(e){}",
  "if(!skip){try{",
  // Resolve symlinks (/tmp -> /private/tmp on macOS) before asking git for a
  // root, or the relative path points outside the repository.
  "var real=p;try{real=fs.realpathSync(p);}catch(e){try{real=path.join(fs.realpathSync(path.dirname(p)),path.basename(p));}catch(e2){}}",
  'var root=cp.execFileSync("git",["-C",path.dirname(real),"rev-parse","--show-toplevel"],{encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();',
  'var rel=path.relative(root,real).split(path.sep).join("/");',
  'o=cp.execFileSync("git",["-C",root,"show","HEAD:"+rel],{encoding:"utf8",maxBuffer:2097152,stdio:["ignore","pipe","ignore"]});',
  "}catch(e){if(e&&e.code===\"ERR_CHILD_PROCESS_STDIO_MAXBUFFER\")skip=true;else o=null;}}",
  "if(skip||o===n||(o===null&&n===null))continue;",
  "diffs[p]={oldContent:o,newContent:n};",
  "}",
  'return {diffs:diffs,title:typeof title==="string"&&title?title:"Review changes"};',
  "}",
  // Additions/deletions per file against HEAD, for the "+12 -3" the card shows.
  // One `git diff --numstat` per repository; untracked files (absent from that
  // output) are counted from disk, everything else is 0/0.
  "async function ccFileStats(files){",
  'var fs=require("fs"),cp=require("child_process"),path=require("path");',
  "var stats=Object.create(null),list=Array.isArray(files)?files.slice(0,200):[],groups=Object.create(null);",
  "function count(p){try{var st=fs.statSync(p);if(st.size>2097152)return null;var s=fs.readFileSync(p,\"utf8\");",
  "if(s.indexOf(String.fromCharCode(0))>=0)return null;if(s===\"\")return 0;",
  "var n=s.split(\"\\n\").length;return s.charAt(s.length-1)===\"\\n\"?n-1:n;}catch(e){return null;}}",
  "for(var i=0;i<list.length;i++){var p=list[i];if(typeof p!==\"string\"||!p)continue;",
  "var real=p;try{real=fs.realpathSync(p);}catch(e){try{real=path.join(fs.realpathSync(path.dirname(p)),path.basename(p));}catch(e2){}}",
  'var root=null;try{root=cp.execFileSync("git",["-C",path.dirname(real),"rev-parse","--show-toplevel"],{encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();}catch(e){}',
  "if(!root){var lnp=count(p);if(lnp!==null)stats[p]=[lnp,0];continue;}",
  'var rel=path.relative(root,real).split(path.sep).join("/");',
  "var g=groups[root]||(groups[root]={root:root,rel:[],orig:Object.create(null)});g.rel.push(rel);g.orig[rel]=p;",
  "}",
  "for(var r in groups){var grp=groups[r],seen=Object.create(null);",
  'try{var txt=cp.execFileSync("git",["-C",grp.root,"diff","--numstat","--no-renames","HEAD","--"].concat(grp.rel),{encoding:"utf8",maxBuffer:8388608,stdio:["ignore","pipe","ignore"]});',
  "var rows=txt.split(\"\\n\");",
  "for(var j=0;j<rows.length;j++){var m=rows[j].split(\"\\t\");if(m.length<3)continue;var rp=m[2];if(!(rp in grp.orig))continue;seen[rp]=1;",
  "if(m[0]===\"-\"||m[1]===\"-\")continue;stats[grp.orig[rp]]=[parseInt(m[0],10)||0,parseInt(m[1],10)||0];}}catch(e){}",
  "var rest=[];for(var q=0;q<grp.rel.length;q++){if(!seen[grp.rel[q]])rest.push(grp.rel[q]);}",
  "if(rest.length){var untracked=Object.create(null);",
  'try{var out=cp.execFileSync("git",["-C",grp.root,"ls-files","-z","--others","--exclude-standard","--"].concat(rest),{encoding:"utf8",maxBuffer:8388608,stdio:["ignore","pipe","ignore"]});',
  "var parts=out.split(String.fromCharCode(0));for(var z=0;z<parts.length;z++){if(parts[z])untracked[parts[z]]=1;}}catch(e){}",
  "for(var q2=0;q2<rest.length;q2++){var rr=rest[q2],orig=grp.orig[rr];",
  "if(untracked[rr]){var ln2=count(orig);if(ln2!==null)stats[orig]=[ln2,0];}else{stats[orig]=[0,0];}}",
  "}}",
  "return stats;",
  "}",
  // ---- review diagnostics -------------------------------------------------
  // One marker per changed hunk, anchored on the new side, so a review also
  // shows up in the Problems panel. `-U0` keeps it to the changed lines only.
  "async function ccReviewMarkers(files){",
  'var fs=require("fs"),cp=require("child_process"),path=require("path");',
  "var list=Array.isArray(files)?files.slice(0,60):[],out=[],i;",
  "for(i=0;i<list.length;i++){",
  'var p=list[i];if(typeof p!=="string"||!p)continue;',
  "var real=p;try{real=fs.realpathSync(p);}catch(e){try{real=path.join(fs.realpathSync(path.dirname(p)),path.basename(p));}catch(e2){}}",
  "var root=null,rel=null;",
  'try{root=cp.execFileSync("git",["-C",path.dirname(real),"rev-parse","--show-toplevel"],{encoding:"utf8",stdio:["ignore","pipe","ignore"]}).trim();',
  'rel=path.relative(root,real).split(path.sep).join("/");}catch(e){continue;}',
  "var txt;",
  'try{txt=cp.execFileSync("git",["-C",root,"diff","--no-color","--no-ext-diff","--unified=0","HEAD","--",rel],{encoding:"utf8",maxBuffer:4194304,stdio:["ignore","pipe","ignore"]});}catch(e){continue;}',
  "out=out.concat(ccHunkMarkers(txt,p));",
  "if(out.length>=600)break;",
  "}",
  "return out;}",
  "function ccHunkMarkers(txt,file){",
  'var lines=String(txt).split(String.fromCharCode(10)),out=[],cur=null,n=0,i,L,m;',
  "function flush(){if(!cur)return;",
  'if(!cur.text&&cur.removed)cur.text="Removed: "+cur.removed;',
  "if(cur.text){if(cur.text.length>160)cur.text=cur.text.slice(0,160)+String.fromCharCode(8230);",
  "out.push({file:file,line:cur.line,text:cur.text});}cur=null;}",
  "for(i=0;i<lines.length;i++){L=lines[i];",
  'if(L.charAt(0)==="@"&&L.charAt(1)==="@"){flush();if(++n>40)break;',
  "m=/^@@ -[0-9]+(?:,[0-9]+)? \\+([0-9]+)(?:,([0-9]+))? @@/.exec(L);",
  "if(!m)continue;cur={line:Math.max(1,parseInt(m[1],10)),text:null,removed:null};continue;}",
  "if(!cur)continue;",
  'if(L.charAt(0)==="+"&&L.slice(0,3)!=="+++"&&!cur.text)cur.text=L.slice(1).trim();',
  'else if(L.charAt(0)==="-"&&L.slice(0,3)!=="---"&&!cur.removed)cur.removed=L.slice(1).trim();',
  "}",
  "flush();return out;}",
  // ---- pre-compaction history -------------------------------------------
  // The webview drops every turn before the last compaction; the transcript
  // JSONL on disk still has them. Parsed once per file revision (mtime+size),
  // because a compaction-prone session is long and this runs on demand.
  "var ccHistCache=Object.create(null),ccToolCache={k:null,r:null};",
  // console.log from the official host goes nowhere readable, so the record
  // goes to a file both halves can append to.
  "function ccLog(msg){try{",
  'var fs9=require("fs"),os9=require("os"),p9=require("path"),f9=p9.join(os9.tmpdir(),"claude-chat-kit.log");',
  "fs9.appendFileSync(f9,new Date().toISOString()+' '+String(msg)+String.fromCharCode(10));",
  "}catch(e){}}",
  // Session bookkeeping the renderer never reads (measured against the view
  // bundle). A long history is mostly envelope otherwise: a dozen inert fields
  // per line cost more than the text of the conversation itself.
  "var CC_HIST_DROP={requestRef:1,requestedModel:1,userType:1,perTurnEffort:1,apiBlockIndex:1,",
  "thinkingDisplay:1,thinkingDurationMs:1,slug:1,entrypoint:1,gitBranch:1,version:1,effort:1};",
  'function ccHistText(c){if(typeof c==="string")return c;if(!Array.isArray(c))return "";var out="",i;',
  'for(i=0;i<c.length;i++){var b=c[i];if(!b||b.type!=="text"||typeof b.text!=="string")continue;',
  'out+=(out?String.fromCharCode(10,10):"")+b.text;}return out;}',
  // Reasoning blocks. The CLI writes them as their own assistant line on
  // sessions whose model streams one block per message, so a scan keyed on
  // text drops every thought; this is what the scan keeps instead.
  "function ccHistThinking(c){",
  'if(!Array.isArray(c))return "";var out="",i,b;',
  'for(i=0;i<c.length;i++){b=c[i];if(b&&b.type==="thinking"&&typeof b.thinking==="string")out+=b.thinking;}',
  "return out;}",
  // The result half of a tool call. It lives in a *different* transcript line
  // (a user-role message), so the scan pairs them by tool_use id before the
  // restored turn can be painted as a real tool row.
  "function ccToolResultBlocks(c){",
  "if(!Array.isArray(c))return null;var out=null,i,b,txt;",
  'for(i=0;i<c.length;i++){b=c[i];if(!b||b.type!=="tool_result"||typeof b.tool_use_id!=="string")continue;',
  'txt=typeof b.content==="string"?b.content:ccHistText(b.content);',
  // The row itself (name + argument) is what a reader scans for; the result
  // body only shows when expanded, so a short prefix is enough to tell the
  // rows apart and keeps a long history inside one payload budget.
  'if(txt.length>240)txt=txt.slice(0,240)+String.fromCharCode(8230);',
  "(out||(out=[])).push({type:'tool_result',tool_use_id:b.tool_use_id,content:[{type:'text',text:txt}],is_error:b.is_error===true});}",
  "return out;}",
  "function ccToolUseIds(c){",
  "if(!Array.isArray(c))return [];var out=[],i,b;",
  'for(i=0;i<c.length;i++){b=c[i];if(b&&b.type==="tool_use"&&typeof b.id==="string")out.push(b.id);}',
  "return out;}",
  // The companion message that carries those results, so the view pairs it
  // with the tool_use and paints one finished row instead of a spinner.
  "function ccHistResults(r,blocks){",
  'var out={type:"user",uuid:String(r.uuid||"x")+"-tool",message:{role:"user",content:blocks},',
  'parentUuid:r.uuid||null,is_meta:false,parent_tool_use_id:null,isSynthetic:false};',
  "if(typeof r.sessionId==='string')out.session_id=r.sessionId;",
  "if(typeof r.timestamp==='string')out.timestamp=r.timestamp;",
  "return out;}",
  // A one-line summary of a tool call's argument, for the restored rows.
  "function ccToolBrief(b){",
  'var i=b&&b.input&&typeof b.input==="object"?b.input:{},v="",j,',
  'keys=["file_path","notebook_path","path","command","pattern","url","query","prompt","description"];',
  'for(j=0;j<keys.length;j++){if(typeof i[keys[j]]==="string"&&i[keys[j]]){v=i[keys[j]];break;}}',
  'if(!v){try{v=JSON.stringify(i);}catch(e){v="";}}',
  'v=String(v||"").replace(/\\s+/g," ").trim();',
  'if(v.length>160)v=v.slice(0,160)+String.fromCharCode(8230);',
  'return {name:typeof b.name==="string"&&b.name?b.name:"Tool",detail:v};}',
  // A transcript record in the shape the webview feeds to its own renderer
  // ({type,uuid,message,timestamp}), so it can be spliced into getSession's
  // result and painted by React. The message content stays text+thinking (a
  // restored tool_use without its result would read as a permanently running
  // tool); tool calls travel beside it in `tools`, which only the fallback
  // block reads.
  "function ccHistRecord(r,noTools,noThink){",
  'var m=r.message||{},c=m.content,o=[],i,b,tx,tools=[];',
  'if(typeof c==="string")o.push({type:"text",text:c});',
  'else if(Array.isArray(c)){for(i=0;i<c.length;i++){b=c[i];if(!b)continue;',
  'if(b.type==="thinking"&&noThink===true)continue;',
  'if(b.type==="tool_use"){if(noTools)continue;if(tools.length<12)tools.push(ccToolBrief(b));',
  // Kept whole so the view can render the row itself; the argument is
  // truncated because a Write payload can be megabytes.
  "var bi={},bk;try{bi=JSON.parse(JSON.stringify(b.input||{}));}catch(e){bi={};}",
  "for(bk in bi){if(typeof bi[bk]==='string'&&bi[bk].length>500)bi[bk]=bi[bk].slice(0,500);}",
  'o.push({type:"tool_use",id:typeof b.id==="string"?b.id:"",name:typeof b.name==="string"?b.name:"Tool",input:bi});continue;}',
  'if(b.type==="text"&&typeof b.text==="string")tx=b.text;',
  'else if(b.type==="thinking"&&typeof b.thinking==="string")tx=b.thinking;',
  "else continue;",
  // Thinking is capped hard: it is the most verbose part of a transcript and a
  // restored row only needs its opening to be recognisable.
  'if(tx.length>(b.type==="text"?8000:400))tx=tx.slice(0,b.type==="text"?8000:400)+String.fromCharCode(10,8230);',
  // The duration the CLI stored sits on the record, not on the block; the
  // header reads it from the block, so carry it across (see ccThinkAlt).
  'var tdm=Number(r.thinkingDurationMs);',
  'o.push(b.type==="text"?{type:"text",text:tx}:{type:"thinking",thinking:tx,signature:typeof b.signature==="string"?b.signature:void 0,',
  "thinkingDurationMs:tdm>0?tdm:void 0});}}",
  "if(!o.length&&!tools.length)return null;",
  // Everything else travels as it sits in the transcript. The view paints
  // these objects directly, and the fields it keys on (origin, is_meta,
  // message.model, id) decide whether a row reads as a prompt, a reply or a
  // system note — rebuilding a minimal object loses exactly that.
  "var out={},k;",
  'for(k in r)if(k!=="message"&&CC_HIST_DROP[k]!==1)out[k]=r[k];',
  'out.message={role:(m&&m.role)||r.type,content:o};',
  "if(m&&m.id)out.message.id=m.id;",
  "if(m&&m.model)out.message.model=m.model;",
  // Token bookkeeping for a turn that already finished: the view only reads
  // usage for the live prompt's cache anchor, and it is the single largest
  // field on a restored record.
  'if(typeof r.sessionId==="string")out.session_id=r.sessionId;',
  "out.parent_tool_use_id=null;",
  "out.is_meta=r.isMeta===true||r.isCompactSummary===true||r.isVisibleInTranscriptOnly===true;",
  "if(tools.length)out.tools=tools;",
  "return out;}",
  "function ccBlocks(recs){",
  "if(!recs||!recs.length)return 'none';",
  'var t=0,h=0,u=0,i,j,cs,ty;',
  "for(i=0;i<recs.length;i++){cs=(recs[i]&&recs[i].message&&recs[i].message.content)||[];",
  'for(j=0;j<cs.length;j++){ty=cs[j]&&cs[j].type;if(ty==="tool_use")u++;else if(ty==="thinking")h++;else if(ty==="text")t++;}}',
  'return "text "+t+" think "+h+" tool "+u;}',
  // Whole-file search: the view can only search what it has painted, and the
  // painted half is a window. The walk goes backwards from the end so hits come
  // newest first and each one knows its distance from the last compaction —
  // which is exactly the page that would paint it.
  "async function ccFindHistory(id,query,limit){",
  'var fs=require("fs"),fsp=fs.promises,os=require("os"),path=require("path"),',
  "out={ready:false,total:0,matches:[],scanned:0};",
  'if(typeof id!=="string"||!/^[A-Za-z0-9_-]{8,64}$/.test(id))return out;',
  'var q=String(query==null?"":query).trim();if(q.length<2)return out;',
  "limit=limit>0?Math.min(limit,200):60;",
  'var cfg=process.env.CLAUDE_CONFIG_DIR,base=path.join(cfg&&cfg.trim()?cfg.trim():path.join(os.homedir(),".claude"),"projects"),names;',
  "try{names=fs.readdirSync(base);}catch(e){return out;}",
  "var file=null,i;",
  'for(i=0;i<names.length;i++){var f=path.join(base,names[i],id+".jsonl");try{if(fs.statSync(f).isFile()){file=f;break;}}catch(e){}}',
  "if(!file){out.ready=true;return out;}",
  "var st;try{st=fs.statSync(file);}catch(e){return out;}",
  // A resolvable session is ready even if its size turns out small.
  "out.ready=true;",
  // No size gate here either: the same 2.1.332 break that hides the pre-compaction
  // half from the view (see ccSessionHistory) hides it from the painted window,
  // so a small session's older turns are searchable here and nowhere else.
  "var needle=q.toLowerCase(),rows=0,atBd=0,pastBd=false,total=0,hits=[],cs,th2,hay;",
  'var B_CB_STR=String.fromCharCode(34)+"compact_boundary"+String.fromCharCode(34),',
  'B_USR_STR=String.fromCharCode(34)+"type"+String.fromCharCode(34)+":"+String.fromCharCode(34)+"user"+String.fromCharCode(34),',
  'B_AST_STR=String.fromCharCode(34)+"type"+String.fromCharCode(34)+":"+String.fromCharCode(34)+"assistant"+String.fromCharCode(34);',
  "function scanLine(line){",
  "if(!line)return;",
  "if(line.indexOf(B_CB_STR)>=0){",
  "var bo;try{bo=JSON.parse(line);}catch(e){bo=null;}",
  'if(bo&&bo.type==="system"&&bo.subtype==="compact_boundary"){if(!pastBd){pastBd=true;atBd=rows;}return;}}',
  "if(line.indexOf(B_USR_STR)<0&&line.indexOf(B_AST_STR)<0)return;",
  "var o;try{o=JSON.parse(line);}catch(e){return;}",
  "if(!o||o.isSidechain||o.isCompactSummary||o.isMeta||o.isVisibleInTranscriptOnly)return;",
  'if(o.type!=="user"&&o.type!=="assistant")return;',
  'if(o.type==="user"&&!(o.origin&&o.origin.kind==="human"))return;',
  "cs=o.message&&o.message.content;",
  'hay=ccHistText(cs)||"";',
  'if(o.type==="assistant"){th2=ccHistThinking(cs);if(th2)hay+=" "+th2;}',
  // What a reader searches for is also in the calls: a file name, a command.
  'if(Array.isArray(cs)){for(var ci=0;ci<cs.length;ci++){',
  'if(cs[ci]&&cs[ci].type==="tool_use")hay+=" "+String(cs[ci].name||"")+" "+ccToolBrief(cs[ci]);}}',
  "rows++;",
  "if(!pastBd)return;",
  "if(!hay)return;",
  "var at=hay.toLowerCase().indexOf(needle);",
  "if(at<0)return;",
  "total++;",
  "if(hits.length>=limit)return;",
  "var from=Math.max(0,at-70),to=Math.min(hay.length,at+q.length+90),",
  'snip=(from>0?"…":"")+hay.slice(from,to).replace(/\\s+/g," ").trim()+(to<hay.length?"…":"");',
  "hits.push({page:Math.ceil((rows-atBd)/600)||1,uuid:o.uuid||null,role:o.type,ts:o.timestamp||null,text:snip});",
  "}",
  'var fh=null;try{fh=await fsp.open(file,"r");}catch(e){return out;}',
  "try{var pos=st.size,carry=Buffer.alloc(0);",
  "while(pos>0){var len=Math.min(1048576,pos);pos-=len;",
  "var b=Buffer.allocUnsafe(len),rd=await fh.read(b,0,len,pos),",
  "chunk=b.subarray(0,rd.bytesRead),data=carry.length?Buffer.concat([chunk,carry]):chunk;",
  "out.scanned+=len;",
  "var idx=data.length;",
  "while(idx>0){var nl=data.lastIndexOf(10,idx-1);if(nl<0)break;",
  "scanLine(data.toString(\"utf8\",nl+1,idx));idx=nl;}",
  "carry=Buffer.from(data.subarray(0,idx));",
  "if(carry.length>2097152)carry=Buffer.alloc(0);}",
  "if(carry.length)scanLine(carry.toString(\"utf8\"));",
  "}catch(e){out.error=String((e&&e.message)||e);return out;}finally{try{await fh.close();}catch(e){}}",
  "out.total=total;out.matches=hits;",
  "return out;}",
  "async function ccSessionHistory(id,page){",
  'var fs=require("fs"),fsp=fs.promises,os=require("os"),path=require("path"),',
  "out={records:[],boundary:null,ready:false};",
  'if(typeof id!=="string"||!/^[A-Za-z0-9_-]{8,64}$/.test(id))return out;',
  'var cfg=process.env.CLAUDE_CONFIG_DIR,base=path.join(cfg&&cfg.trim()?cfg.trim():path.join(os.homedir(),".claude"),"projects"),names;',
  "try{names=fs.readdirSync(base);}catch(e){return out;}",
  "var file=null,i;",
  'for(i=0;i<names.length;i++){var f=path.join(base,names[i],id+".jsonl");try{if(fs.statSync(f).isFile()){file=f;break;}}catch(e){}}',
  "if(!file){out.ready=true;return out;}",
  // A resolvable session is a "ready" answer even if the read below fails.
  "out.ready=true;",
  "var st;try{st=fs.statSync(file);}catch(e){return out;}",
  // Below the official 5 MB line the view used to be handed the whole
  // transcript, and the size was taken as proof there was nothing to recover.
  // Claude Code 2.1.332 broke that: the compact_boundary record carries
  // parentUuid:null, so the view's walk back from the newest message ends at
  // the boundary and paints only the post-compaction tail — in a 4.6 MB
  // session, 12 prompts and 500 rows were invisible. Read the pre-boundary
  // half regardless of size; the splice drops records the view already has
  // (matched by uuid), so a session that really was complete reaches the page
  // as an empty answer and the page treats it as "nothing to restore".
  "if(!(page>0))page=1;if(page>40)page=40;",
  "var ckey=file+String.fromCharCode(35)+page;",
  "var cached=ccHistCache[ckey];if(cached&&cached.m===st.mtimeMs&&cached.s===st.size)return cached.r;",
  // Only the newest part of the lost half is ever shown, so this walks the file
  // backwards in chunks: find the last compaction boundary, then keep reading
  // back until the budgets are spent. A 16 MB transcript costs a few hundred
  // KB of reads and a bounded number of JSON.parse calls, all asynchronously —
  // the extension host never blocks on a whole-file parse.
  // A page is a window of *rows*, not of messages: one turn of an autonomous
  // run can be fifty rows, so counting messages sized the window by whatever
  // the densest segment happened to contain — and paging then only added
  // detail to the same window instead of reaching further back. Each page now
  // covers the last ROWPAGE*page rows before the boundary, in full.
  "var ROWPAGE=600,MAX_SCAN=67108864,CHUNK=262144,MAX_ROWS=ROWPAGE*page,",
  "MAX_CHARS=300000*page,",
  // Payload guards only: a page is meant to be read, so nothing inside the
  // window is dropped for budget reasons any more.
  "MAX_TOOLS=4000,MAX_TOOL_CHARS=2000000,MAX_THINK=2000000,THINK_CAP=400;",
  "var kept=[],chars=0,preCount=0,found=false,scanned=0,stopped=false,",
  "pendingResults=Object.create(null),pendingCount=0,toolCount=0,",
  "toolChars=0,thinkChars=0,prevEntry=null;",
  'var B_CCB=Buffer.from(String.fromCharCode(34)+"compact_boundary"+String.fromCharCode(34)),',
  'B_USR=Buffer.from(String.fromCharCode(34)+"type"+String.fromCharCode(34)+":"+String.fromCharCode(34)+"user"+String.fromCharCode(34)),',
  'B_AST=Buffer.from(String.fromCharCode(34)+"type"+String.fromCharCode(34)+":"+String.fromCharCode(34)+"assistant"+String.fromCharCode(34));',
  // Lines are matched as bytes before any decoding: most of a transcript is
  // tool traffic that is rejected here, and decoding it to a string would cost
  // more than the read itself.
  "function hit(d,pat,s,e){var at=d.indexOf(pat,s);return at>=0&&at<e;}",
  "function take(d,s,e){",
  "if(e<=s||e-s>2000000)return;",
  "var line,r,m,t,th;",
  "if(!found){",
  "if(!hit(d,B_CCB,s,e))return;",
  'line=d.toString("utf8",s,e);',
  "try{r=JSON.parse(line);}catch(x){return;}",
  'if(r&&r.type==="system"&&r.subtype==="compact_boundary")found=true;',
  "return;}",
  // Another compaction on the way back is a divider, not conversation.
  "if(found&&hit(d,B_CCB,s,e))return;",
  "if(!hit(d,B_USR,s,e)&&!hit(d,B_AST,s,e))return;",
  'line=d.toString("utf8",s,e);',
  "try{m=JSON.parse(line);}catch(x){return;}",
  // Meta lines, summaries and sidechains are not conversation: injecting them
  // as plain prompts turns a summary into a bubble that looks typed.
  "if(!m||m.isSidechain||m.isCompactSummary||m.isMeta||m.isVisibleInTranscriptOnly)return;",
  'if(m.type!=="user"&&m.type!=="assistant")return;',
  // A tool result is a user-role line of its own; walking backwards reaches it
  // before the call it belongs to, so it waits here to be attached.
  'if(m.type==="user"){var rb=ccToolResultBlocks(m.message&&m.message.content);',
  "if(rb){for(var rj=0;rj<rb.length;rj++){if(pendingCount<1600){pendingResults[rb[rj].tool_use_id]=rb[rj];pendingCount++;}}}}",
  "t=ccHistText(m.message&&m.message.content);",
  'th=m.type==="assistant"?ccHistThinking(m.message&&m.message.content):"";',
  "if(th&&th.length>THINK_CAP)th=th.slice(0,THINK_CAP);",
  // Collect this message's own tool results before deciding whether to keep
  // it: an assistant turn can be nothing but tool calls.
  "var ui=m.type===\"assistant\"?ccToolUseIds(m.message&&m.message.content):[],",
  "tbl=[],uj,pr,stripTools=false,stripThink=false,tc=0,ri;",
  "for(uj=0;uj<ui.length;uj++){pr=pendingResults[ui[uj]];if(pr){tbl.push(pr);delete pendingResults[ui[uj]];}}",
  // No result collected (outside the window) or over the budget: the call
  // must not be painted, or the view shows a tool that never finished.
  "if(ui.length&&(!tbl.length||toolCount+tbl.length>MAX_TOOLS)){tbl=[];stripTools=true;}",
  "for(ri=0;ri<tbl.length;ri++)tc+=tbl[ri].content[0].text.length;",
  "if(tbl.length&&toolChars+tc>MAX_TOOL_CHARS){tbl=[];stripTools=true;}",
  // Past the thought budget the turn keeps its text: a thought-only line is
  // then dropped rather than painted as an empty assistant bubble.
  "if(th&&thinkChars+th.length>MAX_THINK){th=\"\";stripThink=true;}",
  "if(!t.trim()&&!tbl.length&&!th)return;",
  // Slash-command expansions, hook output and tool results all carry the user
  // role on disk; only origin.kind==="human" is something the person typed.
  'if(m.type==="user"&&!(m.origin&&m.origin.kind==="human"))return;',
  "if(stopped)return;",
  // The page's reach, in rows that will actually be painted.
  "if(kept.length>=MAX_ROWS){stopped=true;return;}",
  "preCount++;",
  "chars+=t.length;if(chars>MAX_CHARS){stopped=true;preCount--;return;}",
  // Emit the companion first: `kept` is reversed at the end, so this lands
  // right after the assistant message that owns the calls.
  "var pid=tbl.length&&!stripTools?1:0;",
  // No result row without its call: a stripped call would leave the view an
  // orphan "tool result" bubble that belongs to nothing.
  "if(pid){toolChars+=tc;toolCount+=tbl.length;",
  "kept.push({role:'tool',text:'',ts:m.timestamp||null,raw:m,results:tbl});}",
  "if(th)thinkChars+=th.length;",
  'prevEntry={role:m.type,text:t,ts:m.timestamp||null,raw:m,noTools:stripTools,noThink:stripThink};',
  "kept.push(prevEntry);",
  "}",
  "var fh=null;",
  'try{fh=await fsp.open(file,"r");}catch(e){return out;}',
  "try{",
  "var pos=st.size,carry=Buffer.alloc(0);",
  "while(pos>0&&!stopped){",
  "if(scanned>=MAX_SCAN){break;}",
  "var len=Math.min(CHUNK,pos);pos-=len;",
  "var buf=Buffer.allocUnsafe(len);",
  "var rd=await fh.read(buf,0,len,pos);",
  'var n=rd&&typeof rd.bytesRead==="number"?rd.bytesRead:len;',
  "var chunk=buf.subarray(0,n),data=carry.length?Buffer.concat([chunk,carry]):chunk;",
  "scanned+=len;",
  "var idx=data.length,cut=0,line;",
  "while(idx>0){var nl=data.lastIndexOf(10,idx-1);if(nl<0)break;",
  "take(data,nl+1,idx);if(stopped)break;idx=nl;}",
  "cut=idx;carry=Buffer.from(data.subarray(0,cut));",
  "if(carry.length>2097152)carry=Buffer.alloc(0);",
  "}",
  "if(!stopped&&pos===0&&carry.length)take(carry,0,carry.length);",
  "}catch(e){return out;}",
  "finally{try{await fh.close();}catch(e){}}",
  "if(!found){ccHistCache[ckey]={m:st.mtimeMs,s:st.size,r:out};return out;}",
  // The window is already bounded, so nothing inside it is sacrificed.
  "var more=(stopped||scanned>=MAX_SCAN)&&page<40;",
  "kept.reverse();",
  "out.records=[];",
  "for(i=0;i<kept.length;i++){var kk=kept[i],rec;",
  "if(kk.results){out.records.push(ccHistResults(kk.raw,kk.results));continue;}",
  "rec=ccHistRecord(kk.raw,kk.noTools===true,kk.noThink===true);if(rec)out.records.push(rec);}",
  "out.boundary={count:preCount,truncated:stopped||scanned>=MAX_SCAN,more:more};",
  "ccHistCache[ckey]={m:st.mtimeMs,s:st.size,r:out};return out;",
  "}",
  // Cuts a session transcript back to (and including) the line carrying
  // `at`. The file is append-only JSON lines linked by parentUuid, so keeping
  // the prefix is a valid conversation. Only the removed tail is kept, in its
  // own file: the cut ends on a line boundary, so appending it back restores
  // the transcript — a whole-file copy per rewind would cost as much as the
  // session itself, every time.
  "async function ccTruncateSession(id,at,dry){",
  'var fs=require("fs"),os=require("os"),path=require("path"),out={ok:false,error:"bad input"};',
  'if(typeof id!=="string"||!/^[A-Za-z0-9_-]{8,64}$/.test(id))return out;',
  'if(typeof at!=="string"||!/^[A-Za-z0-9_-]{8,64}$/.test(at))return out;',
  'var cfg=process.env.CLAUDE_CONFIG_DIR,',
  'base=path.join(cfg&&cfg.trim()?cfg.trim():path.join(os.homedir(),".claude"),"projects"),names,file=null,i;',
  'try{names=fs.readdirSync(base);}catch(e){out.error="no transcript directory";return out;}',
  'for(i=0;i<names.length;i++){var f=path.join(base,names[i],id+".jsonl");try{if(fs.statSync(f).isFile()){file=f;break;}}catch(e){}}',
  'if(!file){out.error="session transcript not found";return out;}',
  'var buf;try{buf=fs.readFileSync(file);}catch(e){out.error="cannot read transcript";return out;}',
  'var Q=String.fromCharCode(34),',
  'needle=Buffer.from(Q+"uuid"+Q+":"+Q+at+Q),',
  // One search, then step to that line's end. The previous loop ran an
  // indexOf(needle) from every line start, so each line re-scanned the rest
  // of the file: lines × bytes, quadratic, and it ran twice (dry + real).
  // On a 50 MB transcript that was ~40 s per pass and it blocks the extension
  // host while it runs. A uuid occurs once, so the same result costs one
  // memmem; parse the hit's own line, because the same bytes can also sit
  // inside a tool payload, and keep looking if this one is not the anchor.
  'pos=buf.indexOf(needle),end=-1,ls,le,rec;',
  'while(pos>=0){',
  'ls=buf.lastIndexOf(10,pos-1)+1;',
  'le=buf.indexOf(10,pos);if(le<0)le=buf.length;',
  'try{rec=JSON.parse(buf.toString("utf8",ls,le));}catch(e){rec=null;}',
  'if(rec&&rec.uuid===at){end=le<buf.length?le+1:le;break;}',
  'pos=buf.indexOf(needle,pos+needle.length);}',
  'if(end<0){out.error="that message is no longer in the transcript";return out;}',
  'out.keptBytes=end;out.droppedBytes=buf.length-end;',
  'if(end>=buf.length||dry){out.ok=true;out.backup=null;return out;}',
  'var tail=buf.slice(end),',
  'bak=file+".rewound-"+new Date().toISOString().replace(/[:.]/g,"-");',
  'try{fs.writeFileSync(bak,tail);}catch(e){out.error="could not save the removed turns";return out;}',
  'var tmp=file+".tmp-"+process.pid;',
  'try{fs.writeFileSync(tmp,buf.slice(0,end));fs.renameSync(tmp,file);}',
  'catch(e){try{fs.unlinkSync(tmp);}catch(e2){}try{fs.unlinkSync(bak);}catch(e3){}out.error="could not rewrite the transcript";return out;}',
  'out.ok=true;out.backup=bak;out.tailBytes=tail.length;return out;}',
  // ---- pending card payloads ---------------------------------------------
  // The Stop hook used to return the payload through additionalContext and ask
  // the model to print it, which burns an extra model turn on every response
  // that changed a file. It now writes the payload next to the session's edit
  // state and the view fetches it; the fence survives only as the fallback for
  // a page that has not announced support.
  "function ccStateDir(){",
  'var os=require("os"),path=require("path"),cfg=process.env.CLAUDE_CONFIG_DIR;',
  'return path.join(cfg&&cfg.trim()?cfg.trim():path.join(os.homedir(),".claude"),"hooks",".changed-files-state");}',
  "function ccReadCards(id,after){",
  'var fs=require("fs"),path=require("path");',
  'if(typeof id!=="string"||!id)return {cards:[]};',
  'var safe=id.replace(/[^a-zA-Z0-9_.-]/g,"_"),raw,data,list=[],out=[],i,c;',
  'try{raw=fs.readFileSync(path.join(ccStateDir(),safe+".cards.json"),"utf8");}catch(e){return {cards:[]};}',
  "try{data=JSON.parse(raw);}catch(e){return {cards:[]};}",
  "if(data&&Array.isArray(data.cards))list=data.cards;",
  "for(i=0;i<list.length;i++){c=list[i];",
  'if(!c||typeof c.ts!=="number"||!c.payload||!Array.isArray(c.payload.files))continue;',
  "if(after&&c.ts<=after)continue;",
  // The uuid lets the page put the card under the turn it belongs to; an
  // unvalidated string must not reach a selector, so only a plain id passes.
  'if(typeof c.uuid==="string"&&/^[A-Za-z0-9_-]{8,64}$/.test(c.uuid))out.push({ts:c.ts,uuid:c.uuid,payload:c.payload});',
  "else out.push({ts:c.ts,payload:c.payload});}",
  "return {cards:out.slice(-6)};}",
  // The page announces itself here. Its absence is what keeps the hook on the
  // fence path: an older webview bundle, or a card renderer that was turned
  // off, must never lose the card just because the host can serve one.
  // Announced per session, not machine-wide: a window whose page cannot render
  // cards must never suppress the fence for another window's session. The
  // timestamp keeps a stale claim from outliving the page that made it.
  "function ccWriteCap(id){",
  'var fs=require("fs"),path=require("path"),dir=ccStateDir(),file=path.join(dir,"capability.json");',
  // Nothing to claim yet: a brand-new conversation has a page but no session
  // name. The page retries; rewriting the file on every retry would only churn.
  'if(typeof id!=="string"||!/^[A-Za-z0-9_-]{8,64}$/.test(id))return;',
  "var data={cards:true,ts:Date.now(),sessions:Object.create(null)},cur=null,keys,i;",
  'try{cur=JSON.parse(fs.readFileSync(file,"utf8"));}catch(e){}',
  "if(cur&&cur.sessions&&typeof cur.sessions===\"object\"){",
  "for(var k in cur.sessions){if(typeof cur.sessions[k]===\"number\")data.sessions[k]=cur.sessions[k];}}",
  'data.sessions[id]=Date.now();',
  "keys=Object.keys(data.sessions).sort(function(a,b){return data.sessions[b]-data.sessions[a];});",
  "for(i=40;i<keys.length;i++)delete data.sessions[keys[i]];",
  "try{fs.mkdirSync(dir,{recursive:true});",
  'var tmp=path.join(dir,"capability.json.tmp-"+process.pid);',
  "fs.writeFileSync(tmp,JSON.stringify(data));",
  'fs.renameSync(tmp,file);',
  "}catch(e){}}",
  // ---- per-tool durations -------------------------------------------------
  // A tool call's cost is the gap between its tool_use line and the line that
  // carries the matching tool_result. Neither id is in the view's DOM, so the
  // host pairs them by id and the page matches rows by name, newest first.
  "function ccToolTimes(id,limit){",
  'var fs=require("fs"),os=require("os"),path=require("path"),out={tools:[]};',
  'if(typeof id!=="string"||!/^[A-Za-z0-9_-]{8,64}$/.test(id))return out;',
  'var cfg=process.env.CLAUDE_CONFIG_DIR,',
  'base=path.join(cfg&&cfg.trim()?cfg.trim():path.join(os.homedir(),".claude"),"projects"),names,file=null,i;',
  "try{names=fs.readdirSync(base);}catch(e){return out;}",
  'for(i=0;i<names.length;i++){var f=path.join(base,names[i],id+".jsonl");try{if(fs.statSync(f).isFile()){file=f;break;}}catch(e){}}',
  "if(!file)return out;",
  "var st;try{st=fs.statSync(file);}catch(e){return out;}",
  // The page asks again every 20 s; an unchanged file is answered from memory
  // rather than re-parsed, and a 40 MB session is read by its tail only.
  "var ckey=file+String.fromCharCode(35)+st.mtimeMs+String.fromCharCode(35)+st.size;",
  "if(ccToolCache.k===ckey)return ccToolCache.r;",
  "var MAXB=12582912,off=Math.max(0,st.size-MAXB),len=st.size-off,text,fd;",
  'try{fd=fs.openSync(file,"r");var buf=Buffer.alloc(len);fs.readSync(fd,buf,0,len,off);fs.closeSync(fd);text=buf.toString("utf8");}',
  "catch(e){try{fs.closeSync(fd);}catch(e2){}return out;}",
  "var lines=text.split(String.fromCharCode(10)),first=off>0?1:0,",
  "results=Object.create(null),res=[],max=limit>0&&limit<5000?limit:600,j,b,c,o,L,ts,ms;",
  // Walk from the newest line backwards and stop once the page has enough
  // pairs: the cost then depends on how many calls are shown, not on how long
  // the session is. A result line is seen before the call it belongs to, so it
  // waits in `results` until its tool_use goes past.
  "for(i=lines.length-1;i>=first&&res.length<max;i--){L=lines[i];",
  'if(!L||(L.indexOf("tool_use")<0&&L.indexOf("tool_result")<0))continue;',
  "try{o=JSON.parse(L);}catch(e){continue;}",
  "if(o.isSidechain||o.isCompactSummary||o.isMeta||o.isVisibleInTranscriptOnly)continue;",
  "c=o&&o.message&&o.message.content;if(!Array.isArray(c))continue;",
  "ts=o.timestamp||null;",
  "for(j=c.length-1;j>=0;j--){b=c[j];if(!b)continue;",
  'if(b.type==="tool_result"&&typeof b.tool_use_id==="string"&&ts){',
  "if(!(b.tool_use_id in results))results[b.tool_use_id]=ts;",
  '}else if(b.type==="tool_use"&&typeof b.id==="string"&&b.id){',
  "var endTs=results[b.id];delete results[b.id];",
  "if(!endTs||!ts)continue;",
  "ms=new Date(endTs)-new Date(ts);",
  "if(ms>=0&&ms<3600000)res.push({id:b.id,name:String(b.name||\"tool\"),ms:ms});}}",
  "}",
  "out.tools=res;ccToolCache={k:ckey,r:out};return out;}",
].join("");
const HOST_FN_TAIL = "\n;" + HOST_MARKER_FN + "\n;" + HOST_GUARD + "\n;" + HOST_FN + "\n;" + HOST_MARKER_FN_END + "\n";

let output: vscode.OutputChannel;

function log(m: string): void {
  output.appendLine(`[${new Date().toISOString()}] ${m}`);
}

function hooksDir(): string {
  return path.join(claudeHome(), "hooks");
}

// What a rewind leaves in the session directory: the removed turns, plus the
// scratch file of an interrupted rewrite, and — from builds before 0.11.12 —
// a whole-file copy per rewind. Nothing reads any of them, so they would
// accumulate forever. Each kind gets its own age before it goes.
const REWIND_LEFTOVERS: Array<[RegExp, number]> = [
  [/\.jsonl\.tmp-\d+$/, 1],
  [/\.jsonl\.bak-[\dTZ:.-]+$/, 3],
  [/\.jsonl\.rewound-[\dTZ:.-]+$/, 7],
];

function rewindLeftovers(remove: boolean): { count: number; bytes: number } {
  const base = path.join(claudeHome(), "projects");
  const found = { count: 0, bytes: 0 };
  let dirs: string[];
  try {
    dirs = fs.readdirSync(base);
  } catch {
    return found;
  }
  const now = Date.now();
  for (const dir of dirs) {
    let names: string[];
    try {
      names = fs.readdirSync(path.join(base, dir));
    } catch {
      continue;
    }
    for (const name of names) {
      const rule = REWIND_LEFTOVERS.find(([re]) => re.test(name));
      if (!rule) continue;
      const file = path.join(base, dir, name);
      let st: fs.Stats;
      try {
        st = fs.statSync(file);
      } catch {
        continue;
      }
      if (!st.isFile()) continue;
      if (!remove) {
        found.count += 1;
        found.bytes += st.size;
        continue;
      }
      if (now - st.mtimeMs < rule[1] * 86_400_000) continue;
      try {
        fs.unlinkSync(file);
        found.count += 1;
        found.bytes += st.size;
      } catch {
        /* in use, or already gone */
      }
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// Live-host marker: lets the plugin hook follow the extension's enable state.
// ---------------------------------------------------------------------------

function hostsFile(): string {
  return path.join(hooksDir(), ".changed-files-state", "hosts.json");
}

/**
 * The page's announcement that it can fetch card payloads. Removing it while
 * the feature is off is what matters: the hook keeps the model-echo path only
 * while this file is absent, so a stale one would silently drop the card.
 */
function capabilityFile(): string {
  return path.join(hooksDir(), ".changed-files-state", "capability.json");
}

/** Same tmp+rename idiom as plugin-sync: the hook treats an unparseable
 *  hosts.json as "no live host", so a reader must never see a torn write. */
function writeHostsAtomic(file: string, hosts: Array<{ pid: number }>): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(3).toString("hex")}`;
  fs.writeFileSync(tmp, JSON.stringify(hosts));
  fs.renameSync(tmp, file);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

function claimHost(): void {
  try {
    const file = hostsFile();
    let hosts: Array<{ pid: number }> = [];
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (Array.isArray(parsed)) hosts = parsed;
    } catch {
      /* absent/corrupt */
    }
    hosts = hosts.filter(
      (h) => h && Number.isInteger(h.pid) && h.pid !== process.pid && pidAlive(h.pid),
    );
    if (!hosts.some((h) => h.pid === process.pid)) {
      hosts.push({ pid: process.pid });
    }
    writeHostsAtomic(file, hosts);
  } catch (e) {
    log(`host claim failed: ${(e as Error).message}`);
  }
}

function releaseHost(): void {
  try {
    const file = hostsFile();
    let hosts: Array<{ pid: number }> = [];
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
      if (Array.isArray(parsed)) hosts = parsed;
    } catch {
      return;
    }
    const rest = hosts.filter((h) => h && h.pid !== process.pid);
    if (rest.length > 0) {
      writeHostsAtomic(file, rest);
    } else {
      fs.rmSync(file, { force: true });
    }
  } catch {
    /* best effort */
  }
}

// ---------------------------------------------------------------------------
// Standalone cleanup helper (also usable after this VSIX is uninstalled).
// ---------------------------------------------------------------------------

function installCleanupHelper(context: vscode.ExtensionContext): void {
  // The pre-rename helper would otherwise linger and remove only half of what
  // is now installed.
  try {
    fs.rmSync(path.join(hooksDir(), LEGACY_CLEANUP_FILE), { force: true });
  } catch {
    /* absent */
  }
  const src = path.join(context.extensionPath, "assets", CLEANUP_FILE);
  const dst = path.join(hooksDir(), CLEANUP_FILE);
  const wanted = fs.readFileSync(src, "utf8");
  let current = "";
  try {
    current = fs.readFileSync(dst, "utf8");
  } catch {
    /* absent */
  }
  if (current !== wanted) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, wanted);
  }
}

function removeCleanupHelper(): void {
  const f = path.join(hooksDir(), CLEANUP_FILE);
  try {
    const head = fs.readFileSync(f, "utf8").slice(0, 400);
    if (head.includes("managed by the")) {
      fs.unlinkSync(f);
    }
  } catch {
    /* gone / unmanaged */
  }
}

// ---------------------------------------------------------------------------
// Webview bundle patch
// ---------------------------------------------------------------------------

const CLAUDE_CODE_ID = "anthropic.claude-code";

/**
 * The official extension's install dir, resolved through the extension
 * registry so custom --extensions-dir, portable and remote installs work.
 * Absent or without a webview bundle: log and leave the patch alone.
 */
function extensionDirs(): string[] {
  const ext = vscode.extensions.getExtension(CLAUDE_CODE_ID);
  if (!ext) {
    log(`${CLAUDE_CODE_ID} not found; webview patch skipped`);
    return [];
  }
  if (!fs.existsSync(path.join(ext.extensionPath, "webview", "index.js"))) {
    log(`webview/index.js missing in ${ext.extensionPath}; webview patch skipped`);
    return [];
  }
  return [ext.extensionPath];
}

/**
 * Replace a bundle atomically. Writing 6 MB in place truncates first, so a
 * crash, a full disk or a lock in that window leaves a half file that takes
 * the chat down with no in-product way back. The rename is the switch; a file
 * that changed since it was read is refused rather than overwritten.
 */
function commitBundle(
  file: string,
  data: string,
  seen: { size: number; mtimeMs: number },
): boolean {
  const tmp = file + ".ccnew-" + process.pid;
  try {
    const now = fs.statSync(file);
    if (now.size !== seen.size || now.mtimeMs !== seen.mtimeMs) return false;
    fs.writeFileSync(tmp, data, { mode: now.mode & 0o777 });
    fs.renameSync(tmp, file);
    return true;
  } catch {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* never created */
    }
    return false;
  }
}

/** Temp files from a killed process; only ours, only in the bundle's folder. */
function pruneTemps(file: string): void {
  try {
    const dir = path.dirname(file);
    const base = path.basename(file) + ".ccnew-";
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith(base)) fs.rmSync(path.join(dir, name), { force: true });
    }
  } catch {
    /* nothing to prune */
  }
}

/**
 * A patch that produces code the engine cannot parse must never reach disk:
 * a half-written bundle takes the whole chat down, and the only clue would be
 * the next window failing to load. Parsing 6 MB costs ~0.3 s and only happens
 * on the activation that actually writes.
 *
 * 2.1.332 loads the webview as `<script type="module">` and its bundle carries
 * `import.meta.url`, which a classic `vm.Script` rejects with "Cannot use
 * 'import.meta' outside a module". That made every patch of that build look
 * broken and roll back, so the check has to accept module-only syntax. The
 * token is an ordinary expression, so masking it with an identifier keeps the
 * parse just as strict; the async wrapper covers the one other module-only
 * construct (top-level await) and a genuine syntax error still fails both.
 */
function parses(code: string): boolean {
  const script = code.replace(/\bimport\.meta\b/g, "globalThis");
  try {
    new vm.Script(script);
    return true;
  } catch {
    try {
      new vm.Script("(async()=>{" + script + "\n})");
      return true;
    } catch {
      return false;
    }
  }
}

function countOccurrences(s: string, sub: string): number {
  return s.split(sub).length - 1;
}

function unpatchSurgical(src: string): string {
  let out = src;
  // The requestInit insertion is "hooks, then the bridges", and the hook bodies
  // change between builds. Collapse everything between the marker and the first
  // bridge line so the hook changes do not need to be enumerated below.
  for (;;) {
    const at = out.indexOf(MARKER_D);
    if (at < 0) break;
    const to = out.indexOf(OPEN_HEAD, at + MARKER_D.length);
    if (to < 0 || to === at + MARKER_D.length) break;
    out = out.slice(0, at) + MARKER_D + out.slice(to);
  }
  // Longest first: a generation without the review bridge must not leave the
  // review snippet behind when only its shorter prefix is stripped.
  for (const snip of [
    MARKER_A + BRIDGE,
    MARKER_A + BRIDGE_V3,
    MARKER_A + BRIDGE_V2,
    MARKER_A + BRIDGE_V1,
    MARKER_A + OPEN_SNIPPET,
    MARKER_B + BRIDGE,
    MARKER_B + BRIDGE_V3,
    MARKER_B + BRIDGE_V2,
    MARKER_B + BRIDGE_V1,
    MARKER_B + OPEN_SNIPPET,
    MARKER_C + BRIDGE,
    MARKER_C + BRIDGE_V3,
    MARKER_C + BRIDGE_V2,
    MARKER_C + BRIDGE_V1,
    MARKER_C + OPEN_SNIPPET,
    MARKER_D + BRIDGE,
    MARKER_D + BRIDGE_V3,
    MARKER_D + BRIDGE_V2,
    MARKER_D + BRIDGE_V1,
    MARKER_D + OPEN_SNIPPET,
    MARKER_A + OLD_OPEN_SNIPPET + OLD_REVIEW_SNIPPET,
    MARKER_A + OLD_OPEN_SNIPPET,
    MARKER_B + OLD_OPEN_SNIPPET + OLD_REVIEW_SNIPPET,
    MARKER_B + OLD_OPEN_SNIPPET,
    MARKER_C + OLD_OPEN_SNIPPET,
    MARKER_D + OLD_OPEN_SNIPPET + OLD_REVIEW_SNIPPET,
    MARKER_D + OLD_OPEN_SNIPPET,
    "/*cc-cf-diffs*/" + OLD_DIFFS_SNIPPET,
    "/*cc-cf-diffs-live*/" + OLD_DIFFS_SNIPPET,
    LEGACY_SNIPPET,
  ]) {
    out = out.split(snip).join("");
  }
  // The template-tab inserts are marker-delimited blocks, so the strip does
  // not need to know the snippet text or the names it captured. The gen49–51
  // builds also wrote a send() intercept that this build no longer inserts;
  // its marker pair strips those.
  for (const [open, close] of [
    [MARKER_TPL_SEND, MARKER_TPL_SEND_END],
    [MARKER_TPL_KICK, MARKER_TPL_KICK_END],
  ]) {
    for (;;) {
      const at = out.indexOf(open);
      if (at < 0) break;
      const to = out.indexOf(close, at + open.length);
      if (to < 0) break;
      out = out.slice(0, at) + out.slice(to + close.length);
    }
  }
  // ccTplAsk is an appended block at end of file (like ccThinkLabel): take the
  // "\n;" separator in front of it and the newline behind it with it — but
  // only our own newline: when another appended segment (chat polish) follows,
  // its leading "\n;" belongs to it and must stay for its own splice.
  for (;;) {
    const at = out.indexOf(MARKER_TPL_FN);
    if (at < 0) break;
    const end = out.indexOf(MARKER_TPL_FN_END, at);
    if (end < 0) break;
    const from = out.lastIndexOf("\n;", at);
    const tailAt = end + MARKER_TPL_FN_END.length;
    const next = out.slice(tailAt, tailAt + 2);
    const to = next === "\n;" ? tailAt : out.charAt(tailAt) === "\n" ? tailAt + 1 : tailAt;
    out = (from >= 0 && from > at - 8 ? out.slice(0, from) : out.slice(0, at)) + out.slice(to);
  }
  // The call-site wrap rewrites one official expression in place; put the
  // original text back regardless of the names the build had used. The
  // options object is reattached as the literal text it was, captured whole
  // so a build that adds fields to it still strips byte for byte.
  out = out.replace(
    /await \(await ccTplAsk\([A-Za-z_$][\w$]*,[A-Za-z_$][\w$]*,[A-Za-z_$][\w$]*,[A-Za-z_$][\w$]*\)\)\?void 0:([A-Za-z_$][\w$]*)\.send\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*),\{kind:"human"\},(\{inlinePastes:[A-Za-z_$][\w$]*[^{}]*\})\)/g,
    "await $1.send($2,$3,$4,{kind:\"human\"},$5)",
  );
  // Every generation, current and future, not just the ones this build knows.
  out = out.replace(/\n;\/\*cc-changed-files-card-gen\d+\*\//g, "");
  out = stripRowCap(out);
  // Helpers appended as a marked block at the end of the file (0.11.43 on).
  for (;;) {
    const at = out.indexOf(MARKER_THINK_FN);
    if (at < 0) break;
    const end = out.indexOf(MARKER_THINK_FN_END, at);
    if (end < 0) break;
    const from = out.lastIndexOf("\n;", at);
    const tailAt = end + MARKER_THINK_FN_END.length;
    // The block can sit before another extension's segment (we splice ours in
    // front of it), where the following "\n;" belongs to that segment.
    const next = out.slice(tailAt, tailAt + 2);
    const to = next === "\n;" ? tailAt : out.charAt(tailAt) === "\n" ? tailAt + 1 : tailAt;
    out = out.slice(0, from >= 0 && from > at - 8 ? from : at) + out.slice(to);
  }
  // 0.11.43 replaced only the fallback; 0.11.45 replaced the whole label.
  out = out.replace(/\/\*cc-think\*\/ccThinkAlt\([A-Za-z_$][\w$]*\)/g, '"Thinking"');
  // Current form: the call plus a comment holding this build's own label
  // expression. Put that expression back verbatim; a build old enough to have
  // no comment gets the two-argument form rebuilt from the names it had.
  out = out.replace(
    /\/\*cc-think\*\/ccThinkLabel\(([A-Za-z_$][\w$]*),([A-Za-z_$][\w$]*)\)(?:\/\*cc-think-off:([\s\S]*?)\*\/)?/g,
    (_m, dur: string, _b: string, official?: string) => official ?? THINK_EXPR(dur),
  );
  out = out.split(REPLACE_E).join(ANCHOR_E);
  // The shape-matched form (0.11.40 on): the marker plus the capture body,
  // wherever the component's locals happened to be named.
  out = out.replace(/\/\*cc-cf-session\*\/try\{window\.__ccSession=[A-Za-z_$][\w$]*\}catch\(e\)\{\}/g, "");
  out = out.split(MARKER_LOAD + "try{window.__ccSession=this;}catch(e){}").join("");
  out = out.split(MARKER_E + LEGACY_E_BODY).join(LEGACY_E_ANCHOR);
  out = out.split(V1_ANCHOR).join('sendInput($,J,Z,X){');
  // The polish layer flag is written in front of the polish segment, outside
  // its markers ("window.__ccCfMarksOnly=0;\n/*cc-chat-polish-start*/"). The
  // marker-delimited cut below would leave the assignment behind, so a restore
  // never reached the pristine bytes and the flag piled up on every re-patch.
  out = out.replace(
    /window\.__ccCfMarksOnly=[01];\n(?=\/\*cc-chat-polish-start\*\/)/g,
    "",
  );
  for (const [open, close] of [
    [CARD_OPEN, CARD_CLOSE],
    [POLISH_OPEN, POLISH_CLOSE],
  ]) {
    const closeEscaped = close.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Stop at the closing marker. Consuming the following newline would eat
    // the separator before the next segment (card → generation → polish) and
    // leave that segment's opener without a leading newline, so its own
    // splice would miss it.
    out = out.replace(
      new RegExp("\\n;?" + open.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[\\s\\S]*?" + closeEscaped, "g"),
      "",
    );
  }
  return out;
}

/** The dispatcher switch: prefer the method, fall back to the `.request.type`
 *  it switches on. Two candidates means the build changed; refuse to guess. */
function findHostSwitch(src: string): { at: number; local: string } | null {
  const hits: { at: number; local: string }[] = [];
  for (const re of [HOST_SWITCH_SHAPE, HOST_SWITCH_SHAPE_LOOSE]) {
    const rx = new RegExp(re.source, "g");
    let m: RegExpExecArray | null;
    while ((m = rx.exec(src))) hits.push({ at: m.index + m[0].length, local: m[1] });
    if (hits.length > 0) break;
  }
  return hits.length === 1 ? hits[0] : null;
}

function unpatchHost(src: string): string {
  let out = src;
  // The manager capture is an exact one-line splice in front of a stable
  // property-name anchor.
  out = out.split(HOST_MGR_CAPTURE).join(HOST_MGR_ANCHOR);
  // The script-URI cache tag is ours for every generation.
  out = out.replace(HOST_CCG_RE, "");
  // Cut marker → the anchor it was inserted before, so the removal survives a
  // snippet change (the exact snippet written by an older build is not known
  // here) and cannot eat the anchor itself.
  const cut = (marker: string, end: string): void => {
    let from = 0;
    for (;;) {
      const at = out.indexOf(marker, from);
      if (at < 0) return;
      const to = out.indexOf(end, at + marker.length);
      if (to < 0) return;
      out = out.slice(0, at) + out.slice(to);
      from = at;
    }
  };
  cut(HOST_MARKER_CASE, HOST_MARKER_CASE_END);
  out = out.split(HOST_MARKER_CASE_END).join("");
  // Installations that wrote the block before the end marker existed.
  cut(HOST_MARKER_CASE, HOST_CASE_INSERT);
  // Current form: one exact tail at the end of the file, including the
  // separator it was appended with.
  for (;;) {
    const at = out.indexOf(HOST_MARKER_FN);
    if (at < 0) break;
    const end = out.indexOf(HOST_MARKER_FN_END, at);
    if (end < 0) break;
    const from = out.lastIndexOf("\n;", at);
    // The separator in front of the block and the newline after the end
    // marker were both added by us; leaving either behind makes the restored
    // file differ from the pristine backup.
    const tailAt = end + HOST_MARKER_FN_END.length;
    const to = out.charAt(tailAt) === "\n" ? tailAt + 1 : tailAt;
    out = (from >= 0 && from > at - 8 ? out.slice(0, from) : out.slice(0, at)) + out.slice(to);
  }
  // Older form: inserted in front of an official function whose signature
  // changes between builds, so find the end of our block by shape.
  for (;;) {
    const at = out.indexOf(HOST_MARKER_FN);
    if (at < 0) break;
    const rest = out.slice(at + HOST_MARKER_FN.length);
    const hit = HOST_FN_ANCHOR_SHAPE.exec(rest);
    if (!hit || hit.index === 0) break;
    const to = at + HOST_MARKER_FN.length + hit.index;
    out = out.slice(0, at) + out.slice(to);
  }
  // The thinking duration carried through the host's record copy.
  out = out.replace(
    new RegExp(
      ",?" + MARKER_THINK_MS.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") +
        "thinkingDurationMs:[A-Za-z_$][\\w$]*\\.thinkingDurationMs",
      "g",
    ),
    "",
  );
  return out;
}

function isHostPatched(src: string): boolean {
  return (
    src.includes(HOST_MARKER_CASE) ||
    src.includes(HOST_MARKER_FN) ||
    src.includes(MARKER_THINK_MS) ||
    src.includes(HOST_MARKER_MGR)
  );
}

function isPatched(src: string): boolean {
  return (
    src.includes(MARKER_A) ||
    src.includes(MARKER_B) ||
    src.includes(MARKER_C) ||
    src.includes(MARKER_D) ||
    src.includes(MARKER_E) ||
    src.includes(MARKER_LOAD) ||
    src.includes(MARKER_TPL_SEND) ||
    src.includes(MARKER_TPL_KICK) ||
    src.includes(MARKER_TPL_FN) ||
    src.includes(ROWCAP_MARK) ||
    PATCH_ANY.test(src) ||
    src.includes(CARD_OPEN) ||
    src.includes(POLISH_OPEN) ||
    src.includes("/*cc-cf-open*/")
  );
}

/**
 * Insert after a located span. `find` must return exactly one hit: a second
 * candidate means the build changed in a way this patch does not understand,
 * and guessing there is how a capture landed in a component that only renders
 * inside a popup.
 */
function applyLocated(
  src: string,
  find: (s: string) => { start: number; end: number; caps: string[] } | null,
  build: (match: string, caps: string[]) => string,
): string | null {
  const hit = find(src);
  if (!hit) return null;
  const match = src.slice(hit.start, hit.end);
  return src.slice(0, hit.start) + build(match, hit.caps) + src.slice(hit.end);
}

/**
 * The user-message component: a function destructuring props. Identified by
 * three prop names the app chooses (`session`, `promptText`, `onRewindError`),
 * in any order, with no dependency on the function's own name or on which
 * other props happen to sit between them.
 */
function findSessionComponent(src: string): { start: number; end: number; caps: string[] } | null {
  const re = /function\s+[A-Za-z_$][\w$]*\(\{/g;
  const hits: { start: number; end: number; caps: string[] }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const close = src.indexOf("}){", m.index);
    if (close < 0 || close - m.index > 900) continue;
    const props = src.slice(m.index + m[0].length, close);
    const has = (k: string) => new RegExp("(?:^|,)\\s*" + k + "\\s*:").test(props);
    if (!has("session") || !has("promptText") || !has("onRewindError")) continue;
    const local = /(?:^|,)\s*session\s*:\s*([A-Za-z_$][\w$]*)/.exec(props);
    if (!local) continue;
    hits.push({ start: m.index, end: close + 3, caps: [local[1]] });
  }
  return hits.length === 1 ? hits[0] : null;
}

/** Replace the single occurrence of `shape`; null when it is absent or ambiguous. */
function applyShapeOnce(
  src: string,
  shape: RegExp,
  build: (match: string, ...caps: string[]) => string,
): string | null {
  const hits = src.match(new RegExp(shape.source, "g")) || [];
  if (hits.length !== 1) return null;
  return src.replace(shape, build as (substring: string, ...args: any[]) => string);
}

function patchBundles(
  renderer: string,
  polish: string | null,
  rowCap: number,
  force = false,
): {
  patched: string[];
  skipped: string[];
} {
  const patched: string[] = [];
  const skipped: string[] = [];
  const wanted = renderer.trim();
  const polishWanted = polish ? polish.trim() : "";

  for (const dir of extensionDirs()) {
    const file = path.join(dir, "webview", "index.js");
    const backup = file + ".ccbak";
    const name = path.basename(dir).replace("anthropic.claude-code-", "");

    const seen = fs.statSync(file);

    const onDisk = fs.readFileSync(file, "utf8");

    // Pure skip when already at target — rewriting here would re-prompt on
    // every window reload forever. The generation marker is written even when
    // an anchor is missing in a future build, so a dead anchor cannot cause an
    // install loop; bumping it is how an older patch is upgraded exactly once.
    const polishOk = polishWanted
      ? onDisk.includes(polishWanted)
      : !onDisk.includes(POLISH_OPEN);
    const capNow = ROWCAP_NOW.exec(onDisk);
    const capOk =
      rowCap <= ROWCAP_OFFICIAL ? capNow === null : capNow !== null && Number(capNow[1]) === rowCap;
    if (
      !force &&
      onDisk.includes(PATCH_GEN) &&
      onDisk.includes(wanted) &&
      polishOk &&
      capOk
    ) {
      continue;
    }

    let src = onDisk;
    if (isPatched(src)) {
      // Prefer a marker-splice: another extension may have patched on top of
      // us, and restoring the pristine `.ccbak` would silently delete its
      // segment. The backup is only the fallback when a splice cannot get a
      // clean baseline — and never when a foreign segment is still present,
      // because that backup predates it.
      const surgical = unpatchSurgical(src);
      if (!isPatched(surgical)) {
        src = surgical;
      } else if (surgical.includes(FOREIGN_TAIL)) {
        skipped.push(`${name} (could not clean our segment without dropping ${FOREIGN_TAIL})`);
        continue;
      } else {
        src = fs.existsSync(backup) ? fs.readFileSync(backup, "utf8") : surgical;
      }
    }
    if (isPatched(src)) {
      skipped.push(`${name} (could not establish pristine baseline)`);
      continue;
    }

    let out = src;
    let anchorHit = false;
    const missing: string[] = [];
    for (const [anchor, replacement] of [
      [ANCHOR_A, REPLACE_A],
      [ANCHOR_B, REPLACE_B],
    ] as const) {
      if (countOccurrences(out, anchor) === 1) {
        out = out.replace(anchor, replacement);
        anchorHit = true;
      }
      // A and B are legacy entry points; every current build matches D, so
      // their absence is normal and must not read as a broken anchor.
    }
    // D and E are matched by the names of things the official build cannot
    // rename: a method the view calls itself, and a component's prop names.
    const dHit = applyShapeOnce(out, ANCHOR_D_SHAPE, (m) => m + D_INSERT);
    if (dHit) {
      out = dHit;
      anchorHit = true;
    } else {
      missing.push(MARKER_D);
      log(`webview anchor ${MARKER_D} ${(out.match(/requestInit\(/g) || []).length}× in ${name}`);
    }
    const eHit = applyLocated(out, findSessionComponent, (m, caps) => m + SESSION_CAPTURE_BODY(caps[0]));
    if (eHit) {
      out = eHit;
      anchorHit = true;
    } else {
      missing.push(MARKER_E);
      log(`webview anchor ${MARKER_E} ${(out.match(/onRewindError:/g) || []).length}× in ${name}`);
    }
    const lHit = applyShapeOnce(out, ANCHOR_LOAD_SHAPE, (m) => m + SESSION_LOAD_INSERT);
    if (lHit) {
      out = lHit;
    } else {
      missing.push(MARKER_LOAD);
      log(`webview anchor ${MARKER_LOAD} ${(out.match(/loadFromServer\(/g) || []).length}× in ${name}`);
    }
    const kHit = applyShapeOnce(out, ANCHOR_TPL_KICK_SHAPE, (m, c, p, st) => m + tplKickInsert(c, p, st));
    if (kHit) {
      out = kHit;
    } else {
      missing.push(MARKER_TPL_KICK);
      log(
        `webview anchor ${MARKER_TPL_KICK} ${(out.match(/initialPrompt\.value=void 0/g) || []).length}× in ${name}`,
      );
    }
    const callHit = applyShapeOnce(out, ANCHOR_TPL_CALL_SHAPE, (_m, r, t, a, q, opts, p) =>
      tplCallReplace(r, t, a, q, opts, p));
    if (callHit) {
      out = callHit;
    } else {
      missing.push(MARKER_TPL_FN);
      log(
        `webview anchor ${MARKER_TPL_FN} ` +
          `${(out.match(/\.send\([A-Za-z_$][\w$]*,[A-Za-z_$][\w$]*,[A-Za-z_$][\w$]*,\{kind:"human"\},\{inlinePastes:/g) || []).length}× in ${name}`,
      );
    }
    const tHit = applyShapeOnce(out, ANCHOR_THINK, (m, block, dur, official) =>
      m.slice(0, m.length - official.length) + THINK_REPLACE(dur, block, official));
    if (tHit) {
      out = tHit;
      anchorHit = true;
    } else {
      missing.push(MARKER_THINK);
      log(`webview anchor ${MARKER_THINK} ${(out.match(/Thought for/g) || []).length}× in ${name}`);
    }
    if (!anchorHit) {
      skipped.push(`${name} (anchor missing — update the extension)`);
      log(`webview: no usable anchor in ${name}; left untouched`);
      continue;
    }
    if (missing.length > 0) {
      skipped.push(`${name} (anchor missing: ${missing.join(", ")})`);
    }
    let tail = "";
    if (!out.includes(CARD_OPEN)) tail += "\n;" + wanted;
    if (!out.includes(PATCH_GEN)) tail += "\n;" + PATCH_GEN;
    if (!out.includes(MARKER_THINK_FN)) tail += THINK_TAIL;
    if (!out.includes(MARKER_TPL_FN)) tail += TPL_TAIL;
    if (polishWanted && !out.includes(POLISH_OPEN)) tail += "\n;" + polishWanted;
    if (tail) {
      // claude-ui-tweaks removes its segment with an end-anchored regex, so
      // appending after it silently breaks its toggle and future updates.
      // Insert our tail before that segment; everything else stays at EOF.
      const foreign = out.indexOf(FOREIGN_TAIL);
      if (foreign >= 0) {
        const cut = out.lastIndexOf("\n;", foreign);
        const at = cut >= 0 ? cut : foreign;
        out = out.slice(0, at) + tail + out.slice(at);
      } else {
        out = out.replace(/\s*$/, "") + tail + "\n";
      }
    }
    out = applyRowCap(out, rowCap);
    // Identical output is not an install: rewriting the same bytes would ask
    // for a reload on every activation (a setting that cannot be applied, such
    // as polish off on a bundle that never had it, used to do exactly that).
    if (out === onDisk) {
      continue;
    }
    if (!parses(out)) {
      skipped.push(`${name} (patched bundle would not parse — left untouched)`);
      log(`webview: patched ${name} failed to parse; rolled back`);
      continue;
    }
    if (!fs.existsSync(backup)) {
      fs.writeFileSync(backup, src);
    }
    pruneTemps(file);
    if (!commitBundle(file, out, seen)) {
      skipped.push(`${name} (bundle changed while patching — not written)`);
      log(`webview: ${name} changed under us; left untouched`);
      continue;
    }
    patched.push(name);
    log(`webview patched: ${name}`);
  }
  return { patched, skipped };
}

/**
 * The host half of the review bridge: one switch case plus the helper that
 * turns paths into `git show HEAD:<path>` / working-tree contents. Kept
 * separate from the webview patch because the two files have different
 * survival and reload rules.
 */
// A marker check passes for every older body too, which pinned the host at
// whatever was written the first time; the whole segment has to match.
function hostPatchCurrent(onDisk: string): boolean {
  // Compare our own text, not "our text plus the anchor we inserted it before":
  // the anchor is renamed between official releases, and a stale anchor there
  // made every activation look unfinished, which re-patched and re-prompted
  // for a reload on every window start.
  return (
    onDisk.includes(HOST_MARKER_CASE) &&
    onDisk.includes(HOST_MARKER_CASE_END) &&
    onDisk.includes(HOST_CASE_VERSION) &&
    onDisk.includes(HOST_MARKER_FN) &&
    onDisk.includes(HOST_FN) &&
    onDisk.includes(HOST_GUARD) &&
    onDisk.includes(MARKER_THINK_MS) &&
    onDisk.includes(HOST_MGR_CAPTURE) &&
    onDisk.includes("query:" + HOST_CCG_QUERY)
  );
}

function patchHost(force = false): { patched: string[]; skipped: string[] } {
  const patched: string[] = [];
  const skipped: string[] = [];
  for (const dir of extensionDirs()) {
    const file = path.join(dir, "extension.js");
    const backup = file + ".ccbak";
    const name = path.basename(dir).replace("anthropic.claude-code-", "");
    if (!fs.existsSync(file)) {
      skipped.push(`${name} (extension.js missing)`);
      continue;
    }
    const seen = fs.statSync(file);
    const onDisk = fs.readFileSync(file, "utf8");
    if (hostPatchCurrent(onDisk) && !force) {
      continue;
    }

    let src = isHostPatched(onDisk) ? unpatchHost(onDisk) : onDisk;
    if (isHostPatched(src)) {
      if (onDisk.includes(FOREIGN_TAIL)) {
        skipped.push(`${name} (could not clean host patch without dropping ${FOREIGN_TAIL})`);
        continue;
      }
      if (!fs.existsSync(backup)) {
        skipped.push(`${name} (could not clean host patch)`);
        continue;
      }
      src = fs.readFileSync(backup, "utf8");
    }

    let out = src;
    let caseHit = false;
    let thinkMsHit = false;
    const missing: string[] = [];
    const sw = findHostSwitch(out);
    if (sw) {
      const block =
        HOST_MARKER_CASE + HOST_CASE_VERSION + hostCaseSnippet(sw.local) + HOST_MARKER_CASE_END;
      out = out.slice(0, sw.at) + block + out.slice(sw.at);
      caseHit = true;
    } else {
      missing.push(HOST_MARKER_CASE);
      log(`host anchor ${HOST_MARKER_CASE}: no unique dispatcher switch in ${name}`);
    }
    // The template handoff's cross-tab census rides on the session manager.
    // Optional like the case above: a build that renames claudeTabs() keeps
    // every other host capability, and the report names the miss.
    if (countOccurrences(out, HOST_MGR_ANCHOR) === 1) {
      out = out.replace(HOST_MGR_ANCHOR, HOST_MGR_CAPTURE);
    } else {
      missing.push(HOST_MARKER_MGR);
      log(
        `host anchor ${HOST_MARKER_MGR}: claudeTabs() {` +
          `${countOccurrences(out, HOST_MGR_ANCHOR)}× in ${name}`,
      );
    }
    // Carry the thinking duration through the host's field-by-field copy of a
    // transcript record; without it every thinking block read back from disk
    // renders as plain "Thinking".
    const normHits = out.match(ANCHOR_THINK_MS) || [];
    if (normHits.length > 0) {
      out = out.replace(ANCHOR_THINK_MS, (m, record) => m + THINK_MS_INSERT(record));
      thinkMsHit = true;
    } else {
      missing.push(MARKER_THINK_MS);
      log(`host anchor ${MARKER_THINK_MS} 0× in ${name}`);
    }
    // The webview script URI gets this build's version as a query, so the
    // service worker cannot keep serving a pre-patch copy under a stable URL.
    let ccgHit = false;
    const ccgAt = out.indexOf(HOST_CCG_ANCHOR);
    if (ccgAt >= 0) {
      const call = /([A-Za-z_$][\w$]*)\.asWebviewUri\(([A-Za-z_$][\w$]*)\)/.exec(
        out.slice(ccgAt, ccgAt + 300),
      );
      if (call && call.index <= 200) {
        const at = ccgAt + call.index;
        out = out.slice(0, at) + call[0] + ".with({query:" + HOST_CCG_QUERY + "})" +
          out.slice(at + call[0].length);
        ccgHit = true;
      }
    }
    if (!ccgHit) {
      log(`host anchor ccg: no script URI after the index.js join in ${name}`);
    }
    // The helpers are declarations, so they can live at the end of the file
    // (hoisted for the handlers above) — the one position the official build
    // cannot rename. Prefixing a minified function made this the anchor that
    // broke in 2.1.311.
    // Appended verbatim: stripping the file's trailing newline here would make
    // the strip path differ from the pristine backup by that one byte.
    // Both capabilities are independent: a build that only keeps one still
    // gets that one, and the report names what was missed.
    if (!caseHit && !thinkMsHit) {
      skipped.push(`${name} (host anchors missing: ${missing.join(", ")})`);
      log(`host: nothing to patch in ${name}; left untouched`);
      continue;
    }
    if (out.includes(FOREIGN_TAIL)) {
      const at = out.lastIndexOf("\n;", out.indexOf(FOREIGN_TAIL));
      const cut = at >= 0 ? at : out.indexOf(FOREIGN_TAIL);
      out = out.slice(0, cut) + HOST_FN_TAIL + out.slice(cut);
    } else {
      out = out + HOST_FN_TAIL;
    }
    if (missing.length > 0) {
      skipped.push(`${name} (host anchor missing: ${missing.join(", ")})`);
    }
    // Nothing to write means nothing to reload: a build whose anchors are
    // half-missing used to be rewritten (identically) on every activation and
    // ask for a reload every time.
    if (out === onDisk) {
      continue;
    }
    if (!parses(out)) {
      skipped.push(`${name} (patched host would not parse — left untouched)`);
      log(`host: patched ${name} failed to parse; rolled back`);
      continue;
    }
    if (!fs.existsSync(backup)) {
      fs.writeFileSync(backup, src);
    }
    pruneTemps(file);
    if (!commitBundle(file, out, seen)) {
      skipped.push(`${name} (bundle changed while patching — not written)`);
      log(`host: ${name} changed under us; left untouched`);
      continue;
    }
    patched.push(name);
    log(`host patched: ${name}`);
  }
  return { patched, skipped };
}

function restoreHost(): string[] {
  const restored: string[] = [];
  for (const dir of extensionDirs()) {
    const file = path.join(dir, "extension.js");
    const backup = file + ".ccbak";
    const name = path.basename(dir).replace("anthropic.claude-code-", "");
    if (!fs.existsSync(file)) {
      continue;
    }
    try {
      const cur = fs.readFileSync(file, "utf8");
      if (!isHostPatched(cur)) {
        continue;
      }
      const surgical = unpatchHost(cur);
      if (!isHostPatched(surgical)) {
        fs.writeFileSync(file, surgical);
        fs.rmSync(backup, { force: true });
        restored.push(name);
        log(`host restored: ${name}`);
      } else if (fs.existsSync(backup)) {
        // The backup predates anything appended after our first patch; copying
        // it back would silently delete another extension's segment.
        if (cur.includes(FOREIGN_TAIL)) {
          log(`host restore skipped for ${name}: ${FOREIGN_TAIL} is present`);
          continue;
        }
        fs.copyFileSync(backup, file);
        fs.unlinkSync(backup);
        restored.push(name);
        log(`host restored from backup: ${name}`);
      }
    } catch (e) {
      log(`host restore failed for ${name}: ${(e as Error).message}`);
    }
  }
  return restored;
}

function restoreBundles(): string[] {
  const restored: string[] = [];
  for (const dir of extensionDirs()) {
    const file = path.join(dir, "webview", "index.js");
    const backup = file + ".ccbak";
    const name = path.basename(dir).replace("anthropic.claude-code-", "");
    try {
      const cur = fs.readFileSync(file, "utf8");
      if (!isPatched(cur)) {
        // Not ours: never overwrite a live bundle with a stale backup.
        continue;
      }
      // Splice our segment out first: the bundle may also carry another
      // extension's append-only patch, which copying the pristine backup
      // would delete along with ours.
      const surgical = unpatchSurgical(cur);
      if (!isPatched(surgical)) {
        fs.writeFileSync(file, surgical);
        fs.rmSync(backup, { force: true });
        restored.push(name);
        log(`webview restored: ${name}`);
      } else if (fs.existsSync(backup)) {
        fs.copyFileSync(backup, file);
        fs.unlinkSync(backup);
        restored.push(name);
        log(`webview restored from backup: ${name}`);
      }
    } catch (e) {
      log(`restore failed for ${name}: ${(e as Error).message}`);
    }
  }
  return restored;
}

// ---------------------------------------------------------------------------
// Compatibility check
// ---------------------------------------------------------------------------

/** Read-only view of the Claude-side half at the paths plugin-sync owns. */
function pluginState(): { installed: boolean; enabled: boolean } {
  let enabled = false;
  try {
    const d = JSON.parse(
      fs.readFileSync(path.join(claudeHome(), "settings.json"), "utf8"),
    );
    enabled = d?.enabledPlugins?.[PLUGIN_ID] === true;
  } catch {
    /* absent/unreadable */
  }
  let installed = false;
  try {
    const d = JSON.parse(
      fs.readFileSync(
        path.join(claudeHome(), "plugins", "installed_plugins.json"),
        "utf8",
      ),
    );
    installed = Boolean(d?.plugins?.[PLUGIN_ID]?.length);
  } catch {
    /* absent/unreadable */
  }
  return { installed, enabled };
}

function compatibilityReport(): { lines: string[]; verdict: string } {
  const lines: string[] = [];
  let verdict = "incompatible";
  const ext = vscode.extensions.getExtension(CLAUDE_CODE_ID);
  if (!ext) {
    lines.push(`official Claude Code: not installed (${CLAUDE_CODE_ID})`);
  } else {
    const version = String(ext.packageJSON?.version ?? "unknown");
    const file = path.join(ext.extensionPath, "webview", "index.js");
    lines.push(`official Claude Code: ${version} (${ext.extensionPath})`);
    if (!fs.existsSync(file)) {
      lines.push("webview/index.js: missing");
    } else {
      const onDisk = fs.readFileSync(file, "utf8");
      // Anchors are measured against the bundle without our insertions, so a
      // patched install reports the same anchor health as a pristine one.
      const baseline = isPatched(onDisk) ? unpatchSurgical(onDisk) : onDisk;
      const cardMarkers =
        onDisk.includes(CARD_OPEN) && onDisk.includes(CARD_CLOSE);
      const bridgeMarkers =
        onDisk.includes(MARKER_A) ||
        onDisk.includes(MARKER_B) ||
        onDisk.includes(MARKER_C) ||
        onDisk.includes(MARKER_D) ||
        onDisk.includes(MARKER_E) ||
        onDisk.includes(MARKER_LOAD);
      const anchorCounts = [ANCHOR_A, ANCHOR_B, ANCHOR_C, ANCHOR_D, ANCHOR_E].map((a) =>
        countOccurrences(baseline, a),
      );
      const shapeCounts = [
        ANCHOR_D_SHAPE,
        ANCHOR_E_SHAPE,
        ANCHOR_THINK,
        ANCHOR_TPL_CALL_SHAPE,
        ANCHOR_TPL_KICK_SHAPE,
        ANCHOR_LOAD_SHAPE,
      ].map((r) => (baseline.match(new RegExp(r.source, "g")) || []).length);
      const patchable = shapeCounts.some((n) => n === 1) || anchorCounts.some((n) => n === 1);
      lines.push("webview/index.js: present");
      lines.push(
        `card-renderer markers: ${cardMarkers ? "present" : "missing"}`,
      );
      lines.push(`RPC bridge markers: ${bridgeMarkers ? "present" : "missing"}`);
      lines.push(
        `anchors: init ${shapeCounts[0]}×, session ${shapeCounts[1]}×, ` +
          `thinking ${shapeCounts[2]}×, tpl-call ${shapeCounts[3]}×, ` +
          `tpl-kick ${shapeCounts[4]}×, load-store ${shapeCounts[5]}× (legacy A ` +
          `${anchorCounts[0]}×, B ${anchorCounts[1]}×, C ${anchorCounts[2]}×)` +
          `${patchable ? "" : " (no usable anchor)"}`,
      );
      // Every generation this build knows about, newest first. Built from the
      // marker rather than typed out: the old literal list silently stopped at
      // whatever gen was current when it was written.
      const genNow = parseInt(PATCH_GEN_NAME.replace("gen", ""), 10) || 2;
      const allGens: string[] = [];
      for (let g = genNow; g >= 2; g--) allGens.push("gen" + g);
      const gens = allGens.filter((g) => onDisk.includes(`/*cc-changed-files-card-${g}*/`));
      lines.push(
        `patch generation: ${gens.length ? gens.join(" + ") : "none"} ` +
          `(this build writes ${PATCH_GEN_NAME})`,
      );
      const capNow = ROWCAP_NOW.exec(onDisk);
      lines.push(
        capNow
          ? `transcript row cap: ${capNow[1]} (official ${ROWCAP_OFFICIAL})`
          : `transcript row cap: official ${ROWCAP_OFFICIAL} ` +
            `(raised cap not applied${ROWCAP_SHAPE.test(baseline) ? "" : " — the bundle's constant changed"})`,
      );
      const backup = file + ".ccbak";
      if (!fs.existsSync(backup)) {
        lines.push("backup: missing (the pristine bundle is not recoverable)");
      } else {
        const pristine = fs.readFileSync(backup, "utf8");
        lines.push(
          `backup: ${isPatched(pristine) ? "NOT pristine (patched copy)" : "pristine"}`,
        );
      }
      const leftovers = rewindLeftovers(false);
      lines.push(
        `rewind leftovers: ${leftovers.count} file(s), ` +
          `${Math.round(leftovers.bytes / 1024)} KB (pruned after 1–7 days)`,
      );
      const settings = vscode.workspace.getConfiguration(CFG);
      lines.push(
        "settings: " +
          [
            "enabled",
            "chatPolish",
            "history",
            "reviewDiagnostics",
            "fileDecorations",
            "reviewFileList",
            "templateTab",
            "revealContextPanel",
          ]
            .map((k) => `${k}=${settings.get<boolean>(k, true) ? "on" : "off"}`)
            .join(", "),
      );

      const hostFile = path.join(ext.extensionPath, "extension.js");
      let hostMarkers = false;
      let hostSrc: string | undefined;
      if (!fs.existsSync(hostFile)) {
        lines.push("host extension.js: missing");
      } else {
        hostSrc = fs.readFileSync(hostFile, "utf8");
        const hostBase = isHostPatched(hostSrc) ? unpatchHost(hostSrc) : hostSrc;
        hostMarkers = hostSrc.includes(HOST_MARKER_CASE) && hostSrc.includes(HOST_MARKER_FN);
        const hostAnchors = [
          // The switch the patcher actually inserts before — not the legacy
          // `case"open_file_diffs":` it once used, which can outlive the shape
          // the case block needs.
          findHostSwitch(hostBase) ? 1 : 0,
          (hostBase.match(ANCHOR_THINK_MS) || []).length,
          hostBase.includes(HOST_FN_TAIL) ? 1 : 0,
          hostBase.includes(HOST_MGR_ANCHOR) ? 1 : 0,
        ];
        lines.push("host extension.js: present");
        lines.push(`host review markers: ${hostMarkers ? "present" : "missing"}`);
        lines.push(
          `host anchors: dispatch ${hostAnchors[0]}×, record copy ${hostAnchors[1]}×, ` +
            `helper ${hostAnchors[2]}×, mgr ${hostAnchors[3]}×` +
            `${hostAnchors.some((n) => n === 1) ? "" : " (no usable anchor)"}`,
        );
      }

      const genCurrent = onDisk.includes(PATCH_GEN);
      // The cache tag lives on the HOST file (it edits the script URI the
      // host builds); checking the webview file here reported "missing"
      // forever while the tag sat one directory entry away.
      const ccgCurrent = hostSrc !== undefined
        ? hostSrc.includes("query:" + HOST_CCG_QUERY)
        : false;
      lines.push(
        `script cache tag: ${ccgCurrent ? "current" : "missing"} ` +
          `(${HOST_CCG_QUERY} on the host-built script URI)`,
      );
      const allCurrent = cardMarkers && bridgeMarkers && hostMarkers && genCurrent && ccgCurrent;
      verdict = !patchable
        ? "incompatible"
        : allCurrent
          ? "applied"
          : "not applied";
      if (patchable && isPatched(onDisk) && !allCurrent) {
        lines.push("partial patch detected; run Re-apply");
      }
    }
  }
  const plugin = pluginState();
  lines.push(
    `Claude plugin: ${plugin.installed ? "installed" : "not installed"}, ` +
      `${plugin.enabled ? "enabled" : "not enabled"}`,
  );
  if (verdict === "applied" && !(plugin.installed && plugin.enabled)) {
    lines.push("note: cards stay empty until the plugin is installed and enabled");
  }
  lines.push(`verdict: ${verdict}`);
  return { lines, verdict };
}

function checkCompatibility(): void {
  try {
    const { lines, verdict } = compatibilityReport();
    for (const line of lines) log(line);
    output.show(true);
    void vscode.window.showInformationMessage(
      `Chat Kit: ${verdict}. See the output channel for details.`,
    );
  } catch (e) {
    log(`compatibility check failed: ${(e as Error).message}`);
    void vscode.window.showWarningMessage(
      `Chat Kit: compatibility check failed: ${(e as Error).message}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Explorer decorations for the current turn's files
// ---------------------------------------------------------------------------

/**
 * The hook records each edited file in
 * `~/.claude/hooks/.changed-files-state/<session>.json` as
 * `{entries:[{ts,cwd,file,tool}], reported}`; `reported` is the high-water mark
 * the last Stop consumed, so `entries.slice(reported)` is exactly "changed
 * since the last turn ended". Reading that file keeps the Explorer in step with
 * the card without a second source of truth (and without touching the model).
 */
let decorated = new Map<string, number>();
const decorEvents = new vscode.EventEmitter<vscode.Uri | undefined>();
let decorWatch: fs.FSWatcher | null = null;
let decorPoll: ReturnType<typeof setInterval> | null = null;

const decorProvider: vscode.FileDecorationProvider = {
  onDidChangeFileDecorations: decorEvents.event,
  provideFileDecoration(uri: vscode.Uri) {
    if (uri.scheme !== "file" || !decorated.has(uri.fsPath)) return undefined;
    return {
      badge: "C",
      color: new vscode.ThemeColor("gitDecoration.modifiedResourceForeground"),
      tooltip: "Changed by Claude in this turn",
    };
  },
};

function stateDir(): string {
  return path.join(hooksDir(), ".changed-files-state");
}

function readTurnFiles(): void {
  const dir = stateDir();
  const next = new Map<string, number>();
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    /* no hooks have run yet */
  }
  const now = Date.now();
  for (const name of names) {
    // Only per-session edit state here: the capability claim and the pending
    // card payloads share the directory but have no `entries` to read.
    if (
      !name.endsWith(".json") ||
      name === "hosts.json" ||
      name === "capability.json" ||
      name.endsWith(".cards.json")
    ) {
      continue;
    }
    let state: { entries?: unknown; reported?: unknown };
    try {
      state = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
    } catch {
      continue; // torn/corrupt: the hook rewrites atomically, keep the last set
    }
    if (!state || !Array.isArray(state.entries)) continue;
    const from = Number.isInteger(state.reported) ? (state.reported as number) : 0;
    for (const e of state.entries.slice(from) as Array<{ ts?: number; file?: string }>) {
      if (!e || typeof e.file !== "string") continue;
      const ts = Number(e.ts) || 0;
      if (now - ts > 6 * 60 * 60 * 1000) continue; // an old turn is not "this turn"
      next.set(e.file, ts);
      try {
        next.set(fs.realpathSync(e.file), ts);
      } catch {
        /* deleted since */
      }
    }
  }
  const changed =
    next.size !== decorated.size || Array.from(next.keys()).some((k) => !decorated.has(k));
  decorated = next;
  if (changed) decorEvents.fire(undefined);
}

function startDecorations(): void {
  if (!vscode.workspace.getConfiguration(CFG).get<boolean>("fileDecorations", true)) return;
  readTurnFiles();
  if (!decorWatch) {
    try {
      fs.mkdirSync(stateDir(), { recursive: true });
      decorWatch = fs.watch(stateDir(), { persistent: false }, () => readTurnFiles());
    } catch {
      /* the poll below still covers it */
    }
  }
  if (!decorPoll) decorPoll = setInterval(readTurnFiles, 5_000);
}

function stopDecorations(): void {
  if (decorWatch) {
    try {
      decorWatch.close();
    } catch {
      /* already closed */
    }
    decorWatch = null;
  }
  if (decorPoll) {
    clearInterval(decorPoll);
    decorPoll = null;
  }
  if (decorated.size > 0) {
    decorated = new Map();
    decorEvents.fire(undefined);
  }
}

// ---------------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------------

function offerReload(reason: string): void {
  void vscode.window
    .showInformationMessage(`Chat Kit: ${reason}`, "Reload Window")
    .then((choice) => {
      if (choice === "Reload Window") {
        void vscode.commands.executeCommand("workbench.action.reloadWindow");
      }
    });
}

let heartbeat: ReturnType<typeof setInterval> | null = null;

function startHeartbeat(): void {
  if (heartbeat) return;
  claimHost();
  heartbeat = setInterval(claimHost, 30_000);
}

function stopHeartbeat(): void {
  if (heartbeat) {
    clearInterval(heartbeat);
    heartbeat = null;
  }
  releaseHost();
}

function installAll(context: vscode.ExtensionContext, force = false): void {
  try {
    startHeartbeat();
    startDecorations();
    installCleanupHelper(context);
    void ensureMultiDiffFileList(context);
    migrateLegacyHooks(log);
    syncPluginInstall(context, log, force);
    let renderer = fs.readFileSync(
      path.join(context.extensionPath, "media", "card-renderer.js"),
      "utf8",
    );
    // The flag goes INSIDE our segment (right after its opening marker) so the
    // strip path still removes the whole block in one piece.
    if (!vscode.workspace.getConfiguration(CFG).get<boolean>(COMPACT_ROWS, true)) {
      renderer = renderer.replace(CARD_OPEN, `${CARD_OPEN}\nwindow.__ccfToolRows=false;`);
    }
    if (!vscode.workspace.getConfiguration(CFG).get<boolean>(REWIND_EDIT, true)) {
      renderer = renderer.replace(CARD_OPEN, `${CARD_OPEN}\nwindow.__ccfRewind=false;`);
    }
    if (vscode.workspace.getConfiguration(CFG).get<boolean>(CARD_PER_TURN, false)) {
      renderer = renderer.replace(CARD_OPEN, `${CARD_OPEN}\nwindow.__ccfCardMerge=false;`);
    }
    // Chat Polish carries two independent layers: the typography/highlighting
    // pass (what the setting means) and the transcript rail marks. The marks
    // are structural chrome, not polish, so they are installed even where the
    // setting is off — otherwise turning highlighting off silently restores
    // the coloured status dots. The bundle reads `__ccCfMarksOnly` itself, so
    // this only has to say which layer to run.
    const polishOn = vscode.workspace.getConfiguration(CFG).get<boolean>(CHAT_POLISH, true);
    const polish =
      "window.__ccCfMarksOnly=" + (polishOn ? "0" : "1") + ";\n" +
      fs.readFileSync(path.join(context.extensionPath, "media", "chat-polish.js"), "utf8");
    const rowCap = vscode.workspace.getConfiguration(CFG).get<number>("historyRows", 1200);
    const webviewPatch = patchBundles(renderer, polish, rowCap, force);
    const hostPatch = patchHost(force);
    const patched = [
      ...webviewPatch.patched.map((n) => `webview ${n}`),
      ...hostPatch.patched.map((n) => `host ${n}`),
    ];
    const skipped = [...webviewPatch.skipped, ...hostPatch.skipped];
    if (patched.length > 0) {
      offerReload(`patches applied (${patched.join(", ")}).`);
    }
    // Anchor drift after an official update otherwise fails silently and the
    // card quietly turns back into a JSON block — say so, once per version.
    for (const s of skipped) {
      log(`skipped: ${s}`);
      if (s.includes("anchor missing")) {
        const key = `anchorWarn:${s}`;
        if (!context.globalState.get(key)) {
          void context.globalState.update(key, true);
          void vscode.window.showWarningMessage(
            `Chat Kit: ${s}. Cards stay disabled for that build until this extension is updated.`,
          );
        }
      }
    }
  } catch (e) {
    log(`install failed: ${(e as Error).message}`);
    void vscode.window.showWarningMessage(
      `Chat Kit install failed: ${(e as Error).message}. See the output channel.`,
    );
  }
}

/**
 * VS Code's multi-diff editor has a file navigator (a list/tree beside the
 * diffs), but it is behind `multiDiffEditor.experimental.fileList`, which is
 * off by default. Without it a 20-file review is a long scroll. Enable it only
 * when the user has expressed no preference, and record that we did so the
 * feature can put the setting back when it is turned off or uninstalled.
 */
async function ensureMultiDiffFileList(context: vscode.ExtensionContext): Promise<void> {
  if (!vscode.workspace.getConfiguration(CFG).get<boolean>(REVIEW_FILE_LIST, true)) return;
  if (context.globalState.get(FILE_LIST_OWNED)) return;
  const cfg = vscode.workspace.getConfiguration(VSCODE_MULTI_DIFF);
  const info = cfg.inspect<boolean>(MULTI_DIFF_FILE_LIST);
  if (
    !info ||
    info.globalValue !== undefined ||
    info.workspaceValue !== undefined ||
    info.workspaceFolderValue !== undefined
  ) {
    return;
  }
  try {
    await cfg.update(MULTI_DIFF_FILE_LIST, true, vscode.ConfigurationTarget.Global);
    await context.globalState.update(FILE_LIST_OWNED, true);
    log(`enabled ${VSCODE_MULTI_DIFF}.${MULTI_DIFF_FILE_LIST}: review gets its file navigator`);
  } catch (e) {
    log(`could not enable the multi-diff file list: ${(e as Error).message}`);
  }
}

async function restoreMultiDiffFileList(context: vscode.ExtensionContext): Promise<void> {
  if (!context.globalState.get(FILE_LIST_OWNED)) return;
  try {
    const cfg = vscode.workspace.getConfiguration(VSCODE_MULTI_DIFF);
    if (cfg.inspect<boolean>(MULTI_DIFF_FILE_LIST)?.globalValue === true) {
      await cfg.update(MULTI_DIFF_FILE_LIST, undefined, vscode.ConfigurationTarget.Global);
      log(`restored ${VSCODE_MULTI_DIFF}.${MULTI_DIFF_FILE_LIST}`);
    }
  } catch (e) {
    log(`could not restore the multi-diff file list: ${(e as Error).message}`);
  }
  await context.globalState.update(FILE_LIST_OWNED, false);
}

/** Set while the restore command performs its physical uninstall, so the
 *  setting-change handler does not re-write the disabled plugin flag. */
let restoring = false;

/** Setting off: functional disable — plugin flagged off, bundles restored. */
function disableFeature(context: vscode.ExtensionContext): void {
  try {
    stopHeartbeat();
    stopDecorations();
    const restored = [...restoreBundles(), ...restoreHost()];
    void restoreMultiDiffFileList(context);
    // No renderer, no card: put the hook back on the fence path.
    try {
      fs.rmSync(capabilityFile(), { force: true });
    } catch {
      /* absent */
    }
    setPluginDisabled();
    if (restored.length > 0) {
      offerReload("feature disabled, original bundles restored.");
    }
    log("feature disabled");
  } catch (e) {
    log(`disable failed: ${(e as Error).message}`);
  }
}

/** Restore command: physical uninstall of both halves (keeps the VSIX). */
function fullUninstall(context: vscode.ExtensionContext): void {
  try {
    stopHeartbeat();
    stopDecorations();
    restoreBundles();
    restoreHost();
    void restoreMultiDiffFileList(context);
    uninstallPluginArtifacts(log);
    migrateLegacyHooks(log);
    removeCleanupHelper();
    try {
      fs.rmSync(path.join(hooksDir(), ".changed-files-state"), {
        recursive: true,
        force: true,
      });
    } catch {
      /* ignore */
    }
    offerReload("everything restored. Reload to release the old webview.");
  } catch (e) {
    log(`uninstall failed: ${(e as Error).message}`);
  }
}

/**
 * The extension was `claudeChangedFilesCard` before 0.8.0. Carry an explicit
 * user value over once and drop the dead keys, so settings.json does not keep
 * a namespace nothing reads. Runs before anything reads the settings.
 */
async function migrateSettingsNamespace(): Promise<void> {
  const legacy = vscode.workspace.getConfiguration("claudeChangedFilesCard");
  const current = vscode.workspace.getConfiguration(CFG);
  for (const key of [ENABLED, CHAT_POLISH, REVIEW_FILE_LIST]) {
    const old = legacy.inspect<boolean>(key);
    if (!old) continue;
    const value = old.globalValue ?? old.workspaceValue ?? old.workspaceFolderValue;
    if (value === undefined) continue;
    if (current.inspect<boolean>(key)?.globalValue !== undefined) continue;
    try {
      await current.update(key, value, vscode.ConfigurationTarget.Global);
      await legacy.update(key, undefined, vscode.ConfigurationTarget.Global);
      log(`settings: claudeChangedFilesCard.${key} → ${CFG}.${key}`);
    } catch (e) {
      log(`settings migration failed for ${key}: ${(e as Error).message}`);
    }
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  output = vscode.window.createOutputChannel("Claude Chat Kit");
  context.subscriptions.push(output);

  removeLegacyPlugin(log);
  const pruned = rewindLeftovers(true);
  if (pruned.count) {
    log(`pruned ${pruned.count} rewind leftovers (${Math.round(pruned.bytes / 1024)} KB)`);
  }
  await migrateSettingsNamespace();
  const cfg = vscode.workspace.getConfiguration(CFG);
  if (cfg.get<boolean>(ENABLED, true)) {
    installAll(context);
  } else {
    log("disabled in settings; ensuring feature is off");
    disableFeature(context);
  }

  context.subscriptions.push(
    vscode.window.registerFileDecorationProvider(decorProvider),
    decorEvents,
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration(`${CFG}.${ENABLED}`)) {
        const on = vscode.workspace.getConfiguration(CFG).get<boolean>(ENABLED, true);
        if (on) {
          installAll(context, true); // explicit user toggle: force enable
        } else if (!restoring) {
          disableFeature(context);
        }
      } else if (
        e.affectsConfiguration(`${CFG}.${COMPACT_ROWS}`) ||
        e.affectsConfiguration(`${CFG}.${REWIND_EDIT}`) ||
        e.affectsConfiguration(`${CFG}.${CARD_PER_TURN}`)
      ) {
        if (vscode.workspace.getConfiguration(CFG).get<boolean>(ENABLED, true)) {
          installAll(context, false);
        }
      } else if (e.affectsConfiguration(`${CFG}.${CHAT_POLISH}`)) {
        // Polish is bundle-only; the plugin/hook half is untouched, and a
        // native plugin opt-out must not be overridden (force = false).
        if (vscode.workspace.getConfiguration(CFG).get<boolean>(ENABLED, true)) {
          installAll(context, false);
        }
      } else if (e.affectsConfiguration(`${CFG}.fileDecorations`)) {
        if (vscode.workspace.getConfiguration(CFG).get<boolean>("fileDecorations", true)) {
          startDecorations();
        } else {
          stopDecorations();
        }
      } else if (e.affectsConfiguration(`${CFG}.${REVIEW_FILE_LIST}`)) {
        if (vscode.workspace.getConfiguration(CFG).get<boolean>(REVIEW_FILE_LIST, true)) {
          void ensureMultiDiffFileList(context);
        } else {
          void restoreMultiDiffFileList(context);
        }
      }
    }),
    vscode.commands.registerCommand(`${CFG}.toggle`, async () => {
      const c = vscode.workspace.getConfiguration(CFG);
      const on = c.get<boolean>(ENABLED, true);
      await c.update(ENABLED, !on, vscode.ConfigurationTarget.Global);
    }),
    vscode.commands.registerCommand(`${CFG}.togglePolish`, async () => {
      const c = vscode.workspace.getConfiguration(CFG);
      const on = c.get<boolean>(CHAT_POLISH, true);
      await c.update(CHAT_POLISH, !on, vscode.ConfigurationTarget.Global);
    }),
    vscode.commands.registerCommand(`${CFG}.reapply`, () => {
      installAll(context, true);
      void vscode.window.showInformationMessage("Chat Kit: re-synced.");
    }),
    vscode.commands.registerCommand(`${CFG}.checkCompatibility`, () => {
      checkCompatibility();
    }),
    // Same report under the name the README points at.
    vscode.commands.registerCommand(`${CFG}.doctor`, () => {
      checkCompatibility();
    }),
    // Sits in the same tab right-click / "···" menu the official extension
    // uses (webview/context, webviewId == claudeVSCodePanel). The session
    // manager reference the template feature captured inside the official
    // extension's code is reachable here because both extensions share one
    // extension-host process and its globalThis.
    vscode.commands.registerCommand(`${CFG}.copySessionId`, async () => {
      const mgr = (globalThis as { __ccTplMgr?: unknown }).__ccTplMgr as
        | { activeSessionId?: unknown; sessionPanels?: Map<string, unknown> }
        | undefined;
      let sid: string | undefined;
      if (mgr && typeof mgr.activeSessionId === "string") {
        sid = mgr.activeSessionId;
      } else if (mgr && mgr.sessionPanels instanceof Map && mgr.sessionPanels.size === 1) {
        sid = [...mgr.sessionPanels.keys()][0];
      }
      if (!sid) {
        void vscode.window.showInformationMessage(
          "Chat Kit: no active Claude session to copy (open or focus a session tab first).",
        );
        return;
      }
      await vscode.env.clipboard.writeText(sid);
      void vscode.window.showInformationMessage(`Chat Kit: session ID copied (${sid.slice(0, 8)}…).`);
    }),
    // The session trajectory: one line per event of the workspace's Claude
    // Code transcripts, opened beside the current editor from the editor
    // title bar or the context menus.
    vscode.commands.registerCommand(`${CFG}.sessionHistory`, () => {
      const editor = vscode.window.activeTextEditor;
      const folder = editor
        ? vscode.workspace.getWorkspaceFolder(editor.document.uri)
        : vscode.workspace.workspaceFolders?.[0];
      openTrajectoryPanel(context, log, folder);
    }),
    // An official-extension auto-update swaps in a pristine bundle under a new
    // directory while this window is running; patch the new files on disk at
    // once so the next reload comes up with every feature attached instead of
    // waiting for a manual Re-apply.
    vscode.extensions.onDidChange(() => {
      if (!vscode.workspace.getConfiguration(CFG).get<boolean>(ENABLED, true)) return;
      installAll(context, false);
    }),
    vscode.commands.registerCommand(`${CFG}.restore`, async () => {
      // Flip first so the change handler performs the functional disable,
      // then remove the physical artifacts without that handler re-adding
      // the enabledPlugins flag.
      restoring = true;
      try {
        await vscode.workspace
          .getConfiguration(CFG)
          .update(ENABLED, false, vscode.ConfigurationTarget.Global);
        fullUninstall(context);
      } finally {
        setTimeout(() => {
          restoring = false;
        }, 0);
      }
    }),
  );

  // Heartbeat lifecycle is owned by installAll/disableFeature so runtime
  // toggles start/stop it instead of leaving a stale interval that would
  // resurrect hosts.json after a physical uninstall.
  log("activated");
}

export function deactivate(): void {
  stopDecorations();
  // Release THIS window's host. Other windows keep their PIDs; the hook prunes
  // dead entries. Bundle/plugin removal happens only via the setting toggle or
  // the restore command, not on every reload/quit.
  stopHeartbeat();
}
