# Changelog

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
