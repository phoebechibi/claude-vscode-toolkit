# Claude Code VS Code Toolkit

**English** | [简体中文](README.zh-CN.md)

A monorepo of five independent, unofficial VS Code extensions that extend the Claude Code experience inside VS Code. Each extension is self-contained: it has its own `package.json`, build scripts, and changelog, and can be built, installed, and removed on its own.

**Not affiliated with, endorsed by, or sponsored by Anthropic or Microsoft.**

![A VS Code window running one Claude Code turn: Claude Chat Kit's turn rail and Changed files card in the chat, Claude Cockpit's Context panel beside it, and below, close-ups of the Cockpit Context view, the UI Tweaks session manager, and the Cockpit Customize launcher](docs/images/overview.png)

Three of the five, shown together: **Claude Chat Kit** adds the turn rail and
the Changed files card to the chat window, **Claude Cockpit** shows context,
cache and cost beside it (and supplies the Customize launcher), and **Claude UI
Tweaks** shapes the session manager. Each is installed and removed on its own.

## Extensions

| Extension | What it does | Status |
| --- | --- | --- |
| [`extensions/claude-context-panel`](extensions/claude-context-panel) | **Claude Cockpit**: context-window breakdown, turn stats and cost, subagents, workflow runs and background tasks, a status-bar token brief and Token Usage page, and editors for subagents, skills, MCP servers, hooks, slash commands, plugins and Computer Use. | First public release. |
| [`extensions/claude-chat-kit`](extensions/claude-chat-kit) | **Claude Chat Kit**: chat-window toolkit: one changed-files card per run with per-file diffs and line counts, history restored across compactions, a turn rail, in-conversation find, edit-and-rewind, one-line tool rows, and syntax highlighting with panel-tuned typography. | Pre-release. |
| [`extensions/claude-ui-tweaks`](extensions/claude-ui-tweaks) | **Claude UI Tweaks**: session-manager tweaks: full-width Search button, Group/Timeline date grouping, aligned session rows, a pinned Account & usage bar, an open-session-tab cap, New session reusing an open empty conversation, and optional flat workbench borders. | Pre-release. |
| [`extensions/claude-actions`](extensions/claude-actions) | **Claude Actions**: Claude in place: commit messages from the Source Control box, code and change explanations, quick fixes from diagnostics, reviews, merge-conflict resolution, and terminal command explanations and fixes. | Pre-release. |
| [`extensions/claude-notify`](extensions/claude-notify) | **Claude Notify**: macOS desktop notifications when a task finishes, a permission is waiting, or Claude asks a question; clicking one focuses the window that already has the project open. | Pre-release. |

## How these work

These extensions work by integrating with parts of VS Code and Claude Code that are not public extension APIs:

- Two of them (`claude-chat-kit` and `claude-ui-tweaks`) patch the official `anthropic.claude-code` webview bundle append-only, between marker comments, so the original bundle content is preserved and the added code is clearly delimited. Both also splice their own marker-delimited block into the official host `extension.js` — review and chat features in `claude-chat-kit`, New session reuse in `claude-ui-tweaks` — and each removes only its own block. `claude-chat-kit` publishes a local Claude Code plugin for its hooks.
- One (`claude-context-panel`) reads Claude Code's local transcript files to compute its context, timing, cost and daily token-usage figures.
- `claude-ui-tweaks` can also append a marked block to VS Code's own workbench stylesheet (flat panel borders, hidden seams) and update the matching `product.json` checksum so the modified workbench still loads. That part writes to the VS Code installation, is **off** by default, and can be switched off independently.
- `claude-actions` runs the Claude Code CLI on the current selection, a diagnostic, or the repository diff, and writes results back through stable APIs (the built-in git extension for the message box, a quick fix, or a Markdown document). Its in-box button uses VS Code's proposed `scm/inputBox` menu, which requires the extension id in the user's `argv.json`; the extension offers to add it once.
- `claude-notify` publishes its own Claude Code plugin and, on macOS, installs a small notifier app in `/Applications`. The plugin's hooks send the desktop notification; the extension only manages the plugin and the app. Clicking a notification reads VS Code's `windowsState` to focus the window that already contains the session's working directory.

Because these approaches depend on the exact contents and layout of files shipped by other projects, the extensions are version-fragile: a Claude Code or VS Code update can change the files they target and break or degrade the extensions until they are updated.

## Platform support

| Extension | macOS | Linux | Windows | Notes |
| --- | --- | --- | --- | --- |
| `claude-context-panel` | Yes | Partial | Partial | Core views are cross-platform; process liveness (`ps`/`pgrep`), macOS proxy auto-detection (`scutil`) and Computer Use degrade or are skipped where unavailable. |
| `claude-chat-kit` | Yes | Yes | Yes | Requires the official `anthropic.claude-code` extension (VS Code native UI). |
| `claude-ui-tweaks` | Yes | Yes | Yes | Requires `anthropic.claude-code`. Optional `workbenchLayout` needs write access to the VS Code installation. |
| `claude-actions` | Yes | Yes | Yes | Requires the `claude` CLI on `PATH` (or configured via `claudeActions.cliPath`). |
| `claude-notify` | Apple Silicon (macOS 27+ bundled helper) | No | No | macOS only. Local sessions only (SSH/WSL/container workspaces stay silent). |

## Privacy

None of the extensions includes telemetry. Three (`claude-chat-kit`, `claude-ui-tweaks`, `claude-notify`) make no network requests at all. `claude-context-panel` makes three non-session-data HTTPS GET requests: optional model prices (`openrouter.ai`, can be turned off), remote plugin catalogues (`api.github.com` / `raw.githubusercontent.com`) when you browse remote marketplaces, and `registry.npmjs.org` version checks when opening Computer Use / Browser Use. `claude-notify` reads the tail of the session transcript only to put the last reply in the notification, and reads VS Code's window state to choose the click target. `claude-actions` is the exception to local-only: it sends the code and diffs it reads to Anthropic through the user's own Claude Code CLI and authentication, and nowhere else. See [SECURITY.md](SECURITY.md) for the full disk and network surface.

## Install

Download a `.vsix` from [GitHub Releases](https://github.com/phoebechibi/claude-vscode-toolkit/releases) (or install from VS Code Marketplace / Open VSX where published), or build any extension locally:

```sh
cd extensions/claude-context-panel && npm ci && npm run package
code --install-extension ./*.vsix --force
```

Each extension is installed and removed on its own. Requirements, the check that proves an install landed, uninstall order and per-extension cleanup are in [**Install, uninstall, or let an agent do it**](docs/install-and-uninstall.md).

### Copy this to your AI agent

Paste this into Claude Code, Codex, Cursor, Copilot agent mode, Gemini CLI or any other agent with shell access. It sends the agent to the install guide rather than having it guess:

```text
Install and configure the VS Code extensions in the claude-vscode-toolkit
repository for my local VS Code.

1. Read docs/install-and-uninstall.md in that repository first and follow it
   as the source of truth, then the README.md of each extension you touch. Do
   not guess ids, flags or paths. If you are not already in a clone, clone
   https://github.com/phoebechibi/claude-vscode-toolkit.
2. Check the environment and report it before changing anything:
   code --version (needs 1.140 or newer), node --version (builds use Node 22),
   the platform, and code --list-extensions.
3. Name the extension(s) you are about to install and what each needs:
   claude-chat-kit and claude-ui-tweaks need anthropic.claude-code;
   claude-actions needs the claude CLI signed in; claude-notify is macOS only
   and needs the bundled helper. Stop and tell me if a requirement is missing.
4. Install from a published .vsix when one exists; otherwise build it:
     cd extensions/<dir> && npm ci && npm run package
     code --install-extension ./*.vsix --force
   Then ask me to run "Developer: Reload Window".
5. After the reload, prove each extension works with its own command:
   Chat Kit and UI Tweaks have "Check Compatibility"; Claude Notify has
   "Test Notification"; Claude Cockpit shows its Context view; the Claude
   Actions message-box button is optional and needs argv.json plus a full
   restart.
6. Offer the settings that matter for my workflow, one extension at a time,
   and change only what I confirm.

Ask me before writing outside the extension directories, editing argv.json or
~/.claude/settings.json, moving anything into /Applications, quitting VS Code,
or uninstalling anything.

Finish with: what was installed (name and version), what you changed outside
the repository, the command that proves each extension works, and what is
still left on disk.
```

The guide also carries a matching uninstall prompt.

## Development

Each extension lives in its own directory under `extensions/`, with its own `package.json`, build scripts, and `CHANGELOG.md`. Build one extension at a time, for example:

```sh
cd extensions/claude-context-panel && npm ci && npm run compile
```

## License

MIT. See [LICENSE](LICENSE). Third-party attribution is in [NOTICE](NOTICE).
