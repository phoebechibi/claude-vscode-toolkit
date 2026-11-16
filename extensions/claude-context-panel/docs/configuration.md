# Configuration

The editor that writes Claude Code's own subagent, skill, MCP, hook and command
configuration, the separate plugin editor, and the extension's settings.

## Configuration editor: subagents, skills, MCP, hooks and commands

One panel, five tabs — **Subagents**, **Skills**, **MCP**, **Hooks** and
**Commands** (plugins have their own editor; see below). It opens as a separate
editor and read/writes the same files Claude Code does, so anything you change
here is what Claude Code picks up.

Subagents, skills, MCP servers, hooks and commands are **one panel with five
tabs**. They configure adjacent parts of the same thing (what Claude can
delegate to, what it knows how to do, what tools it can call, what runs on
lifecycle events, and what prompts you can invoke), they share one scope
selector, and moving between them is much more common than wanting several open
at once. Plugins are a **separate panel with two tabs** because they come from a
different model (installed records plus marketplace catalogues) rather than
authored config files. Each panel keeps one instance; its entries reveal the existing editor and
switch tabs rather than stacking duplicates. Search text and scope survive a tab
switch, since neither belongs to a tab.

> The activity-bar entry is a launcher rather than a third data panel because
> VS Code always requires a view under a container icon; there is no stable API
> for an icon that opens an editor directly. Clicking the icon does not spawn
> an editor on its own — an activity-bar click that unexpectedly opens a
> window feels disconnected from the sidebar it came from.

Explanatory text lives in a single collapsed **Notes** row at the bottom of
each tab; only real errors (an unreadable config file) are shown expanded. The
old per-tab warning banners covered a large part of the list for text that is
read once.

### Scopes

Every tab uses Claude Code's own tier model, lowest precedence first:

| Tier | Settings file | Applies to |
|---|---|---|
| User | `~/.claude/settings.json` | Every project |
| Project | `.claude/settings.json` (checked in) | Everyone who clones the repo |
| Local | `.claude/settings.local.json` (gitignored) | This checkout; wins over the other two |

Not every surface has all three. **Subagents and commands are files, not
settings**, and Claude Code documents no local directory for either, so those
tabs offer User and Project only. (2.1.308 does read an undocumented
`.claude/agents.local/`, but subagents placed there are not reliably registered as
callable and `.claude/agents/` wins on a name clash, so writing there would be a
trap.) Skills, MCP and hooks have a real Local tier; MCP's Local store is the
private project record in `~/.claude.json`, **not**
`.claude/settings.local.json` — the same word names two different files. Hooks
do use `.claude/settings.local.json`.

### Subagents

- **Scopes** — `User (all projects)` writes `~/.claude/agents/`, `Project`
  writes `<cwd>/.claude/agents/`. Project overrides user on a name clash,
  matching Claude Code's precedence. There is deliberately no Local option:
  there is no documented local subagents tier, and the undocumented
  `.claude/agents.local/` directory 2.1.308 reads does not reliably register
  its subagents as callable.
- **Enabled plugins** are shown too, one group per plugin. Their subagents are
  **read-only** (the files live in the plugin cache, which an update replaces),
  and their skills are governed by the plugin's own state: in 2.1.308 a
  `skillOverrides` entry for `plugin:skill` is ignored, so enable or disable
  the plugin in the Claude Plugins editor instead. A `user-only` chip marks
  `disable-model-invocation: true`. Nothing here writes into the plugin.
- **Built-in subagents** (`general-purpose`, `Explore`, `Plan`,
  `statusline-setup`, `claude-code-guide`) are defined inside the CLI, not on
  disk, and are **fully read-only** here. Neither their prompt nor their model
  can be changed, and this is a Claude Code limitation rather than a missing
  feature:
  - there is no per-subagent model setting. `CLAUDE_CODE_SUBAGENT_MODEL` and
    `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` are global single values; the settings
    schema has no `agents.<name>.model`; `--model` is session-wide.
  - writing a same-named file **replaces** the whole subagent — the loader is
    last-write-wins over the entire object, it does not merge — and it
    requires `description` plus a prompt, so "model only" is rejected outright.
  - the built-in prompt cannot be recovered: it is compiled into the binary as
    a multi-part template with embedded NUL bytes and runtime-filled tool
    names, so it cannot be copied into a replacement file verbatim.

  **To change which model a built-in actually runs on, edit the model aliases
  in your Claude settings** (VS Code → *Claude Code: Open Settings* → `env`):

  | Built-in | Declared model | Controlled by |
  |---|---|---|
  | `Explore`, `Plan` | `inherit` (follows the session) | `ANTHROPIC_MODEL` |
  | `general-purpose` | default | `ANTHROPIC_MODEL` |
  | `statusline-setup` | `sonnet` | `ANTHROPIC_DEFAULT_SONNET_MODEL` |
  | `claude-code-guide` | `haiku` | `ANTHROPIC_DEFAULT_HAIKU_MODEL` |

  Changes apply to new sessions.
- **Frontmatter** written by the editor: `name`, `description`, `model`,
  `tools`, `color`, `omitClaudeMd`. The form's tool picker covers the common
  built-ins (Read, Edit, Write, Bash, Glob, Grep, WebFetch, WebSearch,
  TodoWrite, Task, NotebookEdit); any other name (MCP tools, less common
  built-ins) goes in the free-text field and is passed through verbatim.
  Unknown frontmatter keys in an existing file (e.g. `permissionMode`,
  `maxTurns`) are preserved on edit. `color` is one of Claude Code's eight
  (`red blue green yellow purple orange pink cyan`); the "Inject CLAUDE.md"
  switch is the inverse of `omitClaudeMd: true`.
  Allowed model values: `inherit`, `opus`, `sonnet`, `haiku`, `fable`, `best`,
  `opusplan`, and the `[1m]` variants (`opus[1m]`, `sonnet[1m]`, `fable[1m]`).
- **The markdown body is the subagent's system prompt.**
- The editor opens as a normal editor tab. Whether it appears as a **floating
  modal** ("浮窗") is decided entirely by VS Code's global policy:
  - `workbench.editor.useModal` = `off` | `some` | `all` (a window/user setting,
    not per extension or per command). `off` never uses the overlay; `some`
    (the default) sends **Settings and Keyboard Shortcuts** to the overlay and
    leaves ordinary editors as tabs; `all` sends every editor — including this
    panel — to the overlay.
  - `extensions.allowOpenInModalEditor` (experimental, default `false`) is a
    separate switch for VS Code's own **Extensions and MCP server pages**. It
    does not affect this panel, and it is not the reason Settings opens
    modally.
  There is **no per-command, per-panel or per-view override**: `createWebviewPanel`
  has no modal option, and VS Code's Settings page has no per-page switch — it
  goes to the overlay whenever `useModal` is `some` or `all`, and only becomes
  a tab when `useModal` is `off`. The extension deliberately does NOT run
  `moveEditorToNewWindow` (that spawns a separate OS window, not a modal, and
  caused a double-window/occlusion bug).
- **Enable/disable** — each subagent you added has a toggle, which **renames its
  file**: `code-reviewer.md` ⇄ `code-reviewer.md.disabled`. Claude Code
  discovers subagents by scanning `agents/` for `*.md`, so a file that no longer
  ends in `.md` is simply not loaded. That is the whole mechanism — there is no
  `enabled` field and no `enabledAgents` settings key to write instead (the
  pre-2.1.198 `/agents` Library UI was removed).
  The suffix goes **after** `.md`, not before: `foo.disabled.md` would still
  end in `.md` and would still be loaded.
  Disabling is reversible and lossless — the file, its contents and its
  frontmatter are all preserved, and it stays listed here (dimmed, name struck
  through) so you can switch it back on. Disabling twice, or enabling
  something already enabled, is a no-op. If both names somehow exist, the
  rename is **refused** rather than overwriting one with the other.
  Built-ins get no toggle: they have no file on disk to rename.
- **Click a row to edit it.** There is no Edit button: one per row made every
  card carry a chunky control competing with its own name. Built-in rows are
  inert (no pointer, no hover lift) because they cannot be edited.
- **New and Reload are icon buttons on the first group heading** (the
  "User subagents 2" row), matching the reference's `Installed 8` row. They appear
  once, not on every group: both act on the whole list, so three copies of the
  same button would just be noise. Skills get Reload only — a skill is a
  scaffolded directory and this panel has never created one.
- **Editing hides the rest of the header.** Only `← Back` remains: while a form
  is open the scope selector writes to a file that is not the one being edited,
  search filters a list that is not showing, and the tabs would abandon
  half-typed work. Leaving them visible offered controls that either did
  nothing or destroyed the form.

### Skills

- The editor does **not** create skills — a skill is a scaffolded directory
  with `SKILL.md`, scripts and resources, so there is no "+ New"; configure and
  delete existing ones here.
- **The selector is Claude Code's own tier model**, lowest precedence first:

  | Tier | Skill overrides written to | Scope of the change |
  |---|---|---|
  | User | `~/.claude/settings.json` | Every project |
  | Project | `.claude/settings.json` (checked in) | Everyone who clones the repo |
  | Local | `.claude/settings.local.json` (gitignored) | This checkout only; wins over project and user |

  User lists global skills (`~/.claude/skills/`, `~/.agents/skills/`). Project
  and Local list every skill available here — global skills grouped separately
  from project-installed ones — and show the value after merging the tiers up
  to the selected one. A value not set in the selected tier shows an
  `inherited` chip naming where it comes from (`from project: off`), and the
  select offers `inherit`, which removes that tier's override.
- Skills are deduped by the `name:` in frontmatter —
  `~/.claude/skills/<name>` is usually a symlink to `~/.agents/skills/<name>`,
  and counting both roots double-counts.
- The toggle writes `skillOverrides` in settings. Three modes exist:
  `on` (listed with description), `name-only` (listed without description, so
  almost no context cost), and `off` (hidden from the model entirely). The
  select switches between them; the toggle just flips on/off.
- All three settings files are read by Claude Code for this key. There is no
  local **skills directory**: Local is a settings tier, not a place to put
  skill files.
- Deleting a skill removes its directory, and only from the tier that owns
  the files. Symlinked entries are refused, because deleting the link would
  orphan the real directory.
- Edits take effect when a **new** session starts; a running session keeps the
  list it loaded.

### MCP servers

The MCP tab lists the servers Claude Code would load and writes the same
configuration files the CLI does. The toolbar's three views are exactly Claude
Code's three MCP storage scopes, and each row also carries its own scope chip:

| Row scope | File | Meaning |
|---|---|---|
| `user` | `~/.claude.json` → top-level `mcpServers` | Available in every project |
| `local` | `~/.claude.json` → `projects["<cwd>"].mcpServers` | Private to this project |
| `project` | `<cwd>/.mcp.json` → `mcpServers` | Shared with the repository; needs approval |
| `plugin` | the plugin's `plugin.json` / `mcp.json` | Read-only; shipped by an enabled plugin |

- **What the form models** is exactly Claude Code's schema: `stdio` servers
  have a `command`, `args` and `env`; `http`/`sse`/`ws` servers have a `url`
  and `headers`. Both kinds also expose `timeout` (milliseconds per tool call;
  Claude Code ignores values below 1000, so the form rejects them) and
  `alwaysLoad` (skip tool-search deferral). Unknown keys already on a server
  (`oauth`, `headersHelper`, …) are preserved on edit, the way subagent
  frontmatter is. Arguments are entered **one per line**, not space-separated,
  because paths may contain spaces.
- **Broken entries are called out, not hidden.** A `url` without a `type` is
  skipped by Claude Code, so the row shows a **missing type** chip; a type the
  panel cannot write (`sdk`) gets its own warning chip. `streamable-http` is
  read as `http`.
- **The toolbar scope filters by storage tier and sets where a new server
  goes.** User shows `~/.claude.json` servers, Project shows `.mcp.json`
  servers, Local shows this project's private record. Plugin servers appear in
  every view because they belong to a plugin rather than to a store. The
  new-server form also has its own Scope field, so a server can be written to
  the file you mean regardless of the current view.
- **A row from another tier stays editable.** Project and Local list the whole
  cascade (user + `.mcp.json` + private + plugins) because that is what loads
  here. Clicking a row always opens the form; its Scope field is fixed to the
  tier that owns the file, and the delete confirmation names that file, so a
  save or delete writes to the owning store rather than the selected view.
  Rows were previously inert when their tier differed from the selector, which
  left an MCP tab opened on Local showing no clickable or hoverable server.
- **Enable / disable is per project**, which is what Claude Code itself does:
  - User, local and plugin servers are toggled by writing
    `disabledMcpServers` into this project's record in `~/.claude.json` — the
    same key `/mcp disable <server>` writes. There is no global disable key.
  - `.mcp.json` servers use the approval lists in
    `.claude/settings.local.json` (`enabledMcpjsonServers` /
    `disabledMcpjsonServers`). An unapproved server shows a **needs approval**
    chip and is not loaded; the toggle approves or rejects it.
  - `enableAllProjectMcpServers` is honoured: with it on, every `.mcp.json`
    server is approved unless it is listed as disabled.
- **Plugin servers** are read-only cards. Their per-project toggle still works
  (it writes the project record, never the plugin cache); deleting or editing
  one is refused.
- **OAuth servers get an Auth / Clear auth action.** An HTTP/SSE server with no
  static `Authorization`/API-key header or query parameter is eligible for
  Claude Code's OAuth flow. The card reads the CLI's
  `mcp-needs-auth-cache.json`: a name in it shows **Auth**; an eligible server
  not in it shows **Clear auth**. Clicking runs `claude mcp login` or
  `claude mcp logout` in a background terminal (plugin servers use
  `plugin:<plugin>:<server>`), then `claude mcp get` so the CLI rewrites the
  cache and the card refreshes. The terminal is created without focus; the
  button shows a loading state and a second flow is refused until the first
  finishes. Credentials stay in the CLI's secure store (Keychain / Credential
  Manager / credentials file) and are never read here.
  A server with a static token shows no auth button. Because the secure store
  is not readable, an eligible server that has never been logged in still
  shows **Clear auth**; `logout` is harmless in that case.
- **Secrets stay out of the list.** The rows show only how many environment
  variables and headers a server has, and their names in the tooltip. Values
  are loaded only into the edit form, which has to show them.
- **Each row counts the server's tools.** MCP tools are discovered over the
  protocol, not declared in the config file, so the chip reads the tool
  definitions Claude Code recorded in the most recent transcript for the
  project (`prompt_snapshot.tools`, `deferred_tools_record` and
  `deferred_tools_delta` attachments). The chip is a button: its circled mark
  opens the names in a floating list — one tool per line, no prose — matching
  the CLI's own `/mcp` view. The popover closes on an outside click, Escape,
  scroll or resize. No chip appears when no recent session connected the
  server. Nothing is cached to disk by the panel; transcript reads follow the
  same model as the rest of the cockpit.
- Deleting a server removes its key from the owning file; deleting a
  `.mcp.json` server also drops its name from the approval lists.
- Writes re-read the target JSON immediately before an atomic rename, so keys
  other tools added are preserved; a malformed file is reported instead of
  being overwritten.
- Edits take effect when a **new** session starts; a running session keeps the
  MCP servers it connected to.

### Hooks

The Hooks tab writes the `hooks` object of the selected tier's `settings.json`,
and lists the hooks enabled plugins ship read-only, grouped by plugin.
Claude Code's structure has three levels, and the editor keeps all three:

```
hooks.<Event>[]            matcher group
  .matcher                 optional filter
  .hooks[]                 one or more handlers
    .type                  command | http | mcp_tool | prompt | agent
```

- **The list groups by event**, in the reference's event order, and each card
  is one **handler**, not one group. A handler's `N in group` chip says how
  many siblings share its matcher; deleting it leaves them alone, and the group
  (and event key) is removed only when the last handler goes.
- **Every documented handler type is editable**: `command` (`command`, `args`,
  `shell`, `async`, `asyncRewake`, `onFailure`), `http` (`url`, `headers`,
  `allowedEnvVars`, `onFailure`), `mcp_tool` (`server`, `tool`, `input`),
  `prompt`/`agent` (`prompt`, `model`). All types share `if`, `timeout` (in
  **seconds**, unlike MCP's milliseconds; the default is 600s, lowered to 30s
  on `UserPromptSubmit` and the model-switch events and 10s on
  `MessageDisplay`), `statusMessage` and any unknown keys preserved as
  **Additional fields (JSON)**. A type this build does not know is listed
  read-only rather than rewritten.
- **Per-event type support is enforced**: Claude Code runs only `command` and
  `mcp_tool` handlers on `SessionStart`, and only `command` handlers on
  `Setup`. The Type field lists just those for the event, and the host refuses
  the others, so the panel cannot save a handler Claude would silently skip.
- **`args: []` survives an edit.** An empty argument array is not the same as
  omitting `args` — it forces exec (no-shell) form — so a hook that carried it
  keeps it when another field is saved.
- **Unknown events are editable.** A newer CLI may add an event this build does
  not list; the file's event is kept as an option and saved under its own name
  instead of being rejected or rewritten.
- **Arguments are exec-form.** Filling Arguments makes Claude run `command`
  directly with that argv and no shell, so one argument goes on each line and
  paths with spaces survive. Leaving it empty keeps the shell-string form.
- **Events whose matcher Claude ignores** (for example `Stop` and
  `UserPromptSubmit`) disable the Matcher field instead of writing a key that
  has no effect. `once` is not offered: Claude honours it only in skill
  frontmatter and ignores it in settings files. An existing `once` key is kept
  in **Additional fields (JSON)** rather than dropped.
- **The tier selector is the file, not the effective set.** Hooks merge across
  User, Project and Local rather than replacing one another, but a handler is
  edited and deleted in the file that owns it, so mixing the three files into
  one list would make Delete mean three different things. Switch tiers to see
  the others; the footer notes say so.
- **Plugin hooks are listed read-only; skill and subagent hooks are not.**
  Hooks from an enabled plugin's `hooks/hooks.json` appear in that plugin's
  own group with a `plugin: <name>` chip. The plugin cache replaces those files
  on update, so the editor never writes them; edit or disable the plugin
  instead. Hooks in a skill or subagent's frontmatter are not listed.
- A save re-reads the file, matches the handler by its event/group/index
  address, and checks a value fingerprint first. If the file changed on disk in
  between, the save is refused instead of overwriting whatever replaced it.
  Editing an event or matcher moves the handler to the matching group; editing
  anything else rewrites it in place.
- Writes are atomic and preserve unrelated settings keys. A malformed
  `settings.json` is reported and never overwritten.

### Commands

The Commands tab lists plain markdown files under `commands/` and writes the
same files Claude Code reads:

| Tier | Directory | Invocation |
|---|---|---|
| User | `~/.claude/commands/` | `/name` |
| Project | `<cwd>/.claude/commands/` | `/name` |

- **Subdirectories are namespaces.** `commands/frontend/component.md` becomes
  `/frontend:component`; the form accepts `frontend/component` and rejects `:`
  with that rule in the message. Because the name is the file name, dots,
  spaces and non-ASCII names (`review.pr`, `部署`) are valid and stay editable.
  Only path traversal (`.`/`..`, a leading dot), `\`, control/zero-width
  characters and `<`/`>` are refused — the characters Claude Code itself
  rejects.
- **The form models** `description`, `argument-hint`, `allowed-tools`, `model`,
  `disable-model-invocation`, `user-invocable`, plus the markdown body. The
  body supports `$ARGUMENTS`, `$0`/`$1`, `@path` and `` !`cmd` `` — they are
  passed through verbatim, not expanded by the editor. Booleans are written
  only when they differ from Claude's defaults (`disable-model-invocation:
  true`, `user-invocable: false`).
- **A body-derived description is not frozen.** When a command has no
  `description`, the card shows the body's first line, as Claude Code does.
  Saving an unchanged field does not write that line into frontmatter, so the
  description keeps following the body.
- **Unknown frontmatter is preserved.** Keys the form does not model are kept
  in **Additional frontmatter (JSON)**; because the form only handles flat
  scalars, a file with block scalars, full-line comments, nested maps or YAML
  lists is listed with an **edit manually** chip and cannot be saved over —
  edit it directly instead of losing that structure.
- **CRLF files and inline YAML comments are handled.** Windows line endings are
  normalised before parsing, and `description: ship it # note` is read as
  Claude reads it (`ship it`), so a no-op save does not turn the comment into
  data.
- **`name` is not written.** Command files take their name from the path;
  Claude Code ignores a `name` key there (it only means something in
  `SKILL.md`).
- **Plugin commands are listed read-only under their plugin.** They are
  grouped by plugin. They live in the plugin cache rather than in the tier's
  `commands/` directory, so the editor never writes them; edit or disable the
  plugin instead.
- A command and a skill can share a name; Claude Code gives the skill
  precedence. The editor only writes `.md` files, never skill directories.
- Deleting a command removes its file and any namespace directory left empty,
  never the `commands/` root.

### Webview handshake

The refresh timer is started by the webview's first message
(`{type:"ready"}`), not by the host. That message is the only thing standing
between the panel and a permanently blank state, so:

- The webview acquires `acquireVsCodeApi` exactly once, at load. **Never
  declare a local function named `acquireVsCodeApi`** — function declarations
  hoist, so it would shadow VS Code's injected global for the whole IIFE and
  every `postMessage` would silently hit a no-op stub. The real global is
  `globalThis.acquireVsCodeApi`; there is no `acquireVsCodeApi_`.
- The host runs a 3-second watchdog. If `ready` never arrives it starts
  refreshing anyway and logs `no ready handshake from webview` to the
  *Claude Cockpit* output channel. A blank panel should always leave a
  trace in that log — if it does not, the bug is elsewhere.

If the panel appears stuck, check that log first (View → Output →
"Claude Cockpit"), then run *Select Session Manually* → *Follow active
tab again*.

## Plugins editor

Plugins have their own editor, separate from the Subagents/Skills/MCP/Hooks/Commands panel (which
is why choosing **Plugins** in the launcher opens a different editor tab). It
has two tabs, **Plugins** and **Marketplace**, a search box and collapsed
Notes footer. The Plugins tab carries the tier selector, which decides whose
`enabledPlugins` the toggle edits. The **Marketplace is locked to the user
tier**: its toolbar shows a fixed **User** chip instead of the selector, and
every install or marketplace add runs with `--scope user`. The Customize
launcher's **Plugins** card carries a corner count when installed plugins have
a newer marketplace version; it counts the editor's default tier (Local with a
folder open, User without) and refreshes when the launcher is revealed and
after a plugin operation finishes.

- **Plugins** — every plugin in `~/.claude/plugins/installed_plugins.json`
  visible in the selected tier, with its marketplace (`name@marketplace`),
  version, install scope and component inventory (subagents, skills, commands,
  MCP servers, hooks, counted from the plugin's own files). The toggle writes
  `enabledPlugins[<spec>]` to the settings file the tier owns:

  | Tier | File | Install scope shown |
  |---|---|---|
  | User | `~/.claude/settings.json` | user installs |
  | Project | `.claude/settings.json` (checked in) | user + project installs |
  | Local | `.claude/settings.local.json` (private) | user + project + local installs |

  An `inherited` chip names where the effective value comes from —
  `default on/off`, or `from user settings` when this tier has no entry; a
  project- or local-scoped install needs an explicit `true` in a settings file
  before it loads.

  Project and local records only count in the workspace they were installed
  for (`projectPath`), so one project's local install is never listed in
  another project's view. The Subagents, Skills and MCP tabs and the context
  estimate use the same rule.
- **Clicking a plugin** (in either tab) opens a read-only detail page: the full
  description and install facts, then one group per component kind — Subagents,
  Skills, MCP servers, Commands, Hooks. Each item shows its name, description
  and file path, plus what identifies it: model and tool count for subagents, the
  transport and command/URL for MCP servers, the event and matcher for hooks.
  Details are read on demand from the installed copy, falling back to the
  marketplace checkout when the plugin is not installed here. A remote
  marketplace plugin with no local checkout first shows the component names
  recorded in Anthropic's catalogue cache, then fetches the component
  frontmatter and configuration from the plugin's GitHub repository to fill in
  descriptions and paths. Nothing is cloned or written to disk; requests honor
  VS Code's `http.proxy` setting, then `HTTPS_PROXY` / `HTTP_PROXY`, then the
  macOS system proxy, are cached in memory for the session, and fall back to
  catalogue-only names when the repository cannot be reached. Back or Escape
  returns to the list.
- **Marketplace** — every plugin offered by the marketplaces in
  `~/.claude/plugins/known_marketplaces.json`, read from each marketplace's
  `.claude-plugin/marketplace.json` and merged with Anthropic's catalogue cache
  where it reports install counts and component sizes. Filter by marketplace
  with the pills above the list; user-installed entries are marked instead of
  offering Install. Registrations are global (`known_marketplaces.json`), so
  every project sees every registered marketplace even though the declaration
  lives in one scope's settings; each group header has **Remove**, which runs
  `claude plugin marketplace remove <name>` (from every scope) in a background
  terminal.
  A marketplace whose manifest cannot be read still gets a header with count 0
  so it can be removed.
- **Add marketplace** opens a modal with one source field (GitHub repo, git
  URL, file, or directory), a drag-and-drop target, and **Choose directory**.
  Submitting runs `claude plugin marketplace add <source> --scope user` in a
  background terminal; the CLI performs the clone/fetch, validation and
  registration. The terminal is created without focus; open the named
  **Add marketplace** terminal if the CLI asks for confirmation. The form locks
  while it runs and the catalogue re-reads when the command finishes; Refresh
  is there if you ran the CLI yourself.
- **Install** does not reimplement the fetcher. It asks for confirmation, then
  starts a background terminal and runs
  `claude plugin install <name>@<marketplace> --scope user`, so the CLI
  performs the download, trust checks and cache writes itself. The terminal
  does not take focus; open the named **Install** terminal if the CLI asks for
  confirmation. The button shows a locked "Installing…" until the command
  exits, then the list re-reads from disk; the same applies to **Update**,
  **Uninstall**, **Add marketplace** and **Remove**.
- **Update** appears only when the marketplace offers a version greater than
  the installed one. The card shows the target as a `→ vX.Y.Z` chip beside the
  installed `vX.Y.Z`, and both the card and the detail page get an **Update**
  button. The host recomputes the comparison from disk before asking, so a
  stale webview cannot start a pointless update; the modal names both versions,
  then `claude plugin update <name>@<marketplace> --scope <tier>` runs in a
  background terminal at the tier the plugin was installed at. The control
  stays locked as "Updating…" until the command exits, and the result reminds
  you to start a new session. Versions are compared only when both sides are
  version-shaped: a plugin installed as a commit sha, and a marketplace entry
  with no version (and no source manifest to read one from), show no button
  rather than a false one.
- **Uninstall** on an installed plugin's card and detail page asks once in a
  modal that names the install path and tier, then runs
  `claude plugin uninstall <name>@<marketplace> --scope <tier>` in a background
  terminal — the tier is the one the plugin was installed at (`user`,
  `project` or `local`), not the toolbar's current view. The CLI removes the
  plugin's files, its registry entry and its persistent data directory (use
  `--keep-data` from the CLI to preserve that directory). The control stays
  locked as "Uninstalling…" until the command exits and the list re-reads the
  registry; cancelling the modal releases it without touching disk.
- **Configuration** — an installed plugin that declares `userConfig` in its
  manifest gets a card at the bottom of its detail page. Each field shows
  **User** when a value is stored (or **Default** for the manifest's own
  default), and **Save configuration** writes
  `pluginConfigs[<spec>].options` to `~/.claude/settings.json`. Plugin options
  are always user-level: Claude Code ignores `pluginConfigs` in a project's
  `.claude/settings.json` and `.claude/settings.local.json`, so the card does
  not follow the toolbar's scope selector. Values are validated against the
  declared type and `options` before the file is written; clearing an
  optional field stores nothing, so its default applies. A `sensitive: true`
  field lives in the OS keychain, so the panel shows it read-only and leaves
  it to `/config`. Changes apply when a new session starts.
- **The Marketplace has no tier to pick**: installs and marketplace adds always
  use `--scope user` and its "installed" mark follows user installs, so a
  plugin fetched from the catalog works in every project. The Plugins tab
  still decides where `enabledPlugins` is written.
- Plugin **files** are never edited here: they live in the plugin cache and are
  replaced on update. The panel manages the installed/on/off layer and the
  marketplace catalogue only.
- Changes apply when a **new** session starts.


## Computer Use page

A settings page for the three providers that let an agent drive desktop apps.
Exactly one should be active at a time; the page opens on **Agent Desktop** and
lets you select and switch any of the three.

### Agent Desktop (default)

[agent-desktop](https://github.com/vercel-labs/agent-desktop) reads the
accessibility tree and acts through element refs, headless by default. It is
wired as **a skill plus the CLI**, deliberately not as an MCP server:
`agent-desktop mcp` would expose all of its commands as tools in every session.

- **CLI** — found as `agent-desktop` under the usual Node install roots (nvm,
  Homebrew, `/usr/local/bin`, `~/.local/bin`) and then `PATH`, because a VS
  Code launched from the Dock does not inherit nvm. Version and grants come
  from the CLI's own `version` and `status` JSON; **Install** hands
  `npm install -g agent-desktop` to a terminal.
- **Grants** — Accessibility, Screen Recording and Automation are reported by
  the CLI from the perspective of the app that launches it. On a page opened
  in VS Code, that is VS Code; the page says so instead of implying a helper
  holds its own grant. **Grant** runs `agent-desktop permissions --guide`,
  which opens System Settings with a guide.
- **Skill** — `agent-desktop` under `~/.claude/skills` (or
  `~/.agents/skills`), with the override Claude Code obeys. **Enable** clears
  the override; when the skill is missing it also starts the repo's installer
  (`npx --yes skills add https://github.com/vercel-labs/agent-desktop --skill
  agent-desktop --global --agent claude-code --yes`) in a terminal. No MCP
  entry is written.

### Cua Driver

- **Installation** — the binary is looked up at
  `/Applications/CuaDriver.app/Contents/MacOS/cua-driver`, then
  `~/.local/bin/cua-driver`, then `PATH`. The version comes from the binary's
  own `--version`. Installing or reinstalling hands the official installer
  (`curl -fsSL https://cua.ai/driver/install.sh | bash`) to a terminal.
- **Grants** — Accessibility and Screen Recording are read with
  `cua-driver permissions status --json`, which answers through the driver's
  daemon and therefore carries the driver's own TCC identity
  (`com.trycua.driver`). A grant macOS could not be read is shown as *Unknown*,
  not as denied. **Grant** runs `cua-driver permissions grant` in a terminal;
  each row can also open its System Settings pane.
- **Wiring** — the switch writes the `cua-computer-use` MCP server (stdio,
  `cua-driver mcp`) into the user tier of `~/.claude.json`, clears the
  `cua-driver` skill override and runs `cua-driver skills install`. Turning it
  off removes the definition and sets the override to `"off"`; the driver
  itself stays installed.
- **Skill pack** — the headline is the driver's own `cua-driver skills status`:
  one row per **link**, with the agents that reach it named together, folded
  into an **Agent links** list. Two agent paths that resolve to the same file
  are one link, because `~/.claude/skills` is frequently a symlink to
  `~/.agents/skills`. `skills update` has its own button so a stale guide can
  be refreshed while the server keeps working.

### Open Computer Use

- **CLI** — `ocu` (or `open-computer-use`) on the same install roots; version
  from `ocu version`. **Install** hands `npm install -g open-computer-use` to a
  terminal.
- **Grants** — read only through `ocu doctor --json`. The bare `ocu doctor`
  launches macOS onboarding, so it is reserved for the **Run doctor** action
  and never used during a refresh.
- **Wiring** — the switch writes the `open-computer-use` MCP server (stdio,
  `ocu mcp`) at user scope and clears its skill override. Turning it off
  removes the entry and sets the override `"off"`.

### Switching

Selecting a row only changes which detail is shown. The switch is the change:
turning a provider on while another is active shows one modal that names every
file the switch will touch — the MCP entry removed from `~/.claude.json`, the
skill override set to `"off"`, and any installer it will run — then cleans up
the others and enables the target. Cancelling writes nothing. Nothing is ever
uninstalled; the previous provider can be switched back on, and its binary and
its files stay where they were.

Claude Code reads MCP configuration and skill settings when a session starts,
so a switch takes effect in a new conversation.

The entries the page owns are still listed where a session reads them: the MCP
tab shows `cua-computer-use` and `open-computer-use`, the Skills tab shows
`cua-driver`, `agent-desktop` and `open-computer-use`, each in a **Computer
Use** group at the end of the list. All of them are read-only and carry no
switch — the page decides the wiring — and the host refuses a toggle, edit or
delete aimed at those names even when it comes from a stale webview.

## Browser Use page

A settings page for [ego lite](https://github.com/citrolabs/ego-lite), a desktop
browser the agent drives from a script. It deliberately has one fewer card than
Computer Use, because the subject has one fewer thing to wire: there is no MCP
server and no OS grant. The three facts it reports are:

- **App** — `ego lite.app` at `/Applications`, falling back to
  `~/Applications`. The version comes from the bundle's `Info.plist`, so it is
  read without launching anything. The **Browser** row says whether the app's
  main process is up, because the CLI can install and upgrade with the app
  closed while no script can reach a page.
- **CLI** — `ego-browser`, looked up in `~/.local/bin` first and then on
  `PATH`. That first path matters: the app's onboarding puts the command there,
  and a VS Code launched from the Dock often does not inherit it. The version is
  the first line of `ego-browser --version` (which the CLI writes to stderr).
  **Check** runs the embedded Node runtime and asks it to print a line, which is
  the one check that proves both halves answer; **Upgrade** hands
  `ego-browser upgrade` to a terminal.
- **Skill** — `~/.claude/skills/ego-browser`, which the app symlinks to its own
  bundled copy (through `~/.local/share/ego/ego-skills`, itself a link into the
  versioned framework directory). The page resolves the link, reports a broken
  one as broken rather than missing, and says when the skills directory is
  shared with other agents — on a machine whose `~/.claude/skills` is a symlink
  to `~/.agents/skills`, the link is not Claude-only.

The **Enable Browser Use** switch writes `skillOverrides["ego-browser"]` in user
settings, not the link. Removing the link would take the skill away from every
other agent that reads the shared directory, and the app recreates it on its
next launch; the override is what Claude Code actually obeys and outranks the
app's own upgrade. Turning it off writes `"off"`; turning it on clears the
entry, restoring the normal default.

The skill is listed read-only under a **Browser Use** group in the Skills tab,
and the host refuses a toggle or delete aimed at its name even from a stale
webview — the same rule as Computer Use. Nothing on the page downloads or
executes anything silently: the only shell-outs are the card's own **Check**,
and the **Upgrade** it hands to a terminal.

## Settings

| Setting | Default | Meaning |
|---|---|---|
| `claudeContextPanel.refreshIntervalBusy` | `1` | Seconds between refreshes while a session is busy |
| `claudeContextPanel.refreshIntervalIdle` | `5` | Seconds between refreshes while idle |
| `claudeContextPanel.claudeHome` | `~/.claude` | Claude config directory |
| `claudeContextPanel.showEstimates` | `true` | Show the estimated category breakdown |
| `claudeContextPanel.pricingFile` | `~/.claude/context-panel-pricing.json` | Third-party prices, USD per MTok, keyed by model id |
| `claudeContextPanel.pricingFetch` | `true` | Fetch a public model price list and cache it on disk (one HTTPS request per refresh period) |
| `claudeContextPanel.pricingUrl` | OpenRouter models API | Endpoint used by `pricingFetch` |
| `claudeContextPanel.pricingRefreshHours` | `24` | How long a fetched price list stays fresh |

Refreshes are also event-driven: tab changes and transcript writes trigger an
immediate update, so the interval is only a fallback.

Transcripts are read incrementally by byte offset — only new bytes are parsed,
which matters because a long session's transcript can exceed 2 MB.

