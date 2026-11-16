import * as fs from "fs";
import * as path from "path";
import { execFile } from "child_process";
import {
  clearSkillOverride,
  setSkillOverride,
} from "./config";
import {
  deleteMcpServer,
  listMcpServers,
  saveMcpServer,
  setMcpEnabled,
} from "./mcp-config";
import { readManagedSkill, type ManagedSkillState } from "./provider-support";

/**
 * Reading and writing the state of Cua Driver — the background computer-use
 * server that lets an agent drive macOS apps without taking the pointer.
 *
 * Three independent things are reported, and they fail independently:
 *
 *   install      the binary, found in the two places the installer puts it
 *   permissions  Accessibility and Screen Recording, read through the
 *                driver's own daemon so the answer carries ITS TCC identity
 *                (`com.trycua.driver`) rather than VS Code's
 *   wiring       the `cua-computer-use` MCP server in ~/.claude.json plus the
 *                agent skill pack
 *
 * The driver owns the install and the grants; this module never grants them
 * itself. It asks the driver (`permissions grant`, which routes through
 * LaunchServices so the macOS dialogs name Cua Driver) or opens the matching
 * System Settings pane, and leaves the click to the user.
 */

/** The MCP server name written to ~/.claude.json. */
export const CUA_SERVER_NAME = "cua-computer-use";

/** The skill directory the driver installs (`~/.claude/skills/cua-driver`). */
export const CUA_SKILL_NAME = "cua-driver";

/**
 * How a host-side list marks the two entries the Computer Use page owns.
 *
 * The Skills and MCP tabs still list them — they are what Claude Code loads,
 * and hiding them would make the tabs disagree with the session — but their
 * switches belong to the page, which also knows the driver's install and
 * grant state. One marker string keeps the two tabs in agreement.
 */
export const CUA_MANAGED_BY = "computer-use";

/** Canonical installer, which also upgrades an existing install. */
export const CUA_INSTALL_COMMAND =
  "curl -fsSL https://cua.ai/driver/install.sh | bash";

export const CUA_DOCS_URL = "https://cua.ai/docs/cua-driver";

export interface CuaInstall {
  /** Absolute path to the executable actually run. */
  path: string;
  version: string;
}

/**
 * Grants as the driver reports them. `null` means "could not be read": no
 * daemon is running yet, or the probe failed. It is deliberately not folded
 * into `false` — "unknown" and "denied" need different advice.
 */
export interface CuaPermissions {
  accessibility: boolean | null;
  screenRecording: boolean | null;
  /** `verified`, `not_checked`, or null when the payload was unreadable. */
  directCapture: string | null;
  /** Empty when the probe succeeded. */
  error: string;
}

export interface CuaState {
  installed: CuaInstall | null;
  permissions: CuaPermissions;
  mcp: { present: boolean; enabled: boolean };
  /** The skill pack's state on disk plus the override Claude Code obeys. */
  skill: ManagedSkillState;
  /**
   * The driver's own view of its skill pack links, one entry per detected
   * agent. `null` when the driver could not be asked — an old build without
   * `skills status`, or the read timed out. The page shows the links the
   * driver reports rather than guessing from one directory, because the same
   * pack is linked into Codex, Cursor and the rest.
   */
  skillLinks: CuaSkillLink[] | null;
  /** macOS is the only platform with TCC grants to show. */
  platform: NodeJS.Platform;
}

/** One physical link the driver reports, with every agent that resolves to it.
 *
 * The driver prints one line per agent, but two lines can name the same file:
 * `~/.claude/skills` is often a symlink to `~/.agents/skills`, so the Claude
 * Code and Codex/Pi/Cursor paths are one link, not three. Grouping by the
 * link's physical path keeps the card honest about how many files exist. */
export interface CuaSkillLink {
  /** Every agent whose reported path resolves to this link. */
  agents: string[];
  /** `linked`, `missing`, or `absent` when the agent's skills dir does not exist. */
  state: "linked" | "missing" | "absent";
  /** The link path, with any `→ target` suffix removed. */
  path: string;
  /** The link's target as the driver printed it, when it did. */
  target: string;
}

function isExecutable(p: string): boolean {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * The installed driver, in the order the installer creates it.
 *
 * `/Applications/CuaDriver.app` is the real subject: its embedded binary is
 * what holds the TCC grant, and the `~/.local/bin` entry is a symlink to it.
 * A PATH copy is accepted last so a Homebrew or manual install still works.
 */
export function findCuaDriver(): string | null {
  const candidates = [
    "/Applications/CuaDriver.app/Contents/MacOS/cua-driver",
    path.join(process.env.HOME ?? "", ".local", "bin", "cua-driver"),
  ];
  if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA;
    if (local) {
      candidates.unshift(path.join(local, "Programs", "CuaDriver", "cua-driver.exe"));
    }
  }
  for (const p of candidates) {
    if (p && isExecutable(p)) {
      return p;
    }
  }
  const dirs = (process.env.PATH ?? "").split(path.delimiter);
  const exe = process.platform === "win32" ? "cua-driver.exe" : "cua-driver";
  for (const dir of dirs) {
    if (!dir) {
      continue;
    }
    const p = path.join(dir, exe);
    if (isExecutable(p)) {
      return p;
    }
  }
  return null;
}

/** Run the driver with a hard timeout; resolves with stdout, rejects with a
 *  message that is safe to show (the CLI's own stderr is usually the answer). */
function run(bin: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { encoding: "utf8", timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          const detail = String(stderr || stdout || "").trim();
          reject(new Error(detail || error.message));
          return;
        }
        resolve(String(stdout));
      },
    );
  });
}

function versionOf(bin: string): Promise<string> {
  return run(bin, ["--version"], 10_000).then((out) => {
    const m = /cua-driver\s+(\S+)/i.exec(out);
    return m ? m[1] : out.trim().split(/\s+/).pop() || "";
  });
}

/**
 * Grants, read through the driver's daemon.
 *
 * `permissions status` is read-only and never prompts, so it is safe to call
 * on every panel refresh. When no daemon is up it answers `unknown` instead of
 * reporting the terminal's own grants (JSON nulls here), which is exactly the
 * distinction the panel needs to avoid telling the user to re-grant a working
 * install.
 */
async function permissionsOf(bin: string): Promise<CuaPermissions> {
  const unknown: CuaPermissions = {
    accessibility: null,
    screenRecording: null,
    directCapture: null,
    error: "",
  };
  if (process.platform !== "darwin") {
    return unknown;
  }
  try {
    const out = await run(bin, ["permissions", "status", "--json"], 20_000);
    const d = JSON.parse(out) as Record<string, unknown>;
    return {
      accessibility:
        typeof d.accessibility === "boolean" ? d.accessibility : null,
      screenRecording:
        typeof d.screen_recording === "boolean" ? d.screen_recording : null,
      directCapture:
        typeof d.direct_capture_status === "string"
          ? d.direct_capture_status
          : null,
      error: "",
    };
  } catch (e) {
    return { ...unknown, error: (e as Error).message };
  }
}

/**
 * The skill pack links, as `cua-driver skills status` reports them.
 *
 * The command has no `--json`, so its tables are parsed: a line is
 * `<Agent> — ✅ linked: <path>` or `<Agent> — agent dir not present (<path>)`.
 * Anything unrecognised is skipped rather than shown as a broken link — a
 * future format change should cost the detail section, not produce false red
 * rows.
 */
/**
 * The physical path of a link: resolve the *directory* it sits in, but not the
 * link itself, so two agent paths that reach the same file through a symlinked
 * skills directory collapse while two genuinely separate links stay apart.
 */
function physicalLinkPath(p: string): string {
  try {
    return path.join(fs.realpathSync(path.dirname(p)), path.basename(p));
  } catch {
    return p;
  }
}

async function skillLinksOf(bin: string): Promise<CuaSkillLink[] | null> {
  let out: string;
  try {
    out = await run(bin, ["skills", "status"], 20_000);
  } catch {
    return null;
  }
  const byPhysical = new Map<string, CuaSkillLink>();
  for (const raw of out.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^Agent links/i.test(line) || /^Local skill pack/i.test(line)) {
      continue;
    }
    const absent = /^(.+?)\s+—\s+agent dir not present\s*(?:\((.+)\))?$/i.exec(line);
    if (absent) {
      const key = `absent:${absent[2] ?? absent[1]}`;
      const existing = byPhysical.get(key);
      if (existing) {
        existing.agents.push(absent[1].trim());
      } else {
        byPhysical.set(key, {
          agents: [absent[1].trim()],
          state: "absent",
          path: absent[2] ?? "",
          target: "",
        });
      }
      continue;
    }
    const linked = /^(.+?)\s+—\s+.*?(?:linked|missing)[^:]*:\s*(.+)$/i.exec(line);
    if (linked) {
      const rawPath = linked[2].trim();
      const arrow = rawPath.indexOf(" → ");
      const linkPath = arrow >= 0 ? rawPath.slice(0, arrow).trim() : rawPath;
      const target = arrow >= 0 ? rawPath.slice(arrow + 3).trim() : "";
      const state = /missing/i.test(line) ? "missing" : "linked";
      const physical = physicalLinkPath(linkPath);
      const key = `${state}:${physical}`;
      const existing = byPhysical.get(key);
      if (existing) {
        existing.agents.push(linked[1].trim());
      } else {
        byPhysical.set(key, {
          agents: [linked[1].trim()],
          state,
          path: physical,
          target,
        });
      }
    }
  }
  return byPhysical.size ? [...byPhysical.values()] : null;
}

/** The MCP entry Claude Code loads, looked up in the user tier only: this
 *  panel writes one definition and must not fight a project's own copy. */
function mcpState(cwd: string): { present: boolean; enabled: boolean } {
  const entry = listMcpServers(cwd, "all").servers.find(
    (s) => s.name === CUA_SERVER_NAME && s.scope === "user",
  );
  return { present: !!entry, enabled: !!entry?.enabled };
}

export async function readCuaState(
  cwd: string,
  opts: { detail?: boolean } = {},
): Promise<CuaState> {
  const bin = findCuaDriver();
  const mcp = mcpState(cwd);
  const skill = readManagedSkill(cwd, CUA_SKILL_NAME);
  if (!bin || opts.detail === false) {
    return {
      installed: bin ? { path: bin, version: "" } : null,
      permissions: {
        accessibility: null,
        screenRecording: null,
        directCapture: null,
        error: "",
      },
      mcp,
      skill,
      skillLinks: null,
      platform: process.platform,
    };
  }
  const [version, permissions, skillLinks] = await Promise.all([
    versionOf(bin).catch(() => ""),
    permissionsOf(bin),
    skillLinksOf(bin),
  ]);
  return {
    installed: version ? { path: bin, version } : null,
    permissions,
    mcp,
    skill,
    skillLinks,
    platform: process.platform,
  };
}

/**
 * Register the server with Claude Code, turn the skill's override on, then
 * install the skill pack.
 *
 * The MCP write is the switch that matters: without it the agent has no
 * `cua-computer-use` tools at all. Clearing the override comes next, because a
 * leftover `"off"` from a previous provider switch would otherwise suppress
 * the pack even after it reinstalls. The install itself is last: it is a
 * network download layered on top, so a failure there is reported but does not
 * undo the wiring.
 *
 * An existing entry is enabled rather than rewritten: it may point at a
 * wrapper or pass flags this panel does not model, and `/mcp disable` is
 * per-project while the user's own edit is not.
 */
export async function enableCua(cwd: string): Promise<string> {
  const bin = findCuaDriver();
  if (!bin) {
    throw new Error("Cua Driver is not installed yet.");
  }
  const mcp = mcpState(cwd);
  if (mcp.present) {
    setMcpEnabled(cwd, CUA_SERVER_NAME, "user", true);
  } else {
    saveMcpServer(
      cwd,
      {
        name: CUA_SERVER_NAME,
        scope: "user",
        transport: "stdio",
        command: bin,
        args: ["mcp"],
      },
      null,
    );
  }
  clearSkillOverride(cwd, "user", CUA_SKILL_NAME);
  try {
    await run(bin, ["skills", "install"], 120_000);
    return "Computer Use enabled — MCP server registered and skill pack installed.";
  } catch (e) {
    return (
      "MCP server registered, but the skill pack did not install: " +
      (e as Error).message
    );
  }
}

/**
 * Refresh the skill pack in place, for the case where the MCP half is already
 * wired and only the guide the agent reads has gone stale. Kept separate from
 * enable so a failed download cannot unregister a working server.
 */
export async function updateCuaSkill(): Promise<string> {
  const bin = findCuaDriver();
  if (!bin) {
    throw new Error("Cua Driver is not installed yet.");
  }
  await run(bin, ["skills", "update"], 120_000);
  return "Skill pack updated — new sessions read the refreshed guide.";
}

/** Remove the server definition and turn the skill off. A project-scoped
 *  disable would look like "off" in this panel while other projects still
 *  loaded it. The driver itself stays installed. */
export function disableCua(cwd: string): string {
  if (mcpState(cwd).present) {
    deleteMcpServer(cwd, CUA_SERVER_NAME, "user");
  }
  const skill = readManagedSkill(cwd, CUA_SKILL_NAME);
  const hadSkill = skill.present || skill.userOverride === "on";
  if (hadSkill) {
    setSkillOverride(cwd, "user", CUA_SKILL_NAME, "off");
  }
  return (
    "Computer Use disabled — the MCP server was removed from ~/.claude.json" +
    (hadSkill ? " and the skill pack turned off." : ".") +
    " Cua Driver itself stays installed."
  );
}

/** The System Settings pane for one grant. Deep links are documented by Apple
 *  and stable across macOS versions; they only open the pane, never toggle. */
export function privacyPaneUrl(grant: "accessibility" | "screen-recording"): string {
  return grant === "accessibility"
    ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
    : "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";
}
