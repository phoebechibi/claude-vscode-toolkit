# Changelog

All notable changes to this extension are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.6] - 2026-12-15

### Changed

- The README's introduction now names all nine actions, not only the four the
  first sentence used to list: conflict resolution and the two terminal
  actions were only in the table below.
- A **Development** section lists the build, typecheck, test and packaging
  commands with `verify-vsix`, the `--force` install and reload, and links to
  the repository's install and uninstall guide.

## [0.4.5] - 2026-12-13

### Changed

- The minimum VS Code version is now **1.140**: `engines.vscode` is
  `^1.140.0` and `@types/vscode` is pinned to `~1.140.0`, so the API
  surface compiles against the oldest supported editor instead of drifting
  ahead of it.

## [0.4.4] - 2026-11-05

### Fixed

- The wait before the first token now shows in the message box itself: while
  the request is pending and the box is empty, a hint line cycles its
  ellipsis, and the first streamed token replaces it. The status bar
  progress entry counts the elapsed seconds. The 0.4.3 attempt to animate
  the box placeholder could never work — the git extension's API wraps the
  box with an object that exposes only `value` — so it has been removed
  instead of writing into a dead property. A box that already holds text, or
  that the user starts typing in, is left alone.
- The Output channel records how many streamed deltas arrived and when the
  first one did, which tells a slow request apart from one that never
  streamed.

## [0.4.3] - 2026-11-04

### Added

- Source Control is opened before the request starts, so the typed-out
  message is visible even when the command came from the Command Palette.

### Changed

- **Generate Commit Message** no longer shows a notification banner. Progress
  lives in the status bar and in the message box itself, and the reveal is
  paced as one character per tick while the stream is close behind, so the
  message reads as typing rather than as a paste.
- `claudeActions.timeoutSeconds` now measures how long the CLI may stay
  silent, not the total run time: an answer that keeps streaming is allowed
  to finish. The default is now 180 seconds.
- Lockfiles, minified bundles and source maps are listed by path in the
  prompt instead of being sent in full. A change with many files used to fill
  the whole character budget with them, which both hid the diff a message
  should describe and pushed the request into the timeout.

## [0.4.2] - 2026-10-31

### Added

- An extension icon, so the Marketplace listing and the Extensions view show a
  mark in the same style as the other extensions in this repository.

## [0.4.1] - 2026-10-27

### Fixed

- The terminal actions are no longer hidden when `terminalShellIntegrationEnabled` is false; they always appear in the terminal context menu and explain what is missing when shell integration is unavailable. With the `when` clause they were invisible in terminals where the context key had not been set yet, which looked like the extension was not installed.

## [0.4.0] - 2026-10-27

### Added

- **Explain Last Command** and **Fix Last Failed Command** in the terminal's right-click menu, plus the Command Palette. Both use shell integration: the command line, exit code and output of the last command are sent to Claude, ANSI sequences are stripped, only the end of a long output is kept, and the answer opens in a Markdown tab. Nothing is ever executed for you. Requires a terminal with shell integration (the default in VS Code).
- Test suite for the shared text helpers: ANSI stripping, head/tail truncation, and code-fence removal.

## [0.3.0] - 2026-10-27

### Added

- **Resolve Merge Conflicts**: available from the Source Control `…` → **Claude** menu, from the right-click menu on a conflicted file, and from the Command Palette. Each conflicted file is sent to Claude and replaced with the resolved contents; the file is saved, errors are reported per file, and a run is bounded to ten files.
- **Explain This Change**: right-click a changed file (or several) in Source Control to get a review-oriented explanation of the diff against `HEAD`, in the same Markdown tab used by the other explanations. Untracked files fall back to their current contents.
- Node test suites for `argv.json` editing, commit prompt assembly/cleanup, and git diff collection, run with `npm test` and in CI.

## [0.2.3] - 2026-10-27

### Changed

- The message box placeholder counts the seconds spent waiting for the first token, so a slow request does not look stuck.
- Explain and Review now follow `claudeActions.language` (default `auto`, which tracks the VS Code display language), the same as commit messages.

## [0.2.2] - 2026-10-27

### Fixed

- The commit message is now revealed character by character instead of appearing in one burst. The CLI can deliver a whole short message in a single chunk, which made the previous per-delta writes look like a paste at the end. The message box also shows a "writing" placeholder while the run is in flight.

## [0.2.1] - 2026-10-27

### Changed

- The commit message now streams into the Source Control message box as Claude writes it, instead of appearing all at once when the request finishes. Updates are throttled to avoid re-rendering the input on every token; thinking deltas are not shown. If the run fails or is cancelled, the previous contents are restored.

## [0.2.0] - 2026-10-27

### Changed

- Renamed from `claude-commit-kit` to `claude-actions` (display name **Claude Actions**) because it now does more than commit messages. Command and setting prefixes changed from `claudeCommitKit.*` to `claudeActions.*`; the `argv.json` entry is now `phoebechibi.claude-actions`. Uninstall the old extension id to avoid running two copies.

### Added

- **Review Changes**: reviews the changes about to be committed and opens a Markdown report beside the editor. Entry: Source Control `…` → **Claude**.
- **Explain Selection** and **Explain File**: right-click actions that open a Markdown explanation beside the editor.
- **Fix with Claude**: a quick fix in the lightbulb for errors and warnings. It sends the diagnostics and the surrounding block, then replaces that block with Claude's revision; the result is a normal undoable edit and the notification offers **Undo**.
- Settings `maxContextCharacters` and `fixContextLines`.
- A **Claude** submenu in the Source Control `…` menu holding the commit and review commands.

## [0.1.0] - 2026-10-27

Initial release as `claude-commit-kit`.

### Added

- **Generate Commit Message** command that reads the repository's diff and fills the Source Control message box with a message written by the Claude Code CLI.
- Sparkle action inside the Source Control message box through the proposed `scm/inputBox` menu, plus an entry in the Source Control `…` menu and the Command Palette for when the proposed menu is not enabled.
- **Set Up the Message-Box Button (argv.json)** command that adds the extension id to `enable-proposed-api` in `argv.json` with the user's confirmation, preserving comments and other entries.
- The CLI runs in `--safe-mode` with tools disabled and no session persistence.
