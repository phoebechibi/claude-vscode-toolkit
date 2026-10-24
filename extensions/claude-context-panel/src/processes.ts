import { execFileSync } from "child_process";

/**
 * Best-effort mapping of a background shell command to the live process that
 * runs it, and killing that process group.
 *
 * There is no supported API for this. The CLI's `stop_task` control message
 * only works over the live stdio channel owned by whichever process launched
 * the CLI (the official extension), and background shells do not persist a
 * pid. The only thing observable from outside is the process tree: a
 * background command runs as a descendant of the session's CLI process, in
 * its own process group (a `zsh -c '<command>'` group leader with the real
 * program as a child).
 *
 * So the resolver walks the session pid's descendants, matches a descendant
 * group against the command, and the caller kills the negative pgid. It is
 * deliberately conservative: a generic command with no distinctive token, or
 * an ambiguous match across groups, resolves to nothing rather than killing
 * the wrong process. Windows is unsupported (no pgrep/pgid model).
 */
export interface MatchedProcess {
  /** The group leader pid; killing -pgid takes the whole group. */
  pgid: number;
  /** A representative descendant pid. */
  pid: number;
  /** The matched process's own command line, shown in the confirm dialog. */
  command: string;
}

interface ProcInfo {
  pid: number;
  ppid: number;
  pgid: number;
  command: string;
}

/** True on a platform that has the pgrep/pgid process model. */
export function canMatchProcesses(): boolean {
  return process.platform === "darwin" || process.platform === "linux";
}

/** This process's own group id, or undefined when it cannot be read. */
function processGroupOf(pid: number): number | undefined {
  try {
    const out = execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" });
    const n = Number(out.trim());
    return Number.isFinite(n) ? n : undefined;
  } catch {
    return undefined;
  }
}

/** Read the full process table once; exported so a refresh shares it. */
export function processTree(sessionPid: number): ProcInfo[] {
  return canMatchProcesses() ? descendants(sessionPid) : [];
}

/** Read every descendant of `rootPid` as flat rows. */
function descendants(rootPid: number): ProcInfo[] {
  // One ps call over all processes is cheaper and race-freer than recursively
  // spawning pgrep, and a machine of this kind has at most a few thousand rows.
  let out: string;
  try {
    out = execFileSync("ps", ["-axo", "pid=,ppid=,pgid=,command="], {
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch {
    return [];
  }
  const rows = new Map<number, ProcInfo>();
  for (const line of out.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/);
    if (!m) {
      continue;
    }
    const info: ProcInfo = {
      pid: Number(m[1]),
      ppid: Number(m[2]),
      pgid: Number(m[3]),
      command: m[4] ?? "",
    };
    rows.set(info.pid, info);
  }
  // Walk children transitively from the root.
  const byParent = new Map<number, number[]>();
  for (const r of rows.values()) {
    const list = byParent.get(r.ppid) ?? [];
    list.push(r.pid);
    byParent.set(r.ppid, list);
  }
  const result: ProcInfo[] = [];
  const stack = [rootPid];
  const seen = new Set<number>([rootPid]);
  while (stack.length) {
    const p = stack.pop()!;
    for (const child of byParent.get(p) ?? []) {
      if (seen.has(child)) {
        continue;
      }
      seen.add(child);
      const info = rows.get(child);
      if (info) {
        result.push(info);
      }
      stack.push(child);
    }
  }
  return result;
}

/**
 * Distinctive tokens of a command: paths, ports, long words. Short generic
 * words (python3, bash, run, test) are deliberately excluded so "python3"
 * alone can never match an unrelated interpreter.
 *
 * Numeric tokens are returned with their boundaries intact (`8801`, not the
 * bare digits) so a port cannot match inside a larger number like 188012.
 */
function fingerprints(command: string): { text: string; numeric: boolean }[] {
  const raw = command.toLowerCase().match(/[a-z0-9_./:=-]{5,}|(?<![0-9])\d{4,5}(?![0-9])/g) ?? [];
  const stop = new Set(["python", "python3", "pytest", "bash", "zsh", "node", "npm", "run", "test", "bin", "usr", "local", "home", "sh", "cmd", "exec"]);
  const out: { text: string; numeric: boolean }[] = [];
  const seen = new Set<string>();
  for (const tok of raw) {
    const numeric = /^\d{4,5}$/.test(tok);
    const t = tok.replace(/^[./-]+/, "");
    const add = (text: string) => {
      if (!seen.has(text)) {
        seen.add(text);
        out.push({ text, numeric });
      }
    };
    if (numeric) {
      add(tok); // port: keep as-is, already boundary-checked by the regex
    } else if (t.length >= 5 && !stop.has(t)) {
      add(t);
    }
  }
  return out;
}

/** Our own pgid, cached: it never changes for the life of the process. */
let cachedOwnPgid: number | undefined | null = null;
function ownProcessGroup(): number | undefined {
  if (cachedOwnPgid === null) {
    cachedOwnPgid = processGroupOf(process.pid);
  }
  return cachedOwnPgid;
}

/**
 * Resolve a background command to one descendant process group of the session.
 *
 * The shell wrapper (`zsh -c '<command>'`) is a group leader whose command
 * line embeds the full command, with the real program as a child in the same
 * group. A group qualifies only when its leader exists, it is distinct from
 * the session's own and our own groups, it scores the required tokens, and no
 * other group ties it. This is deliberately strict because the caller kills
 * the whole group.
 */
export function matchBackgroundProcess(
  sessionPid: number | undefined,
  command: string,
  tree?: ProcInfo[],
): MatchedProcess | null {
  if (!sessionPid || !canMatchProcesses()) {
    return null;
  }
  const needles = fingerprints(command);
  if (needles.length === 0) {
    return null;
  }

  // The caller may share one enumeration across several tasks per refresh;
  // otherwise take the cost of a single ps call.
  const procs = tree ?? descendants(sessionPid);
  if (!procs.length) {
    return null;
  }

  const byPid = new Map(procs.map((p) => [p.pid, p]));
  // The CLI's own group: on this machine several session CLIs share one VS
  // Code helper group, so matching it could SIGKILL unrelated sessions.
  const root = byPid.get(sessionPid);
  const rootPgid = root?.pgid;
  const ownPgid = ownProcessGroup();

  interface Candidate {
    score: number;
    hits: string[];
    leader: ProcInfo;
  }
  const groups = new Map<number, Candidate>();
  for (const p of procs) {
    if (p.pgid === ownPgid || p.pgid === rootPgid) {
      continue;
    }
    // Only the group leader identifies a killable background command. The
    // wrapper's argv contains the full command; a bare child (e.g. python3)
    // is generic on its own and must not name the group.
    if (p.pid !== p.pgid) {
      continue;
    }
    const hay = p.command.toLowerCase();
    const hits = needles.filter((n) => hay.includes(n.text)).map((n) => n.text);
    if (hits.length === 0) {
      continue;
    }
    const cur = groups.get(p.pgid);
    if (!cur || hits.length > cur.score) {
      groups.set(p.pgid, { score: hits.length, hits, leader: p });
    }
  }

  // Require either a strong single token (a port, a unique path/script) or two
  // corroborating tokens, so a stray substring cannot name a victim.
  const qualified = [...groups.values()].filter((g) => {
    const hasStrong = g.hits.some((h) => /^\d{4,5}$/.test(h) || h.includes("/") || h.includes(".") || h.length >= 10);
    return g.score >= 2 || (g.score === 1 && hasStrong);
  });
  if (!qualified.length) {
    return null;
  }
  qualified.sort((a, b) => b.score - a.score);
  const top = qualified[0];
  if (qualified.length > 1 && qualified[1].score === top.score) {
    return null; // ambiguous tie
  }
  return {
    pgid: top.leader.pgid,
    pid: top.leader.pid,
    command: top.leader.command,
  };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Send SIGTERM to a whole process group; escalate to SIGKILL if anything
 * survives. Async so the shared extension host is never blocked for the
 * grace period.
 */
export async function killProcessGroup(pgid: number): Promise<{ ok: boolean; detail: string }> {
  try {
    process.kill(-pgid, "SIGTERM");
  } catch (e: any) {
    // ESRCH means the group is already gone, which is the desired end state.
    if (e?.code !== "ESRCH") {
      return { ok: false, detail: `SIGTERM failed: ${e?.code ?? String(e)}` };
    }
    return { ok: true, detail: "already stopped" };
  }
  // Give processes a grace period without blocking the extension host.
  const deadline = Date.now() + 1500;
  while (Date.now() < deadline) {
    await sleep(150);
    if (!groupAlive(pgid)) {
      return { ok: true, detail: "terminated" };
    }
  }
  try {
    process.kill(-pgid, "SIGKILL");
    await sleep(150);
  } catch {
    /* ESRCH is fine */
  }
  return groupAlive(pgid)
    ? { ok: false, detail: "some processes survived SIGKILL" }
    : { ok: true, detail: "force-killed" };
}

/** True when any process in the group is still present. */
function groupAlive(pgid: number): boolean {
  try {
    execFileSync("pgrep", ["-g", String(pgid)], { stdio: ["ignore", "pipe", "ignore"] });
    return true;
  } catch {
    return false; // pgrep exits 1 when nothing matched
  }
}
