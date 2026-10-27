# Claude Commit Kit

**English** | [简体中文](README.zh-CN.md)

Write the commit message from the staged diff with Claude Code, from a sparkle button inside the Source Control message box. No Copilot, no chat panel: one command, one small extension.

This is an unofficial extension. It is not affiliated with, endorsed by, or sponsored by Anthropic or Microsoft.

## What it does

Click the sparkle button in the **Changes** message box, or run **Claude Commit: Generate Commit Message** from the Command Palette or the Source Control `…` menu. The extension:

1. finds the repository of the active file (or the first workspace folder),
2. reads the diff — staged changes when there are any, otherwise the working tree plus untracked files,
3. sends that diff to the **Claude Code CLI** with a short prompt,
4. writes the returned message into the Source Control message box, ready for you to edit or commit.

The box is filled, not committed. You stay in control of the message and of the commit itself.

## Requirements

- The [Claude Code CLI](https://docs.claude.com/en/docs/claude-code) installed and signed in. The extension looks for `claude` on `PATH`, then in the usual Homebrew and local-install locations, then through your login shell.
- VS Code 1.94 or newer.

## The button inside the message box

A button *inside* the Source Control input box is only possible through a proposed VS Code API (`scm/inputBox`), which VS Code enables per extension in `argv.json`:

```jsonc
{
  "enable-proposed-api": ["phoebechibi.claude-commit-kit"]
}
```

Run **Claude Commit: Set Up the Message-Box Button (argv.json)** and confirm — the extension adds that entry for you, preserving your comments and other settings. Then **quit VS Code completely** (<kbd>Cmd</kbd>+<kbd>Q</kbd> on macOS) and reopen it; a window reload is not enough, because `argv.json` is read at startup.

Without that entry the command still works from the Command Palette and from the Source Control `…` menu. The extension offers the setup once after installation.

Proposed APIs are unstable by definition. If a future VS Code release changes or graduates this menu, the in-box button may stop appearing until the extension is updated; the other entry points are unaffected.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `claudeCommitKit.cliPath` | `""` | Path to the `claude` executable. Empty means auto-detect as described above. |
| `claudeCommitKit.model` | `haiku` | Model passed to `claude --model`. Empty uses the CLI's configured default. |
| `claudeCommitKit.style` | `conventional` | `conventional` for `type(scope): summary`, `plain` for a bare subject line. |
| `claudeCommitKit.language` | `auto` | `auto` follows the VS Code display language; otherwise any language name, e.g. `English`, `Simplified Chinese`. |
| `claudeCommitKit.instructions` | `""` | Extra prompt instructions, e.g. "mention the issue number". |
| `claudeCommitKit.scope` | `auto` | `auto` = staged if any, else the working tree; `staged` = index only; `all` = everything. |
| `claudeCommitKit.maxDiffCharacters` | `100000` | Upper bound on the diff sent to the model; longer diffs are cut and marked as truncated. |
| `claudeCommitKit.timeoutSeconds` | `90` | How long the CLI may take before the request is cancelled. |
| `claudeCommitKit.keepExisting` | `false` | Keep the text already in the box below the generated message instead of replacing it. |

## Commands

- **Claude Commit: Generate Commit Message** (`claudeCommitKit.generate`)
- **Claude Commit: Set Up the Message-Box Button (argv.json)** (`claudeCommitKit.setupInputBox`)

Progress is shown in a notification and can be cancelled. Failures are shown with the CLI's own error text, and details go to the **Claude Commit** output channel.

## Privacy

Unlike the other extensions in this repository, this one is **not** local-only by design: the diff it reads is sent to Anthropic through your own Claude Code installation, using that installation's authentication. Nothing is sent anywhere else, no telemetry is added, and the generated message (and the diff) is not stored by this extension. If you do not want a repository's diff to leave the machine, do not run the command there.

The CLI is invoked in `--safe-mode` with no tools, no session persistence, no project instructions, hooks, plugins or MCP servers, so only the prompt and the diff go out.

## License

MIT. See [LICENSE](LICENSE).
