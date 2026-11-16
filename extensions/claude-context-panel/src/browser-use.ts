import { execFile, execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { claudeHomeDir, clearSkillOverride, setSkillOverride } from "./config";

/**
 * Reading and writing the state of ego lite — the browser whose page the agent
 * drives from a script, with the user's own logins and tabs.
 *
 * Three facts, each read from a different place, and they fail independently:
 *
 *   app      the desktop app, in the two places its installer puts it
 *   cli      the `ego-browser` command on PATH, plus what its embedded Node
 *            runtime answers
 *   skill    the `ego-browser` skill, which the app symlinks into every agent's
 *            skills directory and Claude Code loads at session start
 *
 * There is no MCP server and no TCC grant here, so the page must not pretend
 * there is: the only real switch is the skill, and this module writes it the
 * way Claude Code reads it — a `skillOverrides` entry in user settings — so
 * turning it off survives an app upgrade and does not depend on a symlink this
 * extension does not own.
 */

/** The skill name Claude Code and the app's symlink both use. */
export const EGO_SKILL_NAME = "ego-browser";

/** The activity-bar page that owns the skill's switch. */
export const EGO_MANAGED_BY = "browser-use";

export const EGO_DOCS_URL = "https://lite.ego.app/document/";

export const EGO_REPO_URL = "https://github.com/citrolabs/ego-lite";

export interface EgoApp {
  /** Absolute path to `ego lite.app`. */
  path: string;
  /** The bundle's version, from its Info.plist; "" when it has none. */
  version: string;
}

export interface EgoCli {
  /** Absolute path to the `ego-browser` executable. */
  path: string;
  /** The first line of `--version`, e.g. "ego-browser 0.6.3.17". */
  version: string;
}

/**
 * The skill's state on disk. `present` is about the link; `enabled` is the
 * user-level override, which is what the agent actually obeys. `shared` says
 * whether the link lives in a directory other agents read too — on this
 * machine `~/.claude/skills` is a symlink to `~/.agents/skills`, so the switch
 * is not Claude-only and the page must say so.
 */
export interface EgoSkill {
  present: boolean;
  enabled: boolean;
  /** The link's real target, resolved; "" when the link is missing. */
  target: string;
  /** True when the skill directory is shared with other agents. */
  shared: boolean;
  /** True when the link resolves to a directory that is gone. */
  broken: boolean;
}

export interface EgoState {
  /** The desktop app; null when it is not on disk. */
  app: EgoApp | null;
  /** The command an agent runs; null when it is not on PATH. */
  cli: EgoCli | null;
  /** The app process, so the page can say whether scripts can reach a page.
   *  Null where this platform's process table is not read. */
  running: boolean | null;
  skill: EgoSkill;
  /** Where the browser's own skills root lives, for the page to show. */
  sharedSkillRoot: string;
  platform: NodeJS.Platform;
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
 * The installed app, in the order its installer creates it.
 *
 * `/Applications` is where the installer puts it; `~/Applications` is its own
 * fallback and also where a per-user install lands. Windows is listed by the
 * installer's own path, but the page is honest about the CLI being the part
 * that matters there.
 */
export function findEgoApp(): string | null {
  const candidates: string[] = [];
  if (process.platform === "darwin") {
    candidates.push(
      path.join("/Applications", "ego lite.app"),
      path.join(os.homedir(), "Applications", "ego lite.app"),
    );
  } else if (process.platform === "win32") {
    const local = process.env.LOCALAPPDATA;
    if (local) {
      candidates.push(path.join(local, "Programs", "ego lite", "ego lite.exe"));
    }
  }
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) {
        return p;
      }
    } catch {
      /* unreadable candidate */
    }
  }
  return null;
}

/** `ego-browser` on PATH. The app's onboarding puts it in `~/.local/bin`, which
 *  a GUI-launched VS Code often does not have — so that directory is probed
 *  explicitly rather than trusting `PATH`. */
export function findEgoCli(): string | null {
  const exe = process.platform === "win32" ? "ego-browser.exe" : "ego-browser";
  const home = os.homedir();
  const candidates = [
    path.join(home, ".local", "bin", exe),
    path.join(home, ".ego", "bin", exe),
  ];
  for (const p of candidates) {
    if (isExecutable(p)) {
      return p;
    }
  }
  const dirs = (process.env.PATH ?? "").split(path.delimiter);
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

/** Run the CLI with a hard timeout; resolves with stdout, rejects with a
 *  message safe to show. */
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
        // `--version` writes to stderr, `skills` and `nodejs` to stdout;
        // callers only care that they got the text, not which stream carried
        // it. On failure the message above already prefers stderr.
        resolve(String(stdout) + String(stderr));
      },
    );
  });
}

/** Version from the bundle's Info.plist, which needs no launch and no CLI. */
function bundleVersion(appPath: string): string {
  if (process.platform !== "darwin") {
    return "";
  }
  const plist = path.join(appPath, "Contents", "Info.plist");
  try {
    const xml = fs.readFileSync(plist, "utf8");
    const m =
      /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(
        xml,
      );
    return m ? m[1].trim() : "";
  } catch {
    return "";
  }
}

/** `ego-browser --version` prints the CLI, Chromium and embedded Node versions
 *  on three indented lines; the first line is the one worth showing. */
async function cliVersionOf(bin: string): Promise<string> {
  const out = await run(bin, ["--version"], 10_000);
  const first = out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)[0];
  return first ?? "";
}

/** Whether the app's main process is up. Asked of the process table rather
 *  than the CLI: a missing CLI must not read as a stopped browser. `null` on a
 *  platform whose process table this module does not read, so the page can
 *  leave the row out instead of claiming "stopped". */
function appRunning(app: string | null): boolean | null {
  if (process.platform !== "darwin" || !app) {
    return null;
  }
  const main = path.join(app, "Contents", "MacOS", "ego lite");
  try {
    const ps = execFileSync(
      "/bin/ps",
      ["-axo", "comm="],
      { encoding: "utf8", timeout: 5_000, maxBuffer: 8 * 1024 * 1024 },
    ) as string;
    return ps
      .split(/\r?\n/)
      .some((line) => line.trim() === main);
  } catch {
    return null;
  }
}

/**
 * Whether a skill directory is shared with agents other than Claude Code.
 *
 * `~/.claude/skills` is a symlink to `~/.agents/skills` on a machine whose
 * skills were unified, and both roots are read by this panel for the same
 * reason. Writing the override into user settings is Claude-only either way,
 * but the *link* is not, and the page has to say which one the switch touches.
 */
function skillIsShared(): boolean {
  const claudeSkills = path.join(claudeHomeDir(), "skills");
  try {
    const real = fs.realpathSync(claudeSkills);
    let agents = path.join(os.homedir(), ".agents", "skills");
    try {
      agents = fs.realpathSync(agents);
    } catch {
      /* keep the literal path */
    }
    return real === agents;
  } catch {
    return false;
  }
}

function skillState(): EgoSkill {
  const link = path.join(claudeHomeDir(), "skills", EGO_SKILL_NAME);
  let present = false;
  let broken = false;
  let target = "";
  try {
    const st = fs.lstatSync(link);
    present = st.isSymbolicLink() || st.isDirectory();
    if (st.isSymbolicLink()) {
      try {
        target = fs.realpathSync(link);
      } catch {
        broken = true;
        target = fs.readlinkSync(link);
      }
    } else {
      target = fs.realpathSync(link);
    }
  } catch {
    present = false;
  }
  // The override is read from the same settings file the Skills tab writes, so
  // the page and the tab can never disagree about what "on" means.
  const enabled = readEgoSkillEnabled();
  return { present, enabled, target, shared: skillIsShared(), broken };
}

/** True unless user settings say `off`. Unknown files read as enabled, which
 *  is what Claude Code does with no override. */
function readEgoSkillEnabled(): boolean {
  const file = path.join(claudeHomeDir(), "settings.json");
  try {
    const d = JSON.parse(fs.readFileSync(file, "utf8")) as {
      skillOverrides?: Record<string, unknown>;
    };
    return d?.skillOverrides?.[EGO_SKILL_NAME] !== "off";
  } catch {
    return true;
  }
}

export async function readEgoState(): Promise<EgoState> {
  const appPath = findEgoApp();
  const cliPath = findEgoCli();
  const app: EgoApp | null = appPath
    ? { path: appPath, version: bundleVersion(appPath) }
    : null;
  const cli: EgoCli | null = cliPath
    ? {
        path: cliPath,
        version: await cliVersionOf(cliPath).catch(() => ""),
      }
    : null;
  return {
    app,
    cli,
    running: appRunning(appPath),
    skill: skillState(),
    sharedSkillRoot: path.join(os.homedir(), ".agents", "skills"),
    platform: process.platform,
  };
}

/**
 * Turn the skill on or off the way Claude Code reads it.
 *
 * The override, not the link, is the switch. Removing the link would take the
 * skill away from every other agent that shares the directory, and the app
 * would simply recreate it on its next launch — so the page writes user
 * settings and leaves the file where the app put it. A stale override outranks
 * the app's own upgrade, which is exactly what makes the switch survive one.
 */
export function setEgoSkillEnabled(cwd: string, enabled: boolean): string {
  if (enabled) {
    clearSkillOverride(cwd, "user", EGO_SKILL_NAME);
    return (
      "Browser Use enabled — new sessions load the ego-browser skill. " +
      "A project's own skill setting can still keep it off there."
    );
  }
  setSkillOverride(cwd, "user", EGO_SKILL_NAME, "off");
  return (
    "Browser Use disabled for Claude Code — new sessions will not load the " +
    "ego-browser skill."
  );
}

/** What the CLI needs before its first script: a one-line health check that
 *  proves the embedded Node runtime and the browser service both answer. */
export async function checkEgoCli(): Promise<string> {
  const bin = findEgoCli();
  if (!bin) {
    throw new Error(
      "ego-browser is not on PATH. Finish ego lite's first-run onboarding, or add ~/.local/bin to PATH.",
    );
  }
  await run(bin, ["nodejs", "-e", "console.log('ego-browser ready')"], 30_000);
  return "ego-browser answered its health check.";
}
