# Changelog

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
