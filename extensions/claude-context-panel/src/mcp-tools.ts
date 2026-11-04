import * as fs from "fs";
import * as path from "path";
import { claudeHome, escapeCwd } from "./scanner";

/**
 * The tools each MCP server exposed, read from Claude Code's own transcripts.
 *
 * An MCP server's tool list is not part of its configuration file: Claude Code
 * discovers it over the protocol when it connects, and caches the result only
 * for its own runtime. The one durable record on disk is the transcript, which
 * stores the tool definitions Claude was sent — either in the initial prompt
 * snapshot, or as `deferred_tools_delta` / `deferred_tools_record` attachments
 * when tool search defers them. Reading those gives the same list `/mcp`
 * shows, without starting a server or making a network request.
 *
 * Names are namespaced `mcp__<server>__<tool>`; a plugin server's key is its
 * `plugin:<plugin>:<server>` CLI name with every non-alphanumeric character
 * replaced by `_`, which is what `mcpToolServerKey` produces.
 */

/** How many transcript files one lookup may read, newest first. */
const MAX_FILES = 5;
/** Parsed files are reused until the file grows (or for one short burst). */
const CACHE_LIMIT = 8;
/** A live session grows constantly; this keeps a burst of clicks off the disk. */
const REUSE_MS = 3000;

interface FileScan {
  size: number;
  mtimeMs: number;
  scannedAt: number;
  byServer: Map<string, string[]>;
}

const fileCache = new Map<string, FileScan>();

/** The server segment Claude Code puts in a tool name for this CLI name. */
export function mcpToolServerKey(cliName: string): string {
  return cliName.replace(/[^A-Za-z0-9_-]/g, "_");
}

/** `mcp__server__tool` -> its server segment and tool name. */
function splitToolName(
  name: string,
): { server: string; tool: string } | null {
  if (!name.startsWith("mcp__")) {
    return null;
  }
  const rest = name.slice("mcp__".length);
  const sep = rest.indexOf("__");
  if (sep <= 0 || sep + 2 >= rest.length) {
    return null;
  }
  return { server: rest.slice(0, sep), tool: rest.slice(sep + 2) };
}

function collectToolName(
  name: unknown,
  into: Map<string, Set<string>>,
): void {
  if (typeof name !== "string") {
    return;
  }
  const parsed = splitToolName(name);
  if (!parsed) {
    return;
  }
  let tools = into.get(parsed.server);
  if (!tools) {
    tools = new Set();
    into.set(parsed.server, tools);
  }
  tools.add(parsed.tool);
}

/**
 * Every `mcp__…` definition in one transcript, grouped by server.
 *
 * Only three attachments carry tool definitions: the prompt snapshot (tools
 * loaded upfront), the deferred-tool record (definitions fetched on demand)
 * and the delta (names announced when a server connects). Scanning any other
 * record would mix in calls that were made with tools that were never loaded.
 */
function scanTranscript(file: string): Map<string, string[]> {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return new Map();
  }
  const cached = fileCache.get(file);
  if (cached) {
    const unchanged =
      cached.size === stat.size && cached.mtimeMs === stat.mtimeMs;
    // A running session appends every second, so an unchanged check alone
    // would re-read the whole file on every state push during a conversation.
    // Tool definitions arrive in a handful of attachments, not per turn, so a
    // short reuse window cannot hide a server that just connected for long.
    if (unchanged || Date.now() - cached.scannedAt < REUSE_MS) {
      return cached.byServer;
    }
  }

  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return cached ? cached.byServer : new Map();
  }

  const found = new Map<string, Set<string>>();
  for (const line of text.split("\n")) {
    // Cheap prefilter: every record that can contribute a tool name has the
    // namespaced prefix somewhere in the line, while most lines have none.
    if (!line.includes("mcp__")) {
      continue;
    }
    let record: any;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    const attachment = record?.attachment;
    if (!attachment || typeof attachment !== "object") {
      continue;
    }
    if (attachment.type === "prompt_snapshot") {
      for (const tool of Array.isArray(attachment.tools) ? attachment.tools : []) {
        collectToolName(tool?.name, found);
      }
    } else if (attachment.type === "deferred_tools_record") {
      for (const tool of Array.isArray(attachment.entries)
        ? attachment.entries
        : []) {
        collectToolName(tool?.name, found);
      }
    } else if (attachment.type === "deferred_tools_delta") {
      for (const name of Array.isArray(attachment.addedNames)
        ? attachment.addedNames
        : []) {
        collectToolName(name, found);
      }
    }
  }

  const byServer = new Map<string, string[]>();
  for (const [server, tools] of found) {
    byServer.set(server, [...tools].sort((a, b) => a.localeCompare(b)));
  }
  if (fileCache.size >= CACHE_LIMIT) {
    fileCache.clear();
  }
  fileCache.set(file, {
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    scannedAt: Date.now(),
    byServer,
  });
  return byServer;
}

/**
 * Tool names per MCP server for a project, keyed by `mcpToolServerKey`.
 *
 * The newest transcript that mentions a server wins: a tool removed from the
 * server since then should disappear from the row, and an older session is
 * only consulted for servers the newer ones never connected to. A server that
 * appears in no transcript has no entry and the card shows no tool chip.
 *
 * Pass the keys the caller can display to stop reading as soon as every one is
 * found; transcripts can be tens of megabytes and the newest session almost
 * always names every server that is currently connected.
 */
export function readMcpToolInventory(
  cwd: string,
  wanted?: Iterable<string>,
): Map<string, string[]> {
  const dir = path.join(claudeHome(), "projects", escapeCwd(cwd));
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return new Map();
  }

  const files: Array<{ file: string; mtimeMs: number }> = [];
  for (const name of entries) {
    if (!name.endsWith(".jsonl")) {
      continue;
    }
    const file = path.join(dir, name);
    try {
      files.push({ file, mtimeMs: fs.statSync(file).mtimeMs });
    } catch {
      /* vanished while listing */
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const pending = new Set(wanted ?? []);
  const inventory = new Map<string, string[]>();
  for (const { file } of files.slice(0, MAX_FILES)) {
    if (!pending.size && wanted) {
      break;
    }
    for (const [server, tools] of scanTranscript(file)) {
      if (!inventory.has(server)) {
        inventory.set(server, tools);
        pending.delete(server);
      }
    }
  }
  return inventory;
}
