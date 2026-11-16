import {
  AGENT_DESKTOP_DOCS_URL,
  AGENT_DESKTOP_INSTALL_COMMAND,
  AGENT_DESKTOP_LABEL,
  AGENT_DESKTOP_SKILL_NAME,
  agentDesktopSkillCommand,
  findAgentDesktopCli,
  readAgentDesktopState,
  setAgentDesktopSkillEnabled,
  type AgentDesktopState,
} from "./agent-desktop";
import {
  CUA_DOCS_URL,
  CUA_INSTALL_COMMAND,
  CUA_SERVER_NAME,
  CUA_SKILL_NAME,
  disableCua,
  enableCua,
  findCuaDriver,
  readCuaState,
  type CuaState,
} from "./computer-use";
import {
  OCU_DOCS_URL,
  OCU_INSTALL_COMMAND,
  OCU_LABEL,
  OCU_SERVER_NAME,
  OCU_SKILL_NAME,
  disableOcu,
  enableOcu,
  findOcuCli,
  ocuSkillCommand,
  readOcuState,
  type OcuState,
} from "./open-computer-use";
import { clearSkillOverride } from "./config";
import { shellQuote } from "./provider-support";

/**
 * The Computer Use page's provider layer.
 *
 * Three providers can drive the desktop, and exactly one should be wired into
 * a session at a time: two sets of tools (an MCP server plus a skill, or a
 * skill alone) would both claim the same tasks, and Cua's MCP surface is not
 * free context. This module answers what each provider's state *is*, what
 * switching to one would *change*, and then performs it — so the webview never
 * re-derives a rule and the confirmation modal names every file it touches.
 *
 * The three readers are independent: a missing CLI, a hung daemon or a
 * malformed settings file in one provider must not blank the other two.
 */

export type ComputerUseProviderId = "agent-desktop" | "cua" | "ocu";

export const PROVIDER_IDS: readonly ComputerUseProviderId[] = [
  "agent-desktop",
  "cua",
  "ocu",
];

/** agent-desktop is the default because it needs no daemon and no MCP. */
export const DEFAULT_PROVIDER: ComputerUseProviderId = "agent-desktop";

/** `marker` on rows the Computer Use page owns in the Skills and MCP tabs. */
export const COMPUTER_USE_MANAGED_BY = "computer-use";

export const COMPUTER_USE_MANAGED_SKILLS: ReadonlySet<string> = new Set([
  CUA_SKILL_NAME,
  AGENT_DESKTOP_SKILL_NAME,
  OCU_SKILL_NAME,
]);

export const COMPUTER_USE_MANAGED_MCP_SERVERS: ReadonlySet<string> = new Set([
  CUA_SERVER_NAME,
  OCU_SERVER_NAME,
]);

export function isProviderId(v: unknown): v is ComputerUseProviderId {
  return v === "agent-desktop" || v === "cua" || v === "ocu";
}

export function providerLabel(id: ComputerUseProviderId): string {
  return id === "agent-desktop"
    ? AGENT_DESKTOP_LABEL
    : id === "cua"
      ? "Cua Driver"
      : OCU_LABEL;
}

export function docsUrlFor(id: ComputerUseProviderId): string {
  return id === "agent-desktop"
    ? AGENT_DESKTOP_DOCS_URL
    : id === "cua"
      ? CUA_DOCS_URL
      : OCU_DOCS_URL;
}

export function installCommandFor(id: ComputerUseProviderId): string {
  return id === "agent-desktop"
    ? AGENT_DESKTOP_INSTALL_COMMAND
    : id === "cua"
      ? CUA_INSTALL_COMMAND
      : OCU_INSTALL_COMMAND;
}

/** What one provider row needs. `note` is host-computed prose for any abnormal
 *  state, so the webview never has to re-derive the activation rules. */
export interface ProviderSummary {
  id: ComputerUseProviderId;
  label: string;
  /** Wired into Claude Code: the MCP entry (Cua/OCU) or the skill (agent). */
  active: boolean;
  /** Found on disk / PATH. A missing program disables the switch. */
  installed: boolean;
  /** Version for the row, "" when not read yet. */
  version: string;
  /** Something is half-wired and the row should say so. */
  attention: boolean;
  note: string;
  /** Only agent-desktop has no MCP; this is how the planner knows whether the
   *  installer still has to run. */
  skill: { present: boolean; claudeLinked: boolean; enabled: boolean } | null;
  /** A user-scope MCP entry exists. `active` also needs it enabled *for this
   *  project*, but the entry itself is machine-wide, so switching away has to
   *  remove it even when it was disabled here. */
  mcpPresent: boolean;
  /** The skill would load somewhere: present and not switched off. */
  skillOn: boolean;
}

/** The selected provider's detail cards. */
export type ProviderDetail =
  | ({ id: "agent-desktop"; summary: ProviderSummary } & AgentDesktopState)
  | ({ id: "cua"; summary: ProviderSummary } & CuaState)
  | ({ id: "ocu"; summary: ProviderSummary } & OcuState);

export interface ComputerUseState {
  platform: NodeJS.Platform;
  selected: ComputerUseProviderId;
  summaries: Record<ComputerUseProviderId, ProviderSummary>;
  /** Invariant: `detail.id === selected`. */
  detail: ProviderDetail;
}

interface SkillWiring {
  present: boolean;
  claudeLinked: boolean;
  enabled: boolean;
  userOverride: string | null;
}

/** One provider's wiring verdict plus the prose that explains a partial one. */
function wiringOf(
  id: ComputerUseProviderId,
  installed: boolean,
  mcp: { present: boolean; enabled: boolean } | null,
  skill: SkillWiring,
): { active: boolean; attention: boolean; note: string } {
  if (id === "agent-desktop") {
    const active =
      installed && skill.present && skill.claudeLinked && skill.enabled;
    if (active) {
      return { active: true, attention: false, note: "" };
    }
    if (!installed) {
      return {
        active: false,
        attention: false,
        note: "Not installed — install the CLI, then switch it on.",
      };
    }
    if (!skill.present) {
      return {
        active: false,
        attention: skill.userOverride === "off",
        note: "Skill not installed; switching on runs its installer.",
      };
    }
    if (!skill.claudeLinked) {
      return {
        active: false,
        attention: true,
        note: "Installed for other agents but not linked into Claude Code.",
      };
    }
    return {
      active: false,
      attention: true,
      note: "Installed but switched off for Claude Code.",
    };
  }
  const server = id === "cua" ? CUA_SERVER_NAME : OCU_SERVER_NAME;
  const mcpOn = !!mcp?.present && !!mcp?.enabled;
  if (!installed) {
    return {
      active: false,
      attention: mcpOn,
      note: mcpOn
        ? `${server} is registered but its program is missing.`
        : "Not installed.",
    };
  }
  if (!mcpOn) {
    const skillOn = skill.present && skill.enabled;
    return {
      active: false,
      attention: skillOn,
      note: skillOn
        ? `Skill is on but ${server} is not registered.`
        : mcp?.present
          ? `Registered but disabled for this project.`
          : "",
    };
  }
  // The MCP server is the switch for these two providers, as it was before
  // this page grew providers: an entry that is present and enabled is what
  // gives the agent its tools. A missing or switched-off skill is a real
  // warning — it costs the workflow guide — but the provider is not off.
  if (!skill.present) {
    return {
      active: true,
      attention: true,
      note: "MCP server is on; its skill is not installed.",
    };
  }
  if (!skill.enabled) {
    return {
      active: true,
      attention: true,
      note: "MCP server is on but the skill is switched off.",
    };
  }
  return { active: true, attention: false, note: "" };
}

export async function readComputerUseState(
  cwd: string,
  selectedRaw: unknown,
  opts: { detail?: boolean } = {},
): Promise<ComputerUseState> {
  const selected = isProviderId(selectedRaw) ? selectedRaw : DEFAULT_PROVIDER;
  const detail = opts.detail !== false;
  const [agent, cua, ocu] = await Promise.all([
    readAgentDesktopState(cwd, {
      detail: detail && selected === "agent-desktop",
    }),
    readCuaState(cwd, { detail: detail && selected === "cua" }),
    readOcuState(cwd, { detail: detail && selected === "ocu" }),
  ]);
  const build = (
    id: ComputerUseProviderId,
    installed: boolean,
    version: string,
    mcp: { present: boolean; enabled: boolean } | null,
    skill: SkillWiring,
  ): ProviderSummary => {
    const w = wiringOf(id, installed, mcp, skill);
    return {
      id,
      label: providerLabel(id),
      active: w.active,
      installed,
      version,
      attention: w.attention,
      note: w.note,
      skill: id === "agent-desktop" ? {
        present: skill.present,
        claudeLinked: skill.claudeLinked,
        enabled: skill.enabled,
      } : null,
      mcpPresent: !!mcp?.present,
      skillOn: skill.present && skill.enabled,
    };
  };
  const summaries: Record<ComputerUseProviderId, ProviderSummary> = {
    "agent-desktop": build(
      "agent-desktop",
      !!agent.cli,
      agent.cli?.version ?? "",
      null,
      agent.skill,
    ),
    cua: build(
      "cua",
      !!cua.installed,
      cua.installed?.version ?? "",
      cua.mcp,
      cua.skill,
    ),
    ocu: build("ocu", !!ocu.cli, ocu.cli?.version ?? "", ocu.mcp, ocu.skill),
  };
  const activeCount = PROVIDER_IDS.filter((id) => summaries[id].active).length;
  if (activeCount > 1) {
    for (const id of PROVIDER_IDS) {
      if (summaries[id].active) {
        summaries[id].attention = true;
        summaries[id].note =
          "More than one provider is wired. Switching to one turns the others off.";
      }
    }
  }
  const detailOut: ProviderDetail =
    selected === "agent-desktop"
      ? { id: "agent-desktop", summary: summaries["agent-desktop"], ...agent }
      : selected === "cua"
        ? { id: "cua", summary: summaries.cua, ...cua }
        : { id: "ocu", summary: summaries.ocu, ...ocu };
  return {
    platform: process.platform,
    selected,
    summaries,
    detail: detailOut,
  };
}

export interface CleanupStep {
  id: ComputerUseProviderId;
  label: string;
  /** Lines describing exactly what turning this one off changes. */
  changes: string[];
}

export interface ActivationPlan {
  target: ComputerUseProviderId;
  targetLabel: string;
  /** Cleanup actions on the other active providers, in display order. */
  cleanup: CleanupStep[];
  /** The skill installer must run before the target can be active. */
  runSkillInstall: boolean;
  /** Why the target cannot be activated at all, "" when it can. */
  blockedReason: string;
  /** Non-blocking caveat shown in the modal. */
  warning: string;
}

/**
 * What switching to `target` would change. Pure, so the modal and the page are
 * built from the same answer and a cancelled dialog writes nothing.
 *
 * Cleanup follows the machine-wide facts, not this project's view: a
 * user-scope MCP entry is removed even when the current project had disabled
 * it, because other projects still load it; a skill is switched off whenever
 * it would load anywhere. Installs are never removed.
 */
export function planActivation(
  summaries: Record<ComputerUseProviderId, ProviderSummary>,
  target: ComputerUseProviderId,
): ActivationPlan {
  const targetSummary = summaries[target];
  const cleanup: CleanupStep[] = [];
  for (const id of PROVIDER_IDS) {
    if (id === target) {
      continue;
    }
    const s = summaries[id];
    const changes: string[] = [];
    if (id === "agent-desktop") {
      if (s.skillOn) {
        changes.push(
          `turn off the ${AGENT_DESKTOP_SKILL_NAME} skill for Claude Code; the CLI and its state stay installed`,
        );
      }
    } else {
      const server = id === "cua" ? CUA_SERVER_NAME : OCU_SERVER_NAME;
      if (s.mcpPresent) {
        changes.push(`remove ${server} from ~/.claude.json`);
      }
      if (s.skillOn) {
        changes.push(
          id === "cua"
            ? `turn off the ${CUA_SKILL_NAME} skill; Cua Driver and its files stay installed`
            : `turn off the ${OCU_SKILL_NAME} skill; the npm package stays installed`,
        );
      }
    }
    if (changes.length) {
      cleanup.push({ id, label: s.label, changes });
    }
  }
  const blockedReason = targetSummary.installed
    ? ""
    : `${targetSummary.label} is not installed. Run "${installCommandFor(
        target,
      )}" first.`;
  const runSkillInstall =
    target === "agent-desktop" &&
    targetSummary.installed &&
    !!targetSummary.skill &&
    !targetSummary.skill.present;
  const warning =
    runSkillInstall && !agentDesktopSkillCommand().resolved
      ? "npx was not found from this app; the terminal's own profile may still resolve it."
      : "";
  return {
    target,
    targetLabel: targetSummary.label,
    cleanup,
    runSkillInstall,
    blockedReason,
    warning,
  };
}

/** The one modal body. Every change this will make is named here, so the user
 *  can decline before anything is written. */
export function describeActivationPlan(plan: ActivationPlan): string {
  const lines: string[] = [];
  for (const step of plan.cleanup) {
    lines.push(`• ${step.label}`);
    for (const c of step.changes) {
      lines.push(`   – ${c}`);
    }
  }
  const body: string[] = [];
  if (lines.length) {
    body.push("This will:", ...lines);
  }
  if (plan.runSkillInstall) {
    body.push(
      "",
      "It will also install the agent-desktop skill by running, in a terminal:",
      agentDesktopSkillCommand().command,
    );
  }
  if (!lines.length) {
    body.push(
      plan.target === "agent-desktop"
        ? "No MCP entry is written."
        : `It writes the ${
            plan.target === "cua" ? CUA_SERVER_NAME : OCU_SERVER_NAME
          } MCP entry.`,
    );
  }
  if (plan.warning) {
    body.push("", plan.warning);
  }
  body.push(
    "",
    "Nothing is uninstalled. The change takes effect in a new conversation.",
  );
  return body.join("\n");
}

export interface ActivationResult {
  message: string;
  terminal?: { title: string; command: string };
}

/**
 * Perform a plan: clean up the others, then enable the target.
 *
 * Cleanup first so a failure in the target's wiring cannot leave two providers
 * active; the retry path is simply to activate again.
 */
export async function applyActivation(
  cwd: string,
  plan: ActivationPlan,
): Promise<ActivationResult> {
  if (plan.blockedReason) {
    throw new Error(plan.blockedReason);
  }
  const notes: string[] = [];
  for (const step of plan.cleanup) {
    if (step.id === "cua") {
      notes.push(disableCua(cwd));
    } else if (step.id === "ocu") {
      notes.push(disableOcu(cwd));
    } else {
      notes.push(setAgentDesktopSkillEnabled(cwd, false));
    }
  }
  let terminal: ActivationResult["terminal"];
  if (plan.target === "agent-desktop") {
    clearSkillOverride(cwd, "user", AGENT_DESKTOP_SKILL_NAME);
    if (plan.runSkillInstall) {
      terminal = {
        title: "Install agent-desktop skill",
        command: agentDesktopSkillCommand().command,
      };
      notes.push(
        "Agent Desktop switched on. Its skill is installing in a terminal — press Refresh when it finishes.",
      );
    } else {
      notes.push(
        "Agent Desktop enabled — new sessions load the agent-desktop skill.",
      );
    }
  } else if (plan.target === "cua") {
    notes.push(await enableCua(cwd));
  } else {
    notes.push(await enableOcu(cwd));
  }
  return { message: notes.join(" "), terminal };
}

/** Turn one provider off without touching the others. */
export function deactivateProvider(
  cwd: string,
  id: ComputerUseProviderId,
): string {
  if (id === "cua") {
    return disableCua(cwd);
  }
  if (id === "ocu") {
    return disableOcu(cwd);
  }
  return setAgentDesktopSkillEnabled(cwd, false);
}

export interface PermissionGuide {
  /** Terminal tab title. */
  title: string;
  /** Command to run there. */
  command: string;
  /** What the user should do once it starts. */
  flash: string;
}

/**
 * The provider's own routing to a grant, run in a terminal.
 *
 * None of these is a silent fix: Cua and OCU launch their own dialogs or
 * onboarding, and agent-desktop opens System Settings with a guide — the click
 * itself is always the user's.
 */
export function permissionGuideFor(
  id: ComputerUseProviderId,
): PermissionGuide {
  if (id === "agent-desktop") {
    const bin = findAgentDesktopCli();
    if (!bin) {
      throw new Error("Agent Desktop is not installed yet.");
    }
    if (process.platform !== "darwin") {
      throw new Error(
        "Accessibility grants are macOS-only; this system asks at run time.",
      );
    }
    return {
      title: "Agent Desktop permissions",
      command: `${shellQuote(bin)} permissions --guide`,
      flash:
        "Approve VS Code (the app that launches the CLI) in System Settings, then press Refresh.",
    };
  }
  if (id === "cua") {
    const bin = findCuaDriver();
    if (!bin) {
      throw new Error("Cua Driver is not installed yet.");
    }
    return {
      title: "Cua permissions",
      command: `${shellQuote(bin)} permissions grant`,
      flash: "Approve Cua Driver in System Settings, then press Refresh.",
    };
  }
  const bin = findOcuCli();
  if (!bin) {
    throw new Error("Open Computer Use is not installed yet.");
  }
  return {
    title: "Open Computer Use permissions",
    command: `${shellQuote(bin)} doctor`,
    flash:
      "OCU's onboarding is running in the terminal; grant its helper, then press Refresh.",
  };
}

/** The skill installer command for a provider, when it has one. */
export function skillCommandFor(
  id: ComputerUseProviderId,
): { command: string; resolved: boolean } | null {
  if (id === "agent-desktop") {
    return agentDesktopSkillCommand();
  }
  if (id === "ocu") {
    return ocuSkillCommand();
  }
  return null;
}
