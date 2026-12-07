# Session detection

How the panel decides which session to show.

## How it finds the session

In priority order:

1. **The active tab.** The extension reads `vscode.window.tabGroups` and picks
   the focused tab when its input is a `TabInputWebview` whose `viewType`
   contains `claudeVSCodePanel` — the same test the official extension uses.
2. **The official sidebar's selection**, read from workspace state
   (`memento/webviewView.claudeVSCodeSidebarSecondary` → `sessionID`).
3. **The busiest live session** for the current workspace, from
   `~/.claude/sessions/*.json`.

`TabInputWebview` does not expose the session id at runtime, but VS Code
persists each webview tab's own state (`state.sessionID`) in the editor memento,
and that is the primary binding now: it distinguishes two tabs both titled
"Claude Code" and survives a rename. The tab's title against the official
extension's `panelTabSessions` is the fallback, with inferred titles excluded
(the official extension does the same) and the resolved id validated against
the live session records. If several tabs remain genuinely ambiguous the panel
says so and asks you to pick one. Use the list button in the panel's title bar
(*Select Session Manually*) to pin a session manually; pinning disables
auto-following until you choose "Follow active tab again".

VS Code can keep **two storage directories for one workspace folder** — an
abandoned copy survives a retargeted folder or a copied profile, with its own
stale `state.vscdb` inside. The panel reads the most recently written one; an
abandoned duplicate lists last week's tabs and last week's session ids, so a
tab opened today has no binding there. That used to send resolution down to
"the busy session" after every tab switch, which in a workspace running
headless `claude -p` jobs meant the panel showed that run instead of the tab
on screen.

Headless runs are skipped by the busy/live fallbacks entirely: `claude -p` and
SDK callers record `entrypoint: "sdk-cli"` and can be the busiest session in a
workspace while they work, but they have no tab behind them and are never what
the user is looking at. An interactive terminal `claude` (`entrypoint: "cli"`)
is still a real conversation and stays followable.

## A blank tab is an empty panel

A focused Claude tab whose session cannot be identified is treated as a
**blank conversation**, and the panel clears. It does not fall through to the
busy or most-recent live session — doing so showed the previous conversation
on every freshly opened "New session" tab. The snapshot carries
`emptyConfirmed` in that state, so the webview clears on the first refresh
instead of holding the previous frame for a second tick (the one-tick hold
remains for transient focus gaps, such as a window opening or closing).

The single exception is a **rename in flight**: Claude updates a tab's label
from the conversation's generated title before persisting the tab → session
binding, so for a moment the label names a real session that nothing else
identifies. When the label equals exactly one live session's transcript
`ai-title` (and is not the default "Claude Code"), that session is shown
instead of an empty panel. A tab titled "Claude Code" is never matched this
way, since that title is every fresh tab's default.

## The session name in the header

The header shows, in order: the CLI's generated title from the transcript's
last `ai-title` record — the same name the official tab and session list use —
then the tab title, then a name you chose for the session. The live session
record's own `name` is skipped unless `nameSource` says a human set it, because
it is otherwise a derived slug (`<project>-<2 hex>`, e.g.
`claude-vscode-toolkit-3c`) that reads as a bare identifier. With none of those
available the header falls back to the short session id.

The picker labels use the same rules (a real tab title first, since it may be a
rename you chose), and a session with no title anywhere falls back to its short
id.


