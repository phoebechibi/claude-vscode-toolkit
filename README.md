# Claude Code VS Code Toolkit

**English** | [简体中文](README.zh-CN.md)

A monorepo of four independent, unofficial VS Code extensions that extend the Claude Code experience inside VS Code. Each extension is self-contained: it has its own `package.json`, build scripts, and changelog, and can be built, installed, and removed on its own.

**Not affiliated with, endorsed by, or sponsored by Anthropic or Microsoft.**

## Extensions

| Extension | What it does | Status |
| --- | --- | --- |
| [`extensions/claude-context-panel`](extensions/claude-context-panel) | Context window breakdown, turn timing, cost, a status-bar brief and Token Usage page, and editors for subagents/skills/MCP/plugins. | Intended first public release. |
| [`extensions/claude-chat-kit`](extensions/claude-chat-kit) | Chat-window toolkit: collapsible changed-files card with per-file diffs and line counts, plus syntax highlighting and panel-tuned typography. | Pre-release. |
| [`extensions/claude-ui-tweaks`](extensions/claude-ui-tweaks) | Session manager tweaks: full-width Search button, date grouping, aligned session rows. | Pre-release. |
| [`extensions/claude-actions`](extensions/claude-actions) | Claude in place: commit messages from the Source Control box, code and change explanations, quick fixes from diagnostics, reviews of the changes about to be committed, and merge-conflict resolution. | Pre-release. |

## How these work

These extensions work by integrating with parts of VS Code and Claude Code that are not public extension APIs:

- Two of them (`claude-chat-kit` and `claude-ui-tweaks`) patch the official `anthropic.claude-code` webview bundle append-only, between marker comments, so the original bundle content is preserved and the added code is clearly delimited. `claude-chat-kit` also owns the single host-side patch (`extension.js`) for review and chat features.
- One (`claude-context-panel`) reads Claude Code's local transcript files to compute its context, timing, cost and daily token-usage figures.
- `claude-ui-tweaks` can also append a marked block to VS Code's own workbench stylesheet (flat panel borders, hidden seams) and update the matching `product.json` checksum so the modified workbench still loads. That part writes to the VS Code installation, is on by default, and can be switched off independently.
- `claude-actions` runs the Claude Code CLI on the current selection, a diagnostic, or the repository diff, and writes results back through stable APIs (the built-in git extension for the message box, a quick fix, or a Markdown document). Its in-box button uses VS Code's proposed `scm/inputBox` menu, which requires the extension id in the user's `argv.json`; the extension offers to add it once.

Because these approaches depend on the exact contents and layout of files shipped by other projects, the extensions are version-fragile: a Claude Code or VS Code update can change the files they target and break or degrade the extensions until they are updated.

## Privacy

Three of the four extensions run entirely locally: none of them uploads data, and none includes telemetry. `claude-actions` is the exception: it sends the code and diffs it reads to Anthropic through the user's own Claude Code CLI and authentication, and nowhere else. Its README spells this out.

## Development

Each extension lives in its own directory under `extensions/`, with its own `package.json`, build scripts, and `CHANGELOG.md`. Build one extension at a time, for example:

```sh
cd extensions/claude-context-panel && npm ci && npm run compile
```

## License

MIT. See [LICENSE](LICENSE). Third-party attribution is in [NOTICE](NOTICE).
