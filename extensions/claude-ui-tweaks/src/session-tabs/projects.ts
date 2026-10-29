/**
 * The disk side of title attribution: which transcripts belong to this
 * window's workspace folders, and what titles do they offer.
 *
 * The store is the CLI's own: `~/.claude/projects/<escaped-cwd>/<session>.jsonl`.
 * This module only reads — never writes, never follows symlinks out of the
 * tree — and caches per file by mtime+size, so a pass costs a readdir and a
 * stat per session, not a re-parse.
 */
import * as fs from "fs";
import * as path from "path";
import {
  escapeProjectDir,
  extractTitles,
  worktreeDirPrefix,
} from "../session-titles";

/** Head and tail windows per transcript: renames land at the tail, the first prompt at the head. */
const HEAD_BYTES = 96 * 1024;
const TAIL_BYTES = 96 * 1024;

const cache = new Map<string, { mtimeMs: number; size: number; titles: string[] }>();

/**
 * Every title any transcript of `folders` (or of one of their worktrees)
 * offers. `null` when the projects root itself is missing — the caller must
 * treat that as "cannot attribute anything" and close nothing.
 */
export function collectProjectTitles(folders: readonly string[], projectsRoot: string): string[] | null {
  if (!fs.existsSync(projectsRoot)) return null;
  let all: string[];
  try {
    all = fs.readdirSync(projectsRoot);
  } catch {
    return null;
  }
  const dirs: string[] = [];
  for (const folder of folders) {
    const dir = path.join(projectsRoot, escapeProjectDir(folder));
    if (all.includes(path.basename(dir))) dirs.push(dir);
    const prefix = worktreeDirPrefix(folder);
    for (const name of all) {
      if (name.startsWith(prefix)) dirs.push(path.join(projectsRoot, name));
    }
  }

  const titles: string[] = [];
  for (const dir of dirs) {
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith(".jsonl") || name.includes(".rewound-")) continue;
      const file = path.join(dir, name);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(file);
      } catch {
        continue;
      }
      const hit = cache.get(file);
      if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
        titles.push(...hit.titles);
        continue;
      }
      const parsed = readTitles(file, stat.size);
      cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, titles: parsed });
      titles.push(...parsed);
    }
  }
  return titles;
}

function readTitles(file: string, size: number): string[] {
  try {
    if (size <= HEAD_BYTES + TAIL_BYTES) {
      return extractTitles(fs.readFileSync(file, "utf8"), "");
    }
    const fd = fs.openSync(file, "r");
    try {
      const head = Buffer.alloc(HEAD_BYTES);
      fs.readSync(fd, head, 0, HEAD_BYTES, 0);
      const tail = Buffer.alloc(TAIL_BYTES);
      fs.readSync(fd, tail, 0, TAIL_BYTES, size - TAIL_BYTES);
      return extractTitles(head.toString("utf8"), tail.toString("utf8"));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
}
