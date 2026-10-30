/**
 * The disk side of busy detection: which transcripts belong to this window's
 * workspace folders, what titles do they offer, and when were they last
 * written.
 *
 * The store is the CLI's own: `~/.claude/projects/<escaped-cwd>/<session>.jsonl`.
 * Read-only — a transcript is never written, and only files whose mtime or
 * size changed since the last look are re-parsed, so a pass costs a readdir
 * and a stat per session, plus a re-read only for the sessions that are
 * actually being written to right now.
 */
import * as fs from "fs";
import * as path from "path";
import { escapeProjectDir, extractTitles } from "../session-titles";
import { isTurnOpen } from "./turn";

export interface SessionFile {
  /** Every title the transcript offers for its session. */
  titles: string[];
  /** Last modification: a live turn rewrites its file. */
  mtimeMs: number;
  /** The last message is an assistant entry whose turn has not finished. */
  turnOpen: boolean;
}

/** The tail window that decides `turnOpen`: the last message is all that matters. */
const TAIL_BYTES = 256 * 1024;

const cache = new Map<
  string,
  { mtimeMs: number; size: number; titles: string[]; turnOpen: boolean }
>();

/**
 * The transcript files of `folders` (worktree subfolders of a folder are part
 * of that folder's project). Empty when the store is missing — the caller
 * then has no busy signal at all and must not invent one.
 */
export function sessionFiles(
  folders: readonly string[],
  projectsRoot: string,
): SessionFile[] {
  let names: string[];
  try {
    names = fs.readdirSync(projectsRoot);
  } catch {
    return [];
  }
  const dirs: string[] = [];
  for (const folder of folders) {
    const dir = escapeProjectDir(folder);
    if (names.includes(dir)) dirs.push(dir);
  }

  const files: SessionFile[] = [];
  for (const dir of dirs) {
    let entries: string[];
    try {
      entries = fs.readdirSync(path.join(projectsRoot, dir));
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!name.endsWith(".jsonl") || name.includes(".rewound-")) continue;
      const file = path.join(projectsRoot, dir, name);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(file);
      } catch {
        continue;
      }
      const hit = cache.get(file);
      if (hit && hit.mtimeMs === stat.mtimeMs && hit.size === stat.size) {
        files.push({
          titles: hit.titles,
          mtimeMs: stat.mtimeMs,
          turnOpen: hit.turnOpen,
        });
        continue;
      }
      let text = "";
      try {
        text = fs.readFileSync(file, "utf8");
      } catch {
        text = "";
      }
      const titles = text === "" ? [] : extractTitles(text);
      const turnOpen = text === "" ? false : isTurnOpen(tailOf(text));
      cache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, titles, turnOpen });
      files.push({ titles, mtimeMs: stat.mtimeMs, turnOpen });
    }
  }
  return files;
}

/**
 * The last `TAIL_BYTES` of a transcript. The file is already in memory, so
 * this slices a string rather than re-reading; the slice starts mid-line,
 * which `isTurnOpen` tolerates (a partial line fails the `{` pre-filter).
 */
function tailOf(text: string): string {
  return text.length <= TAIL_BYTES ? text : text.slice(text.length - TAIL_BYTES);
}
