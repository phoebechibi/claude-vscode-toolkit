#!/usr/bin/env node
// claude-notify 插件 · 通知脚本
//
// 覆盖事件：
//   Stop                        任务完成（每次回答结束立即触发，无原生 60 秒闲置门控）
//   PermissionRequest           需要人工授权（立即触发）
//   PreToolUse:AskUserQuestion  Claude 主动提问（matcher 过滤，立即触发）
//
// 生效范围：仅当会话由 VS Code 系编辑器（VS Code / Insiders / VSCodium /
// ZCode / Trae / Cursor / Windsurf）托管时才通知；纯终端（iTerm/Ghostty/Terminal
// 等）会话静默退出，不影响其他端。
//
// 行为：宿主编辑器在前台时不打扰；后台时发 macOS 系统通知（Claude 图标），
// 点击通知聚焦到对应项目的已有窗口（不新开实例）。
//
// 点击定位：会话 cwd 常常只是仓库里的一个子项目、一层目录，或者 Claude Code
// 2.1.3xx 起默认派生在 `.claude/worktrees/<name>` 里的工作目录。直接把 cwd 交给
// LaunchServices，VS Code 只按“文件夹完全相等”匹配已有窗口，匹配不上就当成新
// 文件夹另开一窗；所以先读宿主的 windowsState，找到包含 cwd 的已打开根
// （单文件夹或 .code-workspace 里的某个 folder），worktree 再先归并回它所属的
// 仓库根，最后打开那个根，已存在的窗口就被聚焦。一个窗口都对不上时只激活编辑器。
//
// 依赖：/Applications/Claude Notifier for VS Code.app（首次安装跑 scripts/setup-macos.sh）。
// 调试：NOTIFY_FORCE=1 绕过前台/宿主门控强制弹；NOTIFY_DEBUG=1 写 /tmp 调试日志。
// 安全：纯副作用，任何情况 exit 0、不向 stdout 写 JSON，不阻断 PreToolUse/授权流。
"use strict";

const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

// 自建换标 bundle（图标为 Claude 星花，独立 bundle id，已单独授权通知）。
// 必须在 /Applications：点击回调靠 LaunchServices 唤起所属 .app。
const TN =
  process.env.NOTIFY_TN_BIN ||
  "/Applications/Claude Notifier for VS Code.app/Contents/MacOS/terminal-notifier";

// 受支持的 VS Code 系编辑器（祖先进程链中出现这些 bundle 才生效）
const EDITOR_BUNDLES = new Set([
  "com.microsoft.VSCode",
  "com.microsoft.VSCodeInsiders",
  "com.vscodium.VSCodium",
  "dev.zcode.app",
  "com.trae.app",
  "com.trae.cn",
  "com.todesktop.230313mzl4w4u92", // Cursor
  "com.exafunction.windsurf",
]);

function shQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

function debugLog(msg) {
  if (!process.env.NOTIFY_DEBUG) return;
  try {
    fs.appendFileSync(
      "/tmp/claude-notify-debug.log",
      `${new Date().toISOString()} ${msg}\n`
    );
  } catch {}
}

// 扩展宿主（Code Helper (Plugin)）的命令行带 --user-data-dir；路径里常有空格，
// ps 不给我们加引号，所以取到下一个选项（" --"）之前为止。
function parseUserDataDir(command) {
  const m = String(command || "").match(
    /--user-data-dir=(?:"([^"]+)"|'([^']+)'|(.+?))(?=\s--|$)/
  );
  return m ? (m[1] || m[2] || m[3] || "").trim() : "";
}

// 拿不到进程参数时（例如从集成终端启动），用编辑器自己的 product.json 反推。
// 用户数据目录名就是 nameShort：VS Code → Code、Insiders → Code - Insiders。
function productUserDataDir(appPath) {
  if (!appPath) return "";
  try {
    const product = JSON.parse(
      fs.readFileSync(
        path.join(appPath, "Contents", "Resources", "app", "product.json"),
        "utf8"
      )
    );
    const name = typeof product.nameShort === "string" ? product.nameShort.trim() : "";
    return name
      ? path.join(os.homedir(), "Library", "Application Support", name)
      : "";
  } catch {
    return "";
  }
}

// 沿祖先进程链找编辑器主 .app（hook 由其扩展宿主派生，祖先链里必然有它）。
// comm 列是纯可执行路径（含空格也没问题），用来认应用；
// command 列另取一次，只为了从扩展宿主参数里拿 --user-data-dir。
// 返回 { bundle, appPath, userDataDir } 或 null（纯终端 / 非 VS Code 系宿主）。
function detectHost() {
  if (process.env.NOTIFY_EDITOR_BUNDLE) {
    return {
      bundle: process.env.NOTIFY_EDITOR_BUNDLE,
      appPath: process.env.NOTIFY_EDITOR_APP || "",
      userDataDir: process.env.NOTIFY_USER_DATA_DIR || "",
    };
  }
  try {
    const out = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,comm="], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    const byPid = new Map();
    for (const line of out.split("\n")) {
      const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
      if (m) byPid.set(m[1], { ppid: m[2], comm: m[3] });
    }
    let cmdByPid = null;
    const commandOf = (pid) => {
      if (!cmdByPid) {
        cmdByPid = new Map();
        try {
          const cmdOut = execFileSync("/bin/ps", ["-axo", "pid=,command="], {
            encoding: "utf8",
            maxBuffer: 16 * 1024 * 1024,
          });
          for (const line of cmdOut.split("\n")) {
            const m = line.match(/^\s*(\d+)\s+(.*)$/);
            if (m) cmdByPid.set(m[1], m[2]);
          }
        } catch {
          /* 拿不到参数时只用 product.json 反推 */
        }
      }
      return cmdByPid.get(pid) || "";
    };

    let pid = String(process.ppid);
    let userDataDir = "";
    for (let i = 0; i < 14 && byPid.has(pid); i++) {
      const node = byPid.get(pid);
      if (!userDataDir) userDataDir = parseUserDataDir(commandOf(pid));
      // Electron 嵌套 helper 在 Contents/Frameworks 下，跳过。
      const app = node.comm.match(/^(.+\.app)\//);
      if (
        app &&
        !app[1].includes(`${path.sep}Contents${path.sep}Frameworks${path.sep}`)
      ) {
        const plist = path.join(app[1], "Contents", "Info.plist");
        if (fs.existsSync(plist)) {
          const bid = execFileSync("/usr/bin/plutil", [
            "-extract",
            "CFBundleIdentifier",
            "raw",
            plist,
          ], { encoding: "utf8" }).trim();
          if (EDITOR_BUNDLES.has(bid)) {
            return { bundle: bid, appPath: app[1], userDataDir };
          }
          // 遇到的第一个主 .app 不是 VS Code 系（iTerm/Terminal/Ghostty…）→ 其他端
          debugLog(`non-editor ancestor app: ${app[1]} (${bid})`);
          return null;
        }
      }
      pid = node.ppid;
    }
  } catch (e) {
    debugLog(`detectHost error: ${e && e.message}`);
  }
  return null;
}

// file:///Users/... → /Users/...；远程工作区的 vscode-remote:// 之类返回 ""。
function fileUriToPath(uri) {
  if (typeof uri !== "string" || !uri.startsWith("file://")) return "";
  let p = uri.slice("file://".length);
  if (p.startsWith("localhost/")) p = p.slice("localhost".length);
  try {
    p = decodeURIComponent(p);
  } catch {
    return "";
  }
  return p || "";
}

// 字符串感知的 JSONC 去注释（.code-workspace 允许注释）。
function stripJsonComments(text) {
  let out = "";
  let inString = false;
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (inString) {
      out += c;
      if (c === "\\") {
        out += text[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (c === '"') inString = false;
      i++;
    } else if (c === '"') {
      inString = true;
      out += c;
      i++;
    } else if (c === "/" && text[i + 1] === "/") {
      i += 2;
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

// .code-workspace 里的 folders：相对路径相对工作区文件自身解析。
function workspaceFolders(file) {
  const out = [];
  try {
    const text = stripJsonComments(fs.readFileSync(file, "utf8")).replace(
      /,\s*([}\]])/g,
      "$1"
    );
    const d = JSON.parse(text);
    const base = path.dirname(file);
    for (const f of Array.isArray(d?.folders) ? d.folders : []) {
      if (!f) continue;
      if (typeof f === "string") out.push(path.resolve(base, f));
      else if (typeof f.path === "string") out.push(path.resolve(base, f.path));
      else if (typeof f.uri === "string") {
        const p = fileUriToPath(f.uri);
        if (p) out.push(p);
      }
    }
  } catch {
    /* 工作区文件不可读：当作没有根 */
  }
  return out;
}

function realPath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    try {
      return fs.realpathSync(path.dirname(p)) + path.sep + path.basename(p);
    } catch {
      return path.resolve(p);
    }
  }
}

// 宿主的 windowsState：每个窗口打开一个文件夹或一个 .code-workspace。
// 返回 [{ matchPath, openTarget }]——matchPath 用来判断 cwd 是否落在窗口里，
// openTarget 是真正交给 LaunchServices 的路径（多根工作区交给工作区文件）。
function readWindowRoots(userDataDir) {
  if (!userDataDir) return [];
  const file = path.join(
    userDataDir,
    "User",
    "globalStorage",
    "storage.json"
  );
  let d;
  try {
    d = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return [];
  }
  const ws = d && d.windowsState;
  if (!ws || typeof ws !== "object") return [];
  const entries = [];
  if (ws.lastActiveWindow && typeof ws.lastActiveWindow === "object") {
    entries.push(ws.lastActiveWindow);
  }
  if (Array.isArray(ws.openedWindows)) entries.push(...ws.openedWindows);

  const out = [];
  const seen = new Set();
  const add = (matchPath, openTarget) => {
    const m = realPath(matchPath);
    const t = realPath(openTarget);
    const key = `${m}\0${t}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ matchPath: m, openTarget: t });
  };

  for (const e of entries) {
    if (!e || typeof e !== "object") continue;
    if (typeof e.folder === "string") {
      const p = fileUriToPath(e.folder);
      if (p) add(p, p);
    }
    let wf = "";
    if (typeof e.workspace === "string") wf = fileUriToPath(e.workspace);
    else if (e.workspace && typeof e.workspace === "object") {
      wf = fileUriToPath(e.workspace.configPath || e.workspace.path || "");
    }
    if (!wf) continue;
    const folders = workspaceFolders(wf);
    // 多根工作区：cwd 落在任一 folder 里就算命中这个窗口。
    for (const f of folders) add(f, wf);
  }
  return out;
}

// `.claude/worktrees/<name>` 是 Claude Code 从仓库根派生的会话目录：它（及其
// apps/mobile 之类子目录）不属于任何已开窗口的根，但它所在的仓库往往就是。
// Claude Code 2.1.3xx 起会话默认在这些 worktree 里跑，不归并就会每次另开窗口。
const WORKTREE_MARK = `${path.sep}.claude${path.sep}worktrees${path.sep}`;

function repoRootOf(cwd) {
  const p = realPath(cwd);
  const i = p.indexOf(WORKTREE_MARK);
  return i >= 0 ? p.slice(0, i) : "";
}

function containedBy(target, roots) {
  let best = null;
  for (const r of roots) {
    if (target === r.matchPath || target.startsWith(r.matchPath + path.sep)) {
      if (!best || r.matchPath.length > best.len) {
        best = { len: r.matchPath.length, openTarget: r.openTarget };
      }
    }
  }
  return best ? best.openTarget : "";
}

// 选最具体（路径最长）的包含窗口：子项目单独开窗时优先它，否则退回仓库根。
// cwd 在 worktree 里而仓库根本身没开窗时，再回落一次仓库根自己的窗口。
function bestWindowRoot(cwd, roots) {
  const target = realPath(cwd);
  const open = containedBy(target, roots);
  if (open) return open;
  const repo = repoRootOf(target);
  return repo ? containedBy(repo, roots) : "";
}

function focusTarget(host, cwd) {
  try {
    const userDataDir =
      host.userDataDir || productUserDataDir(host.appPath);
    const root = bestWindowRoot(cwd, readWindowRoots(userDataDir));
    if (root) {
      debugLog(`click: focus open window root ${root} (cwd ${cwd})`);
      return root;
    }
    debugLog(`click: no open window contains ${cwd}; activating the editor only`);
  } catch (e) {
    debugLog(`click: window lookup failed: ${e && e.message}`);
  }
  return "";
}

// 点击动作：经 LaunchServices 打开一个“已打开的根”，让对应窗口被聚焦。
// 找不到包含 cwd 的窗口时只激活编辑器，绝不把 cwd 交给它：VS Code 只按
// “文件夹完全相等”匹配已有窗口，交出去的路径不是任何窗口的根就会新开一窗。
// 不能用 code CLI -r：它派生瞬时 Electron 转发进程，视觉上表现为
// “VS Code 打开又消失”；而且 -r 会改写当前活动窗口，不是目标窗口。
function clickCommand(host, cwd) {
  const activate = `open -b ${shQuote(host.bundle)} 2>/dev/null || osascript -e 'tell application id "${host.bundle}" to activate'`;
  if (!cwd) return activate;
  const target = focusTarget(host, cwd);
  return target
    ? `open -b ${shQuote(host.bundle)} ${shQuote(target)} 2>/dev/null || { ${activate}; }`
    : activate;
}

function oneLine(s, max = 130) {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

function asObject(v) {
  if (v && typeof v === "object") return v;
  if (typeof v === "string") {
    try {
      return JSON.parse(v);
    } catch {}
  }
  return null;
}

// 当前前台应用 bundle id；探测失败返回 ""（按“不压制”处理，避免漏通知）
function frontBundleId() {
  try {
    const asn = execFileSync("/usr/bin/lsappinfo", ["front"], {
      encoding: "utf8",
    }).trim();
    if (!asn) return "";
    const info = execFileSync(
      "/usr/bin/lsappinfo",
      ["info", "-only", "bundleid", asn],
      { encoding: "utf8" }
    );
    const m = info.match(/bundleID="([^"]+)"/);
    return m ? m[1] : "";
  } catch {
    return "";
  }
}

// 目标在发通知时就解析好（点击执行的 /bin/sh 里没有可靠的 node PATH，无法
// 到点击时再算）。窗口在通知停留期间被关掉时，锚定的路径会把同一个项目重新
// 打开——仍是该项目，不会变成“另一个新项目”。
function push(title, label, detail, sound, cwd, host, group) {
  const message = detail ? `${label}\n${detail}` : label;
  // -group 同名替换：按项目分组，新通知顶掉旧通知，不堆积
  const args = [
    "-title",
    title,
    "-message",
    message,
    "-group",
    group,
    "-sound",
    sound,
    "-execute",
    clickCommand(host, cwd),
  ];
  try {
    execFileSync(TN, args, { stdio: "ignore", timeout: 5000 });
  } catch (e) {
    debugLog(`terminal-notifier failed: ${e && e.message}`);
  }
}

// transcript 尾部（最多 128KB）最近一条 assistant 文本，作为完成摘要
function lastAssistantText(transcriptPath) {
  if (!transcriptPath) return "";
  try {
    const stat = fs.statSync(transcriptPath);
    const tailLen = Math.min(stat.size, 131072);
    const buf = Buffer.alloc(tailLen);
    const fd = fs.openSync(transcriptPath, "r");
    fs.readSync(fd, buf, 0, tailLen, stat.size - tailLen);
    fs.closeSync(fd);
    const lines = buf.toString("utf8").split("\n");
    // 非全文件读取时首行可能被截断，跳过
    for (let i = lines.length - 1; i >= (tailLen === stat.size ? 0 : 1); i--) {
      const line = lines[i];
      if (!line || line[0] !== "{") continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      if (obj.type !== "assistant" || !Array.isArray(obj.message?.content)) continue;
      const text = obj.message.content
        .filter((b) => b && b.type === "text" && b.text)
        .map((b) => b.text)
        .join(" ")
        .trim();
      if (text) return oneLine(text);
    }
  } catch {}
  return "";
}

function permissionDetail(input) {
  const tool = input.tool_name || "";
  const ti = asObject(input.tool_input);
  switch (tool) {
    case "Bash":
      return oneLine(ti?.command, 160);
    case "Edit":
    case "Write":
    case "Read":
    case "NotebookEdit":
      return ti?.file_path || "";
    case "Agent":
      return oneLine(ti?.description || ti?.prompt || "");
    case "WebFetch":
    case "WebSearch":
      return oneLine(ti?.url || ti?.query || "");
    default:
      return ti?.file_path || ti?.url || tool;
  }
}

function questionDetail(input) {
  const ti = asObject(input.tool_input);
  const qs = ti?.questions;
  if (Array.isArray(qs) && qs[0]?.question) return oneLine(qs[0].question);
  return "";
}

function main(input) {
  const ev = input.hook_event_name || "";
  let note = null;

  if (ev === "Stop") {
    if (input.stop_hook_active) process.exit(0);
    note = { label: "✅ 任务完成", detail: lastAssistantText(input.transcript_path), sound: "Hero" };
  } else if (ev === "PermissionRequest") {
    // AskUserQuestion 已由 PreToolUse 分支提示，避免重复
    if (input.tool_name === "AskUserQuestion") process.exit(0);
    note = { label: "❗ 需要授权", detail: permissionDetail(input), sound: "Glass" };
  } else if (ev === "PreToolUse" && input.tool_name === "AskUserQuestion") {
    note = { label: "❓ Claude 提问", detail: questionDetail(input), sound: "Funk" };
  } else {
    process.exit(0);
  }

  const host = detectHost();
  // 门控：非 VS Code 系编辑器（纯终端 / 其他端）一律不通知
  if (!host && !process.env.NOTIFY_FORCE) {
    debugLog(`skip: not running inside a supported editor (event=${ev})`);
    process.exit(0);
  }
  const effectiveHost =
    host ||
    {
      bundle: process.env.NOTIFY_EDITOR_BUNDLE || "com.microsoft.VSCode",
      appPath: "",
      userDataDir: process.env.NOTIFY_USER_DATA_DIR || "",
    };

  const cwd = input.cwd || process.cwd() || "";

  // 宿主在前台 → 用户看得到，不打扰
  if (!process.env.NOTIFY_FORCE && frontBundleId() === effectiveHost.bundle) {
    debugLog(`suppressed: host ${effectiveHost.bundle} is frontmost`);
    process.exit(0);
  }

  if (!fs.existsSync(TN)) {
    debugLog(`skip: ${TN} not found — run scripts/setup-macos.sh`);
    process.exit(0);
  }

  const project = (cwd && path.basename(cwd)) || "Code";
  const group = `claude-${project.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  push(`Claude · ${project}`, note.label, note.detail, note.sound, cwd, effectiveHost, group);
  process.exit(0);
}

module.exports = {
  clickCommand,
  detectHost,
  fileUriToPath,
  focusTarget,
  parseUserDataDir,
  readWindowRoots,
  bestWindowRoot,
  repoRootOf,
  workspaceFolders,
};

if (require.main === module) {
  let raw = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (c) => (raw += c));
  process.stdin.on("end", () => {
    let input;
    try {
      input = JSON.parse(raw);
    } catch {
      process.exit(0);
    }
    main(input);
  });
}
