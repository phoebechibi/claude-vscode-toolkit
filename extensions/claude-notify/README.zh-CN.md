# Claude Notify

**[English](README.md)** | 简体中文

在 VS Code 中运行 Claude Code 会话时的 macOS 系统通知：任务完成、等待授权、
Claude 主动提问。点击通知会把**已经打开该项目的窗口**带到前台，而不是为子目录
另开一个窗口。

这是一个非官方扩展，与 Anthropic 或 Microsoft 无关联，也未获得其认可或赞助。

## 环境要求

- 自带的通知辅助应用要求 Apple Silicon + macOS 27 或更新版本：它声明了
  `LSMinimumSystemVersion 27`，且是 **arm64** 构建。更旧的 macOS 或 Intel Mac 请
  用自己的 [terminal-notifier](https://github.com/julienXX/terminal-notifier)
  构建替换 `Claude Notifier for VS Code.app`；插件本身与架构无关。
- VS Code 1.140 或更新版本（`engines.vscode` 为 `^1.140.0`）；也适用于 VS Code
  Insiders、VSCodium、Cursor、Windsurf、Trae 和 ZCode。
- Claude Code 会话必须从该编辑器启动。纯终端会话保持静默，远程工作区
  （SSH、WSL、容器）不通知。
- 仅限 macOS。扩展声明了 `"os": ["darwin"]`，但这个字段并不会阻止 VS Code 在
  其他平台安装它——所以在 Windows 和 Linux 上它会装上但保持惰性（`activate()`
  在注册任何东西之前就返回），五个命令用 `when: isMac` 条件从命令面板隐藏，
  而不是显示出来再报错。内置的通知应用仍在磁盘上，只是永远不会被运行。

## 安装

从 [GitHub Releases](https://github.com/phoebechibi/claude-vscode-toolkit/releases)
安装 `.vsix`；在 Open VSX 上架后也可从那里安装：

```sh
code --install-extension claude-notify-<版本>.vsix
```

然后：

1. 首次激活时，扩展会把 `claude-notify@personal` Claude Code 插件发布到本地
   marketplace 并启用，不需要另外安装插件。
2. 运行一次 **Claude Notify: Set Up macOS Notifications**。它会把
   `Claude Notifier for VS Code.app` 复制到 `/Applications`、注册 LaunchServices，并在
   通知权限未开启时打开系统设置。
3. 在系统设置 → 通知 → Claude Notifier for VS Code 中允许通知。

用 **Claude Notify: Test Notification** 验证。

安装、确认以及日后移除本扩展的顺序，见仓库中的[安装与卸载指南](https://github.com/phoebechibi/claude-vscode-toolkit/blob/main/docs/install-and-uninstall.zh-CN.md)。

## 命令

| 命令 | 作用 |
| --- | --- |
| **Claude Notify: Set Up macOS Notifications** (`claudeNotify.setup`) | 重新发布并启用插件，安装或修复通知应用，并报告权限状态。 |
| **Claude Notify: Test Notification** (`claudeNotify.test`) | 发送一条 Hero 提示音的测试通知。 |
| **Claude Notify: Show Status** (`claudeNotify.status`) | 把插件路径、安装/启用状态、应用路径和通知权限写入 **Claude Notify** 输出面板。 |
| **Claude Notify: Toggle Enabled** (`claudeNotify.toggle`) | 切换 `claudeNotify.enabled`，同时启用或停用 Claude 插件。 |
| **Claude Notify: Uninstall Plugin and Notifier** (`claudeNotify.uninstall`) | 移除插件产物，并把通知应用移入废纸篓。 |

## 设置

`claudeNotify.enabled`（默认 `true`）控制扩展是否保持 Claude 插件启用。关闭时
插件文件和通知应用都会保留，重新打开即可恢复。Claude Code 在会话启动时读取插件
状态，所以正在运行的会话会继续使用旧状态，直到新会话开始。

在 Claude 自己的 `/plugin` 界面里禁用或卸载插件，也会在后续激活时被尊重。运行
**Set Up macOS Notifications** 可以覆盖该选择并重新启用。

## 工作原理

Claude Code 的 hooks 会为三个事件调用一个本地插件脚本：

| 事件 | 通知 |
| --- | --- |
| `Stop` | ✅ 任务完成，附最后一句回复 |
| `PermissionRequest` | ❗ 需要授权，附命令或文件 |
| `PreToolUse: AskUserQuestion` | ❓ Claude 正在提问 |

脚本沿进程祖先链识别宿主编辑器；在终端和不支持的 app 中保持静默。宿主编辑器在
前台时也不打扰。通知按项目分组，后一条会替换前一条，不会堆积。

### 点击通知

会话的工作目录常常是项目里的子项目或子目录，而不是 VS Code 实际打开的文件夹。
把这个路径直接交给 LaunchServices，编辑器会把它当成新文件夹并另开窗口。因此点击
动作会先拿 cwd 去匹配编辑器的 `windowsState`：

- 单文件夹窗口：cwd 等于该文件夹或位于其下时命中；
- 多根 `.code-workspace` 窗口：cwd 落在任一 folder 内时命中，并打开工作区文件；
- cwd 在 Claude Code 的 `.claude/worktrees/<name>`（或它下面的子目录）里时，先归并
  回仓库根再匹配，worktree 不会单独开一扇窗；
- 多个窗口都包含 cwd 时选路径最长（最具体）的那个，所以单独打开的子项目优先于
  仓库根；
- 一个窗口都对不上时，点击只激活编辑器。VS Code 只按“文件夹完全相等”匹配已有
  窗口，交给它的路径只要不是窗口根就会被当成新文件夹另开一窗——那正是点击
  绝不能做的事。

扩展是 Claude 侧插件的安装者和所有者：负责发布插件、注册 `personal`
marketplace、维护一条安装记录和启用标记，并在发布内容变化时刷新缓存。它只修改
自己的条目。

## 写入的文件

扩展只写管理这一个插件所需的内容：

- `~/.agents/claude-plugins/personal-marketplace/plugins/claude-notify/**`
  及其 `marketplace.json` 条目
- `~/.claude/plugins/known_marketplaces.json`（`personal` 条目）
- `~/.claude/plugins/installed_plugins.json`（`claude-notify@personal` 条目）
- `~/.claude/plugins/cache/personal/claude-notify/<version>/**`
- `~/.claude/settings.json`（`enabledPlugins` 与 `extraKnownMarketplaces`）
- 运行 setup 命令时的 `/Applications/Claude Notifier for VS Code.app`

已存在的共享 JSON 文件如果无法解析，会保持原样而不是被默认对象覆盖；所有写入均为
原子写。

## 隐私

没有遥测，全部在本地运行。Hook 最多读取会话 transcript 的最后 128 KB，用于把
最后一句 assistant 回复放进完成通知；读取编辑器的 `windowsState` 用于选择点击
目标。不上传任何内容。

## 开发

本扩展位于 `claude-vscode-toolkit` monorepo 中。在此目录下执行：

```sh
npm ci
npm run compile    # 生产构建 -> dist/extension.js
npm run watch      # 改动后重建
npm run typecheck
npm test           # Node 测试套件，不需要 VS Code
npm run package    # vsce package --no-dependencies
node ../../scripts/verify-vsix.mjs   # 清单引用的文件都在包里
```

用 `code --install-extension claude-notify-<版本>.vsix --force` 安装打包好的
`.vsix` 并重载窗口。

### 内置通知应用的来源

`assets/plugin/assets/Claude Notifier for VS Code.app` 不由本仓库构建，而是从公开来源一次性
制作后作为二进制提交：

1. 下载 terminal-notifier 3.1.0 发行版
   （[github.com/julienXX/terminal-notifier](https://github.com/julienXX/terminal-notifier)），
   取出其中的 `terminal-notifier.app`。
2. 改名为 `Claude Notifier for VS Code.app`，在 `Contents/Info.plist` 中修改
   `CFBundleName`、`CFBundleDisplayName` 与 `CFBundleIdentifier`
   （`fr.julienxx.oss.terminal-notifier.claude`），并用 `assets/icon.svg` 渲染的
   `icon.icns` 替换 `Contents/Resources/icon.icns`（各 iconset 尺寸用
   `rsvg-convert` 渲染，再用 `iconutil -c icns` 合成）。
3. ad-hoc 重签：`codesign --force --deep --sign - "Claude Notifier for VS Code.app"`。
   ad-hoc 签名无法弹出系统授权框，所以 setup 命令会打开系统设置让你手动开启。

换成你自己的 terminal-notifier 构建也是同样的做法；插件与扩展只认 bundle
identifier 和可执行文件名。

## 故障排查

- **没有通知。** 运行 **Test Notification**。如果测试也没有反应，检查系统设置 →
  通知 → Claude Notifier for VS Code，然后运行 **Show Status**。
- **只有部分项目通知。** 宿主编辑器在前台时会静音，通知是为后台场景准备的。
- **远程会话。** SSH、WSL 和容器会话运行在另一台机器上，按设计保持静默。
- **调试日志。** 在扩展宿主环境中设置 `NOTIFY_DEBUG=1` 启动 Claude 会话，静音
  原因和点击目标会写入 `/tmp/claude-notify-debug.log`。

## 卸载

先运行 **Claude Notify: Uninstall Plugin and Notifier**，再卸载扩展。该命令会
从 Claude 配置中移除插件，并把 `Claude Notifier for VS Code.app` 移入废纸篓。如果只想停止
通知而保留文件，把 `claudeNotify.enabled` 设为 `false`。

## 许可证

MIT。参见 [LICENSE](LICENSE)。内置 `terminal-notifier` 的第三方许可证文本见
[assets/plugin/third-party-licenses.txt](assets/plugin/third-party-licenses.txt)。

图标是原创几何图形——与其他扩展相同的深色底、橙色上的一个铃铛——不包含任何
第三方标志。"Claude" 是 Anthropic, PBC 的商标，Visual Studio Code 是 Microsoft
Corporation 的商标；文字仅用于标识本非官方、无关联扩展所集成的产品。参见仓库中的
[NOTICE](https://github.com/phoebechibi/claude-vscode-toolkit/blob/main/NOTICE)。
