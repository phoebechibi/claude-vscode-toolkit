# Changelog

All notable changes to this extension are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.0] - 2026-10-24

### Added

- Initial public release.
- Two color themes derived from `ashwingopalsamy/claude-code-theme`:
  `Claude Code Midnight Flat` (dark) and `Claude Code Mono Light Flat` (light),
  with flat shell/editor surface separation, a `#D97757` dark accent, a
  `#CC785C` light accent, and reduced non-functional borders while keeping
  functional separators (pinned tabs, sticky scroll, menus, split editors,
  terminal, overview ruler, bottom-panel seam) intact.
- Optional workbench CSS injection for VS Code's floating-island layout: clears
  the floating-card stroke on the secondary sidebar only, locks its background
  to `panel.background`, and detaches the primary content panel from the
  Explorer icon rail (spacing, restored right corners, self-drawn right edge,
  borderless rounded icon rail, 3px `pane-body` inset).
- Startup auto-repair that re-injects the marked CSS block after a VS Code
  update and rewrites the matching sha256/base64 (unpadded) checksum in
  `product.json`. Both target files are backed up once as `*.ccbak`; the repair
  is skipped when the floating-panel anchors are missing or the application
  directory is not writable.
- Commands "Claude Code Flat: Check and Repair Workbench Styles" and
  "Claude Code Flat: Show Log".
- English README, with the original Chinese documentation preserved verbatim in
  `README.zh-CN.md`.
- Marketplace metadata: publisher `phoebechibi`, MIT license, repository, bugs,
  homepage, keywords and a 256x256 icon.
