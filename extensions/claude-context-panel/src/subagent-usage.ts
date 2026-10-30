import * as fs from "fs";
import * as path from "path";
import { IncrementalTranscript, type WorkflowLaunch } from "./knowledge-parse";
import { emptySubagentUsage, newParseState, parseIncremental } from "./scanner";
import type {
  AgentCompletion,
  BackgroundTask,
  ParseState,
  SubagentInfo,
  SubagentUsage,
  TokenUsage,
} from "./types";

interface AgentMeta {
  agentType?: string;
  model?: string;
  description?: string;
  toolUseId?: string;
}

interface Entry {
  parse: ParseState;
  /** Only direct Task agents get signal parsing; workflow agents are in the Workflow tree. */
  signals?: IncrementalTranscript;
  meta: AgentMeta;
  metaMtime: number;
  direct: boolean;
}

export interface SubagentScan {
  usage: SubagentUsage;
  /** Direct Task agents only, running first. */
  agents: SubagentInfo[];
  /**
   * Every parsed agent transcript, direct or workflow, keyed by agent id.
   *
   * Workflow agents are not in `agents` (their lifecycle belongs to the
   * Workflow tree), but they are parsed for the totals anyway, so their usage
   * is handed to the workflow rows instead of being thrown away.
   */
  byAgentId: Map<string, SubagentInfo>;
  /** Shell tasks launched from a subagent transcript. */
  background: BackgroundTask[];
  /** Workflow launches found in subagent transcripts. */
  workflowLaunches: WorkflowLaunch[];
  /**
   * Skill-tool calls folded per skill name, over every agent transcript. The
   * Context sources panel adds these to the main transcript's own maps, so
   * usage delegated to a subagent still counts as used.
   */
  skillUses: Map<string, number>;
  /** Context occupied by skill bodies the agents injected, per skill. */
  skillSizes: Map<string, number>;
  /** Where each measured agent skill body was read from. */
  skillDirs: Map<string, string>;
  /** MCP tool calls folded per server token, over every agent transcript. */
  mcpUses: Map<string, number>;
  /** Context occupied by the agents' MCP calls, per server. */
  mcpPayload: Map<string, number>;
}

export function emptySubagentScan(): SubagentScan {
  return {
    usage: emptySubagentUsage(),
    agents: [],
    byAgentId: new Map(),
    background: [],
    workflowLaunches: [],
    skillUses: new Map(),
    skillSizes: new Map(),
    skillDirs: new Map(),
    mcpUses: new Map(),
    mcpPayload: new Map(),
  };
}

/**
 * Everything the panel knows about a session's subagents.
 *
 * Subagents write to `<sessionId>/subagents/agent-*.jsonl` (and, for a
 * workflow, `<sessionId>/subagents/workflows/<runId>/`), never to the main
 * transcript. Reading them incrementally is what lets the panel show progress
 * while the main conversation is idle waiting for a delegated task.
 */
export class SubagentUsageReader {
  private entries = new Map<string, Entry>();
  private dir: string | null = null;

  scan(
    sessionId: string,
    transcriptPath: string | null,
    /** The session is in a turn right now (used for agent running state). */
    busy: boolean,
    /** The session process is alive (used for background-task staleness). */
    isLive: boolean,
    completions: AgentCompletion[] = [],
    /**
     * Configured tier for an agent type, read from its definition frontmatter.
     * Without this, a definition-pinned agent that was spawned with defaults
     * has no model anywhere in the meta file and would render as blank.
     */
    declaredModelFor?: (agentType: string) => string | undefined,
  ): SubagentScan {
    if (!transcriptPath) {
      this.reset();
      return emptySubagentScan();
    }
    const dir = path.join(path.dirname(transcriptPath), sessionId, "subagents");
    if (dir !== this.dir) {
      this.entries.clear();
      this.dir = dir;
    }

    const files = listTranscripts(dir);
    const live = new Set(files.map((f) => f.path));
    for (const known of this.entries.keys()) {
      if (!live.has(known)) {
        this.entries.delete(known);
      }
    }

    const done = new Map(completions.map((c) => [c.taskId, c]));
    const usage = emptySubagentUsage();
    const agents: SubagentInfo[] = [];
    const byAgentId = new Map<string, SubagentInfo>();
    const background: BackgroundTask[] = [];
    const workflowLaunches: WorkflowLaunch[] = [];
    const skillUses = new Map<string, number>();
    const skillSizes = new Map<string, number>();
    const skillDirs = new Map<string, string>();
    const mcpUses = new Map<string, number>();
    const mcpPayload = new Map<string, number>();
    const now = Date.now();

    for (const file of files) {
      let entry = this.entries.get(file.path);
      if (!entry) {
        entry = {
          parse: newParseState(file.path),
          signals: file.direct ? new IncrementalTranscript(file.path) : undefined,
          meta: {},
          metaMtime: -1,
          direct: file.direct,
        };
        this.entries.set(file.path, entry);
      }
      try {
        parseIncremental(entry.parse);
      } catch {
        // A half-written or rotated file must not take the panel down; the
        // next refresh retries and picks up whatever is readable then.
        continue;
      }
      entry.meta = readMeta(file.path, entry);

      const st = entry.parse;
      usage.inputTokens += st.totals.inputTokens;
      usage.outputTokens += st.totals.outputTokens;
      usage.cacheRead += st.totals.cacheRead;
      usage.cacheCreation += st.totals.cacheCreation;
      usage.requests += st.totals.requests;
      usage.cacheHitRate += st.totals.cacheHitRate;
      usage.cacheHitSamples += st.totals.cacheHitSamples;
      usage.files++;
      for (const [model, cost] of Object.entries(st.totals.costByModel)) {
        usage.costByModel[model] = (usage.costByModel[model] ?? 0) + cost;
      }
      for (const model of st.totals.unpricedModels) {
        if (!usage.unpricedModels.includes(model)) {
          usage.unpricedModels.push(model);
        }
      }
      foldCounts(skillUses, st.skillUses);
      foldCounts(skillSizes, st.skillSizes);
      foldCounts(mcpUses, st.mcpUses);
      foldCounts(mcpPayload, st.mcpPayload);
      for (const [name, dir] of st.skillDirs) {
        if (!skillDirs.has(name)) {
          skillDirs.set(name, dir);
        }
      }

      // Signals only for direct Task agents: a workflow agent's lifecycle is
      // already represented by the Workflow section.
      if (entry.signals) {
        try {
          entry.signals.update();
          const sig = entry.signals.signals(isLive);
          for (const task of sig.background) {
            const tagged = entry.meta.description
              ? { ...task, agent: entry.meta.description }
              : task;
            if (!background.some((b) => sameTask(b, tagged))) {
              background.push(tagged);
            }
          }
          workflowLaunches.push(...sig.workflowLaunches);
        } catch {
          /* keep the usage data; signals retry next tick */
        }
      }

      const agentId = path
        .basename(file.path)
        .replace(/^agent-/, "")
        .replace(/\.jsonl$/, "");
      const completion = done.get(agentId);
      // An agent that never got a notification and has not written a record in
      // half an hour is abandoned, not running: a later turn in the same
      // session must not resurrect it as a live timer.
      const abandoned =
        !completion && !!st.lastTs && now - st.lastTs > 30 * 60_000;
      // Only direct Task agents get completion notifications in the main
      // transcript. A workflow agent's state lives in the workflow journal, so
      // treating "session is busy" as "agent is running" would keep finished
      // rows counting up; use its last record for the elapsed time instead.
      const running = file.direct && !completion && busy && !abandoned;
      const startedAt = st.firstTs;
      const lastAt = st.lastTs;
      const elapsedSec = startedAt
        ? Math.max(0, ((running ? now : lastAt ?? now) - startedAt) / 1000)
        : 0;
      const tokens: TokenUsage = {
        inputTokens: st.totals.inputTokens,
        outputTokens: st.totals.outputTokens,
        cacheRead: st.totals.cacheRead,
        cacheCreation: st.totals.cacheCreation,
        total:
          st.totals.inputTokens +
          st.totals.outputTokens +
          st.totals.cacheRead +
          st.totals.cacheCreation,
      };
      const costValues = Object.values(st.totals.costByModel);
      // The transcript records the backend that actually answered, per
      // request. A generic router can swap backends mid-run, so keep the
      // whole distribution and report the majority as "the" served model.
      const servedModels = Object.entries(st.totals.requestsByModel)
        .map(([model, requests]) => ({ model, requests }))
        .sort((a, b) => b.requests - a.requests);
      const agentType = entry.meta.agentType || "agent";
      // Definition first: a spawn override (meta.model) is what the caller
      // asked for this run, not the tier the agent is configured at.
      const declaredModel =
        declaredModelFor?.(agentType) || entry.meta.model || "inherit";
      const info: SubagentInfo = {
        agentId,
        description:
          entry.meta.description || entry.meta.agentType || agentId.slice(0, 8),
        agentType,
        model: entry.meta.model,
        declaredModel,
        servedModel: servedModels[0]?.model,
        servedModels: servedModels.length > 1 ? servedModels : undefined,
        toolUseId: entry.meta.toolUseId,
        completion: completion?.status,
        running,
        startedAt,
        lastAt,
        elapsedSec,
        requests: st.totals.requests,
        tokens,
        costUsd: costValues.length ? costValues.reduce((a, b) => a + b, 0) : null,
        last: st.last,
      };
      byAgentId.set(agentId, info);
      if (file.direct) {
        agents.push(info);
      }
    }

    usage.total =
      usage.inputTokens + usage.outputTokens + usage.cacheRead + usage.cacheCreation;
    const costs = Object.values(usage.costByModel);
    usage.costUsd = costs.length ? costs.reduce((a, b) => a + b, 0) : null;

    agents.sort((a, b) => {
      if (a.running !== b.running) {
        return a.running ? -1 : 1;
      }
      return (b.lastAt ?? 0) - (a.lastAt ?? 0);
    });

    return {
      usage,
      agents,
      byAgentId,
      background,
      workflowLaunches,
      skillUses,
      skillSizes,
      skillDirs,
      mcpUses,
      mcpPayload,
    };
  }

  /** Drop every cached cursor; the next scan re-reads from byte 0. */
  reset(): void {
    this.entries.clear();
    this.dir = null;
  }
}

interface TranscriptFile {
  path: string;
  direct: boolean;
}

/** Every `.jsonl` under the subagents dir, minus workflow journals. */
function listTranscripts(dir: string): TranscriptFile[] {
  const out: TranscriptFile[] = [];
  const walk = (current: string, depth: number): void => {
    if (depth > 4) {
      return;
    }
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (
        entry.isFile() &&
        entry.name.endsWith(".jsonl") &&
        entry.name !== "journal.jsonl" &&
        entry.name.startsWith("agent-")
      ) {
        out.push({ path: full, direct: depth === 0 });
      }
    }
  };
  walk(dir, 0);
  return out;
}

function readMeta(file: string, entry: Entry): AgentMeta {
  const metaPath = file.replace(/\.jsonl$/, ".meta.json");
  let mtime = -1;
  try {
    mtime = fs.statSync(metaPath).mtimeMs;
  } catch {
    return {};
  }
  if (mtime === entry.metaMtime) {
    return entry.meta;
  }
  entry.metaMtime = mtime;
  try {
    const d = JSON.parse(fs.readFileSync(metaPath, "utf8"));
    return {
      agentType: typeof d?.agentType === "string" ? d.agentType : undefined,
      model: typeof d?.model === "string" ? d.model : undefined,
      description: typeof d?.description === "string" ? d.description : undefined,
      toolUseId: typeof d?.toolUseId === "string" ? d.toolUseId : undefined,
    };
  } catch {
    return {};
  }
}

function sameTask(a: BackgroundTask, b: BackgroundTask): boolean {
  return (
    (!!a.taskId && a.taskId === b.taskId) ||
    (!!a.useId && a.useId === b.useId)
  );
}

/** Add every name -> count entry of `from` into `into`. */
function foldCounts(into: Map<string, number>, from: Map<string, number>): void {
  for (const [name, count] of from) {
    into.set(name, (into.get(name) ?? 0) + count);
  }
}
