/**
 * Workbench chrome tweaks.
 *
 * This is the only part of the extension that leaves the Claude Code sandbox:
 * it appends a marked CSS block to VS Code's own workbench stylesheet so the
 * floating islands read as flat panels, and rewrites the matching checksum in
 * product.json so the editor does not report a corrupt installation.
 *
 * Why it is worth the trouble: the border colours are emitted as CSS custom
 * properties on the editor island, and a colour theme can only set theme
 * tokens, not those variables. There is no supported API for this.
 *
 * Consequences worth knowing:
 *   - It needs a writable application directory. On a read-only install the
 *     extension logs and gives up; everything else keeps working.
 *   - Every VS Code update replaces both files, so the block is re-applied on
 *     the next activation.
 *   - Removal is the marked block plus a checksum recompute, so switching the
 *     setting off leaves the installation exactly as it was.
 *   - The markers are shared with the retired theme extension of the same
 *     repository, so an existing injection is adopted rather than stacked.
 *
 * The two writes are ordered stylesheet first, manifest last: the checksum
 * describes the stylesheet, so a failed large write leaves product.json still
 * vouching for the untouched file. The reverse order would leave the manifest
 * vouching for bytes that were never written.
 *
 * This file is the stylesheet only; the settings side (the `workbenchLayout`
 * migration, the side-bar pinning, apply/remove on change) is `layout.ts`.
 */
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";

const CSS_REL = "vs/workbench/workbench.desktop.main.css";
const MARK_START = "/*cc-flat-secondary-border-start*/";
const MARK_END = "/*cc-flat-secondary-border-end*/";

const BLOCK_RE = new RegExp(
  "\\n?" +
    MARK_START.replace(/\*/g, "\\*") +
    "[\\s\\S]*?" +
    MARK_END.replace(/\*/g, "\\*") +
    "\\n?",
);

export type WorkbenchResult =
  | "applied"
  | "updated"
  | "present"
  | "repaired"
  | "removed"
  | "absent"
  | "unavailable"
  | "error";

function paths(): { css: string; product: string } | null {
  const root = vscode.env.appRoot;
  if (!root) return null;
  return {
    css: path.join(root, "out", CSS_REL),
    product: path.join(root, "product.json"),
  };
}

function sha256b64(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("base64").replace(/=+$/, "");
}

/**
 * Rename-over instead of truncate-and-write: an interrupted write must never
 * leave VS Code's startup manifest half written, because the editor would then
 * refuse to start with no way back from inside the editor.
 */
function writeFileAtomic(file: string, data: string): void {
  const dir = path.dirname(file);
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now().toString(36)}.tmp`);
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeFileSync(fd, data, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* nothing left to clean up */
    }
    throw e;
  }
}

/** One backup name, refreshed when the live file no longer matches it. */
function backupOnce(file: string): void {
  const bak = file + ".ccbak";
  try {
    const live = fs.readFileSync(file);
    if (fs.existsSync(bak) && fs.readFileSync(bak).equals(live)) return;
    fs.writeFileSync(bak, live);
  } catch {
    /* a missing backup is not fatal; the restore path recomputes anyway */
  }
}

function checksumMatches(productPath: string, cssPath: string): boolean {
  try {
    const prod = JSON.parse(fs.readFileSync(productPath, "utf8"));
    return prod?.checksums?.[CSS_REL] === sha256b64(fs.readFileSync(cssPath));
  } catch {
    return false;
  }
}

/**
 * Rewrites the recorded checksum for the stylesheet. Re-reads product.json
 * immediately before writing so a concurrent update is not overwritten with a
 * stale copy. Returns false when the manifest has no entry to update.
 */
function writeChecksum(productPath: string, cssPath: string): boolean {
  const sum = sha256b64(fs.readFileSync(cssPath));
  const raw = fs.readFileSync(productPath, "utf8");
  const esc = CSS_REL.replace(/[/.]/g, (m) => (m === "." ? "\\." : "/"));
  const re = new RegExp(`("${esc}"\\s*:\\s*")[^"]*(")`);
  if (!re.test(raw)) return false;
  // A regex without /g: test() above does not move lastIndex, so the
  // replacement below still sees the first occurrence.
  writeFileAtomic(productPath, raw.replace(re, `$1${sum}$2`));
  return true;
}

function readInject(extensionPath: string): string {
  return fs.readFileSync(path.join(extensionPath, "resources", "inject.css"), "utf8").trim();
}

/**
 * Applies the block when absent, and repairs only a stale checksum when it is
 * already present (a half-applied update, or a block left by the retired
 * theme extension).
 */
export function ensureWorkbench(
  extensionPath: string,
  note: (m: string) => void,
): WorkbenchResult {
  const p = paths();
  if (!p) {
    note("cannot resolve the VS Code installation directory (vscode.env.appRoot is empty)");
    return "unavailable";
  }
  if (!fs.existsSync(p.css) || !fs.existsSync(p.product)) {
    note(`workbench stylesheet not found at ${p.css}`);
    return "unavailable";
  }

  let css: string;
  try {
    css = fs.readFileSync(p.css, "utf8");
  } catch (e) {
    note(`cannot read the workbench stylesheet: ${(e as Error).message}`);
    return "error";
  }

  if (css.includes(MARK_START) && css.includes(MARK_END)) {
    // Markers only prove that something was injected once. The payload changes
    // between releases and the stylesheet is read at process start, so an old
    // block would otherwise survive every update invisibly.
    const desired = `${MARK_START}\n${readInject(extensionPath)}\n${MARK_END}`;
    const block = css.match(
      new RegExp(
        MARK_START.replace(/\*/g, "\\*") + "[\\s\\S]*?" + MARK_END.replace(/\*/g, "\\*"),
      ),
    );
    if (block && block[0].trim() !== desired.trim()) {
      try {
        backupOnce(p.css);
        writeFileAtomic(p.css, css.replace(block[0], desired));
        writeChecksum(p.product, p.css);
        return "updated";
      } catch (e) {
        note(`cannot refresh the workbench styles: ${(e as Error).message}`);
        return "error";
      }
    }
    if (checksumMatches(p.product, p.css)) return "present";
    try {
      return writeChecksum(p.product, p.css) ? "repaired" : "error";
    } catch (e) {
      note(`cannot correct the checksum: ${(e as Error).message}`);
      return "error";
    }
  }

  // Refuse to patch when the floating-panel structure is not what the block
  // was written for: a blind injection into a reshaped workbench is worse
  // than doing nothing.
  if (!css.includes("floating-card-edge-color") || !css.includes(".part.auxiliarybar")) {
    note("floating-panel anchors not found; this VS Code build is not supported, skipping");
    return "unavailable";
  }

  try {
    backupOnce(p.css);
    backupOnce(p.product);
    const inject = `\n${MARK_START}\n${readInject(extensionPath)}\n${MARK_END}\n`;
    writeFileAtomic(p.css, css.replace(/\s*$/, "") + inject);
    if (!writeChecksum(p.product, p.css)) {
      note("the stylesheet was patched but product.json has no checksum entry for it");
      return "applied";
    }
    return "applied";
  } catch (e) {
    note(`cannot write to the VS Code installation: ${(e as Error).message}`);
    return "error";
  }
}

/** Removes the block and brings the recorded checksum back in line. */
export function removeWorkbench(note: (m: string) => void): WorkbenchResult {
  const p = paths();
  if (!p) return "unavailable";
  let css: string;
  try {
    css = fs.readFileSync(p.css, "utf8");
  } catch {
    return "unavailable";
  }
  if (!css.includes(MARK_START) || !css.includes(MARK_END)) return "absent";
  try {
    writeFileAtomic(p.css, css.replace(BLOCK_RE, "\n"));
    if (!checksumMatches(p.product, p.css)) writeChecksum(p.product, p.css);
    return "removed";
  } catch (e) {
    note(`cannot restore the workbench stylesheet: ${(e as Error).message}`);
    return "error";
  }
}

/** One line for the compatibility command. */
export function describeWorkbench(): string {
  const p = paths();
  if (!p) return "workbench styles: unavailable (no appRoot)";
  try {
    const css = fs.readFileSync(p.css, "utf8");
    const present = css.includes(MARK_START) && css.includes(MARK_END);
    if (!present) return "workbench styles: not injected";
    const ok = checksumMatches(p.product, p.css);
    return `workbench styles: injected, checksum ${ok ? "valid" : "stale"}`;
  } catch (e) {
    return `workbench styles: unreadable (${(e as Error).message})`;
  }
}
