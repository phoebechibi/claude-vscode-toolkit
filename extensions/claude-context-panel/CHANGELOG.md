# Changelog

All notable changes to this extension are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project
adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.41.8] - 2026-12-28

### Fixed

- **Browser Use and Computer Use survive nvm Node upgrades.** Both CLIs were
  looked up behind nvm's per-version bin directories, and the install/update
  commands put new binaries into the active nvm version's bin, so upgrading or
  removing that Node version made the CLIs disappear or left a copy the panel
  could not find. The shared executable lookup now probes the
  version-independent `~/.local/bin` before nvm's newest-first directories,
  install/update commands write to `npm install -g --prefix "$HOME/.local"`,
  and the browser download runs `agent-browser install` on the resolved CLI
  path, so a terminal without `~/.local/bin` on PATH still finds the CLI.
- **Plugins editor actions run the Claude Code CLI directly.** Install,
  Update, Uninstall, Add marketplace and Remove used to type `claude plugin`
  into a hidden background terminal and wait for shell integration or a
  three-minute timeout; without shell integration the controls stayed locked
  and uninstall/remove appeared to fail. They now run the CLI as a child
  process with `--json`, read its own result and error, and unlock when it
  exits. The child environment strips Claude Code session markers so a
  marketplace command source can run outside the session; a
  `command_source_refused` result shows the exact command and sha256 in a
  second confirmation and retries with `--accept-command` only when approved.
- **Stale plugin install records stay visible and removable.** A registry
  entry whose `installPath` no longer exists was filtered out of the Plugins
  tab, so it could neither be uninstalled nor repaired. Such records are now
  listed with a `files missing` chip, their toggle is disabled, and
  Uninstall removes the stale entry through the CLI; reinstalling from the
  Marketplace tab repairs the missing files, while the Marketplace no longer
  marks a broken install as installed.
- **Removing a marketplace says what the CLI actually does.** The removal
  modal claimed plugins installed from it stay installed; `claude plugin
  marketplace remove` also uninstalls those plugins and deletes their saved
  options, secrets and data. The modal and docs now state that side effect,
  and the success message reports how many plugins were uninstalled.

## [0.41.7] - 2026-12-17

### Fixed

- **Latest Rate no longer quotes a measurement from an hour ago.** A provider
  can stop reporting thinking tokens partway through a session — one real
  session ran 185 requests without a single one after it switched routing — and
  Latest Rate kept showing the newest request that had ever measured itself,
  three hours stale, as the current speed. The measurement is now bounded to the
  last ten requests, the same span as Recent (10); past that, Latest Rate falls
  back to the newest request's end-to-end figure and its tooltip says prompt
  processing is included.

## [0.41.6] - 2026-12-17

### Removed

- **The rated-speed cap is gone.** Capping a rate needs a model's rated speed,
  and nobody should have to type one: it is not in the transcript, it changes
  with every model switch, and a setting that must be maintained to make a
  number look plausible is not a feature. 0.41.5's `ratedOutputSpeed` setting
  and the cap behind it are removed; the rows report what the transcript
  measures.

  Where that exceeds the model's own units, it is the serving gateway's
  tokenizer showing through — a real session measured ~295–305 tok/s on a
  model rated at ~220, with the thinking pool, the regression and the
  statusline-style response window all agreeing. Every transcript-based tool
  shares that limitation; hook-based tools such as llm-speed-bench avoid it
  only by reporting turn-level `tokens ÷ total seconds`, which includes prompt
  processing and understates decode. The measurement doc explains this rather
  than the UI hiding it behind a clamp.

## [0.41.5] - 2026-12-17

### Changed

- **The rated speed is a setting, not a table in the code.** 0.41.4 capped
  deepseek-v4.1-flash at 220 tok/s with a hard-coded rule, which cannot answer
  "what if I switch models". The new `claudeContextPanel.ratedOutputSpeed`
  setting maps any model id to its rated output speed in tok/s — e.g.
  `{"deepseek-v4.1-flash": 220}` — and the cap follows the session's served
  model. Models without an entry show their measured rate unchanged, so a new
  model needs one settings line, not an extension release.

### Fixed

- **The cap now follows the model that actually served the session.** It was
  keyed on a hard-coded name pattern; it is now looked up per session from the
  configured map, with provider-prefixed ids (`group/model`) matching their
  bare id.

## [0.41.4] - 2026-12-17

### Fixed

- **Rates could exceed the model's physical maximum.** A session on
  `deepseek-v4.1-flash` showed `Latest Rate ~753 tok/s` against a model rated
  at ~220, and even the long thinking blocks that are timed most reliably work
  out to ~295 in the transcript's units. Three independent estimators (thinking
  pool, regression, and the response-window method coralline uses) all agree on
  ~295–305, so the cause is the router's tokenizer: `output_tokens` counts more
  tokens for the same stream than the model's own units. Rates above the served
  model's rated maximum are now capped there, and the tooltip says the raw
  token counts overstate the model's own speed. Models without a known rating
  are left uncapped.

## [0.41.3] - 2026-12-16

### Fixed

- **Absurd rate rows on providers that buffer thinking deltas.** A real session
  reported `Latest Rate ~753 tok/s`, `Recent (10) ~329` against a model that
  actually emits at ~300 tok/s. The transcript's `thinkingDurationMs` is the
  span between streamed thinking deltas, and a provider that delivers a whole
  block in one burst records that span as a millisecond or two while
  `thinking_tokens` stays the real count — 1 ms for 77 tokens was common. A
  thinking interval shorter than half a second is now treated as unmeasured:
  Latest Rate quotes the newest request that measured a believable interval,
  and the window and session pool skip the collapsed ones. The same session
  now reads ~389 / ~309 / ~294, in line with its own regression (~305).

## [0.41.2] - 2026-12-15

### Changed

- **The Turn stats badge no longer duplicates a row.** The collapsed badge
  carries Latest Rate; expanded it now hides, because the Latest Rate row
  already shows that figure with its hover/pin tooltip — the badge could only
  repeat the number behind a less reliable native title. The badge keeps a
  native tooltip for the collapsed state.
- **`10 Step Window` is now `Recent (10)`.** "Step" was a misnomer — the window
  pools the last ten *requests*, not tool steps — and "Window" was jargon. The
  new label keeps the sample count and reads as the recent average beside
  Latest Rate (newest) and Response (whole session).

## [0.41.1] - 2026-12-15

### Fixed

- **A young session no longer shows three em dashes.** Rate rows that need a
  measurement the session has not made yet fell back to nothing at all, which
  read as a broken panel: a new conversation showed `Latest Rate`, `10 Step
  Window`, `Response` and `Whole turn` all as `—` while the badge claimed a
  rate. Each now falls back to the throughput that is measurable — the newest
  request's end-to-end rate, the window's end-to-end rate, the session's output
  over request time — and the tooltip says the figure includes prompt
  processing. Only a rate under one token per second still renders as `—`, and
  end-to-end rows are no longer styled as estimates.

## [0.41.0] - 2026-12-15

### Added

- **Latest Rate and 10 Step Window answer "is it slow right now".** Both are
  measured from the requests that time their own thinking — thinking tokens
  over thinking time — so neither is diluted by prompt processing. Latest Rate
  is the newest measurable request and follows a throttled gateway request by
  request; the window pools the last ten so one estimate cannot swing it. The
  section's collapsed badge carries Latest Rate. When the newest request timed
  no thinking, Latest Rate falls back to its end-to-end rate and the tooltip
  says so.
- **A per-request prompt correction was built and removed before shipping.** The
  interval from the request record to a message's first assistant record is
  prompt processing only when the reply starts with text; when it starts with a
  thinking block it is the block itself, and nothing in the transcript
  separates the two. On real sessions the correction explained seconds that
  were never prefill and overstated the rate, so the live figures now report
  only what was measured.

### Changed

- **Every tooltip in Turn stats is one to three lines.** A paragraph of method
  in a hover reads as a disclaimer; the measurement doc carries the detail.
- **The section badge is no longer the whole-turn rate**, which is not a model
  speed at all.

## [0.40.1] - 2026-12-15

### Fixed

- **Whole turn shows an em dash below 20 measurable requests.** It divided by
  one request's time on a new conversation and printed `~0 tok/s`, asserting the
  same non-measurement the Response row had already stopped claiming.
- **The Model time tooltip no longer calls thinking time diagnostic.** It feeds
  the Response estimate where it covers enough of the output.

## [0.40.0] - 2026-12-15

### Changed

- **Response reports how fast the model emitted, not how long a request took.**
  The old figure divided output tokens by the whole request interval, prompt
  processing included, so on a long session it measured prompt processing more
  than generation and fell as the context grew: one 26-hour session read
  `~50 tok/s` while the same session's own thinking timings read `~113 tok/s`
  and a per-request regression read `~111 tok/s`, and it sank from 76 tok/s over
  the first hundred requests to 35 over the last sixty with no change in model
  speed. The rate now comes from thinking intervals where those cover at least
  20% of the output, otherwise from the slope of request time against output
  tokens with the slowest-buying 10% of requests trimmed, and the end-to-end
  figure moves into the tooltip.
- **A session with too few requests shows an em dash.** One request and two
  output tokens used to render as `~0 tok/s`, which asserted a measurement that
  was never taken; below 20 requests neither rate row claims one.
- **The Turn stats section badge carries the same figure as the Response row**
  instead of the whole-turn rate, which additionally divides by tool time and is
  not a model speed at all.

### Fixed

- **A stalled request no longer distorts the rate.** A retry, a suspended
  machine or a congested afternoon can triple a request's time with no extra
  output; those requests are now trimmed before the fit rather than after, which
  also closes the case where two of them flipped an unfiltered slope negative.

## [0.39.5] - 2026-12-15

### Changed

- **Commands carry the `Claude Cockpit` category**, so the palette reads
  `Claude Cockpit: Open Token Usage` instead of a bare `Open Token Usage` and
  the README and the palette finally agree.
- **`pricingFetch` is described accurately.** Its description claimed the
  setting kept the extension "entirely offline"; turning it off stops the
  automatic price pull only, while the marketplace catalogues and the
  Computer Use / Browser Use version checks remain on-demand requests.
- **The bundled `agent-base`, `debug`, `ms` and `proxy-agent-negotiate`
  licence texts ship with the VSIX.** `https-proxy-agent` pulls them into
  `dist/extension.js`, but only its own licence was reproduced.

## [0.39.4] - 2026-12-15

### Changed

- **README images are linked relatively, so they render in a private
  repository too.** The absolute `raw.githubusercontent.com` URLs answered 404
  to anyone without a session while the repository stayed private. `vsce`'s
  `--baseImagesUrl` rewrites the relative paths back to raw URLs inside the
  packaged README.

## [0.39.3] - 2026-12-13

### Changed

- The minimum VS Code version is now **1.140**: `engines.vscode` is
  `^1.140.0` and `@types/vscode` is pinned to `~1.140.0`, so the API
  surface compiles against the oldest supported editor instead of drifting
  ahead of it.

## [0.39.2] - 2026-12-13

### Fixed

- Updated bundled `dompurify` (in `media/agent.js`) and dev dependencies
  (`esbuild` and `@vscode/vsce` transitive packages) to resolve all high
  severity `npm audit` / Dependabot advisories.

## [0.39.1] - 2026-12-10

### Fixed

- **The Context bar no longer jumps to a multiple of the real window while a
  reply is streaming.** Claude Code 2.1.32x opens a streamed reply with a
  placeholder usage record — the request's whole prompt as `input_tokens`,
  nothing else, no `stop_reason` — and that record was read as the session's
  live number. On a 1M model it showed `970K / 1.0M` (97%) on a conversation
  that was really 286K (28.6%) at that moment, and the figure dropped back
  once the reply finished, which is what made it flicker. The parser now
  ignores an opener (no `stop_reason`, no output or cache tokens) and keeps
  the last real request; the same rule applies to the Token Usage totals,
  whose cache was versioned so a stale inflated aggregate is rebuilt.

## [0.39.0] - 2026-12-08

### Changed

- **The Browser Use page manages agent-browser, not ego lite.** The page that
  switched the `ego-browser` skill now switches
  [agent-browser](https://github.com/vercel-labs/agent-browser)'s, and reports
  the native CLI instead of a desktop app: the `agent-browser` command and its
  version, the Chrome `agent-browser doctor` says it will drive (Chrome for
  Testing or the system Chrome), and the live sessions its own `session list`
  names. There is no app to open any more, so the app row is gone; **Install**
  runs `npm install -g agent-browser`, **Download** runs
  `agent-browser install`, **Check** asks npm for the newest release and
  **Update** installs it, and **Install skill** hands the skills.sh installer
  to a terminal when the skill is missing. The switch still writes
  `skillOverrides["agent-browser"]` in user settings rather than touching the
  skill files, which are shared with every other agent. The Customize launcher
  card, the Skills tab's read-only **Browser Use** group and the host's refusal
  of a stray toggle for that name all move with it.

## [0.38.9] - 2026-12-07

### Fixed

- **Switching to a blank session empties the panel.** A focused "New session"
  tab has no session id anywhere yet, and the panel's fallback treated that as
  "tracker blindness" and picked a live session — usually the very conversation
  you had just left. It now shows the new-conversation state and clears at
  once: the snapshot carries `emptyConfirmed`, so the webview no longer holds
  the previous frame for one more poll (up to five idle seconds). The one-tick
  hold still applies to a genuinely transient gap, such as a window opening or
  closing. The one exception is a rename in flight — a label that matches a
  live session's generated title exactly — which is still followed rather than
  shown empty.

## [0.38.8] - 2026-12-05

### Added

- **Switch a user-scope MCP server off, in every project, without deleting
  it.** The User tier's own row's switch now moves the definition from
  `mcpServers` to `mcpServersOff` in `~/.claude.json` — a key Claude Code
  ignores, so no project loads it — and switching it back moves it home.
  Nothing is lost: env vars, headers and OAuth setup stay in the parked copy.
  Before this every tier's toggle was per project (`/mcp disable`'s key), so
  the row read as off while a new project or another project still loaded it,
  and there was no switch that could turn it off everywhere.

### Changed

- **A project can still opt back in to a globally-off server.** Its Project
  or Local card lists the parked server; switching it on copies the parked
  definition into that project's private record (the entry
  `claude mcp add -s local` writes), so the server runs there and nowhere
  else. The card reads *on in this project only*, and the User-tier row names
  the projects that opted back in instead of claiming *off everywhere*.
- Turning a project's opt-in off again removes its copy, so the project falls
  back to the global off rather than keeping a disabled definition around.
- The MCP tab's count, the Context sources card's defined/active split and
  the delete path all treat parked servers as defined but inactive; deleting
  a parked server deletes the parked copy.

### Fixed

- **Per-project MCP state is filed under the key Claude Code actually reads.**
  The CLI keys `~/.claude.json`'s `projects[...]` by the realpath and by the
  git root — and for a linked worktree, by the MAIN checkout's root, not the
  worktree's — so toggling or opting in from a repository subfolder, a
  worktree or a symlinked path wrote a record the CLI never looked at, and the
  switch looked dead. Those three layouts now resolve to the CLI's own key,
  and a record written under the old literal path is no longer read.

## [0.38.7] - 2026-12-04

### Fixed

- **A workspace with an abandoned storage directory no longer breaks tab
  following.** VS Code keeps more than one `workspaceStorage` directory for the
  same folder when a folder is retargeted or a profile is copied; the left-over
  `state.vscdb` still lists the old tabs and old session ids. The panel picked
  whichever directory the filesystem happened to return first, so in
  `hk_stock` it read a copy last written in November: today's tabs had no
  binding there, resolution failed, and the panel auto-switched to the busy
  session in that workspace — a headless `claude -p` analysis run — and when
  that ended showed its transcript, headed by a bare session id. The
  most-recently-written directory now wins, and a session listed in both
  databases is not counted twice (which had also manufactured false
  ambiguity).
- **Headless runs never take the panel.** A `claude -p` or SDK run
  (`entrypoint: "sdk-cli"`) can be the busiest thing in a workspace while it
  works, but it has no tab behind it. The busy/live fallbacks now skip it, so
  the panel follows the conversation on screen instead of jumping to the job
  and then to its id-headed transcript.

## [0.38.6] - 2026-12-03

### Fixed

- **Switching sessions reacts at once.** A tab change that arrived while a
  refresh was already running was dropped, so the panel kept showing the
  previous session until the next poll — up to five seconds when the panel sat
  idle. That refresh request is now queued and the panel re-renders as soon as
  the in-flight pass ends. The direct tab→session binding also reads VS Code's
  editor memento again: its root was being looked up as a nested object, while
  the memento stores it under the flat key `editorpart.state`, so every tab
  lookup silently fell back to title matching (and to guessing, since every
  fresh tab is titled "Claude Code").
- **The header shows the session's real title.** It printed the live record's
  `name`, which Claude Code derives as a slug (`claude-vscode-toolkit-3c`) —
  the identifier the header used to show. The panel now reads the CLI's
  generated `ai-title` from the transcript — the same name the official tab
  shows — and never prints a derived slug as a title. The session picker uses
  the same rule, so its rows read as conversation titles too, with the short
  id only when a session has no title anywhere.

## [0.38.5] - 2026-11-17

### Changed

- **The two settings pages say less.** Every description on both pages was
  rewritten to its one useful sentence: the toggle says what it loads, the CLI
  row says its path, and a broken skill says it is broken. Removed: the
  paragraph explaining that no MCP server is written, the "57 commands cost no
  context" aside, the shared-skills-directory explanation, the surfaces footer,
  and the tooltips that restated what their button already said. The subtitle
  is one line again.

## [0.38.4] - 2026-11-17

### Changed

- **The Automation row only appears when macOS actually refused it.** It read
  `Per app` beside two real grants, which made it look like a third switch to
  flip — and the pane behind it was usually empty. Automation (Apple Events)
  is granted per source/target app pair the first time a process sends one,
  so it reads `unknown` on almost every machine until then and the CLI's guide
  deliberately skips it. A refusal is now the only case that gets a row, and
  the card note says what Automation is, why it is usually absent, and that
  other computer-use tools hide it for the same reason.

## [0.38.3] - 2026-11-17

### Changed

- **A grant pill runs agent-desktop's own guide.** The CLI ships
  `permissions --guide`, which opens System Settings under a floating panel
  that names the app to add and moves to the next missing grant by itself — a
  better guide than anything this page can draw, and one that stays in step
  with the tool. `Grant` and `Unknown` now call it, and only fall back to
  opening the bare pane (with the three steps written out) when it reports
  `not_needed`, is already running, or cannot start.
- **Automation's pill says `Per app`.** It said `Unknown — open` and implied a
  switch that does not exist: macOS grants Automation per app on first use, and
  the CLI's guide deliberately does not cover it. The pill now says what it is,
  and clicking it explains that instead of opening a pane with nothing to do.

## [0.38.2] - 2026-11-17

### Changed

- **A grant pill explains the switch before it jumps.** Opening System Settings
  straight from a pill left the user in a list of app names with no statement
  of what to change. Each pill now shows one modal first: it names the grant,
  says macOS records it for *Visual Studio Code* (the app that launches the
  CLI), and gives the three steps — find VS Code in the list, switch it on,
  press Refresh — then opens the pane on **Open Settings**. Screen Recording
  adds the quit-and-reopen note.
- **Automation can no longer pretend to be a switch.** Its pill said `Unknown`
  and did nothing. macOS grants Automation per app on first use, so the pill
  now says `Unknown — open`, and clicking it explains that there is no advance
  toggle — the pane only lists apps already allowed — instead of opening a
  panel with nothing to do.
- When both Accessibility and Screen Recording are already granted, the
  footer's **open permission settings** says so in a modal rather than
  opening a pane where nothing is wrong.

## [0.38.1] - 2026-11-17

### Fixed

- **A grant pill did nothing.** The `x-apple.systempreferences:` URL went
  through `vscode.env.openExternal`, which hands it to LaunchServices, and
  macOS opens nothing for that scheme from there. The pane now opens through
  `/usr/bin/open`.

## [0.38.0] - 2026-11-17

### Added

- **Check for updates, and Update.** The CLI row gains **Check**, which fetches
  the npm `latest` document (the page's only network request, and only when
  pressed) and turns the version pill into `v1.3.1 · latest` when nothing is
  newer. A newer release turns the button into a primary **Update**, which
  confirms and runs `npm install -g agent-desktop@latest` in a terminal — the
  skill is bundled in the binary, so it updates with it. A failed check says so
  in the row instead of pretending the version is current.

### Changed

- **The two settings pages show only what changes a decision.** The Skill card
  is gone from both: the skill has no independent switch (the top toggle writes
  it), and every state it can be in — missing, switched off, linked for other
  agents only, broken, shared — already changes that toggle's description, so
  the card only repeated a path. Computer Use's surface list folded into a
  footer hint; Browser Use's muted "Install" row went with the skill card.
- **The one-time retirement of Cua Driver and Open Computer Use is gone.** The
  provider page it belonged to is gone too, and the residue it looked for is
  something to remove by hand once rather than to keep a code path for. The
  Computer Use page is a single provider's settings page again, with no warning
  row, no retirement modal and no machine-wide leftover scan — which also makes
  every read of the page local. The Skills tab still lists `cua-driver` and
  `open-computer-use` as ordinary skills if they exist.

## [0.37.1] - 2026-11-17

### Changed

- **The Computer Use page manages only agent-desktop.** Three providers side by
  side read like a comparison chart; for a setup page it is one decision too
  many, and the default is the only one most people need. The page keeps the
  CLI, grant, skill and surface cards for agent-desktop, and Cua Driver and
  Open Computer Use are no longer shown or managed there. Their entries are
  ordinary MCP servers and skills again in the MCP and Skills tabs.
- **The old wiring is retired once.** If a user-scope `cua-computer-use` or
  `open-computer-use` entry, or one of their skills, is still wired, the page
  says so and switching Computer Use on asks once: the MCP entries are removed
  from `~/.claude.json` and the skill overrides are set to `"off"`. Nothing is
  installed or removed from disk.
- Installing the skill is disabled while the CLI is absent, so the page never
  offers a guide whose first command would fail.

## [0.37.0] - 2026-11-17

### Added

- **Computer Use now offers three providers, with agent-desktop as the
  default.** The page previously managed only Cua Driver. It now shows Agent
  Desktop ([Vercel Labs](https://github.com/vercel-labs/agent-desktop)), Cua
  Driver and [Open Computer
  Use](https://github.com/iFurySt/open-computer-use) side by side, reports each
  one's binary, version, macOS grants and skill from the tool itself, and
  switches between them. Agent Desktop is wired as a **skill plus the CLI** and
  writes no MCP server, so its command surface costs no context until the skill
  is used; Cua and Open Computer Use keep their user-scope MCP entries.

### Changed

- **Exactly one provider is active at a time.** Switching confirms once, in a
  modal that names every change: the previous provider's user-scope MCP entry
  is removed from `~/.claude.json`, its skill override is set to `"off"`, and
  any needed installer runs in a terminal. Nothing is uninstalled, and the
  previous provider can be switched back on. A half-wired provider (an MCP with
  no skill, a skill Claude Code does not load) is reported as *Needs
  attention* instead of quietly reading as off.
- **Cua's toggle now owns its skill, too.** Enabling sets the `cua-driver`
  override on and disabling sets it off, so a switch away from Cua cannot leave
  its guide loading in the next session.
- The Skills and MCP tabs mark `cua-driver`, `agent-desktop`,
  `open-computer-use`, `cua-computer-use` and `open-computer-use` read-only
  under **Computer Use**; the host refuses edits, toggles and deletes aimed at
  those names from any webview.

## [0.36.0] - 2026-11-16

### Added

- **A Browser Use page for ego lite.** The Customize launcher gains a card that
  opens a settings page for [ego lite](https://github.com/citrolabs/ego-lite),
  the desktop browser an agent drives through `ego-browser`. It reports the app
  and its bundle version, the CLI's path and version (with a health check that
  proves the embedded Node runtime answers), and the skill Claude Code loads,
  including whether that skill directory is shared with other agents. The
  switch writes Claude Code's own `skillOverrides` entry rather than the app's
  symlink, which every other agent on the machine also reads and which the app
  recreates on launch.

### Changed

- **The Computer Use page reports the driver's whole skill pack.** The single
  "Installed" pill became the driver's own `cua-driver skills status`: linked
  and missing counts on the row, one row per link folded into an **Agent
  links** list, and an **Update pack** button that refreshes the guide without
  touching the MCP server. Links that resolve to the same file are one row:
  `~/.claude/skills` is often a symlink to `~/.agents/skills`, so Claude Code,
  Codex, Pi and Cursor share one link rather than four. When the driver cannot
  answer, the card falls back to the one directory this panel can read and says
  the report is missing.
- **`ego-browser` joins the skills the Customize pages own.** The Skills tab
  lists it read-only under a **Browser Use** group, and the host refuses a
  toggle, clear or delete aimed at that name from any webview, exactly as it
  already did for `cua-driver`.
- The settings stylesheet is shared by both pages (`media/settings.css`,
  formerly `computer-use.css`).

## [0.35.4] - 2026-11-09

### Fixed

- **The cache hit rate is token-weighted, matching Claude Code and router
  dashboards.** The row averaged each request's cache share equally, so a cold
  first turn and a 100k-token cache miss counted as much as a late turn that
  read 160k tokens from cache: a session whose requests were 90.0% cached by
  tokens displayed 85.9%. The headline is now cache reads over the whole
  prompt (uncached input, cache reads and cache writes), main conversation
  plus subagents — the same figure `/cost` reports. The tooltip keeps the mean
  of the per-request rates as "typical request", with the main/subagent split.

## [0.35.3] - 2026-11-08

### Fixed

- **A forked Skill subagent stops counting when it finishes.** The Subagents
  row treated only `<task-notification>` as a completion, so a foreground
  Skill run — reported as a `tool_result` with `toolUseResult.agentId` and
  status `forked` — stayed "running" until the 30-minute abandonment timer
  even though the main conversation already had its answer. The tool_result's
  agent id is now folded into the completion map. Async Task launches
  (`status: "async_launched"`) still wait for their own notification, so a
  launch is not mistaken for a finish.

## [0.35.2] - 2026-11-08

### Fixed

- **The header no longer prints the same model twice.** The requested alias and
  the served id are compared after removing the `[1m]` window marker — the same
  canonicalisation billing already uses — so `group/deepseek-v4.1-flash[1m]`
  served by `group/deepseek-v4.1-flash` shows one model. The requested →
  served arrow remains when a router genuinely answered with another model.

## [0.35.1] - 2026-11-08

### Fixed

- **Turn stats now add up instead of hiding most of a long session.** Model
  time is measured from the transcript's `api-request` record to the message's
  final record (falling back to the triggering record when an older transcript
  has no request record), and a new **Idle** row carries the remainder. Model +
  tool + your time + idle equals Elapsed; previously gaps over the sanity caps
  left 26.6h of a 40.5h session in no row at all.
- **The "Average TTFT" row is gone.** An assistant record is written when the
  stream ends, so the row was showing end-to-end response time, not time to
  first token; it also displayed a median under an "Average" label. Real TTFT
  needs a streaming or telemetry source, not the transcript.
- **The thinkingDurationMs coverage count is correct.** A positive duration on
  a thinking block was overwritten by the zero on the following text/tool_use
  redraw, so a session with thousands of reported durations could claim zero.
- **An unpriced model no longer renders as `$0`.** Removing an unpriced redraw
  created a zero-valued key in the per-model cost map, which made a session
  whose model had no price look free instead of unknown; it now shows `?` and
  names the model as unpriced.
- **The header names the served model when it differs from the requested
  alias**, e.g. `claude-haiku-5.5[1m] → deepseek-v4.1-flash`, so the model
  shown beside the cost is the one that cost was computed for.

### Changed

- **Response rate uses request time rather than trigger-to-record adjacency.**
  It is output tokens over the `api-request`-to-final-record interval, so a
  tool result written between another request's records can no longer become
  its trigger. The figure now includes prompt processing and is an end-to-end
  response rate, not a decode-only one.

## [0.35.0] - 2026-11-07

### Added

- **The Customize launcher's Plugins card carries an update badge.** When one
  or more installed plugins have a newer marketplace version, a count sits in
  the card's top-right corner (with a tooltip and an "N updates available"
  accessible label); it is hidden when there is nothing comparable. The count
  uses the editor's own default tier (Local with a folder open, User without),
  so it matches what the editor would list for this workspace. It refreshes
  when the launcher is revealed and after an install, update, uninstall or
  marketplace change finishes, without waiting for the view to be reopened.

## [0.34.0] - 2026-11-07

### Added

- **Installed plugins show when a newer version is available and update in
  place.** An installed plugin whose marketplace offers a greater version gets
  a `→ vX.Y.Z` chip beside its version and an **Update** button on its card and
  detail page. The host re-checks the marketplace rather than trusting the
  painted button, confirms once with the version change, then runs
  `claude plugin update <spec> --scope <tier>` in a background terminal; the
  panel reports the result and reminds you to start a new session to apply it.
  Versions are compared only when both sides are version-shaped, so a plugin
  installed as a commit sha and a catalogue entry with no version get no button
  instead of a false one. Directory-marketplace plugins now take their
  available version from the plugin's own manifest when the marketplace entry
  omits it, so a locally developed plugin's Update button appears as soon as
  its `plugin.json` version moves.

### Changed

- **The Marketplace cards can show a version for directory-installed plugins.**
  `marketplace.json` entries were the only source before; a local or
  git-checkout marketplace that leaves `version` out now falls back to the
  plugin manifest in its source folder, which is what an update would install.

## [0.33.0] - 2026-11-07

### Added

- **Installed plugins can be uninstalled from the plugin editor.** Their card
  and the plugin's detail page gain an **Uninstall** control. It asks once in a
  modal that names the install path and tier, then runs
  `claude plugin uninstall <spec> --scope <user|project|local>` in a background
  terminal, targeting the tier the plugin was actually installed at rather
  than the current view. The control stays locked while the command runs, the
  panel reports the outcome, and the list re-reads the registry; cancelling the
  modal releases it without touching disk.

### Fixed

- **The delete buttons in the Customize editor did nothing.** Every ✕ — MCP
  server, subagent, skill, hook, command — asked with `window.confirm`, which a
  VS Code webview cannot show: the iframe sandbox omits `allow-modals`, so the
  call returns false without drawing a dialog and the host never received the
  request. The webview now posts the delete immediately and the host shows the
  modal, naming the file that will be removed and, for a hook, how many sibling
  handlers stay. The memory-file row's Delete had the same dead confirmation;
  it now relies on its host modal alone.

## [0.32.0] - 2026-11-04

### Added

- **MCP cards show how many tools each server exposes.** The chip sits beside
  the env and header counts (1 tool, 6 tools); the chip itself is a button,
  and the circled mark inside it opens the names in a small floating list, one
  tool per line, the way `/mcp` does. (A native tooltip on the chip did not reliably surface inside the
  scrolling list.) MCP tools are discovered over the protocol rather than
  declared in the server's config, so the list comes from the tool definitions
  Claude Code recorded in the most recent transcript for the project — the
  initial prompt snapshot plus the `deferred_tools_record` and
  `deferred_tools_delta` attachments used by tool search. A server no recent
  session connected shows no chip instead of a made-up zero.

### Fixed

- **Opening the MCP tab on the Local tier left every user-scope server
  inert.** Project and Local list the whole cascade, but a row whose tier
  differed from the selector was rendered read-only — no pointer, no hover,
  no click — so the first screenful of a typical config could not be opened.
  Those rows now open the editor like any other; its Scope field stays fixed to
  the tier that owns the file and the delete confirmation names that file, so
  a write still lands in the right store. The redundant "edit in X tier" chip
  is gone; the scope chip's tooltip explains where a cross-tier edit writes.

## [0.31.0] - 2026-11-01

### Added

- **A context menu on the memory-file rows.** Right-clicking a row offers
  Open, Reveal in the OS file manager (Reveal in Finder on macOS, Reveal in
  File Explorer on Windows, Reveal in File Manager elsewhere — VS Code's own
  `revealFileInOS` picks the surface) and Delete. Deleting asks twice — once
  in the panel, once in a modal — and then moves the file to the trash, so an
  accidental yes is recoverable; only a path the last snapshot listed can be
  deleted. The menu also works from the keyboard (Shift+F10), closes on
  Escape (returning focus to the row), click-away, scroll or resize.

## [0.30.0] - 2026-10-31

### Changed

- **The transcript panel matches the chat window.** Markdown typography,
  code-block chrome (language label, fold past 20 lines with a gradient and a
  clickable label that remembers its state across live patches), the curated
  highlight.js language set (26 grammars plus aliases — swapped in for the
  broader common bundle) and the theme token palette are ported from the
  chat-kit extension's Chat Polish, so a fence renders identically in both.
  Tables gain Chat Polish's density and sideways scroll; blockquotes, list
  markers and heading scale follow the same measures.

## [0.29.1] - 2026-10-31

### Fixed

- **Thinking and prose vanished from agent transcripts, leaving mostly tool
  cards.** A streaming assistant message appends ONE jsonl line per content
  block, all under the same message id — each line is a delta, not a
  snapshot. 0.29.0 deduplicated records by id with last-write-wins, so only
  the final fragment (usually a tool_use) survived and every thinking/text
  block before it was dropped. Records are now stitched per message id,
  position-by-position, which also handles a cumulative writer, an exact
  duplicate line, and the id-less consolidation records some runs append on
  completion (their blocks are all repeats; only genuinely new ones render).
  Whitespace-only stream fragments stay dropped. Verified against the two
  transcripts that showed the bug: 15 and 17 thinking blocks now render
  where 0 did.

## [0.29.0] - 2026-10-31

### Changed

- **The transcript panel reads like a rendered document now.** Assistant
  prose renders as markdown (marked + DOMPurify — headings, lists, tables,
  blockquotes; user prompts stay verbatim), code blocks get highlight.js
  syntax colours mapped to the editor theme, and https links open in a real
  browser via the host. Edit/Write changes render as a tinted unified diff
  under their `+N −M` badge, computed by stripping the common head and tail
  of old/new — exact for the contiguous region an Edit patches; oversized
  changes (>200 rows or 8 KB per side) degrade to the badge alone.
- The renderer moved to `media-src/agent.ts`, bundled by esbuild with the
  markdown stack inlined (`media/agent.js` is build output now, gitignored);
  `media/third-party-licenses.txt` tracks the bundled licenses. No
  `media-src/` change bypasses `npm run typecheck`, per repo convention the
  file is plain browser TypeScript with no `vscode` import.

## [0.28.0] - 2026-10-31

### Changed

- **The agent transcript panel is live and much richer.** Subagents and
  workflow agents share one panel that now follows a running agent instead of
  reading the file once: a reader polls the transcript every second and the
  webview receives only the delta (a prefix diff over stable block keys), so
  it appends DOM instead of re-rendering. Sticky-follow keeps the newest work
  on screen while you stay at the bottom; scroll away and a "N new messages"
  pill counts what arrived, click it to catch up.
- **Tool calls are cards, not loose rows.** Each call shows its state dot
  (pulsing while running), name, duration, a `+N −M` badge for Edit/Write
  (common head/tail stripped, the same approach the chat-kit card takes), and
  the paired tool_result folded INSIDE the card — eight lines first, the rest
  on ask, errors in the failure colour. Previously results rendered as
  separate "result" rows and streamed messages repeated themselves, because
  the parser rendered every jsonl line; records now dedupe by message id
  (last write wins), which is what the usage parser always did.
- **Thinking blocks fold** to a one-line preview ("Thinking · …"), expanded on
  click, state kept across patches.
- **Paths a tool named are clickable** and open the file in the editor —
  guarded to absolute, existing paths.
- The header is sticky and carries a live elapsed timer and a running pulse;
  `mcp__server__tool` names render as `server: tool`; summaries gained Read
  ranges and WebFetch/WebSearch targets.

### Fixed

- A transcript over the 8 MB read cap no longer loses its head byte-alignment
  in the tail window (the first line could begin mid-line).

## [0.27.4] - 2026-10-31

### Added

- **Clicking a Task subagent row opens its transcript in an editor.** The
  Subagents section rows were read-only figures; the prompt, tool calls and
  result a subagent produced only appeared for Workflow agents. A click now
  opens the same panel a Workflow subagent gets, reading the same
  `agent-<id>.jsonl` the row's numbers came from (resolved from the rendered
  snapshot, so a refresh between click and open cannot switch agents). The
  row tooltip says the row is clickable, and the panel header names the agent
  type. This extension's renderer, not the official chat panel's subagent
  transcript overlay — that one has no command or URI an outside extension
  can call.

### Removed

- The header "Open in Claude Code" button, briefly present in a local 0.27.3
  build that was never published: it opened the session, not the thing anyone
  asked for. The Subagents row click replaces it.

## [0.27.2] - 2026-10-31

### Changed

- **Plugin install, marketplace add and marketplace remove no longer pop the
  terminal.** The CLI commands now run in background terminals, like MCP auth;
  the existing button locks and "Installing…" / "Adding…" / "Removing…" states
  carry progress. The named terminal stays in the terminal list for the CLI's
  confirmation prompts, and a failed run now says which terminal to open.

## [0.27.1] - 2026-10-31

### Fixed

- **MCP auth no longer opens a burst of browser tabs.** The Auth / Clear auth
  button had no lock, so each click started another CLI flow; a slow first
  click could leave several tabs behind. The panel now allows one auth flow at
  a time: the active button shows **Auth…** / **Clearing…** and pulses, every
  other auth button is disabled, and a second click is refused host-side. The
  button also sits before the enable toggle, matching the row's act-then-state
  order.
- **The MCP auth terminal no longer steals focus.** It is created without
  `show()`; the CLI opens the browser itself, and the status bar plus the
  button carry progress. The named terminal remains in the list for the
  headless redirect-URL path.

## [0.27.0] - 2026-10-31

### Added

- **Auth and Clear auth on OAuth-capable MCP servers.** A remote HTTP/SSE
  server with no static `Authorization`/API-key header or query parameter gets
  an **Auth** button when Claude Code's `mcp-needs-auth-cache.json` lists it,
  and **Clear auth** once it is no longer listed. Both hand the work to the CLI
  in a visible terminal (`claude mcp login/logout <name>`), followed by
  `claude mcp get` so the CLI rewrites the cache and the card refreshes.
  Plugin servers use their namespaced name (`plugin:<plugin>:<server>`). The
  panel never reads or stores the OAuth credential; static-token and stdio
  servers show neither button. This is what the Exa server needed: with the
  `exa` plugin enabled, its card now offers Auth instead of failing silently.

## [0.26.1] - 2026-10-31

### Changed

- **Disabled plugins are hidden again.** 0.26.0 listed installed-but-disabled
  plugins with a marker so the local emulator plugins' commands were visible,
  but a disabled plugin contributes nothing to the session and the extra groups
  were noise. The Commands and Hooks tabs list enabled plugins only, each in
  its own read-only group; enable the plugin in Plugins first.
- **The "can't rewrite" chip is now "edit manually", and only where it belongs.**
  The chip described the form's limitation with jargon. A command file whose
  frontmatter the form cannot preserve now says what to do instead, and the
  card is read-only for that reason rather than because the row is a plugin
  row.

### Fixed

- Plugin command cards no longer claim their frontmatter is unreadable. The
  check looked at the shared read-only flag, which plugin rows set for their
  own reason, so every plugin command was labelled "can't rewrite".

## [0.26.0] - 2026-10-31

### Changed

- **Plugin commands and hooks are grouped by plugin, and disabled plugins are
  listed.** The 0.25.1 build merged plugin hooks into the settings-file event
  groups and skipped installed plugins that were switched off, so the local
  emulator plugins' commands were invisible. The Commands and Hooks tabs now
  append one read-only group per installed plugin, enabled groups first, and a
  disabled plugin is marked on the group and on each row. The settings-file
  hooks keep their event grouping, because that is the store the editor writes.
- **Subagent status dots use the session dot's palette.** Green while running,
  red for a failed or killed subagent, grey once it finished; the running pulse
  is the header's `pulse` animation rather than a second one.
- **The editor is named Subagents throughout.** The tab, launcher entry, plugin
  detail group, tooltips, error messages and docs now say subagent. Claude
  Code's own spellings stay where they are literal: the `agents/` directories,
  the `agent` hook handler type, the `Agent` tool name, and the internal mode
  and command ids.

## [0.25.1] - 2026-10-31

### Fixed

- **The Customize entry no longer repeats its own name.** The second
  activity-bar container was still titled *Claude Customize* while its view was
  *Customize*, so VS Code composed "Claude Customize: Customize". Both
  containers are now *Claude Cockpit*, and the composed label is "Claude
  Cockpit: Customize". The launcher heading is *Customize* and the
  configuration editor's tab reads *Claude Cockpit: Customize*.
- **Plugin commands and hooks appear in the Commands and Hooks tabs.** Those
  tabs listed only the selected tier's command files and settings-file hooks;
  commands an enabled plugin ships and hooks from its `hooks/hooks.json` were
  visible only on the plugin detail page. They are now listed read-only —
  commands grouped under their plugin, hooks under their event, each with a
  `plugin: <name>` chip — and the tab counts include them. The files live in
  the plugin cache, which an update replaces, so the editor still refuses to
  write them; edit or disable the plugin instead.

## [0.25.0] - 2026-10-31

### Changed

- **The extension is now Claude Cockpit.** It outgrew "context panel": it also
  reports turn cost and time, subagents, workflow runs and background
  processes, and owns the editors for the subagents, skills, MCP servers,
  hooks, commands and plugins the session loads. *Cockpit* names the
  instruments and the controls together, which is what the sidebar is. The
  activity-bar entry, output channel, command-palette prefix and docs all use
  the new name.
- **The extension id, command ids, view ids and settings keys are unchanged**
  (`phoebechibi.claude-context-panel`, `claudeContextPanel.*`), so existing
  installs, keybindings and settings keep working.

## [0.24.1] - 2026-10-30

### Fixed

- **Active skills agrees with the Skills editor again.** The row read
  `34 of 37` while the editor showed all 37 enabled, because the numerator
  also subtracted skills whose frontmatter sets
  `disable-model-invocation: true`. Those skills are enabled — they run as
  slash commands — so they now count as active and both views say 37. The
  narrower figure answers a different question, so it moved into the row's
  tooltip: it names the skills Claude Code does not list to the model and says
  they cost no context until invoked. `hiddenSkills` now means only what a
  `skillOverrides` entry switches off, and the badge tooltip no longer calls
  user-invocable-only skills "disabled".

## [0.24.0] - 2026-10-30

### Added

- **Computer Use settings page in the Customize launcher.** One switch
  registers the `cua-computer-use` MCP server in `~/.claude.json` and installs
  Cua Driver's skill pack; turning it off removes the user-scope definition, so
  "off" means off in every project. The page reports the installed version and
  path, and the Accessibility and Screen Recording grants exactly as the
  driver's daemon reports them (`cua-driver permissions status --json`) —
  including *Unknown* when no daemon is running, which is not the same as
  denied. Installing the driver and granting permissions hand a terminal the
  official commands, so nothing is downloaded or granted silently; each grant
  row also opens its System Settings pane. The composer button for Computer Use
  is not included.

### Changed

- **The driver's MCP server and skill appear in their own Computer Use group.**
  The MCP tab lists `cua-computer-use` and the Skills tab lists `cua-driver`
  under a `Computer Use` group at the end of the list, with a read-only card
  and no action. Neither tab offers a switch for them: the page
  owns the server, the skill and the grants together, and a second switch would
  let the three drift apart. The extension host refuses a stale webview's
  toggle or delete for the same reason.
- The Computer Use page's content is centred in the editor rather than pinned
  to the left, so a wide window no longer reads as a half-empty form.

### Fixed

- **Subagent rows show their text again.** The Memory disclosure added in
  0.23.0 reused the subagent row's own `.sub-body` class for its collapsed
  list, and the `display: none` that keeps that list shut blanked every
  subagent row as well. The disclosure is namespaced `mem-*` now.
- **MCP tools no longer shares a colour with System prompt.** The theme's
  lavender sat too close to the amber swatch at 9px; it is now derived from
  the chart purple and red into a raspberry that separates from both.

## [0.23.0] - 2026-10-30

### Changed

- **The Claude Knowledge view is retired; its memory list moved into the
  Context view as a row inside Context windows.** Memory files sit in the
  split itself — aligned with Messages and Skills, above the cache footnote —
  collapsed by default: loaded files first with a filled dot, the rest of the
  project's memory directory after them with a hollow one, each row showing
  the file's size and its write time in the tooltip, the badge counting
  loaded / total, a click opening the file. A project with no memory directory
  and nothing loaded shows no row.
  The view's task list, plan file and invoked-skills list are no longer shown
  anywhere; the `claudeContextPanel.planStaleMinutes` setting went with the
  plan reader.
- **Context windows is colour-coded and sorted by share.** Each category row
  carries a swatch and the Context bar is the same six-way split stacked in
  those colours, largest first, so a band in the bar names itself without a
  legend; the palette is VS Code's chart colours, which follow the theme. The
  unfilled part of the bar is a visible track again — its colour variable was
  referenced but never defined, so on a light sidebar the bar looked cut off
  after its last segment (the subagent context bars had the same gap).
- **Text inside a section now sits one shade back from its heading.** Row
  labels use the theme's description colour, so each section title stays the
  strongest text while the labels read as content; exact figures keep the full
  foreground weight, and the dimmer shade is the one the theme already uses
  for secondary text in light, dark and high-contrast themes.
- **The header pairs the session title with its status dot** directly after
  it, and keeps an info button at the right edge. The dot has three states,
  all of which this extension can prove from the live process record: green
  while the model works, red when a turn was running but the process is gone,
  grey once it stopped. A "waiting for you" blue was dropped — an idle live
  process looks the same as a permission prompt from here.
- **The measurement caveat moved into the header's info popover.** It used to
  be a paragraph at the bottom of every session; now hovering or clicking the
  ⓘ in the header shows it, which buys back the vertical space without
  hiding why some figures are dimmed.

### Removed

- The **Claude Knowledge** activity-bar entry and its two commands (Refresh
  Knowledge, Select Session Manually). The `Claude Knowledge` view no longer
  exists; use the Context view for the session's live state.

## [0.22.0] - 2026-10-30

### Added

- **Context sources now say what the session used, and how much context
  that use occupied.** The row values stay the static enumeration; hovering
  or clicking one of the three rows (Active skills, MCP servers, Plugins)
  opens a tooltip listing every item this session actually used, one aligned
  line each — the context it occupied, measured from the transcript in
  characters/4 (a skill's injected body, an MCP call's input plus result, a
  plugin's share of both), and the call count where it says more than
  "once". Items whose size the transcript did not record fall back to the
  count alone, and a row with no usage keeps only its static tooltip. Skill
  bodies are recognised by their structural opening line (`Base directory
  for this skill: …`), so both the Skill-tool and `/slash` routes are
  priced, and usage from subagent transcripts is folded in.
- The Active skills row now reads `33 of 36` — the word *installed* is
  gone; the fraction already says it. MCP servers gained the same split:
  `7 of 9` is what the session can call out of every name defined for the
  workspace, so a server switched off by `disabledMcpServers` or still
  awaiting `.mcp.json` approval shows as a gap instead of silently
  disappearing from the count.

### Changed

- **Section headers carry an icon, and the fold arrow trails its title.**
  Context windows, Turn stats, Subagents, Workflow, Background and Context
  sources each open with an outline mark in the theme's own foreground —
  layers, a pulse line, two people, a hierarchy, a terminal, a plug — and
  the ▼ now sits after the title instead of leading the row, so it reads as
  that title's control rather than as a second, unrelated mark.
- The Context sources badge summarises the **active** counts — `33 skills ·
  7 MCP` — instead of an installed fraction; the rows' own `33 of 36`
  values already carry the disabled gap.

### Fixed

- **The Knowledge view's signal parser counted replayed tool calls twice.**
  An `api-request-blob` record replays the final request under its own
  `message`, re-embedding earlier `tool_use` blocks. A session that invoked
  a skill and later streamed a blob counted that Skill call again (and could
  resurrect background tasks and plan paths). Only `assistant` and `user`
  records are processed now.

## [0.21.1] - 2026-10-30

### Fixed

- **An MCP toggle no longer reads as a global switch.** Disabling a
  user-scope server in one project writes that project's
  `disabledMcpServers` in `~/.claude.json` — the same key `/mcp disable`
  writes; Claude Code has no global off switch for user-scope servers.
  Another project's User or Local view then showed the same server enabled
  with nothing on the card explaining why, which read as User / Project /
  Local state getting mixed up. Every user/local/plugin server now carries
  an *off in N projects* chip naming the projects that disable it, and both
  READMEs spell out the per-project toggle semantics.

## [0.21.0] - 2026-10-28

### Added

- **Marketplaces can be removed from the panel.** Every marketplace group
  header now has **Remove**, which confirms and runs
  `claude plugin marketplace remove <name>` in a terminal — the one operation
  that clears the global `known_marketplaces.json` registration. Deleting a
  project's `.claude/settings.local.json` by hand removed only that project's
  declaration, so the marketplace kept appearing in every project with no way
  to get rid of it from the UI. A marketplace whose manifest is missing or
  unreadable is now listed with count 0 instead of being silently dropped, so
  stale registrations stay removable.

### Changed

- **The Marketplace is locked to the user tier.** Its toolbar shows a fixed
  **User** chip instead of the tier selector, installing or adding runs
  `claude plugin ... --scope user`, and its "installed" mark means a user
  install — so a plugin fetched from the catalog applies to every project.
  The Plugins tab keeps the User / Project / Local selector for per-tier
  `enabledPlugins`.

### Fixed

- **Another project's plugin installs no longer appear in this one.** Claude
  Code records the owning workspace in each project/local record's
  `projectPath`, and the panel ignored it: a plugin installed locally in one
  project showed up in every project's list, and the panel called it enabled
  even though the CLI reported it disabled there. Installed plugins, the
  plugin inventory that feeds the Agents, Skills and MCP tabs and the context
  estimate now only count a project/local record whose `projectPath` matches
  the current workspace. Project and local installs also need an explicit
  `true` in the settings cascade before they count as enabled, matching the
  CLI.

## [0.20.9] - 2026-10-27

### Fixed

- **Plugin configuration now saves where Claude Code reads it.**
  `pluginConfigs` is honored only in `~/.claude/settings.json`; Claude Code
  ignores it in a project's `.claude/settings.json` and
  `.claude/settings.local.json`. The detail page was writing to the tier
  picked in the toolbar, so a Project or Local save looked successful but had
  no effect. **Save configuration** now always targets the user settings file,
  and the card says so rather than following the scope selector.
- **Saving no longer copies other plugins' options into the file.** A Project
  or Local save seeded that file with the whole inherited `pluginConfigs` map,
  which made unrelated plugins show up there with entries they never had. The
  copy is gone: only the edited plugin's options are written, and only to user
  settings.

## [0.20.8] - 2026-10-27

### Added

- **Installed plugins can be configured from their detail page.** When a
  plugin's manifest declares `userConfig` — the ios-simulator plugin's
  `default_device` and `ui_backend`, for example — the detail page now ends
  with a Configuration card: one control per field (text, number, checkbox, or
  a picker when the manifest lists `options`), a chip naming the tier the
  current value comes from, and **Save configuration**, which writes
  `pluginConfigs[<spec>].options` to the tier selected in the toolbar. Values
  are validated against the declared type before the file is written — a
  wrong type or an out-of-options string would otherwise make Claude Code
  refuse to load the plugin. Optional fields left empty store nothing, so the
  manifest default applies, and `sensitive` fields are shown read-only because
  Claude Code keeps them in the OS keychain. Saving at the project or local
  tier seeds that file with the inherited `pluginConfigs` map, so other
  plugins' lower-tier options stay visible under the cascade's key-level
  replacement.

### Fixed

- Installing from a plugin's detail page re-reads that plugin once it is
  installed, so the installed-state controls and the Configuration card appear
  without going back and reopening the page.

## [0.20.7] - 2026-10-27

### Fixed

- **The Plugins panel's banners show their text again.** The success banner
  painted the same theme colour over both its background and its text, so
  "Installed …" / "Added marketplace …" appeared as a solid green bar with no
  words. The colour now tints the edge and background, and the message uses
  the normal foreground.
- **Install and Add marketplace lock while the CLI runs.** Clicking Install
  used to leave the button live, so the same plugin could be queued several
  times from a panel that had not refreshed yet. The button now switches to
  a disabled "Installing…" with a spinner, the Add marketplace form does the
  same, and a banner explains the wait.
- **The panel refreshes when the command finishes.** Shell integration reports
  the CLI's exit, with a registry poll as fallback for profiles without it;
  the list, marketplace catalogue and detail page then re-read from disk
  instead of waiting for a manual Refresh. Failures unlock the control and
  show the reason.

## [0.20.6] - 2026-10-27

### Changed

- The status-bar label now reads **Usage stats** instead of naming the scope.
  The tooltip still says whether the figure covers the current project or all
  projects.

## [0.20.5] - 2026-10-27

### Changed

- **The status-bar brief follows the current workspace.** It now reports
  today's usage from that workspace's Claude project directory instead of
  every project on the machine, and its tooltip names the project. Clicking
  the item still opens the machine-wide Token Usage page, and the tooltip says
  so.

## [0.20.4] - 2026-10-27

### Changed

- **Typing filters after a 180ms pause**, not on every keystroke. Each key
  used to rebuild the whole panel around the field being typed into — the
  list changed height on the first character, then again on the second — so
  the page jittered while a query was still being written. The field itself
  now stays put until the pause, the first render lands on the finished
  query, and an in-progress IME composition is never rebuilt out from under
  the candidate panel.

## [0.20.3] - 2026-10-27

### Fixed

- The magnifier sat about a pixel below the text beside it, so the `Search`
  pill and the field's placeholder read as misaligned. The glyph is now
  centred in its 20×20 viewBox instead of being drawn flush to the
  bottom-right corner.

## [0.20.2] - 2026-10-27

### Changed

- **Search is a field again when there is room for one.** Above a header width
  that fits scope, divider, five tabs and the field on one row (about a
  1090px panel) the toolbar shows the full input inline; narrower panels keep
  the pill, which now reads "Search" beside its icon instead of being a bare
  glyph. The pill stays 88px wide while its overlay is open, so opening or
  closing the field no longer reflows the tabs and shifts the list. In a
  panel narrow enough for the tabs to wrap, the overlay covers both tab rows
  rather than floating between them with labels showing above and below.

## [0.20.1] - 2026-10-27

### Changed

- **Search keeps the toolbar on one row.** With five tabs the field was pushed
  to a second row, stranded on the left with a blank right half. Search is now
  an icon at the right edge that expands left over the tabs on click or
  Cmd/Ctrl+F. Enter, Escape or losing focus collapses it but keeps the filter
  (the icon turns accent-coloured); a clear button empties it without closing
  the field.

## [0.20.0] - 2026-10-27

### Added

- **Hooks tab.** Create, edit and delete Claude Code hook handlers in the User,
  Project and Local `settings.json` files. The form models the real schema:
  every documented event, the matcher group, and all five handler types
  (`command`, `http`, `mcp_tool`, `prompt`, `agent`) with their type-specific
  fields (`args`/`shell`/`async`/`asyncRewake`/`onFailure`, `url`/`headers`/
  `allowedEnvVars`, `server`/`tool`/`input`, `prompt`/`model`) plus the shared
  `if`, `timeout`, `statusMessage` and preserved unknown keys. Editing one
  handler never disturbs its matcher-group siblings; a stale form refuses to
  overwrite a file changed on disk. Per-event type support is enforced
  (`SessionStart` runs only command/MCP-tool handlers, `Setup` only command),
  `args: []` stays exec-form, and events added by a newer CLI remain editable.
- **Commands tab.** Create, edit and delete custom slash commands under
  `~/.claude/commands/` and `.claude/commands/`. Names support namespaces
  (`frontend/component` → `/frontend:component`) and the form covers
  `description`, `argument-hint`, the prompt body, `allowed-tools`, `model`,
  `disable-model-invocation`, `user-invocable` and preserved extra frontmatter.
  File names with dots, spaces and non-ASCII characters stay editable; CRLF
  files and inline YAML comments round-trip; a description derived from the
  body is not frozen into frontmatter. Files whose YAML the flat form cannot
  round-trip are listed read-only.
- `Claude Context Panel: Edit Hooks` and `Edit Commands` are in the command
  palette, and both modes are on the Customize launcher.

### Changed

- The configuration editor is now **five tabs** (Agents, Skills, MCP, Hooks,
  Commands) under one scope selector. Tab counts include the two new lists.

## [0.19.2] - 2026-10-26

### Changed

- **Subagent rows get room to breathe.** The three-line rows now carry 6px of
  vertical padding, and hovering one tints it with the outward-painted
  highlight the Background and Workflow rows already use. No permanent card
  background: the tint costs no text width and does not make a tooltip-only row
  look expandable.

## [0.19.1] - 2026-10-26

### Changed

- **Subagent rows give context its own line.** "ctx 34%" was the fifth item on
  the facts line, so on a narrow sidebar the row truncated before it — and the
  one figure that moves while an agent runs was the one lost. Each row now
  reads description plus timer, then type · tier · requests · cost, then a
  context bar with its percentage, toned like the Context bar at the top of the
  panel. A long agent type ellipsizes before the counts do, and the tooltip
  adds the absolute tokens, the window, and the percentage.

## [0.19.0] - 2026-10-26

### Added

- **Token Usage status bar and page.** A status-bar item at the right shows
  today's token total — and the estimated cost when a price is known — across
  every Claude Code project on the machine. Clicking it opens an editor page
  with today's input/output/cache split, a 90-day model-stacked chart with
  hover previews and a pinned day card, a 12-month activity heatmap with
  Daily / Weekly / Cumulative modes, all-time model totals with estimated
  cost, and the most-used skills and MCP servers.
- The status-bar brief uses Claude Code's own `✻` mark; the status-bar API
  cannot load an SVG, so the branded starburst glyph is used instead.
- Transcripts are aggregated once into a cache keyed by file size and mtime;
  later refreshes only reopen transcripts that changed, and running sessions
  are read from their last complete line. Costs are computed from the current
  price table, so a price change reprices the same counts.
- `Open Token Usage` in the Command Palette.

## [0.18.0] - 2026-10-26

### Added

- **Plugin detail page** in the Plugins editor: clicking a plugin (installed or
  marketplace) opens a read-only page listing the agents, skills, MCP servers,
  commands and hooks it ships, with descriptions, model/tool counts, MCP
  transports, hook matchers and file paths. Back or Escape returns to the list.
- **Remote component metadata** for marketplace plugins that are not installed:
  catalogue names appear immediately, then the plugin's own frontmatter and
  MCP/hooks configuration are fetched from its GitHub repository to fill in
  descriptions and paths. Requests honor VS Code's `http.proxy` setting, then
  `HTTPS_PROXY` / `HTTP_PROXY`, then the macOS system proxy; results are cached
  in memory. Nothing is cloned or written to disk, and the page falls back to
  catalogue-only names when the repository cannot be reached.
- `https-proxy-agent` as a bundled runtime dependency for proxied requests.

## [0.17.0] - 2026-10-24

Initial public release.

### Added

- **Claude Ctx** sidebar view: current context size as a share of the model's
  window, with a progress bar that turns amber past 60% and red past 85%.
- Six-way context breakdown — messages (exact, from the transcript) plus
  estimated system prompt, system tools, MCP tools, skills and meta context —
  and the average per-request cache hit rate.
- Turn stats: response and whole-turn token rate, elapsed time, model time,
  tool time, time spent by the user, median TTFT, tokens in/out, cache hit
  rate, cost and request count.
- Context sources: the skills the model is actually shown, MCP servers from
  user/project config and enabled plugins, and how many plugins are enabled
  out of installed.
- Subagents section that reads each agent's own transcript incrementally and
  shows its tier, live timer, requests, tokens, cost and context.
- Workflow section that reconstructs a run's three-level tree (run → phases →
  agents) from its `journal.jsonl` and opens an agent's transcript in an
  editor.
- Background section for shell tasks launched with `run_in_background`,
  reconstructed from the transcript, with a best-effort, guarded stop button.
- **Claude Knowledge** view: the session's task list (`TodoWrite` and
  `TaskCreate`/`TaskUpdate`, preferring the on-disk task files), its plan file
  with confirmed and inferred paths marked differently, the memory files it
  actually loaded, and the skills it invoked.
- **Claude Customize** launcher plus a configuration editor for subagents,
  skills and MCP servers, using Claude Code's User / Project / Local tiers and
  writing the same files the CLI reads. Agent enable/disable renames the file;
  skills use `skillOverrides`; MCP servers cover stdio, http, sse and ws.
- Plugin editor with Plugins and Marketplace tabs; install and marketplace-add
  run the `claude plugin` CLI in a terminal rather than reimplementing it.
- Follow the active Claude Code tab, with fallbacks to the official sidebar's
  selection and the busiest live session, plus manual session pinning.
- Incremental transcript parsing so refreshes only read newly appended bytes.
- Optional third-party model price fetch (one public HTTPS GET per refresh
  period, no session data) with a local price-file override.
- Packaging metadata for the first public release: MIT license, `phoebechibi`
  publisher, repository/homepage/bugs links and a 256×256 icon.
