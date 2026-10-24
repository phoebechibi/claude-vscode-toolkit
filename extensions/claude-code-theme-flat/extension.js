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
    log("product.json 中未找到该文件的校验项，跳过校验和写入。");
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
    log(`已备份 ${path.basename(p)} -> ${path.basename(bak)}`);
  }
}

/**
 * @returns {"patched"|"repaired"|"skipped"|"error"}
 */
function ensurePatched(extensionPath) {
  const p = paths();
  if (!p) {
    log("无法确定 VS Code 安装目录（vscode.env.appRoot 为空）。");
    return "skipped";
  }
  if (!fs.existsSync(p.css) || !fs.existsSync(p.product)) {
    log(`找不到目标文件：${p.css}`);
    return "skipped";
  }

  let css;
  try {
    css = fs.readFileSync(p.css, "utf8");
  } catch (e) {
    log(`读取核心 CSS 失败：${e.message}`);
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
        log("校验和与当前文件不一致，已修正。");
        return "repaired";
      }
    } catch (e) {
      log(`校验检查失败：${e.message}`);
    }
    return "patched";
  }

  // Refuse to patch blind if the floating-panel structure changed.
  if (!css.includes("floating-card-edge-color") || !css.includes(".part.auxiliarybar")) {
    log("未找到浮岛布局锚点，疑似 VS Code 结构变化；本次跳过自动修复。");
    return "skipped";
  }

  try {
    backupOnce(p.css);
    backupOnce(p.product);
    const inject = `\n${MARK_START}\n${readInject(extensionPath)}\n${MARK_END}\n`;
    fs.writeFileSync(p.css, css.replace(/\s*$/, "") + inject);
    writeChecksum(p.product, p.css);
    log("已重新注入工作台样式并更新校验和。");
    return "repaired";
  } catch (e) {
    // Typical cause: the app bundle is not writable for this user.
    log(`写入失败（可能需要管理员权限）：${e.message}`);
    return "error";
  }
}

function activate(context) {
  const run = (announce) => {
    const result = ensurePatched(context.extensionPath);
    if (result === "repaired") {
      vscode.window.setStatusBarMessage(
        "Claude Code Flat：工作台样式已自动修复，重启 VS Code 后生效",
        15000
      );
    } else if (result === "error" && announce) {
      vscode.window.showWarningMessage(
        "Claude Code Flat：无法写入 VS Code 安装目录，工作台样式未修复。可运行命令「Claude Code Flat: Check and Repair Workbench Styles」查看详情。"
      );
    }
    return result;
  };

  context.subscriptions.push(
    vscode.commands.registerCommand("claudeCodeThemeFlat.repair", () => {
      const result = run(true);
      const text =
        {
          patched: "已是最新，无需修复。",
          repaired: "已修复，请完全退出并重新打开 VS Code。",
          skipped: "已跳过（未找到目标或结构不符），详见输出面板。",
          error: "修复失败，详见输出面板。",
        }[result] || String(result);
      vscode.window.showInformationMessage(`Claude Code Flat：${text}`);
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
