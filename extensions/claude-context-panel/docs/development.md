# Development

Building, running and packaging the extension, plus the source layout.

## Install (development)

From the extension directory (`extensions/claude-context-panel`):

```bash
npm ci
npm run compile        # or: npm run watch
npm run package        # produces claude-context-panel-0.20.5.vsix
```

Then either:

```bash
"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
  --install-extension claude-context-panel-0.20.5.vsix
```

or open the project folder in VS Code and press `F5` to launch an Extension
Development Host.

The panel appears in the activity bar as **Claude Ctx**.


## Development notes

```
src/
  extension.ts   activation, both views' lifecycle, refresh loops, config editors
  tabTracker.ts  active-tab resolution, workspace state access
  scanner.ts     incremental transcript parsing and metric aggregation
  usage-parse.ts per-transcript daily/model token counts and cache shape
  token-usage.ts machine-wide usage service, disk cache and snapshot builder
  token-usage-view.ts  current-project status-bar brief and Token Usage page
  estimate.ts    category estimation, skill/MCP enumeration
  pricing.ts     per-model token pricing
  knowledge.ts   task list, plan file and memory file readers (Knowledge view)
  knowledge-parse.ts  incremental transcript parse -> workflow/background signals
  processes.ts   background-task process matching and group kill
  types.ts       shared types
media/
  shared.css        shell, section chrome, theme vars, widget primitives (both views)
  panel.css         Context view styles, using VS Code theme variables
  panel.js          Context view renderer (no framework)
  knowledge-section.css  Workflow/Background section styles (Context view)
  knowledge-section.js   Workflow/Background renderers, published on `window`
  knowledge.css    Knowledge view styles
  knowledge.js     Knowledge view renderer
  token-usage.css  Token Usage page styles (editor area)
  token-usage.js   Token Usage page renderer
  icon.svg             Context view icon
  knowledge-icon.svg   Knowledge view icon
```

`knowledge-section.js` must be loaded **before** `panel.js` in the Context
view's shell: it publishes `window.ClaudeKnowledgeSections`, which `panel.js`
reads at the top of its IIFE. The split keeps ~380 lines of workflow-tree
walking out of a file that is otherwise about token counts; the Knowledge view
does not load it at all.

`node:sqlite` (built into Node 22.5+) reads VS Code's state database. Each db is
opened read-only in place and never modified; the editor's short write-lock is
tolerated by retrying.

Output is logged to the **Claude Context Panel** output channel.
