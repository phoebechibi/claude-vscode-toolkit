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
  modal** is decided entirely by VS Code's global policy:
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
  "User subagents 2" row). They appear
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
- **Enable / disable follows the row's scope.**
  - Project and local rows, and plugin servers, are toggled per project by
    writing `disabledMcpServers` into this project's record in `~/.claude.json`
    — the same key `/mcp disable <server>` writes.
  - A **user-scope row's own switch is global**: it moves the definition from
    `mcpServers` to `mcpServersOff` in `~/.claude.json`, a key Claude Code does
    not read, so no project loads it. Nothing is deleted — env, headers and
    OAuth config survive — and switching back moves it home. A project that
    still needs it can opt back in from its own Project or Local view, which
    copies the parked definition into that project's private record; the User
    row then reports *on in this project only* / *off everywhere* instead of
    claiming a global off while a project still runs it. `deniedMcpServers`
    would be closer to a CLI-native "off everywhere" but is absolute, so a
    project could never opt back in.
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

- **The list groups by event**, in the order Claude Code documents, and each card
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
  estimate use the same rule. A record whose `installPath` is missing or no
  longer exists on disk stays listed with a `files missing` chip (with the
  toggle disabled) so it can be uninstalled through the CLI or repaired by
  reinstalling from the Marketplace tab; the Marketplace tab does not mark it
  installed.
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
  `claude plugin marketplace remove <name>` across every scope. The CLI's
  removal also uninstalls every plugin installed from that marketplace and
  removes their saved options, secrets and data where it can, and the
  confirmation modal says so before running. A marketplace whose manifest
  cannot be read still gets a header with count 0 so it can be removed.
- **Add marketplace** opens a modal with one source field (GitHub repo, git
  URL, file, or directory), a drag-and-drop target, and **Choose directory**.
  Submitting runs `claude plugin marketplace add <source> --scope user`
  directly as a child process; the CLI performs the clone/fetch, validation
  and registration. The form locks while it runs and the catalogue re-reads
  when the command finishes; a failure stays in the modal with the CLI's own
  message and failure code. Refresh is there if you ran the CLI yourself.
- **Install** does not reimplement the fetcher. It asks for confirmation, then
  runs `claude plugin install <name>@<marketplace> --scope user` as a child
  process and reads the CLI's `--json` result, so the CLI performs the
  download, trust checks and cache writes itself. The extension strips its own
  Claude Code session environment variables from the child so a marketplace
  command source can run outside the session. A command-source install that
  the CLI refuses (`command_source_refused`) shows the exact command and
  `shownCommand.sha256` in a second modal; approving re-runs with
  `--accept-command <sha>`, declining reports the refusal. The button shows a
  locked "Installing…" until the process exits, then the panel reports the
  CLI's message or error and re-reads from disk; the same direct-run path
  applies to **Update**, **Uninstall**, **Add marketplace** and **Remove**.
- **Update** appears only when the marketplace offers a version greater than
  the installed one. The card shows the target as a `→ vX.Y.Z` chip beside the
  installed `vX.Y.Z`, and both the card and the detail page get an **Update**
  button. The host recomputes the comparison from disk before asking, so a
  stale webview cannot start a pointless update; the modal names both versions,
  then runs `claude plugin update <name>@<marketplace> --scope <tier>` at the
  tier the plugin was installed at (with the same command-source acceptance
  step when needed). The control stays locked as "Updating…" until the process
  exits, and the result reminds you to start a new session. Versions are
  compared only when both sides are version-shaped: a plugin installed as a
  commit sha, and a marketplace entry with no version (and no source manifest
  to read one from), show no button rather than a false one. A stale record
  whose files are missing shows no Update button.
- **Uninstall** on an installed plugin's card and detail page asks once in a
  modal that names the install path and tier, then runs
  `claude plugin uninstall <name>@<marketplace> --scope <tier>` directly — the
  tier is the one the plugin was installed at (`user`, `project` or `local`),
  not the toolbar's current view. The CLI removes the plugin's files, its
  registry entry and its persistent data directory (use `--keep-data` from the
  CLI to preserve that directory); a stale record whose install directory is
  gone is removed the same way, which is why it stays listed. The control
  stays locked as "Uninstalling…" until the process exits and the list
  re-reads the registry; cancelling the modal releases it without touching
  disk.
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

A settings page for
[agent-desktop](https://github.com/vercel-labs/agent-desktop), the CLI that
reads the accessibility tree and acts through element refs, headless by
default. It is wired as **a skill plus the CLI**, deliberately not as an MCP
server: `agent-desktop mcp` would expose all of its commands as tools in every
session.

- **CLI** — found as `agent-desktop` under `~/.local/bin` first, then
  nvm/Homebrew/`/usr/local/bin` and `PATH`, because a VS Code launched from the
  Dock does not inherit nvm and an nvm Node upgrade deletes the old version's
  global binaries. Version and grants come from the CLI's own `version` and
  `status` JSON. **Install** runs
  `npm install -g --prefix "$HOME/.local" agent-desktop` in a terminal.
  **Check** fetches the npm `latest` document — the only network request the
  page makes, and only when pressed — and a newer release turns the button
  into **Update**, which confirms and runs
  `npm install -g --prefix "$HOME/.local" agent-desktop@latest` in a terminal.
  Installing into the version-independent `~/.local` prefix keeps the CLI
  through later nvm Node upgrades. The skill is bundled inside the binary, so
  it updates with it.
- **Grants** — Accessibility, Screen Recording and Automation are reported by
  the CLI from the perspective of the app that launches it. On a page opened
  in VS Code, that is VS Code; the page says so instead of implying a helper
  holds its own grant. A `Grant` or `Unknown` pill opens the matching pane in
  System Settings (`x-apple.systempreferences:com.apple.preference.security?…`
  with `Privacy_Accessibility`, `Privacy_ScreenCapture` or
  `Privacy_Automation`), through `/usr/bin/open` rather than
  `vscode.env.openExternal` — LaunchServices opens nothing for that scheme
  through the webview's external-URL path. The pill first runs the CLI's own
  `permissions --guide`, which draws a floating panel over System Settings
  naming the app to add and advancing to the next missing grant; only when it
  reports `not_needed`, is already running, or cannot start does the page open
  the bare pane with the instructions written out. Automation is granted per
  app on first use and the guide does not cover it, so the page shows its row
  only when the CLI reports an actual refusal; otherwise the card note explains
  why it is absent. The
  footer's **open permission
  settings** link does the same for the first grant that is not reported as
  granted, and says so when both are.
- **Skill** — `agent-desktop` under `~/.claude/skills` (or
  `~/.agents/skills`), reported with the override Claude Code obeys. Its state
  is folded into the switch's own description rather than a second card: it
  has no independent switch, and every state it can be in (missing, switched
  off, linked for other agents only) already changes what that description
  says. Switching on clears the override; when the skill is missing it also
  starts the repo's installer (`npx --yes skills add
  https://github.com/vercel-labs/agent-desktop --skill agent-desktop --global
  --agent claude-code --yes`) in a terminal. Switching off writes `"off"` and
  leaves the CLI installed. No MCP entry is written either way.

Claude Code reads skill settings when a session starts, so a change takes
effect in a new conversation. The `agent-desktop` skill is listed read-only
under a **Computer Use** group at the end of the Skills tab, and the host
refuses a toggle, edit or delete aimed at that name even from a stale webview.

## Browser Use page

A settings page for
[agent-browser](https://github.com/vercel-labs/agent-browser), the native
Rust CLI (Vercel Labs, Apache-2.0) that gives an agent a browser it drives one
command at a time. It deliberately has one fewer card than Computer Use,
because the subject has one fewer thing to wire: there is no MCP server and no
OS grant, and no desktop app either. The facts it reports are:

- **CLI** — `agent-browser`, looked up in `~/.local/bin` first, then
  `~/.npm-global/bin`, nvm's per-version directories (newest first) and
  `PATH`, so a surviving `~/.local` install wins over an nvm copy and an nvm
  Node upgrade cannot hide it. The version is the first line of
  `agent-browser --version`, with the product name stripped. **Check** asks npm
  for the newest release and **Update** runs
  `npm install -g --prefix "$HOME/.local" agent-browser@latest`; **Install**
  runs `npm install -g --prefix "$HOME/.local" agent-browser`.
- **Browser** — `agent-browser doctor --offline --quick --json`, which probes
  Chrome for Testing (what **Download** fetches through the resolved CLI's
  `install` command) and then the system Chrome. The row shows whichever one
  `doctor` reports, and a **Download** button appears when none is installed.
  **Sessions** is the CLI's own `session list`: live session names, or "None".
- **Skill** — `agent-browser` in `~/.claude/skills`, or in `~/.agents/skills`
  when the skills directory is shared (the switch description says so when it
  is), installed by the skills.sh installer. Unlike Computer Use the skill
  gets no card of its own:
  the switch's description already changes when it is missing, unlinked, shared
  with other agents or switched off, so a card would only restate the path.
  **Install skill** runs the installer in a terminal when the skill is missing.

The **Enable Browser Use** switch writes `skillOverrides["agent-browser"]` in
user settings, not the skill files. Removing the files would take the skill
away from every other agent that reads the shared directory, and the skills.sh
installer recreates them; the override is what Claude Code actually obeys and
outranks the installer. Turning it off writes `"off"`; turning it on clears the
entry, restoring the normal default.

The skill is listed read-only under a **Browser Use** group in the Skills tab,
and the host refuses a toggle or delete aimed at its name even from a stale
webview — the same rule as Computer Use. Nothing on the page downloads or
executes anything silently: installs, updates and the skill installer all go
through a modal confirmation and then a terminal. The download command runs
the absolute path of the CLI the page resolved, so a terminal without that
directory on PATH still finds it.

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

