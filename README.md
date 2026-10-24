# Claude Code VS Code Toolkit

**English** | [简体中文](README.zh-CN.md)

A monorepo of four independent, unofficial VS Code extensions that extend the Claude Code experience inside VS Code. Each extension is self-contained: it has its own `package.json`, build scripts, and changelog, and can be built, installed, and removed on its own.

**Not affiliated with, endorsed by, or sponsored by Anthropic or Microsoft.**

## Extensions

| Extension | What it does | Status |
| --- | --- | --- |
| [`extensions/claude-context-panel`](extensions/claude-context-panel) | Context window breakdown, turn timing, cost, and editors for subagents/skills/MCP/plugins. | Intended first public release. |
| [`extensions/claude-changed-files-card`](extensions/claude-changed-files-card) | Collapsible changed-files card at the end of each Claude Code turn, plus chat syntax highlighting and typography. | Pre-release. |
| [`extensions/claude-session-tweaks`](extensions/claude-session-tweaks) | Session manager tweaks: full-width Search button, date grouping, aligned session rows. | Pre-release. |
| [`extensions/claude-code-theme-flat`](extensions/claude-code-theme-flat) | Two flat color themes derived from a MIT-licensed upstream, plus an automatic workbench CSS repair that runs on activation, rewrites `product.json`'s checksum entry, and creates one-time `.ccbak` backups. | Themes ready, repair experimental. |

## How these work

These extensions work by integrating with parts of VS Code and Claude Code that are not public extension APIs:

- Two of them (`claude-changed-files-card` and `claude-session-tweaks`) patch the official `anthropic.claude-code` webview bundle append-only, between marker comments, so the original bundle content is preserved and the added code is clearly delimited.
- One (`claude-context-panel`) reads Claude Code's local transcript files to compute its context, timing, and cost figures.
- One (`claude-code-theme-flat`) rewrites VS Code's workbench CSS and updates the corresponding `product.json` checksum so the modified workbench still loads.

Because these approaches depend on the exact contents and layout of files shipped by other projects, the extensions are version-fragile: a Claude Code or VS Code update can change the files they target and break or degrade the extensions until they are updated.

## Privacy

All four extensions run entirely locally. None of them uploads data, and none includes telemetry.

## Development

Each extension lives in its own directory under `extensions/`, with its own `package.json`, build scripts, and `CHANGELOG.md`. Build one extension at a time, for example:

```sh
cd extensions/claude-context-panel && npm ci && npm run compile
```

## License

MIT. See [LICENSE](LICENSE). Third-party attribution is in [NOTICE](NOTICE).
