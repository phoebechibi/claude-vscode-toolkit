# Claude Cockpit

**English** | [简体中文](README.zh-CN.md)

A VS Code cockpit for Claude Code: see where the context window goes, what each
turn actually cost, which subagents and processes are running, and what the session
has loaded — and edit the subagents, skills, MCP servers, hooks, slash commands
and plugins behind it.

*Formerly **Claude Context Panel**. The extension id, command ids and settings
keys are unchanged, so existing installs keep working.*

> This is an unofficial extension. It is not affiliated with, endorsed by, or sponsored by Anthropic or Microsoft.

![The Context view: context-window usage, the six-way split, cache hit rate and turn stats for the active session](docs/images/context-panel.png)

## What it does

Two activity-bar entries, both under **Claude Cockpit**:

| View | What it is |
|---|---|
| **Context** | Live context-window usage, turn statistics, context sources, memory files, subagents, workflow runs and background tasks for the session you are talking to |
| **Customize** | A launcher for the configuration editor (Subagents / Skills / MCP / Hooks / Commands), the plugin editor (Plugins / Marketplace) and the Computer Use / Browser Use pages. They open in their own editor tabs, not in the sidebar, and nothing opens by itself. The Plugins card carries a count badge when installed plugins have a newer marketplace version |

The Context view follows the active Claude Code tab, so switching tabs switches
the data.

![The Customize view: launcher cards for Subagents, Skills, MCP servers, Hooks, Commands, Plugins, Computer Use and Browser Use](docs/images/customize-view.png)

Each card opens its editor in its own tab. The Subagents editor, for example,
lists user and built-in subagents with their model, tool access and prompt:

![The Subagents editor: user and built-in subagents with model, tool access and toggle](docs/images/customize-editor.png)

A status-bar item at the right shows today's token usage for the current
workspace; clicking it opens the full, machine-wide
[Token Usage page](#token-usage).

### The Context view

| Section | What it shows |
|---|---|
| **Context** | Current context size as a share of the model's window. The bar is the six-way split stacked in the categories' own colours, with the unfilled remainder as a track; the percentage turns amber past 60% and red past 85%. The live figure is the most recent real request, never the placeholder Claude Code writes when a reply starts streaming |
| **Context windows** | The six-way split, largest share first — messages are derived from the transcript and rescaled to fit the measured context, so they are approximate; system prompt, system tools, MCP tools, skills and meta context are estimated — each row carrying its colour swatch, plus the cache hit rate — cache reads over the whole prompt, main conversation and subagents, the same token-weighted figure `/cost` reports (the per-request mean and the main/subagent split are in the tooltip). **Memory files** is one more line in that list, aligned with the categories and collapsed by default: the instruction files this session loaded (filled dot), then the rest of the project's memory directory (hollow dot), each with its file size (write time in the tooltip); the badge counts loaded / total, clicking a row opens it, right-clicking one offers open, reveal in the OS file manager (Reveal in Finder on macOS) and delete — behind a confirmation, moving the file to the trash — and the row is absent for a project with no memory |
| **Turn stats** | Latest Rate and Recent (10) — how fast the model is emitting right now, from the requests that timed their own thinking — plus a session-wide decode estimate, whole-turn rate, elapsed, model time, tool time, *your* time, idle, tokens in/out, cache hit rate, cost and request count. The collapsed badge carries Latest Rate and hides when expanded, where the Latest Rate row shows that same figure with its tooltip |
| **Context sources** | The skills enabled for the session, including ones enabled plugins contribute: active out of found, counted the way the Skills editor counts them — a skill whose frontmatter sets `disable-model-invocation` still counts, because it runs as a slash command, and the row's tooltip gives the narrower number the model is actually shown plus the names left out. MCP servers from user/project config and enabled plugins show active out of defined, so a server switched off for the project or awaiting `.mcp.json` approval is visible rather than silently missing; plugins show enabled out of installed. Each row's tooltip also lists what this session *used* of that source, with the context that use occupied: a skill's injected body, an MCP call's input and result, falling back to call counts where the transcript recorded no size |
| **Subagents** | One row per Task subagent, read incrementally from its own transcript: tier, live timer, requests, tokens, cost and context. Context and wall-clock time stay per subagent; tokens, cost, requests and cache are true totals. Clicking a row opens that subagent's transcript in a live editor view: the panel polls the file once a second, keeps to the bottom while you are there (a "N new messages" pill otherwise), renders tool calls as cards with their result folded inside, thinking blocks as foldable previews, marks Edit/Write with a +N −M badge over a tinted unified diff, opens a path a tool named in the editor on click, and renders assistant prose as markdown with highlighted code — the same typography, code-block chrome, fold-at-20-lines behaviour, curated language set and theme palette as the chat-kit extension's Chat Polish |
| **Workflow** | A `Workflow(...)` run as a three-level tree (run → phases → subagents), with status derived from the artifact journal; clicking a subagent opens its full transcript in an editor |
| **Background** | Shell processes launched with `run_in_background` (including ones auto-backgrounded by a tool timeout), reconstructed from the transcript, with a best-effort stop button on macOS/Linux. Both Workflow and Background stay hidden when empty |

The turn-stats split is deliberately disjoint: model time is API request time,
tool time is execution, your time is the gap between turns, and idle is the
remainder, so the four rows add up to elapsed instead of leaving most of a long
session unaccounted. Every request re-reads its whole prompt before emitting, so
output ÷ request time measures prompt processing as much as generation and
falls as the context grows; the rate rows report decoding instead, from the
requests that timed their own thinking, or from the slope of request time
against output tokens for the session figure. Latest Rate follows a slowdown as
it happens, Recent (10) steadies it, and the end-to-end figure stays in the
tooltip. Tokens are session consumption, not a context size. The full method, including which figures are
exact and which are reconstructed, is in
[measurement.md](docs/measurement.md).

Only metrics with an intrinsic good→bad direction are coloured (context used,
cache hit rate), using VS Code's theme chart palette so they adapt
to light/dark and any installed theme. Durations, token totals, cost and request
counts stay neutral, and a value that is not present renders as an em dash
rather than a confident `0`.

### Token usage

The status bar carries a brief of **today in the active workspace**: total
tokens and, when a price is known, the estimated cost. Its tooltip names the
project and adds the input/output/cache split, requests, sessions, models and
cache hit rate. Clicking it — or running `Claude Cockpit: Open Token
Usage` from the Command Palette — opens a machine-wide editor page:

![The Token Usage page: the all-time total and the Today card, with its cost estimate, request count and cache hit rate](docs/images/token-usage.png)

| Block | What it shows |
|---|---|
| **Today** | Today's tokens split into input, output, cache writes and cache reads, with cost, requests, sessions, models, cache hit rate and tool calls |
| **Daily tokens** | The last 90 days as one column per day stacked by model; toggle **Total** / **Fresh** (fresh excludes cache reads), hover a day for its breakdown, click to pin the detail card |
| **Token activity** | A 12-month heatmap with **Daily**, **Weekly** and **Cumulative** modes: per-day cells, one bar per week, or a running total through each week |
| **Models** | All-time tokens, share and estimated cost per model; the four largest get their own color and the rest fold into **Other** |
| **Most used plugins & skills** | Installed skills and MCP servers by invocation count |

The page reads every transcript under `~/.claude/projects`, including subagent
transcripts, so the figure covers the whole machine rather than the current
workspace. The first scan reads the full history (a few seconds on a large
archive); later scans reopen only transcripts whose size or mtime changed, using
a cache in the extension's global storage. Costs are estimates from the same
price table the panel uses; a model with no known price is shown as `—` instead
of an invented number. Nothing is uploaded.

### Which session it shows

In priority order: the active tab, the official sidebar's selection, then the
busiest live session for the current workspace — headless runs (`claude -p`,
SDK callers) are skipped, since they have no tab behind them. Use the list
button in the title bar (*Select Session Manually*) to pin a session; while
pinned, switching tabs does not change the panel, and the picker offers
"Follow active tab again". Two tabs both titled "Claude Code" are
distinguished by each tab's persisted `state.sessionID`, not by title alone.
If several tabs remain ambiguous the panel says so and asks you to pick one.
Switching to a blank "New session" tab clears the panel at once and shows the
new-conversation state — it never keeps the previous conversation on screen.
When VS Code keeps an abandoned second storage directory for the same folder
(a copied profile, a retargeted folder), the one written most recently is
read. The header names the session with the CLI's own generated title, the
same one the official tab shows; the live record's slug (`<project>-<2 hex>`)
is never printed as a name. Details:
[session-detection.md](docs/session-detection.md).

### Performance

The transcript is parsed incrementally: each refresh reads only the bytes
appended since the last one and folds them into running state, so a refresh with
no new bytes is sub-millisecond. Subagent transcripts use one incremental cursor
per file. The webview skips a repaint when nothing visible changed and defers
one while the pointer is over the panel. Refreshes are also event-driven — tab
changes and transcript writes trigger an immediate update — so the polling
interval is only a fallback. A tab change that arrives while a refresh is
already running is queued and re-rendered as soon as that pass ends, rather
than being dropped until the next poll.

### The editors

Subagents, skills, MCP servers, hooks and slash commands are **one editor with
five tabs**, sharing one scope selector; plugins are a **separate editor with
two tabs** because they come from installed records plus marketplace catalogues
rather than authored config files. Both editors use Claude Code's User /
Project / Local tier model, so anything changed here is what the CLI picks up
on the next session. The plugin editor's Plugins tab has the tier selector
(which tier's `enabledPlugins` its toggle edits); the Marketplace tab is locked
to the user tier, so a fetched plugin works in every project. Project- and
local-scoped installs are only visible in the project they belong to. Subagent
enable/disable renames the file (`foo.md` ⇄ `foo.md.disabled`); skills use
`skillOverrides`; MCP servers cover stdio, http, sse and ws and honour the
`.mcp.json` approval lists. A card counts the env vars, headers and **tools**
a server has; the tool chip is clickable and its circled mark opens the tool
names in a small list, one per line. The list comes from the definitions
Claude Code recorded in the most recent transcript, because MCP tools are
discovered over the protocol and are not stored in the server's config file. Rows that belong to another tier stay editable in the Project and
Local views: the form's Scope field is fixed to the tier that owns the file,
so saving or deleting writes there rather than into the view's store. MCP
has two kinds of switch. A project's rows (Project and Local tiers) toggle
per project — they write this project's `disabledMcpServers` in
`~/.claude.json`, the same key `/mcp disable` writes, and a card shows *off
in N projects* when other projects keep the server disabled. The User tier's
own row's switch is the global one: switching it off moves the definition
from `mcpServers` to `mcpServersOff` in `~/.claude.json`, a key Claude Code
ignores, so every project stops loading it while nothing is deleted — its
environment, headers and OAuth setup are kept, and switching it back on
restores it. A project that needs the server anyway can switch it on from its
own Project or Local view: that copies the parked definition into the
project's private record (the entry `claude mcp add -s local` writes), so it
runs in that project and in no other, and the card says *on in this project
only* (or *off everywhere*, with the projects that opted back in named). Those
per-project records are filed under the key Claude Code itself uses — the
folder's git root, or the main checkout for a linked worktree — so a project
opened at a repository subfolder or a worktree gets the same switches as one
opened at the root. Remote MCP servers Claude Code can authenticate with OAuth get an
**Auth** button on their card; once the CLI holds a credential it becomes
**Clear auth**. Both run the CLI in a background terminal
(`claude mcp login/logout <server>`), followed by `claude mcp get`, so the
browser flow proceeds without stealing focus; the button shows a loading state
and a second flow is refused while one runs. Plugin servers use their
namespaced name (`plugin:<plugin>:<server>`); the panel reads the CLI's
`mcp-needs-auth-cache.json` and never stores credentials. The Hooks tab writes
the `hooks` object in `settings.json`, including command, HTTP, MCP-tool,
prompt and subagent handlers; the Commands tab writes plain `.md` files under
`commands/`, with namespaces (`frontend/component.md` →
`/frontend:component`). Both tabs also list what
enabled plugins ship — commands and hooks grouped under their plugin —
read-only, because a plugin update replaces those files. The plugin editor
installs, updates, uninstalls and adds or removes marketplaces by running the
`claude plugin` CLI directly from the extension and reading its `--json`
result, rather than reimplementing the fetcher or depending on a background
terminal; failures come back to the panel with the CLI's own message and
failure code, and every button unlocks when the process exits. An installed
plugin's card and detail page offer **Uninstall**, which asks once (naming the
install path and tier) and removes it from the tier it was installed at.
Registry records whose install directory has gone missing stay listed with a
`files missing` chip so they can be uninstalled or repaired by reinstalling.
When the marketplace reports a newer version than the installed one, the card
shows that version beside the current one and an **Update** button, which
re-checks the marketplace, confirms the version change and runs
`claude plugin update` at the installed tier. Versions are compared only when
both are version-shaped, so a commit-sha install shows no button rather than a
false one. A plugin installed by a marketplace command source first shows the
command and its hash in a confirmation modal and is accepted through the
CLI's `--accept-command` only when you approve it. **Remove** on a marketplace
runs the CLI's removal across every scope, which also uninstalls the plugins
installed from it and deletes their saved options, secrets and data.
Clicking a plugin opens a detail page grouping the subagents, skills, MCP
servers, commands and hooks it ships. An
installed plugin that declares `userConfig` also gets a Configuration card at
the bottom, where its values are edited and saved to the user settings file
(Claude Code reads plugin options from that tier only).

The **Computer Use** page is a settings surface for
[agent-desktop](https://github.com/vercel-labs/agent-desktop): an
accessibility-tree CLI that lets an agent drive apps headless by default, with
your pointer and focus untouched. It is wired as **a skill plus the CLI** — no
MCP server, so its 57 commands cost no context until the skill tells the agent
to run one. Every fact on the page comes from the tool itself: the binary's
path and version, its `status` report (Accessibility, Screen Recording and
Automation, with the note that macOS grants these to the app that *launches*
the CLI — here, VS Code — not to a helper), and the skill on disk plus the
override Claude Code obeys. A `Grant` or `Unknown` pill runs the CLI's own
`permissions --guide`, which opens System Settings under a panel naming the app
to add and walks the missing grants one at a time. Automation (Apple Events)
is granted per app on first use, so it gets a row only when macOS actually
refused it rather than a third pill that looks like a switch. **Check** asks npm for the newest release and **Update** installs it.
The CLI is looked up in `~/.local/bin` first and then nvm's per-version
directories (newest first), and **Install** / **Update** run
`npm install -g --prefix "$HOME/.local" agent-desktop` and
`npm install -g --prefix "$HOME/.local" agent-desktop@latest`, so upgrading or
removing an nvm Node version does not take the CLI with it.
Nothing is downloaded or granted silently. The `agent-desktop` skill stays listed read-only under a **Computer
Use** group in the Skills tab, without a second switch.

The **Browser Use** page is the same shape for
[agent-browser](https://github.com/vercel-labs/agent-browser), a native CLI
(Vercel Labs, Apache-2.0) that gives an agent a browser it drives one command
at a time — an accessibility snapshot in, a `@e1` ref back. It reports the
`agent-browser` CLI (path and version), the browser `agent-browser doctor`
says it will drive (Chrome for Testing its own `install` downloads, or the
system Chrome it finds), and the live sessions its own `session list` names.
There is no desktop app: **Install** runs
`npm install -g --prefix "$HOME/.local" agent-browser`, **Update** uses
`agent-browser@latest` with the same prefix, and **Download** runs
`agent-browser install` using the CLI path the page resolved. The CLI lookup probes
`~/.local/bin` before nvm's per-version directories, so an nvm Node upgrade
does not hide the binary. The switch writes Claude Code's own
`skillOverrides` entry rather than touching the skill files: the directory is
shared with every other agent on the machine and the skills.sh installer can
recreate it, so removing it would be both wider than Claude Code and undone by
the next install. The toggle's description says when the skills directory is
shared, **Check** asks npm for the newest release and **Update** installs it,
and **Install skill** hands the skills.sh installer to a terminal; nothing is
downloaded silently. Its skill is listed read-only under a **Browser Use**
group in the Skills tab, without a switch. There is no MCP server and no OS
permission to report, and the page says so by omission rather than inventing a
second switch.

| Entry | Command |
|---|---|
| Customize (activity bar) | Launcher: Subagents / Skills / MCP / Hooks / Commands open the configuration editor; Plugins opens the plugin editor; Computer Use and Browser Use open their settings pages |
| Palette only | **Claude Cockpit: Edit Subagents** (`claudeContextPanel.editAgents`) |
| Palette only | **Claude Cockpit: Edit Skills** (`claudeContextPanel.editSkills`) |
| Palette only | **Claude Cockpit: Edit MCP Servers** (`claudeContextPanel.editMcp`) |
| Palette only | **Claude Cockpit: Edit Hooks** (`claudeContextPanel.editHooks`) |
| Palette only | **Claude Cockpit: Edit Commands** (`claudeContextPanel.editCommands`) |
| Palette only | **Claude Cockpit: Edit Plugins** (`claudeContextPanel.editPlugins`) |
| Palette only | **Claude Cockpit: Open Token Usage** (`claudeContextPanel.openTokenUsage`) |
| View title bar | **Refresh** (`claudeContextPanel.refresh`) |
| View title bar | **Select Session Manually** (`claudeContextPanel.pickSession`) |

The editor details — scopes, frontmatter, tool pickers, plugin state and the
webview handshake — are in [configuration.md](docs/configuration.md). Pricing
and where model rates come from are in [pricing.md](docs/pricing.md); session
resolution is in [session-detection.md](docs/session-detection.md); known limits
are in [limitations.md](docs/limitations.md).

## Install and requirements

From a packaged VSIX: download it from
[GitHub Releases](https://github.com/phoebechibi/claude-vscode-toolkit/releases)
and use **Extensions: Install from VSIX…**, or:

```bash
code --install-extension claude-context-panel-<version>.vsix
```

Once the extension is listed in the Marketplace or Open VSX,
`code --install-extension phoebechibi.claude-context-panel` does the same.

From source:

```bash
git clone https://github.com/phoebechibi/claude-vscode-toolkit.git
cd claude-vscode-toolkit/extensions/claude-context-panel
npm ci
npm run compile        # or: npm run watch
npm run package        # produces claude-context-panel-<version>.vsix
```

Then install the produced `.vsix` with `code --install-extension <file>.vsix --force`
(or the `code` binary inside the app bundle, below), and reload the window. The
full sequence — including uninstall and what it leaves behind — is in the
repository's [install and uninstall guide](https://github.com/phoebechibi/claude-vscode-toolkit/blob/main/docs/install-and-uninstall.md).

If `code` is not on your PATH:

```bash
"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
  --install-extension <file>.vsix --force
```

You can also open the extension folder in VS Code and press `F5` to launch an
Extension Development Host — enough to read the views, but the extension only
does its real work against your installed transcripts and settings. The panel
appears in the activity bar as **Claude Cockpit**.

Requirements:

- VS Code 1.140 or newer (`engines.vscode` is `^1.140.0`).
- Claude Code used on the same machine. The panel reads the transcripts and
  configuration the CLI writes under `~/.claude`; it does not start sessions or
  call the API. Some features also read `~/.claude.json`.
- No account, token or credential is needed. The extension never touches your
  credentials.
- The official `anthropic.claude-code` extension is **optional** and only
  needed for "follow the active tab" (see Compatibility).

The transcript must exist: start at least one Claude Code session before
expecting numbers. If the panel looks stuck, check View → Output → **Claude
Cockpit**, then run *Select Session Manually* → *Follow active tab again*.

## Features that are off or hidden until something else is true

Nothing here needs enabling to see the core views, but these parts of the
extension only appear or only work when their condition holds:

| Feature | When it appears or works |
| --- | --- |
| **Token Usage page** | Always available, but it stays empty until one transcript exists. Open it from the status-bar item or `Claude Cockpit: Open Token Usage`. |
| **Follow the active tab** | Needs the official `anthropic.claude-code` extension **and** a VS Code whose Node build exposes `node:sqlite`. Without either, the panel falls back to live sessions and manual session picking; nothing else changes. |
| **Memory files row** | Hidden for a project with no memory. It is collapsed by default even when present. |
| **Workflow and Background sections** | Hidden while empty. Background only lists processes launched with `run_in_background`; its **Stop** button is macOS/Linux only. |
| **Estimated category split** | Shown by default; `claudeContextPanel.showEstimates: false` hides the six-way breakdown and leaves the measured total. |
| **Model prices and cost figures** | Cost needs a price for the model. The built-in table covers common models; `pricingFile` adds your own, and `pricingFetch: false` turns the price-list download off entirely (cost then shows `—` for models it does not know). |
| **Remote plugin marketplaces** | The Marketplace tab fetches catalogues only when you open or refresh it; browsing is offline until you do. |
| **Computer Use / Browser Use pages** | Each reports the tool it manages (`agent-desktop`, `agent-browser`) and offers **Install** when the CLI is absent. Nothing is downloaded until you confirm. Their Skills entries appear read-only, without a switch. |
| **Plugin count badge** | Appears only when an installed plugin has a newer version in a marketplace you have fetched. |
| **Session trajectories / subagent transcripts** | Open in an editor tab from a row; they are not a sidebar view and nothing opens by itself. |

## Uninstall

Uninstalling the extension is enough: it patches nothing and runs no helper.
What stays behind:

- The `claudeContextPanel.*` settings in `settings.json`; VS Code keeps an
  uninstalled extension's settings.
- Its own price and token-usage caches in VS Code's global storage
  (`~/.config/Code/User/globalStorage/phoebechibi.claude-context-panel` on
  Linux, `~/Library/Application Support/Code/User/globalStorage/…` on macOS).
  Delete the folder if you want them gone; they are rebuilt on the next
  install.
- Any file you edited through its editors (subagents, skills, MCP, hooks,
  commands, plugins) — those are your configuration, not the extension's.

## Settings

All settings live under `claudeContextPanel`. The full table, with the same
descriptions, is in [docs/configuration.md](docs/configuration.md#settings).

| Setting | Default | What it does |
| --- | --- | --- |
| `claudeContextPanel.refreshIntervalBusy` | `1` | Seconds between refreshes while a session is busy. |
| `claudeContextPanel.refreshIntervalIdle` | `5` | Seconds between refreshes while idle. |
| `claudeContextPanel.claudeHome` | `~/.claude` | Claude config directory to read. |
| `claudeContextPanel.showEstimates` | `true` | Show the estimated category breakdown in the Context view. |
| `claudeContextPanel.pricingFile` | `~/.claude/context-panel-pricing.json` | Third-party prices, USD per MTok, keyed by model id. |
| `claudeContextPanel.pricingFetch` | `true` | Fetch a public model price list and cache it on disk (one HTTPS request per refresh period). |
| `claudeContextPanel.pricingUrl` | `https://openrouter.ai/api/v1/models` | Endpoint used by `pricingFetch`. |
| `claudeContextPanel.pricingRefreshHours` | `24` | How long a fetched price list stays fresh. |

## Privacy

Everything is read from local files. The extension reads:

- the full Claude Code transcripts under `~/.claude/projects` (main sessions,
  subagent transcripts and workflow journals), plus `~/.claude/sessions/*.json`,
  `~/.claude/tasks`, `~/.claude/plans` and the project memory directory;
- `~/.claude.json`, `~/.claude/mcp-needs-auth-cache.json` (which MCP servers
  are waiting for a login; names and timestamps only), and the subagent, skill,
  MCP, hook, command and plugin configuration files — including
  `~/.claude/settings.json`,
  `.claude/settings.json`, `.claude/settings.local.json`, `.mcp.json`,
  `~/.claude/agents`, `~/.claude/skills`, `~/.claude/commands`,
  `.claude/commands`, `~/.claude/plugins/installed_plugins.json` and
  `~/.claude/plugins/known_marketplaces.json`;
- every VS Code `workspaceStorage` `state.vscdb` — each database is opened
  read-only in place and never modified; the extension tolerates the editor's
  short write-lock by retrying — to map tabs to sessions.

Configuration is written only when you use the editors: the subagent, skill, MCP,
hook, command and plugin files listed above, including deletion of a subagent,
skill or command file and removal of a hook handler. Besides that, the only things written are its own cached model-price list
and token-usage cache in the extension's global storage. The usage and
token-usage pages are read-only.

Outbound network calls are limited to three explicit, non-session-data paths:

- **Model prices** (`openrouter.ai` by default): one HTTPS GET per refresh
  period when `claudeContextPanel.pricingFetch` is on. Sends no session data
  and can be disabled.
- **Plugin marketplace catalogues** (`api.github.com` and
  `raw.githubusercontent.com`): only when you browse or refresh remote
  marketplaces in the Plugins editor (honouring your system proxy via
  `https-proxy-agent`).
- **Companion tool version checks** (`registry.npmjs.org`): checking the latest
  `agent-desktop` / `agent-browser` package version when you open the Computer
  Use or Browser Use editors.

No session transcript, code, or credential ever leaves the machine (running
an action in the Plugins editor lets the Claude Code CLI it invokes make that
CLI's own marketplace and plugin download requests).

## Compatibility

"Follow the active tab" needs the official `anthropic.claude-code` extension
plus a VS Code whose Node build exposes `node:sqlite`. Without them the panel
falls back to live sessions and manual session picking, and the rest of the
views are unaffected.

The panel depends on private, undocumented on-disk formats that can change
between Claude Code and VS Code releases: the transcript JSONL schema under
`~/.claude/projects`, the `sessions`, `tasks` and `plans` layouts, the config
files and plugin registries above, and VS Code's `workspaceStorage`
`state.vscdb` plus persisted webview tab state (`state.sessionID`, the official
extension's `panelTabSessions`, and the
`memento/webviewView.claudeVSCodeSidebarSecondary` selection). When a format
changes, the panel reports a parse error or leaves the affected figure out
rather than showing an invented number; an unrecognised model window falls back
to 200K and says the window was assumed, and an unpriced model is shown as `?`
rather than estimated.

`node:sqlite` is only used for the tab-to-session mapping and has a documented
fallback. If the running VS Code does not expose it, tab following is
unavailable but the other views work.

## Development

```bash
npm ci
npm run watch      # rebuild on change
npm run compile    # production build
npm run typecheck
npm run package    # vsce package --no-dependencies
node ../../scripts/verify-vsix.mjs
```

Press `F5` for an Extension Development Host. Source layout, the webview script
load order and the `node:sqlite` note are in
[development.md](docs/development.md).

## License

MIT. See [LICENSE](LICENSE). Third-party license texts for bundled libraries
are in [media/third-party-licenses.txt](media/third-party-licenses.txt).
