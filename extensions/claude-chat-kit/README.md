# Claude Chat Kit

**English** | [简体中文](README.zh-CN.md)

A VS Code extension for the Claude Code chat window in the VS Code native UI:
one changed-files card per run with per-file diffs and line counts, a stair-step
turn rail, the turns a compaction dropped, in-conversation find, a back-to-latest
button, edit-and-rewind, one-line tool rows, and an optional layer of syntax
highlighting and panel-tuned typography.

This is an unofficial extension. It is not affiliated with, endorsed by, or sponsored by Anthropic or Microsoft.

![Claude Chat Kit in the VS Code native chat: one turn of a conversation, its collapsed one-line tool row, and an expanded Changed files card for math.js (+11)](docs/images/chat-overview.png)

## What it does

### Changed-files card

![The Changed files card expanded below a reply, with the per-file line count and Review link](docs/images/changed-files-card.png)

Each run ends with a collapsed **Changed files (N)** card listing what Claude
changed. A row shows an outline mark for its status (`+` added, a pencil for
modified, `×` deleted, an arrow for renamed, `!` for conflict), the file name,
and its line counts (`+12 −3`); deleted files keep a struck-through name.

- **One card per run, not per reply.** A prompt that keeps working — a
  background subagent, a queued continuation — is held and merged into a single
  card under the final reply, with each file's segments added together. The old
  per-reply behaviour is available as `claudeChatKit.cardPerTurn`.
- **The counts are the turn's own edits.** The local hook counts them from the
  tool inputs, so a commit made in the same turn does not erase them. `Edit`
  counts only the lines that actually differ (a one-line tweak inside a large
  block is `+1 −1`), repeated edits to one file add up, and `Write` counts the
  content it wrote. Files the hook cannot see fall back to git, which is why a
  row can gain its counts a moment after the card appears.
- **What counts:** files changed through `Write`, `Edit`, `MultiEdit` and
  `NotebookEdit`. Files deleted through `Bash` are reconciled against a
  per-session worktree baseline at `Stop`, so they appear struck through with
  the line count git remembers. Other `Bash` edits, codegen scripts and manual
  edits are not listed; they still show up in the diff Review opens.
- **Review.** Clicking a row opens the file. The row's **Review** opens that
  file's diff against `HEAD`; the header's **Review** opens every changed file
  in VS Code's native multi-diff editor, with its file list as the navigator
  (`claudeChatKit.reviewFileList`). Files over 2 MB and binary files open as
  plain files instead of diffs.
- **Problems integration.** With `claudeChatKit.reviewDiagnostics` on, each
  changed hunk also becomes one Information diagnostic on the new side, source
  `Claude Chat Kit`, so the changes are clickable from the Problems panel.
- **Explorer badges.** With `claudeChatKit.fileDecorations` on, files edited in
  the current turn carry a `C` badge in the Explorer, read from the hook's own
  state and cleared when the next turn begins.

The card is delivered by the local hook, not by the model: the payload is
written beside the session's edit state and the patched page fetches it, so no
extra model turn is spent asking the model to echo a JSON block. A fenced
payload is kept only as a fallback for a page that cannot fetch. On a page that
can, a stale fence the model writes from old context is folded away instead of
becoming a second card.

### Restored history across compactions

A long session can reopen with only the turns after its last compaction. The
webview patch reads the missing turns back from the session's transcript
whatever the transcript's size — Claude Code 2.1.332 ends its own backward walk
at the compaction boundary, so a session under 5 MB loses its older half too —
and splices them in front of the messages the host returned, so React paints them as
ordinary messages with their own bubbles, timestamps and scroll positions. Turns
the view already has are matched by uuid and never added twice.

Restored turns keep their text, thinking and tool calls with their results, so a
turn reads the way it did when it was live rather than as a summary widget. The
compaction summary itself is folded into a single
`Compacted summary · Nk characters, written by Claude Code — show it` line, so
thousands of words written by Claude are not painted as a prompt you typed.

History arrives a page at a time: a **Load earlier conversation** bar asks for
the next page, and each click doubles the detail until the row cap is reached.
The bar sits at the top of the transcript and disappears once the transcript
has everything. `claudeChatKit.historyRows` raises the view's own row cap
(default 1200, 600 leaves the official limit alone). If rows are still missing,
a collapsed **Earlier conversation · N messages before compaction** block lists
what remains and hides itself once the view has everything.

This is display-only. Claude still works from the compaction summary, so these
turns are restored for the reader, not for the model; the restored turns are
read-only and have no message actions.

### Turn rail

A lane down the transcript's gutter draws one short bar per prompt.
The bars share their edge and differ in length, and the pointer raises a
wave across the two bars beside it, so the column reads as a stair-step ramp.
The lit bar follows the top of the view; clicking a bar jumps to that turn;
hovering shows `Turn N of M`, the prompt's first line, and a three-line excerpt.
Turns already reached fade, and a dashed break marks the edge of the recovered
pre-compaction half.

The rail is centred in the panel and capped at 64% of its height; a longer
session scrolls the lane inside that band and keeps the current turn in view.
Tabbing into the rail makes it one tab stop: `j`/`k` or `↓`/`↑` walk the turns,
`Home`/`End` and `⌘`/`Ctrl` + arrow jump to the ends.

In the new look the lane runs down the transcript's right edge (its rows start
at the dot column, so a lane on the left would paint over the prompts), and
the bars grow inward from that edge.

### Activity marks in the transcript

The gutter marks on each row say what ran, not only whether it finished: a
terminal for a command, a page for a read, `+` for a write, a pencil for an
edit, a lens for a search, a bot for a subagent, a globe for the web, a box for
a skill, a list for todos, a brain for thinking (including a thinking-only
fold such as *Thought for 1s*), and a speech bubble for the assistant's prose
rows. Failure and running states
outrank the kind mark — red `×` for failed and a spinning blue mark while
running — because a failed row must say so first. A collapsed run of tool calls
is summarised as a sentence (`Read 5 files, searched 2 patterns, found files`),
not a bare count.

The marks are installed even when `claudeChatKit.chatPolish` is off, so turning
off the typography layer does not bring back the old coloured dots.

### Back to latest

Scrolling up by about a screen raises a small circular arrow button above the
composer, clear of the input rather than behind it. Clicking it, or pressing
Enter/Space while it is focused, glides back to the end. Replies that arrived
while you were away are counted in its tooltip and screen-reader label
(`3 new messages — jump to the latest`); the button itself stays a bare arrow.

The new look ships its own button for this, so this one stands down there —
two arrows over one composer said the same thing twice.

### Prompt bubbles

In the classic look, a sent prompt hugs its text and sits at the right edge of
the transcript, the way a sent message reads in a chat, instead of spanning the
full width (up to 85% of the panel). The prompt row is taken out of the official
sticky header and its gradient cap, so the bubble stays in the flow of the
conversation. Its action row sits underneath the bubble and fades in on
hover or keyboard focus: **Copy**, the official `↰` message actions, and
**Expand** when the prompt scrolls inside its height cap. The space under the
bubble is reserved for the row, so it never paints over the first line of the
assistant reply, that strip is part of the hover target, and the row stays
live for a moment after the pointer leaves so it can actually be clicked. Copy takes the prompt
text only — the official *Show more* control and attachment chips are not part
of it — and confirms on the button itself. Expand lifts the cap so the whole
prompt is readable; a prompt that already fits keeps the slot empty. The `↰`
menu keeps its fork / rewind entries and opens below the footer.

The **new look** keeps the official prompt as shipped: its rounded full-width
"document" with the stamp and sender line, and the official action row that
comes with it. A right-hugging bubble was tried there and dropped — the
document's text is a shrink-wrapped block span, so a fit-content hug collapses
to one CJK character per line. Only two layout facts are applied there: the row
leaves the official sticky header (so the prompt scrolls with the conversation
instead of floating over the reply), and the sender line is not sticky inside
the document. Taking the row out of sticky also means dropping the pin offset
the host pins onto a long, folded prompt, so a prompt that runs past its fold
height cannot climb up over the tail of the reply above it. **Copy** and
**Expand** are part of the classic-look bubble layer and do not appear in the
new look.

### Edit & rewind this turn

Hover or focus a prompt, open its `↰` message actions under the bubble and
choose **Edit & rewind this turn** (above the official fork entry). It asks
once, then cuts the session transcript back to the reply before that prompt,
stops and relaunches the CLI from the shortened file, reloads the view, and
puts the prompt back in the composer as a draft.

The entry is placed by the menu's own structure, not by the official wording,
so a rename on Anthropic's side (2.1.337 renamed *Fork conversation from here*
to *Fork session from here*) does not remove it again.

The removed turns are saved beside the transcript
(`<session>.jsonl.rewound-<timestamp>`) first; appending that file back restores
them. The cut is verified before anything is stopped, and the backup is pruned
after 7 days. Files the turn changed are **not** rolled back — use the official
*Rewind code to here* on a forked copy for that. Off with
`claudeChatKit.rewindEdit`.

### Find in conversation

`⌘F` / `Ctrl+F` inside the chat panel opens a bar over the transcript:
case-insensitive search, `n/total`, `↑`/`↓` or Enter / Shift+Enter to step
through hits, `×` or Escape to close. Highlights use the CSS Custom Highlight
API, so no spans are injected into the transcript and React re-renders cannot
eat them. The bar re-runs while a reply streams, keeping the hit you stepped to,
and says `3/13 · 2 here` when several hits share one message.

A hit inside collapsed content (tool output, a folded code block, a thinking
block, an official *Show more*, the *Earlier conversation* block) is opened on
the way there; anything that cannot be revealed is not counted at all. Only the
conversation is searched — not the composer or the sidebar.

### One-line tool rows

The official transcript keeps every tool call's input grid and output preview
open, so a turn with ten calls fills the panel before the answer begins. Each
call now shows its header, the duration paired from the transcript
(`· 1.2s`, omitted when there is no result), and a muted one-line preview;
clicking, Enter or Space opens the full input and output. Calls still running
stay expanded. What you opened survives React re-renders. Off with
`claudeChatKit.compactToolRows`.

### Chat Polish

An optional layer for assistant messages, on by default:

- **Real syntax highlighting** with highlight.js v11 (BSD-3-Clause; bundled
  core plus about 25 common grammars). Token colours resolve VS Code's injected
  theme variables with Light/Dark+ fallbacks and a high-contrast-safe mode.
  Streaming blocks re-tokenize as text arrives. Blocks over 50 KB stay plain;
  unknown fences keep their label but are never auto-detected. The colours are
  painted over the text the chat already rendered rather than replacing it, so
  the block's own content stays exactly as Claude Code drew it.
- **Long code blocks fold.** Past 20 lines a block shows about twelve with a
  fade at the cut, and its language label becomes `TypeScript · 40 lines` with
  a small triangle; clicking the header (or Enter/Space) opens it again. The
  official copy button keeps its place.
- **Panel-tuned typography** for the narrow side panel: a restrained scale
  (14px body / 1.6 line height), small heading steps, modest paragraph gaps,
  a language label on each code block, subtle block borders, compact scrollable
  tables, `ch`-based ordered-list gutters, and a 13px treatment for thinking
  blocks.

The polish layer styles assistant markdown only; the prompt-bubble layout
above comes from the card layer, and Mermaid diagrams are not rendered. Toggle
with `claudeChatKit.chatPolish` or **Chat Kit: Toggle Chat Polish**.
Third-party license text: `media/third-party-licenses.txt`.

### Template tab

A pinned Claude tab in a locked editor group can act as a launcher. While that
tab is still empty, the first prompt typed into it is not run there: the
extension opens a fresh conversation tab right after the pinned one, in the same
locked group, and starts answering there, leaving the pinned tab blank for the
next question.

It fires only when that tab is the single still-empty Claude tab in the window.
Prompts with attachments or a selected editor text, and any window with other
blank Claude tabs, run in place. Off with `claudeChatKit.templateTab`; takes
effect immediately.

When **Claude Cockpit** is installed and loaded, the new tab also brings its
Context view to the front: revealed and expanded where you have placed it,
without taking keyboard focus from the new tab. A window without Cockpit, or
with an older build that has no such view, is left alone. Off with
`claudeChatKit.revealContextPanel`; takes effect immediately.

### Copy Session ID

**Chat Kit: Copy Session ID** in the Claude tab's right-click / `···` menu
copies the focused session's id.

### Session trajectory panel

The `$(git-commit)` button in an editor's title bar — also in the editor
right-click menu, in the Claude panel's right-click menu, and as **Chat Kit:
Open Session Trajectory** — opens a split panel that lays the workspace's Claude
Code transcripts out as a ledger, one line per event: your prompts, the
responses with their token counts and stream duration, one line per tool call
with its result (failures in red), and the harness-injected context between
turns. Rows group into collapsible **Turn N** sections whose headers carry
the turn's own aggregates (`1 call · in 25k · out 239 · 3 tools · 29m58s`),
and one button folds or unfolds every turn.

A three-lane minimap — input, model, tools — lays the whole loaded session
out above the ledger: failed calls keep full-height red marks, a focus band
tracks the visible rows, and clicking anywhere jumps to that row. A toggle
sizes the spans by call duration instead of equal width, so slow calls stand
out. A stats line totals the responses and tokens, the filter box shows
`shown/total`, highlights its matches inside the rows and cycles them with
Enter, and a toggle folds the tool rows away. Click a row for the full record
in the pane on the right: **Overview** (a meta table plus a body preview),
**Input** and **Result** for tool calls, **Preview** for response text with
the thinking folded above it — a tool chip there jumps to the call — and
**Raw**, the JSONL record exactly as stored. The tab set follows the row
kind, Esc closes the pane, and the minimap names the row under the cursor as
you hover it. A dropdown at the top picks
between the workspace's recent sessions — newest conversation first, by the
time the conversation itself last moved rather than by the file's timestamp —
and the panel opens on the session whose Claude tab is in front; when no Claude
tab is open it opens the newest one. Only a front tab with no session yet (a
blank one) or one from another workspace leaves the panel empty — and it says
which of the two it is. The open
session is followed live: a poll reads only the bytes the transcript appended,
so a running turn grows in place.

A tool call that spawned Task subagents lists them in its detail — labelled
by the prompt each was handed — and opening one stacks its transcript on top
of the session's, with a Back button in the toolbar. The detail pane's left
edge drags to resize (double-click resets), and a **Reveal in chat** button
brings the Claude Code panel tab to the front; it does not scroll to the
message, which would require patching the official webview bundle, and the
patch surface stays untouched.

The ledger reads `~/.claude/projects/<project>/<session>.jsonl` the same way
the restored-history feature does — read-only and local, nothing leaves the
machine. Raw API request capture is out of reach here: the official CLI does
not record raw requests.


## Install and requirements

- **VS Code 1.140.0 or newer** (`engines.vscode` is `^1.140.0`).
- The official **Claude Code** extension, `anthropic.claude-code`, installed
  and enabled. It is declared as an `extensionDependency`: this extension
  patches that extension's webview and host bundles and cannot work without it.
- The Claude Code **VS Code native UI**. Terminal, desktop and SDK sessions are
  not affected.

From a packaged VSIX (Extensions view → **... → Install from VSIX...**), or:

```sh
code --install-extension claude-chat-kit-<version>.vsix
```

Each release's `.vsix` is on
[GitHub Releases](https://github.com/phoebechibi/claude-vscode-toolkit/releases).
Once the extension is listed in the Marketplace or Open VSX,
`code --install-extension phoebechibi.claude-chat-kit` does the same.

Reload the window after installing, enabling or disabling the extension
(**Developer: Reload Window**): the webview patch is read when the chat webview
loads. Hooks are loaded when a session starts, so new cards appear in new
sessions. To install, confirm, or later remove this extension, the repository's
[install and uninstall guide](https://github.com/phoebechibi/claude-vscode-toolkit/blob/main/docs/install-and-uninstall.md)
collects the order to do it in.

## Settings

All settings live under `claudeChatKit`.

| Setting | Default | What it does | Applies |
| --- | --- | --- | --- |
| `claudeChatKit.enabled` | `true` | Master switch for the card, plugin and patches. Off restores the original bundles and the polish layer too. | Reload |
| `claudeChatKit.chatPolish` | `true` | Syntax highlighting, code folding and panel-tuned typography for assistant messages. Off leaves the activity marks installed. | Reload |
| `claudeChatKit.compactToolRows` | `true` | Collapse each tool call to its header, duration and a one-line preview. | Reload |
| `claudeChatKit.cardPerTurn` | `false` | Show a card after every reply instead of one card per run. | Reload |
| `claudeChatKit.history` | `true` | Restore turns dropped by compaction and show the *Earlier conversation* fallback. | Next transcript load |
| `claudeChatKit.historyRows` | `1200` | Row ceiling the transcript may hold before the view starts deleting rows. `600` keeps the official limit. | Reload |
| `claudeChatKit.rewindEdit` | `true` | Add **Edit & rewind this turn** to a sent message's actions menu. | Reload |
| `claudeChatKit.templateTab` | `true` | Let a pinned, empty Claude tab in a locked group launch a fresh conversation instead of running the prompt in place. | Immediately |
| `claudeChatKit.revealContextPanel` | `true` | When that new conversation tab opens, reveal Claude Cockpit's Context view if the extension is installed and loaded, without taking keyboard focus. | Immediately |
| `claudeChatKit.reviewDiagnostics` | `true` | Publish each reviewed hunk as an Information diagnostic in the Problems panel. | Per review |
| `claudeChatKit.reviewFileList` | `true` | Enable VS Code's multi-diff file list so Review gets a clickable navigator. Only set when you have not configured that VS Code setting yourself. | Immediately |
| `claudeChatKit.fileDecorations` | `true` | Mark files edited in the current turn with a `C` badge in the Explorer. | Immediately |

## Commands

| Command | What it does |
| --- | --- |
| **Chat Kit: Toggle Enabled** (`claudeChatKit.toggle`) | Flip `claudeChatKit.enabled`. |
| **Chat Kit: Toggle Chat Polish** (`claudeChatKit.togglePolish`) | Flip the typography and highlighting layer alone. |
| **Chat Kit: Re-apply After an Official Extension Update** (`claudeChatKit.reapply`) | Re-sync the installed Claude Code bundles and report what was patched. Activation also checks automatically. |
| **Chat Kit: Check Compatibility** (`claudeChatKit.checkCompatibility`) | One-line verdict: applied, not applied yet, or incompatible with this Claude Code build. |
| **Chat Kit: Doctor (Anchors, Generation, Backup)** (`claudeChatKit.doctor`) | Report the installed Claude Code version, anchor hit counts, patch generation, backup state, settings and plugin state. Details go to the **Claude Chat Kit** output channel. |
| **Chat Kit: Copy Session ID** (`claudeChatKit.copySessionId`) | Copy the focused session's id. |
| **Chat Kit: Open Session Trajectory** (`claudeChatKit.sessionHistory`) | Open the session trajectory ledger for the focused editor's workspace in a split panel. Also on every editor's title bar (`$(git-commit)`), the editor right-click menu, and the Claude panel's right-click menu. |
| **Chat Kit: Disable and Restore Everything** (`claudeChatKit.restore`) | Turn the feature off, restore the bundles, and remove the plugin, cache, marketplace entry and state. |

After a Claude Code update, run **Chat Kit: Re-apply After an Official Extension
Update** (or reload the window). Activation re-runs automatically.

## Privacy and side effects

Everything runs locally. There is no telemetry, no analytics, and no network
request. The extension reads and writes only these local files (with
`CLAUDE_CONFIG_DIR` replacing `~/.claude` when that environment variable is
set):

- **The official bundles.** It asks VS Code which Claude Code extension is
  active, reads `webview/index.js` (card, polish and RPC bridges) and
  `extension.js` (the `cc_review` git helper and the card/history/tool-time
  requests), and writes them back. Pristine originals are kept beside them as
  `webview/index.js.ccbak` and `extension.js.ccbak`. Files without the expected
  anchors are left untouched.
- **A Claude Code plugin.** It copies `assets/plugin` into the local directory
  marketplace under
  `~/.agents/claude-plugins/personal-marketplace/plugins/claude-chat-kit` (or
  the `installLocation` recorded in `known_marketplaces.json`), installs a
  cached copy under `~/.claude/plugins/cache/personal/claude-chat-kit/<version>/`,
  and updates `installed_plugins.json`, `known_marketplaces.json` and the
  `enabledPlugins` / `extraKnownMarketplaces` entries in
  `~/.claude/settings.json`. If `settings.json` contains comments, a one-time
  copy is kept at `~/.claude/settings.json.ccf-bak` before the first normalized
  rewrite. Every JSON write is atomic (temp file + rename), and a shared file
  that fails to parse is never replaced with a default.
- **Hook state.** The plugin runs a local Node script on `SessionStart`,
  `PostToolUse` (`Write`, `Edit`, `MultiEdit`, `NotebookEdit`) and `Stop`. Hook
  input arrives on stdin. The script stores per-session edit entries, deleted-
  path baselines and pending card payloads under
  `~/.claude/hooks/.changed-files-state/` (session files, `.cards.json`,
  `capability.json`, `hosts.json`, `template.log`; atomic writes, 7-day TTL).
  The plugin script runs read-only `git rev-parse` and
  `git status --porcelain` in the session's working directories; the host patch
  runs `git show HEAD:<path>` and `git diff --numstat` only when you open a
  review. The hook does not read file contents or transcripts.
- **The session transcript, read-only.** The host patch and the hook read
  `~/.claude/projects/<project>/<session-id>.jsonl` to restore history, pair
  tool durations, name a card's turn, and decide whether a template tab is
  still blank. The session trajectory panel reads the same transcripts to project
  the ledger; only the newest bytes are polled while it is open. The file is
  never written to. **Edit & rewind** is the one exception: it cuts the
  current session's transcript and first saves the removed turns beside it as
  `<session>.jsonl.rewound-<timestamp>` (pruned after 7 days).
- **A cleanup helper** at `~/.claude/hooks/chat-kit-cleanup.cjs`.
- **One VS Code setting.** While `reviewFileList` is on and you have not set
  `multiDiffEditor.experimental.fileList` yourself, it is written once (global
  user settings) and removed again when the feature is disabled or uninstalled.
- **Diagnostics.** The extension's own output channel, plus a page-side log at
  `os.tmpdir()/claude-chat-kit.log` and template verdicts at
  `hooks/.changed-files-state/template.log`. There is no `console` sink in the
  patched webview.

Nothing is uploaded.

## New look

Claude Code 2.1.339's `claudeCode.newLook` changes the chat page's skeleton.
The extension follows the page's `data-look="new"` in that mode:

- the transcript marks move onto the new look's own dot column (20px row
  padding, dot at 3px), follow the host's 16px indent inside an open group,
  and the official dot's ring and glow are reset with its size;
- its connecting gutter rail is not drawn;
- the turn rail moves to the transcript's right edge, where its bars grow
  inward;
- the prompt-bubble layer stands down for the new look's own full-width
  prompt rendering (the official prompt is kept as shipped);
- the extension's back-to-bottom button stands down for the official one;
- the tool rows fold exactly as in the old look: one closed line per call,
  the whole record behind a click.

The changed-files card is identical in both looks.

## Compatibility

This extension depends on private, non-public parts of Claude Code and VS Code,
and it is version-fragile by design. It is built for the VS Code native UI's
webview and host bundles only.

What it relies on:

- The official extension id `anthropic.claude-code`, resolved through
  `vscode.extensions.getExtension`, and the `webview/index.js` and
  `extension.js` inside its extension path.
- Anchors that stay stable across a re-minified build: protocol message names,
  method names, component props, official UI copy, object key sets, and the end
  of the file. The extension deliberately does not anchor on minified local
  variable names.
- The markdown DOM structure for Chat Polish (a block-level markdown root with
  block children), not the build's hashed CSS-module class names.
- Claude Code's local directory marketplace layout, `installed_plugins.json`,
  `known_marketplaces.json`, `settings.json` and hook format.

Every `anthropic.claude-code` update lays down fresh bundles. Activation
reapplies the append-only segment to the new build, and an
`extensions.onDidChange` hook catches an auto-update while the window is open.
If an anchor disappears, that feature is skipped and logged: the card falls
back to a JSON block or stops rendering, while the official Claude panel keeps
working. The patch is rejected before writing if the result fails a syntax
check, and a patched bundle is committed atomically.

Use **Chat Kit: Doctor** after an update. It reports anchor hits, the
generation on disk versus the one this build writes, and whether the `.ccbak`
is still pristine.

## How it works

The extension has two synced halves:

- **A Claude Code plugin** publishes the local hooks that record edits and
  write card payloads. It self-gates on `CLAUDE_CODE_ENTRYPOINT=claude-vscode`
  and on at least one live VS Code host PID in `hosts.json`, so terminal,
  desktop and SDK sessions stay silent. A plugin disabled from Claude's own
  plugin UI is respected; later activations do not re-enable it.
- **Bundle patches** install the RPC bridges, the card renderer, the Chat
  Polish and activity-mark payload, and the host request handlers. Each segment
  is delimited by its own marker comments and is removed by splicing the
  segment out, so another patcher's segment — notably **Claude UI Tweaks** — is
  preserved. Pristine originals are kept as `.ccbak`.

The master switch `claudeChatKit.enabled` toggles both halves together. The
independent settings only add or remove their own piece.

## Enable, disable and uninstall

| Action | Hooks and cards | Plugin files | Bundles |
| --- | --- | --- | --- |
| Disable the plugin in Claude's plugin UI | stop | kept | kept (inert) |
| `claudeChatKit.enabled` off / **Toggle Enabled** | stop | kept | restored from `.ccbak` |
| **Chat Kit: Disable and Restore Everything** | stop | **deleted** (plugin, cache, marketplace entry, state) | restored |
| VS Code's **Disable** on the extension + reload | stop | kept, disabled | restored on the next window |
| Uninstall the VSIX without restoring | stop | kept dormant | restored on the next window |

VS Code's **Disable** does not call an extension's `deactivate()` — the code
stops at the next window start. The patched Claude Code host therefore carries
a small guard: when it starts and this extension is no longer in VS Code's
registry, it runs the cleanup helper's `--soft` mode, which strips both
patches, flips the plugin's enabled flag off and withdraws the page's
capability claim, then offers a reload. Plugin files stay, so re-enabling the
extension puts everything back.

If you uninstall the VSIX first, the same guard restores the chat on the next
window; the dormant Claude-side pieces can be removed afterwards with the
standalone cleaner:

```sh
node ~/.claude/hooks/chat-kit-cleanup.cjs
```

It strips the webview patch and host helper only from bundles that carry this
extension's markers, then removes the plugin record, cache, marketplace entry,
legacy hook registrations, the state cache and itself. Shared files are never
touched, and another extension's marked segment is preserved. Run it with
`--soft` to do only the revert half (patches, plugin flag, capability claim)
and keep the installed files — that is the mode the host guard uses.

## Known limitations

- **The card counts edit tools, not everything.** Only
  `Write`/`Edit`/`MultiEdit`/`NotebookEdit` calls are recorded, plus files
  deleted through `Bash` via the worktree baseline. Other `Bash` edits, codegen
  and manual edits do not appear as rows, and files already dirty before the
  turn are not counted. A card showing 4 next to a commit touching 5 is usually
  a change made through `Bash` (`npm version`, a build script) or a file that
  was already modified.
- **Path trust.** Card rows normally come from the hook's recorded edit events.
  In the legacy fallback the model produces the JSON fence, which is not
  cryptographically authenticated. Clicking a row only opens a file; nothing is
  executed. Paths outside the session's working directory are shown as
  absolute paths.
- **Machine-wide gating, not per-window.** The webview patch is a shared file
  under the extensions directory, and the live-host check passes if any enabled
  window is running. Mixing enabled and workspace-disabled windows on one
  machine is therefore not isolated.
- **Restored history is display-only.** It restores what the reader lost, not
  what the model lost. Claude still works from the compaction summary, so
  referring to an earlier turn does not feed it back into context. Restored
  turns are read-only and have no message actions.
- **Restored history is bounded.** The view paints at most `historyRows` rows
  and deletes whole classes of rows past that ceiling (thoughts first, then
  tool rows), so restoring more than the ceiling would show less. History is
  shared out per compaction segment, and very old tool calls or thoughts may be
  dropped while their text remains. Arguments and results are truncated.
- **The summary is folded, not removed.** The compaction summary is still a
  `user` line on disk; the extension only collapses its rendering.
- **Chat Polish scope.** It styles assistant markdown only; the prompt-bubble
  layout comes from the card layer that draws the transcript chrome. Mermaid is
  not rendered; blocks over 50 KB stay plain; unknown fences keep their label
  but are not auto-detected.
- **Rewind does not roll back files.** It edits the conversation transcript and
  restarts the session. Use the official *Rewind code to here* on a forked copy
  to restore the working tree. A transcript that no longer contains the anchor
  is refused before anything is stopped.
- **Template tab gates.** It only fires for the single still-empty Claude tab
  in a pinned, locked group. Attachments, a selected editor text, other blank
  Claude tabs, or the setting being off all run the prompt in place.
- **Find limits.** Only the conversation is searched, and one search stops
  counting after 400 hits.
- **Version fragility.** If a future Claude Code build changes a protocol name
  or an official label the anchors use, that feature degrades until the
  extension is updated. The official panel keeps working; the doctor and output
  channel name what was skipped.

## Development

This extension lives in the `claude-vscode-toolkit` monorepo. From this
directory:

```sh
npm ci
npm run compile    # bundles dist/extension.js, media/chat-polish.js and media/ledger-panel.js
npm run watch      # rebuild on change
npm run typecheck
npm test           # node suites, no VS Code needed
npm run package    # vsce package --no-dependencies
```

`vscode:prepublish` runs the production build automatically before packaging.
Packaging must follow a compile so `media/chat-polish.js`,
`media/ledger-panel.js` and `dist/extension.js` are current. Build one
extension at a time; there is no workspace tooling.

## License

MIT. See [LICENSE](LICENSE).

The bundled Chat Polish segment includes highlight.js v11, Copyright (c) 2006
Ivan Sagalaev and contributors, licensed under BSD-3-Clause, and Lucide icon
path data licensed under ISC. The full third-party license text ships in
[`media/third-party-licenses.txt`](media/third-party-licenses.txt).
