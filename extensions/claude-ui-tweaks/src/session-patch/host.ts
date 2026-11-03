/**
 * The host half of "New session reuses an empty conversation".
 *
 * The session-list webview's New session button asks the official extension
 * host for a new panel, and the host unconditionally creates one. The tab
 * watcher in `session-tabs/reuse.ts` can only undo that after the fact, which
 * leaves the duplicate tab on screen for a frame or two. This snippet moves
 * the decision in front of the creation: when the host's own `createPanel` is
 * called for a new conversation (no session id), an empty conversation panel
 * that is already open is revealed instead of a second one being created.
 *
 * Empty is the host's placeholder title, `Claude Code`: it names every new
 * panel and is replaced from the transcript once the session has one, so a
 * panel still carrying it has nothing in it.
 *
 * The snippet is ES5 inside a try/catch. It reads its first argument through
 * `arguments` rather than a parameter name (minified), and touches only
 * property names minification preserves — `panelComms`, `title`, `reveal` —
 * plus the method name in the anchor, because a class method's name is a
 * property name too. Anything unexpected (anchor missing or repeated, no body
 * brace) leaves the file untouched; the caller reports a skip.
 *
 * Coexistence: only this module's own marker block is removed and re-inserted.
 * chat-kit patches the same file with its own markers, and both sides splice
 * their own text only, so neither can eat the other's.
 */

export const HOST_OPEN = "/*cc-stw-host-start*/";
export const HOST_CLOSE = "/*cc-stw-host-end*/";
/** Bumped whenever the snippet changes, so a stale block is rewritten. */
export const HOST_GEN = "/*cc-stw-host-v4*/";

/**
 * The host's panel factory. `async createPanel(` appears exactly once in every
 * build so far (the other occurrences are call sites, without `async`).
 */
export const HOST_ANCHOR = "async createPanel(";

/** The host's placeholder title for a conversation that has no session yet. */
const PLACEHOLDER = "Claude Code";

/** Where the snippet leaves one diagnostic line per New-session-shaped open. */
export const HOST_LOG = require("os").tmpdir() + "/claude-ui-tweaks-host.log";

/**
 * The inserted statement list.
 *
 * Two callers must keep their own path:
 *
 *   - "Open in New Window" passes two arguments and then moves the editor to
 *     a new window; revealing a tab there would move the user's existing
 *     blank conversation (`arguments.length > 2`).
 *   - A call that already carries the conversation's first prompt — the
 *     official fork/rewind flows, and chat-kit's template-tab handoff, which
 *     spawns its fresh conversation with
 *     `primaryEditor.open(void 0, prompt)` — wants a new panel, not a
 *     reveal. Intercepting it swallowed the prompt, which is why a template
 *     tab could no longer start a conversation (`arguments[1] === void 0`).
 *
 * The candidates come in two tiers. The host registers a panel in
 * `panelComms` when it is set up, but a tab restored by a window reload is
 * only deserialized when it is first shown, so right after a reload the map
 * is empty and the restored blank conversation exists only as a tab. Stage
 * two therefore looks at the tab API itself: a tab labelled with the
 * placeholder, of the panel's view type, is brought to the front with the
 * editor's own commands — which is what deserializes it on demand, so no
 * panel object is needed and no tab is created.
 *
 * The snippet cannot reach this extension's output channel, so every open
 * without a session id that ends in neither a reveal nor a tab activation
 * leaves one line in `os.tmpdir()/claude-ui-tweaks-host.log` — the arguments
 * it saw and the panel titles and tab labels it had to choose from. The
 * official host works exactly as shipped then; the file only ever grows by a
 * line per click.
 */
export function hostSnippet(): string {
  const logLine =
    'require("fs").appendFileSync(require("os").tmpdir()+"/claude-ui-tweaks-host.log",new Date().toISOString()+" "+__ccStwM+"\\n");';
  const fresh =
    "arguments[1]===void 0&&arguments.length>2";
  return (
    HOST_OPEN +
    HOST_GEN +
    "try{if(arguments[0]===void 0){" +
    'var __ccStwM="open args="+arguments.length+" arg1="+typeof arguments[1]+" panels=";' +
    'var __ccStwT="";' +
    // Tier one: live panels the host has set up.
    "for(var __ccStwK=this.panelComms.keys();;)" +
    "{var __ccStwN=__ccStwK.next();if(__ccStwN.done)break;" +
    "var __ccStwP=__ccStwN.value;" +
    `if(${fresh}&&__ccStwP&&__ccStwP.title===` +
    `"${PLACEHOLDER}")` +
    "{__ccStwP.reveal();return{startedInNewColumn:!1};}" +
    '__ccStwT+=(__ccStwT?",":"")+(__ccStwP&&__ccStwP.title);}' +
    // Tier two: tabs restored by a reload, whose panels do not exist yet.
    `if(${fresh}){` +
    'var __ccStwV=require("vscode"),__ccStwL="",__ccStwF=null;' +
    "for(var __ccStwGi=0;__ccStwGi<__ccStwV.window.tabGroups.all.length&&!__ccStwF;__ccStwGi++)" +
    "{var __ccStwG=__ccStwV.window.tabGroups.all[__ccStwGi];" +
    "for(var __ccStwTi=0;__ccStwTi<__ccStwG.tabs.length&&!__ccStwF;__ccStwTi++)" +
    "{var __ccStwTb=__ccStwG.tabs[__ccStwTi];" +
    '__ccStwL+=(__ccStwL?",":"")+__ccStwTb.label;' +
    'if(__ccStwTb.label==="' +
    PLACEHOLDER +
    '"&&__ccStwTb.input&&typeof __ccStwTb.input.viewType==="string"&&__ccStwTb.input.viewType.indexOf("claudeVSCodePanel")>=0)' +
    "__ccStwF={g:__ccStwG,i:__ccStwTi,gi:__ccStwGi};}}" +
    "__ccStwM+=__ccStwT+\" tabs=\"+__ccStwL;" +
    "if(__ccStwF){" +
    'var __ccStwFG=["workbench.action.focusFirstEditorGroup","workbench.action.focusSecondEditorGroup","workbench.action.focusThirdEditorGroup","workbench.action.focusFourthEditorGroup","workbench.action.focusFifthEditorGroup","workbench.action.focusSixthEditorGroup","workbench.action.focusSeventhEditorGroup","workbench.action.focusEighthEditorGroup"];' +
    "if(__ccStwV.window.tabGroups.activeTabGroup!==__ccStwF.g&&__ccStwFG[__ccStwF.gi])__ccStwV.commands.executeCommand(__ccStwFG[__ccStwF.gi]);" +
    '__ccStwV.commands.executeCommand("workbench.action.openEditorAtIndex",__ccStwF.i);' +
    "return{startedInNewColumn:!1};}}" +
    logLine +
    "}}catch(__ccStwE){" +
    'try{require("fs").appendFileSync(require("os").tmpdir()+"/claude-ui-tweaks-host.log",new Date().toISOString()+" error "+__ccStwE+"\\n");}catch(e){}}' +
    HOST_CLOSE
  );
}

export function isHostPatched(src: string): boolean {
  return src.includes(HOST_OPEN) || src.includes(HOST_CLOSE);
}

/** Remove every segment of ours; every other patcher's text stays put. */
export function stripHost(src: string): string {
  let out = src;
  for (;;) {
    const at = out.indexOf(HOST_OPEN);
    if (at < 0) break;
    const end = out.indexOf(HOST_CLOSE, at + HOST_OPEN.length);
    if (end < 0) break;
    out = out.slice(0, at) + out.slice(end + HOST_CLOSE.length);
  }
  // A close marker without its open (a hand-edited install) is still ours.
  return out.split(HOST_CLOSE).join("");
}

export type HostPatchStatus =
  /** The current snippet is in place; nothing to write. */
  | "current"
  /** The snippet was (re)inserted into `text`. */
  | "patched"
  | "anchor-missing"
  | "anchor-ambiguous"
  | "body-missing";

export interface HostPatchResult {
  status: HostPatchStatus;
  /** The text to write back; equals the input for every non-`patched` status. */
  text: string;
}

/**
 * Insert the snippet into `src`, or report why it cannot be. Idempotent: a
 * current snippet is reported as such, and an older generation of ours is
 * stripped before the new one goes in.
 */
export function patchHostText(src: string): HostPatchResult {
  if (src.includes(hostSnippet())) return { status: "current", text: src };

  const base = stripHost(src);
  const at = base.indexOf(HOST_ANCHOR);
  if (at < 0) return { status: "anchor-missing", text: base };
  if (base.indexOf(HOST_ANCHOR, at + HOST_ANCHOR.length) >= 0) {
    return { status: "anchor-ambiguous", text: base };
  }
  const body = bodyStart(base, at + HOST_ANCHOR.length);
  if (body < 0) return { status: "body-missing", text: base };
  return {
    status: "patched",
    text: base.slice(0, body) + hostSnippet() + base.slice(body),
  };
}

/**
 * The index just past the `{` that opens the method body, or -1.
 *
 * `from` is the index just past the anchor's `(`, so the parameter list is
 * already open; close it, then take the next non-space character, which must
 * be the body's brace. The parameter lists this build emits are plain
 * identifiers (`e,t,n,r,o,i,s,a=!1`), so no string or regex literal can hide a
 * parenthesis — and a build that changes that fails the check and is skipped.
 */
function bodyStart(src: string, from: number): number {
  let depth = 1;
  let i = from;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === "(") depth++;
    else if (c === ")") {
      depth--;
      if (depth === 0) {
        i++;
        break;
      }
    }
  }
  if (depth !== 0) return -1;
  while (i < src.length && /\s/.test(src[i])) i++;
  return src[i] === "{" ? i + 1 : -1;
}
