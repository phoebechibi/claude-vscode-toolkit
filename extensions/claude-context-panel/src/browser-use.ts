import * as https from "node:https";
import {
  clearSkillOverride,
  setSkillOverride,
  type Source,
} from "./config";
import {
  findExecutable,
  readManagedSkill,
  runCli,
  skillsAddCommand,
} from "./provider-support";

/**
 * Reading and writing the state of agent-browser — the native Rust CLI from
 * Vercel Labs that gives an agent a browser it drives one command at a time.
 *
 * Three facts, each read from a different place, and they fail independently:
 *
 *   cli      the `agent-browser` command, plus the version line it prints
 *   browser  the Chrome `agent-browser doctor --json` reports it will drive
 *   skill    the `agent-browser` skill, installed from its own repo by the
 *            skills.sh installer, and the override Claude Code obeys
 *   sessions whether any live session exists, asked of the CLI's own list
 *
 * There is no desktop app and no OS grant here, so the page must not pretend
 * there is: the real switch is the skill, and the page writes it the way
 * Claude Code reads it — a `skillOverrides` entry in user settings.
 *
 * This module owned the ego lite page before the 0.39 rewrite. ego lite had
 * a desktop app to point at; agent-browser does not — it downloads Chrome for
 * Testing (or attaches to a running Chrome over CDP), and every fact about
 * that browser comes from the CLI itself rather than a bundle on disk.
 */

/** The skill name Claude Code and the skills.sh installer both use. */
export const AGENT_BROWSER_SKILL_NAME = "agent-browser";

/** The activity-bar page that owns the skill's switch. */
export const AGENT_BROWSER_MANAGED_BY = "browser-use";

export const AGENT_BROWSER_REPO_URL =
  "https://github.com/vercel-labs/agent-browser";

export const AGENT_BROWSER_DOCS_URL = "https://agent-browser.dev";

/** The install the docs list first; the binary is a native per-platform
 *  package, so a global install links it on the first run. Installed into the
 *  version-independent `~/.local` prefix so an nvm Node upgrade does not
 *  remove it with the old Node version's global packages. */
export const AGENT_BROWSER_INSTALL_COMMAND =
  'npm install -g --prefix "$HOME/.local" agent-browser';

/** Chrome for Testing downloads on the first `install`, after the package. */
export const AGENT_BROWSER_BROWSER_INSTALL_COMMAND = "agent-browser install";

export const AGENT_BROWSER_UPDATE_COMMAND =
  'npm install -g --prefix "$HOME/.local" agent-browser@latest';

/** The skills.sh repo the installer reads. */
const SKILLS_REPO = "https://github.com/vercel-labs/agent-browser";

/** One installed browser, as `agent-browser doctor --json` reports it. */
export interface BrowserBinary {
  /** "Google Chrome", "Chrome for Testing", or whatever product it found. */
  name: string;
  version: string;
}

export interface AgentBrowserCli {
  /** Absolute path to the `agent-browser` executable. */
  path: string;
  /** The version the CLI prints, e.g. "0.45.0"; "" when it answered nothing. */
  version: string;
}

/**
 * The skill's state on disk. `present` is about the files; `enabled` is the
 * user-level override, which is what the agent actually obeys. `shared` says
 * whether the skill directory is read by agents other than Claude Code — on
 * this machine `~/.claude/skills` is a symlink to `~/.agents/skills`, so the
 * switch is not Claude-only and the page must say so.
 */
export interface AgentBrowserSkill {
  present: boolean;
  /** The copy under Claude Code's own skills root resolves. */
  claudeLinked: boolean;
  enabled: boolean;
  /** The resolved skill directory, "" when missing. */
  target: string;
  /** True when the skill directory is shared with other agents. */
  shared: boolean;
  /** True when the entry exists but its target is gone. */
  broken: boolean;
}

export interface AgentBrowserState {
  /** The command an agent runs; null when it is not on PATH. */
  cli: AgentBrowserCli | null;
  /** The browser the CLI found, null before `agent-browser install`. */
  browser: BrowserBinary | null;
  /** Active sessions, from the CLI's own list. Null when it could not be
   *  asked, so the page can leave the row out instead of claiming "stopped". */
  sessions: string[] | null;
  skill: AgentBrowserSkill;
  platform: NodeJS.Platform;
}

/**
 * The executable, in the order it lands.
 *
 * A global npm install writes it into the Node bin directory — on this machine
 * `~/.nvm/versions/node/<version>/bin`, which a GUI-launched VS Code often does
 * not see and which an nvm Node upgrade deletes — so the shared lookup probes
 * the version-independent `~/.local/bin` first, then nvm newest-first, the
 * usual roots and PATH.
 */
export function findAgentBrowserCli(): string | null {
  return findExecutable("agent-browser");
}

/** `agent-browser --version` prints e.g. "agent-browser 0.45.0". The page
 *  shows the number, not the product name. */
async function cliVersionOf(bin: string): Promise<string> {
  const out = await runCli(bin, ["--version"], 10_000).catch(() => "");
  const first =
    out
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)[0] ?? "";
  return first.replace(/^agent-browser\s+/i, "");
}

/**
 * The browser the CLI will drive, from `doctor`'s JSON report.
 *
 * `doctor` probes Chrome for Testing first and then the system Chrome; the
 * document is the CLI's own answer, so the page reports it rather than
 * re-implementing the probe. `--offline --quick` keeps the read under a
 * second: no registry check and no launch test.
 */
async function browserOf(bin: string): Promise<BrowserBinary | null> {
  let out: string;
  try {
    out = await runCli(bin, ["doctor", "--offline", "--quick", "--json"], 20_000);
  } catch {
    return null;
  }
  let doc: unknown;
  try {
    doc = JSON.parse(out.trim());
  } catch {
    return null;
  }
  const checks = (doc as { checks?: unknown })?.checks;
  if (!Array.isArray(checks)) {
    return null;
  }
  for (const c of checks as Array<Record<string, unknown>>) {
    if (String(c?.id ?? "") !== "chrome.installed" || String(c?.status) !== "pass") {
      continue;
    }
    // e.g. "Google Chrome 154.0.8037.58 at /Applications/Google Chrome.app/…"
    const m = /^(.+?)\s+(\S+)\s+at\s+\//.exec(String(c?.message ?? ""));
    if (m) {
      return { name: m[1].trim(), version: m[2] };
    }
  }
  return null;
}

/** Active sessions, from the CLI's own list. Null when it could not be asked. */
async function sessionsOf(bin: string): Promise<string[] | null> {
  let out: string;
  try {
    out = await runCli(bin, ["session", "list", "--json"], 10_000);
  } catch {
    return null;
  }
  let doc: unknown;
  try {
    doc = JSON.parse(out.trim());
  } catch {
    return null;
  }
  const list = (doc as { data?: { sessions?: unknown } })?.data?.sessions;
  if (!Array.isArray(list)) {
    return null;
  }
  return list.map((s) => String(s)).sort();
}

/** The skill's state, read through the same helper the Computer Use page uses
 *  so the two pages can never disagree about what "installed" means. */
function skillState(cwd: string): AgentBrowserSkill {
  const s = readManagedSkill(cwd, AGENT_BROWSER_SKILL_NAME);
  return {
    present: s.present,
    claudeLinked: s.claudeLinked,
    enabled: s.enabled,
    target: s.target,
    shared: s.shared,
    broken: s.broken,
  };
}

/**
 * Read the whole state.
 *
 * `detail: false` skips the session list — the Skills tab needs only the skill
 * state — while the Browser page asks for the full read.
 */
export async function readAgentBrowserState(
  cwd: string,
  opts: { detail?: boolean } = {},
): Promise<AgentBrowserState> {
  const binPath = findAgentBrowserCli();
  const skill = skillState(cwd);
  if (!binPath) {
    return {
      cli: null,
      browser: null,
      sessions: null,
      skill,
      platform: process.platform,
    };
  }
  const [version, browser, sessions] = await Promise.all([
    cliVersionOf(binPath),
    browserOf(binPath),
    opts.detail === false ? Promise.resolve(null) : sessionsOf(binPath),
  ]);
  return {
    cli: { path: binPath, version },
    browser,
    sessions,
    skill,
    platform: process.platform,
  };
}

/**
 * Turn the skill on or off the way Claude Code reads it.
 *
 * The override, not the files, is the switch. The skill directory is shared
 * with every other agent that reads it, and the skills.sh installer can
 * recreate it — so the page writes user settings and leaves the files where
 * they were. A stale override outranks the installer, which is exactly what
 * makes the switch survive an update.
 */
export function setAgentBrowserSkillEnabled(
  cwd: string,
  enabled: boolean,
  source: Source = "user",
): string {
  if (enabled) {
    clearSkillOverride(cwd, source, AGENT_BROWSER_SKILL_NAME);
    return (
      "Browser Use enabled — new sessions load the agent-browser skill. " +
      "A project's own skill setting can still keep it off there."
    );
  }
  setSkillOverride(cwd, source, AGENT_BROWSER_SKILL_NAME, "off");
  return (
    "Browser Use disabled for Claude Code — new sessions will not load the " +
    "agent-browser skill. The CLI and its browser stay installed."
  );
}

/** The skill installer, for the terminal. Same installer as Computer Use. */
export function agentBrowserSkillCommand(): {
  command: string;
  resolved: boolean;
} {
  return skillsAddCommand(SKILLS_REPO, AGENT_BROWSER_SKILL_NAME);
}

/** What the CLI needs before its first command: the version line it prints,
 *  and the fact that a browser is installed at all. */
export async function checkAgentBrowserCli(): Promise<string> {
  const bin = findAgentBrowserCli();
  if (!bin) {
    throw new Error(
      `agent-browser is not on PATH. Run ${AGENT_BROWSER_INSTALL_COMMAND}, then press Check.`,
    );
  }
  const [version, browser] = await Promise.all([
    cliVersionOf(bin),
    browserOf(bin),
  ]);
  if (!browser) {
    return (
      "agent-browser answered, but no browser is installed. " +
      `Run "${bin}" install.`
    );
  }
  return `${version ? `agent-browser ${version}` : "agent-browser"} answered; ${
    browser.name
  } ${browser.version} is installed.`;
}

/** The newest published version on npm, or "" when the registry cannot be
 *  reached. Read-only and cheap, so an explicit Check is the only fetch. */
export async function readLatestAgentBrowserVersion(): Promise<string> {
  return new Promise((resolve) => {
    const req = https.get(
      "https://registry.npmjs.org/agent-browser/latest",
      { headers: { accept: "application/json" } },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          res.resume();
          resolve("");
          return;
        }
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          try {
            const data = JSON.parse(body) as { version?: unknown } | null;
            resolve(typeof data?.version === "string" ? data.version : "");
          } catch {
            resolve("");
          }
        });
      },
    );
    req.setTimeout(6000, () => {
      req.destroy(new Error("timeout"));
    });
    req.on("error", () => resolve(""));
  });
}
