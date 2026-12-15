# Development

Building, running and packaging the extension, plus the source layout.

## Install (development)

From the extension directory (`extensions/claude-context-panel`):

```bash
npm ci
npm run compile        # or: npm run watch
npm run package        # produces claude-context-panel-<version>.vsix
```

Then install the produced `.vsix` and reload the window:

```bash
code --install-extension claude-context-panel-<version>.vsix --force
# macOS, if `code` is not on PATH:
"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
  --install-extension claude-context-panel-<version>.vsix --force
```

Alternatively, open the project folder in VS Code and press `F5` to launch an
Extension Development Host — enough to read the views, but the extension only
sees your real transcripts and settings when installed.

The panel appears in the activity bar as **Claude Cockpit**.


## Development notes

```
src/                      extension host (TypeScript, bundled by esbuild)
  extension.ts            activation, view lifecycle, refresh loops, actions
  tabTracker.ts           active-tab resolution, workspace state access
  scanner.ts              incremental transcript parsing and metric aggregation
  usage-parse.ts          per-transcript daily/model token counts and cache shape
  token-usage.ts          machine-wide usage service, disk cache, snapshots
  token-usage-view.ts     status-bar brief and the Token Usage page
  estimate.ts             category estimation, skill/MCP enumeration
  pricing.ts              per-model token pricing
  pricing-source.ts       price-list fetch and cache
  knowledge.ts            memory files, workflow artifacts, subagent transcripts
  knowledge-parse.ts      incremental parse -> workflow/background signals
  mcp-config.ts           MCP servers: read, edit, per-project and global switches
  mcp-tools.ts            tool definitions recovered from the transcript
  subagent-usage.ts       per-subagent token and cost totals
  hooks-config.ts         hooks editor
  commands-config.ts      slash-command editor
  plugin-config.ts        installed-plugin records and toggles
  plugin-remote.ts        marketplace catalogues and update checks
  agent-desktop.ts        Computer Use page: CLI detection, permissions, skill
  browser-use.ts          Browser Use page: CLI, doctor, sessions, skill override
  provider-support.ts     shared helpers for the two pages above
  processes.ts            background-task process matching and group kill
  json-file.ts, config.ts file IO and settings helpers
  types.ts                shared types
media-src/
  agent.ts                transcript-panel renderer source (bundled to media/agent.js)
media/                    webview assets; agent.js is generated, the rest is hand-written
  shared.css              shell, section chrome, theme vars, widget primitives
  panel.css / panel.js    Context view
  knowledge-section.*     Workflow and Background sections
  agents.css / agents.js  configuration editor
  plugins.css / plugins.js, settings.css, browser-use.js, computer-use.js
  token-usage.css / token-usage.js   Token Usage page (editor area)
  icon.svg, customize-icon.svg        view icons
  third-party-licenses.txt            bundled licence texts
```

`knowledge-section.js` must be loaded **before** `panel.js` in the Context
view's shell: it publishes `window.ClaudeKnowledgeSections`, which `panel.js`
reads at the top of its IIFE. The split keeps ~380 lines of workflow-tree
walking out of a file that is otherwise about token counts.

`node:sqlite` (built into Node 22.5+) reads VS Code's state database. Each db is
opened read-only in place and never modified; the editor's short write-lock is
tolerated by retrying.

Output is logged to the **Claude Cockpit** output channel.
