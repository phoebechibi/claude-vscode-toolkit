import * as fs from "fs";
import * as path from "path";

/**
 * Small JSON-file helpers shared by the config writers (MCP, plugins).
 *
 * The important distinction is between a tolerant read for LISTING (a missing
 * or malformed file should not blank a panel) and a guarded read for WRITING
 * (starting from `{}` on a parse error would erase every other key).
 */

/** Best-effort read: missing, unreadable or malformed all yield null. */
export function readJsonFile(p: string): any {
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

/**
 * Read a JSON file for a write. A missing file is `{}`; malformed JSON THROWS,
 * because starting from `{}` on a parse error would erase every other key in
 * the file on the next write.
 */
export function readJsonForWrite(p: string): any {
  let raw: string;
  try {
    raw = fs.readFileSync(p, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw e;
  }
  if (!raw.trim()) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`${p} is not valid JSON (${String(e)}); fix or move it before editing here.`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${p} must contain a JSON object; refusing to rewrite it.`);
  }
  return parsed;
}

/** Atomic write that keeps the target's existing permissions. */
export function writeJsonAtomic(p: string, data: any): void {
  const text = `${JSON.stringify(data, null, 2)}\n`;
  // Never rename a payload we could not parse back.
  JSON.parse(text);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  let mode = 0o600;
  try {
    mode = fs.statSync(p).mode & 0o777;
  } catch {
    /* new file */
  }
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { mode });
  try {
    fs.chmodSync(tmp, mode);
    fs.renameSync(tmp, p);
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* best effort */
    }
    throw e;
  }
}
