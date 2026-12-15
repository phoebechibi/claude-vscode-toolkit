# Changelog

All notable changes to this extension are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.7] - 2026-12-15

### Changed

- **The notifier is called "Claude Notifier for VS Code".** "Claude Notifier"
  named a general-purpose tool; the app exists to notify for one editor. The
  bundle directory, `CFBundleName`, `CFBundleDisplayName`, every path in the
  extension and the plugin scripts, and the name shown in
  System Settings → Notifications all use the new name. The bundle identifier
  stays `fr.julienxx.oss.terminal-notifier.claude` so an existing notification
  permission survives the rename; the app is re-signed ad-hoc after the plist
  edit. Setup moves a leftover `/Applications/Claude Notifier.app` to the
  Trash before installing the new one — two copies sharing a bundle id can
  reopen the old app — and uninstall removes either name.

## [0.1.6] - 2026-12-15

### Fixed

- **Setup reported `authorization "unknown"` on a properly allowed app.**
  terminal-notifier prints `authorization       authorized` — aligned with
  spaces, no colon — and the parser required one, so a working setup was
  announced as broken and sent the user to System Settings for nothing. The
  colon is now optional.

## [0.1.5] - 2026-12-15

### Changed

- **The icons are original drawings.** The extension icon and the notifier
  app's `icon.icns` were a composited Claude mark and VS Code app icon; both
  are now a bell drawn in this repository's icon palette (dark tile, Claude
  orange, cream), rendered from `assets/icon.svg`, with the app bundle
  re-signed ad-hoc. NOTICE and both READMEs say so, and `assets/icon.svg` no
  longer ships in the VSIX.
- **The commands are hidden where the extension cannot work.** `"os":
  ["darwin"]` does not stop VS Code installing an extension elsewhere; on
  Windows and Linux it installed, appeared inert, and left five palette
  commands that failed with "command not found". A `menus.commandPalette`
  `when: isMac` condition now hides them; `activate()` still returns early and
  the notifier is never run. Both READMEs state the behaviour.
- **The README documents the bundled notifier.** Its source (terminal-notifier
  3.1.0), the rename and bundle-id change, the icon replacement and the
  ad-hoc re-sign are written down, so the binary in the repository can be
  reproduced without it. The plugin's own README is now English and matches
  the extension README's facts; the Install section gained the Releases link,
  the `code --install-extension` line and the install-guide link, and a
  Development section lists the build, test and packaging commands.

## [0.1.4] - 2026-12-13

### Changed

- **New icon.** The extension icon and the bundled `Claude Notifier.app` icon
  are now the Claude mark on the dark tile the other extensions use, with the
  Visual Studio Code badge in the bottom-right corner — the app identifies the
  editor it notifies for. Both are rendered from `assets/icon.svg`, and the
  app bundle is re-signed ad-hoc with the new `icon.icns`. NOTICE records the
  trademark position for both marks.

## [0.1.3] - 2026-12-13

### Changed

- The minimum VS Code version is now **1.140**: `engines.vscode` is
  `^1.140.0` and `@types/vscode` is pinned to `~1.140.0`, so the API
  surface compiles against the oldest supported editor instead of drifting
  ahead of it.

## [0.1.2] - 2026-12-13

### Changed

- Replaced the bundled `Claude Notifier.app` icon (`icon.icns`) with an
  original icon generated from this extension's own `assets/icon.png` and
  re-signed the app bundle ad-hoc, removing the third-party app icon before
  public release.
- Added the License section to both `README.md` and `README.zh-CN.md`.

## [0.1.1] - 2026-12-09

### Fixed

- Clicking a notification no longer opens a new window for a "new project"
  when the session's working directory is not the root of any open window.
  VS Code matches existing windows by exact folder only, so the previous
  fallback handed the cwd to it and it opened that folder as a second
  window. The click now activates the editor without opening anything when
  no window contains the cwd.
- A cwd inside Claude Code's `.claude/worktrees/<name>` directory (or below
  it), which Claude Code 2.1.3xx derives sessions into, is folded back to
  its repository root before matching, so the click focuses the repository
  window instead of opening the worktree.

## [0.1.0] - 2026-11-04

### Added

- macOS notifications for Claude Code sessions: task finished, permission
  requested, and Claude asking a question.
- Automatic installation and enablement of the local `claude-notify@personal`
  Claude Code plugin, including the marketplace entry, installed record and
  cache refresh.
- Commands for setup, test, status, toggle and uninstall.
- The `claudeNotify.enabled` setting.

### Fixed

- Clicking a notification whose session runs in a subproject now focuses the
  window that already contains it, instead of opening the subfolder in a new
  window. Single-folder windows, multi-root workspaces and nested projects are
  resolved from the editor's `windowsState`.
