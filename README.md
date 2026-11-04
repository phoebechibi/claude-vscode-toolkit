# Claude Code VS Code Toolkit

**English** | [简体中文](README.zh-CN.md)

A monorepo of five independent, unofficial VS Code extensions that extend the Claude Code experience inside VS Code. Each extension is self-contained: it has its own `package.json`, build scripts, and changelog, and can be built, installed, and removed on its own.

**Not affiliated with, endorsed by, or sponsored by Anthropic or Microsoft.**

## Extensions

| Extension | What it does | Status |
| --- | --- | --- |
| [`extensions/claude-context-panel`](extensions/claude-context-panel) | **Claude Cockpit**: context-window breakdown, turn stats and cost, subagents, workflow runs and background tasks, a status-bar token brief and Token Usage page, and editors for subagents, skills, MCP servers, hooks, slash commands, plugins and Computer Use. | First public release. |
| [`extensions/claude-chat-kit`](extensions/claude-chat-kit) | Chat-window toolkit: one changed-files card per run with per-file diffs and line counts, history restored across compactions, a turn rail, in-conversation find, edit-and-rewind, one-line tool rows, and syntax highlighting with panel-tuned typography. | Pre-release. |
| [`extensions/claude-ui-tweaks`](extensions/claude-ui-tweaks) | Session-manager tweaks: full-width Search button, Group/Timeline date grouping, aligned session rows, a pinned Account & usage bar, an open-session-tab cap, New session reusing an open empty conversation, and optional flat workbench borders. | Pre-release. |
| [`extensions/claude-actions`](extensions/claude-actions) | Claude in place: commit messages from the Source Control box, code and change explanations, quick fixes from diagnostics, reviews, merge-conflict resolution, and terminal command explanations and fixes. | Pre-release. |
| [`extensions/claude-notify`](extensions/claude-notify) | **Claude Notify**: macOS desktop notifications when a task finishes, a permission is waiting, or Claude asks a question; clicking one focuses the window that already has the project open. | Pre-release. |

## How these work

These extensions work by integrating with parts of VS Code and Claude Code that are not public extension APIs:

- Two of them (`claude-chat-kit` and `claude-ui-tweaks`) patch the official `anthropic.claude-code` webview bundle append-only, between marker comments, so the original bundle content is preserved and the added code is clearly delimited. Both also splice their own marker-delimited block into the official host `extension.js` — review and chat features in `claude-chat-kit`, New session reuse in `claude-ui-tweaks` — and each removes only its own block. `claude-chat-kit` publishes a local Claude Code plugin for its hooks.
- One (`claude-context-panel`) reads Claude Code's local transcript files to compute its context, timing, cost and daily token-usage figures.
- `claude-ui-tweaks` can also append a marked block to VS Code's own workbench stylesheet (flat panel borders, hidden seams) and update the matching `product.json` checksum so the modified workbench still loads. That part writes to the VS Code installation, is **off** by default, and can be switched off independently.
- `claude-actions` runs the Claude Code CLI on the current selection, a diagnostic, or the repository diff, and writes results back through stable APIs (the built-in git extension for the message box, a quick fix, or a Markdown document). Its in-box button uses VS Code's proposed `scm/inputBox` menu, which requires the extension id in the user's `argv.json`; the extension offers to add it once.
- `claude-notify` publishes its own Claude Code plugin and, on macOS, installs a small notifier app in `/Applications`. The plugin's hooks send the desktop notification; the extension only manages the plugin and the app. Clicking a notification reads VS Code's `windowsState` to focus the window that already contains the session's working directory.

Because these approaches depend on the exact contents and layout of files shipped by other projects, the extensions are version-fragile: a Claude Code or VS Code update can change the files they target and break or degrade the extensions until they are updated.

## Privacy

None of the extensions includes telemetry. Four run entirely locally and upload nothing; `claude-context-panel` makes one optional HTTPS request for a public model-price list, sends no session data, and can be switched off. `claude-notify` reads the tail of the session transcript only to put the last reply in the notification, and reads VS Code's window state to choose the click target. `claude-actions` is the exception to local-only: it sends the code and diffs it reads to Anthropic through the user's own Claude Code CLI and authentication, and nowhere else. Its README spells this out.

## Development

Each extension lives in its own directory under `extensions/`, with its own `package.json`, build scripts, and `CHANGELOG.md`. Build one extension at a time, for example:

```sh
cd extensions/claude-context-panel && npm ci && npm run compile
```

## License

MIT. See [LICENSE](LICENSE). Third-party attribution is in [NOTICE](NOTICE).
