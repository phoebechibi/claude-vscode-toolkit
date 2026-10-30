# Measurement

How the Context view measures each row, and which figures are exact.

## The six-way split

**Context windows** — the six-way split of what is occupying the window:

| Row | Source |
|---|---|
| Messages | derived from the session transcript, then rescaled to fit the window |
| System prompt | estimated |
| System tools | estimated |
| MCP tools | estimated |
| Skills | estimated |
| Meta context | estimated remainder |

Also shows the average per-request cache hit rate.

### How the turn-stats rows are measured

Claude writes a transcript record at three points in every turn, and an
assistant record's timestamp marks the **end** of the stream. That makes the
intervals disjoint, so the session's wall clock can be split without
double-counting:

```
trigger (tool_result / your prompt) --generation--> assistant record
assistant record --tool execution--> tool_result
assistant record --you thinking-->  your next prompt
```

- **Model time** is the generation interval. It covers *every* request.
- **Tool time** is the execution interval. A `user` record is only a tool result
  if it carries a `tool_result` block or a sibling `toolUseResult`; a plain
  string is your own prompt.
- **Your time** is the rest, reported separately so a long session's elapsed
  time has a visible owner.
- **Subagent waits** are tool time. An async Task subagent returns its launch
  result immediately; the completion arrives later as a `<task-notification>`,
  and the interval between those two machine records is time the session spent
  waiting, not time you spent typing.

The distinction matters: on a real 22-hour session the old code reported 2h14m
of "tool time", of which **1h26m was the user typing**. An earlier build also
measured generation by summing `thinkingDurationMs`, which only 22% of requests
carry and so under-reported model time by ~5x.

**TTFT** counts only tool-triggered turns. A turn you started yourself measures
how long you took to write the prompt, not model latency (measured: up to 136s).

**Response rate** is output tokens over generation time; **Whole turn** divides
the same tokens by generation plus tool execution, i.e. what you actually waited
for per turn.

**Tokens** is the whole session's consumption: every request's uncached input,
output, cache read and cache write, plus the subagent transcripts the session
spawned. It is *not* a context size — each request re-reads the whole
conversation, so the figure grows every turn. Hover (or click to pin) for the
split between main transcript, subagents and the cache. **Requests** and
**Cache** likewise cover every API request, main and subagent; their tooltips
show the split. The **Context** row shows the live figure for the most recent
*main* request.

### Colours

Only metrics with an intrinsic good→bad direction are coloured, using VS Code's
theme chart palette so it adapts to light/dark and any installed theme:

| Metric | 🟢 good | 🔵 ok | 🟡 warn | 🔴 bad |
|---|---|---|---|---|
| Context used | < 60% | — | 60–85% | ≥ 85% |
| Cache hit rate | ≥ 70% | 50–70% | 30–50% | < 30% |
| Median TTFT | ≤ 5s | ≤ 12s | ≤ 25s | > 25s |

Everything with no direction — durations, token totals, cost, request counts —
stays neutral, so colour never asserts something the number does not mean.
Values that are *not present* (a zero category, no MCP server) render as an em
dash, not a confident `0`.


## Performance

The transcript is parsed **incrementally** (`IncrementalTranscript`), the way
`scanner.ts` parses usage: each refresh reads only the bytes appended since the
last one and folds them into running state. An earlier version re-read and
JSON.parsed the whole transcript (up to ~16MB) several times on every refresh,
which is what made the panel feel slow; a refresh with no new bytes is now
sub-millisecond. Subagent transcripts under `<sessionId>/subagents/` are parsed
the same way, one incremental cursor per file. The process tree for the stop
button is read at most once per snapshot and shared across tasks.

The webview skips a repaint when the snapshot changed nothing visible, and
defers one while the pointer is over the panel. Rebuilding the tree under the
cursor used to drop `:hover` for a frame, which is what made the custom
tooltips flash once per refresh tick.


## Which numbers are exact, and which are not

Exact (read from `~/.claude/projects/<cwd>/<session-id>.jsonl`):

- context size, token totals (main transcript + subagents), cache hit rate
- elapsed, model time, tool time, TTFT, token rate
- skill and MCP server counts
- cost, main transcript plus subagents, when the model is priceable

The skill count follows the Skills editor: a skill counts as active unless
`skillOverrides` switches it off, so one whose frontmatter sets
`disable-model-invocation: true` still counts — it is enabled and runs as a
slash command. The row's tooltip reports the narrower number Claude Code
actually lists to the model and names the unlisted skills; those cost no
context until invoked, which is why the Skills *token estimate* below only
counts listed skills. Plugin skills are included under their `plugin:skill`
names, and the panel also shows how many are installed and how many are
switched off so the difference is visible.
MCP servers are merged from `~/.claude.json`, approved project `.mcp.json`
servers, and every enabled plugin's `mcp.json` / `.mcp.json`; a plugin server
whose name a user/project server already uses is not double-counted.

Estimated (shown in a dimmer grey than the exact rows):

- the System prompt / System tools / MCP tools / Skills / Meta context split

A dotted underline under a value means it carries a tooltip explaining how it
was measured. That underline is only an affordance, never a signal about
accuracy — accuracy is the colour alone.

The reason is that Claude Code does not write the system prompt, tool schemas,
skill bodies or MCP tool definitions anywhere readable. The transcript's
`api-request` record only carries `model`, `betas`, `max_tokens`, `thinking` and
`context_management`, and the `api-request-blob` record only the final user
message. So the six-way split cannot be recovered exactly; it is reconstructed
from enumerable static sources and scaled to the measured context total.

If you need the exact split, it is only available inside the running process.

