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
| claude-context-panel (Claude Cockpit) | `~/.claude/projects/**`, `~/.claude.json`, subagent/skill/MCP/hook/command/plugin config, every VS Code `workspaceStorage/*/state.vscdb` (read-only) | subagent, skill, MCP, hook, command and plugin config files, and `~/.claude/settings.json` when you use its editors; its own price and token-usage caches in global storage |
| claude-chat-kit | the official `anthropic.claude-code` webview and host (`extension.js`) bundles, the session transcript JSONL, git status and `git show HEAD:` of the workspace, Claude plugin records and settings | those bundles (append-only, between markers, with `.ccbak` backups), a Claude Code plugin under `~/.agents/claude-plugins/…` and `~/.claude/plugins/…`, `~/.claude/settings.json` plugin entries, hook state under `~/.claude/hooks/.changed-files-state/`, a cleanup helper, `<session>.jsonl.rewound-*` backups when you use Edit & rewind, and VS Code's `multiDiffEditor.experimental.fileList` while the review file list is enabled |
| claude-ui-tweaks | the official webview bundle, `<appRoot>/product.json`, the workbench stylesheet, session transcript titles, the public tab API | that bundle (append-only, between markers); when `workbenchLayout` is on, the workbench stylesheet, `product.json`'s checksum and two user layout settings |
| claude-actions | the selected editor text or file, git diffs, diagnostics, terminal command and output, and the Claude Code CLI | the Source Control message box, a Markdown document, or the editor as an undoable edit; no state of its own. The diff, selection or diagnostic it reads is sent to Anthropic through your own Claude Code CLI and authentication |
| claude-notify | the tail of the session transcript JSONL, VS Code's `User/globalStorage/storage.json` window state, and Claude plugin records and settings | a Claude Code plugin under `~/.agents/claude-plugins/…` and `~/.claude/plugins/…`, `~/.claude/settings.json` plugin entries, and `/Applications/Claude Notifier.app` when you run its setup command |

## Network

No extension uploads session content on its own. Two paths leave the machine,
both documented in the extension that owns them:

- **claude-actions** runs the Claude Code CLI, so the code, diff or diagnostic
  it reads is sent to Anthropic under your own credentials. Nothing is sent
  anywhere else, and the extension stores nothing.
- **claude-context-panel** makes three explicit, non-session-data HTTPS GET
  requests:
  - a public model-price list (`openrouter.ai` by default) when
    `claudeContextPanel.pricingFetch` is on (can be disabled);
  - remote plugin marketplace catalogues (`api.github.com` and
    `raw.githubusercontent.com`) only when you browse or refresh remote
    marketplaces in the Plugins editor;
  - `registry.npmjs.org` latest-version checks for `agent-desktop` and
    `agent-browser` when you open the Computer Use or Browser Use editors.
  None of these sends session transcripts, code, or credentials.

The other three extensions make no network request.

An extension writing outside the paths above is a bug. Report it.
