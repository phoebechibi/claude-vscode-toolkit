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
export const HOST_GEN = "/*cc-stw-host-v5*/";

/**
 * The disable guard.
 *
 * VS Code never calls `deactivate()` when an extension is disabled or
 * uninstalled: the module keeps running until the window shuts down, and the
 * next window starts without it. The webview patch, the host snippet and the
 * workbench stylesheet would then outlive the extension that owns them.
 *
 * The guard is a top-level block appended to the official host bundle — the
 * one place that runs on every window start, whatever the user opens — and it
 * finds this extension gone from the registry, then undoes all three by their
 * own markers before offering a reload. Marker cuts only, so no other
 * patcher's text is touched. The workbench checksum is recomputed with the
 * same hash `workbench/patch.ts` writes; without that, removing the block
 * makes VS Code report a corrupt installation.
 */
export const GUARD_OPEN = "/*cc-stw-guard*/";
export const GUARD_CLOSE = "/*cc-stw-guard-end*/";

/**
 * The guard body, written once as a real function so `tsc` and the test suite
 * check it as code instead of as a hand-balanced string. It is embedded with
 * `toString()` and invoked with the real `vscode` module; everything it uses
 * (`require`, `__dirname`, `setTimeout`) exists in the official host bundle.
 */
function ccStwGuard(vscode: any): void {
  const g = globalThis as any;
  if (g.__ccStwGuard) return;
  g.__ccStwGuard = 1;
  const ext = vscode && vscode.extensions && vscode.extensions.getExtension;
  if (!ext || ext.call(vscode.extensions, "phoebechibi.claude-ui-tweaks")) return;
  setTimeout(() => {
    const fs = require("fs");
    const path = require("path");
    const crypto = require("crypto");
    const logFile = path.join(require("os").tmpdir(), "claude-ui-tweaks-selfheal.log");
    let done = "";
    let count = 0;
    const rewrite = (file: string, marker: string, fn: (s: string) => string): void => {
      try {
        const src = fs.readFileSync(file, "utf8");
        if (src.indexOf(marker) < 0) return;
        const out = fn(src);
        if (out !== src) {
          fs.writeFileSync(file, out);
          count++;
          done += " " + marker;
        }
      } catch {
        /* not ours to fix */
      }
    };
    const cut = (src: string, open: string, close: string): string => {
      const a = src.indexOf(open);
      if (a < 0) return src;
      const b = src.indexOf(close, a + open.length);
      if (b < 0) return src;
      const from = src.charAt(a - 1) === "\n" ? a - 1 : a;
      const end = b + close.length;
      const to = src.charAt(end) === "\n" ? end + 1 : end;
      return src.slice(0, from) + src.slice(to);
    };
    // Markers are spelled by concatenation: a literal copy inside the guard
    // would make the patched file look like it carries two blocks of ours.
    const M = (name: string) => "/" + "*cc-" + name + "*" + "/";
    const cutWebview = (src: string): string => {
      const a = src.indexOf(M("session-tweaks-start"));
      if (a < 0) return src;
      let from = src.lastIndexOf("\n;", a);
      if (from < 0 || a - from > 400) from = src.lastIndexOf("\n", a);
      if (from < 0) from = a;
      const b = src.indexOf(M("session-tweaks-end"), a);
      if (b < 0) return src;
      const end = b + M("session-tweaks-end").length;
      const to = src.charAt(end) === "\n" ? end + 1 : end;
      return src.slice(0, from) + src.slice(to);
    };
    // Every anthropic.claude-code-* install beside this one, not just the
    // build this window runs: an official update leaves the previous version
    // on disk, and a downgrade would start the still-patched copy.
    const dirs = [__dirname];
    try {
      const parent = path.dirname(__dirname);
      for (const name of fs.readdirSync(parent)) {
        if (name.startsWith("anthropic.claude-code-") && name !== path.basename(__dirname)) {
          dirs.push(path.join(parent, name));
        }
      }
    } catch {
      /* parent unreadable: the running build is still restored */
    }
    for (const dir of dirs) {
      rewrite(path.join(dir, "webview", "index.js"), M("session-tweaks-start"), cutWebview);
      rewrite(path.join(dir, "extension.js"), M("stw-host-start"), (src) =>
        cut(src, M("stw-host-start"), M("stw-host-end")));
    }
    try {
      const root = vscode.env && vscode.env.appRoot;
      if (root) {
        const css = path.join(root, "out", "vs", "workbench", "workbench.desktop.main.css");
        const product = path.join(root, "product.json");
        const key = "vs/workbench/workbench.desktop.main.css";
        rewrite(css, M("flat-secondary-border-start"), (src) =>
          cut(src, M("flat-secondary-border-start"), M("flat-secondary-border-end")));
        let raw = fs.readFileSync(product, "utf8");
        const sum = crypto
          .createHash("sha256")
          .update(fs.readFileSync(css))
          .digest("base64")
          .replace(/=+$/, "");
        const at = raw.indexOf(key);
        if (at >= 0) {
          const colon = raw.indexOf(":", at + key.length);
          const q = String.fromCharCode(34);
          const q1 = colon > 0 ? raw.indexOf(q, colon + 1) : -1;
          const q2 = q1 > 0 ? raw.indexOf(q, q1 + 1) : -1;
          if (q2 > q1) {
            raw = raw.slice(0, q1 + 1) + sum + raw.slice(q2);
            fs.writeFileSync(product, raw);
            done += " product.json checksum";
          }
        }
      }
    } catch {
      /* a read-only install restores what it can */
    }
    try {
      fs.appendFileSync(
        logFile,
        new Date().toISOString() +
          " ui-tweaks disabled; restored:" + (done || " nothing") + "\n",
      );
    } catch {
      /* logging is best effort */
    }
    if (count > 0) {
      try {
        void vscode.window
          .showInformationMessage(
            "UI Tweaks is disabled: the original chat has been restored. Reload the window to apply it.",
            "Reload Window",
          )
          .then((pick: string | undefined) => {
            if (pick === "Reload Window") {
              void vscode.commands.executeCommand("workbench.action.reloadWindow");
            }
          });
      } catch {
        /* prompt is a nicety */
      }
    }
  }, 1200);
}

export function guardSnippet(): string {
  // `toString()` of a self-contained function: checked by tsc and executed by
  // the suite, so the embedded text cannot drift from anything importable.
  return GUARD_OPEN + "(" + ccStwGuard.toString() + ')(require("vscode"));' + GUARD_CLOSE;
}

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
  return (
    src.includes(HOST_OPEN) ||
    src.includes(HOST_CLOSE) ||
    src.includes(GUARD_OPEN) ||
    src.includes(GUARD_CLOSE)
  );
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
  // The guard is a separate top-level block appended at end of file, so it is
  // cut by its own markers — with the "\n;" separator it was appended with.
  for (;;) {
    const at = out.indexOf(GUARD_OPEN);
    if (at < 0) break;
    const end = out.indexOf(GUARD_CLOSE, at + GUARD_OPEN.length);
    if (end < 0) break;
    const from = out.lastIndexOf("\n;", at);
    const to = end + GUARD_CLOSE.length;
    out = (from >= 0 && from > at - 6 ? out.slice(0, from) : out.slice(0, at)) + out.slice(to);
  }
  // A close marker without its open (a hand-edited install) is still ours.
  return out.split(HOST_CLOSE).join("").split(GUARD_CLOSE).join("");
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
  // The guard is a separate top-level statement after our method-body block;
  // both are written with the same "\n;" separator the strip takes back, so
  // stripHost(patched) === original byte for byte.
  const wanted = hostSnippet() + "\n;" + guardSnippet();
  if (src.includes(wanted)) return { status: "current", text: src };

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
    text: base.slice(0, body) + wanted + base.slice(body),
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
