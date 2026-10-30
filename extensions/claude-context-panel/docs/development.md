# Development

Building, running and packaging the extension, plus the source layout.

## Install (development)

From the extension directory (`extensions/claude-context-panel`):

```bash
npm ci
npm run compile        # or: npm run watch
npm run package        # produces claude-context-panel-<version>.vsix
```

Then either:

```bash
"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
  --install-extension claude-context-panel-<version>.vsix
```

or open the project folder in VS Code and press `F5` to launch an Extension
Development Host.

The panel appears in the activity bar as **Claude Cockpit**.


## Development notes

```
src/
  extension.ts   activation, the view's lifecycle, refresh loops, config editors
  tabTracker.ts  active-tab resolution, workspace state access
  scanner.ts     incremental transcript parsing and metric aggregation
  usage-parse.ts per-transcript daily/model token counts and cache shape
  token-usage.ts machine-wide usage service, disk cache and snapshot builder
  token-usage-view.ts  current-project status-bar brief and Token Usage page
  estimate.ts    category estimation, skill/MCP enumeration
  pricing.ts     per-model token pricing
  knowledge.ts   memory file reader, workflow artifacts, subagent transcripts
  knowledge-parse.ts  incremental transcript parse -> workflow/background signals
  processes.ts   background-task process matching and group kill
  types.ts       shared types
media/
  shared.css        shell, section chrome, theme vars, widget primitives
  panel.css         Context view styles, using VS Code theme variables
  panel.js          Context view renderer (no framework)
  knowledge-section.css  Workflow/Background section styles
  knowledge-section.js   Workflow/Background renderers, published on `window`
  token-usage.css  Token Usage page styles (editor area)
  token-usage.js   Token Usage page renderer
  icon.svg             Context view icon
```

`knowledge-section.js` must be loaded **before** `panel.js` in the Context
view's shell: it publishes `window.ClaudeKnowledgeSections`, which `panel.js`
reads at the top of its IIFE. The split keeps ~380 lines of workflow-tree
walking out of a file that is otherwise about token counts.

`node:sqlite` (built into Node 22.5+) reads VS Code's state database. Each db is
opened read-only in place and never modified; the editor's short write-lock is
tolerated by retrying.

Output is logged to the **Claude Cockpit** output channel.
