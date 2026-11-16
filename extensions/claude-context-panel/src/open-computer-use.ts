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
import {
  findExecutable,
  parseJsonLines,
  readManagedSkill,
  runCli,
  skillsAddCommand,
  type ManagedSkillState,
} from "./provider-support";

/**
 * Reading and writing the state of Open Computer Use (OCU).
 *
 * OCU is wired as a user-scope MCP server plus its skill. Its nine tools are a
 * deliberate compatibility surface, so the MCP entry is the switch that gives
 * the agent the tools; the skill explains how to use them.
 *
 * One trap is encoded here: plain `ocu doctor` **launches macOS onboarding**.
 * State reads therefore only ever run `ocu doctor --json`, and the plain form is
 * reserved for the user-triggered permission guide.
 */

export const OCU_SERVER_NAME = "open-computer-use";

export const OCU_SKILL_NAME = "open-computer-use";

export const OCU_LABEL = "Open Computer Use";

export const OCU_REPO_URL = "https://github.com/iFurySt/open-computer-use";

export const OCU_DOCS_URL = "https://github.com/iFurySt/open-computer-use";

const SKILLS_REPO = "https://github.com/iFurySt/open-computer-use";

export const OCU_INSTALL_COMMAND = "npm install -g open-computer-use";

export type GrantState = boolean | null;

export interface OcuCli {
  path: string;
  version: string;
}

export interface OcuPermissions {
  accessibility: GrantState;
  screenRecording: GrantState;
  /** `allGranted` from the doctor payload; null when unreadable. */
  allGranted: GrantState;
  error: string;
}

export interface OcuState {
  cli: OcuCli | null;
  mcp: { present: boolean; enabled: boolean };
  skill: ManagedSkillState;
  permissions: OcuPermissions;
  platform: NodeJS.Platform;
}

export function findOcuCli(): string | null {
  // The package ships both `ocu` and `open-computer-use`; either answers.
  return findExecutable("ocu") ?? findExecutable("open-computer-use");
}

function boolOf(v: unknown): GrantState {
  return typeof v === "boolean" ? v : null;
}

async function versionOf(bin: string): Promise<string> {
  try {
    const out = await runCli(bin, ["version"], 10_000);
    const first = out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)[0];
    return first ?? "";
  } catch {
    return "";
  }
}

async function permissionsOf(bin: string): Promise<OcuPermissions> {
  const unknown: OcuPermissions = {
    accessibility: null,
    screenRecording: null,
    allGranted: null,
    error: "",
  };
  try {
    // --json is load-bearing: the bare form launches onboarding.
    const out = await runCli(bin, ["doctor", "--json"], 20_000);
    const d = parseJsonLines(out);
    if (!d) {
      return { ...unknown, error: "ocu doctor returned no JSON" };
    }
    return {
      accessibility: boolOf(d.accessibilityTrusted),
      screenRecording: boolOf(d.screenCaptureGranted),
      allGranted: boolOf(d.allGranted),
      error: "",
    };
  } catch (e) {
    return { ...unknown, error: (e as Error).message };
  }
}

/** The user-scope entry this page owns, never a project's own copy. */
function mcpState(cwd: string): { present: boolean; enabled: boolean } {
  const entry = listMcpServers(cwd, "all").servers.find(
    (s) => s.name === OCU_SERVER_NAME && s.scope === "user",
  );
  return { present: !!entry, enabled: !!entry?.enabled };
}

export async function readOcuState(
  cwd: string,
  opts: { detail?: boolean } = {},
): Promise<OcuState> {
  const bin = findOcuCli();
  const mcp = mcpState(cwd);
  const skill = readManagedSkill(cwd, OCU_SKILL_NAME);
  if (!bin) {
    return {
      cli: null,
      mcp,
      skill,
      permissions: {
        accessibility: null,
        screenRecording: null,
        allGranted: null,
        error: "",
      },
      platform: process.platform,
    };
  }
  if (opts.detail === false) {
    return {
      cli: { path: bin, version: "" },
      mcp,
      skill,
      permissions: {
        accessibility: null,
        screenRecording: null,
        allGranted: null,
        error: "",
      },
      platform: process.platform,
    };
  }
  const [version, permissions] = await Promise.all([
    versionOf(bin),
    permissionsOf(bin),
  ]);
  return {
    cli: { path: bin, version },
    mcp,
    skill,
    permissions,
    platform: process.platform,
  };
}

/**
 * Register the MCP server, then make sure the skill is on.
 *
 * An existing entry is enabled rather than rewritten: it may carry flags or a
 * wrapper this page does not model. A failed skill step does not undo the MCP
 * half — the tools are what make OCU usable.
 */
export async function enableOcu(cwd: string): Promise<string> {
  const bin = findOcuCli();
  if (!bin) {
    throw new Error("Open Computer Use is not installed yet.");
  }
  const mcp = mcpState(cwd);
  if (mcp.present) {
    setMcpEnabled(cwd, OCU_SERVER_NAME, "user", true);
  } else {
    saveMcpServer(
      cwd,
      {
        name: OCU_SERVER_NAME,
        scope: "user",
        transport: "stdio",
        command: bin,
        args: ["mcp"],
      },
      null,
    );
  }
  const skill = readManagedSkill(cwd, OCU_SKILL_NAME);
  if (skill.present) {
    clearSkillOverride(cwd, "user", OCU_SKILL_NAME);
  }
  return skill.present
    ? "Open Computer Use enabled — MCP server registered and its skill is on."
    : "MCP server registered. The open-computer-use skill is not installed; use Install skill below to add it.";
}

export function disableOcu(cwd: string): string {
  const mcp = mcpState(cwd);
  if (mcp.present) {
    deleteMcpServer(cwd, OCU_SERVER_NAME, "user");
  }
  const skill = readManagedSkill(cwd, OCU_SKILL_NAME);
  const hadSkill = skill.present || skill.userOverride === "on";
  if (hadSkill) {
    setSkillOverride(cwd, "user", OCU_SKILL_NAME, "off");
  }
  return (
    "Open Computer Use disabled — the MCP server was removed" +
    (hadSkill ? " and its skill turned off." : ".") +
    " The npm package and its helper stay installed."
  );
}

export function ocuSkillCommand(): { command: string; resolved: boolean } {
  return skillsAddCommand(SKILLS_REPO, OCU_SKILL_NAME);
}
