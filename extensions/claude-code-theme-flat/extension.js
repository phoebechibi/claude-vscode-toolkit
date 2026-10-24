// Auto-repair for the workbench CSS injection.
//
// VS Code ships workbench.desktop.main.css inside the app bundle and verifies
// it against product.json. Official updates overwrite that file, which silently
// removes the injected rules the Flat themes rely on. This extension runs on
// startup, detects the missing block and re-injects it (plus the matching
// checksum). The CSS is loaded at process start, so a repair takes effect on
// the NEXT restart; we surface that with a status-bar message.
const vscode = require("vscode");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const CSS_REL = "vs/workbench/workbench.desktop.main.css";
const MARK_START = "/*cc-flat-secondary-border-start*/";
const MARK_END = "/*cc-flat-secondary-border-end*/";
const BLOCK_RE = new RegExp(
  "\\n?" +
    MARK_START.replace(/\*/g, "\\*") +
    "[\\s\\S]*?" +
    MARK_END.replace(/\*/g, "\\*") +
    "\\n?"
);

let channel;

function log(msg) {
  if (!channel) channel = vscode.window.createOutputChannel("Claude Code Flat");
  channel.appendLine(`[${new Date().toLocaleTimeString()}] ${msg}`);
}

function sha256b64(buf) {
  return crypto.createHash("sha256").update(buf).digest("base64").replace(/=+$/, "");
}

function paths() {
  const root = (vscode.env && vscode.env.appRoot) || "";
  if (!root) return null;
  return {
    css: path.join(root, "out", CSS_REL),
    product: path.join(root, "product.json"),
  };
}

function readInject(extensionPath) {
  return fs.readFileSync(path.join(extensionPath, "resources", "inject.css"), "utf8").trim();
}

function writeChecksum(productPath, cssPath) {
  const sum = sha256b64(fs.readFileSync(cssPath));
  let prod = fs.readFileSync(productPath, "utf8");
  const re = new RegExp(
    `("${CSS_REL.replace(/[/.]/g, (m) => (m === "." ? "\\." : "/"))}"\\s*:\\s*")[^"]*(")`
  );
  if (!re.test(prod)) {
    log("No checksum entry for the stylesheet in product.json; skipped writing it.");
    return false;
  }
  prod = prod.replace(re, `$1${sum}$2`);
  fs.writeFileSync(productPath, prod);
  return true;
}

function backupOnce(p) {
  const bak = p + ".ccbak";
  if (!fs.existsSync(bak)) {
    fs.copyFileSync(p, bak);
    log(`Backed up ${path.basename(p)} -> ${path.basename(bak)}`);
  }
}

/**
 * @returns {"patched"|"repaired"|"skipped"|"error"}
 */
function ensurePatched(extensionPath) {
  const p = paths();
  if (!p) {
    log("Cannot determine the VS Code installation directory (vscode.env.appRoot is empty).");
    return "skipped";
  }
  if (!fs.existsSync(p.css) || !fs.existsSync(p.product)) {
    log(`Target file not found: ${p.css}`);
    return "skipped";
  }

  let css;
  try {
    css = fs.readFileSync(p.css, "utf8");
  } catch (e) {
    log(`Failed to read the core stylesheet: ${e.message}`);
    return "error";
  }

  const patched = css.includes(MARK_START) && css.includes(MARK_END);
  if (patched) {
    // Marker present: only fix a stale checksum (e.g. a half-applied update).
    try {
      const live = sha256b64(fs.readFileSync(p.css));
      const prod = JSON.parse(fs.readFileSync(p.product, "utf8"));
      if (prod.checksums && prod.checksums[CSS_REL] !== live) {
        writeChecksum(p.product, p.css);
        log("Checksum did not match the current file; corrected it.");
        return "repaired";
      }
    } catch (e) {
      log(`Checksum check failed: ${e.message}`);
    }
    return "patched";
  }

  // Refuse to patch blind if the floating-panel structure changed.
  if (!css.includes("floating-card-edge-color") || !css.includes(".part.auxiliarybar")) {
    log("Floating-panel anchors not found; the VS Code layout may have changed, so automatic repair was skipped.");
    return "skipped";
  }

  try {
    backupOnce(p.css);
    backupOnce(p.product);
    const inject = `\n${MARK_START}\n${readInject(extensionPath)}\n${MARK_END}\n`;
    fs.writeFileSync(p.css, css.replace(/\s*$/, "") + inject);
    writeChecksum(p.product, p.css);
    log("Re-injected the workbench styles and updated the checksum.");
    return "repaired";
  } catch (e) {
    // Typical cause: the app bundle is not writable for this user.
    log(`Write failed (administrator rights may be required): ${e.message}`);
    return "error";
  }
}

function activate(context) {
  const run = (announce) => {
    const result = ensurePatched(context.extensionPath);
    if (result === "repaired") {
      vscode.window.setStatusBarMessage(
        "Claude Code Flat: workbench styles repaired automatically. Restart VS Code to apply.",
        15000
      );
    } else if (result === "error" && announce) {
      vscode.window.showWarningMessage(
        "Claude Code Flat: cannot write to the VS Code installation directory, so the workbench styles were not repaired. Run \"Claude Code Flat: Check and Repair Workbench Styles\" for details."
      );
    }
    return result;
  };

  context.subscriptions.push(
    vscode.commands.registerCommand("claudeCodeThemeFlat.repair", () => {
      const result = run(true);
      const text =
        {
          patched: "Already up to date; nothing to repair.",
          repaired: "Repaired. Quit and reopen VS Code completely.",
          skipped: "Skipped (target not found or layout changed); see the output panel.",
          error: "Repair failed; see the output panel.",
        }[result] || String(result);
      vscode.window.showInformationMessage(`Claude Code Flat: ${text}`);
    }),
    vscode.commands.registerCommand("claudeCodeThemeFlat.showLog", () => {
      if (!channel) channel = vscode.window.createOutputChannel("Claude Code Flat");
      channel.show();
    })
  );

  // Defer so startup is not blocked by a 5 MB file read.
  setTimeout(() => run(false), 2000);
}

function deactivate() {}

module.exports = { activate, deactivate };
