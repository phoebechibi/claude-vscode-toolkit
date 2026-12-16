/** Shared types for the Claude Cockpit extension. */

/** A session discovered on disk or via the tab tracker. */
export interface SessionInfo {
  sessionId: string;
  /** Project cwd the session belongs to. */
  cwd: string;
  /** Absolute path to the transcript jsonl, or null when not found. */
  transcriptPath: string | null;
  /** Human label: tab title, or first user message. */
  title: string;
  /** Whether a claude process reports this session as busy. */
  status: "busy" | "idle" | "unknown";
  /** How this session was located. */
  source: "tab" | "sidebar" | "process" | "manual" | "panelTab";
  lastUpdated: number;
}

/**
 * What the header's status dot shows: the three states this extension can
 * prove from the live process record alone. "Waiting for you" is deliberately
 * absent — an idle live process is indistinguishable from a permission prompt
 * here, so a blue dot would assert something we cannot see.
 */
export type SessionSignal = "running" | "error" | "stopped";

/** Aggregated usage counters over deduped assistant messages. */
export interface UsageTotals {
  /** Unique assistant messages counted. */
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheCreation: number;
  /**
   * Sum of the largest thinkingDurationMs seen per message (ms).
   *
   * Diagnostic only: the field is sparse and is not wall-clock generation
   * time — `timing.modelTimeSec` measures the request instead. Kept so the UI
   * can report how many requests carried the field.
   */
  modelTimeMs: number;
  /** Deduped messages that reported a positive thinkingDurationMs. */
  modelTimeSamples: number;
  /**
   * Sum of per-request cache hit ratios (divide by cacheHitSamples for the
   * mean). The panel's headline is token-weighted; this per-request mean is
   * what its tooltip calls "typical request".
   */
  cacheHitRate: number;
  /** Number of requests that contributed to cacheHitRate. */
  cacheHitSamples: number;
  /**
   * Cost in USD accumulated per model, keyed by model id.
   *
   * A session can switch models mid-flight (observed: 519 opus requests then 3
   * sonnet). Pricing the whole session at the last model's rate overcharges
   * the minority model, so each request is priced at its own rate and summed
   * here. Keys with a null value are models we could not price.
   */
  costByModel: Record<string, number>;
  /**
   * Requests served per model id, keyed the same way as `costByModel`.
   *
   * A router can switch backends between requests (observed: one subagent
   * split across step-5-preview, auto and hy4-preview), so "the" model is a
   * distribution, not a single value. Counts, not costs, decide the dominant
   * one — a cheap model would otherwise lose to an expensive minority.
   */
  requestsByModel: Record<string, number>;
  /** Model ids seen but not priceable, for the UI to say so. */
  unpricedModels: string[];
}

/**
 * One API request's usage, as accumulated in `ParseState.messages`.
 *
 * Claude writes the same message several times while it streams: an early
 * fragment with an all-zero usage object, then the final record with the real
 * (cumulative) usage. The entry therefore stores the *latest* values seen for
 * the id, and totals are adjusted by the delta on every redraw.
 */
export interface IngestedMessage {
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheCreation: number;
  /** Per-request cache hit ratio, or null when the denominator was zero. */
  cacheRatio: number | null;
  /** Tokens the request had to process before its first token (the prompt). */
  promptTokens: number;
  /** Largest `thinkingDurationMs` seen for this message, 0 when absent. */
  thinkMs: number;
  /** `output_tokens_details.thinking_tokens` for this message, 0 when absent. */
  thinkTok: number;
  /** `requestRef` of the API request that produced this message, when recorded. */
  requestRef: string | null;
  /** Timestamp of the message's final record, epoch ms (0 when unknown). */
  lastTs: number;
  model: string | null;
  cost: number | null;
  /** Index into ParseState.events, so a redraw can update its count and time. */
  eventIndex: number;
}

/** Token counters for one scope (main transcript or its subagents). */
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheRead: number;
  cacheCreation: number;
  total: number;
}

/** Usage consumed by subagent transcripts under `<sessionId>/subagents/`. */
export interface SubagentUsage extends TokenUsage {
  requests: number;
  files: number;
  /** Sum of per-request cache hit ratios (divide by cacheHitSamples for the mean). */
  cacheHitRate: number;
  cacheHitSamples: number;
  /** Priced cost of the subagent transcripts, or null when none was priceable. */
  costUsd: number | null;
  costByModel: Record<string, number>;
  unpricedModels: string[];
}

/** Where the effective price table came from. */
export interface PricingStatus {
  source: "builtin" | "file" | "cache" | "file+cache";
  overrideCount: number;
  /** Epoch ms of the last successful fetch, or null. */
  fetchedAt: number | null;
  userFile: string;
  fetchEnabled: boolean;
}

/** Cost of the whole session: main transcript plus its subagents. */
export interface CostBreakdown {
  /** Sum of the two, or null when nothing could be priced. */
  totalUsd: number | null;
  mainUsd: number | null;
  subagentsUsd: number | null;
  /** Priced cost per model, main and subagents merged. */
  byModel: Record<string, number>;
  unpricedModels: string[];
}

/** The Tokens row: main transcript plus the subagents it spawned. */
export interface TokenBreakdown extends TokenUsage {
  requests: number;
  subagents: SubagentUsage;
  /** Main + subagents. */
  grandTotal: number;
}

/** The last assistant message, which represents current context size. */
export interface LastUsage {
  inputTokens: number;
  cacheRead: number;
  cacheCreation: number;
  outputTokens: number;
  model: string;
  /** Backend model that actually answered, when it differs from `model`. */
  servedModel?: string;
  /** Context window size we assume for this model. */
  windowSize: number;
  /** True when the window size was assumed rather than known. */
  windowAssumed: boolean;
}

/**
 * Where a decode rate came from, so the UI can label it rather than presenting
 * every provenance as the same kind of measurement.
 *
 * - `fit` — regressed from this session's per-request durations and outputs
 *   (the normal case once a session has `DECODE_FIT_MIN_SAMPLES` requests).
 * - `thinking` — the requests that timed their own thinking: thinking tokens
 *   over thinking milliseconds. Direct, but only some requests carry it.
 * - `overall` — the aggregate output ÷ request time, used only for a session
 *   too short to fit and with no thinking measurement. It includes prompt
 *   processing, so it reads low.
 * - `none` — nothing measurable yet.
 */
export type DecodeSource = "fit" | "thinking" | "overall" | "none";

/**
 * Separates "how fast the model emitted" from "how long the request took".
 *
 * `rate` is null when no method produced a trustworthy figure; callers must
 * treat that as "unknown", never as zero. `overheadSec` is the fitted fixed
 * cost of one request (prompt processing included) and is 0 when no fit ran.
 */
export interface DecodeEstimate {
  rate: number | null;
  overheadSec: number;
  /** Requests behind `rate` (fitted pairs, thinking samples, or all requests). */
  samples: number;
  /** Mean prompt tokens per request, main conversation. */
  promptTokens: number;
  /** Output ÷ request time over the same requests, for comparison. */
  aggregateRate: number;
  /** Share of the session's output that sat in measured thinking blocks. */
  thinkingCoverage: number;
  totalSec: number;
  totalOut: number;
  source: DecodeSource;
  /**
   * Decode rate of the most recent request whose rate could be estimated — the
   * "is it slow right now" figure. Null when that request had too little
   * output for its residual time to mean anything.
   */
  latestRate: number | null;
  /** Prompt tokens of the request behind `latestRate`, for the tooltip. */
  latestPromptTokens: number;
  /** True when the latest figure is an end-to-end rate rather than a decode estimate. */
  latestEndToEnd: boolean;
  /** Whole request time of the request behind `latestRate`, seconds. */
  latestSec: number;
  /** The part of that request the rate was computed over, seconds. */
  latestDecodeSec: number;
  /**
   * Pooled decode rate over the last `DECODE_WINDOW` requests that had a
   * usable estimate: their output over their decode time. Null when none did.
   */
  windowRate: number | null;
  /** Requests that contributed to `windowRate`. */
  windowSamples: number;
  /** Output ÷ request time over the same window, for comparison. */
  windowEndToEnd: number | null;
  /**
   * The served model's rated output speed, tok/s, when configured.
   *
   * The transcript's token counts come from the gateway's tokenizer, which can
   * count a stream higher than the model's own rating; a figure above the
   * rating is a unit mismatch, so the UI shows it at the rating rather than
   * quoting an impossible number. Set via the `ratedOutputSpeed` setting —
   * it is a property of the model you are routing to, not of this extension.
   */
  rateCeiling: number | null;
  /** True when at least one displayed rate was capped at `rateCeiling`. */
  rateCapped: boolean;
}

/** Timing metrics derived from record timestamps. */
export interface TimingStats {
  /** Session wall-clock span in seconds. */
  elapsedSec: number;
  /**
   * Model request time, seconds.
   *
   * Measured from the `api-request` record (written when the call is sent) to
   * the message's final assistant record, falling back to the triggering
   * record for transcripts that predate `api-request`. This is request time,
   * not decode time: it includes prompt processing. An assistant record's own
   * timestamp marks the END of the stream, so it cannot yield a first-token
   * time.
   */
  modelTimeSec: number;
  /**
   * Time spent executing tools, seconds.
   *
   * Measured as assistant -> next tool_result record. A plain `user` record is
   * NOT a tool result: it is the human's next prompt, and counting it here
   * inflated this row by the user's typing time (measured 2.8x on a real
   * session, where 64% of the old "tool time" was the user thinking).
   */
  toolTimeSec: number;
  /**
   * Time between the last assistant message and the human's next prompt.
   * Reported separately so a long session's wall clock has a visible owner.
   */
  humanTimeSec: number;
  /**
   * Wall-clock time not attributed to a model request, tool execution or a
   * human reply. Includes gaps over the per-turn sanity caps (a long absence,
   * a closed laptop) and records outside any turn, so
   * model + tool + human + idle equals `elapsedSec`.
   */
  idleSec: number;
  /**
   * Output tokens per second over model request time.
   *
   * Request time is the `api-request` to final-record interval. It covers
   * every request and includes prompt processing, so this is end-to-end
   * response throughput, not a decode-only rate. `decode` carries the decode
   * estimate that the UI shows as the headline figure.
   */
  tokensPerSec: number;
  /** Output tokens per second including tool execution, per whole turn. */
  turnTokensPerSec: number;
  /** Decode-rate estimate and its provenance; see `DecodeEstimate`. */
  decode: DecodeEstimate;
  /** Requests that contributed to tokensPerSec. */
  speedSamples: number;
}

/** One row of the estimated category breakdown. */
export interface CategoryEstimate {
  key: string;
  label: string;
  tokens: number;
  /** True when the value is derived from real transcript data. */
  exact: boolean;
  /** Optional qualification shown as a tooltip instead of a warning banner. */
  note?: string;
}

/** Static, enumerable context sources. */
export interface ContextSources {
  /**
   * Skills the session can use: everything on disk minus the ones switched
   * off by `skillOverrides`. This is the same set the Skills editor shows as
   * enabled, so the panel and the editor agree on the count.
   */
  skills: number;
  /**
   * Of `skills`, the ones Claude Code lists to the model. The rest are
   * user-invocable only (`disable-model-invocation: true`): enabled and
   * runnable as a slash command, but never listed, so they cost no context
   * until the user invokes one.
   */
  listedSkills: number;
  /** `skills - listedSkills`: enabled, but not listed to the model. */
  unlistedSkills: number;
  /** Names of the unlisted skills, for the row tooltip. */
  unlistedSkillNames?: string[];
  /** Every skill found on disk, including switched-off ones. */
  installedSkills: number;
  /** Skills switched off by a `skillOverrides` entry (`off`). */
  hiddenSkills: number;
  /** MCP servers the session can call: enabled and approved, from every store. */
  mcpServers: number;
  /** Every MCP server name defined for this workspace, active or not. */
  installedMcpServers: number;
  /** Enabled plugins, of the installed ones. */
  plugins: number;
  installedPlugins: number;
  /** Skills contributed by enabled plugins (a subset of `skills`). */
  pluginSkills: number;
  /** MCP servers contributed by enabled plugins (a subset of `mcpServers`). */
  pluginMcpServers: number;
  /** Enabled plugin names, for the tooltip. */
  pluginNames: string[];
  /** Skills/mcp/plugins that failed to enumerate. */
  errors: string[];
  /**
   * Skills this session actually invoked, with per-skill call counts and,
   * when the injected skill body was measured, the context that use occupied
   * (plugin skills appear namespaced, `plugin:skill`).
   */
  usedSkills?: SourceUsageCount[];
  /**
   * MCP servers this session called, with per-server call counts and the
   * context their inputs and results occupied.
   */
  usedMcpServers?: SourceUsageCount[];
  /** Plugins used via one of their skills or MCP servers, aggregated. */
  usedPlugins?: SourceUsageCount[];
}

/**
 * One used-context entry.
 *
 * `count` is how often the session used the item (Skill-tool calls, MCP
 * calls). `tokens` is the context that use measured out to — the injected
 * skill body, or an MCP call's input plus its result — and is absent when the
 * transcript did not record it, so the UI can fall back to the count alone.
 */
export interface SourceUsageCount {
  name: string;
  count: number;
  /** Approximate tokens the use occupied in context (chars/4), when measured. */
  tokens?: number;
}

/** One item of a session's task list, from either tool family. */
export interface TodoItem {
  /** `#<n>` for task items, `todo-<n>` for TodoWrite items. */
  id: string;
  content: string;
  status: "pending" | "in_progress" | "completed" | "deleted";
  activeForm?: string;
  description?: string;
  blockedBy: string[];
  blocks: string[];
  source: "task" | "todo";
}

export interface TodoListSnapshot {
  items: TodoItem[];
  /** How the list was reconstructed, so the panel can say so. */
  source: "tasks-dir" | "tasks-transcript" | "todo-transcript" | "none";
  errors: string[];
}

export interface PlanSnapshot {
  path: string;
  name: string;
  modifiedAt: number;
  bytes: number;
  preview: string;
  /** True when the transcript named this file; false when inferred by recency. */
  confirmed: boolean;
}

export interface MemoryFileSnapshot {
  path: string;
  name: string;
  relative: string;
  isIndex: boolean;
  modifiedAt: number;
  bytes: number;
  /** True when the transcript says this session loaded the file. */
  loaded: boolean;
}

/** A skill the session actually invoked via the Skill tool, aggregated. */
export interface SkillInvocation {
  /** Skill name as passed to the Skill tool. */
  name: string;
  /** Number of invocations in this session. */
  count: number;
  /** The args of the most recent invocation, truncated. */
  lastArgs?: string;
  /** Epoch ms of the most recent invocation. */
  lastAt?: number;
}

export type BackgroundTaskStatus = "running" | "completed" | "failed" | "killed";

/**
 * A real background **process** the session launched: a Bash command run with
 * `run_in_background` (an explicit background launch, or a foreground command
 * the tool auto-backgrounded on timeout).
 *
 * Background *agents* are deliberately excluded — they are delegated
 * subagents, not processes the user manages, and the official extension shows
 * them in its own panel. This section is for the things a user thinks of as a
 * background process: a server, a watcher, a long build, a data pipeline.
 */
export interface BackgroundTask {
  /** The originating tool_use id, which the notification maps back to. */
  useId: string;
  /** The short runtime id (e.g. `bc73c8ovo`), once a result/notification names it. */
  taskId?: string;
  /** The full shell command, for process matching and a tooltip. */
  command: string;
  /** The command's first line, shown as the row label. */
  label: string;
  startedAt?: number;
  endedAt?: number;
  status: BackgroundTaskStatus;
  /**
   * A running task in a session that is no longer live: no completion
   * notification ever arrived, so "running" is really "no result recorded".
   */
  stale?: boolean;
  /** The engine's own summary line, present once the task stopped. */
  summary?: string;
  /** Path of the captured output file, when the notification names one. */
  outputFile?: string;
  /** The OS pid the kill action resolved the command to, when one is live. */
  pid?: number;
  /** True when a live descendant of the session matched the command. */
  liveProcess?: boolean;
  /**
   * Description of the subagent that launched this task, when it came from a
   * subagent transcript rather than the main conversation.
   */
  agent?: string;
}

/** Terminal status of a Task agent, from its `<task-notification>`. */
export interface AgentCompletion {
  taskId: string;
  useId?: string;
  status: "completed" | "failed" | "killed";
  at: number;
  summary: string;
}

/**
 * One subagent run, for the Subagents section.
 *
 * Subagents write their own transcripts (`<sessionId>/subagents/agent-*.jsonl`)
 * and never touch the main one while they run, so without this the panel looks
 * frozen during a delegated task even though work is happening.
 */
export interface SubagentInfo {
  agentId: string;
  /** Human label from the agent's meta file (the Task description). */
  description: string;
  agentType: string;
  /**
   * Model requested at spawn time (`Task(model=...)`), when the caller passed
   * one. This is an override, not the agent's configured tier: it is absent
   * for `launchedWithDefaults` spawns even when the definition pins a model.
   */
  model?: string;
  /**
   * The agent's configured tier: its definition frontmatter, falling back to
   * the spawn override and then "inherit".
   */
  declaredModel?: string;
  /** Backend model that answered the most requests, per the transcript. */
  servedModel?: string;
  /** Full served-model distribution when the router switched mid-run. */
  servedModels?: Array<{ model: string; requests: number }>;
  toolUseId?: string;
  /** Terminal notification, when the main transcript has one. */
  completion?: "completed" | "failed" | "killed";
  /** No terminal notification yet and the session is still in a turn. */
  running: boolean;
  startedAt: number | null;
  lastAt: number | null;
  /** Wall clock: lastAt - startedAt, or now - startedAt while running. */
  elapsedSec: number;
  requests: number;
  tokens: TokenUsage;
  costUsd: number | null;
  /** The subagent's own last request, i.e. its context size. */
  last: LastUsage | null;
}

/** Lifecycle of one `agent()` call inside a workflow run. */
export type WorkflowAgentState = "start" | "progress" | "done" | "error";

/**
 * One subagent of a workflow run.
 *
 * Reconstructed from two files the runtime writes, because the transcript has
 * no per-agent rows: the run's journal (`started` lines carry label + phase,
 * `result` lines mark completion) and each `agent-*.meta.json` sibling.
 */
export interface WorkflowAgent {
  /** 1-based position in the journal's start order. */
  index: number;
  label: string;
  phase?: string;
  agentId?: string;
  /** Replayed from a prior run's journal instead of re-run. */
  cached?: boolean;
  /**
   * 2 for the second attempt at the same label, 3 for the third, and so on.
   * A resumed run re-runs a call whose (prompt, opts) did not change, so the
   * journal can hold several attempts under one label.
   */
  attempt?: number;
  /**
   * An earlier attempt at a label that a later attempt took over: it never
   * returned a result and no longer will. Distinct from `error` — it was not
   * a failure, it was abandoned.
   */
  superseded?: boolean;
  state: WorkflowAgentState;
  error?: string;
  /**
   * Usage read from this agent's own transcript, when one was recorded.
   *
   * The journal only carries lifecycle, so without this the row's tooltip
   * could say what happened but not what it cost. It is the same shape the
   * Subagents section uses, which lets the panel share one formatter.
   */
  details?: SubagentInfo;
}

/**
 * A dynamic `Workflow(...)` run: a script that orchestrates many subagents.
 *
 * Distinct from `BackgroundTask`, which is a shell process. A workflow is a
 * tree — a run with phases and agents under it — and it lives in the session's
 * own artifact directories rather than as an OS process.
 */
export interface WorkflowRun {
  /** Runtime id, `wf_<hex>-<hex>`. */
  runId: string;
  /** The task id the launch result reported (e.g. `wjdyya4b4`). */
  taskId?: string;
  /** `meta.name` when the script declared one; else derived from the script file. */
  name: string;
  description?: string;
  /**
   * `incomplete` is distinct from `running`: the run stopped with agents that
   * never reported a result. A dead session leaves "running" rows that will
   * never move, so they must not claim to be running.
   */
  status: "running" | "completed" | "incomplete" | "failed" | "killed";
  /** Failure reason from the terminal notification, when status is failed. */
  error?: string;
  startedAt?: number;
  endedAt?: number;
  /** Derived from the journal: completed vs. ever-started agent count. */
  agentCount: number;
  doneCount: number;
  /** Grouped in journal order — agents are listed under their phase. */
  phases: WorkflowPhase[];
  /** Agents that ran before/without a phase, plus any phase-less stragglers. */
  orphanAgents: WorkflowAgent[];
  /** Directory holding `journal.jsonl` and one transcript per agent. */
  transcriptDir?: string;
  /** The persisted script, opened from the row's detail. */
  scriptPath?: string;
}

export interface WorkflowPhase {
  title: string;
  agents: WorkflowAgent[];
}

export interface KnowledgeSnapshot {
  todos: TodoListSnapshot;
  plan: PlanSnapshot | null;
  memory: MemoryFileSnapshot[];
  memoryDir: string | null;
  skills: SkillInvocation[];
  background: BackgroundTask[];
  workflows: WorkflowRun[];
}

/** Everything the webview needs to render. */
export interface PanelSnapshot {
  session: SessionInfo | null;
  last: LastUsage | null;
  totals: UsageTotals;
  /** Whole-session token consumption, main transcript plus subagents. */
  tokens: TokenBreakdown;
  timing: TimingStats;
  categories: CategoryEstimate[];
  sources: ContextSources;
  /** Cost in USD summed across every model used (main + subagents). */
  costUsd: number | null;
  /** Model ids seen but not priceable, so the UI can say the cost is partial. */
  unpricedModels: string[];
  /** Main/subagent/model split behind the Cost row. */
  cost: CostBreakdown;
  /** Where the active price table came from. */
  pricing: PricingStatus;
  /**
   * Background shell processes this session launched, or omitted/`[]` when it
   * launched none. The panel renders the section only when this is non-empty:
   * an idle session must not carry an empty header for it.
   */
  background?: BackgroundTask[];
  /** `Workflow(...)` runs this session started; same empty-means-omitted rule. */
  workflows?: WorkflowRun[];
  /** Task-tool subagent runs, newest first; omitted when there are none. */
  subagents?: SubagentInfo[];
  /**
   * Memory files for this project: the ones the session loaded first, then the
   * rest of the memory directory. Rendered as a section under Context windows;
   * the provider sends the key only when the directory exists or files were
   * found, so a project without memory carries no empty section.
   */
  memory?: MemoryFileSnapshot[];
  /** The project's memory directory, or null when it does not exist. */
  memoryDir?: string | null;
  /**
   * The header dot's state, in Claude Code's own vocabulary: green while the
   * model works, blue when a live session waits for the user, red when a turn
   * was running but the process is gone, grey once it stopped. Optional so an
   * older host's snapshot still renders (the webview falls back to `status`).
   */
  signal?: SessionSignal;
  /** Parse warnings worth surfacing to the user. */
  warnings: string[];
  /** How the session was located, e.g. `active tab "foo"`. */
  reason: string;
  /**
   * True when this empty snapshot is a deliberate answer, not a transient
   * resolution gap: the focused tab IS a Claude webview with no session behind
   * it (a blank "New session" tab), so the panel must clear at once. Without
   * this the webview holds the previous frame for one more poll — up to five
   * idle seconds — which read as "switching to a blank tab keeps the old
   * conversation".
   */
  emptyConfirmed?: boolean;
  /** Wall-clock ms when this snapshot was built. */
  builtAt: number;
}

/** Incremental parse state kept per session. */
export interface ParseState {
  transcriptPath: string;
  byteOffset: number;
  /**
   * message.id -> the latest usage counted for it.
   *
   * Streaming writes the same message several times with cumulative usage, so
   * this is both the dedupe key and the value used to adjust totals by delta.
   * Zero-usage fragments never enter the map.
   */
  messages: Map<string, IngestedMessage>;
  /**
   * `api-request.id` -> the timestamp the record was written (epoch ms).
   *
   * The record is written when the request is sent, so pairing it with a
   * message's final record gives an exact request boundary without relying on
   * which event happened to be adjacent in the file.
   */
  apiRequests: Map<string, number>;
  /**
   * `message.id` -> largest positive `thinkingDurationMs` seen on any of its
   * records. Captured before the zero-usage gate because a fragment can carry
   * the only value; used only for the coverage count, never for model time.
   */
  modelDurations: Map<string, number>;
  totals: UsageTotals;
  last: LastUsage | null;
  timing: TimingStats;
  /** First and last timestamps seen, epoch ms. */
  firstTs: number | null;
  lastTs: number | null;
  /**
   * Rolling list of transcript records for timing recomputation.
   *
   * `kind` distinguishes the three kinds of record that bound a turn, which is
   * what makes the tool/human split possible:
   *   - `assistant`: a deduped assistant message (the model's output)
   *   - `tool`:      a user record carrying a tool_result
   *   - `human`:     a user record carrying the human's actual next prompt
   *
   * `out` carries the assistant message's output token count, so the rate rows
   * can be computed in a single pass without a second lookup structure.
   */
  events: Array<{
    ts: number;
    kind: "user" | "assistant" | "tool" | "human";
    /** Assistant events only: the message id, to pair with `apiRequests`. */
    id?: string;
    out?: number;
  }>;
  badLines: number;
  totalLines: number;
  /**
   * Retained for compatibility with older snapshots. Generation duration is now
   * measured from the `api-request` boundary (see `apiRequests`), falling back
   * to the trigger-to-record gap when an older transcript has no request record.
   */
  speedSamples: Array<{ out: number; ms: number }>;
  /**
   * Estimated tokens occupied by conversation content (user text, assistant
   * text, tool calls and tool results), derived from the transcript. Used to
   * separate the conversation from system overhead in the category breakdown.
   */
  messageTokens: number;
  /**
   * Skill-tool calls folded per skill name, counted once per assistant
   * message. Feeds the Context sources panel's "used" figures.
   */
  skillUses: Map<string, number>;
  /**
   * Context occupied by injected skill bodies, per skill name — the text block
   * each invocation writes into the conversation ("Base directory for this
   * skill: …"), measured chars/4. Keyed by the Skill-tool call's name when one
   * is pending, else by the body path's directory name.
   */
  skillSizes: Map<string, number>;
  /** Where each measured skill body was read from, for plugin attribution. */
  skillDirs: Map<string, string>;
  /**
   * MCP tool calls folded per server, keyed by the server token the tool name
   * spells (`mcp__tavily__tavily_search` -> `tavily`; a plugin server arrives
   * pre-sanitized, `plugin_exa_exa`). Extension code maps the token back to
   * the configured server name.
   */
  mcpUses: Map<string, number>;
  /**
   * Context occupied by MCP traffic per server: each call's tool_use input
   * plus its tool_result content, measured chars/4.
   */
  mcpPayload: Map<string, number>;
  /**
   * Parser bookkeeping for the maps above — which Skill/MCP call each
   * tool_result belongs to, which skill bodies are still expected, and which
   * tool_use blocks were already counted. Cleared on rotation together with
   * the rest of the state.
   */
  skillCallIds: Map<string, string>;
  mcpCallIds: Map<string, string>;
  pendingBodies: string[];
  countedToolUseIds: Set<string>;
  /**
   * The latest `ai-title` record's title, when Claude Code generated one.
   *
   * This is the name the official extension puts on the tab and the session
   * list — the CLI writes `{"type":"ai-title","aiTitle":"…"}` into the
   * transcript and regenerates it as the conversation evolves. The live session
   * record's own `name` is only a derived slug (`<project>-<2 hex>`, e.g.
   * `claude-vscode-toolkit-3c`), which reads as a bare identifier in the panel
   * header. Prefer this whenever it exists.
   */
  aiTitle: string | null;
}
