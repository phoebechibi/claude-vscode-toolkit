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

Also shows the cache hit rate: cache reads over the whole prompt (uncached
input, cache reads and cache writes), main conversation plus subagents. This is
the token-weighted figure Claude Code's `/cost` and router dashboards report,
so the two are comparable; the tooltip keeps the mean of the per-request rates
for "what a typical request hit", along with the main/subagent split.

### How the turn-stats rows are measured

An assistant record's timestamp marks the **end** of the stream, not its first
token. That is why the transcript cannot yield a TTFT — real time to first
token needs a streaming or telemetry source. The transcript does give exact
request boundaries: the `api-request` record is written when the call is sent,
and the message's final record closes it.

```
api-request             --model request-->  final assistant record
final assistant record  --tool execution-->  tool_result
final assistant record  --you thinking-->   your next prompt
everything else         --idle-->            remainder
```

- **Model time** is the request interval: `api-request` to the message's final
  record, falling back to the triggering record for transcripts that predate
  `api-request`. It covers every request and includes prompt processing.
- **Tool time** is the execution interval. A `user` record is only a tool result
  if it carries a `tool_result` block or a sibling `toolUseResult`; a plain
  string is your own prompt.
- **Your time** is the interval between the final assistant record and your next
  prompt, for gaps up to ten minutes.
- **Idle** is the complement of the three rows above. It absorbs gaps over the
  per-turn sanity caps (a long absence, a closed laptop), records outside a
  turn, and the local time before a request is sent. Model + tool + your time +
  idle equals Elapsed.

A request longer than an hour, a tool wait longer than an hour and a human gap
longer than ten minutes are treated as clock jumps; the time is not lost, it
lands in Idle. The previous build dropped those intervals entirely, so most of
a long session's wall clock had no row.

The distinction between tool time and your time matters: on a real 22-hour
session the old code reported 2h14m of "tool time", of which **1h26m was the
user typing**. An earlier build also measured generation by summing
`thinkingDurationMs`, which is sparse and is not wall-clock generation time.

**Response** is a decode estimate: how many output tokens the model emitted per
second *while it was emitting*, not how many the whole request time bought.
Every request first processes its prompt, and on a long session that prompt is
150–250K tokens and takes about ten seconds, while the median reply is a few
hundred tokens and streams in two or three. Dividing the session's output by
its request time therefore measures prompt processing as much as generation:
one 26-hour session read **50 tok/s** end to end while the same session's
thinking intervals read **113 tok/s**, and the fitted per-request slope read
**111 tok/s**. The aggregate also falls as the context grows, which is why the
same session read 76 tok/s over its first hundred requests and 35 over its last
sixty even though the model was no faster or slower.

The estimate is taken, in order of preference, from:

1. **Thinking intervals** — `output_tokens_details.thinking_tokens` over
   `thinkingDurationMs`. This is the CLI's own wall-clock timing of emission, so
   it is used whenever the measured requests carry at least 20% of the
   session's output (and at least 20 requests). Below that coverage the sample
   is not representative — one session's 28 thinking requests carried 1% of its
   output and read three times the fitted rate.
2. **A per-request fit** — least squares of request duration on output tokens,
   after dropping the 10% of requests that bought their output most slowly. The
   intercept is the request's fixed cost (prompt processing) and the slope's
   reciprocal is the marginal cost of one more token. Trimming before fitting
   matters: a stalled retry or a congested afternoon makes a request slower
   without making it longer, and even two such points can flip an unfiltered
   slope negative. At least 20 requests are needed, and a fit outside 5–5000
   tok/s is reported as no estimate.
3. **The end-to-end rate** (output over request time) — only for a session with
   at least 20 requests and neither measurement. Below that the row shows an em
   dash rather than a near-zero speed.

The end-to-end figure stays in the row's tooltip for comparison, since it is the
number earlier builds showed. **Whole turn** divides output by request time plus
tool execution, i.e. what you actually waited for per turn; it stays end-to-end
on purpose. The estimate covers the main conversation only; subagent generation
is counted inside tool time and shown per subagent.

### The live figures

**Latest Rate** and **Recent (10)** answer a different question: is it slow
*right now*. The session figures above weight every request ever sent, so a
session that runs at 150 tok/s and falls to 40 on a congested afternoon still
reports something in between, and an agentic session lasts long enough for that
to matter.

Both come from requests that timed their own thinking — the same measurement
Response prefers. Latest Rate is the newest such request; Recent (10) pools
thinking tokens over thinking time across the last ten requests. A thinking
interval shorter than half a second is not trusted: some providers deliver a
buffered thinking block in one burst, which records a span of a few
milliseconds for a real token count and would read as thousands of tokens per
second. Those requests are skipped, and the newest one that measured a
believable interval is quoted instead. A session that
has not made that measurement yet — a new conversation, or a model that reports
no thinking tokens — is not left blank: the newest request's end-to-end rate,
the window's end-to-end rate and the session's output-over-request-time are
shown instead, each labelled in its tooltip as including prompt processing. A
rate under one token per second renders as an em dash rather than a figure.

No per-request correction is applied to requests that did not time their
thinking. Subtracting an estimated prefill from a request's total time was
tried and removed: the interval from the `api-request` record to a message's
first assistant record is prompt processing only when the reply starts with
text — when it starts with a reasoning block, that interval is the block
itself, and nothing in the timestamps separates the two. The correction ended
up explaining seconds that were never prefill and overstating the rate, and a
live speed that is wrong is worse than none.

A rate can also come out above the model's physical maximum, and then the
number is capped at that model's rated speed. The token counts in the
transcript are the serving gateway's, not the model's own: a router in front of
a third-party model counts with its own tokenizer, and on a real
`deepseek-v4.1-flash` session every estimator — the thinking pool, the
regression, and the response-window method used by the coralline statusline —
agreed on ~295–305 tok/s where the model is rated at ~220. Since no arrival
time can exceed the model's emission rate, the displayed figure is clamped at
the rating and the tooltip says the transcript's counts overstate it. The
rating is not something the transcript can supply, so it is the
`claudeContextPanel.ratedOutputSpeed` setting
(`{"deepseek-v4.1-flash": 220}`): a model without an entry is shown at its
measured rate, so switching models costs one settings line rather than an
extension release. This is the same compromise other transcript-based tools
make; for Claude Code, hook-based tools such as llm-speed-bench can only
report turn-level `tokens ÷ total seconds`, which understates decode because
it includes prompt processing, and statusline tools that do report a decode
rate rely on the thinking block's recorded duration the same way this panel
does.

**Tokens** is the whole session's consumption: every request's uncached input,
output, cache read and cache write, plus the subagent transcripts the session
spawned. It is *not* a context size — each request re-reads the whole
conversation, so the figure grows every turn. Hover (or click to pin) for the
split between main transcript, subagents and the cache. **Requests** and
**Cache** likewise cover every API request, main and subagent; their tooltips
show the split, and **Cache** is token-weighted (cache reads over uncached
input, reads and writes), so its figure matches `/cost` rather than the mean of
each request's rate. The **Context** row shows the live figure for the most
recent *main* request.

### The stream opener is not a measurement

Claude Code 2.1.32x writes the first record of a streamed reply with a
placeholder usage object: `input_tokens` set to the request's whole prompt,
output and cache zero, and no `stop_reason`. It is not a measurement — on a
session that opened every request this way the placeholder equaled the
cumulative prompt, and the live Context bar jumped to a multiple of the real
window (970K / 97.0% on a conversation that was 286K / 28.6% at that moment).
The parser therefore ignores a record with no `stop_reason` and nothing but
input tokens, and the final record of the same message — which always carries
`stop_reason` (the value may be `null` on an interrupted stream; the key marks
the final record) — supplies the figures. Token Usage applies the same rule,
which is why its on-disk cache was versioned: a cache built before this fix
holds the inflated totals.

### Colours

Only metrics with an intrinsic good→bad direction are coloured, using VS Code's
theme chart palette so it adapts to light/dark and any installed theme:

| Metric | 🟢 good | 🔵 ok | 🟡 warn | 🔴 bad |
|---|---|---|---|---|
| Context used | < 60% | — | 60–85% | ≥ 85% |
| Cache hit rate | ≥ 70% | 50–70% | 30–50% | < 30% |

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
- elapsed, model time, tool time, idle, token rate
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

