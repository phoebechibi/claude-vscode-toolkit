# Security

## Reporting

Report a vulnerability through GitHub's private advisory form:
<https://github.com/phoebechibi/claude-vscode-toolkit/security/advisories/new>

Please do not open a public issue for anything that could let another program
read, write, or execute on a user's machine.

## What these extensions touch on disk

Understanding the intended surface makes an unexpected one easier to spot.

| Extension | Reads | Writes |
| --- | --- | --- |
| claude-context-panel | `~/.claude/projects/**`, `~/.claude.json`, agent/skill/MCP/plugin config, every VS Code `workspaceStorage/*/state.vscdb` (read-only) | agent, skill, MCP and plugin config files when you use its editors |
| claude-chat-kit | the official `anthropic.claude-code` webview and host (`extension.js`) bundles, git status and `git show HEAD:` of the workspace, the session transcript JSONL | those bundles (append-only, between markers, with `.ccbak` backups), its own state under `hooks/.changed-files-state`, a Claude Code plugin in `~/.agents/...` and `~/.claude/plugins/...`, and one VS Code setting (`multiDiffEditor.experimental.fileList`) while the review file list is enabled |
| claude-ui-tweaks | the official webview bundle, `<appRoot>/product.json`, the workbench stylesheet | that bundle (append-only, between markers); the workbench stylesheet and `product.json` when `workbenchBorders` is on |

No extension sends session content anywhere. The only outbound request in the
whole repository is the context panel's optional model-price lookup, which
fetches a public price list and can be turned off
(`claudeContextPanel.pricingFetch: false`).

An extension writing outside the paths above is a bug. Report it.
