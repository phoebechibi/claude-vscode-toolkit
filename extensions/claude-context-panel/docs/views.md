# Views

What the views show and how each section is sourced.

## What it shows

**Context** — current context size as a share of the model's window. The bar is
the six-way split stacked in each category's colour (the same swatches the rows
below carry), so a band names itself; the percentage turns amber past 60% and
red past 85%.

**Context windows** — the six-way split of what is occupying the window, sorted by share, a **Memory files** disclosure in that list (aligned with the categories, above the cache footnote, collapsed by default; sourcing below), and the token-weighted cache hit rate (cache reads over the whole prompt, main and subagents; the per-request mean is in the tooltip). The table and the measurement notes are in [measurement.md](measurement.md).

**Turn stats** — the live figures (Latest Rate, Recent (10)), a session-wide
decode-rate estimate, the whole-turn rate, elapsed, model time, tool time,
*your* time, idle, tokens in/out, cache hit rate, cost and request count. The
collapsed badge carries Latest Rate; expanded it hides, since the Latest Rate
row already shows that figure with its tooltip.

**Context sources** — the skills enabled for the session, including ones
enabled plugins contribute (active out of found, counted the way the Skills
editor counts them; the tooltip gives the narrower number the model is shown),
MCP servers from user/project config and enabled plugins (active out of
defined), and plugins enabled out of installed.


## Token Usage page

The status-bar item asks about today in the active workspace; the editor page
is a machine-wide aggregate, not a session view. Both read one scan of every
`.jsonl` under `~/.claude/projects` — main session transcripts plus direct and
workflow subagent transcripts — and group unique assistant requests by the
local date of their record timestamp. The status bar selects the Claude project
directory whose escaped cwd matches the workspace root; clicking it opens the
page, which includes every project.

Each request contributes input, output, cache-read and cache-write tokens. A
request is priced at the model that actually served it, using the same table as
the Context view. The page's **Fresh** chart mode excludes cache reads, which
dominate a heavy agentic workload and make the raw total hard to compare by eye.
A model with no price still counts toward tokens but adds no cost, and the page
says so rather than presenting a partial total as complete.

The heatmap has three modes: **Daily** shades each
cell by that day's tokens; **Weekly** makes each column a bar whose height is
the week's total; **Cumulative** makes each column a bar whose height is the
running total through that week. Weekly and cumulative bars are drawn with the
same seven-row grid, so the busiest week is always seven cells tall.

A transcript's contribution is cached with the file's size and mtime. A file
that has not changed is not reopened; one that grew during this process is read
from its last complete line; one that changed while VS Code was closed is read
whole, because the cache stores totals rather than the message ids append
parsing needs. Only token counts are cached, so a price change reprices the same
counts. Tool calls are deduplicated by `tool_use` id, and a streamed message
that appears more than once replaces its earlier contribution instead of adding
a second one. A day's session count is the union of record `sessionId` values
across the main and subagent transcripts.

## Subagents (Context view)

A Task subagent writes its own transcript under
`<sessionId>/subagents/agent-*.jsonl`; the main conversation gets only the
launch result until the subagent reports back. The **Subagents** section reads
those files incrementally, so a delegated task stays visible (running pulse,
live timer, requests, tokens, cost, context) while the main transcript is
still.

Clicking a subagent row opens that transcript in an editor — the same panel a
Workflow subagent gets, reading the same `agent-<id>.jsonl` (plus its optional
`.meta.json`) the row's figures came from. It is this extension's renderer,
not the official panel's read-only subagent transcript: that one lives inside
the official chat webview's agent map and has no command or URI an outside
extension could call.

The panel is live: the file is polled once a second and only the delta crosses
to the webview, so a running agent is followed as it works — pinned to the
bottom while the reader stays there, otherwise a "N new messages" pill counts
what arrived. Tool calls render as cards with the paired result folded inside
(eight lines first, the rest on ask, errors in the failure colour), thinking
blocks fold to a one-line preview, a streaming
assistant message's blocks are stitched back together (the jsonl appends one
line per content block, all under the same message id — a delta stream the
builder walks position-by-position, which also tolerates cumulative writers
and the id-less consolidation records some runs append on completion), Edit/Write carry a `+N −M` badge over a
tinted unified diff (the common head and tail of old/new are stripped, so the
rows are exactly what changed), a path a
tool named opens that file in the editor on click, and assistant prose
renders as markdown — marked, sanitized with DOMPurify, code blocks
highlighted by highlight.js, links routed back to the host to open in a real
browser. The renderer ships as `media-src/agent.ts`, bundled with the
markdown stack inline (licenses in `media/third-party-licenses.txt`), the
same pipeline the chat-kit extension uses for its webview payload, and the
rendering matches Chat Polish on purpose: the same type scale, code-block
chrome (language label, fold past 20 lines), curated highlight.js language
set and token palette, so a fence reads identically in the chat window and
here. Older panels' read-once behaviour is gone; the click is the only step.

A subagent row reads in three layers: what it is doing (description, and a live
timer while running or its token total once done), what it was configured as and
what it has spent (type, tier, requests, cost), and how full its context window
is (a bar and percentage). The type is the part that ellipsizes on a narrow
sidebar — the counts keep their space — and the tooltip carries every value in
full. The leading dot is the session dot's palette: green (pulsing) while
running, red for a failed or killed subagent, and grey once it finished or has
no completion notification.

A subagent row shows only its configured **tier** (`opus`, `inherit`), taken
from the subagent definition's frontmatter. The rest is in the row tooltip: the
spawn-time `model` override when the caller passed one, and the backend the
transcript recorded (`step-5-preview`, `deepseek-v4.1-flash`, …). The sibling
`.meta.json` only carries that spawn override (absent for subagents launched with
defaults), so it cannot answer either question on its own. When a router
switches backends between requests, the tooltip lists every backend with its
request count.

The section is a list, not a sum, for the metrics where summing is wrong:

- **Context** is per conversation. Adding a subagent's context to the main
  one would invent a number; each subagent's own context gets a line of its own
  in its row — a fill bar and percentage, toned like the Context bar at the
  top of the panel — with the absolute tokens and window in the row tooltip.
- **Model/Tool/Your time** is the main conversation's wall-clock split.
  Subagent runtime is nested inside the main tool time, so it is reported per
  subagent, never added again.
- **Tokens / Cost / Requests / Cache** are true totals, so they include every
  subagent.

A Task subagent that produced no completion notification and has been silent for
30 minutes is shown as "no completion recorded" rather than a live timer.

## Workflow and Background (Context view)

Two sections about what the session is *doing*, rather than what it has
accumulated. They live in the Context view because a background process you
forgot about is the kind of thing you notice while looking at the session's live
numbers, not while looking at its memory files.

**Both sections are hidden when empty.** A session that never started a
background process or ran a workflow shows no header for either — the sections
appear only once there is something in them, and then they are expanded, because
a running process is state you want to see rather than a summary you can opt
into.

### Workflow

A `Workflow(...)` run: a script that orchestrates many subagents. Distinct from a
background task, which is a shell process.

The transcript tells us *which* runs a session started; each run's subagents come
from the artifacts the runtime writes to

```
<project>/<sessionId>/subagents/workflows/<runId>/journal.jsonl
```

one line per subagent transition — `started` carries the label and phase, `result`
marks completion. A run is a three-level tree: the run, its phases, and each
phase's subagents. Collapsed it is one line — name plus done/total — matching how
the run reads in the CLI.

Status is derived, not recorded: no completion notification exists for these
runs, so a run is *running* while its session is live and any subagent lacks a
result, *completed* when every started subagent has one, and *incomplete* when it
stopped with subagents that never reported. A run whose directory is missing still
appears (from its launch) with no subagents, rather than vanishing.

Clicking a subagent opens its transcript in the live editor panel described
under Subagents above: the prompt it was handed, every tool call and the
structured result do not fit a 280px sidebar, and the raw `.jsonl` is
thousands of lines of repeated prompt.

### Background

Shell processes launched with `run_in_background`, reconstructed from the
transcript rather than a live process table. This is deliberately *not* every
background thing: delegated subagents (an `Agent` tool_use with
`run_in_background`) are excluded, because those are shown by Claude's own panel
and are not processes the user manages. This section is for a server, a watcher,
a long build, a data pipeline.

| Source | What it is |
|---|---|
| a `Bash` tool_use with `run_in_background` | a background shell task, labelled with the command |
| a foreground Bash result saying "did not complete within the Ns timeout and was moved to the background (ID: …)" | the same, auto-backgrounded by the tool timeout; a start record is created from the original command |

A task with a start but no terminal notification is **running** (pulsing ●). The
terminal status comes from the `queue-operation`/`<task-notification>` records
(`completed` ✓ / `failed` ✗ / `killed` ⊘), linked back via `task-use-id`; a
`TaskStop` result is the marker when no notification follows. Messages are
anchored at the start of the tool result because the same phrases appear inside
command output, where a substring match creates phantom tasks. A running task in
a session that has since ended is marked `no result` (◌), not shown as working.

**Stopping a task (■ button).** There is no supported API to stop another
launcher's background task: the CLI's `stop_task` control message only works
over the live stdio channel owned by whichever process launched it (the official
extension), and background shells do not persist a pid. So the button is
best-effort and OS-level, with several structural guards before any signal:

- candidate groups must be descendants of the session pid **and have a live
  group leader** (`pid === pgid`, the `zsh -c` wrapper whose argv contains the
  full command); a bare child interpreter can never name a group
- the session's own process group and the extension host's group are both
  excluded (multiple session CLIs share the VS Code helper group on macOS, so
  matching it could kill unrelated sessions)
- matching is on distinctive tokens with numeric boundaries (a port `8801`
  cannot match `188012`); generic commands (`python3`, `pytest`, `npm run`)
  score nothing; a tie or no unique winner yields no button
- the kill is locked to the **rendered snapshot's** session (a focus change
  between render and click cannot retarget it); the process tree is re-read
  fresh at click time; a modal confirm shows leader pid, pgid and the command;
  SIGTERM goes to the group, then SIGKILL, all async so the extension host is
  not blocked
- liveness is re-verified every few seconds so the button disappears when its
  process exits, and the session is only considered live when its pid answers
  signal 0 (a crashed CLI's stale `sessions/*.json` is not trusted)

macOS/Linux only; an unidentifiable or finished task shows no button.

## Memory files (Context windows)

A row inside the Context windows list — aligned with the category rows and
sitting above the cache footnote, because these files are part of what the
context is made of; collapsed until opened, since the split is what the
section is for. The row is omitted entirely for a project with no memory
directory and no loaded files.

**Which files were loaded** — the `instructions` attachment at the head of a
transcript lists every instruction file the session loaded, with
`type: "AutoMem"` marking the auto-memory ones. That is the authoritative
answer, and it beats listing the memory directory, which also contains files no
session loaded. Confirmed files come first with `MEMORY.md` on top and a filled
dot; the rest of the directory follows with a hollow dot, marked as not-loaded.
Each row shows the file's size (its write time lives in the row tooltip).
Clicking any row opens the file. The badge counts loaded / total.

The memory directory is resolved as
`~/.claude/projects/<escaped cwd>/memory`, where the escaping is **every**
non-alphanumeric character becoming a dash — `/Users/x/ai trading` is
`-Users-x-ai-trading`, with the space a dash. Escaping only `/` and `_` leaves
the space and the lookup silently finds nothing.

The Knowledge view that used to own this section — and the session's task list,
plan file and invoked-skills list — has been retired; those other three lists
are not shown anywhere in the extension now.

