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
[class*="timelineMessage_"]:before{
  content:"";
  width:0;height:0;
  background-color:transparent;
}
[class*="timelineMessage_"] .cc-mark{
  position:absolute;z-index:1;
  left:6px;
  top:calc(var(--message-padding-top,8px) + 4px);
  width:13px;height:13px;
  color:var(--app-secondary-foreground,var(--vscode-descriptionForeground,#8b949e));
}
.cc-mark-err{color:var(--app-error-foreground,var(--vscode-errorForeground,#c74e39))!important}
.cc-mark-warn{color:var(--vscode-editorWarning-foreground,var(--vscode-charts-yellow,#e1c08d))!important}
.cc-mark-run{color:var(--vscode-progressBar-background,var(--app-accent-color,#3b82f6))!important;animation:cc-mark-spin 1s linear infinite}
@keyframes cc-mark-spin{to{transform:rotate(360deg)}}
[class*="timelineMessage_"][data-cc-tool]:hover:before,
[class*="timelineMessage_"][data-cc-tool]:focus-within:before{
  content:"\u203A";
  position:absolute;
  color:var(--app-primary-foreground,var(--vscode-foreground));
  font-size:12px;line-height:1;
  left:9px;
  top:var(--cc-mark-top,calc(var(--message-padding-top,8px) + 3px));
}

[class*="timelineMessage_"][data-testid="focus-fold-row"]:hover:before,
[class*="timelineMessage_"][data-testid="focus-fold-row"]:focus-within:before,
[class*="timelineMessage_"][class*="collapsibleToolCallsHeader_"]:hover:before,
[class*="timelineMessage_"][class*="collapsibleToolCallsHeader_"]:focus-within:before{
  content:"\u203A";
  position:absolute;
  color:var(--app-primary-foreground,var(--vscode-foreground));
  font-size:12px;line-height:1;
  left:9px;
  top:var(--cc-mark-top,calc(var(--message-padding-top,8px) + 3px));
}[class*="timelineMessage_"][data-cc-tool]:hover .cc-mark,
[class*="timelineMessage_"][data-cc-tool]:focus-within .cc-mark{display:none}
[data-testid="focus-fold-row"] > svg:not(.cc-mark),
[class*="collapsibleToolCallsHeader_"] > svg:not(.cc-mark){display:none!important}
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

let rafPending = false;

function injectStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const el = document.createElement("style");
  el.id = STYLE_ID;
  el.textContent = CSS;
  (document.head || document.documentElement).appendChild(el);
}

// A tool row's mark says *what* ran, not only whether it finished. The tool
// name exists only as text in the host's markup, so `tagToolRows` writes a
// `data-cc-tool` attribute onto each row (and `data-cc-row="think"` onto
// thinking rows) and the attribute rules in MARK_CSS draw the matching glyph.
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
];

function toolKind(name: string): string | null {
  const n = name.trim();
  if (!n) return null;
  for (let i = 0; i < TOOL_KIND.length; i++) {
    if (TOOL_KIND[i][0].test(n)) return TOOL_KIND[i][1];
  }
  return null;
}

function tagToolRows(scope: ParentNode): void {
  let names: NodeListOf<Element>;
  try {
    names = scope.querySelectorAll(TOOL_NAME_SELECTOR);
  } catch {
    return;
  }
  for (let i = 0; i < names.length; i++) {
    const node = names[i] as HTMLElement;
    if (node.dataset.ccTool) continue;
    const kind = toolKind(node.textContent || "");
    if (!kind) continue;
    // The mark paints on the row, so tag the nearest ancestor that owns the
    // rail's ::before rather than the name span itself.
    const row = node.closest('[class*="timelineMessage_"]');
    if (!row || !(row as HTMLElement).dataset) continue;
    (row as HTMLElement).dataset.ccTool = kind;
    markRow(row as HTMLElement);
  }
  // Thinking rows: the host marks them with a toggle/summary class, not a
  // tool name, so they get their own attribute and the ✻ glyph.
  let thinks: NodeListOf<Element>;
  try {
    thinks = scope.querySelectorAll(
      '[class*="thinkingToggle_"],[class*="thinkingSummary_"]',
    );
  } catch {
    return;
  }
  for (let i = 0; i < thinks.length; i++) {
    const row = thinks[i].closest('[class*="timelineMessage_"]');
    if (!row || !(row as HTMLElement).dataset) continue;
    (row as HTMLElement).dataset.ccRow = "think";
    markRow(row as HTMLElement);
  }
  // Fold rows: the counted sentence. Two host variants share the treatment —
  // the focus fold row (data-testid) and the collapsed "Explored" header.
  // Both are zipped against their fold data in document order, which is the
  // order the host renders them in.
  let headers: NodeListOf<Element>;
  try {
    headers = scope.querySelectorAll(
      '[data-testid="focus-fold-row"],[class*="collapsibleToolCallsHeader_"]',
    );
  } catch {
    return;
  }
  for (let i = 0; i < headers.length; i++) {
    const row = headers[i] as HTMLElement;
    if (!row.dataset) continue;
    // Runs on every scan: React restores the official label on re-render, and
    // dressFoldRow writes only when the text differs, so the two settle.
    dressFoldRow(row, i);
  }
}

// Icon paths from Lucide (ISC license) — the same open set cc-haha renders
// through lucide-react. Stroke-based, 24x24, drawn at 13px in the gutter.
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
  think: ["M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z", "M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z", "M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"],
  err: ["M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20Z", "m15 9-6 6", "m9 9 6 6"],
  warn: ["m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 20h16a2 2 0 0 0 1.73-2Z", "M12 9v4", "M12 17h.01"],
  run: ["M21 12a9 9 0 1 1-6.219-8.56"],
  wrench: ["M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"],
};

// Installs or refreshes the gutter icon on a row. `key` picks the glyph,
// `state` the tone class; a row with neither loses its mark. The svg is
// absolutely positioned, so its DOM order among the row's children does not
// matter to the host's layout — and React leaves unknown children alone.
function ensureMark(row: HTMLElement, key: string | null, state: string): void {
  let mark = row.querySelector(":scope > svg.cc-mark") as SVGSVGElement | null;
  if (!key) {
    if (mark) mark.remove();
    return;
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
  // Centre the mark on the row's own text line; publishLine also hands the
  // same offset to the hover chevron through the row's custom property.
  const top = publishLine(row);
  if (top !== null) (mark as HTMLElement).style.top = top + "px";
}

// A row's mark: the attention states outrank the family glyph — a failed row
// must say so before it says what ran. A row with neither keeps no mark.
function markRow(row: HTMLElement): void {
  let state = "";
  let key: string | null = null;
  if (row.className.indexOf("dotFailure_") >= 0) state = "err";
  else if (row.className.indexOf("dotWarning_") >= 0) state = "warn";
  else if (row.className.indexOf("dotProgress_") >= 0) state = "run";
  if (state) key = state;
  else if (row.dataset.ccTool) key = row.dataset.ccTool;
  else if (row.dataset.ccRow) key = row.dataset.ccRow;
  ensureMark(row, key, state);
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
// with no shape. cc-haha's activity header summarizes the run as a sentence
// instead: "Read 2 files, edited 3 files, ran 4 commands". The verb table and
// the two rules that matter are ported from its activityGroupModel: Edit
// counts *files*, not operations (an agent refining one file through five
// Edit calls is one file edited), and tools with no verb keep their own name
// because "used 2 tools" hides which ones.
//
// The data comes from the fold object the host keeps on the row's React
// fiber (props.fold for the focus fold row; an ancestor's fold array for the
// collapsed header). A fold the walk cannot reach keeps the official label.

type FoldMsg = {
  msg?: {
    type?: string;
    content?: Array<{
      content?: { type?: string; name?: string; input?: { file_path?: string } };
      // Host records wrap blocks as {content:...}; our restored records keep
      // them raw. Both shapes reach a fold, so the fields sit on either.
      type?: string;
      durationMillis?: number;
      thinkingDurationMs?: number;
    }>;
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
      return FOLD_KIND[foldFamily(use.name)] || null;
    }
  }
  return null;
}

// The fold rides the row's React fiber. props.fold covers the focus fold row;
// for the collapsed "Explored" header the fold list sits on an ancestor's
// props, so the walk scans the return chain for an array of fold-shaped
// objects. Finding nothing is fine: the row keeps the official label.
function foldForRow(el: Element, headerIndex: number): FoldLike | null {
  const fiberKey = Object.keys(el).find((k) => k.indexOf("__reactFiber$") === 0);
  if (!fiberKey) return null;
  let fiber = (el as Record<string, unknown>)[fiberKey] as
    | { memoizedProps?: Record<string, unknown>; return?: unknown }
    | null;
  for (let hops = 0; fiber && hops < 12; hops++, fiber = fiber.return as typeof fiber) {
    const props = fiber.memoizedProps;
    if (!props || typeof props !== "object") continue;
    const fold = props.fold as FoldLike | undefined;
    if (fold && Array.isArray(fold.messages) && fold.messages.length) return fold;
    for (const key of Object.keys(props)) {
      const value = props[key] as unknown;
      if (
        Array.isArray(value) && value.length > 0 && headerIndex < value.length &&
        (value[headerIndex] as FoldLike)?.messages && typeof (value[headerIndex] as FoldLike).toolCallCount === "number"
      ) {
        return value[headerIndex] as FoldLike;
      }
    }
  }
  return null;
}

// Rewrites one fold row's label to the sentence. The host renders these labels
// through React, which restores them on re-render; the scan runs again and
// writes only when the text differs, so the two reach agreement instead of
// fighting.
// Sums the thinking durations a fold carries. Restored records keep the
// duration under our field name on a raw block; live records keep it under
// the host's name on a wrapped block — the host's own fold builder reads
// only the wrapped shape, which is why a restored thinking-only fold can
// still say a bare "Thinking" after the bridge feeds it durationMillis.
function foldThinking(fold: FoldLike): { ms: number; blocks: number } {
  const messages = fold && Array.isArray(fold.messages) ? fold.messages : [];
  let ms = 0;
  let blocks = 0;
  for (const entry of messages) {
    const msg = entry && entry.msg;
    if (!msg || msg.type !== "assistant" || !Array.isArray(msg.content)) continue;
    for (const block of msg.content) {
      const raw = block && block.content ? block.content : block;
      if (!raw || (raw.type !== "thinking" && raw.type !== "redacted_thinking")) continue;
      blocks++;
      ms += Number(raw.durationMillis) || Number(raw.thinkingDurationMs) || 0;
    }
  }
  return { ms, blocks };
}

// Centre line helper: measures the row's text and publishes --cc-mark-top so
// the hover chevron (a pseudo-element that cannot be measured) shares the
// line. Returns the offset for callers that also position a real mark.
function publishLine(row: HTMLElement): number | null {
  const text =
    row.querySelector("[class*='toolNameText_'],label,[class*='thinkingToggle_'],[class*='thinkingSummary_']");
  if (!text) return null;
  const r = row.getBoundingClientRect();
  const t = text.getBoundingClientRect();
  if (!(t.height > 0 && r.height > 0)) return null;
  const top = Math.round((t.top - r.top + t.height / 2 - 6.5) * 2) / 2;
  row.style.setProperty("--cc-mark-top", top + "px");
  return top;
}

function dressFoldRow(row: HTMLElement, headerIndex: number): void {
  const fold = foldForRow(row, headerIndex);
  if (!fold) {
    publishLine(row);
    return;
  }
  let sentence = foldSentence(fold);
  const label = row.querySelector("label");
  if (!sentence) {
    // A thinking-only fold: no tool_use blocks, so the verb sentence has
    // nothing to say and the host's own label falls back to a bare
    // "Thinking" whenever its wrapped duration never arrives — which is the
    // rule, not the exception, for restored runs. Sum the durations here
    // under either name and say what the block inside says.
    const think = foldThinking(fold);
    if (think.blocks === 1 && think.ms > 0) {
      sentence = "Thought for " + (think.ms < 1000 ? Math.round(think.ms) + "ms" : Math.round(think.ms / 1000) + "s");
    } else if (think.blocks > 1) {
      sentence = "Thought " + think.blocks + " times";
    }
    if (sentence && label && label.textContent !== sentence) label.textContent = sentence;
    if (think.blocks > 0) {
      if (row.dataset.ccRow !== "think") row.dataset.ccRow = "think";
      markRow(row);
    }
  }
  if (sentence && label && label.textContent !== sentence) label.textContent = sentence;
  if (sentence) {
    // The count is now inside the sentence: the collapsed header keeps a bare
    // number in a span, the focus fold row keeps "N tool calls" in one. The
    // chevron renders as an svg, so a plain-text span is always the count.
    for (const child of Array.from(row.children)) {
      if (child.tagName === "SPAN" && (child.textContent || "").trim() !== "") {
        child.textContent = "";
      }
    }
    const kind = foldKind(fold);
    if (kind && row.dataset.ccTool !== kind) row.dataset.ccTool = kind;
    markRow(row);
  }
  // Whatever the label says, the hover chevron needs the measured line.
  publishLine(row);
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
  const msgs = scope.querySelectorAll('[data-testid="assistant-message"]');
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
    const out = hljs.highlight(raw, { language: lang, ignoreIllegals: true });
    code.innerHTML = out.value; // hljs output is entity-escaped; safe to assign
    // The theme variables hang off .hljs; the official element carries only
    // language-*, so without this the tokens render in the inherited color.
    code.classList.add("hljs");
    code.dataset.ccSig = sig;
  } catch {
    /* leave plain on any grammar failure */
  }
}

function scanCode(scope: ParentNode): void {
  const codes = scope.querySelectorAll(
    '[data-testid="assistant-message"] [class*="codeBlockWrapper_"] pre code[class]',
  );
  for (let i = 0; i < codes.length; i++) {
    decorate(codes[i] as HTMLElement);
  }
}

function scan(): void {
  rafPending = false;
  injectStyle();
  injectMarkStyle();
  tagToolRows(document);
  tagRoots(document);
  scanCode(document);
}

function schedule(): void {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(scan);
}

function boot(): void {
  injectStyle();
  injectMarkStyle();
  tagToolRows(document);
  schedule();
  try {
    new MutationObserver(schedule).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  } catch {
    /* body not ready; interval below covers it */
  }
  // Safety net for mutations the observer coalescing misses.
  setInterval(schedule, 1500);
}

// The extension sets `__ccCfMarksOnly` before this bundle runs: with Chat
// Polish off, only the rail marks install — the typography, the highlighter
// and the markdown tagging are skipped, and the observer that drives them
// never starts. With it on, the flag stays 0 and everything runs.
if (!window.__ccChatPolish) {
  window.__ccChatPolish = true;
  const marksOnly = window.__ccCfMarksOnly === 1;
  const start = () => {
    if (marksOnly) {
      injectMarkStyle();
      tagToolRows(document);
      try {
        new MutationObserver(() => tagToolRows(document)).observe(document.body, {
          childList: true,
          subtree: true,
        });
      } catch {
        /* body not ready; interval below covers it */
      }
      setInterval(() => tagToolRows(document), 1500);
    } else {
      boot();
    }
  };
  if (document.body) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
}
