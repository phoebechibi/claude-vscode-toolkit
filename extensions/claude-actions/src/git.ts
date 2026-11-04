import { execFile } from "child_process";
import * as fs from "fs";
import * as path from "path";

/** The diff text is a few hundred kilobytes at most; 20 MB is a safety valve. */
const GIT_MAX_BUFFER = 20 * 1024 * 1024;
/** A single untracked file is read only up to this size. */
const UNTRACKED_FILE_LIMIT = 256 * 1024;
/** Untracked files are included in full only up to this many lines each. */
const UNTRACKED_LINE_LIMIT = 400;
/** ...and only this many of them, newest listing first. */
const UNTRACKED_FILE_LIMIT_COUNT = 25;

/** Lockfiles: generated bookkeeping whose contents say nothing about intent. */
const GENERATED_BASENAMES = new Set([
  "bun.lockb",
  "cargo.lock",
  "composer.lock",
  "flake.lock",
  "gemfile.lock",
  "go.sum",
  "mix.lock",
  "npm-shrinkwrap.json",
  "package-lock.json",
  "pdm.lock",
  "pipfile.lock",
  "pnpm-lock.yaml",
  "podfile.lock",
  "poetry.lock",
  "pubspec.lock",
  "uv.lock",
  "yarn.lock",
]);

/** Minified bundles and source maps, matched by suffix. */
const GENERATED_SUFFIXES = [".min.js", ".min.css", ".map"];

/**
 * True for files whose diff is noise in a commit message. A change with many
 * files is often dominated by these: a single lockfile can fill the whole
 * character budget, and the CLI then spends its time on text nobody reads.
 * They are still named in the prompt, only their contents are left out.
 */
export function isGeneratedPath(relative: string): boolean {
  const base = path.posix.basename(relative.replace(/\\/g, "/")).toLowerCase();
  return (
    GENERATED_BASENAMES.has(base) ||
    GENERATED_SUFFIXES.some((suffix) => base.endsWith(suffix))
  );
}

interface CompactedDiff {
  text: string;
  /** Paths whose contents were replaced by a one-line note. */
  omitted: string[];
}

/** Replaces the body of each generated file's diff with a note, keeping its name. */
function compactGeneratedDiff(diff: string): CompactedDiff {
  if (!diff.trim()) {
    return { text: diff, omitted: [] };
  }
  const omitted: string[] = [];
  const text = diff
    .split(/(?=^diff --git )/m)
    .map((block) => {
      const header = /^diff --git a\/(.+?) b\/([^\r\n]+)$/m.exec(block);
      const relative = header?.[2];
      if (!relative || !isGeneratedPath(relative)) {
        return block;
      }
      omitted.push(relative);
      return `diff --git a/${relative} b/${relative}\n[... generated file; contents omitted ...]\n`;
    })
    .join("");
  return { text, omitted };
}

function formatOmitted(paths: string[]): string {
  const unique = [...new Set(paths)];
  const shown = unique.slice(0, 12);
  const lines = shown.map((relative) => `- ${relative}`);
  if (unique.length > shown.length) {
    lines.push(`- ...and ${unique.length - shown.length} more`);
  }
  return lines.join("\n");
}

export type ChangeScope = "auto" | "staged" | "all";

export interface GitChanges {
  /** Absolute path of the repository root. */
  root: string;
  /** Current branch name, or `HEAD` when detached. */
  branch: string;
  /** True when the section shown comes from the index. */
  staged: boolean;
  /** Recent commit subjects, newest first; empty when the repo has no commits. */
  recentSubjects: string[];
  /** Ready-to-send description of the changes. */
  diff: string;
  /** How many untracked files were folded into the diff. */
  untrackedCount: number;
  /** How many lockfile or generated files were listed without their contents. */
  omittedCount: number;
  truncated: boolean;
  /** False when there is nothing to describe. */
  hasChanges: boolean;
}

/**
 * Runs git and resolves its stdout. The promise rejects with the child's
 * stderr attached so callers can show the real reason instead of "exit 128".
 */
export function git(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { cwd, encoding: "utf8", maxBuffer: GIT_MAX_BUFFER },
      (error, stdout, stderr) => {
        if (error) {
          reject(Object.assign(new Error(stderr.trim() || error.message), { stderr: stderr.trim() }));
        } else {
          resolve(stdout);
        }
      },
    );
  });
}

/** Runs git, returning an empty string for any failure (missing HEAD, no repo). */
async function gitOrEmpty(args: string[], cwd: string): Promise<string> {
  try {
    return await git(args, cwd);
  } catch {
    return "";
  }
}

/**
 * Returns the repository root that contains `start`, or undefined when the
 * directory is not inside a work tree.
 */
export async function findRepositoryRoot(start: string): Promise<string | undefined> {
  try {
    const top = (await git(["rev-parse", "--show-toplevel"], start)).trim();
    return top || undefined;
  } catch {
    return undefined;
  }
}

function isBinary(buffer: Buffer): boolean {
  const scan = buffer.subarray(0, Math.min(buffer.length, 8000));
  return scan.includes(0);
}

/** Renders an untracked file as a new-file diff hunk, or undefined to skip it. */
function untrackedAsDiff(root: string, relative: string): string | undefined {
  const absolute = path.join(root, relative);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(absolute);
  } catch {
    return undefined;
  }
  if (!stat.isFile() || stat.size > UNTRACKED_FILE_LIMIT) {
    return undefined;
  }
  let buffer: Buffer;
  try {
    buffer = fs.readFileSync(absolute);
  } catch {
    return undefined;
  }
  if (isBinary(buffer)) {
    return undefined;
  }
  const lines = buffer.toString("utf8").split("\n");
  const shown = lines.slice(0, UNTRACKED_LINE_LIMIT);
  const added = shown.map((line) => `+${line}`).join("\n");
  const suffix = lines.length > shown.length ? "\n[... file truncated ...]" : "";
  return [
    `diff --git a/${relative} b/${relative}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${relative}`,
    `@@ -0,0 +1,${shown.length} @@`,
    added + suffix,
  ].join("\n");
}

function truncate(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) {
    return { text, truncated: false };
  }
  let cut = text.lastIndexOf("\n", max);
  if (cut < max * 0.6) {
    cut = max;
  }
  return {
    text: `${text.slice(0, cut)}\n[... diff truncated at ${max} characters ...]`,
    truncated: true,
  };
}

/**
 * Collects the diff for `root` according to `scope`.
 *
 * `auto` prefers the index, because that is what a commit would contain; when
 * nothing is staged it falls back to the working tree so the command still
 * does something useful before the user has staged anything.
 */
export async function collectChanges(
  root: string,
  scope: ChangeScope,
  maxDiffCharacters: number,
): Promise<GitChanges> {
  const [branchRaw, stagedDiff, unstagedDiff, untrackedList, recentRaw] = await Promise.all([
    gitOrEmpty(["rev-parse", "--abbrev-ref", "HEAD"], root),
    gitOrEmpty(["diff", "--cached", "--no-color", "--no-ext-diff", "--unified=3"], root),
    gitOrEmpty(["diff", "--no-color", "--no-ext-diff", "--unified=3"], root),
    gitOrEmpty(["ls-files", "--others", "--exclude-standard", "-z"], root),
    gitOrEmpty(["log", "-n", "5", "--format=%s"], root),
  ]);

  // Generated files are dropped before the count is applied, so a handful of
  // lockfiles cannot crowd the files a message should be written from out of
  // the untracked budget.
  const untrackedPaths = untrackedList.split("\0").filter(Boolean);
  const untrackedGenerated = untrackedPaths.filter(isGeneratedPath);
  const untrackedDiffs = untrackedPaths
    .filter((relative) => !isGeneratedPath(relative))
    .slice(0, UNTRACKED_FILE_LIMIT_COUNT)
    .map((relative) => untrackedAsDiff(root, relative))
    .filter((entry): entry is string => Boolean(entry));

  const staged = compactGeneratedDiff(stagedDiff);
  const unstaged = compactGeneratedDiff(unstagedDiff);

  const sections: string[] = [];
  const omitted: string[] = [];
  const addStaged = () => {
    if (staged.text.trim()) {
      sections.push(`### Staged changes\n${staged.text.trim()}`);
      omitted.push(...staged.omitted);
    }
  };
  const addWorkingTree = () => {
    if (unstaged.text.trim()) {
      sections.push(`### Unstaged changes\n${unstaged.text.trim()}`);
      omitted.push(...unstaged.omitted);
    }
    if (untrackedDiffs.length > 0) {
      sections.push(`### New files (untracked)\n${untrackedDiffs.join("\n\n")}`);
    }
    omitted.push(...untrackedGenerated);
  };

  if (scope === "staged") {
    addStaged();
  } else if (scope === "all") {
    addStaged();
    addWorkingTree();
  } else if (stagedDiff.trim()) {
    // `auto`: the index is what the next commit would contain, so prefer it.
    addStaged();
  } else {
    addWorkingTree();
  }

  const joined = sections.join("\n\n").trim();
  const limited = truncate(joined, maxDiffCharacters);
  // Appended after truncation: the names matter more than the tail of a large
  // diff, so they must survive it.
  const omittedSection =
    omitted.length > 0
      ? `### Omitted from the diff (lockfiles and generated files)\n${formatOmitted(omitted)}`
      : "";
  const diff = [limited.text, omittedSection].filter(Boolean).join("\n\n");

  return {
    root,
    branch: branchRaw.trim() || "HEAD",
    staged: sections.some((section) => section.startsWith("### Staged changes")),
    recentSubjects: recentRaw
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
    diff,
    untrackedCount: untrackedDiffs.length,
    omittedCount: [...new Set(omitted)].length,
    truncated: limited.truncated,
    hasChanges: joined.length > 0 || omitted.length > 0,
  };
}
