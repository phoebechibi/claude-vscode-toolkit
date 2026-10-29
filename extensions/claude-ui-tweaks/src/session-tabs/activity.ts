/**
 * "Is a session of this project still running?", read from the CLI's
 * transcript store.
 *
 * A running conversation appends to its `.jsonl` continuously, so the newest
 * mtime under the project's transcript directory is a streaming signal the
 * tab API does not have: a turn in progress keeps the file hot, a finished
 * one goes cold. Directory names are the official host's own encoding of the
 * workspace path (every character that is not alphanumeric or a dash becomes
 * a dash).
 *
 * Read-only, mtime only — no transcript content is ever read.
 */
import * as fs from "fs";
import * as path from "path";

export function escapeProjectDir(fsPath: string): string {
  return fsPath.replace(/[^a-zA-Z0-9-]/g, "-");
}

/** The transcript directories of `folders` that actually exist. */
export function projectDirs(
  folders: readonly string[],
  projectsRoot: string,
): string[] {
  let names: string[];
  try {
    names = fs.readdirSync(projectsRoot);
  } catch {
    return [];
  }
  const dirs: string[] = [];
  for (const folder of folders) {
    const dir = escapeProjectDir(folder);
    if (names.includes(dir)) dirs.push(path.join(projectsRoot, dir));
  }
  return dirs;
}

/**
 * Milliseconds since the newest transcript write under `dirs`, or `null` when
 * nothing could be stat-ed (unknown — the caller must not treat unknown as
 * idle).
 */
export function latestWriteMsAgo(
  dirs: readonly string[],
  now: number,
): number | null {
  let newest = 0;
  for (const dir of dirs) {
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!name.endsWith(".jsonl")) continue;
      try {
        const mtime = fs.statSync(path.join(dir, name)).mtimeMs;
        if (mtime > newest) newest = mtime;
      } catch {
        continue;
      }
    }
  }
  return newest === 0 ? null : Math.max(0, now - newest);
}
