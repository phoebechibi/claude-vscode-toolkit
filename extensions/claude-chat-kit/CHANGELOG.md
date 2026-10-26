# Changelog

All notable changes to the Claude Chat Kit extension are documented in this
file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.8.0] - 2026-10-26

### Changed

- Renamed from **Claude Changed Files Card** (`claude-changed-files-card`) to
  **Claude Chat Kit** (`claude-chat-kit`). Everything that changes the chat
  window lives in this extension, so one extension owns the host patch and two
  extensions can never re-patch `extension.js` against each other.
- Settings moved to `claudeChatKit.*` and commands to `claudeChatKit.*`. An
  explicit value under the old `claudeChangedFilesCard.*` keys is carried over
  once on activation and the old keys are removed.
- The Claude-side plugin is now `claude-chat-kit@personal`. On activation the
  pre-rename plugin's marketplace entry, cache copy, install record and enabled
  flag are removed, so two hook registrations never run side by side.
- The standalone cleaner is now `~/.claude/hooks/chat-kit-cleanup.cjs`; it also
  removes pre-rename artifacts and deletes the old helper.
- Patch markers keep their historical `cc-cf-*` / `cc-changed-files-card-*`
  spelling: they are on-disk anchors for already-patched bundles, not names.

## [0.7.0] - 2026-10-26

### Changed

- Card rows show `+12 -3` line counts instead of Modified/Written/Deleted
  badges, colored with VS Code's git-decoration theme colors; the header
  carries the totals. Deleted files keep a struck-through name. Counts come
  from a new host RPC (`cc_stats`, `git diff --numstat` against `HEAD`), so
  edits made through `Bash` or by hand are included too.
- Clicking a row opens the file again. Each row has its own **Review**
  button for that file's diff, so a single file no longer needs the header
  button. A one-file review opens as a plain two-way diff, so the multi-diff
  file navigator only appears when it actually helps.
- The header no longer carries a file icon.

## [0.6.1] - 2026-10-26

### Changed

- Clicking a file row now opens that file's own diff against `HEAD` instead
  of just opening the file. The row was the only thing a reader reaches for,
  so the review is no longer hidden behind the header button. A trailing icon
  (or Cmd/Ctrl/Alt-click) still opens the plain file, and deleted files get
  their diff too.
- Review turns on VS Code's multi-diff file list
  (`multiDiffEditor.experimental.fileList`), which gives the panel a
  clickable list/tree of the changed files instead of one long scroll. The
  setting is only written when you have not configured it yourself, is
  recorded, and is removed again when the feature is disabled or uninstalled.
  Opt out with `claudeChangedFilesCard.reviewFileList`.

### Fixed

- A file with no diff (unchanged since `HEAD`, binary, or over 2 MB) opened
  nothing at all. The host now reports how many diffs it opened and the card
  falls back to opening the file, so the click never does nothing.
- The host half can be upgraded across snippet changes: removal cuts from the
  marker to the anchor it was inserted before instead of matching the exact
  text an older build wrote.

## [0.6.0] - 2026-10-26

### Added

- **Review** action in the changed-files card header when a turn changed two
  or more files. It opens every listed file in VS Code's native multi-diff
  editor: the old side comes from `git show HEAD:<path>`, the new side from the
  working tree. Because the content comes from the repository rather than from
  the chat, files changed through `Bash`, `Write`, or any other tool are all
  included. A file outside a repository, or one larger than 2 MB / binary, is
  reviewed as an addition or skipped rather than blocking the whole call.
  This is a HEAD baseline, not a per-turn snapshot: uncommitted changes from
  earlier turns in the same file are included.
- The review needs a second, much smaller patch in the official extension's
  **host** bundle (`extension.js`): one RPC case plus the git helper. It has
  its own markers and `extension.js.ccbak`, and is removed by the same
  toggle/restore commands.
- Early `requestInit` anchor installs both webview bridges as soon as the
  connection starts, so click-to-open and Review work in a resumed session
  before the first prompt is sent.
- A patch-generation marker upgrades an existing 0.5.0 patch exactly once
  instead of treating it as already current.

### Changed

- The review no longer depends on the official `sessionDiffs` /
  `file_updated` plumbing. In Claude Code 2.1.310 that plumbing is dead: the
  CLI does not emit `file_updated`, the host never registers the handler, and
  `getSessionDiffs` is a stub, so `openSessionDiffs` can only open an empty
  editor.

### Fixed

- Re-applying or disabling no longer copies the pristine `.ccbak` over the
  live bundle. The patch now removes only its own segment and preserves
  another extension's append-only patch (for example, claude-ui-tweaks); the
  backup remains a fallback when a surgical splice cannot get a clean
  baseline.
- Our tail is inserted **before** claude-ui-tweaks' end-anchored segment, not
  after it, so that extension's own disable/update splice keeps matching.
- A partially applied patch now reports its missing anchors, and the
  **Re-apply** command forces a fresh attempt instead of skipping because the
  generation marker is already present.
- The webview bridges are re-bound on every connection, so a CLI restart does
  not leave Review calling a closed transport.
- The standalone cleaner strips both bundles, including patches written by
  earlier versions (0.2 `??=` bridges, 0.5 `sessionDiffs` markers), and keeps a
  foreign append-only segment intact instead of restoring the stale
  `webview/index.js.ccbak`.

## [0.5.0] - 2026-10-24

### Added

- Initial public release.
- Collapsible **本轮修改文件（N）** card at the end of each Claude Code chat
  turn in the VS Code native UI. The card lists every file changed by
  `Write | Edit | MultiEdit | NotebookEdit` since the previous card in the
  same session, shows a colored status badge per file, opens the file when a
  row is clicked, and stays collapsed by default.
- Stop and PostToolUse hooks delivered as the `changed-files-card@personal`
  Claude Code plugin, installed into the user's local directory marketplace
  and enable/disable-able from Claude's own plugin UI.
- Anchor-gated, append-only patch of the official `anthropic.claude-code`
  webview bundle, with a pristine `webview/index.js.ccbak` backup and a
  surgical strip path when no backup exists.
- Chat Polish (on by default): real syntax highlighting through bundled
  highlight.js v11 (BSD-3-Clause) for roughly 25 common languages with
  theme-aware token colors, a language label on each code block, restrained
  panel-tuned typography, and compact scrollable tables. Assistant messages
  only; user bubbles and tool rows are untouched.
- Commands: Toggle Enabled, Toggle Chat Polish, Re-apply After an Official
  Extension Update, and Disable and Restore Everything.
- Standalone cleanup helper at `~/.claude/hooks/changed-files-card-cleanup.cjs`
  for removing both halves after the VSIX is gone.
- Automatic migration away from the pre-0.2 direct `settings.json` hook
  registrations.
