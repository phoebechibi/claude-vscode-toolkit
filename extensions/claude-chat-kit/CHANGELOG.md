# Changelog

All notable changes to the Claude Chat Kit extension are documented in this
file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.13.53] - 2027-01-01

### Fixed

- **Thinking-only folds and prose rows now carry a gutter glyph.** The new
  look's "Thought for 1s" row is a focus fold whose fold holds no tool call,
  so the counted sentence and the sentence-family table both skipped it and
  the gutter stayed bare; it now gets the brain glyph the thinking block row
  already carries, while keeping the host's own label. Assistant messages
  that are only text — the narration lines between tool calls, and plain
  replies in the classic look — also had no tool name, thinking toggle or
  fold to classify them and stayed mark-less; they now get a speech-bubble
  glyph. The new look's full-width reply rows (`data-says`) have no gutter
  of their own and stay bare.

Patch generation is `gen106`; host case `v14`.

## [0.13.52] - 2027-01-01

### Fixed

- **Opening a Bash row now opens the host's own command fold too.** New-look
  builds fold a Bash call behind their own "N lines, command and output"
  control and hide the record with the `hidden` attribute. chat-kit keeps a
  second fold in front of the same record, so opening the row cleared only
  ours and the record stayed hidden until the host's control was clicked as
  well. The two now move together in both directions: opening or closing a
  row clicks the host's control when its state differs, and clicking the
  host's control opens or closes the row. In-conversation find also opens a
  host-folded record before measuring a hit.

Patch generation is `gen105`; host case `v14`.

## [0.13.51] - 2026-12-16

### Changed

- **New look: the prompt is left exactly as the official build draws it.**
  Claude Code 2.1.348 turns your messages into right-hugging bubbles
  (`[data-bubble]`: 85% max width, `fit-content`, `margin-left:auto`, with
  selected code, terminal output and browser tabs as chips inside). chat-kit
  used to force the new-look prompt back to full width, which overrode that
  bubble and left it flush left. That width override is gone, along with the
  `position:static` override on the sender line. The only new-look prompt rule
  that remains is the one this extension exists for: the row leaves the
  official `position:sticky` header (and its gradient cap), `top:auto`
  neutralises the pin offset, and the pinned one-line clone is hidden — so the
  prompt scrolls with the conversation instead of floating pinned over the
  reply.

Patch generation is `gen104`; host case `v14`.

## [0.13.50] - 2026-12-15

### Fixed

- **New look: a long prompt no longer paints over the reply above it.** A
  prompt tall enough to fold carries `[data-folds][data-tall]`, and the host
  then sets `top: calc(var(--pinned-height) + 20px - var(--header-height))` —
  a large negative offset written for the row's official `position: sticky`
  header. chat-kit takes the row out of sticky so the prompt scrolls with the
  conversation, but left that offset in place, so it became a real upward
  shift: on a 150px-tall prompt the row computed `top: -75px` and its own
  text covered the last lines of the assistant reply before it. The row now
  pins `top: auto !important`, which beats the host's tie on specificity even
  where a later sheet loads after ours. Measured against the real 2.1.346
  `index.css` and `newLook.css`, not a stub.

Patch generation is `gen103`; host case `v14`.

## [0.13.48] - 2026-12-15

### Changed

- **The plugin manifest describes how the card is actually delivered.** Its
  `description` — the line `/plugin` shows — still said the model was asked to
  echo a fenced block, which stopped being the main path when the hook began
  writing the payload beside its state for the page to fetch; the fence is now
  only the fallback for a page that cannot fetch. It also gains the `homepage`
  the manifest reference asks for. Plugin 1.1.4.
- The Development section lists every bundle `npm run compile` writes —
  `media/ledger-panel.js` was missing — and the trajectory docs name the tool
  chip that jumps from a reply's Preview tab to the call.

## [0.13.47] - 2026-12-15

### Changed

- **README images are linked relatively, so they render in a private
  repository too.** The absolute `raw.githubusercontent.com` URLs answered 404
  to anyone without a session while the repository stayed private. `vsce`'s
  `--baseImagesUrl` rewrites the relative paths back to raw URLs inside the
  packaged README. The capture also loses its window title, which named the
  demo folder the screenshots were taken in.

## [0.13.46] - 2026-12-14

### Fixed

- **New look: a working group's glyph sits on the rail again.** A fold row
  that did work carries `[role][data-words]`, and the host sizes its svg
  with `margin-inline-start: calc(-1px - var(--app-icon-small))` (-13px) at
  specificity (0,4,1) — higher than our gutter rule, so the glyph landed at
  centre 13.5px against a line at 6px. The live geometry probe measured
  this in the real view after the stub page (which lacked `data-words`)
  reported a clean alignment. A booster repeating the host's own condition
  restores `margin: 0 7px 0 -20px`; verified against the real newLook.css:
  both rows now centre at 6.5px on the 6px rail.

Patch generation is `gen102`; host case `v14`.

## [0.13.45] - 2026-12-14

### Added

- **Diagnostic:** the page now reports the live horizontal geometry of the
  first marks it paints (row padding, `--dot-shift`, the glyph box, the
  `::after` line) to the extension log, so a rail-alignment problem can be
  settled from the real view instead of a stub.

Patch generation is `gen101`; host case `v14`.

## [0.13.44] - 2026-12-14

### Fixed

- **New look: the connector line runs through the gutter glyph.** Fold rows
  kept the old look's solid line at 12px while the glyph sits in the step
  module's 6px dot column, and a nested group's 16px `--dot-shift` moved the
  glyph while the line stayed put (measured: glyph centre 6.5 and 22.5
  against a line at 12). The new-look rail now follows
  `6px + var(--dot-shift)`, the same column as the mark.

Patch generation is `gen100`; host case `v14`.

## [0.13.43] - 2026-12-13

### Changed

- **The dated history no longer names the reference implementation either.**
  The entries for 0.11.71, 0.11.81 and 0.11.84 described the minimap, the
  ledger and the fold summary as derived from another project. They now record
  what the features do, which is what those entries are for.

## [0.13.42] - 2026-12-13

### Changed

- **Code comments no longer name the reference implementation.** Several
  comments said a rail, a minimap or a summary was `ported from` another
  project's view. The panel is a from-scratch implementation sharing no code,
  and the comments contradicted that; they now describe the design on its own
  terms. Two of them shipped inside the VSIX.

## [0.13.41] - 2026-12-13

### Fixed

- **The run-summary test no longer fails on a slow CI runner.** It polled the
  card feed and waited exactly one macrotask, but the fetch resolves on a
  promise chain that can still be pending there; the assertion then read the
  state from before the fetch and the suite failed intermittently. The test now
  waits for the effect (the held segments, the mounted card) with a deadline.

## [0.13.40] - 2026-12-13

### Changed

- The minimum VS Code version is now **1.140**: `engines.vscode` is
  `^1.140.0` and `@types/vscode` is pinned to `~1.140.0`, so the API
  surface compiles against the oldest supported editor instead of drifting
  ahead of it.

## [0.13.39] - 2026-12-13

### Fixed

- **The chat no longer falls into "Something went wrong" after a fold row
  re-rendered.** The fold sentence was written with `label.textContent = …`,
  which detaches every child the host rendered. The new look composes that
  label from the run itself — a text node per part, an `<i>` for the line
  counts and one per outcome — and React deletes each of those by reference
  on its next render. The first node it reached was already detached, so the
  render threw `Failed to execute 'removeChild' on 'Node': The node to be
  removed is not a child of this node` and the panel-level error boundary
  replaced the whole conversation. The sentence now goes into React's own
  text nodes, which stay parented; element children are emptied, never
  removed.

- **Syntax highlighting no longer replaces the host's code.** The colouriser
  swapped each block's `innerHTML` for highlight.js markup. Every `<code>` on
  the page is React's, so that stranded the node React held and its next
  deletion threw the same `removeChild` error. Colours are now painted as
  CSS Custom Highlight API ranges over the host's existing text — the DOM is
  left exactly as React rendered it, and a block that re-renders simply
  gains its ranges again on the next pass.

Both paths are covered by the suites: the marks suite renders a new-look
fold label and then deletes every node React would; the code-fold suite
checks that a block's DOM is untouched while its keywords arrive as ranges.

Patch generation is `gen99`; host case `v14`.

## [0.13.38] - 2026-12-12

### Added

- **Skill and MCP calls get a gutter glyph.** Their rows print the skill or
  server name, not the tool name, so the text check found no family. The raw
  tool name is now read from the row's React props (`Skill`,
  `mcp__server__tool`): skills take the package glyph, MCP calls a plug.
  Fold sentences also learn "used N skills" and "called N tools".

### Fixed

- **Host 2.1.341+ anchors.** The template kick anchor now accepts the
  `noteBoxFilled()` call 2.1.341 inserted between filling and clearing the
  composer, and the thinking-label anchor's body span is wide enough for
  2.1.345-346. The anchor and re-minification suites pass on every installed
  build (2.1.339-2.1.346).

Patch generation is `gen98`; host case `v14`.

## [0.13.37] - 2026-12-11

### Changed

- **Tool rows no longer add their own grey summary.** The host already prints
  a description next to every tool name; our preview duplicated it from the
  record body. The preview is removed and the collapsed row shows exactly the
  official summary, still folded by default.

- **The duration moved to the end of the row,** where the preview used to
  be. The official name + description read untouched, and a single-line flex
  rule (now keyed on the duration itself) keeps the time from wrapping.

Patch generation is `gen97`; host case `v14`.

## [0.13.36] - 2026-12-11

### Fixed

- **New look: hovering a group no longer blanks its glyph.** The hover
  swap hid the family glyph so the host chevron could take the slot, but that
  chevron never painted in the new look — the gutter went empty under the
  pointer. The new-look fold row now keeps its mark on hover and focus.

Patch generation is `gen96`; host case `v14`.

## [0.13.35] - 2026-12-11

### Fixed

- **New look: the group glyph is drawn in flow again.** The absolute dot-slot
  variant from 0.13.34 lost the icon on restored group rows in the real view —
  the same paint-containment failure as before. The fold-row glyph is back to
  an in-flow block (order/flex/margins), identical in both looks, so the row
  lays it out itself and it cannot be clipped away. The row keeps the host pad
  `20px + --dot-shift` so nested groups still indent by 16px.

- **New look: the prompt is full width again.** A right-hugging bubble could
  not be laid out reliably: the document text is a shrink-wrapped block span
  where `fit-content` resolves to min-content (one CJK character per line).
  The official full-width prompt is restored, and the row still leaves the
  sticky header and hides the pinned one-line clone.

Patch generation is `gen95`; host case `v14`.

## [0.13.34] - 2026-12-11

### Fixed

- **New look: no more glyph sitting on the Bash label.** The glyph and hover
  arrow for a row inside an open group were shifted by a hard-coded 16px; the
  new look only indents rows whose module opts in (`--dot-shift`, 0 elsewhere),
  so on tool rows the icon and arrow landed on top of the row's own text. Both
  now follow the host's `--dot-shift`.

- **New look: the step row owns the gutter again.** The new-look step rows
  moved to a class family with no `position:relative`; the absolute glyph and
  the measured line offset were resolving against the messages column. The row
  is the containing block again.

- **New look: fold-row glyph lands in the gutter.** The fold rows are plain
  blocks in this look, so the old flex-flow margin trick dragged the glyph onto
  the label. They take the same absolute dot slot as every other row; the old
  look keeps its in-flow glyph.

- **New look: a short prompt hugs its text instead of stacking characters.**
  `width:fit-content` resolved to min-content inside the document's
  shrink-wrapped text span — one CJK character per line. `max-content` with the
  same 85% cap, and the row now spans the lane so the right anchor has room.

- **New look: the group rail is back.** Dropping the host's `:after` rail left
  runs of steps with no connecting line; the glyphs share that column and the
  line sits behind them.

Patch generation is `gen94`; host case `v14`.

## [0.13.33] - 2026-12-10

### Fixed

- **New look: tool calls fold again.** The record (`toolBody_`) is no longer
  always the header's next sibling — the new look's engine frame sits between
  them — so the fold pass skipped every row and `edit`/`bash` arrived
  expanded. The record is now found by class under the row and hidden as a
  descendant, wherever the frame places it.

- **New look: a fold row no longer jumps under the pointer.** The group's
  glyph is an in-flow flex child; hiding it on hover with `display:none`
  removed its 13px box and shifted the label. It now hides with `visibility`,
  which keeps the slot — the host chevron shows in the same column.

- **The turn rail's step grows again on entering a dash.** The wave is fed by
  the lane's `mousemove`; when the rail itself never receives one the pointer
  was never recorded and the bars stayed flat while the brief opened. The
  item's own `mouseenter` now sets the pointer and repaints.

- **New look: the prompt hugs its text and sits at the right edge again.**
  The official prompt document ran full width; it is now a fit-content block
  up to 85% of the row, anchored right, as the old look's bubble was.

- **New look: the prompt no longer floats pinned above the reply.** The
  official sender line is `position:sticky`; it now scrolls with the prompt
  instead, so the bubble no longer reads as hovering over the conversation.

- **The rebuilt payload actually reaches the window.** The patch generation
  stayed `gen92` across the last working set, so the patcher kept the patch
  already on disk and the new renderer was never written. `gen93` writes it
  once; the script-URI cache tag follows the package version as before.

Patch generation is `gen93`; host case `v14`.

## [0.13.32] - 2026-12-10

### Fixed

- **A collapsed tool call hides its whole record again.** Current builds wrap
  one call's input and output in a single `toolBody_` element; the fold rule
  only hid the output half (it excluded the input grid), so `edit`/`bash`
  rows arrived expanded. The rule now hides the wrapper itself, and rows stay
  closed until clicked.

- **A row opened in one session no longer comes back open in another.** The
  fold state was keyed by a 90-character preview, so two calls on the same
  file could collide and share it, and it survived the session switch
  untouched. The key is now the row's own text (320 characters), the state is
  cleared when the channel changes, and the rendered rows are re-tagged so the
  new state actually applies.

- **New look: the rail moved to the right gutter.** The new look starts its
  rows at the dot column and its prompt blocks run the full width of the
  transcript, so the lane on the left painted over the prompts. In that look
  the lane now sits on the transcript's right edge, its bars grow inward from
  the right, and the hover brief opens to the left of the lane. The old look
  keeps its left gutter.

- **New look: the duplicate back-to-bottom button is gone.** The new look
  ships its own "Jump to bottom" button above the composer; Chat Kit's pill
  now stands down in that look instead of sitting beside it. The official
  button is neither hidden nor replaced.

- **New look: the gutter glyphs follow the host's indent.** A row inside an
  open group is shifted by the host (16px extra padding and a matching dot
  translate); the marks and the hover chevrons now ride that shift, so a
  grouped Bash header no longer sits a whole gutter left of its rows, and
  hovering no longer makes the row jump.

- **New look: no ring or glow is left in the dot column.** The dot reset only
  zeroed the pseudo-element's size; the new look also paints a hollow ring
  for cut-short results and a glow under the working dot, and both survived
  around a zero-sized box. Border and shadow are reset with the size.

- **New look: the fold-row glyph's hover arrow takes the same column.** The
  host's chevron on a fold row was placed at the old lane's 6px; in the new
  look it now appears exactly where the mark was (0, and 16px further in
  inside a fold), so the icon no longer shifts under the pointer.

- **The expanded Bash record reads as one block again.** The layer had
  retemplated the old look's two-column grid and dropped the `IN`/`OUT`
  labels; the new look's wrappers lay their rows out without that grid, so
  the command and its output now keep the official layout (labels are still
  dropped and the command keeps its `$` gutter).

Patch generation is `gen92`; host case `v14`.

## [0.13.31] - 2026-12-09

### Fixed

- **The changed-files card comes back when Claude Code's new look is on.**
  The card feed never reached the page: the plugin's `enabledPlugins` flag was
  off, so the hook that records edits and writes the card payload exited
  silently, and no card was written for any turn. Re-enabling the plugin in
  `~/.claude/settings.json` restores the whole path (the extension's own
  `Chat Kit: Re-apply After an Official Extension Update` does the same when
  the plugin was not opted out in Claude's own UI). The card itself needed no
  change: the RPC bridge, the renderer and the payload format are unchanged.

- **The rail marks sit on the new look's own gutter column.** The new look
  moved each row's geometry: it pads 20px and draws the status dot at
  `left:3px` on `--dot-middle`. The marks were still placed for the old look's
  30px lane, so they sat on the wrong column; they now ride the dot's own
  centre line (and the hover chevron follows it). The old look's placement is
  untouched.

- **The new look no longer draws a stray vertical line beside the rows.** Its
  rows paint a connecting rail (an `:after` gradient, `--app-rail`, `left:6px`)
  between step rows. That rail is designed to run behind the official status
  dots; with the family marks replacing the dots it was left hanging in the
  gutter. It is now dropped in the new look only.

- **The prompt bubble layer no longer fights the new look's prompt.** The
  Chat Kit bubble rules describe the old look's chat bubble (a hugging,
  right-aligned box) and also rewrite the prompt row's sticky header. The new
  look renders the prompt as its own full-width block with a stamp and a
  sender line, built from different markup, and the old rules left it
  misshapen. The bubble layer is now gated on the body (`data-look="new"`
  turns it off), so the new look keeps the official prompt as shipped; the
  old look is unchanged.

Patch generation is `gen92`; host case `v14`.

## [0.13.30] - 2026-12-08

### Fixed

- **Disabling the extension now reverts the chat.** VS Code's Disable button
  never calls `deactivate()` — it only runs the module's teardown on a window
  shutdown — so neither the two patched Claude Code bundles nor the
  `claude-chat-kit@personal` plugin flag were ever restored, and a disabled
  extension kept altering every reply. The host patch now carries a guard that
  runs when the Claude Code extension activates: if `phoebechibi.claude-chat-kit`
  is absent from VS Code's registry, it calls the installed cleanup helper with
  `--soft`, which strips both bundle patches, flips the plugin's enabled flag
  off, withdraws the page's capability claim and drops this window's heartbeat,
  then offers a reload. Uninstalling the VSIX without restoring is covered by
  the same guard on the next window. Plugin files are kept, so re-enabling
  puts everything back. `node ~/.claude/hooks/chat-kit-cleanup.cjs --soft`
  performs the same revert by hand; without `--soft` the helper still does the
  full uninstall.

Patch generation is `gen92`; host case `v14`.

## [0.13.29] - 2026-12-08

### Fixed

- **The restored group rows' glyph no longer depends on measurement.** The
  glyph was absolutely positioned from a stored offset; whenever that offset
  was stale or the row had not been measured, the icon landed outside the
  row and paint containment hid it. On a fold row the mark is now an in-flow
  flex item (order -1, negative left margin into the gutter), so it rides
  the label's own line in every state — replay, restored history, first
  paint. The measured offset still positions the host chevron on hover.

Patch generation is `gen91`.

## [0.13.28] - 2026-12-08

### Fixed

- **The restored group row's glyph was stored off the row.** The field probe
  showed a row whose glyph was painted 30.5px from its top inside a 19.5px
  row: a transient three-line label during the restore replay was measured by
  its bounding rect centre, and the stored offset survived the reflow to one
  line, putting the glyph outside the row where its paint containment
  clipped it. A row is now measured on the text's first line only
  (`getClientRects()`), and an offset that would paint the glyph outside the
  row is rejected, leaving the row on its 5px fallback.

Patch generation is `gen90`.

## [0.13.27] - 2026-12-08

### Fixed

- **The probe now reports the rows that actually failed.** A fold row the
  scan could not name (no family) queues itself and sends its geometry and
  computed style to the host log, instead of the timer sampling arbitrary
  rows in front of the reader.

Patch generation is `gen89`.

## [0.13.26] - 2026-12-08

### Fixed

- **A field probe for the missing restored glyphs.** The real view still
  loses the fold-row glyph while a stub page with the same CSS keeps it, so
  the page now reports, for up to a minute after boot, the geometry and
  computed style of every fold row near the viewport (`view {"why":"cc_probe"…}`
  in the host log). This build changes no drawing behaviour.

Patch generation is `gen88`.

## [0.13.25] - 2026-12-08

### Fixed

- **Fold-row glyphs no longer vanish.** 0.13.24 centred an unmeasured fold
  row's glyph with a percentage top; while a row's height is still unresolved
  (content-visibility skip right after a replay) that resolved to a negative
  offset and the row's paint containment clipped the glyph completely. The
  fallback is a fixed 5px, the same offset a measurement pins on these rows.

Patch generation is `gen87`.

## [0.13.24] - 2026-12-08

### Fixed

- **The restored rows' icons sit on the text line again.** Group rows ("ran N
  commands", "edited N files") have no message top padding — their line is
  centred in the row — but an unmeasured row fell back to the message-row
  offset (padding + 4px), putting its glyph ~6px below the label. Fold rows
  now default to the row centre until a measurement pins them.
- **The "Load earlier conversation" button is a plain in-flow row again.**
  It no longer sticks to the top of the scroller as the transcript scrolls
  under it; it sits at the top of the conversation like any other content.

## [0.13.23] - 2026-12-08

### Fixed

- **Restored tool-group rows keep their gutter icons.** Claude Code 2.1.339
  grew the row its group folds ride on: the list now holds every row of the
  turn, single-message turns included, while the polish scan still picked the
  header's fold by its position among group headers only. In a live run the
  two orders line up; in the restored pre-compaction half they do not, because
  hundreds of single-prompt and single-tool turns sit between the groups —
  the header looked up another row's fold, the "ran N commands / edited N
  files" sentence was never written, and with no family to name the row the
  glyph was never drawn. The fold is now chosen by the count the row itself
  prints (its one stable key), and a row whose fiber cannot be read at all
  still gets its glyph from the official sentence's first verb. A row that
  would have kept the bare "Explored" label now also keeps its chevron.

Patch generation is `gen85`.

## [0.13.22] - 2026-12-08

### Fixed

- **"Load earlier conversation" no longer answers "Could not reload the
  session — reopen the chat tab."** The store was captured only inside the
  user-message component, which a full-editor tab opened by the template
  handoff never renders, so `__ccSession` stayed undefined there and the
  reload had nothing to act on. The store is now also captured at the top of
  its own `loadFromServer` — every surface loads its transcript through that
  method, and `this` inside it is the store — so the button works on both
  surfaces. The anchor matches by the method name the view calls itself and
  degrades to a logged miss, not a broken patch.

Patch generation is `gen84`.

## [0.13.21] - 2026-12-08

### Fixed

- **A session under 5 MB gets its pre-compaction half back too.** The reader
  returned early below the official 5 MB line, on the assumption that the
  view had already been handed the whole transcript. Claude Code 2.1.332
  broke that: the `compact_boundary` record carries `parentUuid:null`, so the
  view's walk back from the newest message stops at the boundary and paints
  only the post-compaction tail. A 4.6 MB session (12 prompts, 500-odd rows)
  reopened as the 55 tail rows and one "Compacted" line, with no prompt rows
  to draw the rail and no bar to load more. The pre-boundary half is now read
  at any size; the splice still matches by uuid, so a session that really was
  complete comes back as an empty page and nothing is inserted.

  Whole-transcript search lost the same gate: a small session's older turns
  are searchable again.

Patch generation is `gen83`.

## [0.13.20] - 2026-12-08

### Fixed

- **"Load earlier conversation" shows up again.** The bar was inserted as the
  first child of the transcript, so it sat above every message: opening a long
  session lands at the bottom, thousands of pixels below it, and the offer read
  as missing even when the splice had succeeded. The bar now sticks to the top
  of the scroller (`position:sticky`) and stays on screen until the transcript
  reaches it. The rail's dashed "more above" tick follows the same flag, so the
  two offers agree.

- **The thinking header keeps its duration on resumed sessions.**
  Claude Code 2.1.337 rewrote the label as a nested ternary
  (`w()?`Thought for …`:`…``), so the anchor no longer matched, the patch
  silently skipped and every restored thought read a bare "Thinking". The
  anchor now captures whatever duration expression the build writes and keeps
  it as a comment beside the call, so a strip restores that build's exact
  bytes.

- **The template-tab handoff recognises the composer's send call again.**
  2.1.337 added fields after `inlinePastes` (`canEdit`, `fromCompactButton`,
  `atPress`) and renamed the first argument; the anchor required the exact old
  tail and matched nothing. The options object is now captured whole and passed
  through untouched.

- **The session transcript is read with the callback 2.1.337 added.**
  `getSession` gained a third argument (the saved-so-far callback used to draw
  rows before the read finishes). The wrapper forwarded only two, so the early
  draw callback was dropped; it is passed through now.

The two stale test fixtures that assumed the deleted `open_file_diffs`
protocol now require it only where the pristine bundle still carries it.

Patch generation is `gen82`.

## [0.13.19] - 2026-12-07

### Fixed

- **"Edit & rewind this turn" is back in the prompt menu.** The entry was
  injected by matching the official menu's English label, *Fork conversation
  from here*; Claude Code 2.1.337 renamed that entry to *Fork session from
  here*, so the match found nothing and every prompt menu silently lost the
  entry. It is now placed by the menu's own markup — an open `popupOption_`
  menu inside a transcript row — and the official label is read only to prefer
  the fork entry, so the next rename keeps the entry instead of dropping it.
  The tests ship with the renamed label and cover the old wording, a further
  rename, and the full three-entry menu.

  Patch generation is `gen81`.

## [0.13.18] - 2026-12-03

### Fixed

- **The Trajectory panel opens on the session you are looking at, including
  when a blank Claude tab is open.** The first cut of this fix counted the
  bound session panels against the open Claude tabs and refused to guess when
  the numbers differed; a blank "Claude Code" tab is never bound, so with one
  open the panel always showed "This transcript has no rows yet". The default
  now asks each bound panel whether it is visible — the tab actually in
  front — and falls back to the manager's active session id, then to the one
  bound tab. Only a Claude tab in front with no bound session (a blank tab)
  shows an empty panel, and it says why instead of claiming the transcript is
  empty; a tab belonging to another workspace says that too. `sessionPanels`
  holds the manager's per-panel comms object, whose `isVisible()` is read
  (with a plain panel's `visible` field as the fallback), not a panel.

  The session dropdown now orders by the newest record in each transcript
  (the conversation's own clock) instead of the file's mtime, so a touched
  old session no longer sorts above the one that is actually moving.

## [0.13.17] - 2026-12-03

### Fixed

- **The Trajectory panel opens on the session you are looking at.** It used
  to pick the workspace's most recently *written* transcript, which is not
  the conversation on screen: a resumed old session and the CLI's cost/title
  bookkeeping rewrite the tail of a file without adding a timestamp, so
  several old transcripts can carry today's mtime while holding nothing new.
  The default is the session whose Claude tab is in front, read from the
  official session manager the same way Copy Session ID reads it; no Claude
  tab open falls back to the newest conversation. Re-running the command
  while the panel is open re-follows the active tab.


## [0.13.16] - 2026-11-26

### Fixed

- **Opening a conversation shows its cards at once.** The merge window that
  folds a split run into one card was applied to cards that were written
  before the page even opened, so a card from history waited out the four
  seconds meant for a Stop that a background subagent might still resume —
  which read as "the card takes several seconds to show up". A card whose
  timestamp predates the page is history: its run is already over, and it now
  mounts on the first answer. Cards written while the page is watching keep
  the settle window, so a run that stops more than once still becomes one
  card.

  Patch generation is `gen80`.

## [0.13.15] - 2026-11-26

### Fixed

- **A card in an opened conversation no longer flashes and then vanishes.**
  The renderer read the first `cc_cards` answer as "this transcript is served
  by the host" and deleted every fence-derived card on screen. A history can
  still hold fence-delivered cards for turns the hook never wrote to disk —
  they were delivered while the page had no capability claim — so opening such
  a conversation painted the card and the first poll wiped it. A fence is now
  superseded only by the host's card for its own turn: the card mounted after
  the fence's message row removes the in-row copy, and a fence that no card
  covers stays exactly where it is.

  Patch generation is `gen79`.

## [0.13.14] - 2026-11-26

### Fixed

- **The changed-files card is no longer lost between the two delivery
  paths.** A tab restored from the sidebar can load its transcript before
  `requestInit` installs the `getSession` wrapper, so `window.__ccSessionId`
  stayed unset. Such a page polled `cc_cards` with no session name, 2.1.332's
  dispatcher could not name its channel either, and the host answered "no
  cards" — which the page read as "this transcript is served, fences are
  stale" and folded away. Meanwhile the hook, seeing no capability claim for
  the session, sent the next card as a model-echoed fence. Both halves threw
  the card away. The bridges now read the session id from the session store's
  own `sessionId` signal (falling back to the captured copy), and the host
  names the session in every `cc_cards` answer: only an answer that names the
  page's session suppresses fences, so an unnamed page keeps the fence card.

  Patch generation is `gen78`; host case `v13`.

## [0.13.13] - 2026-11-25

### Fixed

- **Chat Kit installs into Claude Code 2.1.332 again.** That build loads its
  webview as `<script type="module">` and the bundle now contains
  `import.meta.url`. The syntax gate in front of every bundle write parses with
  a classic script, which rejects that token as "outside a module", so every
  patch of the build was rolled back: the chat worked, but the card, turn rail,
  find and Chat Polish never appeared. The gate now masks `import.meta` before
  parsing and retries inside an async body for top-level await; a real syntax
  error still fails it.
- **The review, history and template cases are inserted into 2.1.332's
  dispatcher.** The host opens its switch with the trust gate as a comma
  expression now — `switch(this.refuseHostRequest(e.request),e.request.type){`
  — which no longer matched the switch anchor. The strict anchor accepts that
  prefix and the loose fallback does too; a switch on any other request field
  is still refused rather than guessed at.
- **A full restore is byte-exact again.** The polish layer flag
  (`window.__ccCfMarksOnly=…`) is written in front of the polish segment,
  outside its markers, so both the extension's strip and the uninstall helper
  left it behind after `Disable and Restore Everything` (and re-patching piled
  up one copy per cycle). The helper's script-URI cache tag strip also still
  expected the old `ccg=genNN` form and missed the package-version tag that
  replaced it.
- **The Doctor names the anchor the patch actually uses.** Its host dispatch
  count came from the retired `case"open_file_diffs":` instead of the switch
  the case block is inserted into.

  Patch generation stays `gen77`: the payload is unchanged, so an install that
  is already current is not forced to patch again.

## [0.13.12] - 2026-11-10

### Fixed

- **A thinking row keeps its glyph on hover.** Hovering a "Thought for …" row
  hid the brain mark, but that row's arrow lives next to its label, not in the
  gutter, so the slot just went blank. The glyph now stays; the host's own
  chevron still turns with the block.
- **The failed fold row's error glyph lines up with the rest of the gutter.**
  The host sizes the icons inside its fold rows with an svg rule that sets
  `margin-left:.2em`; the mark rule outranked its height but not that margin,
  so the absolutely positioned box drifted ~3px right and the red circle-x sat
  off the column every other mark uses. The mark now resets its margin.

  Patch generation is `gen77`.

## [0.13.11] - 2026-11-10

### Fixed

- **The fold rows keep their gutter arrow, and it follows the fold.** The
  previous build moved the host chevron to the right and left the gutter with
  no glyph on hover. The host chevron now takes the gutter slot where the
  family mark sits: the mark shows at rest, the host's icon replaces it on
  hover or focus, and the host swaps that icon with the open state (right when
  collapsed, down when expanded). One arrow per row, in the column it has
  always been in, and always pointing the right way.
- **The gutter glyph no longer inherits the status dot's fill.** The chevron
  box has a size now, and the official success/failure dot colour rules
  outrank the reset — without clearing it, a green or red square would have
  painted behind the glyph.

  Patch generation is `gen76`.

## [0.13.10] - 2026-11-10

### Fixed

- **One arrow per fold row.** Restoring the host chevron in 0.13.9 left the
  "Explored N" group header and the N-tool-call focus row with two arrows on
  hover: the host's state chevron at the right and the gutter chevron at the
  left. The gutter chevron is now scoped to plain tool rows — the ones the
  host draws no icon for — so those fold rows show only their own chevron.
- **The open tool row's chevron stays on the gutter line.** The rotated glyph
  was a bare text box, so turning it moved it off the line the family mark
  sits on. It now uses a 12px square box centred where the mark sits, so the
  collapsed and expanded arrows are aligned.

  Patch generation is `gen75`.

## [0.13.9] - 2026-11-10

### Fixed

- **The fold arrows change with the fold again.** The host draws its own
  chevron on the "Explored N" group header and the N-tool-call focus row, and
  swaps it for a chevron-down when the fold opens. The mark layer used to hide
  that chevron and draw a static `›` in the gutter on hover, so the arrow
  looked the same whether the group was open or closed. The host chevron is
  visible again and the gutter keeps only the family mark at rest; the tool
  row's own fold, which the host has no icon for, now turns its gutter chevron
  down while the body is open.

  Patch generation is `gen74`.

## [0.13.8] - 2026-11-10

### Fixed

- **The prompt action row no longer covers the assistant reply.** Its buttons
  were absolutely positioned under the bubble, outside the flow, so the first
  line of the next message sat behind them. The box now reserves a 22px strip
  below the bubble and the row lives inside it: nothing overlaps, and because
  the strip is part of the box, moving the pointer down from the bubble keeps
  the row revealed instead of dropping through a 2px dead gap.
- **The action row can be reached before it fades.** Leaving the box starts a
  350ms hold; the buttons stay visible and clickable for that window, then
  fade as before. A control that vanished the instant the cursor left the
  bubble was effectively impossible to click.
- **Tool rows no longer appear expanded and then collapse.** The pass that
  folds a tool row to its one-line summary ran only on the 1.5 s interval for
  rows React had just mounted, so the row painted tall and shrank later — the
  transcript visibly jumped on open and while scrolling. The mutation observer
  now folds tool rows in the same callback that sees them mount, before the
  browser paints, so the collapsed shape is the first one shown.

  Patch generation is `gen73`.

## [0.13.7] - 2026-11-10

### Fixed

- **A prompt is no longer measured on hover.** Reading `scrollHeight` forces a
  synchronous layout; the row under the pointer was measured on `pointerenter`,
  so scrolling up with the mouse over the transcript forced a layout for every
  row that slid under it, and the content stuttered. Rows are now measured by
  the sync pass itself, and the read is skipped while the transcript scrolled
  in the last 250 ms.
- **The prompt sheet is injected when the bundle evaluates**, not on
  `DOMContentLoaded`, so the first painted frame already uses it.

### Changed

- **The bubble outline is fainter** — half the input-border colour via
  `color-mix`, falling back to the solid border where that is unsupported.

### Added

- A temporary, silent scroll probe reports transcript `scrollHeight` changes
  on open and at the end of each scroll burst as a `view {...}` line in the
  output channel, to tell layout jitter from scroll-position jitter. It will
  be removed once the current report is read.

  Patch generation is `gen72`.

## [0.13.6] - 2026-11-10

### Fixed

- **The transcript no longer lurches while it opens or scrolls up.** The
  prompt sheet used to be injected on the first sync pass, and the layout was
  keyed to the tags that pass adds, so history mounted with the official
  layout and was restyled a moment later; that visible reflow settled once
  every row had been tagged. The sheet is now injected at start-up and the
  layout rules match the view's own markup (`[data-transcript-message]`,
  `userMessageContainer_`, `userMessage_`), so a prompt is laid out correctly
  on its first paint. A row's tag now only controls its footer and hover
  state, neither of which takes part in layout.

### Changed

- **The bubble has a thin outline again** — a 1px `--app-input-border` line
  around the 14px-radius bubble.

  Patch generation is `gen71`.

## [0.13.5] - 2026-11-10

### Fixed

- **Hovering a prompt no longer nudges the transcript.** The action footer ran
  in the bubble box's flow, so a fit-content box grew as wide as the footer
  and the row grew taller by the footer's height; hovering rows while
  scrolling moved the bubble sideways and the messages below it. The footer is
  now absolutely positioned under the bubble, taking part in neither the row's
  height nor the box's width. The pass also leaves the row's official padding
  alone instead of tightening it.

### Removed

- **The prompt self-check is gone.** The diagnostic report from 0.13.2 (the
  20-second toast and the `view {...}` line) did its job: it showed the real
  rows and the missing tags. It is removed along with the toast.

  Patch generation is `gen70`.

## [0.13.4] - 2026-11-09

### Changed

- **A prompt now reads as a sent message.** The bubble sits at the right edge
  of the transcript and hugs its text up to 85% of the panel, with 10×14
  padding, a 14px radius and no outline. The prompt row no longer keeps the
  official sticky positioning and gradient cap, which made a hugging bubble
  look like it floated over the conversation; it scrolls in the flow like any
  other message, and the action row fades in on hovering the bubble or
  focusing it.

  Patch generation is `gen69`.

## [0.13.3] - 2026-11-09

### Fixed

- **The prompt footer reaches the real view.** Every prompt row carries the
  view's `stickyHeader_` class — the whole prompt sticks while its reply
  scrolls past — so the pass that skipped `stickyHeader_` rows skipped every
  prompt. The redesign was therefore invisible in VS Code even though the
  preview looked right; only the official top-right button had changed, because
  the paint-containment fix from 0.13.0 was still in effect. The skip is gone,
  the test fixture now carries the real class triple, and the preview mirrors
  the sticky row.

  Patch generation is `gen68`.

## [0.13.2] - 2026-11-09

### Added

- **A one-shot prompt self-check, for diagnosis.** Once per page load the
  renderer reports the transcript row count, the first prompt row's classes,
  whether its bubble and action row were tagged, whether the bubble stylesheet
  is present, and the computed display of the box and the bubble. The report
  goes to the **Claude Chat Kit** output channel as a `view {...}` line and is
  also shown as a 20-second toast in the chat. It exists to tell a page the
  pass cannot find apart from a page whose stylesheet lost the cascade, and it
  will be removed once the current report is understood.

  Patch generation is `gen67`.

## [0.13.1] - 2026-11-09

### Fixed

- **The prompt footer actually sits under the bubble.** The view always puts
  the official `stickyMode` class on the transcript, and its rules
  `.stickyMode_x .userMessageContainer_x{display:block;width:100%}` and the
  matching bubble rule are one class more specific than the new layout rules.
  The container therefore stayed block/full-width, the action row (first in the
  DOM) rendered above the bubble, and only the bubble's padding and radius
  changed — the footer looked like the old top-right button. The new rules now
  carry a `[class]` qualifier, which matches that specificity and wins by sheet
  order, so the footer is below the bubble.

  Patch generation is `gen66`.

## [0.13.0] - 2026-11-09

### Added

- **Sent prompts have a footer.** Hovering or focusing a prompt fades in
  **Copy**, the official `↰` message actions and **Expand** under the bubble.
  Copy takes the prompt text only (the official *Show more* control and
  attachment chips are excluded) and confirms on the button. Expand appears
  when the prompt scrolls inside its 40vh cap and lifts the cap; the slot stays
  empty for a prompt that fits. The official menu keeps its Fork/Rewind entries
  and opens below the new footer.

### Changed

- **A prompt bubble sizes to its text** — up to the panel width — instead of
  spanning the full row. The action row sits under the bubble, aligned to its
  right edge, and the circle's old top-right overlay is gone.

### Fixed

- **The message-actions button responds to clicks again.** The 20px circle is
  positioned outside the bubble's box at the top-right corner, and
  `content-visibility:auto` on prompt rows painted-contained them, clipping the
  circle in half; the visible half no longer took a click. Prompt rows are now
  excluded from that rule (the tool rows it was measured for keep it), so the
  circle and the menu it opens are whole again.

  Patch generation is `gen65`.

## [0.12.5] - 2026-11-09

### Fixed

- **The changed-files card is readable in both default themes again.** The
  card painted its surface with `--app-badge-background`, which is VS Code's
  `badge.background` — a chip fill (`#616161` in Dark Modern, `#CCCCCC` in
  Light Modern), not a card surface. Every colour inside the card is an
  editor-relative theme token, so the fill ate the contrast: in the default
  dark theme the deleted count fell to 1.35:1, the added count to 2.7:1, the
  title to 3.9:1 and the Review link to 2.2:1; in the light theme the added
  count (3.0:1) and the Review link (3.9:1) were below 4.5:1. The
  changed-files card, the history block and the compaction summary bar now
  stay on the chat's own surface, so their text keeps the contrast the theme
  was designed for. The summary bar's hover is a themed background now (the
  old `brightness()` filter did nothing on a transparent surface).

  Patch generation is `gen64`.

## [0.12.4] - 2026-11-07

### Fixed

- **A release can no longer ship behind a stale webview cache.** The cache tag
  on the webview's script URI is now the extension's own version, read from
  `package.json` when the extension loads, instead of the patch generation
  kept by hand. Every release already changes the version, so the URL changes
  — and the service worker fetches the newly patched bundle — by
  construction. The forgotten bump that left 0.12.1 and 0.12.2 running the
  code cached before them cannot happen again. The generation marker stays
  for re-patch detection and the doctor's "which generation is this window
  running" report, and the old `gen63` tag is replaced in place on the next
  activation.

## [0.12.3] - 2026-11-07

### Fixed

- **The last two releases actually reach the chat view.** The webview's
  script URI carries a patch generation as its cache tag, and VS Code's
  webview service worker serves a stable URL from its cache. 0.12.1 and
  0.12.2 changed the appended Chat Polish bundle but left the generation at
  `gen62`, so the view kept loading the pre-fix code no matter how often the
  window was reloaded — which is why neither release seemed to change
  anything. The generation is now `gen63`, the URL changes, and the scoped
  scan and the viewport-skipping rows take effect. The generation is bumped
  for every change to the appended payload from now on, not only for new
  bridges.

## [0.12.2] - 2026-11-07

### Fixed

- **A large tool group opens at once, not after the transcript lays out.**
  Expanding a fold that holds a long autonomous run mounts every message of
  the run in one commit, and the browser then laid out all of them before the
  first paint — hundreds of tool results, seconds of blocking. Rows now skip
  style, layout and paint while they are away from the viewport
  (`content-visibility:auto` with a remembered intrinsic height), so the rows
  on screen are the only ones the click pays for; scrolling brings the rest in
  one at a time. The rail mark's line measurement follows the same rule: a row
  is measured when it nears the viewport, never at mount, because a rect read
  would force exactly the layout the browser was allowed to skip. Marks keep
  the CSS fallback offset until then. In a synthetic expand of 240 rows of
  tool output, time from the mount to the first paint fell from ~390 ms to
  ~18 ms, with only the visible rows measured.

## [0.12.1] - 2026-11-07

### Fixed

- **Expanding a collapsed tool group no longer freezes the chat.** The scan
  behind the rail marks re-measured every tool row in the transcript on every
  pass, interleaving a layout read and a style write per row; a group that
  mounted dozens of rows at once paid the whole transcript's layout before the
  first paint. Work is now scoped to the message or row a mutation touched,
  measurements are batched reads-then-writes, and a settled pass measures
  nothing at all. Code highlighting in newly mounted rows is spent against a
  per-frame budget, so the rows and their labels paint first and the colours
  fill in immediately after. Marks still follow a row's running/failed state
  and re-align after a resize or font load.

## [0.12.0] - 2026-11-05

### Added

- **The template tab now brings Claude Cockpit forward.** When a prompt is
  handed off to a new conversation tab and the Cockpit extension is installed
  and loaded, its Context view is revealed and expanded where the user has
  placed it. The built-in `claudeContextPanelView.focus` command is invoked
  with `{preserveFocus:true}`, so the new tab keeps keyboard focus while its
  prompt runs; the panel's own tab-following then shows the new session. A
  missing extension, a disabled one, an older build without that view, or a
  refused command is a no-op and never fails the handoff. Off with
  `claudeChatKit.revealContextPanel` (default on, takes effect immediately).

## [0.11.85] - 2026-11-01

### Removed

- The Trajectory section's third-party design-reference note. The panel is a
  from-scratch implementation sharing no code with any project, and UI
  concepts carry no licence obligation; the note was over-caution. The
  standing rule stays: no third-party code enters this panel.

## [0.11.84] - 2026-11-01

### Added

- **Subagent drill-down.** A tool call that spawned Task subagents shows a
  *Subagent runs* section in its detail — each run labelled by the Task
  prompt it was handed — and opening one stacks its transcript on top of the
  session's, with sidechain records kept and a Back button in the toolbar.
- **Markdown previews.** Response and prompt previews render as markdown:
  fenced code goes through highlight.js (a reduced language set), plus
  headings, lists, quotes, inline code, bold/italics, and links — links open
  through the host, and no transcript content ever reaches innerHTML.
- **Resizable detail pane.** Drag the pane's left edge to resize (side-by-side
  mode only; double-click resets). The width survives reloads.
- **Reveal in chat.** The detail pane gains a button that brings the Claude
  Code panel tab to the front. It does not scroll to the message: that would
  need a new bridge inside the official webview bundle, and the patch surface
  stays untouched on purpose.

### Changed

- Raw API request capture is documented as out of reach: the official CLI
  does not record raw requests.

## [0.11.83] - 2026-11-01

### Changed

- **The detail pane now matches the Trajectory tab set: Overview, Input,
  Result, Raw.** Overview is a meta table (time, turn, status, model, stop
  reason, tokens, duration) above a preview of the body; tool rows get Input
  (the call arguments) and Result (the spliced-in output) tabs, response rows
  get a Preview tab with the thinking folded above the text and chips that
  jump to the tool calls it issued. The tab set follows the row kind, Esc
  closes the pane (or clears an active filter first), and oversized records
  say so.
- **The minimap talks back.** Hovering it shows a tooltip naming the row
  under the cursor, highlights the spans that cover it, and clicking still
  jumps to the row and opens its detail.

## [0.11.82] - 2026-11-01

### Changed

- **The panel and command are now "Trajectory".** The command reads **Chat
  Kit: Open Session Trajectory**, the editor title-bar icon is `$(git-commit)`
  (a step on a timeline), and the tab title reads `Trajectory — <workspace>`.

### Fixed

- **The ledger scrolls again.** The grid row that holds the list was sized to
  its content instead of the panel, so a tall transcript pushed the content
  area out of reach instead of scrolling inside it.
- **Narrow splits stay usable.** Below 760px the detail pane becomes a drawer
  overlaying the list instead of crushing both columns; below 640px the
  toolbar keeps its single row by dropping the button labels, glyphs remain.
- **Toolbar buttons carry text and tooltips.** Reload, Duration and Fold all
  now read as words with glyphs, the Tools toggle has a hover background, and
  every control states what it does on hover.

## [0.11.81] - 2026-11-01

### Added

- **Minimap over the ledger.** Three lanes — input, model, tools — lay the
  loaded session out as a pressable map: spans merge, failed tool calls keep
  full-height red marks, a focus band tracks the visible rows, and clicking
  anywhere jumps to that row. A toolbar toggle sizes the spans by call
  duration instead of giving every row equal width, so slow calls stand out.
- **Turn aggregates.** Each turn header now reads like `1 call · in 25k ·
  out 239 · 3 tools · 1 failed · 29m58s`, and a toolbar button folds or
  unfolds every turn at once.
- **Detail tabs.** The detail pane now has **Readable** and **Raw** tabs: the
  formatted body, and the JSONL record exactly as stored.

### Changed

- **The filter counts and navigates.** The box shows `shown/total`, highlights
  the matches inside row text, and Enter / Shift+Enter cycles through them.
- **The panel opens from the Claude panel's right-click menu too**, beside
  Copy Session ID; the editor title-bar button and editor context menu are
  unchanged. Response and tool durations now sit in fixed right-aligned
  columns, and the kind chips read as badges.

## [0.11.80] - 2026-11-01

### Added

- **Session history panel.** **Chat Kit: Open Session History** — also a
  `$(history)` button on every editor's title bar and an editor right-click
  entry — opens a split panel that lays the workspace's Claude Code
  transcripts out as a ledger: one line per prompt, response (with token
  counts and stream duration), tool call (with its result, failures in red),
  injected context and compaction boundary, grouped into collapsible turns.
  A stats line totals the responses and tokens, a filter box and a
  hide-tool-rows toggle narrow the list, a dropdown switches between the
  workspace's recent sessions, and clicking a row shows the full record in a
  pane on the right. The open session is followed live by polling only the
  bytes the transcript appended. Read-only over
  `~/.claude/projects/<project>/<session>.jsonl`; nothing leaves the machine.

## [0.11.79] - 2026-10-31

### Changed

- **Activation declares `onStartupFinished` instead of `*`.** The bundles are
  still patched during startup, but VS Code now schedules the extension after
  the startup work rather than at the earliest moment, and packaging no longer
  reports the `*` activation warning.

## [0.11.78] - 2026-10-31

### Fixed

- **"Edit & rewind this turn" no longer stalls on a long session.** The cut
  searched for the anchor's uuid by restarting `Buffer.indexOf` from every
  line start, so each line re-scanned the rest of the file: quadratic in
  lines × bytes, run twice (a dry pass and the real cut) and synchronous on
  the extension host, which froze the whole window while it ran. A 49 MB
  transcript spent about 39 s per pass. One search now finds the uuid and the
  hit's own line is parsed to confirm the anchor, so the same file is cut in
  about 45 ms; a 40k-line transcript is covered by a new regression check.

## [0.11.77] - 2026-10-30

### Changed

- **A thinking-only fold keeps the host's "Thinking" label.** 0.11.76
  rewrote it to the inner block's "Thought for Ns", which read well while
  collapsed and doubled itself the moment the fold was expanded — the host
  shows the fold summary and the block header at the same time, and both
  said the same words. The fold row now keeps the host's label and carries
  no mark, so there is nothing to overlap with the hover chevron; the brain
  and the duration stay on the block row below, where they were already
  right. The measured line is still published for every fold row, so the
  chevron stays on the text line.

## [0.11.76] - 2026-10-30

### Fixed

- **A restored thinking-only fold now says what the block inside it says.**
  The bare "Thinking" survived 0.11.74 because the host's fold builder reads
  the duration off its own wrapper shape (`block.durationMillis` on the
  `{content:…}` wrapper), while the bridge had written it onto the raw block
  — the wrapper construction does not carry it across, so the sum stayed
  empty and the generic label returned. Rather than chase the wrapper, the
  fold dressing now sums the durations itself, under either name and either
  shape: one block reads "Thought for 568ms", several read "Thought N
  times", and a fold with no duration anywhere keeps the official label.

- **Every fold row publishes its measured line, mark or not.** The row-level
  `--cc-mark-top` was only set when a glyph was installed, so a
  thinking-only fold — the one row shape that got no mark — also had no
  measurement, and its hover chevron fell back to the fixed offset. The
  measurement now runs for every fold row, and thinking-only folds gain the
  brain mark their inner block already had.

## [0.11.75] - 2026-10-30

### Fixed

- **The hover chevron shares the mark's measured line.** The rail mark's
  vertical position is measured from the row's text, but the chevron that
  replaces it on hover or keyboard focus was still pinned to a fixed offset —
  so on a tall centred fold row the arrow drifted off the words it pointed
  at. The measurement now publishes a `--cc-mark-top` custom property on the
  row, and every chevron rule reads it; the fixed offset remains only as the
  fallback for rows nothing was measured on.

  Also restores the fold row's hover affordance, lost in the SVG migration:
  a collapsed group row the script could not classify had its host chevron
  hidden and nothing put back, leaving it with no visible way to expand.

## [0.11.74] - 2026-10-30

### Fixed

- **A restored thinking-only fold no longer says a bare "Thinking" over a
  block that says "Thought for Ns".** The host's fold builder sums each
  thinking block's `durationMillis` to label the collapsed run, and the
  header inside the block reads the same duration — but the restore bridge
  copied the CLI's stored duration onto the block under our own field name
  only. Same number, two names, and the outer row was the one left blind:
  the fold said "Thinking" while the block it folded said "Thought for 3s".
  The bridge now sets the host's field alongside ours, so the host's own
  summing produces the right label for every fold — thinking-only runs and
  the thinking-plus-tools mixes alike — with no new display patching.

## [0.11.73] - 2026-10-30

### Fixed

- **The rail mark sits on the row's own text line.** The mark was pinned to a
  fixed offset from the row top, which held for plain tool rows and drifted
  everywhere else: the fold header centres its label in a taller row, thinking
  rows pad differently. The offset is now measured from the row's text
  element each pass, so the glyph and the words share a line whatever the row
  shape.

- **The expand caret in front of the tool name is gone.** compactToolRows
  prefixed every collapsed header with its own small chevron; with the rail
  mark already in the gutter, a command row carried two arrows. The caret is
  removed — the gutter mark says what ran, and hover or keyboard focus turns
  it into the reveal chevron.

## [0.11.72] - 2026-10-30

### Changed

- **The rail marks are now real icons, not characters.** The marks drew
  Unicode glyphs — `>_` for a command, `▤` for a read — which rendered with
  whatever the theme's font had for those code points and read as two marks
  stacked where one was meant. Each mark is now an inline SVG from Lucide,
  the same open icon set (ISC-licensed, credited in
  `media/third-party-licenses.txt`):
  SquareTerminal, FileText, FilePlus, FilePen, Search, Bot, Globe, ListTodo,
  Box, and Brain for thinking. Failure and running borrow the set too —
  CircleX in red, LoaderCircle in blue, spinning — replacing the character
  cross and the pulsing dot. Rows with no classification still carry no
  mark at all.

### Fixed

- **The fold row no longer shows two arrows.** The host renders its own
  chevron inside the collapsed group row, and the mark layer added a second
  one in the gutter — a command run showed both. The host's chevron is now
  hidden on the two fold-row variants (the mark plus hover affordance takes
  over), and the fold row itself gains its first family's icon, which it had
  been missing.

## [0.11.71] - 2026-10-30

### Added

- **A collapsed run of tool calls reads as a sentence, not a count.** The
  focus-mode group row said "Explored 12" — twelve of what? The label now
  summarizes the run: "Read 5 files, searched 2 patterns, found files",
  "edited a file, ran 2 commands, 1 failed". Edit counts *files*, not
  operations — an agent refining one file through five Edit calls is "edited
  a file" — and a tool with no verb keeps its own name, because "used 2
  tools" hides which ones.
  The row also takes the first family's glyph, so the mark outside and the
  sentence inside agree.

  The fold data comes from the row's React fiber, which the page can read
  but a CSS rule cannot; a row whose fold cannot be reached keeps the
  official label. React restores its text on re-render, so the scan rewrites
  only when the words differ and the two settle instead of fighting.

## [0.11.70] - 2026-10-30

### Fixed

- **The rail marks no longer depend on Chat Polish.** The marks shipped inside
  the polish bundle, so a user with `claudeChatKit.chatPolish: false` — where
  this extension's whole reason to exist is the card, not the typography —
  never saw a single glyph and kept the coloured dots. The bundle now learns
  `__ccCfMarksOnly` from the setting: with polish off it installs the marks
  and nothing else, with it on the full typography pass runs as before.
  Verified by rendering both modes in headless Chrome; they differ only in
  the typography.

## [0.11.69] - 2026-10-30

### Added

- **The transcript rail draws what ran, not just whether it finished.** Every
  row of the conversation painted a 7px dot in its left gutter, tinted by
  state — green finished, red failed, amber warned, blinking while running —
  and colour was the only carrier of that meaning. The dot is gone. Each row
  now shows a glyph for its kind: `>_` for a command, a page for a read, `+`
  for a write, a pencil for an edit, a lens for a search, a diamond for a
  subagent, plus todo, web and skill marks; a thinking row shows `✻`. A
  failed row keeps its red `✕` and a warning its amber `!`, and a row still
  running keeps a pulsing mark — those outrank the kind glyph, because a
  failed row must say so before it says what ran.

  An expandable group — the focus-mode `Explored 12` row — shows no mark at
  rest and turns into `›` on hover or keyboard focus, so the affordance
  appears when it is usable instead of sitting there permanently.

  Plain prose rows and rows the script cannot classify get no mark at all;
  the official dot is suppressed rather than left behind, so a partial
  match never leaves a coloured dot beside the new glyphs.

## [0.11.68] - 2026-10-30

### Changed

- **A changed file is marked by an icon, not a coloured dot.** Each row in the
  card used to lead with a 7px dot tinted per status — green for added, red for
  deleted, orange for modified. The row now leads with a small outline mark
  instead: `+` added or written, a pencil for modified, `×` for deleted, an
  arrow for renamed, and `!` for a conflict. Shape carries the status; the
  `+N −N` counts keep their diff colours, which the reader already knows from
  the editor and which remain the fastest way to scan the size of a change.
  The status word stays in the row's tooltip, so nothing is lost to screen
  readers.

## [0.11.67] - 2026-10-29

### Fixed

- **A card is no longer doubled by the model's own fence.** In a long session
  the model has the old echo protocol in its context and sometimes appends a
  ```changed-files block to its answer by itself — with the previous turn's
  file list, or an empty one. The renderer upgraded every such fence into a
  card, so the turn showed a second card beside the real one, sometimes an
  empty "Changed files (0)" box (session 37b7f330). On a page the host serves
  cards to, the hook never sends a fence, so a fence is now folded away
  instead; the legacy path stays for pages with no bridge (an old webview) and
  for a host that refuses the request, where the fence really is the only
  delivery. A fence already on screen is withdrawn if the first card request
  then succeeds.
- **A payload with no files never renders a card**, from either source.
- The hook trusts a capability claim for 15 minutes instead of 5. A live page
  refreshes it every minute, hidden or not, so a stale claim means the page is
  gone — and the card it wrote is still on disk for when the tab comes back.
  This keeps the fence path for pages that truly cannot fetch, rather than
  sending a fence the renderer would now fold away. Plugin 1.1.3.

## [0.11.66] - 2026-10-29

### Fixed

- **Cards settle per task again, at the end of the reply.** The run merge read
  a prompt out of the transcript's record shape (`.message.content`), but the
  page's live list holds the view's own rows (`_X`: `.type` plus wrapped
  blocks under `.content`) — so no boundary was ever recognised, a held run
  was never flushed when the next prompt arrived, and consecutive tasks merged
  into one card that only appeared once the session finally went quiet. Rows
  are now read in both shapes, and a closed run flushes as soon as the next
  prompt is on screen rather than waiting for the busy gate.
- **A resume is not a new task.** The CLI re-enters the turn with injected user
  rows (`<task-notification>` when a background subagent reports back, plus
  skill/command frames, reminders and shell passthrough). Treated as prompts,
  they split one task into several cards. They are filtered with the same list
  the official view uses, along with synthesized rows (interrupt notices,
  compaction summaries).
- The settle window after a reply is 4 s instead of 15 s, so a finished task's
  card lands with the answer instead of trailing it.

## [0.11.65] - 2026-10-29

### Added

- **Files the turn deletes now make the card.** `rm` runs through Bash, which
  the hook never sees, so a deleted file silently stayed off the card (for
  example `cron_plan.md` in session 7b1fb491). Each session now keeps a
  per-working-directory baseline of the worktree's deleted paths — taken at
  SessionStart, or at the first edit of a session that never fired one — and
  Stop reconciles against it: a path that appeared since the last report is
  this turn's deletion, rendered struck through with the line count git
  remembers (`HEAD`, then the index; an untracked file has nothing to count).
  The baseline advances with every report, so nothing is reported twice.

### Fixed

- **One file answers to one name.** On macOS `/var` is a symlink to
  `/private/var`, and git reports the `/private` form while the CLI hands out
  the `/var` one — the status map missed the file and the worktree's deletions
  were invisible. Paths are folded to their real form now.
- The deletion baselines rode in the session state but `loadState` dropped
  them on read, so every event re-snapshotted the worktree and a `rm` that
  landed since the last read silently became part of the new baseline instead
  of a card. Plugin 1.1.2.

## [0.11.64] - 2026-10-29

### Fixed

- **A turn that edits through a `cd` reads as one list.** The CLI follows the
  shell's `cd`, so one turn could record its edits under two working
  directories: the payload then spliced two relative roots together (`…/ext/media/card-renderer.js` next to `src/extension.ts`), rows from the
  second root carried a relative path where an absolute one was expected
  (clicking them resolved to nothing), and the run merge could fold two
  different files that shared a relative name into one row — under-reporting
  the merged card's count. Every row now carries its absolute path, display
  paths are all relative to the turn's first working directory (files outside
  it stay absolute), and the merge keys on the absolute path. Plugin 1.1.1.

- **What the card counts, stated plainly:** the files this turn changed
  through the edit tools (Write/Edit/MultiEdit/NotebookEdit). Changes made
  through `Bash` — `npm version`, `git restore`, build or codegen scripts —
  never reach the hook, so they are not on the card, and files that were
  already dirty before the turn are not either. A card showing 4 next to a
  commit touching 5 is usually the version bump made through `npm version`.

## [0.11.63] - 2026-10-29

### Changed

- **The expanded record drops the `IN`/`OUT` words; colour carries the
  distinction.** The labelled rows read as one record now: the command in the
  foreground colour with a dim `$` in the gutter (a wrapped command stays
  aligned with the first line), the output in the secondary colour, and no
  divider between them. The label text is still read — it tags each row
  (`data-ccf-io`) so the stylesheet knows which colour applies — and rows
  without a label keep the official layout.

## [0.11.62] - 2026-10-29

### Fixed

- **The tool row's command preview sits on the row's own line again.** The
  official summary is a two-line clamp box, so the appended preview landed on
  its own second line — below the description's baseline, wrapping whenever the
  description filled the first line. A row that carries a preview is now a
  single flex line: name, duration, description and preview share one baseline
  and clip at the right edge; rows without a preview keep the official
  two-line clamp.
- **The `IN` label no longer leaks into the preview.** Bash renders its command
  as a labelled record, and the preview took the label with it — `INcat > …`.
  The preview now reads the record's content (the command itself) and falls
  back to the body text only where there is no labelled row.

## [0.11.61] - 2026-10-29

### Changed

- **One changed-files card per run.** A single prompt can end more than once —
  the model yields while a background subagent works and the CLI resumes when
  it reports back, and the Stop hook writes a card at every one of those stops,
  so a long task was chopped into card–text–card–text and the last card was
  only the tail of the same piece of work. Cards are now held while the session
  is still working (the main turn running, or a background subagent alive) and
  merged into one card once the run settles: files from every segment fold into
  one row each with the summed `+N -M`, and the card lands under the run's
  final reply. A new prompt closes the run early instead of being folded into
  the next summary, and a prompt between two cards keeps them as separate runs.
  Cards already older than the settle window (a tab reopened into a finished
  run) mount immediately. The old per-reply behaviour is available as
  `claudeChatKit.cardPerTurn`.

## [0.11.60] - 2026-10-28

### Fixed

- **A brand-new conversation no longer gets its changed-files card through the
  model.** The card bridges (`__ccCards` / `__ccCardCap`) were installed inside
  the `getSession()` wrapper, but a newly created conversation never calls
  `getSession` — the view learns its session id from the CLI's init line and
  never re-reads it through that call. The page therefore never announced card
  support, the Stop hook saw no claim for the session, and every turn of such a
  tab (and the first turn of any new chat) fell back to asking the model to
  echo the fence — the extra "Thinking" row with the card underneath. The
  bridges now exist as soon as the page is patched, and the host resolves the
  session from the request's own channel, so no session id is required to ask.
- **A claim no longer expires while the tab is in the background.** The
  capability announce sat behind `document.hidden`, so a turn that ran longer
  than five minutes with the chat tab hidden sent the card back through the
  model. The announce now runs before the visibility check (the card fetch
  still waits until the page is visible), and re-runs as soon as the page
  learns which session it is. The host answers the announce with whether it
  could name the session, so the page retries moments later instead of waiting
  a full interval — which is what a new conversation needs.

## [0.11.58] - 2026-10-28

### Added

- **Copy Session ID** in the Claude tab's right-click / "···" menu (the same
  `webview/context` surface the official extension contributes to). Resolves
  the focused session through the session-manager reference the template
  feature captures, with a single-bound-session fallback.
- **Self-adaptation after extension updates**: an `extensions.onDidChange`
  hook re-runs the installer, so an official Claude Code auto-update that
  swaps in a pristine bundle is patched on disk immediately and the next
  reload comes up with every feature attached — no manual Re-apply.

## [0.11.57] - 2026-10-28

### Changed

- The template handoff spawns the session manager's **New session** window
  (`claude-vscode.primaryEditor.open`, full-editor layout) instead of the
  narrow panel tab.

## [0.11.56] - 2026-10-28

### Changed

- The pinned+locked shape is **recorded, not enforced**: the field-verified
  mismatch between the tab bar's lock/pin icons and the `TabGroup.lock` /
  `Tab.isPinned` API made the gate refuse setups that looked correct on
  screen. The single-blank census remains the only gate, and every ask now
  logs the observed per-group shape (`template shape: [-P] …`). Prompts
  started from the sidebar chat hand off too.

## [0.11.55] - 2026-10-28

### Changed

- The template check moved from "the active tab is pinned in a locked group"
  to "a pinned Claude tab in a locked group exists" — the active-tab
  correlation refused prompts sent from the sidebar chat.

## [0.11.54] - 2026-10-28

### Added

- Template verdicts are also appended to
  `~/.claude/hooks/.changed-files-state/template.log`, so a failed handoff is
  diagnosable from the file system alone.

## [0.11.53] - 2026-10-28

### Fixed

- The doctor's cache-tag check read the webview file while the tag lives on
  the host file, reporting `not applied` for a fully patched install.

## [0.11.52] - 2026-10-28

### Fixed

- The blank test counts **user records** ("no question asked yet"), not
  transcript rows — placeholder rows on a fresh page silently disarmed the
  handoff — and probes once per page when a send lands on a non-blank
  session.

## [0.11.51] - 2026-10-28

### Fixed

- **The patched webview may never have been loading.** The official
  `getHtmlForWebview` builds the chat script URI without any version input,
  and VS Code's webview service worker caches resources by URL — an in-place
  patched bundle keeps the same URL it had before patching, so a window can
  keep running the pre-patch copy while the doctor reports the disk as fully
  current. The script URI now carries this build's generation
  (`?ccg=genN`), so every generation is a new URL and a fresh fetch; the tag
  is stripped on restore and reported in the doctor (`script cache tag`).
- Every loaded chat page now announces the generation it is actually running
  (`webview gen: …` in the output channel), which turns "is the window on the
  patched code?" from a guess into a log line. Patch generation gen53; host
  case block v6.

## [0.11.50] - 2026-10-28

### Changed

- **The template handoff intercepts at the composer's own send call**, the one
  line a typed prompt provably executes (`await $.send(…,{kind:"human"},
  {inlinePastes:…})`), instead of a store `send()` method found by body shape
  that nothing proved the composer actually reaches. A refusal or a blocked
  guard falls through to the original call on the same line. The spawned
  tab's kick sends through the store directly and no longer needs a flag to
  dodge the intercept. The gen49–51 store inserts are stripped on upgrade.
  Patch generation gen52.
- Every blocked handoff now probes `template ask blocked: …` with the guard
  snapshot (attachments / pastes / cooldown), and a broken host route probes
  its error — a handoff that does not happen always leaves a line behind.

## [0.11.49] - 2026-10-28

### Changed

- Every still-blank send that does not ask the host now emits one
  `template ask blocked: …` probe line to the output channel with the exact
  guard snapshot (kick / cooldown / attachments / pastes), so "the handoff
  did not happen" is always explained by a log line — including the case
  where the running chat window is still on the previous patch generation.
  Patch generation gen51; host case block v5.

## [0.11.48] - 2026-10-28

### Fixed

- **The template tab never fired**: the send intercept treated the composer's
  second and third arguments as "the user attached something", but the
  composer routinely passes an empty attachments **array** (truthy) and an
  IDE-context flag that is routinely `true` — every plain prompt kept running
  in place. The guard now tests by content: only a non-empty attachment list
  or actual inline pastes keep a prompt in the template tab. Patch generation
  gen50; host case block v4.
- The host case and the kept-in-place probe now log one line each to the
  output channel (`template: …`), so a handoff that did not happen says why.

## [0.11.47] - 2026-10-28

### Added

- **Template tab（模板会话）**: a pinned Claude tab in a locked editor group can
  work as a launcher. While that tab is still empty, the first prompt typed
  into it is not run there — the extension hands it to a fresh conversation
  tab created through the official `claude-vscode.editor.open` path with the
  prompt as `initialPrompt`, so the new tab opens right after the pinned one
  in the same locked group and starts answering immediately; the pinned tab
  stays blank and launches the next question the same way. It fires only when
  the sending tab is pinned, its group is locked, and it is the single
  sessionless Claude tab in the window; anything else (attachments, a
  selected text, other blanks on screen, the feature off in settings) runs
  the prompt in place. `claudeChatKit.templateTab` (default on) takes effect
  immediately, no reload needed.
- Two new webview inserts implement the handoff: the transcript store's
  `send()` asks the host to delegate while the session has no messages, and
  the spawned tab auto-sends its parked `initialPrompt` once (official
  behavior only prefills the composer — if that anchor ever stops matching,
  the prompt simply waits for Enter). A new host case (`cc_delegate`) holds
  the verdict logic, and a one-line capture on the session manager's
  `claudeTabs()` gives it access to the cross-tab census. Patch generation
  moves to gen49, the host case block to v3; both strip back byte-for-byte.

## [0.11.46] - 2026-10-27

### Changed

- **The host cases are inserted at the head of the dispatcher's own switch**
  (`processRequest(…){switch(<msg>.request.type){`) instead of before the
  `case"open_file_diffs":` of a protocol this project already documents as
  dead. The snippet follows whatever the build calls its message local, and
  the block is closed by its own end marker, so removal no longer depends on
  an official case surviving. Installations written the old way still strip
  cleanly (verified byte-for-byte against 2.1.311).
- **The session capture is found by prop set, not by prop order.** Any
  function destructuring `session` + `promptText` + `onRewindError` qualifies,
  in any order; the looser fallback is gone because it matched a component
  that only renders inside a popup.
- **The row cap derives both minified names** (the array and the cap) and
  requires exactly one candidate. Previously a rename raised the cap but
  silently failed to widen the gate — which is the history-trimming bug that
  gate exists to prevent.
- **Generation markers are matched by pattern**, so no list has to grow each
  release and a generation this build has never heard of is still recognised.
- **A patch is committed atomically** (write to `.ccnew-<pid>`, then rename)
  and refused if the bundle changed since it was read. A crash in the old
  in-place write could leave a truncated 6 MB file that took the chat down.
- **Restore paths refuse to overwrite a host bundle that carries another
  extension's segment**, mirroring what the webview path already did.
- Capabilities are tracked separately: a build that keeps only one still gets
  that one, and the report names exactly what was missed.

### Added

- `test/remint.test.js` renames every binding in the pristine official
  bundles (~26k identifiers, parsed with TypeScript and rewritten at AST
  positions), then asserts every anchor still resolves exactly once — and
  that the row cap is both raised and its gate widened. This is the test that
  reproduces a future re-minification without waiting for one.

## [0.11.45] - 2026-10-27

### Changed

- **Sub-second thinking durations read in milliseconds.** The official label
  rounds to whole seconds, so anything under half a second printed
  `Thought for 0s`. The label now goes through one helper for both live and
  restored blocks: `302ms` below a second, `3s` above, `Thinking` when there
  is no measurement at all.

### Fixed

- **A patch that would break the bundle is no longer written.** Both the
  webview and the host patch are parsed (`vm.Script`) before the write; a
  build whose result does not parse is left untouched and reported instead of
  being installed and reloading the window into a dead chat. Costs ~0.4 s on
  the activation that actually patches.

### Added

- `test/rename.test.js` renames the identifiers that have broken these patches
  before (`Zb1`→`Ab1`, `D1`→`S1`, `fr1`'s parameters) plus close neighbours
  (`O_0`, `X8`, `T0`, `uW`, `Ga`, `pC0`) inside the pristine bundles, and
  asserts every required anchor still resolves exactly once — a stand-in for
  the next official re-minification.
- The session-capture anchor has a looser fallback (`session` +
  `onRewindError`) for a build that drops one of the other props.
- `Chat Kit: Doctor` now names the shape anchors (init / session / thinking)
  and the host record-copy anchor, and keeps the legacy literals as history.

## [0.11.44] - 2026-10-27

### Fixed

- **Thinking durations still showed as plain "Thinking" for reopened turns.**
  0.11.43 read the duration from the record, but the host forwards the view a
  rebuilt copy of each transcript record, written field by field — the timing
  was dropped before the page could see it, so only the turns this window
  streamed had a number. Both copies of that builder (local and remote) now
  carry `thinkingDurationMs` through, matched on the fields they copy
  (`type/uuid/session_id/message/parent_tool_use_id/parent_agent_id`) rather
  than on their minified names. Removing it restores the official shape.

## [0.11.43] - 2026-10-27

### Added

- **Thinking blocks read back from disk now show their duration.** The official
  header prints "Thought for 12s" only for blocks this window watched stream —
  the view model starts its clock when a partial block arrives, so after a
  reload every earlier block fell back to plain "Thinking". The transcript does
  store the duration (`thinkingDurationMs`, on the record rather than on the
  block), so the label's fallback now falls through to it: one anchored
  replacement of `:"Thinking"` (matched by the "Thought for" copy and the
  component's prop names, not by minified locals) plus a helper block at the
  end of the file. Restored records carry the duration onto their thinking
  block so the same header works in the history the extension splices in.
  Uninstall/cleanup puts the plain fallback back.

## [0.11.42] - 2026-10-27

### Fixed

- **Chinese input into the find bar never reached the search.** The input's
  key handler consumed Enter and Escape unconditionally, but while an IME
  composition is open those keys belong to the IME: Enter is the commit.
  The composition was cancelled, the box kept the pinyin (with its `'`
  separators) and the search ran for that, so every Chinese query reported no
  matches. Keys are now ignored while `isComposing`/keyCode 229, and no search
  runs against half-typed composition text.

## [0.11.41] - 2026-10-27

### Fixed

- **History recovery, the compaction divider and "Load earlier conversation"
  stopped working on 2.1.311.** The injected handlers accessed the editor API
  through the official bundle's own alias for it (`D1`), which the minifier
  renamed to `S1` in that release. Every `cc_history` request threw
  `Cannot read properties of undefined (reading 'getConfiguration')`, so the
  page marked history as unavailable and hid everything that depends on it —
  the splice, the rail's boundary and the paging button. Handlers now resolve
  it with `require("vscode")` / `ccV()`, which cannot be renamed. This is the
  same class of bug as the anchors: a minified local is never a stable name.
- The card poll no longer writes one log line per poll; it logs only when the
  count changes.

## [0.11.40] - 2026-10-27

### Changed

- **Patches now anchor on protocol strings instead of minified locals.** Every
  insertion point used to be spelled out with whatever the official minifier
  happened to call it that release (`function fr1($,J,Q){`, the `Zb1`
  component). When 2.1.311 changed both, one half of the patch silently
  stopped applying. The host case is now inserted before the message name it
  dispatches (`case"open_file_diffs":`) and its helpers are appended as one
  marked block at the end of the file; the webview hooks key on
  `requestInit(){` and on the props of the transcript component
  (`context/session/onRewindError`). Renaming a local can no longer disable a
  patch, and a missing anchor is now reported instead of half-applied.
- **The session capture applies again in 2.1.311.** It was skipped there
  because the component was renamed `Zb1`→`Ab1`; the shape anchor picks it up
  (the capture is written against whatever the local is called).

### Added

- `test/anchors.test.js` checks every official build installed on the machine
  (from the pristine `.ccbak`, so it tests the official bytes rather than our
  own output): each anchor must resolve exactly once. This is the test that
  would have caught the 2.1.311 regression before release.

## [0.11.39] - 2026-10-27

### Fixed

- **An official update could make the reload prompt loop forever.** 2.1.311
  renamed the parameters of the host function our helper block is inserted
  before (`fr1($,J,Q)` became `async function fr1($,J)`), so that half of the
  patch no longer applied. The patcher judged "is it applied" by the exact
  spelling including that anchor, decided on every activation that the bundle
  was still unpatched, rewrote it and asked for a reload again — endlessly.
  The anchor is now matched by shape (optional `async`, any parameters), and
  the currency check compares our own text instead of the official signature
  beside it. A patch that would write identical bytes no longer counts as a
  patch, so a build we cannot fully patch stops prompting after the first try.
- The standalone cleanup script matches the same shape, so a bundle patched
  against an `async` host still comes back pristine.

## [0.11.38] - 2026-10-27

### Fixed

- **The duration no longer runs into the tool description.** The header's gap
  exists only between its own spans; the duration sits between two of them, so
  it now carries its own spacing and a regular weight:
  `Bash · 88ms  Bump to 0.11.38 / gen45`.

## [0.11.37] - 2026-10-27

### Fixed

- **The duration now shares the tool name's line.** 0.11.36 assumed the header
  was a flex row; it is a block container, so the flex rules did nothing, the
  preview lost its width limit and pushed the duration onto a second line. The
  duration is inserted right after the tool name instead, as inline text, and
  the preview's own `max-width` is back: `▸ Bash · 323ms  Measure 8 MB…`.

## [0.11.36] - 2026-10-27

### Fixed

- **The tool duration sat on a line of its own.** The header row is a flex
  container, and the preview had a fixed 70% share: adding `· 61ms` pushed the
  row past 100% and the duration wrapped under it. The preview now takes the
  room that is left (`flex:1 1 0; min-width:0`) so the row stays one line.
- **Durations are matched by tool id when the view exposes it.** Rows carry no
  id attribute, but React keeps the component's props on the node, so the
  `tool_use` id is readable; identical tool names in a row are no longer
  ambiguous. When that lookup fails (a different tree), the name-based match
  still applies.
- **Reading the transcript is bounded by calls shown, not by file size.** The
  host now walks the tail backwards and stops at the 600th pair: 43 MB session
  went from 76 ms to ~50 ms per refresh, and an unchanged file is answered from
  a mtime cache in ~3 ms.

## [0.11.35] - 2026-10-27

### Changed

- **The changed-files card no longer costs an extra model turn.** It used to
  travel back as `additionalContext` and the model printed it as a fence, which
  woke the model again after the answer was already delivered — and made it
  repeat itself. The Stop hook now writes the payload next to the session's
  edit state and the page fetches it; nothing goes to the model. The fence path
  stays as the fallback, gated by a `capability.json` the page writes once its
  renderer is running, so an older webview or a disabled renderer still gets
  its card.

### Added

- **Every tool row shows how long it took** (C-8). The transcript pairs
  `tool_use` with the matching `tool_result` by id; the view matches rendered
  rows to those calls by name, newest first, and appends `· 1.2s`. Calls that
  never returned are left unlabelled rather than reported as instant.

## [0.11.34] - 2026-10-27

### Fixed

- **The find bar stayed on one line and inside the window.** The counter could
  say both "3 here" and "19 older", wrap, and push the close button off screen.
  It now shows one extra fact at a time, ellipsises past 112px (full text in
  the tooltip), and the bar is re-placed after every update and clamped to the
  transcript's width.

## [0.11.33] - 2026-10-27

### Changed

- **The find bar says where the unloaded matches are, and takes you there.**
  The counter reads `0/0 · 23 older` instead of implying something is broken,
  the button carries the count (`⤒23`), and Enter on a query with no painted
  hit loads the page holding the first older match instead of doing nothing.

## [0.11.32] - 2026-10-27

### Added

- **Find searches the whole session, not just the painted half.** Paging made
  the old DOM-only search a regression: rows that were not loaded could not be
  found. The find bar now asks the host, which walks the transcript backwards
  from the end and reports every hit with the page that would paint it. The
  counter says how many hits live in history (`3/12 · 40 in history`) and a
  `⤒` button loads that page and lands on the match.

## [0.11.31] - 2026-10-27

### Fixed

- **The unloaded gap on the rail was scrolling out of view.** The lane follows
  the reader, so a mark at the top of the lane was only visible while at the
  top of the transcript. It is now sticky to the lane's top edge, thicker, and
  reports itself into the history log (`{"why":"rail",…}`) so its absence can
  be measured rather than assumed.

## [0.11.30] - 2026-10-27

### Changed

- **"Load earlier" rebuilds in place instead of relaunching the session.**
  The hook now publishes the tail it spliced and a page fetcher, so the view
  can rebuild `messages` from raw records directly — no 34 MB re-read, no
  `launchClaude` round trip behind every click, and it falls back to the old
  full reload if either half is missing.

### Added

- **The turn rail shows the part that is not loaded.** When more history is
  still on disk the rail leads with a dashed gap; clicking it loads the next
  page, so the lane stops pretending the transcript begins where the loaded
  half does.

## [0.11.29] - 2026-10-27

### Fixed

- **The row-cap headroom never applied.** The patch decided whether it had
  already run by looking for the string `__ccRowExtra`, which the injected
  bridge itself contains — so the view's gate stayed at the plain cap in every
  bundle. Rows above it were trimmed by class, oldest first, which is exactly
  the restored tool calls. The marker is now the guarded form itself, with a
  test that covers a bundle already carrying the bridge.

### Changed

- **The fallback history block stops polling once the splice worked.** It was
  asking the host to re-read the transcript every couple of seconds for a
  block that can never be needed on that path.

## [0.11.28] - 2026-10-27

### Changed

- **A page is three screens, not one.** 200 rows per page was a single
  viewport in a busy session; the window is now 600 rows per page (page one
  covers roughly an hour here, with 214 tool calls and 149 thoughts).
- **The pill can no longer stick in its loading state.** It is rebuilt for the
  page it belongs to, and a reload that never settles puts the button back
  after eight seconds.

### Fixed

- **The diagnostics now actually reach a log.** `console.log` from inside the
  official host lands nowhere readable, so both the page summary and the
  view-side report are appended to `claude-chat-kit.log` in the system temp
  directory instead.

## [0.11.27] - 2026-10-27

### Changed

- **"Load earlier" keeps your place, and looks like it is working.** The pill
  is centred, shows three breathing dots while the page loads, ignores a
  second click, and the new rows are inserted above the viewport with the
  scroll offset preserved — instead of the whole transcript jumping.

### Added

- **The view now reports what it actually painted.** A couple of seconds after
  a splice the page sends back how many rows its message list holds and how
  many of them carry text, thinking and tool calls; the host logs it as
  `[claude-chat-kit] view {...}` next to the page summary. Both halves of the
  pipeline are now measurable from the extension log alone.

## [0.11.26] - 2026-10-27

### Changed

- **A page is now a window of rows, not of messages.** The scan used to stop
  after 260 messages, and one turn of a dense autonomous run can be fifty rows
  — so on a session whose pre-compaction segment held 982 rows, page one was
  spent entirely on the newest half hour and "load earlier" only added detail
  to that same window instead of reaching further back. Each page now covers
  the last 200×page rows, in full: page one is the seam next to the
  compaction (about half an hour here), and every click walks one screenful
  further upstream.

### Removed

- **The per-segment tool/thought quotas.** They existed to fit a fixed row
  budget and cost a class of bugs each release. The window is the budget now,
  so nothing inside a page is dropped to make room for something else.

## [0.11.25] - 2026-10-27

### Fixed

- **Restored tool calls and thinking no longer disappear behind the row cap.**
  The view keeps its own budget (`var $a=600` — raised by
  `claudeChatKit.historyRows`, default 1200), and it trims by class, oldest
  first: thinking rows, then tool rows, then text. A busy turn after the
  compaction can fill that budget on its own — one session had 982 live rows —
  so the spliced history, which sits at the very front, was the first thing
  deleted. Restored text survived; its tool calls and thinking did not. The
  view's gate is now widened by however many rows the splice added, so the
  recovered half and the live half each get their own headroom.

## [0.11.24] - 2026-10-27

### Changed

- **The newest pre-compaction segment gets half the detail budget.** Sharing
  the rows strictly evenly gave every segment the same thin slice (about ten
  calls and seven thoughts each), which reads as "the earlier turns have no
  tool calls at all" — the opposite of the point. The segment right before the
  last compaction now takes half of the tool and thought budget and the older
  segments share the rest, each still with a floor of its own.
- The first page of restored history is larger (about 110 calls and 74 thoughts
  on a two-day session) so reading the recent past needs no extra click.

## [0.11.23] - 2026-10-27

### Added

- **The restored history loads a page at a time.** The splice used to carry
  everything it could fit on every session open; now the first paint holds the
  newest page (about 70 tool calls and 50 thoughts on a two-day session,
  ~380 KB) and a *Load earlier conversation* bar at the top asks for the next
  one, which doubles the detail until the row cap is reached. Opening a long
  session costs the same whether it holds two compactions or twenty.

### Fixed

- **Restored thoughts looked different from the live ones.** A thought used to
  be folded into the message it explained; the view draws a thought row with
  its own spacing and colour, so inside another message it came out dimmer and
  flush against the following text. Each thought is a row of its own again —
  exactly the styling the host gives it — and the per-segment quota, not
  merging, is what keeps the row count in budget.

## [0.11.22] - 2026-10-27

### Added

- **`claudeChatKit.historyRows`** (default `1200`, up to `4000`): how many rows
  the transcript may hold before the official view starts deleting them. The
  cap is a constant in the view bundle (`var $a=600,…`); the patch raises it, so
  the restored history has room for several times more tool calls and thoughts.
  `600` leaves the official limit untouched. Set it back if a very long session
  feels slow — the view paints every row, it does not virtualise.

- **Each compaction's history now scales with that budget**: the restored half
  takes a share of the raised ceiling (about 75% tools, 25% thoughts), shared
  evenly across the compactions in the session, and falls back to the small
  budget when the cap could not be raised (an official bundle whose constant
  changed shape), so the view's own eviction never eats the restore again.

## [0.11.21] - 2026-10-27

### Fixed

- **Restoring more history made the view show less.** The transcript is capped
  at 600 rows: past that, the official view deletes whole classes of rows —
  thoughts first, then tool rows — before it paints anything. 0.11.20 restored
  2 400 rows, so the view threw away exactly what the feature exists to bring
  back, and older turns lost even the tool rows 0.11.19 had. The restored half
  now stays inside that ceiling.

### Changed

- **Rows are shared out per compaction.** Each segment of the history gets its
  own slice of the budget, so no segment is bare text while the newest one
  keeps everything — the tool calls and thoughts of *every* compaction show,
  not just the last one's. The newest turns of each segment are the ones kept.
- **A thought now rides on the message it explains.** The CLI writes reasoning
  on its own transcript line, but the API shape — and the row the view paints —
  is one message holding the thought and what followed. Merging them also
  halves the row cost, and fixes thought-only turns that had no following text.
- A tool result is no longer restored without its call: when a call is dropped
  for budget, the result row goes with it instead of showing as an orphan row
  that belongs to nothing.

## [0.11.20] - 2026-10-27

### Fixed

- **Thinking was never restored.** Sessions whose model streams one block per
  message write the reasoning as its own assistant line with no text at all,
  and the scan skipped any line without text — so the whole thought stream was
  missing from the restored half. Those lines are now kept as their own turns,
  capped at 400 characters each so a long session stays one payload.

- **Tool rows only reached the newest pre-compaction segment.** One 120-pair
  count was spent walking backwards from the end, so every older turn lost its
  calls. Tools and thoughts now have their own budgets (800 pairs, 700
  thoughts) and the restored window reaches several compactions back.

### Changed

- A restored record no longer carries session bookkeeping the view never reads
  (`requestRef`, `requestedModel`, `userType`, `apiBlockIndex`,
  `thinkingDisplay`, `thinkingDurationMs`, `slug`, `entrypoint`, `gitBranch`,
  `version`, `effort`) nor `message.usage`. Measured against a two-day
  transcript these inert fields were 40% of the payload.
- Tool results in a restored row keep a 240-character prefix instead of 800,
  and tool arguments 500 instead of 1000: the row a reader scans is the call
  itself, and the smaller records buy the older half of the history.
- The fallback history block no longer draws a row for a thought-only turn or
  for a tool-result companion — it cannot render either, and they showed as
  empty rows (the companion as an empty "You" bubble).

## [0.11.19] - 2026-10-27

### Fixed

- **The host patch was applied once and never updated again.** `patchHost`
  decided whether the official `extension.js` was up to date by looking for the
  patch marker, which every older body also carries — so nothing written to the
  host after 0.11.11 ever reached disk, while the webview kept updating. That
  is why restored turns still had no tool rows: the newer record builder was
  never installed. The check now compares the whole patched segment. Host-side
  changes from 0.11.12 (removed-turn backups), 0.11.14 (record passthrough) and
  0.11.18 (tool pairing) all land with this build.

## [0.11.18] - 2026-10-27

### Added

- **Restored turns carry their tool calls again.** The recovery path used to
  keep text and thinking only, so a pre-compaction turn looked like a reply
  with no work behind it. Each `tool_use` now travels in the message and its
  result — which lives on a separate user-role line in the transcript — is
  paired back in as the companion message the view expects, so the turn paints
  real, expandable tool rows. Bounded: at most 120 calls, arguments trimmed to
  1 000 characters, results to 800. A call whose result fell outside the scan
  is stripped rather than shown as one that never finished, and tool rows no
  longer eat the message budget that belongs to the conversation text.

## [0.11.17] - 2026-10-27

### Fixed

- **The same prompt counted twice.** Every user turn carries a screen-reader
  copy of its text (a visually hidden "You said: …" heading), and find counted
  it as a second match — so stepping to it highlighted the same characters and
  the arrow looked stuck. Visually hidden and `aria-hidden` text is no longer
  searched.

## [0.11.16] - 2026-10-27

### Changed

- **The find counter names hits that share a message.** Two occurrences inside
  one answer are two matches but one place on screen, which reads as the arrow
  being stuck; the counter now says `3/13 · 2 here` instead.
- **An expanded compaction summary is framed as a system panel**, not a user
  bubble: dashed border, no bubble background, smaller face. The text is the
  same node, so find still works inside it — it just no longer looks typed.

## [0.11.15] - 2026-10-27

### Added

- **The compaction summary is folded into one labelled row.** The CLI writes
  the summary it hands the model into the transcript as a `user` line, and the
  official view paints it as a prompt — ten thousand words "from you" that you
  never typed (this is not our injection: the recovery path skips those lines,
  verified against a compacted session). It now collapses to
  `Compacted summary · Nk characters, written by Claude Code — show it`;
  clicking, Enter or Space expands it, and find opens it like the other folded
  boxes.

## [0.11.14] - 2026-10-27

### Fixed

- **Restored pre-compaction turns showed up as prompts you had typed.** The
  recovery path rebuilt each record as a minimal `{type, message:{role,
  content}}` object, which is enough for text but drops every field the view
  keys on — `origin`, `is_meta`, `message.model`, `message.id`. So a reply
  painted as a user bubble, and the compaction summary (a `user` line on disk)
  read as your own question. Records now travel as they sit in the transcript,
  with only the content narrowed to text and thinking; meta lines, summaries
  and sidechains are skipped outright.
- **Find stayed put between two hits in the same message.** The jump only
  scrolled when the line was off screen, so stepping from one match to the next
  inside one answer looked like the button did nothing. It now parks the line a
  third of the way down the transcript.

## [0.11.13] - 2026-10-27

### Fixed

- **Find counted hits it could not show.** Searching a compacted session listed
  matches that did nothing when stepped to, because they sat inside the
  collapsed *Earlier conversation* block — the text is in the DOM, the block is
  closed, so the count saw it and the jump landed on nothing. That block now
  opens on the way to a hit, inner scroll areas (the block's own 60vh viewport,
  long tool output) are scrolled to the line, and a hit whose container cannot
  be opened at all is no longer counted — the counter only promises what it can
  put on screen. Navigation also steps past anything that still cannot be
  revealed instead of stopping on it.

## [0.11.12] - 2026-10-27

### Changed

- **A rewind no longer copies the whole transcript.** Every rewind used to leave
  a full `<session>.jsonl.bak-<timestamp>` beside the transcript — invisible to
  Claude, never deleted, and as large as the session itself (29 MB in the
  session this was written in). What it keeps now is only the removed turns
  (`<session>.jsonl.rewound-<timestamp>`); the cut ends on a line boundary, so
  appending that file back restores the transcript exactly.
- **Find opens what it jumps into.** A hit inside collapsed content — tool
  output, a folded code block, a thinking block, an official *Show more* — used
  to scroll to a row whose text is not rendered, so the jump appeared to do
  nothing. The match is now revealed first (the box is opened, then measured),
  and anything still unrendered is skipped rather than advertised.

### Added

- Rewind leftovers are pruned on activation (scratch files after 1 day,
  pre-0.11.12 full copies after 3, removed turns after 7) and
  `Chat Kit: Doctor` reports how many are left and how much space they take.

## [0.11.11] - 2026-10-27

### Fixed

- **The rewound turn stayed on screen until the window was reopened.** The
  session was restarted, which relaunches the CLI from the shortened file, but
  the view keeps its own in-memory message list and nothing rebuilt it. The
  panel now re-reads the transcript after the restart (`loadFromServer`, with
  its cached first-load promise cleared — otherwise every later call is a
  no-op), so the turn disappears immediately; the panel also says
  "Rewinding…" while it works and reports the outcome afterwards.
- **Find stepped back to the first hit on every "next".** The bar re-runs the
  search whenever the transcript grows, and every run reset the cursor to the
  first match — so "next" was instantly undone (the jitter). A re-run of the
  same query now keeps the match the reader stepped to, and only a new query
  starts again from the top.

## [0.11.10] - 2026-10-27

### Added

- **Find in conversation.** `⌘F` / `Ctrl+F` inside the chat panel opens a small
  bar with a match counter; `↑`/`↓` or Enter / Shift+Enter step through the hits
  and wrap around, `×` or Esc closes. Matching is case-insensitive and covers
  the transcript only. Highlights use the CSS Custom Highlight API, so no spans
  are inserted into the conversation and React re-renders cannot wipe them.

## [0.11.9] - 2026-10-26

### Fixed

- **Edit & rewind still ended with "reload the window".** The session handle was
  captured from the composer's restart prop, which only renders while a slash
  popup is open — so it was almost never set. The capture moved to the
  user-message component, which renders for every prompt; the restart now runs
  as intended, in place.

## [0.11.8] - 2026-10-26

### Fixed

- **Edit & rewind left the panel blank.** It reloaded the webview after cutting
  the transcript, and a reloaded VS Code webview never boots its bundle again —
  the cut had worked (the turn was gone after reopening the window), but the
  view sat empty. It now asks the live session to restart instead: same session
  id, same tab, and the history is re-read from the shortened file. If the
  session handle cannot be found it says so instead of failing silently.

### Added

- **A confirmation before the cut.** The entry opens a small dialog that spells
  out what happens — the prompt and everything after it leave the conversation,
  the prompt returns to the input box, the transcript is backed up, files are
  not rolled back — with Cancel and **Rewind & edit**. Escape or a click on the
  backdrop cancels.

## [0.11.7] - 2026-10-26

### Fixed

- The rewind (and the history fallback) read the channel id from the wrong
  place: the webview sends it on the request envelope, not inside the request
  object, so the host always saw `undefined` and refused with "this view has no
  live session yet". Both now read `$.channelId` and keep the old field as a
  fallback.

## [0.11.6] - 2026-10-26

### Fixed

- **Edit & rewind refused with "this view has no live session yet"** in a panel
  that had not sent anything since it was opened or reloaded. The channel id —
  the view's only handle on its session — was recorded from outgoing messages,
  so a freshly loaded transcript had none. It is now also taken from the launch
  call, which happens as soon as the panel boots. The history recovery reads the
  same value and benefits from the same fix.

## [0.11.5] - 2026-10-26

### Added

- **Edit & rewind this turn** (`claudeChatKit.rewindEdit`, default on) — a
  sent prompt's actions menu (`↰`) gains an entry next to the official *Fork
  conversation from here*. Where the fork branches into a new session, this one
  stays in the current session: the transcript on disk is cut back to the reply
  *before* that prompt, the session's CLI is stopped so the view's relaunch
  resumes from the shortened file, and the prompt is put back in the composer
  as a draft — edit it and send again. A full copy of the transcript is kept
  beside it (`<session>.jsonl.bak-<timestamp>`) before anything is rewritten,
  and the cut is verified before the session is stopped, so a missing
  transcript or anchor leaves everything untouched. Files the turn changed are
  not rolled back; the official menu's *Rewind code to here* still does that on
  the forked copy.

## [0.11.4] - 2026-10-26

### Added

- **Long code blocks fold behind their header.** Past 20 lines a block shows
  about twelve, softened by a fade, with the language label promoted to
  `TypeScript · 40 lines` and a small triangle. Clicking the header (or
  Enter/Space on it) opens the whole block and folds it again; blocks under the
  threshold keep the plain label, and the official copy button is untouched.
  Lives in Chat Polish, so `claudeChatKit.chatPolish: false` turns it off with
  the rest of the typography.
- Highlighted code now gets the `hljs` class the theme variables hang off. The
  official element carries only `language-*`, so the token colours had nothing
  to resolve against and could fall back to the inherited foreground.

### Changed

- The back-to-latest control is now a bare circular arrow button — no text.
  The new-message count still exists, but only where it costs nothing: the
  tooltip and the screen-reader label ("3 new messages — jump to the latest").

## [0.11.3] - 2026-10-26

### Fixed

- **Back to latest was parked behind the composer.** The official layout keeps
  the scroll region at full height and paints the input over its last stretch
  (the message list ends with a spacer of the composer's own height), so
  anchoring the pill to the bottom of the transcript put it underneath the
  input. It now measures the composer sibling and floats above it; when that
  element cannot be found it keeps a 100px clearance from the box bottom, so
  the pill is visible either way.

## [0.11.2] - 2026-10-26

### Added

- **Back to latest.** The official transcript follows new output on its own
  but gives you no way back once you scroll up. Leaving the bottom by about a
  screen now raises a small pill over the bottom of the message area; it counts
  the replies that arrived meanwhile (`3 new messages`, or `Jump to latest`
  when nothing new) and glides to the end on click, Enter or Space. The count is
  taken relative to the row that was on screen when you left, falling back to
  the departure row count if React unmounts that row; a transcript too short to
  scroll never shows it, and it stays out of the way until you are a full screen
  away, so a small nudge does not make it flicker.

## [0.11.1] - 2026-10-26

### Fixed

- The card's `+N -M` counts vanished for any turn whose files were committed
  before the card painted. They were computed by asking git for the difference
  against `HEAD`, so a committed file is "unchanged" and the row went blank — a
  card that says "changed files" and then shows nothing. The hook now counts
  the turn itself, from the tool inputs it already sees: an `Edit` reports only
  the lines that actually differ (shared head and tail stripped, so a one-line
  tweak inside a 100-line block is `+1 -1`, not `+100 -100`), `Write` reports
  its content, `MultiEdit` sums its edits, and repeated edits to one file add
  up. Those numbers ride in the fence (`add`/`del`) and paint with the card.
  Git against `HEAD` is still the fallback for files the hook could not count
  (a Bash edit, a file touched outside the turn) and only runs for those.

## [0.11.0] - 2026-10-26

### Added

- **Tool calls collapse to one line** (`claudeChatKit.compactToolRows`, default
  on). The official renderer keeps every tool call's body — the input grid and
  the output preview — open, so ten calls fill the panel before the answer
  starts. Each call now shows its header (name plus the argument the official
  header already carries) and a muted one-line excerpt of the output; a click,
  Enter or Space opens the full record. Calls that are still running have no
  body yet and stay as they are, the collapsed/expanded choice is remembered
  per row across React re-renders (matched by content, capped at 300 entries),
  and the whole pass is idempotent. Matching is by class prefix
  (`toolSummary_`, `toolBody_`), so a per-build hash does not break it; if the
  official markup changes shape the pass simply finds nothing and leaves the
  transcript untouched. Requires a reload after changing the setting.

### Changed

- The node suites live under `test/` with a runner (`npm test`) and a preview
  page that screenshots the rail and the tool rows against a stand-in
  transcript; they used to sit in `/tmp` and would have been lost on reboot.

## [0.10.1] - 2026-10-26

### Fixed

- A turn that changed files could end with its answer repeated. The Stop hook
  asks the model for the ```changed-files fence through `additionalContext`,
  which re-wakes the model **after** the answer has already been delivered; the
  old wording ("at the end of this reply") read as a fresh request, so the
  whole reply was restated before the fence. The injected message now says it
  is an automated payload, that the reply is already delivered, that it must
  not be repeated, and that the fence is the only expected output. The extra
  wake-up itself is still there; removing it (card payload read from the hook's
  state instead of echoed by the model) is tracked as the next change.

## [0.10.0] - 2026-10-26

### Added

- **Review diagnostics** (`claudeChatKit.reviewDiagnostics`, default on): each
  changed hunk of a review becomes one Information diagnostic on the new side,
  source `Claude Chat Kit`, so the changes are clickable from the Problems
  panel. Hunk headers are read with `git diff -U0`, capped at 40 per file and
  600 per review, and the collection is cleared at the start of the next
  review. Deletion-only hunks anchor at the line before the removal and quote
  the removed line.
- **Explorer badges** (`claudeChatKit.fileDecorations`, default on): files
  edited in the current turn carry a `C` badge in the Explorer. The list comes
  from the plugin hook's own state
  (`~/.claude/hooks/.changed-files-state/<session>.json`): entries newer than
  the `reported` high-water mark of the last Stop, ignoring anything older than
  six hours. Watched with `fs.watch` plus a five-second poll, so a turn's files
  clear as soon as the next turn is reported.
- **The rail is navigable from the keyboard.** It is a single tab stop;
  `j`/`k` and the arrows walk the turns, `Home`/`End` and `⌘`/`Ctrl` + arrow jump
  to the ends, and the focused bar shows its brief. Turns already reached fade,
  so unvisited ones stand out.
- **Compaction divider in the rail**: the splice reports how many recovered
  prompts it prepended, and the rail draws a dashed break after them, so the
  recovered half is visibly separate from the post-compaction turns.
- **Restored turns list their tool calls** in the fallback block: one muted
  line per call (`Read src/a.ts`). The spliced records still carry text and
  thinking only, so nothing renders as a tool that never finished.
- `Chat Kit: Doctor (Anchors, Generation, Backup)`, the same report as
  **Check Compatibility**, now also printing the patch generation on disk
  versus the one this build writes, whether `index.js.ccbak` is still pristine,
  and the state of all six settings.

### Changed

- The webview bridge no longer patches the `sendRequest` anchor. Current builds
  minify that method's default argument to a fresh identifier every release, so
  the anchor only ever matched by luck and a miss produced a warning on every
  activation. The bridge now lives on `requestInit`, which is stable and runs
  before any transcript card can be clicked; the old marker is still stripped
  from existing installs. Patch generation is `gen10`.

## [0.9.0] - 2026-10-26

### Added

- **Compaction no longer loses the transcript.** For a session file over 5 MB
  the host returns only the post-compaction tail to the view, which is why a
  long session reopened with its earlier half missing. The webview now wraps
  `getSession` and splices the missing pre-compaction turns in front of the
  returned messages, so React renders them as ordinary messages with their own
  timestamps. Turns already present are matched by uuid and never duplicated,
  and a short session is untouched.
- **Earlier conversation** (fallback): if rows are still missing, a collapsed
  block above the first visible turn lists what is left — speaker, timestamp,
  text, fenced code kept as code — read back from the same file. It hides
  itself as soon as the view has everything. Display-only: the model still
  works from the compaction summary.
- New host RPC `cc_history` resolves the current channel's session id and
  parses `~/.claude/projects/<project>/<session>.jsonl`: subagent sidechains,
  the compaction summary and tool results are skipped, and user lines are kept
  only when `origin.kind` is `human`, so slash-command expansions and hook
  output never show up as things you said. Parsed once per file revision
  (mtime + size) and capped at 300 messages / ~120 KB, newest first.
- `claudeChatKit.history` (default on) turns the whole recovery off; it is read
  per request, so no repatch or reload is needed. Below the official 5 MB line
  the host skips the work entirely, because the view already has everything.

### Performance

- Recovery reads backwards from the end of the transcript in 256 KB chunks and
  matches lines as bytes before decoding them, stopping once the whole lost half
  is collected or 600 messages / ~400 KB are (the transcript's own row ceiling).
  A 17 MB session costs ~180 ms of async I/O on the first open (vs ~270 ms of
  blocking read + full parse before) and ~0.5 ms from the size + mtime cache
  afterwards. Nothing is parsed per render.
- The response carries the transcript records only; the fallback block builds
  its rows from them instead of a second copy of the text (68 KB instead of
  129 KB for the same session).
- The rail repaints only the bars whose length or colour changed, so pointer
  movement over a 600-turn session rewrites five elements instead of 600.

- **Turn rail**: one short bar per prompt on a lane down the left edge of the
  transcript. Bars share their left edge and vary in length, and the pointer
  raises a wave across the two bars next to it, so the column reads as a
  stair-step ramp you can scan rather than a uniform stack of dashes. The lit
  bar is the turn at the top of the view and follows your scroll; clicking a
  bar scrolls that turn to the top; hovering (or tabbing to) a bar opens a
  brief card — `Turn N of M`, the prompt's first line as a title, the rest as a
  three-line excerpt. The rail is centred in the panel and capped at 64% of its
  height, and a session with more turns than that band holds scrolls the lane
  inside it (no scrollbar) while keeping the current turn in view. Lane width,
  bar length and wave peak are picked from the room the panel actually has
  (full / compact / edge), so a narrow sidebar keeps a usable hit area. It
  appears only when the transcript has two or more turns, follows React
  re-renders, and is removed with the transcript.

### Changed

- The webview gained `window.__ccHistory`, a `getSession` wrapper that splices
  recovered records into the transcript, and a channel-id capture in
  `requestInit` so a history request can name its session. Patch generation is
  `gen6`; existing installs upgrade in place.
- The standalone cleaner knows the gen6 marker and both early hooks, so a
  bundle patched by this version strips back to pristine.

## [0.8.0] - 2026-10-26

### Changed

- Renamed from **Claude Changed Files Card** (`claude-changed-files-card`) to
  **Claude Chat Kit** (`claude-chat-kit`). Everything that changes the chat
  window lives in this extension, so one extension owns the host patch and two
  extensions can never re-patch `extension.js` against each other.
- Settings moved to `claudeChatKit.*` and commands to `claudeChatKit.*`. An
  explicit value under the old `claudeChangedFilesCard.*` keys is carried over
  once on activation and the old keys are removed.
- The Claude-side plugin is now `claude-chat-kit@personal`. On activation the
  pre-rename plugin's marketplace entry, cache copy, install record and enabled
  flag are removed, so two hook registrations never run side by side.
- The standalone cleaner is now `~/.claude/hooks/chat-kit-cleanup.cjs`; it also
  removes pre-rename artifacts and deletes the old helper.
- Patch markers keep their historical `cc-cf-*` / `cc-changed-files-card-*`
  spelling: they are on-disk anchors for already-patched bundles, not names.

## [0.7.0] - 2026-10-26

### Changed

- Card rows show `+12 -3` line counts instead of Modified/Written/Deleted
  badges, colored with VS Code's git-decoration theme colors; the header
  carries the totals. Deleted files keep a struck-through name. Counts come
  from a new host RPC (`cc_stats`, `git diff --numstat` against `HEAD`), so
  edits made through `Bash` or by hand are included too.
- Clicking a row opens the file again. Each row has its own **Review**
  button for that file's diff, so a single file no longer needs the header
  button. A one-file review opens as a plain two-way diff, so the multi-diff
  file navigator only appears when it actually helps.
- The header no longer carries a file icon.

## [0.6.1] - 2026-10-26

### Changed

- Clicking a file row now opens that file's own diff against `HEAD` instead
  of just opening the file. The row was the only thing a reader reaches for,
  so the review is no longer hidden behind the header button. A trailing icon
  (or Cmd/Ctrl/Alt-click) still opens the plain file, and deleted files get
  their diff too.
- Review turns on VS Code's multi-diff file list
  (`multiDiffEditor.experimental.fileList`), which gives the panel a
  clickable list/tree of the changed files instead of one long scroll. The
  setting is only written when you have not configured it yourself, is
  recorded, and is removed again when the feature is disabled or uninstalled.
  Opt out with `claudeChangedFilesCard.reviewFileList`.

### Fixed

- A file with no diff (unchanged since `HEAD`, binary, or over 2 MB) opened
  nothing at all. The host now reports how many diffs it opened and the card
  falls back to opening the file, so the click never does nothing.
- The host half can be upgraded across snippet changes: removal cuts from the
  marker to the anchor it was inserted before instead of matching the exact
  text an older build wrote.

## [0.6.0] - 2026-10-26

### Added

- **Review** action in the changed-files card header when a turn changed two
  or more files. It opens every listed file in VS Code's native multi-diff
  editor: the old side comes from `git show HEAD:<path>`, the new side from the
  working tree. Because the content comes from the repository rather than from
  the chat, files changed through `Bash`, `Write`, or any other tool are all
  included. A file outside a repository, or one larger than 2 MB / binary, is
  reviewed as an addition or skipped rather than blocking the whole call.
  This is a HEAD baseline, not a per-turn snapshot: uncommitted changes from
  earlier turns in the same file are included.
- The review needs a second, much smaller patch in the official extension's
  **host** bundle (`extension.js`): one RPC case plus the git helper. It has
  its own markers and `extension.js.ccbak`, and is removed by the same
  toggle/restore commands.
- Early `requestInit` anchor installs both webview bridges as soon as the
  connection starts, so click-to-open and Review work in a resumed session
  before the first prompt is sent.
- A patch-generation marker upgrades an existing 0.5.0 patch exactly once
  instead of treating it as already current.

### Changed

- The review no longer depends on the official `sessionDiffs` /
  `file_updated` plumbing. In Claude Code 2.1.310 that plumbing is dead: the
  CLI does not emit `file_updated`, the host never registers the handler, and
  `getSessionDiffs` is a stub, so `openSessionDiffs` can only open an empty
  editor.

### Fixed

- Re-applying or disabling no longer copies the pristine `.ccbak` over the
  live bundle. The patch now removes only its own segment and preserves
  another extension's append-only patch (for example, claude-ui-tweaks); the
  backup remains a fallback when a surgical splice cannot get a clean
  baseline.
- Our tail is inserted **before** claude-ui-tweaks' end-anchored segment, not
  after it, so that extension's own disable/update splice keeps matching.
- A partially applied patch now reports its missing anchors, and the
  **Re-apply** command forces a fresh attempt instead of skipping because the
  generation marker is already present.
- The webview bridges are re-bound on every connection, so a CLI restart does
  not leave Review calling a closed transport.
- The standalone cleaner strips both bundles, including patches written by
  earlier versions (0.2 `??=` bridges, 0.5 `sessionDiffs` markers), and keeps a
  foreign append-only segment intact instead of restoring the stale
  `webview/index.js.ccbak`.

## [0.5.0] - 2026-10-24

### Added

- Initial public release.
- Collapsible **本轮修改文件（N）** card at the end of each Claude Code chat
  turn in the VS Code native UI. The card lists every file changed by
  `Write | Edit | MultiEdit | NotebookEdit` since the previous card in the
  same session, shows a colored status badge per file, opens the file when a
  row is clicked, and stays collapsed by default.
- Stop and PostToolUse hooks delivered as the `changed-files-card@personal`
  Claude Code plugin, installed into the user's local directory marketplace
  and enable/disable-able from Claude's own plugin UI.
- Anchor-gated, append-only patch of the official `anthropic.claude-code`
  webview bundle, with a pristine `webview/index.js.ccbak` backup and a
  surgical strip path when no backup exists.
- Chat Polish (on by default): real syntax highlighting through bundled
  highlight.js v11 (BSD-3-Clause) for roughly 25 common languages with
  theme-aware token colors, a language label on each code block, restrained
  panel-tuned typography, and compact scrollable tables. Assistant messages
  only; user bubbles and tool rows are untouched.
- Commands: Toggle Enabled, Toggle Chat Polish, Re-apply After an Official
  Extension Update, and Disable and Restore Everything.
- Standalone cleanup helper at `~/.claude/hooks/changed-files-card-cleanup.cjs`
  for removing both halves after the VSIX is gone.
- Automatic migration away from the pre-0.2 direct `settings.json` hook
  registrations.
