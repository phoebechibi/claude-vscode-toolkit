# Claude Chat Kit

**English** | [简体中文](README.zh-CN.md)

A VS Code extension that enhances the Claude Code chat window: a collapsible
changed-files card with per-file diffs and line counts, plus an on-by-default
polish layer with highlight.js syntax highlighting, language labels,
panel-tuned typography, and scrollable tables.

This is an unofficial extension. It is not affiliated with, endorsed by, or sponsored by Anthropic or Microsoft.

![Changed-files card collapsed at the end of a turn](https://raw.githubusercontent.com/phoebechibi/claude-vscode-toolkit/main/extensions/claude-chat-kit/docs/images/card-collapsed.png)
![Changed-files card expanded, with per-file line counts](https://raw.githubusercontent.com/phoebechibi/claude-vscode-toolkit/main/extensions/claude-chat-kit/docs/images/card-expanded.png)

## What it does

Four independent chat-webview enhancements for the Claude Code native UI:

1. **Changed-files card** — a collapsible **本轮修改文件（N）** card at the end
   of each turn. It lists the files Claude edited since the previous card,
   with a colored status dot, the line counts (`+12 -3`, from
   `git diff --numstat` against `HEAD`), and the same totals in the header.
   Deleted files keep a struck-through name. Clicking a row opens the file;
   the row's own **Review** button opens that file's diff against `HEAD` as a
   plain two-way diff (no file navigator for a single file). The list is
   collapsed by default, so a turn that touched hundreds of files stays one
   line tall. When more than one file changed, the header's **Review** opens
   them together in VS Code's native multi-diff editor, so every listed file
   is covered, including changes made through `Bash`. The multi-diff uses VS
   Code's own file list as a navigator, so a large review is not one long
   scroll (see `claudeChatKit.reviewFileList`). This is a repository
   baseline rather than a per-turn snapshot: uncommitted changes from earlier
   turns in the same file are included, and files outside a repository appear
   as additions. Binary files and files over 2 MB open as plain files instead
   of diffs.
   - **Review also lands in Problems**: each changed hunk becomes one
     Information diagnostic on the new side, source `Claude Chat Kit`, so the
     changes are clickable from the Problems panel as well as inside the diff
     editor (see `claudeChatKit.reviewDiagnostics`).
   - **Explorer badges**: files edited in the current turn carry a `C` badge in
     the Explorer, read from the hook's own state, so the file tree agrees with
     the card without a second source of truth (see
     `claudeChatKit.fileDecorations`).
2. **Compaction no longer loses the transcript** (0.9.0+, on by default) — a
   long session used to reopen with only the turns after its last compaction.
   The transcript the view paints comes from a single call
   (`get_session_request`), and for a session file over 5 MB the host
   deliberately returns only the post-compaction tail. The webview patch wraps
   that call: the missing pre-compaction turns are read back from the same
   session file and spliced in front of the returned messages, so React renders
   them as **ordinary messages** — their own bubbles, timestamps and scroll
   positions, not a widget standing in for them. Turns the view already has are
   matched by message id and never added twice, so a short session is untouched.
   A restored turn carries its text, its thinking and its tool calls with
   their results, so it paints the way it did when it was live — a call with
   no result would read as one that never finished. The fallback block lists
   the calls separately, one muted line per call (`Read src/a.ts`), because
   there they are clearly history rather than a running tool.
   - **The compaction summary is folded**: the summary itself is a `user` line
     on disk (`isCompactSummary`), and the official view paints it as a prompt —
     thousands of words "from you" that you never typed. It now collapses to
     `Compacted summary · Nk characters, written by Claude Code — show it`,
     one click (or Enter/Space) to read; find expands it on the way to a hit.
     Expanded, it is framed as a dashed system panel rather than a bubble, so
     it never reads as something you typed. The recovery path never injects
     those lines; this is our fold on top of what the host serves.
   - **Fallback block**: if rows are still missing — the recovery read fails,
     or a future build trims somewhere else — a collapsed
     **Earlier conversation · N messages before compaction** block sits above
     the first visible turn and lists what is left. It hides itself the moment
     the view has everything, so the two never show the same turn twice.
   - Setting: `claudeChatKit.history` (default on) covers both halves.
   - Neither path sends anything back to the model: Claude still works from the
     compaction summary, so this restores what *you* can see, not what it
     remembers.
3. **Turn rail** (0.9.0+, on by default) — one short bar per prompt on a lane
   down the left edge of the transcript. The bars share their left edge and
   differ in length, and the pointer raises a wave across the two bars beside
   it, so the column reads as a stair-step ramp you can scan rather than a
   uniform stack: the lit bar is the turn at the top of the view and follows
   your scroll, clicking a bar jumps to that turn, and hovering one opens a
   brief card — `Turn N of M`, the prompt's first line as a title, the rest as
   a three-line excerpt. The rail is centred in the panel and capped at 64% of
   its height; a longer session scrolls the lane inside that band (no
   scrollbar) and keeps the current turn in view, and a narrow sidebar drops to
   shorter bars so the hit area stays usable. Turns you have already reached
   fade, so unread ones stand out, and a dashed break marks the edge of the
   recovered pre-compaction half. Tabbing into the rail makes it one tab stop:
   `j`/`k` or `↓`/`↑` walk the turns while `Home`/`End` and `⌘`/`Ctrl` + arrow jump
   to the ends. It appears once a session has two or more turns, follows the
   transcript through re-renders, and disappears with it. Nothing is sent to
   the model and nothing is stored beyond the session.
4. **Back to latest** (0.11.2+, on by default) — the transcript follows new
   output on its own but offers no way back once you scroll away, which in a
   narrow panel means losing your place for good. Scrolling up by about a
   screen raises a small circular arrow button above the composer, clear of
   the input rather than behind it; a click — or Enter/Space while it is
   focused — glides back to the end. Replies that arrived while you were away
   are counted in its tooltip and screen-reader label (`3 new messages — jump
   to the latest`), so the button itself stays a bare arrow. The official
   build has neither the button nor any new-message marker, so this is purely
   additive: nothing is sent to the model.
5. **Edit & rewind this turn** (0.11.5+, on by default) — hover a prompt, open
   its `↰` message actions and pick **Edit & rewind this turn** (above the
   official *Fork conversation from here*). It asks once, then — unlike the
   fork, which branches
   into a new session, this stays here: the session's transcript is cut back to
   the reply before that prompt, the CLI is stopped and relaunched from the
   shortened file, the view re-reads the transcript (the turn disappears from
   the screen, no reopen needed) and the prompt comes back in the composer
   as a draft. The removed turns are saved beside it
   (`<session>.jsonl.rewound-<timestamp>`) first — appending that file back
   restores the transcript — and the cut is verified before anything is
   stopped. Files the turn changed are *not* rolled back — use the
   official *Rewind code to here*, on the forked copy, for that. Off with
   `claudeChatKit.rewindEdit`.
6. **Find in conversation** (0.11.10+, on by default) — `⌘F` / `Ctrl+F` inside
   the chat panel opens a bar over the transcript: case-insensitive search,
   `n/total`, `↑`/`↓` or Enter / Shift+Enter to step through the hits, `×` or
   Escape to close. Highlights use the CSS Custom Highlight API, so no spans are
   injected into the transcript and React re-renders cannot eat them; the bar
   also re-runs while a reply streams, staying on the hit you stepped to, and
   says `3/13 · 2 here` when several hits share one message. A hit
   inside collapsed content (tool output, a folded code block, a thinking
   block, the *Earlier conversation* block, an official *Show more*) opens it on
   the way there, so the jump lands on text rather than on an empty row; a hit
   nothing can reveal is not counted at all. Only the conversation is searched — not
   the composer, not the sidebar — and this `⌘F` stays in the panel instead of
   reaching an editor's find.
7. **Tool rows stay one line tall** (0.11.0+, on by default) — the official
   transcript keeps every tool call's input grid and output preview open, so a
   turn with ten calls fills the panel before the answer begins. Each call now
   shows its header (the tool name plus the argument the official header already
   carries) and a muted one-line excerpt of what it returned; clicking, Enter or
   Space opens the full record. Calls still running have no body yet and are
   left alone, and what you opened survives React re-renders. Text only: no
   timings, because the webview does not expose per-step durations (see
   `claudeChatKit.compactToolRows`).
8. **Chat Polish** (0.5.0+, on by default) — two layers for assistant
   messages:
   - **Real syntax highlighting**: highlight.js v11 (BSD-3-Clause; bundled
     core + ~25 common grammars — TS/JS, Python, JSON, Bash, XML/HTML, CSS,
     Markdown, SQL, YAML, Go, Rust, Java, C/C++/C#, Ruby, PHP, Dockerfile,
     INI/TOML, diff, Kotlin, Swift, PowerShell, plaintext; ~125 KB minified).
     Token colors resolve VS Code's injected theme variables
     (`--vscode-symbolIcon-*`, terminal ANSI) with Light/Dark+ fallback
     palettes and a high-contrast-safe mode. Streaming blocks re-tokenize as
     text arrives; blocks over 50 KB stay plain; unknown fences keep their
     label but are never auto-detected.
   - **Long code blocks fold**: past 20 lines a block shows about twelve with a
     fade at the cut, and its language label becomes `TypeScript · 40 lines` +
     a small triangle; clicking that header (or Enter/Space) opens the block
     again. Shorter blocks are left exactly as they were, and the official copy
     button keeps its place.
   - **Panel-tuned typography**: restrained scale for the narrow side panel
     (14px body / 1.6 line height, small heading steps, modest paragraph
     gaps), a small language label on each code block, subtle block borders
     (official copy button unchanged), minimal scrollable tables, `ch`-based
     ordered-list gutters, and a 13px secondary treatment for thinking
     blocks. No Mermaid, no font changes; user bubbles and tool rows are
     plain text and are never restyled. Toggle with
     `claudeChatKit.chatPolish` or the **Toggle Chat Polish**
     command. Third-party license text: `media/third-party-licenses.txt`.

The extension is self-contained: it has no companion service, no account, and
makes no network requests. Everything it does is described under
[Privacy and side effects](#privacy-and-side-effects).

## Install and requirements

- **VS Code 1.94.0 or newer** (`engines.vscode`).
- The official **Claude Code** extension, `anthropic.claude-code`, installed
  and enabled. It is declared as an `extensionDependency`: this extension
  patches that extension's webview bundle and cannot work without it.
- The feature exists only in the Claude Code **VS Code native UI**. Terminal,
  desktop, and SDK sessions are not affected.
- Install the packaged VSIX from the Extensions view (**... → Install from
  VSIX...**) or from the command line:

  ```sh
  code --install-extension claude-chat-kit-0.11.23.vsix
  ```

- Reload the window after installing, enabling, or disabling the extension
  (**Developer: Reload Window**). The webview patch is only read when the
  chat webview loads.
- Hooks are loaded when a session starts, so new cards appear in new
  sessions.

## Privacy and side effects

Everything runs locally. The extension reads and writes only these local
files (with `CLAUDE_CONFIG_DIR` replacing `~/.claude` when that environment
variable is set):

- **Reads and patches the official bundles.** It asks VS Code which Claude
  Code extension is active (`vscode.extensions.getExtension`), reads
  `webview/index.js` (card, polish, RPC bridges) and `extension.js` (the small
  `cc_review` git helper), and writes them back. Pristine originals are kept
  beside them as `webview/index.js.ccbak` and `extension.js.ccbak`. Files
  without the expected anchors are left untouched. This also works with a
  custom `--extensions-dir` and over Remote-SSH.
- **Publishes the Claude plugin.** It copies `assets/plugin` into the local
  directory marketplace under
  `~/.agents/claude-plugins/personal-marketplace/plugins/claude-chat-kit`
  (or the `installLocation` recorded in `known_marketplaces.json`) and updates
  that marketplace's `.claude-plugin/marketplace.json`.
- **Installs a cached copy.** It copies the plugin into
  `~/.claude/plugins/cache/personal/claude-chat-kit/<version>/`.
- **Writes plugin records.** It writes
  `~/.claude/plugins/installed_plugins.json`,
  `~/.claude/plugins/known_marketplaces.json`, and
  `enabledPlugins` / `extraKnownMarketplaces` in `~/.claude/settings.json`.
  If `settings.json` contains comments, a one-time copy is kept at
  `~/.claude/settings.json.ccf-bak` before the first normalized rewrite.
  Every JSON write is atomic (temp file + rename), and an existing shared file
  that fails to parse is never replaced with a default. Before syncing it
  reads these same files (including `settings.json`) to detect a plugin that
  was disabled or uninstalled in Claude's own plugin UI.
- **Installs a cleanup helper** at
  `~/.claude/hooks/chat-kit-cleanup.cjs`.
- **Reads the session transcript, read-only.** When the chat has dropped
  turns at a compaction boundary, the host patch reads
  `~/.claude/projects/<project>/<session-id>.jsonl` (the same file Claude Code
  writes) to recover them for the **Earlier conversation** block. Only lines
  that are part of the conversation are used: subagent sidechains, the
  compaction summary itself, and tool results are skipped, and user lines are
  kept only when they came from a real prompt. The file is never written to,
  the result is held in memory per session, and nothing is sent anywhere.
  `claudeChatKit.history: false` disables it.
- **Maintains a live-host marker** at
  `~/.claude/hooks/.changed-files-state/hosts.json`, containing the PIDs of
  VS Code extension hosts running this extension (refreshed every 30
  seconds while a window is open). The hook uses it to stay silent when the
  extension is disabled.
- **Enables VS Code's multi-diff file list.** While `reviewFileList` is on and
  you have not set `multiDiffEditor.experimental.fileList` yourself, it is
  written once (global user settings) so the Review panel has a file
  navigator. The extension records that it did this and removes the setting
  again when the feature is disabled or uninstalled. Nothing else in your
  settings is touched.
- **Runs local hooks.** The plugin registers `Stop` and `PostToolUse` hooks
  that run a local Node script on `Write`, `Edit`, `MultiEdit` and
  `NotebookEdit` (and on `Stop`). Hook input arrives on stdin (session id,
  cwd, tool name, file path). The script stores per-session edit entries in
  `~/.claude/hooks/.changed-files-state/<session>.json` (`.lock` files,
  atomic writes, 7-day TTL pruning), checks whether the recorded files still
  exist, and runs read-only `git -C <cwd> rev-parse` and
  `git status --porcelain` to color status badges. It does not read file
  contents or transcripts.
- **Uninstall path.** The standalone cleaner removes these artifacts when
  run manually.

Nothing is uploaded. There are no network calls, no telemetry, and no
analytics.

## Compatibility

This extension depends on private, non-public parts of Claude Code and VS
Code:

- the exact shape of the `anthropic.claude-code` bundles at the anchors inside
  `webview/index.js` (around `sendInput`, `openFile`, `sendRequest`, and
  `requestInit`) and `extension.js` (the `open_file_diffs` case, `fr1`, and the
  `D1` require("vscode") alias used to open a single-file diff);
- the layout of Claude Code's local directory marketplace and its
  `installed_plugins.json`, `known_marketplaces.json`, `settings.json`, and
  plugin hook formats;
- for Chat Polish, the markdown DOM structure (a `span.root_<hash>` whose
  children are block-level hast elements), deliberately not the build's
  hashed CSS-module class names.

Every `anthropic.claude-code` update lays down a fresh `webview/index.js`.
On activation this extension reapplies its append-only segment to the new
bundle. If the anchors disappear, that build is skipped and logged (with a
one-time warning), the card stops rendering and fences degrade to plain JSON
code blocks, while the official Claude panel keeps working normally. Use
**Chat Kit: Re-apply After an Official Extension Update** after an
update, or reload the window.

If Claude Code changes its settings or plugin record schema, the sync skips
that round rather than overwriting a file it cannot parse. If Chat Polish's
DOM tagger no longer matches, the styling layer simply does not apply; it does
not throw.

## Architecture: two synced halves

**Claude side — a native Claude Code plugin.** Activation publishes and
installs `claude-chat-kit@personal` into the user's local directory
marketplace (the same mechanism as `claude-notify@personal`):

- marketplace source: `~/.agents/claude-plugins/personal-marketplace/plugins/claude-chat-kit`
- installed copy: `~/.claude/plugins/cache/personal/claude-chat-kit/<version>/`
- records in `installed_plugins.json` and `enabledPlugins`

The plugin contributes the Stop/PostToolUse hooks, so it can be
enabled/disabled/uninstalled from Claude's own plugin UI independently.
Its script still self-gates at runtime: `CLAUDE_CODE_ENTRYPOINT=claude-vscode`
(terminal/desktop/SDK sessions exit silently) and at least one of the
extension's host processes is alive (`hooks/.changed-files-state/hosts.json`,
30s heartbeat).
Disabling the VS Code extension and reloading therefore mutes the hooks even
before plugin state catches up.

**VS Code side — the bundle patches** (the part Claude plugins cannot do): an
anchor-gated patch of each `anthropic.claude-code-*` bundle that installs the
`window.__ccFileOpen` / `window.__ccReviewFiles` RPC bridges, appends the card
renderer, and (when enabled) appends the Chat Polish segment:

- `/*cc-cf-open-a|b|c|d*/` — RPC bridge injection at the webview anchors.
- `/*cc-changed-files-card-start*/ … end*/` — card renderer IIFE.
- `/*cc-chat-polish-start*/ … end*/` — Chat Polish IIFE (style injection plus
  a MutationObserver that tags the markdown root span `.cc-md` by structure,
  never by the build's hashed CSS-module class names).
- `/*cc-cf-host-case*/` and `/*cc-cf-host-fn*/` — the `cc_review` request case
  and its `git show HEAD:<path>` helper in the host bundle.

Pristine bundles are kept as `webview/index.js.ccbak` and `extension.js.ccbak`;
if a future build changes a bundle shape, that half is skipped and logged,
never patched blind.

The master `claudeChatKit.enabled` setting toggles both card halves
together: on → install/enable plugin + patch; off → disable plugin + restore
bundles (plugin files stay, matching native "disabled" semantics). The
independent `chatPolish` setting only adds/removes the polish segment; it
never touches hooks, plugins, or the card. Toggling either setting repatches
the bundle and prompts for a window reload. Pre-0.2 direct settings.json hook
registrations are migrated away automatically.

`history` (default on) covers the whole recovery: the turns spliced into the
transcript and the fallback **Earlier conversation** block. It is read per
transcript load, so it takes effect on the next session you open — no repatch
and no window reload.

`reviewFileList` (default on) controls only VS Code's multi-diff file
navigator: when it is on and you have not configured
`multiDiffEditor.experimental.fileList`, that setting is written once so
Review gets a file list/tree; turning `reviewFileList` off (or disabling the
feature) removes it again. It never changes the card, the hooks, or the
patches. If you prefer no sidebar in the multi-diff editor, turn the file
navigator off with VS Code's own **Toggle Files** action in the review title
bar; the extension leaves an explicit setting of yours alone.

## Scope

The feature exists only in the Claude Code **VS Code native UI**.

## Commands

- `Chat Kit: Toggle Enabled`
- `Chat Kit: Toggle Chat Polish` — flip the assistant-message
  typography layer independently of the card.
- `Chat Kit: Re-apply After an Official Extension Update` — the
  extension also re-checks automatically at every startup.
- `Chat Kit: Doctor (Anchors, Generation, Backup)` (also listed as
  **Check Compatibility**) — report the installed official Claude Code
  version, whether `webview/index.js` and `extension.js` exist, the hit count
  of every patch anchor, the patch generation on disk versus the one this
  build writes, whether `index.js.ccbak` is still pristine, the card /
  RPC-bridge / host-review markers, the six settings, and whether the Claude
  plugin is installed and enabled. The verdict (`applied`, `not applied`, or
  `incompatible`) is printed to the output channel.
- `Chat Kit: Disable and Restore Everything`

The webview patch needs **Developer: Reload Window** after install/enable/
disable. Hooks are loaded when a session starts, so new cards appear in new
sessions.

## Setting, commands, and what each removes

| Action | Hooks/cards | Plugin files | Webview bundle |
|---|---|---|---|
| Disable plugin in Claude's plugin UI | stop | kept | kept (inert) |
| Setting `enabled` off / Toggle command | stop | kept | restored from `.ccbak` |
| **Disable and Restore Everything** command | stop | **deleted** (plugin, cache, marketplace entry, state) | restored |
| VS Code extension "Disable" switch + reload | stop (no live host) | kept | kept (inert) |
| Uninstall VSIX without restore | stop (extension dir gone) | kept dormant | kept dormant |

**Complete uninstall (zero remnants):** run **Disable and Restore
Everything**, reload, then uninstall the VSIX. If you uninstalled first, the
dormant pieces are harmless (the hook self-mutes) and can be removed with the
standalone cleaner:

```bash
node ~/.claude/hooks/chat-kit-cleanup.cjs
```

It strips the webview patch and the host review helper (only from bundles that
actually carry our markers), then removes the plugin
record/cache/marketplace entry, legacy direct hook
registrations, the state cache and itself. Shared files (other plugins,
notify hooks, marketplace itself) are never touched; existing JSON files that
fail to parse are left alone rather than overwritten. Another extension's
append-only segment (for example claude-ui-tweaks) is preserved, which is why
the surgical strip is preferred over the `.ccbak` copy.

### Enable/disable semantics

- A native disable/uninstall of the plugin performed from Claude's own plugin
  UI is **respected**: later automatic activations do not re-enable or
  reinstall it. Only an explicit VS Code toggle or the Re-apply command does.
- VS Code "Disable" + reload: no extension host registers a live PID in
  `hooks/.changed-files-state/hosts.json`, so the hook self-mutes on its next
  invocation (PIDs are probed with signal 0; dead entries are pruned).
- Settings files are written atomically (tmp + rename); `settings.json`
  comments are backed up once to `settings.json.ccf-bak` before the first
  normalized rewrite.

## Card payload

The Stop hook asks the model to echo one fenced block verbatim:

```changed-files
{"version":2,"cwd":"/abs/cwd","files":[{"p":"rel/path","s":"modified","e":true}]}
```

Files outside the session cwd carry an extra `"a"` with the absolute path.
The v1 shape (`version:1`, `files:[{abs,rel,status,exists}]`, capped at 200
files per card) is still rendered. On an unpatched client the fence degrades
to a plain JSON code block; the renderer replaces every well-formed block
with a card (MutationObserver + interval, so streaming re-renders reconcile).

## Statistics semantics

The card shows files Claude changed via `Write | Edit | MultiEdit |
NotebookEdit` **since the previous card in the same session** (per-session
state in `~/.claude/hooks/.changed-files-state`, 7-day TTL). It does not count
files changed by Bash commands or edited manually — the same boundary the
official Rewind feature uses.

The `+N -M` numbers are the **turn's own** edit sizes, counted by the hook from
the tool inputs, so they survive a commit made in the same turn. An `Edit`
reports only the lines that actually differ (the shared head and tail are
stripped, so a one-line tweak inside a large block is `+1 -1`), repeated edits
to one file add up, and `Write` reports the content it wrote. Anything the hook
cannot see — a file changed through `Bash`, or one touched outside the turn —
falls back to git against `HEAD`, which is why a row can show counts a moment
after the card appears.

## Known limitations

- **Machine-wide gating, not per-window**: the live-host check passes if ANY
  VS Code window on the machine runs the enabled extension, and the webview
  patch is a shared file under `~/.vscode/extensions`. Mixing enabled and
  workspace-disabled windows is therefore not isolated.
- **Path trust**: card rows are rendered from tool-recorded edit events, but
  the JSON fence is produced by the model and is not cryptographically
  authenticated. Clicking only opens a file in the editor (never executes
  anything); paths outside the session cwd are shown as absolute paths.
- **Statistics boundary**: only `Write | Edit | MultiEdit | NotebookEdit`
  tool calls count, matching the official Rewind semantics. Bash edits and
  manual edits are not listed; git status only decorates status badges.
- If a future official build reshapes all three bundle anchors, that version
  is left unpatched (a one-time warning is shown) and fences appear as plain
  JSON blocks until the extension's anchors are updated.
- **Recovered history is display-only**: it restores what the *reader* lost,
  not what the model lost. Claude still works from the compaction summary, so
  referring to it ("as we discussed above") does not feed those turns back into
  the context; resuming the session is what does that.
- **Recovered turns are close to the original, but bounded**: text, thinking
  and tool calls with their results, so a turn reads the way it did — code,
  tables and prose exactly as written (without live syntax-highlight
  decoration from the original turn), tool rows expandable. The bounds exist
  because this is spliced into the transcript on every load, and the view caps
  what it paints at 600 rows: past that it deletes whole classes of rows —
  thoughts first, then tool rows — so restoring more than the ceiling makes the
  reader see *less*. The ceiling itself is a single constant in that bundle, so
  the patch raises it (`claudeChatKit.historyRows`, 1 200 by default, 600 to
  leave it alone) and the budget is shared out per compaction: every segment of
  the history keeps the newest of its tool calls and thoughts — around 260 calls
  and 440 thoughts in total at the default — while conversation text reaches the
  whole session. Arguments are trimmed to 500 characters, results to 240
  and a single thought to 400. Beyond those budgets the turn keeps its text and
  drops the rest, so nothing is painted half-finished.
- **The history arrives a page at a time**: the splice carries the newest page,
  and a *Load earlier conversation* bar above the transcript asks for the next
  one — each click doubles the detail until the row cap is reached. Opening a
  long session costs the same whether it holds two compactions or twenty.
  Deeper than that, session bookkeeping the view never reads (`requestRef`,
  `message.usage`, `thinkingDurationMs` and friends) is left behind — on a
  two-day transcript it was 40% of the payload. The fields that do decide how a
  row paints — `origin`, `is_meta`, `message.model`, `uuid`, `timestamp` — are
  passed through as they sit in the transcript.
- **Recovered turns are read-only**: they are not lines in the live session
  file, so they have no message actions (no Fork, no rewind) and cannot be
  rewound out of the session.
- **Recovery is bounded, not sampled**: everything before the most recent
  compaction boundary is recovered, up to 600 messages / ~400 KB (the same
  600-row ceiling the transcript itself keeps) with each message clamped to
  16 KB. The file is walked backwards from its end in 256 KB chunks and matched
  as bytes before anything is decoded, so the cost is the tail read rather than
  a whole-file parse: ~60–180 ms of async I/O for a 17 MB session and ~0.5 ms
  afterwards (cached by size + mtime, re-read only when the file grows). The
  scan stops at 64 MB or once it has 600 messages.
- **Chat Polish scope**: it styles assistant markdown only — user bubbles and
  tool rows stay untouched — and it does not render Mermaid diagrams. Blocks
  over 50 KB stay plain, and unknown fences keep their label but are never
  auto-detected. The polish tagger recognizes markdown roots by DOM structure
  (`span.root_<hash>` whose children are block-level hast elements), not by
  the per-build hash itself. If a future build changes that component shape,
  the style layer simply does not apply (it never errors); the segment is
  still cleanly removable. Turning the master switch off restores the
  pristine bundle, polish included.

## Development

This extension lives in the `claude-vscode-toolkit` monorepo. From this
directory:

```sh
npm ci
npm run compile    # bundles dist/extension.js and media/chat-polish.js
npm run watch      # rebuild on change
npm run package    # vsce package --no-dependencies
```

`vscode:prepublish` runs `node esbuild.js --production` automatically before
packaging. Packaging must be run after a compile so `media/chat-polish.js`
and `dist/extension.js` are current.

## License

MIT. See [LICENSE](../../LICENSE).

The bundled Chat Polish segment includes highlight.js v11, Copyright (c) 2006
Ivan Sagalaev and contributors, licensed under BSD-3-Clause. The full
third-party license text ships in
[`media/third-party-licenses.txt`](media/third-party-licenses.txt).
