# Changelog

All notable changes to this extension are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-10-27

Initial release.

### Added

- **Generate Commit Message** command that reads the repository's diff and fills the Source Control message box with a message written by the Claude Code CLI.
- Sparkle action inside the Source Control message box through the proposed `scm/inputBox` menu, plus an entry in the Source Control `…` menu and the Command Palette for when the proposed menu is not enabled.
- **Set Up the Message-Box Button (argv.json)** command that adds the extension id to `enable-proposed-api` in `argv.json` with the user's confirmation, preserving comments and other entries. A one-time hint offers this after installation.
- Diff sources: staged changes, the working tree and untracked files, selectable with `claudeCommitKit.scope`; large diffs are truncated at a line boundary.
- The CLI runs in `--safe-mode` with tools disabled and no session persistence, so no project instructions, hooks, plugins or MCP servers are loaded.
- Settings `cliPath`, `model`, `style`, `language`, `instructions`, `scope`, `maxDiffCharacters`, `timeoutSeconds` and `keepExisting`.
- **Claude Commit** output channel with the repository, branch, diff size, resolved CLI path and timing of each run.
