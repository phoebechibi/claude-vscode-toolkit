/*
 * Chat Polish level 2 — typography + real syntax highlighting.
 *
 * Bundled (esbuild IIFE) with highlight.js core (BSD-3-Clause) plus a curated
 * language set; see media/third-party-licenses.txt for the license text.
 *
 * Runtime contract: this file is appended verbatim to the official webview's
 * index.js, so it must stay a self-contained IIFE with no module imports left
 * (esbuild inlines everything). It must not throw on unknown DOM shapes.
 */

import hljs from "highlight.js/lib/core";
import typescript from "highlight.js/lib/languages/typescript";
import javascript from "highlight.js/lib/languages/javascript";
import python from "highlight.js/lib/languages/python";
import json from "highlight.js/lib/languages/json";
import bash from "highlight.js/lib/languages/bash";
import xml from "highlight.js/lib/languages/xml";
import css from "highlight.js/lib/languages/css";
import markdown from "highlight.js/lib/languages/markdown";
import sql from "highlight.js/lib/languages/sql";
import yaml from "highlight.js/lib/languages/yaml";
import go from "highlight.js/lib/languages/go";
import rust from "highlight.js/lib/languages/rust";
import java from "highlight.js/lib/languages/java";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import ruby from "highlight.js/lib/languages/ruby";
import php from "highlight.js/lib/languages/php";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import ini from "highlight.js/lib/languages/ini";
import toml from "highlight.js/lib/languages/ini"; // highlight.js has no TOML grammar; INI is the closest neutral fallback
import diff from "highlight.js/lib/languages/diff";
import plaintext from "highlight.js/lib/languages/plaintext";
import kotlin from "highlight.js/lib/languages/kotlin";
import swift from "highlight.js/lib/languages/swift";
import powershell from "highlight.js/lib/languages/powershell";

hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("python", python);
hljs.registerLanguage("json", json);
hljs.registerLanguage("bash", bash);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("css", css);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("yaml", yaml);
hljs.registerLanguage("go", go);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("java", java);
hljs.registerLanguage("c", c);
hljs.registerLanguage("cpp", cpp);
hljs.registerLanguage("csharp", csharp);
hljs.registerLanguage("ruby", ruby);
hljs.registerLanguage("php", php);
hljs.registerLanguage("dockerfile", dockerfile);
hljs.registerLanguage("ini", ini);
hljs.registerLanguage("toml", toml);
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("plaintext", plaintext);
hljs.registerLanguage("kotlin", kotlin);
hljs.registerLanguage("swift", swift);
hljs.registerLanguage("powershell", powershell);

hljs.registerAliases(
  ["ts", "tsx", "mts", "cts"],
  { languageName: "typescript" },
);
hljs.registerAliases(
  ["js", "jsx", "mjs", "cjs", "node"],
  { languageName: "javascript" },
);
hljs.registerAliases(["sh", "shell", "zsh", "fish"], { languageName: "bash" });
hljs.registerAliases(["py", "python3"], { languageName: "python" });
hljs.registerAliases(["yml"], { languageName: "yaml" });
hljs.registerAliases(["html", "htm", "vue", "svelte", "svg", "xhtml"], {
  languageName: "xml",
});
hljs.registerAliases(["md", "mdx"], { languageName: "markdown" });
hljs.registerAliases(["cs"], { languageName: "csharp" });
hljs.registerAliases(["c++", "cc", "cxx", "hpp"], { languageName: "cpp" });
hljs.registerAliases(["rb", "erb"], { languageName: "ruby" });
hljs.registerAliases(["ps1", "pwsh"], { languageName: "powershell" });
hljs.registerAliases(["docker"], { languageName: "dockerfile" });
hljs.registerAliases(["text", "txt", "conf"], { languageName: "plaintext" });
hljs.registerAliases(["jsonc"], { languageName: "json" });

declare global {
  interface Window {
    __ccChatPolish?: boolean;
    /** 1 = install only the rail marks (Chat Polish setting is off). */
    __ccCfMarksOnly?: number;
  }
}

const SCOPE = '[data-testid="assistant-message"] .cc-md';

// Design notes: numbers stay close to the official 13px base so the narrow
// side panel does not balloon; colors prefer VS Code's own injected theme
// vars and fall back to the Light/Dark+ palette per body class, so custom
// themes adapt and default themes still look native.
const CSS = `
.cc-md{--cc-body:calc(var(--vscode-chat-font-size,13px) + 1px);font-size:var(--cc-body);line-height:1.6;max-width:min(100%,820px)}
.cc-md.cc-md-think{--cc-body:var(--vscode-chat-font-size,13px)}
.cc-md>*:first-child{margin-top:0}
.cc-md>*:last-child{margin-bottom:0}
.cc-md p{margin:.4em 0 .5em}
.cc-md :is(h1,h2,h3,h4,h5,h6){font-weight:600;line-height:1.4}
.cc-md h1{font-size:1.28em;margin:.7em 0 .35em}
.cc-md h2{font-size:1.14em;margin:.7em 0 .35em}
.cc-md h3{font-size:1.05em;margin:.6em 0 .3em}
.cc-md :is(h4,h5,h6){font-size:1em;margin:.55em 0 .25em}
${SCOPE} ul{padding-inline-start:1.35em}
${SCOPE} ol{padding-inline-start:max(1.25rem,3ch)}
.cc-md ol:has(>li:nth-child(10)){padding-inline-start:max(1.25rem,4ch)}
.cc-md ol:has(>li:nth-child(100)){padding-inline-start:max(1.25rem,5ch)}
.cc-md li{margin:.12em 0}
.cc-md li::marker{color:var(--app-secondary-foreground)}
.cc-md li:has(>input[type=checkbox]){list-style:none;padding-inline-start:0}
.cc-md blockquote{margin:.55em 0;padding:1px 0 1px 11px;border-left:3px solid var(--app-widget-border);color:var(--app-secondary-foreground)}
.cc-md blockquote code{color:inherit}
.cc-md hr{border:0;border-top:1px solid var(--app-widget-border);margin:.9em 0}
.cc-md a{text-underline-offset:2px}
${SCOPE} [class*="codeBlockWrapper_"]{margin:9px 0}
${SCOPE} [class*="codeBlockWrapper_"] pre{box-sizing:border-box;padding:11px 14px;border:1px solid var(--app-widget-border);border-radius:6px;line-height:1.55;tab-size:4}
${SCOPE} [class*="codeBlockWrapper_"].cc-codelabelled{position:relative}
${SCOPE} [class*="codeBlockWrapper_"].cc-codelabelled pre{padding-top:26px}
${SCOPE} [class*="codeBlockWrapper_"] pre code{font-size:var(--app-monospace-font-size-small);line-height:1.55}
${SCOPE} [class*="codeBlockWrapper_"] pre::-webkit-scrollbar{height:6px}
${SCOPE} [class*="codeBlockWrapper_"] pre::-webkit-scrollbar-thumb{background:var(--app-widget-border);border-radius:9999px}
.cc-codelabel{position:absolute;top:5px;left:11px;font-family:var(--app-monospace-font-family);font-size:10.5px;line-height:1;color:var(--app-secondary-foreground);opacity:.75;pointer-events:none;user-select:none}
.cc-codelabel.cc-foldable{display:inline-flex;align-items:center;gap:5px;padding:2px 3px;margin:-2px -3px;border-radius:4px;
opacity:.85;pointer-events:auto;cursor:pointer}
.cc-codelabel.cc-foldable:hover{opacity:1;background:var(--app-input-background,rgba(128,128,128,.12))}
.cc-codelabel.cc-foldable:focus-visible{outline:1px solid var(--vscode-focusBorder,#4daafc);outline-offset:1px}
.cc-codelabel.cc-foldable::after{content:"";width:0;height:0;border-left:3.5px solid transparent;border-right:3.5px solid transparent;
border-top:4px solid currentColor;transition:transform .13s ease}
.cc-codelabel.cc-foldable[aria-expanded="true"]::after{transform:rotate(180deg)}
${SCOPE} [class*="codeBlockWrapper_"].cc-foldable.cc-folded pre{max-height:calc(1.55em * 12 + 23px);overflow-y:hidden}
${SCOPE} [class*="codeBlockWrapper_"].cc-folded::after{content:"";position:absolute;left:1px;right:1px;bottom:1px;height:34px;
pointer-events:none;border-radius:0 0 6px 6px;
background:linear-gradient(to bottom,transparent,var(--app-background,var(--vscode-editor-background,#1f1f1f)))}
${SCOPE} table{display:block;max-width:100%;overflow-x:auto;border-collapse:collapse;border:1px solid var(--app-widget-border);border-radius:4px;font-size:calc(var(--cc-body) - 1px);margin:.6em 0}
${SCOPE} th,${SCOPE} td{padding:4px 9px;border:1px solid var(--app-widget-border)}
.cc-md th{font-weight:600;text-align:left}
${SCOPE} table code{font-size:12px;white-space:nowrap;overflow-wrap:normal;word-break:normal}
${SCOPE} table::-webkit-scrollbar{height:6px}
${SCOPE} table::-webkit-scrollbar-thumb{background:var(--app-widget-border);border-radius:9999px}
.vscode-dark .cc-md .hljs,.vscode-high-contrast .cc-md .hljs{
 --cc-hl-kw:var(--vscode-symbolIcon-keywordForeground,var(--vscode-terminal-ansiBlue,#569cd6));
 --cc-hl-str:var(--vscode-symbolIcon-stringForeground,#ce9178);
 --cc-hl-num:var(--vscode-symbolIcon-numberForeground,#b5cea8);
 --cc-hl-fn:var(--vscode-symbolIcon-functionForeground,#dcdcaa);
 --cc-hl-type:var(--vscode-symbolIcon-classForeground,var(--vscode-terminal-ansiCyan,#4ec9b0));
 --cc-hl-var:#9cdcfe;
 --cc-hl-comment:var(--vscode-terminal-ansiBrightBlack,#6a9955);
 --cc-hl-add:rgba(0,160,80,.18);
 --cc-hl-del:rgba(250,80,80,.18)}
.vscode-light .cc-md .hljs{
 --cc-hl-kw:var(--vscode-symbolIcon-keywordForeground,var(--vscode-terminal-ansiBlue,#0000ff));
 --cc-hl-str:var(--vscode-symbolIcon-stringForeground,#a31515);
 --cc-hl-num:var(--vscode-symbolIcon-numberForeground,#098658);
 --cc-hl-fn:var(--vscode-symbolIcon-functionForeground,#795e26);
 --cc-hl-type:var(--vscode-symbolIcon-classForeground,var(--vscode-terminal-ansiCyan,#267f99));
 --cc-hl-var:#001080;
 --cc-hl-comment:var(--vscode-terminal-ansiBrightBlack,#008000);
 --cc-hl-add:rgba(0,128,0,.1);
 --cc-hl-del:rgba(180,0,0,.1)}
.cc-md .hljs-comment,.cc-md .hljs-quote{color:var(--cc-hl-comment);font-style:italic}
.cc-md .hljs-keyword,.cc-md .hljs-selector-tag,.cc-md .hljs-doctag,.cc-md .hljs-name{color:var(--cc-hl-kw)}
.cc-md .hljs-string,.cc-md .hljs-regexp,.cc-md .hljs-char{color:var(--cc-hl-str)}
.cc-md .hljs-number,.cc-md .hljs-literal,.cc-md .hljs-symbol,.cc-md .hljs-bullet{color:var(--cc-hl-num)}
.cc-md .hljs-title,.cc-md .hljs-section{color:var(--cc-hl-fn)}
.cc-md .hljs-title.class_,.cc-md .hljs-type,.cc-md .hljs-built_in,.cc-md .hljs-class .hljs-title{color:var(--cc-hl-type)}
.cc-md .hljs-attr,.cc-md .hljs-attribute,.cc-md .hljs-variable,.cc-md .hljs-template-variable,.cc-md .hljs-property,.cc-md .hljs-params{color:var(--cc-hl-var)}
.cc-md .hljs-meta{color:var(--app-secondary-foreground)}
.cc-md .hljs-addition{background:var(--cc-hl-add);border-radius:2px}
.cc-md .hljs-deletion{background:var(--cc-hl-del);border-radius:2px}
.cc-md .hljs-emphasis{font-style:italic}
.cc-md .hljs-strong{font-weight:700}
.vscode-high-contrast .cc-md code [class^="hljs-"]{color:inherit!important;background:0 0!important}
`;

// ---- transcript rail marks: a glyph instead of a coloured dot -------------
//
// Every row of the transcript draws a 7px dot in its left gutter and tints it
// by state: green for a finished turn, red for a failure, amber for a warning
// and a blinking dot while running. The hue is the only carrier of that
// meaning, so a reader who cannot separate the green from the red loses it.
//
// The mark is replaced by a glyph in the same slot. The base rule is anchored
// on the row class that every transcript row shares; the state rules are
// anchored on the semantic class *prefix* (`dotSuccess_`, …) rather than on
// the full hashed name, so a hash change does not silently drop them.
//
// `content` is what makes the swap safe to layer on top of the official CSS:
// where the official dot paints a background, we draw a character instead and
// clear the background, so a theme that overrides the colours cannot bring the
// dot back on top of the glyph.
const MARK_CSS = `
/* Rows far from the viewport keep their box but skip style, layout and paint.
   A restored conversation and an expanded fold both mount hundreds of rows at
   once; without this the first layout of every one of them blocked the click
   that asked for it. The intrinsic size is only a placeholder for a row that
   has never been rendered — once it has, the browser remembers its height.
   Prompt rows are deliberately excluded: their message-actions button hangs
   outside the bubble's top-right corner, and content-visibility's paint
   containment clips it in half (the visible half stops taking clicks). The
   tool rows this was measured for are the expensive ones anyway. */
[class*="timelineMessage_"]{
  content-visibility:auto;
  contain-intrinsic-size:auto 72px;
}
/* The dot and the hover chevron live on this pseudo-element. Zeroing it is
   what removes the official dot in BOTH looks — the mark glyph takes its
   place, and a row the script cannot classify stays mark-less, as documented.
   Only the mark's own position differs per look (see the rules below).
   The border and the shadow have to go too, not just the size: the new look
   draws a hollow 1.5px ring for rows whose result was cut short, and a 2.5px
   glow under the working dot, and both paint around a zero-sized box. With
   the size alone reset they lingered as a 3px ring and a 5px halo in the dot
   column. */
[class*="timelineMessage_"]:before{
  content:"";
  width:0;height:0;
  border:0!important;
  box-shadow:none!important;
  background-color:transparent;
}
[class*="timelineMessage_"] .cc-mark{
  position:absolute;z-index:1;
  left:6px;
  top:calc(var(--message-padding-top,8px) + 4px);
  width:13px;height:13px;
  /* The host fold rows size their own icon with an svg rule that sets
     height:1em and margin-left:.2em. The height is outranked here, but a
     margin nobody resets shifts the absolutely positioned box right by
     .2em — the failed fold row's error glyph sat ~3px off the rest of the
     gutter. */
  margin:0;
  color:var(--app-secondary-foreground,var(--vscode-descriptionForeground,#8b949e));
}
/* The new look moved the row's geometry: the row pads 20px and the official
   dot sits at left:3px, centred on --dot-middle (message padding + half a
   line). The 13px glyph goes on the dot's centre column — 3px is the dot's
   left edge, so its centre is 3 + 3.5 = 6.5 and the glyph starts at 0 — and
   rides the same line the dot does, so a mark and a dot on neighbouring rows
   read as one column. The chevron rules below share this shift.
   The indent inside an open group comes from the host's own --dot-shift,
   which is set only on modules that actually indent their rows (and is 0
   everywhere else). Following it means the glyph lands exactly where the
   host put the dot — a hard-coded 16px used to move every tool row inside
   a group onto its own label. */
body[data-look="new"] [class*="timelineMessage_"]{
  /* The row owns the gutter column: the glyph and the hover chevron are
     absolutely placed in row coordinates, and the measured line offset is
     written against this box. Without this the nearest positioned ancestor
     won the containing block and the glyph drifted with the lane. */
  position:relative;
}
body[data-look="new"] [class*="timelineMessage_"] .cc-mark{
  left:var(--dot-shift,0px);
  top:calc(var(--message-padding-top,8px) + .5lh - 6.5px);
}
/* The new look's connecting rail (:after gradient at left:6px) is kept: it is
   what makes a run of steps read as one group. It is drawn well left of the
   glyph column, behind the dots, so the two never collide. */
/* Every new-look row draws its connector in the dot's own column. The step
   module's gradient rail already sits at 6px, but fold rows (aL1B9w) keep the
   old look's solid line at 12px — so their glyph, centred at 6.5px plus the
   host's indent, sat beside the line instead of on it, and a nested group's
   16px --dot-shift moved the glyph while the line stayed put. Measured with
   the real newLook.css: top-level fold glyph centre 6.5 vs line 12, nested
   22.5 vs 12. The rule follows the host's own indent, so the line runs
   through the glyph in every row for both looks (the old look's 12px column
   is its dot centre and is left untouched). */
body[data-look="new"] [class*="timelineMessage_"]:after{
  left:calc(6px + var(--dot-shift,0px));
}
.cc-mark-err{color:var(--app-error-foreground,var(--vscode-errorForeground,#c74e39))!important}
.cc-mark-warn{color:var(--vscode-editorWarning-foreground,var(--vscode-charts-yellow,#e1c08d))!important}
.cc-mark-run{color:var(--vscode-progressBar-background,var(--app-accent-color,#3b82f6))!important;animation:cc-mark-spin 1s linear infinite}
@keyframes cc-mark-spin{to{transform:rotate(360deg)}}
/* The gutter chevron belongs to the tool row the host has no icon for. The
   two host fold rows (the "Explored N" group header, the N-tool-call focus
   row) draw their own chevron, and it is the one that knows the open state:
   chevron-right collapsed, chevron-down expanded. Drawing ours on top of it
   put two arrows on the row on hover, so those rows are excluded here and
   keep only the host chevron. A square box keeps the glyph centred on the
   mark's line, and keeps the open-state rotation in place: a bare text box
   slid off the gutter when rotated. */
[class*="timelineMessage_"][data-cc-tool]:not([data-testid="focus-fold-row"]):not([class*="collapsibleToolCallsHeader_"]):hover:before,
[class*="timelineMessage_"][data-cc-tool]:not([data-testid="focus-fold-row"]):not([class*="collapsibleToolCallsHeader_"]):focus-within:before{
  content:"\u203A";
  position:absolute;
  color:var(--app-primary-foreground,var(--vscode-foreground));
  font-size:12px;
  line-height:12px;
  width:12px;height:12px;
  text-align:center;
  left:6px;
  top:var(--cc-mark-top,calc(var(--message-padding-top,8px) + 3px));
  /* The official status dot is painted by these same rows' ::before rules,
     and its colour rule outranks the reset above; the glyph's box must not
     inherit the dot's green/red fill now that it has a size. */
  background-color:transparent!important;
  border-radius:0;
}
/* The tool row's own fold (data-ccf-tool, set by the card layer): once the
   body is open the gutter chevron turns to point down. */
[class*="timelineMessage_"][data-cc-tool]:not([data-testid="focus-fold-row"]):not([class*="collapsibleToolCallsHeader_"]):has([data-ccf-tool="1"]):hover:before,
[class*="timelineMessage_"][data-cc-tool]:not([data-testid="focus-fold-row"]):not([class*="collapsibleToolCallsHeader_"]):has([data-ccf-tool="1"]):focus-within:before{
  transform:rotate(90deg);
}
/* The same column shift as the mark above, applied to the hover chevron. The
   line offset comes from --cc-mark-top, which flushLines() measures from the
   row's own text line in both looks. */
body[data-look="new"] [class*="timelineMessage_"][data-cc-tool]:hover:before,
body[data-look="new"] [class*="timelineMessage_"][data-cc-tool]:focus-within:before{
  left:var(--dot-shift,0px);
  top:calc(var(--message-padding-top,8px) + .5lh - 6px);
}
/* Only the rows whose arrow lives in this column drop their mark. A thinking
   row keeps its glyph on hover: the host already draws the state chevron next
   to "Thought for …", and the gutter had no arrow of its own to put in the
   mark's place, so hiding it just blanked the rail.
   The glyph is hidden with visibility, not display: in the old look a fold
   row is a flex line and the mark is in flow, so removing its box would take
   the 13px slot with it and shift the label — the whole line jumped under the
   pointer. Hidden, the box stays and the host's chevron, placed in the same
   column, shows on top of it. In the new look the mark is absolute and out of
   flow, so either would do; visibility keeps one rule for both looks. */
[class*="timelineMessage_"][data-cc-tool]:hover .cc-mark,
[class*="timelineMessage_"][data-cc-tool]:focus-within .cc-mark,
[class*="timelineMessage_"][data-testid="focus-fold-row"]:hover .cc-mark,
[class*="timelineMessage_"][data-testid="focus-fold-row"]:focus-within .cc-mark,
[class*="timelineMessage_"][class*="collapsibleToolCallsHeader_"]:hover .cc-mark,
[class*="timelineMessage_"][class*="collapsibleToolCallsHeader_"]:focus-within .cc-mark{visibility:hidden}
/* The host's fold rows already draw the state chevron and swap the icon when
   the fold opens. That icon moves into the gutter slot and takes the family
   mark's place on hover: the row keeps one arrow, in the same column as the
   mark, and the arrow is always right (the host owns the state). */
/* Old look: fold rows paint the family glyph in flow. The row is a flex line
   that centres its children, so an in-flow mark rides the label's own line
   with no measurement at all. Absolute placement depended on a measured
   offset; when that offset was stale, clipped, or the row had not been
   measured yet, the glyph sat outside the row and its paint containment made
   it invisible — the icons vanishing on restored group rows. The margins land
   the icon in the gutter (6px) without moving the label: 13px wide − 24px
   left + 11px right = 0. */
[data-testid="focus-fold-row"] > .cc-mark,
[class*="collapsibleToolCallsHeader_"] > .cc-mark{
  position:static;
  order:-1;
  flex:0 0 13px;
  align-self:center;
  width:13px;height:13px;
  margin:0 11px 0 -24px;
}
/* New look: keep the glyph in flow. The row is a plain block here, but the
   reasoning above holds in both layouts — an in-flow glyph is laid out by the
   row itself, so content-visibility's paint containment cannot lose it. Every
   absolute variant tried in this look (measured offset, fixed dot slot)
   vanished in the real view on restored group rows.
   The host pads fold rows as 20px + --dot-shift, so the row gets exactly that
   (nested groups and labelled fold rows land on 36px like the host puts them),
   and the glyph's -20px left margin cancels the base pad only: the glyph sits
   at --dot-shift, the label keeps the full pad, and the 7px right margin gives
   the label back the width the 13px glyph took. 13 − 20 + 7 = 0. */
body[data-look="new"] [data-testid="focus-fold-row"],
body[data-look="new"] [class*="collapsibleToolCallsHeader_"]{
  padding-left:calc(20px + var(--dot-shift,0px));
}
body[data-look="new"] [data-testid="focus-fold-row"] > .cc-mark,
body[data-look="new"] [class*="collapsibleToolCallsHeader_"] > .cc-mark{
  position:static;
  order:-1;
  flex:0 0 13px;
  align-self:center;
  vertical-align:middle;
  width:13px;height:13px;
  margin:0 7px 0 -20px;
}
/* A group that did work carries [data-words] on its fold row, and the host
   sizes the row's svg with
   .focusFoldRow_x[role][data-words]>svg{margin-inline-start:calc(-1px - var(--app-icon-small))}
   — -13px, at specificity (0,4,1), which outranks the rule above and pulled
   every working group's glyph 7px right of the rail (live probe: mark centre
   13.5 against the line at 6). The booster repeats the host's own condition
   and wins on one more class. */
body[data-look="new"] [data-testid="focus-fold-row"][role][data-words] > .cc-mark,
body[data-look="new"] [class*="focusFoldRow_"][role][data-words] > .cc-mark,
body[data-look="new"] [class*="collapsibleToolCallsHeader_"][role][data-words] > .cc-mark{
  margin:0 7px 0 -20px;
}
[data-testid="focus-fold-row"] > svg:not(.cc-mark),
[class*="collapsibleToolCallsHeader_"] > svg:not(.cc-mark){
  position:absolute;
  left:6px;
  top:var(--cc-mark-top,5px);
  width:13px;height:13px;
  margin:0;
  opacity:0;
}
/* On hover the host chevron takes the mark's slot in the same column: at the
   dot (left 0, plus the host's own indent). Left at the old lane's 6px, the
   arrow appeared a few pixels to the right of the icon it replaced, and the
   row read as jumping under the pointer. */
body[data-look="new"] [data-testid="focus-fold-row"] > svg:not(.cc-mark),
body[data-look="new"] [class*="collapsibleToolCallsHeader_"] > svg:not(.cc-mark){
  left:var(--dot-shift,0px);
}
[data-testid="focus-fold-row"]:hover > svg:not(.cc-mark),
[data-testid="focus-fold-row"]:focus-within > svg:not(.cc-mark),
[class*="collapsibleToolCallsHeader_"]:hover > svg:not(.cc-mark),
[class*="collapsibleToolCallsHeader_"]:focus-within > svg:not(.cc-mark){
  opacity:1;
}
/* New look: the group glyph never steps aside. The swap above assumes the
   host chevron surfaces in the same slot on hover, but in this look it never
   painted — the row hid its mark and the gutter went empty under the pointer.
   The new-look group keeps one mark, always in place; the host chevron stays
   out of the way (its open state is already visible from the rows below). */
body[data-look="new"] [data-testid="focus-fold-row"]:hover > .cc-mark,
body[data-look="new"] [data-testid="focus-fold-row"]:focus-within > .cc-mark,
body[data-look="new"] [class*="collapsibleToolCallsHeader_"]:hover > .cc-mark,
body[data-look="new"] [class*="collapsibleToolCallsHeader_"]:focus-within > .cc-mark{
  visibility:visible;
}
body[data-look="new"] [data-testid="focus-fold-row"] > svg:not(.cc-mark),
body[data-look="new"] [class*="collapsibleToolCallsHeader_"] > svg:not(.cc-mark){
  display:none;
}
`;

const STYLE_ID = "cc-chat-polish-style";
const MARK_STYLE_ID = "cc-chat-mark-style";
const BLOCK_TAGS = {
  P: 1,
  PRE: 1,
  UL: 1,
  OL: 1,
  TABLE: 1,
  BLOCKQUOTE: 1,
  HR: 1,
  H1: 1,
  H2: 1,
  H3: 1,
  H4: 1,
  H5: 1,
  H6: 1,
} as const;
const SPECIAL_DIV = /(?:^|\s)(codeBlockWrapper_[\w-]+|katex-display(?:_[\w-]+)?)(?:\s|$)/;
const ROOT_CLASS = /(?:^|\s)root_[\w-]+(?:\s|$)/;
const LANG_CLASS = /(?:^|\s)language-([\w#+-]+)(?:\s|$)/;
const MAX_HIGHLIGHT = 50_000;

// ---- work scheduling and line measurement ---------------------------------
//
// The observer used to wake a full-document pass for every batch of mutations.
// That pass measured every tool row and re-dressed every fold header, so a
// long transcript paid the whole transcript's layout cost on every streamed
// token — and expanding a collapsed group, which mounts dozens of rows at
// once, blocked the first paint for seconds. Work is now scoped to the nodes
// the mutations touched, and row measurements are batched: every rect read
// happens against one clean layout, then every write follows.

let rafPending = false;
let fullPending = false;
let dirtyScopes: Element[] = [];
let dirtySet: Set<Element> | null = null;
const SCOPE_CAP = 400;
let observer: MutationObserver | null = null;
// Set by resize and by the font load: those move the text line without a
// mutation, so the next full pass re-reads every mark.
let remeasureDue = false;

type LineJob = { row: HTMLElement; mark: SVGSVGElement | null };
const lineJobs: LineJob[] = [];
// Rows handed to the viewport observer and not measured yet.
let lineQueued = new WeakSet<HTMLElement>();
let lineObserver: IntersectionObserver | null = null;
let lineObserverOff = false;
let lineFramePending = false;
// How far outside the viewport a row is still measured ahead of scrolling.
// Rows deeper than this keep the CSS fallback offset until they come near.
const LINE_MARGIN = "160px 0px 160px 0px";

// Marks-only mode (Chat Polish off) still runs the scheduler, the marks and
// the fold sentences; it only skips typography, highlighting and root tagging.
let deep = true;

// Highlighting is the one pass that can cost tens of milliseconds per block.
// Mounting an expanded group can add dozens of them at once, so the work is
// queued and spent against a per-frame budget: the rows and their labels
// paint in the first frame and the colours fill in over the next few.
const codeQueue: HTMLElement[] = [];
let codeQueued: WeakSet<Element> | null = null;
const CODE_BUDGET = 10;

function nowMs(): number {
  return typeof performance !== "undefined" && performance.now
    ? performance.now()
    : Date.now();
}

function injectStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const el = document.createElement("style");
  el.id = STYLE_ID;
  el.textContent = CSS;
  (document.head || document.documentElement).appendChild(el);
}

// A tool row's mark says *what* ran, not only whether it finished. The tool
// name exists only as text in the host's markup, so `tagToolRows` writes a
// `data-cc-tool` attribute onto each row (and `data-cc-row` — "think" for a
// thinking row, "say" for a prose row — onto the rows with no tool name) and
// the attribute rules in MARK_CSS draw the matching glyph.
//
// Precedence in MARK_CSS, by specificity then sheet order: failure, warning
// and running win over everything — a failed row must say so before it says
// what ran; hover/focus comes next, turning an expandable row's glyph into
// the `›` affordance; then the family glyphs; and a bare success checkmark
// only for green rows the script could not classify. The base rule removes
// the official dot outright, so an unclassified plain row simply has no mark.
//
// Anchored on classes the host gives every tool header and thinking block. A
// missing or renamed class means no attribute and no mark — the same
// detect-and-degrade contract as the rest of this extension.
const TOOL_NAME_SELECTOR = '[class*="toolNameText_"]';
const TOOL_KIND: Array<[RegExp, string]> = [
  [/^(Bash|PowerShell|BashOutput|KillShell)$/i, "bash"],
  [/^Read$/i, "read"],
  [/^(Write|NotebookEdit)$/i, "write"],
  [/^(Edit|MultiEdit|StrReplace|ApplyPatch)$/i, "edit"],
  [/^(Glob|Grep|ToolSearch|Search)$/i, "search"],
  [/^(Agent|Task|Workflow)$/i, "agent"],
  [/^(TodoWrite|TaskCreate|TaskUpdate|TaskList|TaskGet)$/i, "todo"],
  [/^(WebSearch|WebFetch)$/i, "web"],
  [/^Skill$/i, "skill"],
  [/^mcp__/i, "mcp"],
];

function toolKind(name: string): string | null {
  const n = name.trim();
  if (!n) return null;
  for (let i = 0; i < TOOL_KIND.length; i++) {
    if (TOOL_KIND[i][0].test(n)) return TOOL_KIND[i][1];
  }
  return null;
}

// A Skill row prints the *skill's* name ("code-review") and " skill" beside
// it, and an MCP row prints a humanised server + "[tool]" — neither text
// matches the tool's real name ("Skill", "mcp__server__tool"). The raw name
// lives on the row's React fiber (`props.content.name`), the same private
// API the fold summary already reads; it is consulted only when the printed
// text names no family, so the common rows cost nothing extra.
function fiberToolName(row: HTMLElement): string | null {
  try {
    const key = Object.keys(row).find((k) => k.indexOf("__reactFiber$") === 0);
    if (!key) return null;
    let fiber = (row as unknown as Record<string, unknown>)[key] as
      | { memoizedProps?: Record<string, unknown>; return?: unknown }
      | null;
    for (let hops = 0; fiber && hops < 6; hops++, fiber = fiber.return as typeof fiber) {
      const props = fiber.memoizedProps;
      if (!props || typeof props !== "object") continue;
      const c = props.content as { type?: string; name?: string } | undefined;
      if (c && c.type === "tool_use" && typeof c.name === "string") return c.name;
      const t = props.toolUse as { name?: string } | undefined;
      if (t && typeof t.name === "string") return t.name;
      const n = props.name as unknown;
      if (typeof n === "string" && n) return n;
    }
  } catch {
    /* private API: text matching is the contract */
  }
  return null;
}

const TIMELINE_ROW = '[class*="timelineMessage_"]';
const THINK_ROW_SELECTOR = '[class*="thinkingToggle_"],[class*="thinkingSummary_"]';
const FOLD_ROW_SELECTOR =
  '[data-testid="focus-fold-row"],[class*="collapsibleToolCallsHeader_"]';
const MESSAGE_SELECTOR = '[data-testid="assistant-message"]';

function collect(scope: ParentNode, selector: string): Element[] {
  try {
    return Array.prototype.slice.call(
      scope.querySelectorAll(selector),
    ) as Element[];
  } catch {
    return [];
  }
}

function isElementNode(scope: ParentNode): boolean {
  return typeof (scope as Element).tagName === "string";
}

function matchesSel(el: Element, selector: string): boolean {
  const node = el as Element & {
    matches?: (s: string) => boolean;
    closest?: (s: string) => Element | null;
  };
  if (typeof node.matches === "function") return node.matches(selector);
  return typeof node.closest === "function" && node.closest(selector) === el;
}

// The smallest ancestor the passes can handle for a node a mutation touched.
// A node inside an assistant message rescans that message — the unit the host
// re-renders anyway — so one streamed token never wakes the whole transcript.
function scopeOf(el: Element): Element {
  const node = el as Element & { closest?: (s: string) => Element | null };
  if (typeof node.closest !== "function") return el;
  const msg = node.closest(MESSAGE_SELECTOR);
  if (msg) return msg;
  const row = node.closest(TIMELINE_ROW);
  if (row) return row;
  return el;
}

function tagToolRows(scope: ParentNode): void {
  const names = collect(scope, TOOL_NAME_SELECTOR);
  for (let i = 0; i < names.length; i++) {
    const node = names[i] as HTMLElement;
    // The mark paints on the row, so tag the nearest ancestor that owns the
    // rail's ::before rather than the name span itself.
    const row = node.closest(TIMELINE_ROW) as HTMLElement | null;
    if (!row || !row.dataset) continue;
    if (row.dataset.ccTool) {
      // Already tagged. React can flip the state class in place, so the glyph
      // follows — but its line was measured once and has not moved.
      refreshMark(row);
      continue;
    }
    const kind =
      toolKind(node.textContent || "") ||
      toolKind(fiberToolName(node) || "") ||
      toolKind(fiberToolName(row) || "");
    if (!kind) continue;
    row.dataset.ccTool = kind;
    markRow(row);
  }
  // Thinking rows: the host marks them with a toggle/summary class, not a
  // tool name, so they get their own attribute and the ✻ glyph.
  const thinks = collect(scope, THINK_ROW_SELECTOR);
  for (let i = 0; i < thinks.length; i++) {
    const row = thinks[i].closest(TIMELINE_ROW) as HTMLElement | null;
    if (!row || !row.dataset) continue;
    if (row.dataset.ccRow === "think") {
      refreshMark(row);
      continue;
    }
    row.dataset.ccRow = "think";
    if (row.dataset.ccTool) refreshMark(row);
    else markRow(row);
  }
  // Prose rows: an assistant message that is only text — a narration line in
  // the new look, a plain reply in the old one — has no tool name and no
  // thinking block to classify it. Give it the speech-bubble glyph instead of
  // leaving the gutter empty. New-look reply rows carry [data-says] and have
  // no gutter of their own (the host hides the dot and the rail and pulls the
  // text left), so a glyph there would sit on the text: those stay bare.
  const msgs = collect(scope, MESSAGE_SELECTOR);
  if (isElementNode(scope) && matchesSel(scope as Element, MESSAGE_SELECTOR)) {
    msgs.unshift(scope as unknown as Element);
  }
  for (let i = 0; i < msgs.length; i++) {
    const row = msgs[i] as HTMLElement;
    if (!row.dataset) continue;
    if (row.dataset.ccTool || row.dataset.ccRow) continue;
    if (row.getAttribute("data-says") !== null) continue;
    if (!matchesSel(row, TIMELINE_ROW)) continue;
    if (
      row.querySelector(
        TOOL_NAME_SELECTOR + "," + THINK_ROW_SELECTOR + "," +
          FOLD_ROW_SELECTOR + "," + MESSAGE_SELECTOR,
      )
    ) continue;
    let prose = false;
    const spans = row.querySelectorAll("span[class]");
    for (let s = 0; s < spans.length && !prose; s++) {
      const span = spans[s];
      if (ROOT_CLASS.test(span.className || "") && (span.textContent || "").trim()) {
        prose = true;
      }
    }
    if (!prose) continue;
    row.dataset.ccRow = "say";
    markRow(row);
  }
  // Fold rows: the counted sentence. Two host variants share the treatment —
  // the focus fold row (data-testid) and the collapsed "Explored" header.
  // The collapsed header's fold list lives on an ancestor and is indexed by
  // the row's position among all headers, so the index stays document-wide
  // even when this pass is scoped to one subtree.
  const headers = collect(scope, FOLD_ROW_SELECTOR);
  if (isElementNode(scope) && matchesSel(scope as Element, FOLD_ROW_SELECTOR)) {
    headers.unshift(scope as unknown as Element);
  }
  if (!headers.length) return;
  const all = isElementNode(scope) ? collect(document, FOLD_ROW_SELECTOR) : headers;
  for (let i = 0; i < headers.length; i++) {
    const row = headers[i] as HTMLElement;
    if (!row.dataset) continue;
    const index = all.indexOf(row);
    // A row the document query cannot see is detached from the host's
    // document order; guessing an index could pair it with another fold's
    // counts, so it keeps the official label.
    if (index < 0) continue;
    // Runs on every scan: React restores the official label on re-render, and
    // dressFoldRow writes only when the text differs, so the two settle.
    dressFoldRow(row, index);
  }
}

// Icon paths from Lucide (ISC license). Stroke-based, 24x24, drawn at 13px in
// the gutter.
const MARK_ICONS: Record<string, string[]> = {
  bash: ["m7 11 2-2-2-2", "M11 13h4", "M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"],
  read: ["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z", "M14 2v4a2 2 0 0 0 2 2h4", "M10 9H8", "M16 13H8", "M16 17H8"],
  write: ["M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z", "M14 2v4a2 2 0 0 0 2 2h4", "M12 12v6", "M9 15h6"],
  edit: ["M12.5 22H18a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v10", "M14 2v4a2 2 0 0 0 2 2h4", "M13.378 15.626a1 1 0 1 0-3.004-3.004l-5.01 5.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z"],
  search: ["M11 3a8 8 0 1 0 0 16 8 8 0 1 0 0-16Z", "m21 21-4.3-4.3"],
  agent: ["M12 8V4H8", "M5 8h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z", "M2 14h2", "M20 14h2", "M15 13v2", "M9 13v2"],
  web: ["M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20Z", "M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20", "M2 12h20"],
  todo: ["M4 5h4a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1Z", "m3 17 2 2 4-4", "M13 6h8", "M13 12h8", "M13 18h8"],
  skill: ["M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z", "m3.3 7 8.7 5 8.7-5", "M12 22V12"],
  // MCP: a plug — a foreign tool reached over a socket, drawn in the same
  // stroke set as the rest (Lucide "plug").
  mcp: ["M12 22v-5", "M9 8V2", "M15 8V2", "M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"],
  think: ["M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z", "M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z", "M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"],
  // Prose: the assistant's own words, a speech bubble with two lines (Lucide
  // "message-square-text").
  say: ["M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z", "M13 8H7", "M17 12H7"],
  err: ["M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20Z", "m15 9-6 6", "m9 9 6 6"],
  warn: ["m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 20h16a2 2 0 0 0 1.73-2Z", "M12 9v4", "M12 17h.01"],
  run: ["M21 12a9 9 0 1 1-6.219-8.56"],
  wrench: ["M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"],
};

// Installs or refreshes the gutter icon on a row. `key` picks the glyph,
// `state` the tone class; a row with neither loses its mark. The svg is
// absolutely positioned, so its DOM order among the row's children does not
// matter to the host's layout — and React leaves unknown children alone.
// Returns the mark so the caller can queue it for a line measurement.
function ensureMark(row: HTMLElement, key: string | null, state: string): SVGSVGElement | null {
  let mark = row.querySelector(":scope > svg.cc-mark") as SVGSVGElement | null;
  if (!key) {
    if (mark) mark.remove();
    return null;
  }
  const paths = MARK_ICONS[key] || MARK_ICONS.wrench;
  if (!mark) {
    mark = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    mark.setAttribute("class", "cc-mark");
    mark.setAttribute("viewBox", "0 0 24 24");
    mark.setAttribute("fill", "none");
    mark.setAttribute("stroke", "currentColor");
    mark.setAttribute("stroke-width", "2");
    mark.setAttribute("stroke-linecap", "round");
    mark.setAttribute("stroke-linejoin", "round");
    mark.setAttribute("aria-hidden", "true");
    if (row.firstChild) row.insertBefore(mark, row.firstChild);
    else row.appendChild(mark);
  }
  if (mark.dataset.ccKind !== key) {
    while (mark.firstChild) mark.removeChild(mark.firstChild);
    for (const d of paths) {
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", d);
      mark.appendChild(path);
    }
    mark.dataset.ccKind = key;
  }
  const cls = "cc-mark" + (state ? " cc-mark-" + state : "");
  if (mark.getAttribute("class") !== cls) mark.setAttribute("class", cls);
  return mark;
}

function markState(row: HTMLElement): string {
  const cls = row.className || "";
  if (cls.indexOf("dotFailure_") >= 0) return "err";
  if (cls.indexOf("dotWarning_") >= 0) return "warn";
  if (cls.indexOf("dotProgress_") >= 0) return "run";
  return "";
}

// A row's mark: the attention states outrank the family glyph — a failed row
// must say so before it says what ran. A row with neither keeps no mark.
function markRow(row: HTMLElement): void {
  const state = markState(row);
  const key = state || row.dataset.ccTool || row.dataset.ccRow || null;
  const mark = ensureMark(row, key, state);
  if (mark) queueLine(row, mark);
}

// The cheap half of markRow: React flips the state class on the existing row,
// so the glyph has to follow, but its position has not moved. Updating the
// class costs one attribute write; measuring would force a layout.
function refreshMark(row: HTMLElement): void {
  const state = markState(row);
  const key = state || row.dataset.ccTool || row.dataset.ccRow || null;
  const mark = row.querySelector(":scope > svg.cc-mark") as SVGSVGElement | null;
  if (!mark) {
    if (!key) return;
    const fresh = ensureMark(row, key, state);
    if (fresh) queueLine(row, fresh);
    return;
  }
  if (!key) {
    mark.remove();
    return;
  }
  if (mark.dataset.ccKind !== key) {
    ensureMark(row, key, state);
    return;
  }
  const cls = "cc-mark" + (state ? " cc-mark-" + state : "");
  if (mark.getAttribute("class") !== cls) mark.setAttribute("class", cls);
}

function injectMarkStyle(): void {
  if (document.getElementById(MARK_STYLE_ID)) return;
  const el = document.createElement("style");
  el.id = MARK_STYLE_ID;
  el.textContent = MARK_CSS;
  (document.head || document.documentElement).appendChild(el);
}

// ---- fold-row summary: a counted sentence instead of "Explored N" ---------
//
// The focus-mode group row says "Explored 12" or "12 tool calls" — a count
// with no shape. The sentence summarizes the run instead: "Read 2 files,
// edited 3 files, ran 4 commands". Two rules matter: Edit counts *files*, not
// operations (an agent refining one file through five Edit calls is one file
// edited), and tools with no verb keep their own name
// because "used 2 tools" hides which ones.
//
// The data comes from the fold object the host keeps on the row's React
// fiber (props.fold for the focus fold row; an ancestor's fold array for the
// collapsed header). A fold the walk cannot reach keeps the official label.

type FoldMsg = {
  msg?: {
    type?: string;
    content?: Array<{ content?: { type?: string; name?: string; input?: { file_path?: string } } }>;
  };
};
type FoldLike = { messages?: FoldMsg[]; toolCallCount?: number; errorCount?: number };

const FOLD_FAMILY: Array<[RegExp, string]> = [
  [/^Read$/i, "read"],
  [/^Write$/i, "created"],
  [/^(Edit|MultiEdit|NotebookEdit|StrReplace|ApplyPatch)$/i, "edited"],
  [/^(Bash|PowerShell|BashOutput|KillShell)$/i, "ran"],
  [/^Glob$/i, "found"],
  [/^Grep$/i, "searched"],
  [/^(Agent|Task|Workflow)$/i, "agent"],
  [/^WebSearch$/i, "web"],
  [/^WebFetch$/i, "fetched"],
  [/^TodoWrite$/i, "todos"],
  [/^(TaskCreate|TaskUpdate|TaskList|TaskGet)$/i, "tasks"],
  [/^Skill$/i, "skill"],
  [/^mcp__/i, "mcp"],
];

const FOLD_KIND: Record<string, string> = {
  read: "read",
  created: "write",
  edited: "edit",
  ran: "bash",
  found: "search",
  searched: "search",
  agent: "agent",
  web: "web",
  fetched: "web",
  todos: "todo",
  tasks: "todo",
  skill: "skill",
  // MCP tools are matched by their raw `mcp__server__tool` name (the row
  // prints a humanised server, which names no family).
  mcp: "mcp",
};

function foldFamily(name: string): string {
  for (const [re, key] of FOLD_FAMILY) if (re.test(name)) return key;
  return name;
}

function foldSentence(fold: FoldLike): string | null {
  const messages = fold && Array.isArray(fold.messages) ? fold.messages : [];
  const order: string[] = [];
  const counts = new Map<string, number>();
  const editedPaths = new Set<string>();
  let total = 0;
  for (const entry of messages) {
    const msg = entry && entry.msg;
    if (!msg || msg.type !== "assistant" || !Array.isArray(msg.content)) continue;
    for (const block of msg.content) {
      const use = block && block.content;
      if (!use || use.type !== "tool_use" || typeof use.name !== "string" || !use.name) continue;
      const key = foldFamily(use.name);
      if (!counts.has(key)) order.push(key);
      // Edit counts files, not operations: the path dedupes, and calls whose
      // input carries no usable path still count rather than vanish.
      if (key === "edited") {
        const path = use.input && typeof use.input.file_path === "string" ? use.input.file_path : "";
        if (path) {
          if (editedPaths.has(path)) continue;
          editedPaths.add(path);
        }
      }
      counts.set(key, (counts.get(key) ?? 0) + 1);
      total++;
    }
  }
  if (!total) return null;
  const parts = order.map((key) => {
    const n = counts.get(key) ?? 0;
    switch (key) {
      case "read": return n === 1 ? "Read 1 file" : "Read " + n + " files";
      case "created": return n === 1 ? "created a file" : "created " + n + " files";
      case "edited": return n === 1 ? "edited a file" : "edited " + n + " files";
      case "ran": return n === 1 ? "ran a command" : "ran " + n + " commands";
      case "found": return "found files";
      case "searched": return n === 1 ? "searched code" : "searched " + n + " patterns";
      case "agent": return n === 1 ? "dispatched an agent" : "dispatched " + n + " agents";
      case "web": return "searched the web";
      case "fetched": return n === 1 ? "fetched a page" : "fetched " + n + " pages";
      case "todos": return "updated the todo list";
      case "tasks": return "managed tasks";
      case "skill": return n === 1 ? "used a skill" : "used " + n + " skills";
      case "mcp": return n === 1 ? "called a tool" : "called " + n + " tools";
      default: return n === 1 ? key : key + " (" + n + ")";
    }
  });
  const failed = typeof fold.errorCount === "number" && fold.errorCount > 0 ? fold.errorCount : 0;
  if (failed) parts.push(failed === 1 ? "1 failed" : failed + " failed");
  return parts.join(", ");
}

function foldKind(fold: FoldLike): string | null {
  const messages = fold && Array.isArray(fold.messages) ? fold.messages : [];
  for (const entry of messages) {
    const msg = entry && entry.msg;
    if (!msg || msg.type !== "assistant" || !Array.isArray(msg.content)) continue;
    for (const block of msg.content) {
      const use = block && block.content;
      if (!use || use.type !== "tool_use" || typeof use.name !== "string" || !use.name) continue;
      return FOLD_KIND[foldFamily(use.name)] || toolKind(use.name) || null;
    }
  }
  return null;
}

// The row's own printed sentence names the family too. Several families in one
// sentence keep its *first* one, matching what a fold's first tool call
// decides; "edited"/"Edit"/"Edit" share the pencil, so the first word wins.
const SENTENCE_FAMILY: Array<[RegExp, string]> = [
  [/\bRead\b/, "read"],
  [/\bcreated\b/, "write"],
  [/\b(edited|Edit)\b/, "edit"],
  [/\b(ran|Bash)\b/, "bash"],
  [/\b(found|searched)\b/, "search"],
  [/\b(dispatched|Agent)\b/, "agent"],
  [/\b(fetched|web)\b/, "web"],
  [/\btodo\b/, "todo"],
  [/\bSkill\b/, "skill"],
  [/\bMCP\b/, "mcp"],
];

function sentenceMark(row: HTMLElement): void {
  if (row.dataset.ccTool) {
    refreshMark(row);
    return;
  }
  const label = row.querySelector("label");
  const text = (label && label.textContent) || "";
  if (!text) return;
  // A thinking-only fold prints no tool and no family word — the host's label
  // is "Thought for 1s" / "Thinking…". It gets the same brain glyph its
  // thinking block row carries instead of a bare gutter.
  if (/^\s*(Thought\b|Thinking\b)/i.test(text)) {
    if (row.dataset.ccRow === "think") {
      refreshMark(row);
      return;
    }
    row.dataset.ccRow = "think";
    markRow(row);
    return;
  }
  let kind: string | null = null;
  let at = Infinity;
  for (const [re, key] of SENTENCE_FAMILY) {
    const m = re.exec(text);
    if (m && m.index < at) {
      at = m.index;
      kind = key;
    }
  }
  if (!kind) return;
  row.dataset.ccTool = kind;
  markRow(row);
}

// The fold rides the row's React fiber. props.fold covers the focus fold row;
// for the collapsed "Explored" header the fold list sits on an ancestor's
// props, so the walk scans the return chain for an array of fold-shaped
// objects. Claude Code 2.1.339's list holds *every* row, not only the group
// headers (single-message turns included), so the position among headers no
// longer addresses it: the count printed on the row is the one stable key,
// and an entry whose toolCallCount disagrees is another row's fold — wrong
// labels and a missing kind, which is exactly how restored group rows lost
// their glyphs. Finding nothing is still fine: the row keeps its label.
function foldForRow(el: Element, headerIndex: number): FoldLike | null {
  const fiberKey = Object.keys(el).find((k) => k.indexOf("__reactFiber$") === 0);
  if (!fiberKey) return null;
  const span = el.querySelector("span");
  const count = span ? Number((span.textContent || "").trim()) : NaN;
  let fiber = (el as Record<string, unknown>)[fiberKey] as
    | { memoizedProps?: Record<string, unknown>; return?: unknown }
    | null;
  for (let hops = 0; fiber && hops < 12; hops++, fiber = fiber.return as typeof fiber) {
    const props = fiber.memoizedProps;
    if (!props || typeof props !== "object") continue;
    const fold = props.fold as FoldLike | undefined;
    if (
      fold && Array.isArray(fold.messages) && fold.messages.length &&
      (!(count > 0) || fold.toolCallCount === count)
    ) {
      return fold;
    }
    for (const key of Object.keys(props)) {
      const value = props[key] as unknown;
      if (!Array.isArray(value) || !value.length) continue;
      const at = value[headerIndex] as FoldLike | undefined;
      if (at?.messages && typeof at.toolCallCount === "number" &&
          (!(count > 0) || at.toolCallCount === count)) {
        return at;
      }
      // The list is indexed by all rows in current builds, so the header's
      // slot can point at a single-row entry. The row's own count names its
      // fold uniquely; a match elsewhere in the same list is still this row's.
      if (count > 0) {
        for (let i = 0; i < value.length; i++) {
          const cand = value[i] as FoldLike | undefined;
          if (cand?.messages && cand.toolCallCount === count) return cand;
        }
      }
    }
  }
  return null;
}

// Rewrites one fold row's label to the sentence. The host renders these labels
// through React, which restores them on re-render; the scan runs again and
// writes only when the text differs, so the two reach agreement instead of
// fighting.

// Centre line measurement, lazily and in batches. The mark and the hover
// chevron need the row's text-line offset, but reading a rect forces the row's
// layout — exactly what `content-visibility:auto` lets the browser skip for
// rows nobody can see. So a row is measured when it nears the viewport, never
// at mount: the CSS fallback puts the glyph on the line meanwhile, and the
// measured value only refines it. The visible batch still reads every rect
// before the first write, so one layout serves the whole group.
function lineText(row: HTMLElement): Element | null {
  return row.querySelector(
    "[class*='toolNameText_'],label,[class*='thinkingToggle_'],[class*='thinkingSummary_']",
  );
}

function measureLine(row: HTMLElement): number | null {
  const text = lineText(row);
  if (!text) return null;
  const r = row.getBoundingClientRect();
  // The glyph belongs on the text's *first* line, never the centre of a
  // wrapped block. During a restored replay the host transiently prints a
  // three-line label; measuring its bounding rect centre stored an offset
  // like 30px, and once the label settled to one line that glyph fell below
  // the row's own box and its paint containment clipped it — the icon was
  // gone. getClientRects() gives one rect per line fragment for inline text,
  // so the first one is always the first line.
  let t: DOMRect | undefined;
  if (typeof text.getClientRects === "function") {
    const rects = text.getClientRects();
    t = rects.length ? (rects[0] as DOMRect) : undefined;
  }
  if (!t) t = text.getBoundingClientRect();
  if (!(t.height > 0 && r.height > 0)) return null;
  const top = Math.round((t.top - r.top + t.height / 2 - 6.5) * 2) / 2;
  // An offset that would paint the glyph outside the row is a stale or
  // transient measurement; leave the row on its CSS fallback instead.
  if (top < 0 || top > r.height - 13) return null;
  return top;
}

function scheduleLineFlush(): void {
  if (lineFramePending) return;
  lineFramePending = true;
  requestAnimationFrame(() => {
    lineFramePending = false;
    flushLines();
  });
}

function onLinesVisible(entries: IntersectionObserverEntry[]): void {
  let queued = false;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry.isIntersecting) continue;
    const row = entry.target as HTMLElement;
    if (lineObserver) lineObserver.unobserve(row);
    if ((row as unknown as Element).isConnected === false) continue;
    lineJobs.push({
      row,
      mark: row.querySelector(":scope > svg.cc-mark") as SVGSVGElement | null,
    });
    queued = true;
  }
  if (queued) scheduleLineFlush();
}

function ensureLineObserver(): IntersectionObserver | null {
  if (lineObserver) return lineObserver;
  if (lineObserverOff || typeof IntersectionObserver !== "function") return null;
  try {
    lineObserver = new IntersectionObserver(onLinesVisible, { rootMargin: LINE_MARGIN });
  } catch {
    lineObserverOff = true;
    return null;
  }
  return lineObserver;
}

function queueLine(row: HTMLElement, mark: SVGSVGElement | null): void {
  if (lineQueued.has(row)) return;
  lineQueued.add(row);
  const io = ensureLineObserver();
  if (io) {
    try {
      io.observe(row);
      return;
    } catch {
      lineObserverOff = true;
      lineObserver = null;
    }
  }
  // No observer available: keep the old eager batch.
  lineJobs.push({ row, mark });
}

function queueRowLine(row: HTMLElement): void {
  queueLine(row, row.querySelector(":scope > svg.cc-mark") as SVGSVGElement | null);
}

function flushLines(): void {
  if (!lineJobs.length) return;
  const jobs = lineJobs.splice(0, lineJobs.length);
  const tops: Array<number | null> = new Array(jobs.length);
  // Reads first: one clean layout serves the whole batch.
  for (let i = 0; i < jobs.length; i++) {
    lineQueued.delete(jobs[i].row);
    tops[i] = measureLine(jobs[i].row);
  }
  // Then writes, with no reads in between. (A fold row's glyph is in flow and
  // ignores top; its stored offset still positions the host chevron.)
  for (let i = 0; i < jobs.length; i++) {
    const top = tops[i];
    if (top === null) continue;
    const value = top + "px";
    const row = jobs[i].row;
    if (row.style.getPropertyValue("--cc-mark-top") !== value) {
      row.style.setProperty("--cc-mark-top", value);
    }
    const mark = jobs[i].mark;
    if (mark && mark.style.top !== value) mark.style.top = value;
  }
}

// Writing words into a node React rendered.
//
// `node.textContent = "…"` is the obvious call, and in the old look it is
// safe: the label holds one text node and React replaces that whole label
// when its words change. The new look is not that shape. Its fold row renders
// the words from the run's own model — several children on one label (a text
// node per part, `<i>` nodes for the line counts and for every outcome such as
// "1 failed"), and React keeps a reference to EACH of them. A textContent
// write detaches all of them in one go; on the next render React deletes its
// remembered nodes one by one and the first one is already gone, so
// `removeChild` throws NotFoundError and the panel-level error boundary
// replaces the whole chat with "Something went wrong".
//
// Instead, the text goes into React's own text nodes, which stay parented
// where React left them (a text node's value is not its position in the
// child list, so React never reconciles it away). Element children are
// emptied rather than removed for the same reason. A node with no text child
// at all — our own markup, an empty span — gets one appended, which is still
// the node we created and never one React deletes by reference.
function writeTextInPlace(node: Element, text: string): void {
  let placed = false;
  const kids = Array.from(node.childNodes || []);
  for (let i = 0; i < kids.length; i++) {
    const kid = kids[i];
    if (kid.nodeType === 3) {
      const value = placed ? "" : text;
      if (kid.nodeValue !== value) kid.nodeValue = value;
      placed = true;
    } else if (kid.nodeType === 1) {
      // A nested element (the line counts and the outcome marks): React owns
      // it and will remove it itself when its words go. Empty it so the
      // sentence is the only thing printed, and never detach it here.
      writeTextInPlace(kid as Element, "");
    }
  }
  if (!placed) node.appendChild(document.createTextNode(text));
}

function dressFoldRow(row: HTMLElement, headerIndex: number): void {
  const fold = foldForRow(row, headerIndex);
  if (!fold) {
    // Current builds print their own version of the sentence ("ran 2
    // commands, edited a file"). When the fiber cannot be read — a restored
    // half whose rows went back through a replay, not through the live fold
    // list — that text still names what ran, so the row keeps its family
    // glyph instead of a bare gutter.
    sentenceMark(row);
    // A printed sentence names no family when the run was Skill/MCP calls
    // (or a mix): the raw tool name on the fiber still does.
    if (!row.dataset.ccTool) {
      const raw = fiberToolName(row);
      const kind = raw ? toolKind(raw) || FOLD_KIND[foldFamily(raw)] || "" : "";
      if (kind) {
        row.dataset.ccTool = kind;
        markRow(row);
      }
    }
    if (row.dataset.ccLine !== "1") {
      row.dataset.ccLine = "1";
      queueRowLine(row);
    }
    if (!row.dataset.ccTool) probeMiss(row);
    return;
  }
  // A thinking-only fold keeps the host's own label. Rewriting it to the
  // inner block's "Thought for Ns" duplicated that line — the host shows the
  // fold summary while collapsed and the block header while expanded, and
  // both said the same words. "Thinking" is the host's word for the run;
  // the brain mark and the duration live on the block row below it.
  const sentence = foldSentence(fold);
  const label = row.querySelector("label");
  let changed = false;
  if (sentence && label && label.textContent !== sentence) {
    // The new look renders the label from its fold words: a run of tool calls
    // becomes several children (`text`, `<i>` for the line counts, one `<i>`
    // per outcome), and "·" separators are non-breaking spans. React deletes
    // every one of those nodes by reference on its next render, so a
    // `textContent` write here — which detaches all of them at once — made
    // that render throw `removeChild ... is not a child of this node` and
    // replaced the whole chat with the "Something went wrong" panel. Writing
    // the words INTO React's own text nodes keeps every node React may
    // delete still parented where it left it.
    writeTextInPlace(label, sentence);
    changed = true;
  }
  if (sentence) {
    // The count is now inside the sentence: the collapsed header keeps a bare
    // number in a span, the focus fold row keeps "N tool calls" in one. The
    // chevron renders as an svg, so a plain-text span is always the count.
    // The new look prints that count as its own span too (see writeTextInPlace
    // for why it is emptied rather than removed).
    for (const child of Array.from(row.children)) {
      if (child.tagName === "SPAN" && (child.textContent || "").trim() !== "") {
        writeTextInPlace(child, "");
        changed = true;
      }
    }
    const kind = foldKind(fold);
    if (kind && row.dataset.ccTool !== kind) row.dataset.ccTool = kind;
    // Only the glyph changes between passes; refreshMark re-measures just
    // when the host has dropped the mark and it has to be rebuilt.
    refreshMark(row);
  } else {
    sentenceMark(row);
  }
  // The hover chevron shares the mark's measured line. A row whose label was
  // restored just moved its text, so it is measured again; the first pass
  // always measures; later passes do not.
  if (changed || row.dataset.ccLine !== "1") {
    row.dataset.ccLine = "1";
    queueRowLine(row);
  }
}

function isMarkdownRoot(el: Element): boolean {
  if (el.tagName !== "SPAN" || !ROOT_CLASS.test(el.className)) return false;
  if (el.classList.contains("cc-md")) return false;
  const kids = el.children;
  if (!kids.length) return false;
  let blocks = 0;
  for (let i = 0; i < kids.length; i++) {
    const kid = kids[i];
    if (BLOCK_TAGS[kid.tagName as keyof typeof BLOCK_TAGS]) {
      blocks++;
    } else if (kid.tagName === "DIV" && SPECIAL_DIV.test(kid.className || "")) {
      blocks++;
    } else {
      return false;
    }
  }
  return blocks > 0;
}

function tagRoots(scope: ParentNode): void {
  const msgs = collect(scope, MESSAGE_SELECTOR);
  if (isElementNode(scope) && matchesSel(scope as Element, MESSAGE_SELECTOR)) {
    msgs.unshift(scope as unknown as Element);
  }
  for (let m = 0; m < msgs.length; m++) {
    const spans = msgs[m].querySelectorAll("span[class]");
    for (let i = 0; i < spans.length; i++) {
      const root = spans[i];
      if (!isMarkdownRoot(root)) continue;
      root.classList.add("cc-md");
      if (root.closest('[class*="thinkingContent_"]')) {
        root.classList.add("cc-md-think");
      }
    }
  }
}

function languageOf(code: HTMLElement): string | null {
  const m = LANG_CLASS.exec(code.className || "");
  return m ? m[1].toLowerCase() : null;
}

// Past this many lines a block is taller than the panel, so it starts folded
// to about twelve lines and the header carries the size and the toggle.
const FOLD_MIN = 20;

function lineCount(text: string): number {
  const body = text.replace(/\s+$/, "");
  if (!body) return 0;
  let n = 1;
  for (let i = 0; i < body.length; i++) if (body.charCodeAt(i) === 10) n++;
  return n;
}

function ensureLabel(wrapper: Element): HTMLElement {
  let label = wrapper.querySelector(":scope > .cc-codelabel") as HTMLElement | null;
  if (!label) {
    label = document.createElement("span");
    label.className = "cc-codelabel";
    wrapper.insertBefore(label, wrapper.firstChild);
    wrapper.classList.add("cc-codelabelled");
  }
  return label;
}

// A folded block keeps its state on the wrapper, so the repeated passes that
// follow streaming updates do not re-open what the reader closed.
function setFold(wrapper: HTMLElement, label: HTMLElement, lines: number): void {
  const foldable = lines > FOLD_MIN;
  const was = wrapper.classList.contains("cc-foldable");
  if (foldable === was) return;
  wrapper.classList.toggle("cc-foldable", foldable);
  label.classList.toggle("cc-foldable", foldable);
  if (!foldable) {
    wrapper.classList.remove("cc-folded");
    delete wrapper.dataset.ccCode;
    label.removeAttribute("aria-expanded");
    label.removeAttribute("role");
    label.removeAttribute("title");
    label.tabIndex = -1;
    return;
  }
  wrapper.dataset.ccCode = "0";
  wrapper.classList.add("cc-folded");
  label.setAttribute("role", "button");
  label.setAttribute("aria-expanded", "false");
  label.title = "Expand " + lines + " lines";
  label.tabIndex = 0;
  if (wrapper.dataset.ccFoldWired === "1") return;
  wrapper.dataset.ccFoldWired = "1";
  const toggle = (ev: Event) => {
    ev.preventDefault();
    ev.stopPropagation();
    const open = wrapper.dataset.ccCode === "1";
    wrapper.dataset.ccCode = open ? "0" : "1";
    wrapper.classList.toggle("cc-folded", open);
    label.setAttribute("aria-expanded", String(!open));
    label.title = (open ? "Expand " : "Collapse ") + lines + " lines";
  };
  label.addEventListener("click", toggle);
  label.addEventListener("keydown", (ev: KeyboardEvent) => {
    if (ev.key === "Enter" || ev.key === " ") toggle(ev);
  });
}

function decorate(code: HTMLElement): void {
  const lang = languageOf(code);
  if (!lang) return;
  const wrapper = code.closest('[class*="codeBlockWrapper_"]') as HTMLElement | null;
  const rawText = code.textContent ?? "";
  const lines = lineCount(rawText);

  const known = hljs.getLanguage(lang);
  if (!known) {
    // Unknown grammar: still show the fence label so the chrome matches, but
    // never highlight with autodetection (that produces wrong colors).
    if (wrapper) {
      const label = ensureLabel(wrapper);
      label.textContent = lines > FOLD_MIN ? lang + " · " + lines + " lines" : lang;
      setFold(wrapper, label, lines);
    }
    return;
  }

  const raw = rawText;
  // textContent of an already-highlighted block recovers the exact source
  // (token spans add no characters), so signature = length + tail is enough.
  const sig = raw.length + ":" + raw.slice(-32);
  if (code.dataset.ccSig === sig) return;

  if (wrapper) {
    const label = ensureLabel(wrapper);
    label.textContent = lines > FOLD_MIN ? known.name + " · " + lines + " lines" : known.name;
    setFold(wrapper, label, lines);
  }

  if (raw.length > MAX_HIGHLIGHT) return;
  try {
    // Every `<code>` on the page belongs to React: the host renders the
    // markdown, including a fence with one plain text child. Replacing that
    // child with our token spans strands the node React still holds, and its
    // next deletion throws "Failed to execute 'removeChild' on 'Node': The
    // node to be removed is not a child of this node" — the "Something went
    // wrong" panel. (In a trusted webview the browser also refuses the write.)
    // The colours are therefore painted with CSS Custom Highlight API ranges,
    // which leave the DOM exactly as React left it; a block that re-renders
    // simply loses its ranges and is repainted on the next pass.
    paintWithRanges(code, raw, lang);
    code.dataset.ccSig = sig;
  } catch {
    /* leave plain on any grammar failure */
  }
}

// Token colours without touching the DOM.
//
// hljs runs normally; only its HTML output is dropped. The token list is
// replayed onto the block's existing text nodes as CSS highlight ranges, named
// `cc-hl-<scope>` and coloured by the stylesheet below. The walk checks every
// slice against the token's own text, so a block whose painted text does not
// read exactly like the source is left plain rather than mis-coloured.
//
// `CSS.highlights` holds ONE entry per name for the whole page, so a shared
// bucket per scope holds every block's ranges. A block that is repainted
// first takes ITS previous ranges out of those buckets: its old text nodes
// are gone by then, and a stale range would keep a detached node alive.
const RANGE_STYLE_ID = "cc-hl-range-style";
// Which theme variable each hljs scope paints with (see the .hljs rules).
const PAINT: Record<string, string> = {
  keyword: "kw", "selector-tag": "kw", doctag: "kw", name: "kw",
  string: "str", regexp: "str", char: "str",
  number: "num", literal: "num", symbol: "num", bullet: "num",
  title: "fn", section: "fn", type: "type", built_in: "type",
  attr: "var", attribute: "var", variable: "var",
  "template-variable": "var", property: "var", params: "var",
  comment: "comment", quote: "comment", meta: "comment",
};
type RangeBucket = { add: (r: Range) => void; delete: (r: Range) => void };
// The page's one bucket per scope, and the ranges each block put in them.
const RANGE_TOPICS = new Map<string, RangeBucket>();
const RANGE_OWNED = new WeakMap<Element, Array<{ scope: string; range: Range }>>();

function rangeStyles(): void {
  if (document.getElementById(RANGE_STYLE_ID)) return;
  const el = document.createElement("style");
  el.id = RANGE_STYLE_ID;
  let css = "";
  for (const scope of Object.keys(PAINT)) {
    css += `::highlight(cc-hl-${scope}){color:var(--cc-hl-${PAINT[scope]},inherit)}`;
  }
  // A diff line keeps its text colour and takes the block tint.
  css += "::highlight(cc-hl-addition){background-color:var(--cc-hl-add)}";
  css += "::highlight(cc-hl-deletion){background-color:var(--cc-hl-del)}";
  el.textContent = css;
  (document.head || document.documentElement).appendChild(el);
}

function paintWithRanges(code: HTMLElement, raw: string, lang: string): void {
  const api = (window as unknown as { CSS?: { highlights?: Map<string, unknown> } }).CSS;
  const HighlightCtor = (window as unknown as { Highlight?: new () => RangeBucket }).Highlight;
  if (!api || !api.highlights || typeof HighlightCtor !== "function") return;
  if (typeof document.createRange !== "function") return;
  const result = hljs.highlight(raw, { language: lang, ignoreIllegals: true });
  // hljs's own tree, not its HTML: the emitter is private but stable (the
  // package documents it as the minimal emitter interface).
  const tree = ((result as unknown as { _emitter?: { root?: unknown } })._emitter || {}).root;
  if (!tree) return;
  const runs: Run[] = [];
  flattenTree(tree as TreeNode, "", runs);
  if (!runs.length) return;
  const nodes: Text[] = [];
  collectText(code, nodes);
  if (!nodes.length) return;

  // Walk the painted text and the token list together, one range per token.
  // Nothing is written to the page until the whole block has lined up, so a
  // mismatch leaves the block exactly as it was.
  const made: Array<{ scope: string; range: Range }> = [];
  let run = 0;
  let runAt = 0;
  for (let n = 0; n < nodes.length && run < runs.length; n++) {
    const node = nodes[n];
    const value = String(node.nodeValue || "");
    let at = 0;
    while (at < value.length && run < runs.length) {
      const cur = runs[run];
      const take = Math.min(value.length - at, cur.text.length - runAt);
      if (value.slice(at, at + take) !== cur.text.slice(runAt, runAt + take)) return;
      if (cur.scope && PAINT[cur.scope]) {
        const range = document.createRange();
        try {
          range.setStart(node, at);
          range.setEnd(node, at + take);
        } catch {
          return;
        }
        made.push({ scope: cur.scope, range });
      }
      at += take;
      runAt += take;
      if (runAt >= cur.text.length) {
        run++;
        runAt = 0;
      }
    }
  }
  if (!made.length) return;
  rangeStyles();
  // This block's previous ranges first: its old text nodes are gone, and a
  // stale range would keep a detached node alive for nothing.
  const previous = RANGE_OWNED.get(code);
  if (previous) {
    for (const { scope, range } of previous) {
      const bucket = RANGE_TOPICS.get(scope);
      if (bucket) bucket.delete(range);
    }
  }
  for (const { scope, range } of made) {
    let bucket = RANGE_TOPICS.get(scope);
    if (!bucket) {
      bucket = new HighlightCtor() as RangeBucket;
      RANGE_TOPICS.set(scope, bucket);
      api.highlights.set("cc-hl-" + scope, bucket);
    }
    bucket.add(range);
  }
  RANGE_OWNED.set(code, made);
  // The palette variables hang off .hljs.
  code.classList.add("hljs");
}

type Run = { text: string; scope: string };
type TreeNode = string | { children?: TreeNode[]; scope?: string };

function flattenTree(node: TreeNode, scope: string, out: Run[]): void {
  if (typeof node === "string") {
    if (node) out.push({ text: node, scope });
    return;
  }
  // `language:x` is hljs's marker for the embedded language, not a paint
  // scope; its words keep the colour of the construct they sit in.
  const lang = !!node.scope && node.scope.indexOf("language:") === 0;
  const inner = node.scope && !lang ? node.scope : scope;
  const kids = node.children || [];
  for (let i = 0; i < kids.length; i++) flattenTree(kids[i], inner, out);
}

function collectText(node: Node, out: Text[]): void {
  const kids = node.childNodes || [];
  for (let i = 0; i < kids.length; i++) {
    const kid = kids[i];
    if (kid.nodeType === 3) out.push(kid as Text);
    else if (kid.nodeType === 1) collectText(kid, out);
  }
}

const CODE_SELECTOR =
  '[data-testid="assistant-message"] [class*="codeBlockWrapper_"] pre code[class]';

function enqueueCode(code: HTMLElement): void {
  if (!codeQueued) codeQueued = new WeakSet();
  if (codeQueued.has(code)) return;
  codeQueued.add(code);
  codeQueue.push(code);
}

function scanCode(scope: ParentNode): void {
  if (isElementNode(scope)) {
    const el = scope as unknown as HTMLElement;
    if (el.tagName === "CODE" && el.className && el.closest(MESSAGE_SELECTOR)) {
      enqueueCode(el);
    }
  }
  const codes = collect(scope, CODE_SELECTOR);
  for (let i = 0; i < codes.length; i++) {
    enqueueCode(codes[i] as HTMLElement);
  }
}

function pumpCode(): void {
  if (!codeQueue.length) return;
  const start = nowMs();
  while (codeQueue.length) {
    const code = codeQueue.shift() as HTMLElement;
    if (codeQueued) codeQueued.delete(code);
    if ((code as Element).isConnected === false) continue;
    decorate(code);
    if (nowMs() - start >= CODE_BUDGET) break;
  }
  if (codeQueue.length && !rafPending) {
    rafPending = true;
    requestAnimationFrame(scan);
  }
}

function remeasureMarks(): void {
  const rows = collect(document, "[data-cc-tool],[data-cc-row]");
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] as HTMLElement;
    const mark = row.querySelector(":scope > svg.cc-mark") as SVGSVGElement | null;
    if (mark) queueLine(row, mark);
  }
}

// Schedules one frame of work. A mutation turns into a scope — the message or
// row it touched — so a streamed token costs that message, not the
// transcript. Too many fragments or an interval tick mean one full pass is
// cheaper, so it wins instead.
function scheduleScope(scope: Element | null): void {
  if (scope) {
    if (!fullPending && dirtyScopes.length < SCOPE_CAP) {
      if (!dirtySet) dirtySet = new Set();
      if (!dirtySet.has(scope)) {
        dirtySet.add(scope);
        dirtyScopes.push(scope);
      }
    } else {
      fullPending = true;
    }
  } else {
    fullPending = true;
  }
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(scan);
}

function scan(): void {
  rafPending = false;
  if (deep) injectStyle();
  injectMarkStyle();
  const full = fullPending;
  const scopes = dirtyScopes;
  const due = remeasureDue;
  fullPending = false;
  remeasureDue = false;
  dirtyScopes = [];
  dirtySet = null;
  if (full) {
    tagToolRows(document);
    if (deep) {
      tagRoots(document);
      scanCode(document);
    }
    // Fonts and panel width move the text line without a mutation; only
    // those two events ask for a re-read. A mutation-driven full pass has
    // already measured whatever it mounted.
    if (due) remeasureMarks();
  } else {
    for (let i = 0; i < scopes.length; i++) {
      const scope = scopes[i];
      if ((scope as Element).isConnected === false) continue;
      tagToolRows(scope);
      if (deep) {
        tagRoots(scope);
        scanCode(scope);
      }
    }
  }
  pumpCode();
  flushLines();
  // Every write above is ours. Dropping its records keeps the observer from
  // waking a second pass for the marks, labels and glyphs the scan itself
  // installed.
  if (observer) {
    try {
      observer.takeRecords();
    } catch {
      /* older engines: the next pass settles anyway */
    }
  }
}

// ---- field probe -----------------------------------------------------------
//
// A restored group row lost its glyph in the real view while a stub page with
// the official CSS kept it, so the page itself has to report what happened to
// the few rows in front of the reader. One line per fold row near the viewport,
// at most once every few seconds: mark present? clipped by the row? measured?
const PROBE_FILE = "cc_probe";
// Rows the scan dressed and that still came out with no glyph. The boot timer
// can miss a restore that happens a minute later, so the failing rows queue
// themselves and one report goes out shortly after the scan settles.
const probeMissed: HTMLElement[] = [];
function probeMiss(row: HTMLElement): void {
  if (probeMissed.length >= 3 || probeMissed.indexOf(row) >= 0) return;
  probeMissed.push(row);
  setTimeout(probeOnce, 400);
}
function probeRow(row: HTMLElement): string {
  const r = row.getBoundingClientRect();
  const mark = row.querySelector(":scope > svg.cc-mark") as SVGSVGElement | null;
  const label = row.querySelector("label");
  let info =
    "row=" + r.top.toFixed(1) + "/" + r.height.toFixed(1) +
    " labTop=" + (label ? label.getBoundingClientRect().top.toFixed(1) : "?") +
    " label=" + JSON.stringify((label && label.textContent || "").slice(0, 24)) +
    " cls=" + String(row.className).slice(0, 80) +
    " tool=" + (row.dataset && row.dataset.ccTool || "-");
  if (!mark) return info + " NO-MARK";
  const m = mark.getBoundingClientRect();
  const cs = window.getComputedStyle(mark);
  info +=
    " mark=" + m.top.toFixed(1) + "/" + m.height.toFixed(1) + "x" + m.width.toFixed(1) +
    " cssTop=" + cs.top + " op=" + cs.opacity + " vis=" + cs.visibility +
    " disp=" + cs.display;
  if (m.height < 1 || m.width < 1) info += " CLIPPED";
  return info;
}
function probeOnce(): void {
  try {
    const out: string[] = [];
    for (let i = 0; i < probeMissed.length; i++) {
      const row = probeMissed[i];
      if (!row.isConnected) continue;
      out.push(probeRow(row));
    }
    if (!out.length) return;
    const conn = (window as unknown as {
      __ccSession?: { connection?: { value?: { sendRequest?: (m: unknown) => unknown } } };
    }).__ccSession?.connection?.value;
    if (conn && typeof conn.sendRequest === "function") {
      conn.sendRequest({ type: "cc_hist_report", data: { why: PROBE_FILE, rows: out } });
    }
  } catch {
    /* diagnostic only */
  }
}
let probeLeft = 3;
// A horizontal-geometry snapshot of the rows actually painted in the panel.
// The stub probe above agreed with the design while the real view disagreed,
// so this one reports what the live DOM computes — padding, --dot-shift, the
// mark's own box and the ::after line — and the numbers settle the question.
// Once per boot: one snapshot is enough to answer "is the glyph on the rail".
let probeGeomDone = false;
function probeGeomOnce(): void {
  if (probeGeomDone) return;
  try {
    const rows = collect(document, '[class*="timelineMessage_"]');
    const out: string[] = [];
    for (let i = 0; i < rows.length && out.length < 6; i++) {
      const row = rows[i] as HTMLElement;
      if (!row.dataset || (!row.dataset.ccTool && !row.dataset.ccRow)) continue;
      const mark = row.querySelector(":scope > svg.cc-mark") as SVGSVGElement | null;
      if (!mark) continue;
      const r = row.getBoundingClientRect();
      const m = mark.getBoundingClientRect();
      const rc = window.getComputedStyle(row);
      const mc = window.getComputedStyle(mark);
      const after = window.getComputedStyle(row, "::after");
      out.push(
        "cls=" + String(row.className).replace(/_[A-Za-z0-9]{6}\b/g, "").slice(0, 100) +
        " fold=" + (row.dataset.inFold !== undefined ? "1" : "0") +
        " idx=" + (row.dataset.inFold || "-") +
        " padL=" + rc.paddingLeft +
        " shift=" + (rc.getPropertyValue("--dot-shift") || "-") +
        " pos=" + mc.position +
        " ml=" + mc.marginLeft +
        " markLeft=" + (m.left - r.left).toFixed(1) +
        " markCx=" + (m.left + m.width / 2 - r.left).toFixed(1) +
        " w=" + m.width.toFixed(1) +
        " afterLeft=" + after.left +
        " afterContent=" + after.content,
      );
    }
    if (!out.length) return;
    probeGeomDone = true;
    const conn = (window as unknown as {
      __ccSession?: { connection?: { value?: { sendRequest?: (m: unknown) => unknown } } };
    }).__ccSession?.connection?.value;
    if (conn && typeof conn.sendRequest === "function") {
      conn.sendRequest({ type: "cc_hist_report", data: { why: "cc_geom", rows: out } });
    }
  } catch {
    /* diagnostic only */
  }
}
function probeTick(): void {
  if (probeLeft <= 0) return;
  // A DOM stub without a viewport (the test harness) has no geometry worth
  // reporting, and its synchronous timers would turn this into a boot read.
  if (typeof window.innerHeight !== "number") return;
  probeLeft--;
  probeOnce();
  probeGeomOnce();
  setTimeout(probeTick, 4000);
}

// The observer only has to route mutations to their owning scope. Growth
// arrives as childList records, streaming text as characterData, and a state
// change as a class attribute on the row.
function onChange(records: MutationRecord[]): void {
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (rec.type === "characterData") {
      const parent = rec.target.parentNode as Element | null;
      if (parent && parent.tagName) scheduleScope(scopeOf(parent));
      continue;
    }
    if (rec.type === "attributes") {
      const target = rec.target as Element;
      // Our own glyph repaint is not news.
      if (target && target.tagName && !matchesSel(target, "svg.cc-mark")) {
        scheduleScope(scopeOf(target));
      }
      continue;
    }
    const added = rec.addedNodes;
    for (let j = 0; j < added.length; j++) {
      const n = added[j];
      if (n.nodeType === 1) scheduleScope(scopeOf(n as Element));
    }
    // A re-render can strip the mark along with the host's own children; the
    // removal's target is the row that needs its glyph back.
    if (rec.removedNodes.length) {
      const target = rec.target as Element;
      if (target && target.tagName) scheduleScope(scopeOf(target));
    }
  }
}

function boot(): void {
  if (deep) injectStyle();
  injectMarkStyle();
  tagToolRows(document);
  if (deep) {
    tagRoots(document);
    scanCode(document);
  }
  pumpCode();
  flushLines();
  try {
    observer = new MutationObserver(onChange);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["class"],
    });
  } catch {
    observer = null; // body not ready; the interval below covers it
  }
  // Safety net for mutations the observer coalescing misses.
  setInterval(() => scheduleScope(null), 1500);
  // A narrower panel rewraps summary lines, and the webview's font arrives
  // after the first paint; both move the mark's line without a mutation.
  try {
    window.addEventListener("resize", () => {
      remeasureDue = true;
      scheduleScope(null);
    });
  } catch {
    /* no window: nothing to track */
  }
  try {
    const fonts = (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts;
    if (fonts && fonts.ready && typeof fonts.ready.then === "function") {
      fonts.ready.then(() => {
        remeasureDue = true;
        scheduleScope(null);
      });
    }
  } catch {
    /* no font-load signal */
  }
  setTimeout(probeTick, 3000);
  if (observer) {
    try {
      observer.takeRecords();
    } catch {
      /* older engines: the next pass settles anyway */
    }
  }
}

// The extension sets `__ccCfMarksOnly` before this bundle runs: with Chat
// Polish off, only the rail marks install — the typography, the highlighter
// and the markdown tagging are skipped. Both modes share the scheduler, so a
// mutation still costs only the scope it touched.
if (!window.__ccChatPolish) {
  window.__ccChatPolish = true;
  deep = window.__ccCfMarksOnly !== 1;
  const start = () => boot();
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
}
