# claude-notify

Claude Code 插件：在 **VS Code 系编辑器**内跑会话时，以下事件立刻发 macOS 系统通知
（Claude 星花图标、不同提示音、按项目分组替换，点击聚焦已打开该项目的窗口）：

| 事件 | 提示 | 时机 |
|---|---|---|
| Stop | ✅ 任务完成（Hero 音，附最后一句回复摘要） | 回答结束立即 |
| PermissionRequest | ❗ 需要授权（Glass 音，显示命令/文件） | 需要人工点允许时立即 |
| PreToolUse:AskUserQuestion | ❓ Claude 提问（Funk 音，显示问题） | Claude 主动提问时立即 |

宿主编辑器在前台时自动静音；宿主在后台/被其他应用盖住时才弹。

这个插件由 **Claude Notify** VS Code 扩展自动发布和启用。扩展会把它写入本地
`personal` marketplace（`~/.agents/claude-plugins/personal-marketplace`）并在
`~/.claude` 下登记；你也可以按下面的方式手动安装。

## 生效范围（只在 VS Code 模式生效）

脚本沿祖先进程链识别宿主：命中受支持的编辑器才发通知，命中其他 .app
（iTerm / Ghostty / Terminal 等）或探测不到时**静默退出**，不影响其他端。

受支持：Visual Studio Code（Stable/Insiders）、VSCodium、ZCode、Trae（含国内版）、
Cursor、Windsurf。远程工作区（SSH/WSL/容器）不通知。

## 手动安装

```bash
claude plugin marketplace add ~/.agents/claude-plugins/personal-marketplace
claude plugin install claude-notify@personal
```

macOS 侧一次性初始化（装通知应用 + 引导授权）：

```bash
bash "${CLAUDE_PLUGIN_ROOT:-$HOME/.agents/claude-plugins/personal-marketplace/plugins/claude-notify}/scripts/setup-macos.sh"
```

## 启用 / 禁用 / 卸载

- 临时开关：Claude Code 会话里 `/plugin` → claude-notify → Enable/Disable。
- 卸载插件：`claude plugin uninstall claude-notify@personal`。
- 连 macOS 通知应用一起清：`bash scripts/uninstall-macos.sh`（移入废纸篓，可恢复）。

## 调试

终端里模拟事件（在终端直接跑会被“非编辑器宿主”门控拦住，需加 `NOTIFY_FORCE=1`）：

```bash
echo '{"hook_event_name":"Stop","cwd":"'"$PWD"'","stop_hook_active":false}' \
  | NOTIFY_FORCE=1 node scripts/notify.js
```

- `NOTIFY_FORCE=1`：绕过前台压制和宿主门控。
- `NOTIFY_DEBUG=1`：压制/跳过原因与点击目标写入 `/tmp/claude-notify-debug.log`。
- `NOTIFY_EDITOR_BUNDLE=...`：手动指定宿主 bundle id。
- `NOTIFY_EDITOR_APP=...`：手动指定宿主 `.app` 路径。
- `NOTIFY_USER_DATA_DIR=...`：手动指定编辑器的用户数据目录
  （正常从扩展宿主进程的 `--user-data-dir` 推导）。

## 实现说明

- 通知由 `/Applications/Claude Notifier.app`（terminal-notifier 3.1.0 的换标
  ad-hoc 重签克隆）发出。该应用必须位于 `/Applications`，否则点击回调无法唤起。
  自带 build 是 arm64、`LSMinimumSystemVersion 27`；更旧的 macOS 或 Intel Mac
  请用自己的 terminal-notifier 构建替换。
- 点击执行 `open -b <宿主bundle> <窗口根>`：编辑器已在运行时由 LaunchServices
  发送打开事件，**不启动新进程**，聚焦已有窗口。不用 `code -r` 的原因是 CLI
  启动器会派生瞬时 Electron 转发进程，视觉上“闪一个新 VS Code 又消失”。
- “窗口根”从宿主的 `windowsState`（`<用户数据目录>/User/globalStorage/storage.json`）
  里查：取包含会话 cwd 的已打开文件夹；cwd 落在多根 `.code-workspace` 的某个
  folder 里时打开工作区文件。cwd 是 Claude Code 派生的 `.claude/worktrees/<name>`
  （或它下面的子目录）时，先归并回仓库根再匹配，命中仓库窗口。
  VS Code 只按“文件夹完全相等”匹配已有窗口，所以**一个窗口都对不上时只激活
  编辑器**，绝不把 cwd 交给它——交出去的路径不是任何窗口的根，它就会当成新
  文件夹另开一窗。
