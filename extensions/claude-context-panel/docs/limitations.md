# Limitations

Known limits and the fallbacks when something is unavailable.

## Known limitations

- The 6-way split is an estimate and will not match an exact figure line for line.
- MCP servers injected by the IDE integration itself (`claude-vscode`) are not
  written to any config file and are therefore not counted in Context sources.
- Two transcript fields are unreliable and are therefore not shown:
  `output_tokens_details.thinking_tokens` is always 0 in this build, and
  `cache_creation_input_tokens` was 0 for every request observed.
- Gaps longer than 600s are discarded as clock jumps or a closed laptop, so
  model/tool/human time sums to somewhat less than elapsed on a session that
  was left open overnight.
- Claude writes each assistant message several times as the stream redraws
  (same `message.id`, different `uuid`, identical usage). All totals are deduped
  on `message.id`; without this, totals inflate about 2.8x.
- Reads only. It never touches your credentials. Its only network call is the
  public model-price list (`claudeContextPanel.pricingFetch`, on by default):
  one GET per refresh period, no session data or identifiers, cached on disk.
  Set it to `false` to keep the extension entirely offline.
- Depends on the on-disk layout of `~/.claude/` and VS Code's
  `workspaceStorage`. If either changes, the panel reports a parse error rather
  than showing invented numbers.
- Only the usage panel is read-only; the Subagents and Skills editors write
  files, by design. Deleting an agent or skill is confirmed before it happens,
  and neither editor touches your credentials.
- Pinning is manual and intentional: while pinned, switching tabs does not
  change the panel. The panel says so in a warning box, and the picker offers
  "Follow active tab again". A pin to a session that has since exited is
  dropped automatically on the next refresh.
- Model window size comes from a per-family table (Opus/Sonnet 5.x, Haiku 5.5
  and Fable are 1M; Sonnet 4.5 and Haiku 4.5 are 200K). An unrecognised model
  falls back to 200K and the footnote says the window was assumed. An explicit
  `[1m]` suffix always wins.
- Cost is priced per request at that request's own model rate and summed, so a
  session that changes models is costed correctly. When a model has no
  published price the panel says the figure is partial rather than guessing.
- Reads only. It never touches your credentials. Its only network call is the
  public model-price list (`claudeContextPanel.pricingFetch`, on by default):
  one GET per refresh period, no session data or identifiers, cached on disk.
  Set it to `false` to keep the extension entirely offline.

