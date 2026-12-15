# Limitations

Known limits and the fallbacks when something is unavailable.

## Known limitations

- The 6-way split is an estimate and will not match an exact figure line for line.
- MCP servers injected by the IDE integration itself (`claude-vscode`) are not
  written to any config file and are therefore not counted in Context sources.
- Two transcript fields are unreliable and are therefore not shown:
  `output_tokens_details.thinking_tokens` is always 0 in this build, and
  `cache_creation_input_tokens` was 0 for every request observed.
- A request, tool wait or human gap longer than its sanity cap (one hour, one
  hour, ten minutes) is treated as a clock jump or a closed laptop. The time is
  not dropped: it lands in the **Idle** row, so model + tool + your time +
  idle equals Elapsed. See [measurement.md](measurement.md).
- Claude writes each assistant message several times as the stream redraws
  (same `message.id`, different `uuid`, identical usage). All totals are deduped
  on `message.id`; without this, totals inflate about 2.8x.
- Depends on the on-disk layout of `~/.claude/` and VS Code's
  `workspaceStorage`. If either changes, the panel reports a parse error rather
  than showing invented numbers.
- The usage views (Context and Token Usage) are read-only. Every editor the
  extension opens — Subagents, Skills, MCP, Hooks, Commands, Plugins and the
  Computer Use / Browser Use pages — writes files by design; deletions are
  confirmed before they happen, and none of them touches your credentials.
- Network access is three explicit, non-session-data requests: the public
  model-price list (`claudeContextPanel.pricingFetch`, on by default, one GET
  per refresh period), remote marketplace catalogues only when you open or
  refresh them, and npm version checks only when you open the Computer Use or
  Browser Use pages. Turning `pricingFetch` off stops the price pull; it does
  not turn the other two off. No request carries session data or identifiers.
- Pinning is manual and intentional: while pinned, switching tabs does not
  change the panel. The panel says so in a warning box, and the picker offers
  "Follow active tab again". A pin to a session that has since exited is
  dropped automatically on the next refresh.
- Model window size comes from a per-family table (Opus/Sonnet 5.x, Haiku 5.5
  and Fable are 1M; Sonnet 4.5 and Haiku 4.5 are 200K). An unrecognised model
  falls back to 200K and the header's info popover says the window was
  assumed. An explicit `[1m]` suffix always wins.
- Cost is priced per request at that request's own model rate and summed, so a
  session that changes models is costed correctly. When a model has no
  published price the panel says the figure is partial rather than guessing.

