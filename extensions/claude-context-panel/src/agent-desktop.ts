import * as https from "node:https";
import {
  clearSkillOverride,
  setSkillOverride,
  type Source,
} from "./config";
import {
  findExecutable,
  parseJsonLines,
  readManagedSkill,
  runCli,
  skillsAddCommand,
  type ManagedSkillState,
} from "./provider-support";

/**
 * Reading and writing the state of agent-desktop, the one provider the
 * Computer Use page manages.
 *
 * agent-desktop is wired as **a CLI plus its skill**, deliberately not as an
 * MCP server: `agent-desktop mcp` would expose all 57 commands as tools in
 * every session, while the skill teaches the agent the same snapshot/ref loop
 * it already uses for Cua without spending that prompt budget up front.
 *
 * Its macOS grants belong to the app that *launches* the CLI — here, VS Code —
 * so the page reports what `agent-desktop status` says about this process and
 * says so plainly, rather than implying a helper holds its own grant.
 */

/** The skill name the repo and the bundled docs both use. */
export const AGENT_DESKTOP_SKILL_NAME = "agent-desktop";

export const AGENT_DESKTOP_LABEL = "Agent Desktop";

export const AGENT_DESKTOP_REPO_URL =
  "https://github.com/vercel-labs/agent-desktop";

export const AGENT_DESKTOP_DOCS_URL =
  "https://github.com/vercel-labs/agent-desktop";

const SKILLS_REPO = "https://github.com/vercel-labs/agent-desktop";

/** The npm package is the only documented install path. */
export const AGENT_DESKTOP_INSTALL_COMMAND = "npm install -g agent-desktop";

export const AGENT_DESKTOP_UPDATE_COMMAND =
  "npm install -g agent-desktop@latest";

/** One permission, as the CLI reports it. `null` means unreadable. */
export type GrantState = boolean | null;

export interface AgentDesktopCli {
  path: string;
  version: string;
}

export interface AgentDesktopPermissions {
  accessibility: GrantState;
  screenRecording: GrantState;
  /** macOS automation (Apple Events); often `unknown` even when granted. */
  automation: GrantState;
  /** Empty when the probe succeeded. */
  error: string;
}

export interface AgentDesktopState {
  cli: AgentDesktopCli | null;
  skill: ManagedSkillState;
  permissions: AgentDesktopPermissions;
  /** What the CLI says it can present: window, menu, menu-bar-extras, ... */
  supportedSurfaces: string[];
  platform: NodeJS.Platform;
}

export function findAgentDesktopCli(): string | null {
  return findExecutable("agent-desktop");
}

function dataOf(out: string): Record<string, unknown> | null {
  const d = parseJsonLines(out)?.data;
  return d && typeof d === "object" ? (d as Record<string, unknown>) : null;
}

function grantOf(raw: unknown): GrantState {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const state = (raw as Record<string, unknown>).state;
  if (state === "granted") {
    return true;
  }
  if (state === "denied" || state === "missing") {
    return false;
  }
  return null;
}

async function permissionsOf(
  bin: string,
): Promise<AgentDesktopPermissions> {
  const unknown: AgentDesktopPermissions = {
    accessibility: null,
    screenRecording: null,
    automation: null,
    error: "",
  };
  try {
    // `agent-desktop status` carries the same permission block as
    // `permissions` and avoids a second subprocess; neither prompts, so both
    // are safe on every refresh (only `--request`/`--guide` can prompt).
    const out = await runCli(bin, ["status"], 20_000);
    const d = dataOf(out);
    const p = d?.permissions as Record<string, unknown> | undefined;
    if (!p) {
      return unknown;
    }
    return {
      accessibility: grantOf(p.accessibility),
      screenRecording: grantOf(p.screen_recording),
      automation: grantOf(p.automation),
      error: "",
    };
  } catch (e) {
    return { ...unknown, error: (e as Error).message };
  }
}

async function versionOf(bin: string): Promise<string> {
  try {
    const d = dataOf(await runCli(bin, ["version"], 10_000));
    return typeof d?.version === "string" ? d.version : "";
  } catch {
    return "";
  }
}

async function surfacesOf(bin: string): Promise<string[]> {
  try {
    const d = dataOf(await runCli(bin, ["status"], 20_000));
    const s = d?.supported_surfaces;
    return Array.isArray(s)
      ? s.filter((x): x is string => typeof x === "string")
      : [];
  } catch {
    return [];
  }
}

export async function readAgentDesktopState(
  cwd: string,
  opts: { detail?: boolean } = {},
): Promise<AgentDesktopState> {
  const bin = findAgentDesktopCli();
  const skill = readManagedSkill(cwd, AGENT_DESKTOP_SKILL_NAME);
  if (!bin) {
    return {
      cli: null,
      skill,
      permissions: {
        accessibility: null,
        screenRecording: null,
        automation: null,
        error: "",
      },
      supportedSurfaces: [],
      platform: process.platform,
    };
  }
  if (opts.detail === false) {
    return {
      cli: { path: bin, version: "" },
      skill,
      permissions: {
        accessibility: null,
        screenRecording: null,
        automation: null,
        error: "",
      },
      supportedSurfaces: [],
      platform: process.platform,
    };
  }
  const [version, permissions, supportedSurfaces] = await Promise.all([
    versionOf(bin),
    permissionsOf(bin),
    surfacesOf(bin),
  ]);
  return {
    cli: { path: bin, version },
    skill,
    permissions,
    supportedSurfaces,
    platform: process.platform,
  };
}

/**
 * The switch. The binary stays on PATH either way; what changes is whether
 * Claude Code loads the skill that teaches the agent to use it.
 */
export function setAgentDesktopSkillEnabled(
  cwd: string,
  enabled: boolean,
  source: Source = "user",
): string {
  if (enabled) {
    clearSkillOverride(cwd, source, AGENT_DESKTOP_SKILL_NAME);
    return (
      "Agent Desktop enabled — new sessions load the agent-desktop skill. " +
      "A project's own skill setting can still keep it off there."
    );
  }
  setSkillOverride(cwd, source, AGENT_DESKTOP_SKILL_NAME, "off");
  return (
    "Agent Desktop disabled for Claude Code — new sessions will not load the " +
    "agent-desktop skill. The CLI and the ~/.agent-desktop state stay installed."
  );
}

/** The skill installer, for the terminal. */
export function agentDesktopSkillCommand(): {
  command: string;
  resolved: boolean;
} {
  return skillsAddCommand(SKILLS_REPO, AGENT_DESKTOP_SKILL_NAME);
}

/**
 * The System Settings pane a grant is toggled in. On macOS the TCC grant
 * belongs to the app that launches the CLI (VS Code), so the page can take
 * the user straight to the right list instead of describing how to find it.
 */
export function agentDesktopPrivacyPaneUrl(
  pane: "accessibility" | "screen-recording" | "automation",
): string {
  const anchor =
    pane === "screen-recording"
      ? "Privacy_ScreenCapture"
      : pane === "automation"
        ? "Privacy_Automation"
        : "Privacy_Accessibility";
  return `x-apple.systempreferences:com.apple.preference.security?${anchor}`;
}

function fetchJson(url: string, timeoutMs = 6000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { accept: "application/json" } },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          res.resume();
          reject(new Error(`HTTP ${status}`));
          return;
        }
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          try {
            resolve(JSON.parse(body));
          } catch {
            reject(new Error("The registry answered with malformed JSON."));
          }
        });
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error("timeout"));
    });
    req.on("error", reject);
  });
}

/**
 * The newest published version on npm, or `""` when the registry cannot be
 * reached. Read-only and cheap: the registry's `latest` document is a few
 * hundred bytes, so an explicit "check" is the only time it is fetched.
 */
export async function readLatestAgentDesktopVersion(): Promise<string> {
  try {
    const data = (await fetchJson(
      "https://registry.npmjs.org/agent-desktop/latest",
    )) as { version?: unknown } | null;
    return typeof data?.version === "string" ? data.version : "";
  } catch {
    return "";
  }
}

/** What `permissions --guide` reports, or that it could not be asked. */
export type PermissionGuideState =
  | "started"
  | "already_running"
  | "not_needed"
  | "unavailable";

/**
 * Start agent-desktop's own permission guide. The CLI opens System Settings
 * with a panel naming the app to add, and moves to the next missing grant by
 * itself; the command returns at once, so the panel stays under the CLI's
 * responsibility (the launching app, which is VS Code in the page).
 */
export async function startAgentDesktopPermissionGuide(): Promise<{
  state: PermissionGuideState;
  error: string;
}> {
  const bin = findAgentDesktopCli();
  if (!bin) {
    return { state: "unavailable", error: "Agent Desktop is not installed." };
  }
  try {
    const d = dataOf(await runCli(bin, ["permissions", "--guide"], 20_000));
    const guide = d?.guide;
    if (
      guide === "started" ||
      guide === "already_running" ||
      guide === "not_needed"
    ) {
      return { state: guide, error: "" };
    }
    return {
      state: "unavailable",
      error: "The guide did not report a state.",
    };
  } catch (e) {
    return { state: "unavailable", error: (e as Error).message };
  }
}

/** True when `latest` is a newer release than `current` (dotted numbers). */
export function isNewerVersion(latest: string, current: string): boolean {
  const parts = (v: string): number[] =>
    v
      .trim()
      .replace(/^v/i, "")
      .split("-")[0]
      .split(".")
      .map((n) => Number.parseInt(n, 10) || 0);
  const a = parts(latest);
  const b = parts(current);
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) {
      return x > y;
    }
  }
  return false;
}
