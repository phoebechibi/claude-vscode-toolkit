# Changelog

All notable changes to the Claude Changed Files Card extension are documented
in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
