import {
  clearSkillOverride,
  setSkillOverride,
  type Source,
} from "./config";
import { deleteMcpServer, listMcpServers } from "./mcp-config";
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
 *
 * The page also knows about the two providers it used to manage. When Agent
 * Desktop is switched on, any surviving Cua / Open Computer Use wiring is
 * retired once, with a modal naming it: their MCP entries are removed and
 * their skill overrides set off, but nothing is uninstalled. After that they
 * are ordinary entries in the MCP and Skills tabs again.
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

/** The two providers the page no longer manages, kept here so the one-time
 *  retirement names the same strings the old page wrote. */
const LEGACY_CUA_SERVER = "cua-computer-use";
const LEGACY_CUA_SKILL = "cua-driver";
const LEGACY_OCU_SERVER = "open-computer-use";
const LEGACY_OCU_SKILL = "open-computer-use";

export interface ResidualWiring {
  /** Anything from the old providers is still wired. */
  present: boolean;
  /** Human names for the page note and the modal title. */
  labels: string[];
  /** One line per exact change the retirement will make. */
  changes: string[];
}

/**
 * What of the old provider page is still wired.
 *
 * This is deliberately machine-wide: a user-scope MCP entry is removed even
 * when this project had disabled it, because other projects still load it. A
 * skill is retired whenever it would load anywhere.
 */
export function readResidualWiring(cwd: string): ResidualWiring {
  const servers = listMcpServers(cwd, "all").servers;
  const hasUserServer = (name: string): boolean =>
    !!servers.find((s) => s.name === name && s.scope === "user");
  const cuaMcp = hasUserServer(LEGACY_CUA_SERVER);
  const ocuMcp = hasUserServer(LEGACY_OCU_SERVER);
  const cuaSkillState = readManagedSkill(cwd, LEGACY_CUA_SKILL);
  const ocuSkillState = readManagedSkill(cwd, LEGACY_OCU_SKILL);
  // A skill counts as residual only if it would load: the files exist and the
  // user tier has not switched them off. An "off" override is what the
  // retirement writes, so this is also what makes the warning disappear.
  const cuaSkill =
    cuaSkillState.present && cuaSkillState.userOverride !== "off";
  const ocuSkill =
    ocuSkillState.present && ocuSkillState.userOverride !== "off";
  const labels: string[] = [];
  const changes: string[] = [];
  if (cuaMcp || cuaSkill) {
    labels.push("Cua Driver");
  }
  if (ocuMcp || ocuSkill) {
    labels.push("Open Computer Use");
  }
  if (cuaMcp) {
    changes.push(`remove ${LEGACY_CUA_SERVER} from ~/.claude.json`);
  }
  if (ocuMcp) {
    changes.push(`remove ${LEGACY_OCU_SERVER} from ~/.claude.json`);
  }
  if (cuaSkill) {
    changes.push(`turn off the ${LEGACY_CUA_SKILL} skill`);
  }
  if (ocuSkill) {
    changes.push(`turn off the ${LEGACY_OCU_SKILL} skill`);
  }
  return { present: changes.length > 0, labels, changes };
}

/** Retire the old providers once. Their installs and skill files stay. */
export function retireResidualWiring(cwd: string): string {
  const residual = readResidualWiring(cwd);
  if (!residual.present) {
    return "";
  }
  const servers = listMcpServers(cwd, "all").servers;
  const userHas = (name: string): boolean =>
    !!servers.find((s) => s.name === name && s.scope === "user");
  if (userHas(LEGACY_CUA_SERVER)) {
    deleteMcpServer(cwd, LEGACY_CUA_SERVER, "user");
  }
  if (userHas(LEGACY_OCU_SERVER)) {
    deleteMcpServer(cwd, LEGACY_OCU_SERVER, "user");
  }
  // Mirrors the detector: only a skill that would load is worth switching off,
  // and writing "off" twice would rewrite the settings file on every enable.
  for (const name of [LEGACY_CUA_SKILL, LEGACY_OCU_SKILL]) {
    const skill = readManagedSkill(cwd, name);
    if (skill.present && skill.userOverride !== "off") {
      setSkillOverride(cwd, "user", name, "off");
    }
  }
  return (
    `Switched off ${residual.labels.join(
      " and ",
    )} — their MCP entries were removed and their skills turned off. ` +
    "Nothing was uninstalled."
  );
}

/** The System Settings pane for one macOS grant. Deep links are documented by
 *  Apple and stable across macOS versions; they only open the pane. */
export function privacyPaneUrl(
  grant: "accessibility" | "screen-recording",
): string {
  return grant === "accessibility"
    ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
    : "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture";
}
