# Changelog

All notable changes to this extension are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.9.5] - 2026-12-15

### Changed

- The README's Commands, Settings, Privacy and Development sections agree
  across English and Chinese: `Commands` is a top-level section in both, the
  `workbenchLayout` row sits in the same place in both Settings tables, and
  the Development section lists `npm run typecheck`, `npm test`, the package
  step with `verify-vsix`, the `--force` install and reload, and the install
  guide.

### Fixed

- **The Privacy section now states every file the extension writes.** It said
  the extension never creates a `.ccbak` and that diagnostics never reach
  disk, but `claudeUiTweaks.workbenchLayout` keeps
  `workbench.desktop.main.css.ccbak` and `product.json.ccbak` beside the two
  files it edits (written only when the live file changed since the last
  copy, never read back), and the guard snippet logs its one window-start
  restore to `os.tmpdir()/claude-ui-tweaks-selfheal.log`. The `.ccbak`
  sentence now says the Claude Code bundle's backup — the other patching
  extension's file — is the one never touched.
- **The restore command's description matches what it restores**: the patched
  webview, the official host's `extension.js`, and the workbench stylesheet
  with its checksum, not the webview alone.

## [0.9.4] - 2026-12-15

### Changed

- **The README image is linked relatively, so it renders in a private
  repository too.** The absolute `raw.githubusercontent.com` URL answered 404
  to anyone without a session while the repository stayed private. `vsce`'s
  `--baseImagesUrl` rewrites the relative path back to a raw URL inside the
  packaged README.

## [0.9.3] - 2026-12-13

### Changed

- The minimum VS Code version is now **1.140**: `engines.vscode` is
  `^1.140.0` and `@types/vscode` is pinned to `~1.140.0`, so the API
  surface compiles against the oldest supported editor instead of drifting
  ahead of it.

## [0.9.2] - 2026-12-09

### Changed

- **Session titles are a notch smaller again.** In the new look the host
  renders group names ("Today", "Yesterday", custom groups) at the panel's
  own size; session titles now drop to `calc(1em - 1px)` so they read
  clearly below that header. The 0.9.1 header lift is reverted (headers are
  back at `1em`), and the Timeline date labels (1.08em) stay above both.

### Fixed

- **Reverted the primary side bar change from 0.9.1.** 0.9.1 blanked the
  floating-card stroke on `.part.sidebar` too and removed the "detach the
  primary panel as its own card" block. The blanked stroke plus the lost
  seam rendered as a dark outline around the whole primary panel instead of
  removing one. The workbench block is restored verbatim to the
  0.8.3–0.9.0 version, which kept the primary panel's own card border and
  seam and only blanked the secondary bar. The new-look toolbar changes
  from 0.9.1 are kept.

## [0.9.1] - 2026-12-09

### Changed

- **The new-look toolbar keeps only the controls the new look keeps.** The
  new look drops the host's Active-only toggle (its status filter renders
  "Active · N" inside the Tabs row control) and its "New group" text
  button. The toolbar therefore no longer adds mirrors for either — it
  carries just the mode switch, Search and Filter, matching the host's own
  control set. In Group mode the host's own New group control is used.

- **Title and section-header hierarchy is explicit.** Section headers
  (`Today`, `Yesterday`, custom group names) render one size up
  (`calc(1em + 2px)`) and session titles one size up (`calc(1em + 1px)`),
  so titles are bigger than before but always smaller than the header that
  groups them. Row boxes grow (`height:max(26px, 1em + 12px)`) and group
  sections get a 3px gap so the larger type has room.

### Fixed

- **The floating-card stroke is gone from the side bars, not just the
  secondary one.** VS Code 1.143 paints the island stroke from
  `surface.border`, whose built-in default is a lit foreground blend no
  theme token can override — and that stroke rings the primary side bar as
  well. The workbench block now blanks the card stroke on **both**
  `.part.sidebar` and `.part.auxiliarybar` (edge, border, seam and stroke
  variables plus `border-color`/`box-shadow`/compact gradients), and the
  primary side bar's old "detach as its own rounded card" rule is removed
  — it re-laid-out the panel rather than only dimming a line.

## [0.9.0] - 2026-12-09

### Changed

- **The new-look toolbar is the panel's one control row.** In the new look
  the host's own search row (status filter, active-only, search toggle) is
  now parked offscreen the same way the old look did it, and the mode
  toolbar mirrors those controls beside Group/Timeline: search and filter
  sit on the same line as the mode switch. The row's hairline divider and
  padding are removed while the search box is closed, so no divider sits
  under the toolbar; opening search brings the host's row back.

- Group-mode and Timeline placeholder dots are drawn in the new look again,
  in the host's own dot column (`--dot`, `--mark`), dashed and subdued as
  before, so rows without a status dot no longer start at a different
  edge. The old look keeps its existing dot rules.

- Session titles are rendered two size steps above the panel text
  (`calc(1em + 2px)`), so a row's subject reads before its metadata.

### Fixed

- **The secondary panel's floating-card border stays gone.** The
  workbench block that blanks the secondary (auxiliary) island's stroke
  now also sets `border-color:transparent` and `box-shadow:none` on the
  part, and removes the compact density's painted background gradients on
  it. A VS Code build that paints the card stroke from a variable the
  block did not list therefore cannot bring the border back on the
  secondary panel. Run **UI Tweaks: Check and Repair Workbench Styles**,
  then quit and reopen VS Code.

## [0.8.9] - 2026-12-09

### Fixed

- **The new look's search, filter and row alignment are back.** The
  old-look gate added in 0.8.8 was written as a descendant selector —
  `body[data-stw] :not([data-look="new"]) …`. On paper that reads "inside
  the body, but not the new look"; in practice the look attribute lives on
  `<body>` itself, so every intermediate element (`#root`, the view) lacked
  it and satisfied the `:not()`. Every "old look only" rule therefore still
  applied in the new look:
  - the host's action row (filter, active-only, search toggle) stayed
    parked offscreen, so **search and filter were missing**;
  - the Group/Timeline placeholder dot kept stacking its 16 px lead-in on
    top of the host's own dot column, so **session titles sat 16 px right
    of the rows beside them**.
  The gate is now a compound on the body itself
  (`body[data-stw]:not([data-look="new"])`), and the Timeline rules use a
  compound `:is(body[data-stw-mode="timeline"]:not([data-look="new"]), …)`.

- **Timeline rows line up in the new look.** The new look indents rows
  inside a group section or `[data-folder]` box by `calc(var(--mark) +
  24 px)` and plain rows by `+ 16 px`, so the group hierarchy reads under
  its header. Timeline hides those headers, and the deeper step then just
  pushed grouped rows 8 px off the ungrouped ones. While Timeline is on,
  both row kinds are brought back to the plain row column; Group keeps the
  host's hierarchy.

- The new-look fixtures no longer rely on a `headerRow_` existing: the
  suite now covers the no-header attachment, the compound look gate and
  the Timeline indent equalizer.

## [0.8.8] - 2026-12-09

### Fixed

- **The session list works in the new look again.** With
  `claudeCode.newLook` on, the host renders none of the chrome this
  extension hung off: no `headerRow_`, no "Session manager" section header,
  no `sectionLabel_` rows, and an Account & usage footer element the host
  already pins itself. The toolbar (Group/Timeline) was therefore never
  built, the "Session manager" header was never hidden, and the old pinned
  bar markup competed with the host's own footer ordering.
  - The strip now attaches to the sessions body when there is no header
    row, so Group/Timeline and the mode switch still appear.
  - Every rule that hides a host control (search toggle, action row, the
    "New group" text button) and the Group-mode placeholder dot is
    old-look-only. In the new look the host's search, filter and
    active-only controls stay visible and are no longer duplicated.
  - `annotatePanel` does not run in the new look: the host's own footer
    (`footer_cdttTw`) keeps owning the bottom of the panel.
  - The Timeline-only "cancel the orphaned group indent" rule no longer
    applies in the new look, whose per-wrapper dot column is deliberate.

- The timeline suite no longer hard-codes three date buckets: its fixture
  ages can legitimately merge Today into Yesterday when a run crosses local
  midnight.

## [0.8.7] - 2026-12-08

### Fixed

- **Disabling the extension now restores the interface.** VS Code's Disable
  button never calls an extension's `deactivate()`, so the webview segment,
  the New-session host snippet and the workbench stylesheet all outlived the
  extension that owned them. A guard block appended to the official host
  bundle (`/*cc-stw-guard*/` … `/*cc-stw-guard-end*/`) now checks once per
  window start whether this extension is still enabled; when it is gone it
  cuts all three segments by their own markers and recomputes the workbench
  stylesheet checksum, then offers a reload. Uninstall is covered the same
  way. The guard is written as a real function and embedded through
  `toString()`, so the type checker validates the text that ends up in the
  host file.

Host snippet generation is `v5`.

## [0.8.6] - 2026-12-08

### Fixed

- The date label in Timeline kept its standard 8px edge. 0.8.5 moved it to
  24px on the belief that a section label should align with the session
  titles; that put "Today" and the bucket dates out of step with the host's
  own group headers. The label is a heading for the rows, not a row title,
  and stays at 8px. The row-indent cancellation from 0.8.5 is unchanged.

## [0.8.5] - 2026-12-08

### Fixed

- Timeline pushed the whole session column 28px to the right. The host
  indents a row only when a group header precedes it
  (`.groupHeader~.sessionItem`), so its title lines up under the group's
  name. Timeline hides those headers but leaves them in the DOM, so the
  sibling rule kept applying: every grouped row sat 28px in from the list
  edge with nothing at its left, while rows inside a `[data-folder]` box
  (which has no header sibling) kept the plain 8px edge. That orphaned
  indent is now cancelled in Timeline, and the date label starts at the
  title column (8px row edge + 8px status light + 8px gap) instead of
  hanging further left.

## [0.8.4] - 2026-12-08

### Fixed

- Timeline's date labels hung left of the list. The label box started at the
  row's outer 8px edge, while every session title starts at the row's 28px
  content indent (the status-light column), so "Today" and the dates read as
  a column of their own beside the rows instead of headings over them. The
  label now starts at 28px, the same edge as the titles below it.

## [0.8.3] - 2026-12-06

### Fixed

- Timeline stopped merging the panel's groups. Claude Code 2.1.337 wraps each
  user group in its own element (`div.groupSection_`, and a `[data-folder]`
  box around ungrouped and archived rows), where earlier builds only repeated
  the group's header and every row was a direct child of the list. CSS
  `order` sorts inside one parent only, so a session was ordered correctly
  against its own group's sessions but whole groups stayed stacked in their
  own order: a month-old session that happened to be the newest row of the
  first group sat at the very top, and no date label appeared above it. In
  Timeline the group wrappers are now taken out of the layout with
  `display:contents`, so every session joins one global date order; Group
  gives the wrappers their box back.
- Collapsed sections were not expanded in the newer look, which stopped
  writing `title="Expand …"` on group headers. The rescue now also reads
  `aria-expanded="false"`, and remembers the section by its position in the
  list so it can be folded again on the way back to Group.

## [0.8.2] - 2026-11-14

### Fixed

- The cap closed the tab of a session that was still generating, while the
  conversation waited for the model's first output. During that wait the
  transcript's last entry is the user's own prompt — or a tool result — and
  the open-turn check read any trailing user entry as "the turn is over", so
  only the 45-second write window kept a running session safe. A trailing
  user entry now leaves the turn open, bounded by the same ten-minute age
  limit as an unfinished assistant turn; the one user entry that still ends
  a turn is the CLI's own interrupt marker,
  `[Request interrupted by user…]`.

## [0.8.1] - 2026-11-04

### Added

- The New session snippet leaves one diagnostic line per New-session-shaped
  open in `os.tmpdir()/claude-ui-tweaks-host.log` — the argument shape it saw
  and the panel titles it had to choose from. A snippet that silently does
  nothing looks exactly like one that was never applied; the log names which
  of the two happened.

### Fixed

- The first New session after a window reload created a second blank tab.
  Restored tabs are only deserialized when first shown, so the host's panel
  registry was still empty and the snippet had no candidate to reveal. The
  snippet now falls back to the tab API itself: a restored tab still carrying
  the placeholder title is brought to the front with the editor's own
  commands, which deserializes it on demand. Host snippet generation v4.
- The host snippet intercepted panel opens that already carry the
  conversation's first prompt. Claude Chat Kit's template-tab handoff spawns
  its fresh conversation with `primaryEditor.open(void 0, prompt)` — no
  session id, which is exactly the shape the snippet reused — so the handoff
  revealed the template instead of starting a conversation, and no new session
  could be created from it. A prompt-carrying open is now never intercepted
  (`arguments[1]` must be empty); the official fork and rewind flows keep the
  same protection. Host snippet generation v2; it is re-applied on the next
  activation, which prompts for a reload.

### Removed

- The tab-API fallback for builds the host snippet cannot patch. A
  conversation opened with a first prompt looks exactly like a New session tab
  until its transcript is written — same placeholder title, no transcript
  claiming it — so the fallback closed such a tab seconds after it opened and
  killed the conversation (observed with the template-tab handoff: the new tab
  appeared, then was force-closed). No wait can separate those two opens, so
  the host snippet is now the only mechanism: on a build it cannot patch, the
  tweak is skipped and New session behaves as shipped.
  `claudeUiTweaks.reuseEmptySession` gates the snippet; a reload applies it.

## [0.8.0] - 2026-11-03

### Added

- New session no longer creates the duplicate tab at all. A marked snippet is
  spliced into the official extension's `extension.js`: when the host's panel
  factory is asked for a new conversation (no session id) and an empty
  conversation panel is already open — the placeholder `Claude Code` title,
  which is replaced from the transcript once the session has one — that panel
  is revealed instead of a second one being created. **Open in New Window**
  keeps its own path. The block is insert-only and marker-delimited
  (`/*cc-stw-host-start*/` … `/*cc-stw-host-end*/`), the whole file is
  re-parsed before it is written, and a build whose anchor moved or repeated
  is skipped rather than guessed at. **Claude Chat Kit**'s host patch in the
  same file is untouched: both sides splice their own markers only. A reload
  is required.

### Changed

- `claudeUiTweaks.reuseEmptySession` now needs a reload after it is changed,
  because the decision moved into the host bundle. The public tab API keeps
  providing the same behaviour as a fallback for a build the snippet cannot
  patch: there the duplicate tab is still created and closed on the activation
  event, a frame or two later.

## [0.7.2] - 2026-11-03

### Changed

- The duplicate empty conversation tab is closed as soon as VS Code reports it
  as the shown tab — the activation is its own tab event, normally the very
  next one — instead of after a fixed 250 ms wait and a poll. A New session
  click now opens and closes the tab within a frame or two instead of leaving
  it visible for a moment. The transcript scan that confirms the tab is empty
  only runs when another placeholder-named tab is actually open.

## [0.7.1] - 2026-11-03

### Fixed

- New session never reused an open empty conversation tab. The watcher only
  acted on a tab the host had shown, but a tab's `isActive` is still `false`
  in the tab `opened` event — VS Code reports the activation as its own
  follow-up event — so every click was rejected. The check now runs after the
  settle delay, when the activation has landed, and a skipped reuse says why
  in the output channel (`empty conversation tab opened (…)`, then either the
  reuse line or the reason it was left alone).

## [0.7.0] - 2026-11-03

### Added

- New session reuses an empty conversation tab. **New session** always opened
  another tab — the official host has no "bring the empty one forward" path —
  so a few clicks left a stack of identical empty conversations. With
  `claudeUiTweaks.reuseEmptySession` (default `true`), an empty conversation
  tab that has just opened is closed again when one is already open, and the
  existing tab is activated instead. The trigger is the tab, not the button,
  because the button lives inside the official panel: any action that creates
  an empty conversation tab (**New session**, **Open in New Tab**) is covered.
  An empty tab is recognised by the host's placeholder title `Claude Code` on
  a tab with no transcript in this workspace, so a session actually titled
  "Claude Code" or one of another project is never reused. The new tab is left
  alone when it opens in the background, when several tabs appear at once, and
  when it is the only tab of its editor group. Runtime only, like the cap: no
  patch, applies without a reload.

## [0.6.0] - 2026-10-31

### Added

- Separate panel backgrounds. The session-list panel is painted with the
  theme's `panel.background` instead of `sideBar.background`, while the
  conversation panel keeps `sideBar.background`, so a colour theme can give
  the two Claude side panels different surfaces — changing
  `sideBar.background` now recolours only the conversation panel and leaves
  the session list alone. Both panels used to share one surface: the webview
  paints itself with its own `--app-primary-background` custom property,
  defined as `sideBar.background` on every page, and VS Code has no
  secondary-side-bar colour id a theme could target instead. The patch now
  tags every page with which panel it hosts — keyed on the host's own
  `IS_SESSION_LIST_ONLY` flag, the one marker the chat page cannot fake, its
  DOM containing session-list nodes — and remaps that single custom property
  on the session-list page only. Everything painting with the property
  follows together (the list, dialogs and overlays, the pinned Account &
  usage bar); no `--vscode-*` variable is modified. New setting
  `claudeUiTweaks.separatePanelBackgrounds` (default `true`); a reload is
  required after changing it.

## [0.5.3] - 2026-10-31

### Fixed

- The repair command's "workbench borders are off" message named the retired
  `claudeUiTweaks.workbenchBorders` setting. It now names
  `claudeUiTweaks.workbenchLayout`, the setting the command actually reads.

## [0.5.2] - 2026-10-31

### Fixed

- The cap counts only session tabs that map to a real conversation of this window's workspace. An empty session still shows the placeholder title "Claude Code" and has no transcript — it does not appear in the session manager list either — so counting it made the cap act on a number the user could not see (five counted while four sessions were listed). Such tabs are now skipped, and the same join scopes the cap to this project: another project's conversation has no transcript under this window's folders, so its tab is neither counted nor closed. The pass line reports both numbers (`N session tab(s) count, M open`), and the skipped labels are logged once.

## [0.5.1] - 2026-10-31

### Fixed

- The pass log no longer repeats while the count is unchanged within the cap, and the "a hot transcript matches no open tab" deferral only runs when the count is actually over the cap. It used to defer — and re-check every 8 seconds, forever — even with fewer tabs than the cap allowed, which buried the lines that mattered under a pass every few seconds.

## [0.5.0] - 2026-10-31

### Added

- **UI Tweaks: Open Session Tabs…** (`claudeUiTweaks.listSessionTabs`) lists every open session tab with the same verdict the cap uses — in use, running, unidentified, pinned, preview, unsaved, only tab in its group, or idle — and lets you close a selection. Useful when the tab bar is hidden (`workbench.editor.showTabs: "none"`) or modal editors are on, where the tabs the cap counts cannot be seen: a cap that looks like it closes a tab at random is usually counting sessions that are open but out of sight. Idle tabs are pre-selected and running or unidentified tabs are marked as never closed by the cap.

## [0.4.4] - 2026-10-31

### Changed

- Activation logs the labels of the session tabs that are already open — `session tabs open at start: "…", "…"` — so with a hidden tab bar the set the cap will count is visible without waiting for a pass.

## [0.4.3] - 2026-10-31

### Changed

- The per-pass log line names the open session tabs when the cap is exceeded — `cap pass: 6 session tab(s) open, cap 5 — "…", "…"` — so with a hidden tab bar (modal editors, `workbench.editor.showTabs: "none"`) the tabs being counted are identifiable.

## [0.4.2] - 2026-10-31

### Changed

- Every pass logs the count it works with — `cap pass: N session tab(s) open, cap M` — so a cap that is not taking effect can be read off the output channel instead of inferred from which tabs disappear.

## [0.4.1] - 2026-10-31

### Fixed

- Closing one session tab no longer closes others. Closing a tab makes VS Code activate the neighbour, and that activation used to trigger the cap, so a manual close could cascade into closing several more — including a session that was mid-turn. An activation within 1.5 seconds of a close is now ignored; opening a session tab and bringing one forward still trigger the pass.
- A session whose last turn is unfinished is protected even while its transcript is quiet: the transcript's own `stop_reason` is read from the tail, so a long tool call that writes nothing for minutes is not mistaken for an idle session (unfinished turns age out after ten minutes, so an interrupted or abandoned turn cannot protect a tab forever).
- A tab whose title matches no transcript of this workspace is treated as unknown and never closed, instead of being treated as idle. Combined with the existing deferral when a hot transcript matches no open tab, the cap now errs entirely on the side of keeping a tab.

## [0.4.0] - 2026-10-30

### Added

- The panel's **Account & usage** section becomes a bar pinned to the bottom of the session panel. Clicking it expands the usage details upward as a floating overlay above the bar — the session list never reflows, and the overlay never scrolls away with the list — and clicking again folds it back; **View details** still opens the full dialog. The bar is the host's own section header row, reordered with CSS `order` and held on the panel floor with `position:sticky`; the overlay is a viewport-fixed box, so nothing is inserted into or moved inside the host's React tree.
- The **SESSION MANAGER** section title above the session list is hidden. Because the hidden header owns the list's only collapse toggle, a session list the host has collapsed is expanded once through that same toggle, so hiding the header can never make the list unreachable.
- Both changes engage independently, each on its own landmark: the header hiding applies as soon as the panel renders, and the bar appears when the usage section does — right after a reload the host renders no usage section until the account data resolves, so a contract requiring both left everything unapplied until the first interaction. All landmarks are the section labels' visible text and degrade to the untouched panel when the host changes them.

## [0.3.4] - 2026-10-30

### Fixed

- The title join never matched a tab whose title the host had truncated: tab titles are cut at roughly twenty characters with an appended ellipsis (`C-7 变更卡片残留 through think…`), and the ellipsis breaks every prefix test exactly where the truncation happened. A mid-turn session with a truncated title therefore looked quiet and was closed. Labels and titles are now normalized (trailing `…`/`...` stripped) before the prefix match; verified against the real store that every truncated label from the incident now matches exactly its own transcript.
- Safety net under the join: a transcript that is being written right now but matches no open tab (a brand-new conversation mid-first-turn still shows its placeholder title) defers the whole pass instead of being treated as quiet, and closes stay deferred until it is identified or goes quiet. The output channel marks closes whose title matched no transcript with `[title unmatched]`.

## [0.3.3] - 2026-10-30

### Fixed

- The running-session protection is per session again. 0.3.2 deferred the whole pass whenever any transcript of the project had been written recently — which is always true while the user is talking to a session of that project, freezing the cap indefinitely. The cap now joins each tab's label to its own transcript (title chain: custom title, ai title, summary, last prompt, first user prompt; whole-file scan, cached by mtime+size) and marks only that tab busy, so a turn running in the background is spared while quiet sessions around it are closed normally.

## [0.3.2] - 2026-10-30

### Fixed

- A session that is still generating is never closed. The LRU could not see that a backgrounded tab was mid-turn and closed it when another session was opened; the tab API has no "running" signal, but a live conversation keeps appending to its transcript, so the cap now defers whenever this workspace's newest transcript write is under 45 seconds old (read-only mtime stat under `~/.claude/projects`), re-checks per tab during a pass, and retries on its own every 8 seconds while over the cap until the project goes quiet.

## [0.3.1] - 2026-10-30

### Fixed

- The session-tab cap counts every session tab of the window again. The 0.3.0 transcript-title attribution misclassified the common case: a brand-new session has no transcript yet, so its tab shows the placeholder title and matched nothing, and was counted as "another project" and never closed. The window is already the project boundary — the official session list queries sessions by the window's workspace folder, so a window's session tabs are that project's — and the tab API is per window anyway, so attribution added nothing but failure. (Transcript titles were also an unsafe join: the host mirrors titles into stub files of other candidate project dirs, so one title can live in two projects.)
- The output channel no longer reports "over cap" when the count is exactly at the cap.
- Removed the `~/.claude/projects` reads that 0.3.0 introduced; the extension no longer reads anything outside its own folder, the official extension's bundle, and VS Code's own stylesheet.

## [0.3.0] - 2026-10-30

### Added

- The session-tab cap is per project. The sidebar's list can open a session of any project into this window, and the tab API offers no per-tab project field, so a tab is attributed by joining its label against the titles of the local transcripts under this window's workspace folders (`~/.claude/projects/<escaped-cwd>/…`, read-only; the same title chain the official host resolves: custom title, ai title, summary, last prompt, first user message). Only attributed tabs count toward the cap and only they are closed; sessions of other projects and tabs that cannot be attributed are left alone. Worktree sessions of a workspace folder (`<folder>/.claude/worktrees/…`) count as that folder's project.

## [0.2.2] - 2026-10-30

### Fixed

- The session-tab cap never matched any session: the tab API reports webview tabs by the main process's handle (`mainThreadWebview-claudeVSCodePanel`), not the bare view type the panel is created with (`claudeVSCodePanel`), so the watcher counted zero session tabs no matter how many were open. Both spellings are accepted now, and the compatibility command and the activation log report the view types actually seen, so a future format change names itself instead of failing silently.

## [0.2.1] - 2026-10-30

### Fixed

- The session-tab cap now also enforces when a session tab is brought to the front, not only when a new one is created. Opening a session from the session list usually re-reveals its existing tab — a `changed` event, not an `opened` one — so a pile of already-open sessions grew past the cap without ever triggering a close. Tabs restored when the window loads are still left alone until you touch one.
- The watcher logs the webview view types it sees on registration, and logs when a pass finds every tab protected (naming the reasons) or a close is refused, so a quiet cap is diagnosable from the output channel.

## [0.2.0] - 2026-10-30

### Added

- Open-session-tab cap: `claudeUiTweaks.maxOpenSessionTabs` (default 3, `0` off). When more session tabs are open than the cap allows, the least recently active ones are closed until the count fits. This half of the extension uses the public tab API only — it recognises session tabs by the official conversation panel's webview view type (`claudeVSCodePanel`) and patches nothing. Tabs in use are never closed: the active tab of any editor group, pinned, preview and dirty tabs, and a tab alone in its group (closing it would close the group). Other editors do not count. Enforcing starts on the next session tab opened, so tabs already open when the window loads are left alone. Applies without a reload.

### Changed

- Renamed `claudeUiTweaks.workbenchBorders` to `claudeUiTweaks.workbenchLayout`. An existing value is carried over once on activation and the old key removed; it now covers the whole workbench layout, not only borders.
- Enabling `claudeUiTweaks.workbenchLayout` pins the primary side bar to the right and the secondary side bar to the left. Disabling leaves both positions untouched.
- The bottom panel now reads as the editor's surface instead of the darker `panel.background`: the card, the view and section headers inside it, and the embedded editor surfaces (debug console, output, terminal instance list) follow `editor.background`, and the card border uses the same inset seam recipe as the editor island, with dark and light strengths. The compact layout's panel top border follows the seam too.
- Workbench-apply prompts now ask to quit and reopen VS Code instead of offering a window reload. A reload re-reads the stylesheet but still validates it against the checksum the main process read at launch, so it reports a corrupt installation until the app itself restarts.

## [0.1.0] - 2026-10-24

Initial public release.

### Added

- Full-width **Search** button under **New session** in the Claude Code session manager panel, replacing the small search icon. Clicking it delegates to the panel's own search toggle and real input.
- **Group / Timeline** segmented control above the session list, with the panel's filter and active-only buttons beside it (and new-group in Group mode).
- Timeline mode that merges all sessions into one newest-first timeline grouped by calendar date: Today, Yesterday, 3 days ago, Last week, This month, Last month, Older. Collapsed host sections are expanded in Timeline and re-collapsed when returning to Group.
- Hollow dashed placeholder dot in session rows without a status light, so every session title starts at the same left edge. Real status lights are untouched.
- Settings `claudeUiTweaks.enabled`, `searchButton`, `modeSwitcher`, `defaultMode`, and `inactiveIndicator`, all applied on change with a reload prompt.
- Commands **UI Tweaks: Re-apply After an Official Extension Update** and **UI Tweaks: Disable and Restore Everything**.
- Append-only, marker-based patch (`/*cc-session-tweaks-start*/` … `/*cc-session-tweaks-end*/`) of each installed `anthropic.claude-code` webview bundle. Removal is a single tail splice, so other patchers such as Claude Chat Kit are unaffected.
- **Session Tweaks** output channel with per-bundle patch and skip diagnostics.

### Notes

- Requires the official `anthropic.claude-code` extension; it is declared as an extension dependency.
- Local only: no network access, no telemetry, and no data leaves the machine.
- The `claudeUiTweaks.customizeButton` and `customizeCommand` settings are declared in the schema but are not wired to any behavior in this release.
