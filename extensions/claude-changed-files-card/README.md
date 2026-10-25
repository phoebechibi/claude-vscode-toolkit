# Claude Changed Files Card

**English** | [简体中文](README.zh-CN.md)

A VS Code extension that adds a collapsible changed-files card to Claude Code
chat, plus an on-by-default chat polish layer with highlight.js syntax
highlighting, language labels, panel-tuned typography, and scrollable tables.

This is an unofficial extension. It is not affiliated with, endorsed by, or sponsored by Anthropic or Microsoft.

![Changed-files card collapsed at the end of a turn](https://raw.githubusercontent.com/phoebechibi/claude-vscode-toolkit/main/extensions/claude-changed-files-card/docs/images/card-collapsed.png)
![Changed-files card expanded, with per-file status badges](https://raw.githubusercontent.com/phoebechibi/claude-vscode-toolkit/main/extensions/claude-changed-files-card/docs/images/card-expanded.png)

## What it does

A VS Code extension with two independent chat-webview enhancements for the
Claude Code native UI:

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
   scroll (see `claudeChangedFilesCard.reviewFileList`). This is a repository
   baseline rather than a per-turn snapshot: uncommitted changes from earlier
   turns in the same file are included, and files outside a repository appear
   as additions. Binary files and files over 2 MB open as plain files instead
   of diffs.
2. **Chat Polish** (0.5.0+, on by default) — two layers for assistant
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
   - **Panel-tuned typography**: restrained scale for the narrow side panel
     (14px body / 1.6 line height, small heading steps, modest paragraph
     gaps), a small language label on each code block, subtle block borders
     (official copy button unchanged), minimal scrollable tables, `ch`-based
     ordered-list gutters, and a 13px secondary treatment for thinking
     blocks. No Mermaid, no font changes; user bubbles and tool rows are
     plain text and are never restyled. Toggle with
     `claudeChangedFilesCard.chatPolish` or the **Toggle Chat Polish**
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
  code --install-extension claude-changed-files-card-0.7.0.vsix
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
  `~/.agents/claude-plugins/personal-marketplace/plugins/changed-files-card`
  (or the `installLocation` recorded in `known_marketplaces.json`) and updates
  that marketplace's `.claude-plugin/marketplace.json`.
- **Installs a cached copy.** It copies the plugin into
  `~/.claude/plugins/cache/personal/changed-files-card/<version>/`.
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
  `~/.claude/hooks/changed-files-card-cleanup.cjs`.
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
**Changed Files Card: Re-apply After an Official Extension Update** after an
update, or reload the window.

If Claude Code changes its settings or plugin record schema, the sync skips
that round rather than overwriting a file it cannot parse. If Chat Polish's
DOM tagger no longer matches, the styling layer simply does not apply; it does
not throw.

## Architecture: two synced halves

**Claude side — a native Claude Code plugin.** Activation publishes and
installs `changed-files-card@personal` into the user's local directory
marketplace (the same mechanism as `claude-notify@personal`):

- marketplace source: `~/.agents/claude-plugins/personal-marketplace/plugins/changed-files-card`
- installed copy: `~/.claude/plugins/cache/personal/changed-files-card/<version>/`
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

The master `claudeChangedFilesCard.enabled` setting toggles both card halves
together: on → install/enable plugin + patch; off → disable plugin + restore
bundles (plugin files stay, matching native "disabled" semantics). The
independent `chatPolish` setting only adds/removes the polish segment; it
never touches hooks, plugins, or the card. Toggling either setting repatches
the bundle and prompts for a window reload. Pre-0.2 direct settings.json hook
registrations are migrated away automatically.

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

- `Changed Files Card: Toggle Enabled`
- `Changed Files Card: Toggle Chat Polish` — flip the assistant-message
  typography layer independently of the card.
- `Changed Files Card: Re-apply After an Official Extension Update` — the
  extension also re-checks automatically at every startup.
- `Changed Files Card: Check Compatibility` — report the installed official
  Claude Code version, whether `webview/index.js` and `extension.js` exist,
  whether the card-renderer, webview RPC-bridge, and host review markers are
  present, and whether the Claude plugin is installed and enabled. The verdict
  (`applied`, `not applied`,
  or `incompatible`) is printed to the output channel.
- `Changed Files Card: Disable and Restore Everything`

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
node ~/.claude/hooks/changed-files-card-cleanup.cjs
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
