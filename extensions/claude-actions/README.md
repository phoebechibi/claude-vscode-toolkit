# Claude Actions

**English** | [简体中文](README.zh-CN.md)

Claude where you already work: a commit message from the Source Control box, an explanation of the code you selected, a quick fix from a diagnostic, a review of the change you are about to commit, a resolved merge conflict, and an explanation or fix of the command you last ran in a terminal. Each action is one `claude -p` run; nothing stays resident.

This is an unofficial extension. It is not affiliated with, endorsed by, or sponsored by Anthropic or Microsoft.

## What it does

| Action | Where you find it | Result |
| --- | --- | --- |
| **Generate Commit Message** (`claudeActions.generate`) | Sparkle button in the Source Control message box, the Source Control `…` → **Claude** menu, or the Command Palette | Opens Source Control, shows a waiting hint in an empty box, then types the message in as it is written; it does not commit |
| **Review Changes** (`claudeActions.reviewChanges`) | Source Control `…` → **Claude** | Markdown review beside the editor |
| **Explain Selection** (`claudeActions.explainSelection`) | Right-click with text selected | Markdown explanation beside the editor |
| **Explain File** (`claudeActions.explainFile`) | Right-click with nothing selected | Markdown explanation beside the editor |
| **Explain This Change** (`claudeActions.explainChange`) | Right-click a changed file in Source Control | Review-oriented explanation of the diff against `HEAD` |
| **Resolve Merge Conflicts** (`claudeActions.resolveConflicts`) | Right-click a conflicted file, the Source Control `…` → **Claude** menu, or the Command Palette | Replaces each conflicted file with the resolved contents and saves it |
| **Fix with Claude** | Lightbulb (<kbd>⌘</kbd>/<kbd>Ctrl</kbd>+<kbd>.</kbd>) on an error or warning | Rewrites the block around the diagnostic as an undoable edit |
| **Explain Last Command** (`claudeActions.explainTerminal`) | Right-click in a terminal with shell integration | Markdown explanation of the command and its output |
| **Fix Last Failed Command** (`claudeActions.fixTerminal`) | Right-click in a terminal with shell integration | The likely cause plus a corrected command; nothing is executed |

The diff used by the commit message and the review is staged changes when there are any, otherwise the working tree plus untracked files; `claudeActions.scope` changes that. Lockfiles, minified bundles and source maps are named in the prompt but their contents are left out, so a change with many files does not crowd out the diff a message should be written from. Explanations and fixes send the selected code, or the block around the diagnostic (±`fixContextLines`), only. Conflict resolution sends the full conflicted file and asks for the full resolved file back; nothing is staged for you.

Terminal actions read the last command through **shell integration**, which VS Code enables by default. The extension keeps only the most recent command per terminal, strips ANSI sequences, and keeps the end of a long output (20,000 characters). It never writes to the terminal or runs a suggested command; the answer is a Markdown tab.

## Requirements

- The [Claude Code CLI](https://docs.claude.com/en/docs/claude-code) installed and signed in. The extension looks for `claude` on `PATH`, then in the usual Homebrew and local-install locations, then through your login shell.
- VS Code 1.140 or newer (`engines.vscode` is `^1.140.0`).

Install the `.vsix` from
[GitHub Releases](https://github.com/phoebechibi/claude-vscode-toolkit/releases),
or from Open VSX once the extension is listed there. It cannot go on the VS
Code Marketplace: third-party extensions may not use proposed APIs, and the
in-box button needs `scm/inputBox`.

```sh
code --install-extension claude-actions-<version>.vsix
```

## Uninstall

Uninstalling the extension is enough — it stores no state of its own. Two
things it may have written stay behind:

- The `"enable-proposed-api": ["phoebechibi.claude-actions"]` entry in
  `~/.vscode/argv.json` (`.vscode-insiders` on Insiders, or next to the app in
  portable mode). It is inert without the extension; remove it by hand if you
  want it gone.
- The `claudeActions.*` settings in `settings.json`. VS Code keeps an
  uninstalled extension's settings.

## The button inside the message box

A button *inside* the Source Control input box is only possible through a proposed VS Code API (`scm/inputBox`), which VS Code enables per extension in `argv.json`:

```jsonc
{
  "enable-proposed-api": ["phoebechibi.claude-actions"]
}
```

Run **Claude: Set Up the Message-Box Button (argv.json)** (`claudeActions.setupInputBox`) and confirm — the extension adds that entry for you, preserving your comments and other settings. Then **quit VS Code completely** (<kbd>Cmd</kbd>+<kbd>Q</kbd> on macOS) and reopen it; a window reload is not enough, because `argv.json` is read at startup.

Without that entry the commit command still works from the Source Control menu and the Command Palette. The extension offers the setup once after installation.

Proposed APIs are unstable by definition. If a future VS Code release changes this menu, the in-box button may stop appearing until the extension is updated; the other entry points and actions are unaffected.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `claudeActions.cliPath` | `""` | Path to the `claude` executable. Empty means auto-detect as described above. |
| `claudeActions.model` | `haiku` | Model passed to `claude --model`. Empty uses the CLI's configured default. |
| `claudeActions.style` | `conventional` | `conventional` for `type(scope): summary`, `plain` for a bare subject line. |
| `claudeActions.language` | `auto` | Language of commit messages, explanations and reviews: `auto` follows the VS Code display language; otherwise any language name, e.g. `English`, `Simplified Chinese`. |
| `claudeActions.instructions` | `""` | Extra instructions appended to the commit-message prompt. |
| `claudeActions.scope` | `auto` | `auto` = staged if any, else the working tree; `staged` = index only; `all` = everything. |
| `claudeActions.maxDiffCharacters` | `100000` | Upper bound on the diff sent for a commit message or review. |
| `claudeActions.maxContextCharacters` | `60000` | Upper bound on the code sent for an explanation or a fix. |
| `claudeActions.fixContextLines` | `30` | Lines above and below a diagnostic that a fix may rewrite. |
| `claudeActions.timeoutSeconds` | `180` | How long the CLI may go without producing anything before the request is cancelled. An answer that keeps arriving is allowed to finish. |
| `claudeActions.keepExisting` | `false` | Keep text already in the message box below the generated message instead of replacing it. |

## Development

This extension lives in the `claude-vscode-toolkit` monorepo. From this
directory:

```sh
npm ci
npm run compile    # production build -> dist/extension.js
npm run watch      # rebuild on change
npm run typecheck
npm test           # node suites, no VS Code needed
npm run package    # vsce package --no-dependencies
node ../../scripts/verify-vsix.mjs   # every manifest-referenced file made it in
```

Install the packaged `.vsix` with
`code --install-extension claude-actions-<version>.vsix --force` and reload the
window. The install guide in the repository root —
[install and uninstall](https://github.com/phoebechibi/claude-vscode-toolkit/blob/main/docs/install-and-uninstall.md) —
collects the full order, including the `argv.json` step this extension needs
for its in-box button.

## Privacy

Unlike the other extensions in this repository, this one is **not** local-only by design: the code and diffs it reads are sent to Anthropic through your own Claude Code installation, using that installation's authentication. Nothing is sent anywhere else, no telemetry is added, and nothing is stored by this extension. If you do not want a repository's code to leave the machine, do not run these actions there.

Every action runs the CLI in `--safe-mode` with no tools and no session persistence, so no project instructions, hooks, plugins or MCP servers are loaded and no transcript is written to disk.

## License

MIT. See [LICENSE](LICENSE).
