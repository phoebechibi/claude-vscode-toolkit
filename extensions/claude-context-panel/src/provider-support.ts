import { execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  claudeHomeDir,
  readSkillOverridesFrom,
  readSkillOverridesUpTo,
} from "./config";
import type { SkillOverride } from "./estimate";

/**
 * Shared probing for the Computer Use providers.
 *
 * The page reports facts the CLIs themselves answer, but it cannot trust the
 * PATH a GUI-launched VS Code inherits: on this machine every Node-installed
 * provider lives under `~/.nvm/versions/node/<version>/bin`, which the app does
 * not see. Every lookup therefore probes the usual install roots explicitly
 * before falling back to PATH, and every command runs with a hard timeout so a
 * hung daemon cannot freeze the page.
 */

export interface ManagedSkillState {
  /** A resolvable `SKILL.md` exists in one of the two skills roots. */
  present: boolean;
  /** The entry under Claude Code's own skills root resolves. This is the copy
   *  Claude Code loads; a skill installed only for another agent is not. */
  claudeLinked: boolean;
  /** Effective override is not `"off"`. */
  enabled: boolean;
  /** What the user tier says, or null when it sets nothing. */
  userOverride: SkillOverride | null;
  /** What the full user < project < local cascade says, defaulting to "on". */
  effectiveOverride: SkillOverride;
  /** The directory holding the entry, "" when missing. */
  root: string;
  /** The resolved skill directory, "" when missing. */
  target: string;
  /** `~/.claude/skills` resolves to `~/.agents/skills` on this machine. */
  shared: boolean;
  /** The entry exists but its symlink target is gone. */
  broken: boolean;
}

/** True for a regular, executable file. */
export function isExecutable(p: string): boolean {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Node versions installed by nvm, newest first. */
function nvmBinDirs(): string[] {
  const root = process.env.NVM_DIR ?? path.join(os.homedir(), ".nvm");
  const versions = path.join(root, "versions", "node");
  try {
    return fs
      .readdirSync(versions)
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((v) => path.join(versions, v, "bin"))
      .filter((p) => {
        try {
          return fs.statSync(p).isDirectory();
        } catch {
          return false;
        }
      });
  } catch {
    return [];
  }
}

/**
 * Find a command in the places a GUI-launched VS Code does not inherit, then in
 * PATH. `extraDirs` come first so a caller can prefer a specific install.
 *
 * The version-independent `~/.local/bin` comes before nvm's per-version bin
 * dirs: a provider installed there survives `nvm uninstall` of the Node version
 * that happened to be active when it was installed.
 */
export function findExecutable(
  name: string,
  extraDirs: readonly string[] = [],
): string | null {
  const exts =
    process.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  const dirs = [
    ...extraDirs,
    path.join(os.homedir(), ".local", "bin"),
    path.join(os.homedir(), ".npm-global", "bin"),
    ...nvmBinDirs(),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    ...(process.env.PATH ?? "").split(path.delimiter),
  ];
  const seen = new Set<string>();
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) {
      continue;
    }
    seen.add(dir);
    for (const ext of exts) {
      const p = path.join(dir, name + ext);
      if (isExecutable(p)) {
        return p;
      }
    }
  }
  return null;
}

/** The npx that installed the provider CLIs, for the skill installer command. */
export function findNpx(): string | null {
  return findExecutable("npx");
}

/** Quote one argument for a POSIX shell. */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** Run a CLI with a hard timeout. Both streams are returned because some
 *  commands (`agent-browser --version`) answer on stderr. */
export function runCli(
  bin: string,
  args: string[],
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { encoding: "utf8", timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const out = String(stdout ?? "");
        const err = String(stderr ?? "");
        if (error) {
          const detail = (err || out).trim();
          reject(new Error(detail || error.message));
          return;
        }
        resolve(out + err);
      },
    );
  });
}

/** The last line that parses as a JSON object. The CLIs print one envelope
 *  per call, but a warning on stderr can share the captured stream; parsing
 *  line-by-line keeps that from turning a good payload into an error. */
export function parseJsonLines(out: string): Record<string, unknown> | null {
  const lines = out.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim();
    if (!line.startsWith("{")) {
      continue;
    }
    try {
      const j = JSON.parse(line) as unknown;
      if (j && typeof j === "object") {
        return j as Record<string, unknown>;
      }
    } catch {
      /* keep looking */
    }
  }
  return null;
}

/** Whether `~/.claude/skills` is the same directory as `~/.agents/skills`. */
export function skillsRootIsShared(): boolean {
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

/** Resolve one entry under a skills root, distinguishing a broken link from a
 *  missing one and requiring a real SKILL.md. */
function resolveEntry(
  dir: string,
): { target: string; broken: boolean } | null {
  const full = dir;
  try {
    const st = fs.lstatSync(full);
    let broken = false;
    let target = full;
    if (st.isSymbolicLink()) {
      try {
        target = fs.realpathSync(full);
      } catch {
        broken = true;
        target = full;
      }
    } else {
      target = fs.realpathSync(full);
    }
    return { target, broken };
  } catch {
    return null;
  }
}

/**
 * The skill's state on disk, as Claude Code and the other agents see it.
 *
 * `present` is about the files; `claudeLinked` is about Claude Code's own root.
 * They differ when a skill was installed for Codex or Cursor but not linked
 * into `~/.claude/skills`, which must not read as "on" on this page.
 */
export function readManagedSkill(
  cwd: string,
  name: string,
): ManagedSkillState {
  const claudeRoot = path.join(claudeHomeDir(), "skills");
  const agentsRoot = path.join(os.homedir(), ".agents", "skills");
  const claudeEntry = resolveEntry(path.join(claudeRoot, name));
  const agentsEntry = resolveEntry(path.join(agentsRoot, name));
  const chosen =
    claudeEntry && !claudeEntry.broken
      ? { root: claudeRoot, ...claudeEntry }
      : agentsEntry && !agentsEntry.broken
        ? { root: agentsRoot, ...agentsEntry }
        : claudeEntry
          ? { root: claudeRoot, ...claudeEntry }
          : agentsEntry
            ? { root: agentsRoot, ...agentsEntry }
            : null;
  const broken = !!chosen?.broken;
  const present = !!(
    chosen &&
    !chosen.broken &&
    fs.existsSync(path.join(chosen.target, "SKILL.md"))
  );
  const userOverrides = readSkillOverridesFrom(cwd, "user");
  const effectiveOverrides = readSkillOverridesUpTo(cwd, "local");
  const userOverride = userOverrides[name] ?? null;
  const effectiveOverride = effectiveOverrides[name] ?? "on";
  return {
    present,
    claudeLinked: !!(claudeEntry && !claudeEntry.broken),
    enabled: effectiveOverride !== "off",
    userOverride,
    effectiveOverride,
    root: chosen?.root ?? "",
    target: present ? chosen!.target : "",
    shared: skillsRootIsShared(),
    broken,
  };
}

/** The canonical skill installer command for one repo skill. Absolute npx when
 *  a GUI-launched VS Code cannot see PATH; `resolved` says which was used. */
export function skillsAddCommand(
  repo: string,
  skill: string,
): { command: string; resolved: boolean } {
  const npx = findNpx();
  const args = [
    "--yes",
    "skills",
    "add",
    repo,
    "--skill",
    skill,
    "--global",
    "--agent",
    "claude-code",
    "--yes",
  ];
  const command = `${npx ? shellQuote(npx) : "npx"} ${args
    .map((a) => (/^[A-Za-z0-9_./:@-]+$/.test(a) ? a : shellQuote(a)))
    .join(" ")}`;
  return { command, resolved: !!npx };
}
