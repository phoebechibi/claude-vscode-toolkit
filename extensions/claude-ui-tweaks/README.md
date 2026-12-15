# Claude UI Tweaks

**English** | [简体中文](README.zh-CN.md)

A VS Code extension that adjusts the Claude Code session manager panel: a
full-width Search button, a Group/Timeline switch with date grouping, a pinned
Account & usage bar, placeholder dots that keep session rows aligned, separate
backgrounds for the two Claude side panels, a cap on how many session tabs stay
open, and New session reusing an empty conversation tab instead of opening
another.

This is an unofficial extension. It is not affiliated with, endorsed by, or
sponsored by Anthropic or Microsoft.

![The Claude Code session manager with the Group/Timeline switch set to Timeline, sessions grouped by date, and the pinned Account & usage bar](docs/images/session-manager-after.png)

## What it does

Most of this is applied to the Claude Code **session manager panel** in the VS
Code native UI. Each adjustment can be turned off independently in settings (see
[Settings](#settings)). The one exception is the [open-session-tab
cap](#open-session-tab-cap), which works on the editor tabs themselves through
the public tab API and patches nothing; the [New session
reuse](#new-session-reuses-an-empty-conversation) reaches one level deeper, into
the official host bundle.

### Claude Code's new look

Claude Code can render its panel in a second look (`claudeCode.newLook`). The
extension adapts that look instead of duplicating it: the Group/Timeline switch
appears above the list (attached to the sessions body, since the new look has no
header row), and the host's own filter, active-only and search controls are
mirrored beside it on the **same line** — their host row is parked offscreen, so
search and filter sit with the mode switch instead of on a separate strip, and
the divider that row would leave is removed until search is opened. Rows without
a status light get the same subdued dashed placeholder dot as before, drawn in
the host's own dot column. Timeline evens out the host's deeper group indent
while its group headers are hidden, so every title shares one column. The
Account & usage footer stays the host's own (it is already pinned there), and
the "Session manager" header, pinned bar and full-width Search button are
old-look-only, since the new look has its own equivalents.

Session titles are rendered slightly larger than the panel text in both looks,
so a row's subject stands out from its timestamp.

### Full-width Search button

*Classic look only — the new look keeps its own search control (see above).*

Replaces the panel's small search icon with a full-width **Search** button
directly under **New session**. The button is a visual twin of the "New session"
row (same height, padding, hover background and font), with a search icon and
label.

Searching itself is unchanged: clicking the button delegates entirely to the
panel's own search toggle and lets the host render and focus its real input. No
search state is kept by this extension, so nothing can drift out of sync; the
button stays in place and the panel owns the whole search interaction from
there.

### Group / Timeline segmented control

Adds a two-button segmented control above the session list:

- **Group** — keeps the panel's own session groups; the extra new-group button is available in this mode.
- **Timeline** — merges every session into one global, newest-first date timeline.

The panel's existing filter and "active only" buttons sit beside it in a single
toolbar row (and new-group is mirrored as an icon in Group mode). Each is a
mirror that forwards its click to the panel's real, never-moved button, so the
host behaves exactly as before; the status-filter popup is anchored over the
visible mirror so it opens in the right place.

In **Timeline** mode, sessions are grouped by calendar date with these buckets, newest first:

- Today
- Yesterday
- 3 days ago
- Last week
- This month
- Last month
- Older

Grouping is based on a calendar-day comparison (not a 24-hour division), so a
session labelled "10h" at 09:00 is correctly placed in Yesterday. Within a
bucket, sessions are ordered strictly newest-first. The panel's own group
headers are hidden in Timeline, and any section the user had collapsed is
expanded automatically so its sessions are not lost; those sections are
re-collapsed when switching back to Group.

The layout changes are done with attributes, CSS `order`, CSS `display:contents`
and pseudo-elements only — no session row is inserted, removed or physically
moved, which keeps React's reconciliation for the panel intact. Newer Claude
Code builds wrap each session group in its own element (older builds only
repeated the group's header), and CSS `order` sorts inside one parent only; in
Timeline the wrapper is therefore taken out of the layout (`display:contents`)
so every session joins one global date order, and it gets its box back in Group.

### Pinned Account & usage bar

*Classic look only — the new look already pins its own Account & usage footer
at the bottom of the panel.*

The panel's **Account & usage** section becomes a bar fixed to the bottom of the
panel instead of sitting above the list and scrolling away with it. Clicking the
bar expands the usage details upward as a floating overlay above it, so opening
usage never pushes the session list down; clicking again folds it back. **View
details** still opens the full usage dialog.

While the list is shorter than the panel, the bar rests on its floor; once the
list overflows, the bar stays pinned and the list scrolls beneath it.

The **SESSION MANAGER** title above the list is hidden with it — **New session**
and the toolbar are the top of the panel now. That header owns the list's only
collapse toggle, so a session list the host has collapsed is expanded again
through the same toggle; hiding the header can never leave the list unreachable.

Both changes are made with attributes and CSS on the panel's own section rows —
`order`, `position:sticky` and an out-of-flow overlay — so nothing is inserted
into or moved inside the panel's React tree. They engage independently: the
hidden header applies as soon as the panel renders, and the bar appears when the
usage section does (right after a reload the host renders no usage section until
the account data resolves). If the host renames the section labels or
restructures the panel, the panel falls back to its original layout.

### Aligned session rows (placeholder dots)

Session titles in the panel are indented only on rows that have a real status
light, so rows without one start at a different left edge. This extension draws
a small hollow, dashed placeholder dot (8 px, same box as a real status light)
in rows that have no status light, so every session title starts at the same
left edge. Real status lights are never touched. It is deliberately subdued and
unambiguous: dashed and semi-transparent, not a state.

The placeholder appears in both modes; Group mode uses the row's name span,
Timeline mode uses a pseudo-element in the row gutter.

### Separate panel backgrounds

The session-list panel paints itself with the theme's `panel.background` instead
of `sideBar.background`, while the conversation panel keeps
`sideBar.background`. A colour theme can therefore give the two Claude side
panels different surfaces: changing `sideBar.background` recolours only the
conversation panel and leaves the session list alone.

The Claude webview paints its whole surface with its own
`--app-primary-background` custom property, which its stylesheet defines as
`sideBar.background` on every page — and VS Code has no colour id for the
secondary side bar a theme could target instead. The patch remaps that one
custom property on the session-list page only, so everything that paints with it
follows together: the root container, the list, dialogs and overlays, and the
pinned Account & usage bar. No `--vscode-*` theme variable is modified, and the
conversation panel is untouched.

The page is identified by the host's own `IS_SESSION_LIST_ONLY` flag, not by DOM
features — the conversation page's DOM can contain session-list nodes, so a
structural selector would match both sides. If the session-list panel is moved
somewhere other than the secondary side bar (the views can be dragged), it keeps
following `panel.background`, so its surface may then differ from the side bar
that hosts it.

Turn it off with `claudeUiTweaks.separatePanelBackgrounds`. A reload is required
after changing this.

### New session reuses an empty conversation

**New session** always opened another tab, so a few clicks could leave a stack
of identical empty conversations. With `claudeUiTweaks.reuseEmptySession` (on by
default), clicking it while an empty conversation is already open brings that tab
to the front instead — the click behaves like "go to the empty conversation I
already have", and no second tab is created.

An empty conversation is the host's own placeholder title, `Claude Code`, on a
tab with no message yet; the title is replaced from the transcript once the
session has one. A session that happens to be titled "Claude Code" is not
treated as empty.

**How it is enforced.** The official host creates the tab itself and no public
API can veto it, so the decision is made inside the host: a small marked snippet
is spliced into the official extension's `extension.js`. When its panel factory
is asked for a new conversation (no session id, no first prompt) and an empty
conversation panel is already open, that panel is revealed instead of a second
one being created. Right after a window reload the restored tabs are not yet live
panels — VS Code deserializes a webview only when it is first shown — so the
snippet's second tier works on the tabs themselves: a restored tab still carrying
the placeholder title is brought to the front with the editor's own commands,
which deserializes it on demand. Either way no second tab is created. Three
callers keep their own path: **Open in New Window**, because that command
promises a new window rather than a reveal; and any call that already carries the
conversation's first prompt — the official fork and rewind flows, and Claude Chat
Kit's template-tab handoff — which wants a new panel, where a reveal would swallow
the prompt.

The snippet is the only mechanism, and the only part of this extension that
writes `extension.js`. It is insert-only and marker-delimited: removal cuts
exactly our own block, so **Claude Chat Kit**'s host patch in the same file is
untouched, and the patched file is re-parsed before it is written — a build that
moves the anchor is skipped, not guessed at, and New session then behaves
exactly as shipped. It needs a window reload, like the panel patch.

### Open-session-tab cap

Keeps at most `claudeUiTweaks.maxOpenSessionTabs` session tabs open (default 3).
Only tabs that map to a real conversation of this window's workspace count: an
empty session (placeholder title, no transcript) is skipped, and so is another
project's conversation — it has no transcript under this window's folders. When
you open one tab too many, the least recently active session tabs are closed
until the count fits — the ones you have not looked at in the longest time go
first.

The cap is per window, and a window is a project: the session manager's list is
scoped to the window's workspace folder, so the session tabs a window can hold
are that project's sessions. Windows of other projects are never affected.

This part of the extension patches nothing. It watches the public tab API
(`vscode.window.tabGroups`), recognises a session tab by the official
conversation panel's webview view type (`claudeVSCodePanel`, which the tab API
reports with the main process's `mainThreadWebview-` handle prefix — both
spellings are accepted), and applies immediately — changing the setting or the
master switch takes effect without a reload.

Tabs in use are never closed:

- the active tab of any editor group;
- pinned, preview and dirty tabs;
- a tab that is alone in its editor group, because closing it would close the group and rearrange the window;
- a session that is still generating, or whose last turn has not finished. The sidebar's status light knows this, but it lives inside the official panel's webview where no other extension can reach it, so the proxy is the conversation's own transcript, read only: the cap joins a tab's title to its file under `~/.claude/projects` and checks two per-session signals — a write within the last 45 seconds (streaming text, thinking, a prompt just sent), and an unfinished last turn within ten minutes, taken from the transcript's own `stop_reason` so a long tool call that writes nothing for minutes is still protected. A prompt or tool result still waiting for its reply counts as unfinished too, so the wait for the model's first token — when the transcript's last line is your own message — is protected as well; only the CLI's `[Request interrupted by user…]` marker ends a turn from the user side. The join survives the host's title truncation (tab titles are cut at ~20 characters with an appended ellipsis, which is stripped before matching).
- a tab it cannot identify at all. A tab whose title matches no transcript of this workspace (a brand-new conversation still showing its placeholder title, a renamed one the store has not caught up with) has no known state, so it is left alone rather than guessed at. A transcript that is hot while matching no open tab defers all closing until it is identified or goes quiet. When every tab past the cap is still running, the pass re-checks on its own every 8 seconds until one goes quiet.

Only session tabs count. Other editors, the session manager panel in the
sidebar, and the plan preview are untouched, and other settings such as
`workbench.editor.limit.*` keep working beside it.

Closing a tab never closes another. The pass runs when you open a session tab or
bring one to the front — but an activation that follows a close is the editor
picking the neighbour, not you choosing a session, and it is ignored, so closing
four tabs can never cascade. Tabs already open when the window loads are left
alone, so a reload never closes tabs on its own. Setting the cap to `0` turns it
off.

A closed session is not deleted: it stays in the session manager panel and can
be reopened from there. A session that was in the middle of a response, though,
loses that response when its tab closes — keep the cap above the number of
sessions you keep running.

### Modern workbench layout (off by default)

VS Code draws the editor island and the sidebars with a shared floating-card
border variable, so a colour theme cannot dim only the middle pane. When
`claudeUiTweaks.workbenchLayout` is enabled, the extension first pins the
layout it was written for: the primary side bar moves to the right and the
secondary side bar to the left. Turning the setting off leaves both side bars
where they are.

It then appends a marked block to VS Code's workbench stylesheet that overrides
those variables for the editor island and hides the panel seams. The checksum
entry for that stylesheet in `product.json` is rewritten so the editor does not
report a corrupted installation.

The seam colour is not a fixed hex. It is the active theme's
`editor.background` mixed with black, so it is always a little darker than the
theme's own surface and follows theme switches live. The strength differs by
theme kind - 7% on dark, 22% on light - because sRGB is gamma-encoded: the same
percentage moves a near-black background by a couple of levels and a near-white
one by tens. Layout is untouched: only the border colour of the editor changes.

**This needs a restart.** The stylesheet is read when VS Code starts, so a
window reload is not always enough: quit and reopen VS Code to see the change.

It is the only part of this extension that writes outside Claude Code:

- It is off until you enable it. Nothing is written to the installation or to
  your settings before that.
- Enabling it writes two layout settings — `workbench.sideBar.location` and the
  build's secondary-side-bar position key — to your user settings. It never
  writes them back on disable.
- It needs a writable application directory. On a read-only install the
  extension logs a line and leaves everything else working.
- Every VS Code update replaces both files. The block is re-applied on the next
  start, and switching the setting off removes it and restores the checksum.
- It only applies to builds that still expose the floating-panel anchors. When
  the layout changes it skips instead of guessing.

Works with any colour theme: it changes borders and seams, not colours.

## Commands

- **UI Tweaks: Open Session Tabs…** (`claudeUiTweaks.listSessionTabs`) — lists
  every open session tab with the same verdict the cap uses (in use, running,
  unidentified, pinned, preview, unsaved, only tab in its group, idle) and
  closes the ones you select. With a hidden tab bar or modal editors this is the
  only way to see which sessions are actually open — a cap that seems to close a
  tab at random is usually counting sessions that are open but out of sight.
  Idle tabs are pre-selected; running and unidentified tabs are never closed by
  the cap.
- **UI Tweaks: Check and Repair Workbench Styles**
  (`claudeUiTweaks.repairWorkbench`) — re-applies the workbench block or corrects
  a stale checksum, and reports what it found.
- **UI Tweaks: Re-apply After an Official Extension Update**
  (`claudeUiTweaks.reapply`) — re-syncs the installed Claude Code webview with all
  tweaks forced on for this pass, and reports what was patched in the output
  channel.
- **UI Tweaks: Disable and Restore Everything** (`claudeUiTweaks.restore`) —
  turns `claudeUiTweaks.enabled` off, then splices this extension's segments
  out of all three places it writes: the patched webview, the official host's
  `extension.js`, and — if it was on — the workbench stylesheet, whose
  `product.json` checksum is recomputed so the install stays valid.
- **UI Tweaks: Check Compatibility** (`claudeUiTweaks.checkCompatibility`) —
  reports the installed official extension's version, whether its
  `webview/index.js` exists, whether the patch marker is present, and whether the
  DOM anchors the renderer needs are still there. The result is a one-line
  verdict (fully applied, not applied yet, or incompatible with this Claude Code
  build); details go to the output channel.

## Settings

All settings live under `claudeUiTweaks`. Changing any of them re-applies or
removes the patch and prompts for a window reload where needed.

| Setting | Default | Description |
| --- | --- | --- |
| `claudeUiTweaks.enabled` | `true` | Master switch. Turning it off restores the original bundles. A reload is required. |
| `claudeUiTweaks.searchButton` | `true` | Replace the search icon with a full-width **Search** button under **New session**. Searching itself is unchanged. A reload is required after changing this. |
| `claudeUiTweaks.modeSwitcher` | `true` | Add the Group/Timeline segmented control above the session list, with the existing filter and active buttons beside it (and new-group in Group mode). In Timeline mode sessions are grouped by date. A reload is required after changing this. |
| `claudeUiTweaks.defaultMode` | `"timeline"` | Which grouping mode the session manager starts in: `"timeline"` (group sessions by date) or `"group"` (use the panel's own session groups). Can be switched in the panel at any time. A reload is required after changing this. |
| `claudeUiTweaks.inactiveIndicator` | `true` | Draw a small hollow placeholder dot in session rows that have no status light, so every session title starts at the same left edge. Real status lights are never touched. A reload is required after changing this. |
| `claudeUiTweaks.separatePanelBackgrounds` | `true` | Paint the session-list panel with the theme's `panel.background` instead of `sideBar.background`, so a colour theme can give the conversation sidebar and the session list different surfaces. Everything that paints with the webview's own background property follows together — the list, dialogs and overlays, the pinned Account & usage bar — and no VS Code theme variable is modified. A reload is required after changing this. |
| `claudeUiTweaks.maxOpenSessionTabs` | `3` | Close the least recently active session tabs when more than this many are open. A window's session tabs are that window's project's sessions, so each window manages only itself; other windows are never affected. Active, pinned, preview and dirty tabs and tabs alone in their group are never closed; other editors do not count; `0` turns the cap off. Applies without a reload. |
| `claudeUiTweaks.reuseEmptySession` | `true` | New session brings an already-open empty conversation tab to the front instead of creating another. A marked snippet in the official host bundle makes the decision before the tab exists; prompt-carrying opens (fork, rewind, Claude Chat Kit's template handoff) and **Open in New Window** are untouched. On a build it cannot patch, the tweak is skipped. A reload is required after changing this. |
| `claudeUiTweaks.workbenchLayout` | `false` | Pin the primary side bar right and the secondary side bar left, then write a marked flat-border block into VS Code's workbench stylesheet and update `product.json`'s checksum. Changes the window layout, needs a writable installation, and only takes full effect after quitting and reopening VS Code. Turning it off does not move the side bars back. |

## Install and requirements

1. Install the official **Claude Code** extension (`anthropic.claude-code`). This extension declares it as an extension dependency and will not activate without it.
2. Install **Claude UI Tweaks** from a `.vsix` via **Extensions: Install from VSIX…** (or `code --install-extension claude-ui-tweaks-<version>.vsix`), or from the Marketplace / Open VSX once it is listed there.
3. The first activation patches the installed Claude Code webview. If it changed the bundle it offers **Reload Window** — accept it so the open panel loads the patched bundle.
4. Open the Claude Code session manager panel (the session list) to see the tweaks.

Requirements:

- VS Code `^1.140.0` (the `engines.vscode` floor), or a compatible Cursor build. The extension host must be a desktop application: it needs filesystem access to the extension install directory and cannot run in `vscode.dev`.
- The Claude Code native UI. The terminal CLI, the standalone desktop app, and the JetBrains plugin do not use this webview and are unaffected.
- The official Claude Code extension installed and enabled in VS Code. Its location is resolved through the Extension API, so Remote-SSH, portable installs and custom extension directories work too.

The extension follows the panel, not the workspace: it is installed globally and
applies to every window.

## Uninstall

Run **UI Tweaks: Disable and Restore Everything** first, then uninstall the
extension and reload. The command turns `claudeUiTweaks.enabled` off and
splices this extension's segments out of the patched webview and host bundle;
when `workbenchLayout` was on, it also removes the workbench stylesheet block
and recomputes `product.json`'s checksum.

- **If you uninstall without restoring**, the guard block in the official host
  removes all three segments on the next window start, so the interface still
  comes back.
- **The side bars stay moved.** Turning `workbenchLayout` off never moves them
  back; put them where you want them in the settings it changed.
- `claudeUiTweaks.*` settings stay in `settings.json`, including
  `enabled: false`.
- The diagnostic file `os.tmpdir()/claude-ui-tweaks-host.log` is left in place.
- Nothing else is created: there is no `.ccbak`, no plugin, no cache.

## Privacy

Everything runs locally. Nothing is uploaded, there is no telemetry, no
analytics, and no network request of any kind.

Files read:

- The extension's own `media/session-tweaks.js` (the payload it injects) from its installed folder.
- The installed official extension's `webview/index.js` and `extension.js`, located through the VS Code Extension API (no folder scan).
- VS Code configuration values for `claudeUiTweaks.*`.
- Which editor tabs are Claude Code sessions — their webview view type and title, read through the public tab API to enforce the open-session-tab cap. Titles appear only in the output channel.
- Transcript files under `~/.claude/projects/<escaped-folder>/`, read-only, to attribute a session tab to its conversation and see whether it is still generating (only title entries are parsed; the files are never written to).

Files written:

- The same `webview/index.js` file. The extension appends `window.__ccStweaksOpts={…};` plus one IIFE delimited by `/*cc-session-tweaks-start*/` and `/*cc-session-tweaks-end*/` at the very end of the file. When the feature is disabled or a setting changes, it removes only that trailing segment.
- The official extension's `extension.js`, for New session reuse only: one statement list delimited by `/*cc-stw-host-start*/` and `/*cc-stw-host-end*/`, inserted at the top of the host's panel factory. Removal cuts exactly that block; every other patcher's text in the file is neither read nor rewritten beyond the insertion point. A second block, `/*cc-stw-guard*/` … `/*cc-stw-guard-end*/`, is appended after it as a separate top-level statement: it checks once per window start whether this extension is still enabled, and if it is not (VS Code's Disable never runs an extension's `deactivate()`), it removes all three segments — webview, host and workbench stylesheet — and recomputes the stylesheet checksum. That is what makes Disabling the extension actually restore the original interface on the next window.
- Your user (`global`) settings: `workbench.sideBar.location` and the build's secondary-side-bar position key when `claudeUiTweaks.workbenchLayout` is on, and `claudeUiTweaks.enabled: false` when you run **UI Tweaks: Disable and Restore Everything**.
- With `claudeUiTweaks.workbenchLayout`, the VS Code installation itself: VS Code's workbench stylesheet gains one block delimited by `/*cc-flat-secondary-border-start*/` and `/*cc-flat-secondary-border-end*/`, and `product.json`'s checksum for that stylesheet is rewritten to match. Before either file is first changed, a copy is kept beside it as `workbench.desktop.main.css.ccbak` and `product.json.ccbak`; that backup is written only when the live file changed since the last one, and is never read back — removal splices the block out and recomputes the checksum from the live file.
- Two diagnostics files in `os.tmpdir()`: the New session snippet appends one line per New-session-shaped open to `claude-ui-tweaks-host.log` — the argument shape and the panel titles it saw — so a silent miss names itself, and the guard snippet appends one line per window start to `claude-ui-tweaks-selfheal.log` while the extension is disabled or uninstalled — what it restored, or that it found nothing. Nothing else is written outside the paths above.

It never creates or reads the Claude Code bundle's `.ccbak` backup — that name belongs to the other patching extension — and never writes to your workspace or your Claude Code transcripts. Everywhere else, diagnostics go to the **Claude UI Tweaks** output channel in VS Code.

## Compatibility

This extension depends on details of the official Claude Code extension that are
not a public API, and it is version-fragile by design. It is built for the VS
Code native UI's webview bundle only.

What it relies on:

- The official extension id `anthropic.claude-code`, resolved through `vscode.extensions.getExtension`, and the `webview/index.js` inside its extension path.
- The webview bundle exposing `window.IS_SESSION_LIST_ONLY` on every page — `true` on the session-list page, false elsewhere. The payload tags each page it runs on with which panel it hosts, and the only rule keyed on that tag, the separate-background remap, matches the session-list page; any other page, the conversation panel included, is untouched.
- The conversation panel's webview view type `claudeVSCodePanel`, which is how the open-session-tab cap recognises session tabs. The tab API reports it with the main process's `mainThreadWebview-` handle prefix; both spellings are accepted. If the type changes, the watcher sees no session tabs and the cap stops applying — without touching anything else. **UI Tweaks: Check Compatibility** prints the view types it actually sees, so this names itself rather than failing silently.
- The host's CSS-module class **prefixes** (the hashed suffixes change every build): `sessionItem_`, `sessionName_`, `sessionTime_`, `headerRow_`, `sessionsBody_`, `searchRow_`, `searchRowActions_`, `searchRowTail_`, `searchToggleButton_`, `searchInput_`, `statusFilterMenuButton_`, `groupHeader_`, `groupSection_`, `sectionHeader_`, `sectionLabel_`, `sectionToggle_`, `sectionChevron_`, `accountUsageBody_`, and the `[data-folder]` box around ungrouped and archived rows.
- The panel section labels `Account & usage` and `Session manager`, matched by visible text: they place the pinned Account & usage bar and hide the Session manager header. If the copy changes, the panel keeps its original layout.
- The host's `[data-status-dot]` marker for real status lights.
- The host's placeholder tab title `Claude Code` for a conversation that has no session yet, which is how New session recognises an empty tab worth reusing. If the copy changes, a new tab simply stays open.
- The host's panel factory: the method `async createPanel(` (the name of a class method, which minification keeps) and its first two parameters (session id, first prompt) read through `arguments`, plus the `panelComms` registry and each panel's `title`/`reveal()`. When that anchor is missing or appears more than once, the snippet is skipped and New session behaves as shipped.
- Group headers that report their collapse state: `title="Expand …"` / `title="Collapse …"` in the classic look, `aria-expanded` in the newer look. They are clicked programmatically to reveal collapsed sections in Timeline mode; a header publishing neither is left alone.
- The host's relative time labels (`Now`, `5m`, `2h`, `3d`, `2mo`, `1y`) for date bucketing.
- The host's own filter, active-only, search and new-group buttons, which the toolbar mirrors click rather than replace.

What you see when those change:

- The patch is append-only and marker-based, so an official update that reshapes the session panel does not break it: the selectors simply stop matching, the adjustments stop applying, and the panel keeps working exactly as shipped. The same applies if an element is renamed or the bundle is restructured.
- Patch progress is logged to the **Claude UI Tweaks** output channel, including per-install entries that were skipped and why.
- After a Claude Code update, run **UI Tweaks: Re-apply After an Official Extension Update** (or reload the window; activation re-runs automatically). A new version installs into a new folder, which is picked up on the next activation.
- Removal is a splice of the marker-delimited segments — the webview tail, and the host block — so co-installed patchers, notably **Claude Chat Kit**, are unaffected: their segments and the `.ccbak` they own are never read, written, or disturbed. In `extension.js` both patchers splice only their own markers, and a file is re-parsed before it is written, so neither can leave the other's code broken.

If an official build ever stops being patched, the safe outcome is an unmodified
panel, not a broken one.

## Development

The extension is plain TypeScript with two esbuild bundles (`esbuild.js`): the
extension host in `src/extension.ts` → `dist/extension.js`, and the injected
IIFE in `media-src/session-tweaks.ts` → `media/session-tweaks.js` with the
marker comments added as an esbuild banner/footer.

```sh
npm ci
npm run compile    # production build of both bundles
npm run watch      # rebuild on change
npm run typecheck
npm test           # node suites, no VS Code needed
npm run package    # vsce package --no-dependencies
node ../../scripts/verify-vsix.mjs   # every manifest-referenced file made it in
```

Install the packaged `.vsix` with
`code --install-extension claude-ui-tweaks-<version>.vsix --force` and reload
the window, or run it in an Extension Development Host (`code
--extensionDevelopmentPath=extensions/claude-ui-tweaks` from the repo root, or
an F5 launch configuration), then open the session manager panel. Either way
the extension rewrites the real webview bundles of your installed Claude Code
extension — use **UI Tweaks: Disable and Restore Everything** when you are
done.

To install, confirm, or later remove the extension, the repository's
[install and uninstall guide](https://github.com/phoebechibi/claude-vscode-toolkit/blob/main/docs/install-and-uninstall.md)
collects the order to do it in. The monorepo root has its own README and build
notes.

## License

MIT. See [LICENSE](LICENSE).
