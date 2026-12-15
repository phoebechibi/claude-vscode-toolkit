# Claude Code VS Code 工具集

**[English](README.md)** | 简体中文

一个 monorepo，包含五个相互独立的非官方 VS Code 扩展，用于在 VS Code 中增强 Claude Code 的使用体验。每个扩展都是自包含的：拥有自己的 `package.json`、构建脚本和更新日志，可以单独构建、安装和卸载。

**本项目与 Anthropic 或 Microsoft 无关联，亦未获得其认可或赞助。**

![一个 VS Code 窗口里的一轮 Claude Code 对话：聊天窗中的 Claude Chat Kit 轮次时间轴与 Changed files 卡片、右侧的 Claude Cockpit Context 面板；下方并排展示 Cockpit Context 视图、UI Tweaks 会话管理器与 Cockpit Customize 启动器的特写](docs/images/overview.png)

五个中的三个同时展示：**Claude Chat Kit** 在聊天窗里加上轮次时间轴和 Changed
files 卡片，**Claude Cockpit** 在右侧显示上下文、缓存与成本（并提供 Customize
启动器），**Claude UI Tweaks** 调整会话管理器。每个扩展都单独安装、单独卸载。

## 扩展

| 扩展 | 功能 | 状态 |
| --- | --- | --- |
| [`extensions/claude-context-panel`](extensions/claude-context-panel) | **Claude Cockpit**：上下文窗口用量明细、轮次统计与成本、子代理/工作流/后台任务、状态栏当日 token 用量与 Token Usage 页面，以及 subagents、skills、MCP、hooks、斜杠命令、plugins 与 Computer Use 的编辑器。 | 首次公开发布。 |
| [`extensions/claude-chat-kit`](extensions/claude-chat-kit) | **Claude Chat Kit**：聊天窗工具集：每次运行一张变更文件卡片（逐文件 diff 与行数）、跨压缩恢复历史、轮次时间轴、会话内查找、就地编辑并回退、单行工具调用，以及语法高亮与窄面板排版。 | 预发布。 |
| [`extensions/claude-ui-tweaks`](extensions/claude-ui-tweaks) | **Claude UI Tweaks**：会话管理器调整：全宽搜索按钮、Group/Timeline 按日期分组、会话行对齐、固定 Account & usage 栏、打开会话标签数上限、New session 复用已打开的空白对话，以及可选的扁平化 workbench 边框。 | 预发布。 |
| [`extensions/claude-actions`](extensions/claude-actions) | **Claude Actions**：就地使用 Claude：Source Control 消息框生成提交信息、解释代码与改动、根据诊断快速修复、提交前审阅、解决合并冲突，以及解释与修复终端命令。 | 预发布。 |
| [`extensions/claude-notify`](extensions/claude-notify) | **Claude Notify**：任务完成、等待授权或 Claude 提问时发送 macOS 系统通知；点击通知聚焦已打开该项目的窗口。 | 预发布。 |

## 工作原理

这些扩展通过对接 VS Code 和 Claude Code 中并非公开扩展 API 的部分来工作：

- 其中两个（`claude-chat-kit` 和 `claude-ui-tweaks`）以追加方式修改官方 `anthropic.claude-code` webview bundle，修改位于标记注释之间，因此原始 bundle 内容得以保留，新增代码也有清晰边界。二者还会各自向官方宿主 `extension.js` 注入一段带标记的代码——`claude-chat-kit` 负责审阅与聊天功能，`claude-ui-tweaks` 负责 New session 复用——并且只移除自己那一块。`claude-chat-kit` 还为它的 hooks 发布一个本地 Claude Code 插件。
- 其中一个（`claude-context-panel`）读取 Claude Code 的本地 transcript 文件，以计算其上下文、耗时、成本和每日 token 用量数据。
- `claude-ui-tweaks` 还可以向 VS Code 自身的 workbench 样式表追加一段带标记的样式（扁平化浮岛边框、隐藏接缝），并同步更新 `product.json` 中对应的校验和，使修改后的 workbench 仍能正常加载。这部分会写入 VS Code 安装目录，**默认关闭**，可单独关闭。
- `claude-actions` 对当前选区、某条诊断或仓库 diff 运行 Claude Code CLI，并通过稳定 API 写回结果（内置 git 扩展的消息框、快速修复、Markdown 文档）。消息框内的按钮使用 VS Code 的预览版 `scm/inputBox` 菜单，需要在用户的 `argv.json` 中登记扩展 id，扩展会提示一次并代为添加。
- `claude-notify` 会发布自己的 Claude Code 插件，并在 macOS 上把一个小型通知应用安装到 `/Applications`。桌面通知由插件的 hooks 发出，扩展只负责管理插件和应用。点击通知时会读取 VS Code 的 `windowsState`，聚焦已经包含会话工作目录的窗口。

由于这些方案依赖于其他项目所发布文件的确切内容和布局，这些扩展对版本较为敏感：一次 Claude Code 或 VS Code 更新就可能改变它们所针对的文件，导致扩展失效或功能降级，直至扩展随之更新。

## 平台支持

| 扩展 | macOS | Linux | Windows | 说明 |
| --- | --- | --- | --- | --- |
| `claude-context-panel` | 支持 | 部分支持 | 部分支持 | 核心视图跨平台；进程存活探测（`ps`/`pgrep`）、macOS 代理自动探测（`scutil`）与 Computer Use 在不支持的平台上会自动降级或跳过。 |
| `claude-chat-kit` | 支持 | 支持 | 支持 | 依赖官方 `anthropic.claude-code` 扩展（仅 VS Code 原生 UI）。 |
| `claude-ui-tweaks` | 支持 | 支持 | 支持 | 依赖 `anthropic.claude-code`。可选的 `workbenchLayout` 需要对 VS Code 安装目录有写权限。 |
| `claude-actions` | 支持 | 支持 | 支持 | 依赖已安装并登录的 `claude` CLI（或通过 `claudeActions.cliPath` 指定路径）。 |
| `claude-notify` | Apple Silicon（内置助手需 macOS 27+） | 不支持 | 不支持 | 仅限 macOS；仅本地会话通知（SSH/WSL/容器工作区静默）。 |

## 隐私

五个扩展都不包含遥测。其中三个（`claude-chat-kit`、`claude-ui-tweaks`、`claude-notify`）完全不发起网络请求。`claude-context-panel` 有三类不携带会话数据的 HTTPS GET 请求：可选的模型价格表（`openrouter.ai`，可关闭）、浏览远程插件市场目录时的 `api.github.com` / `raw.githubusercontent.com`，以及打开 Computer Use / Browser Use 时的 `registry.npmjs.org` 版本检查。`claude-notify` 只读取会话 transcript 的尾部来把最后一句回复放进通知，并读取 VS Code 的窗口状态来选择点击目标。`claude-actions` 是本地运行的例外：它读取的代码和 diff 会通过用户自己的 Claude Code CLI 及其登录凭据发送给 Anthropic，除此之外不发送到任何地方。完整的磁盘与网络访问面见 [SECURITY.md](SECURITY.md)。

## 安装

可从 [GitHub Releases](https://github.com/phoebechibi/claude-vscode-toolkit/releases) 下载对应扩展的 `.vsix`（或在已发布的 VS Code Marketplace / Open VSX 安装），也可以本地构建单个扩展：

```sh
cd extensions/claude-context-panel && npm ci && npm run package
code --install-extension ./*.vsix --force
```

每个扩展都单独安装、单独卸载。前提条件、确认安装生效的检查、卸载顺序与各自的清理方式见 [**安装、卸载，或交给 AI Agent**](docs/install-and-uninstall.zh-CN.md)。

### 复制给 AI Agent

把下面的提示词粘贴给 Claude Code、Codex、Cursor、Copilot agent mode、Gemini CLI 或其他能访问终端与文件的 Agent。它让 Agent 去读安装指南，而不是自行猜测：

```text
为我的本地 VS Code 安装并配置 claude-vscode-toolkit 仓库中的扩展。

1. 先读该仓库的 docs/install-and-uninstall.zh-CN.md 并严格照它执行，再读你要
   改动的每个扩展的 README.zh-CN.md。不要猜 id、参数或路径。如果你还不在克隆
   目录里，克隆
   https://github.com/phoebechibi/claude-vscode-toolkit 。
2. 改动前先检查并汇报环境：code --version（需要 1.140 或更高）、
   node --version（构建使用 Node 22）、平台，以及 code --list-extensions。
3. 说明你要安装哪些扩展、各自需要什么：claude-chat-kit 与 claude-ui-tweaks
   需要 anthropic.claude-code；claude-actions 需要已登录的 claude CLI；
   claude-notify 仅限 macOS 且需要内置辅助应用。缺少任一前提就停下告诉我。
4. 有已发布的 .vsix 就安装它，否则自行构建：
     cd extensions/<目录> && npm ci && npm run package
     code --install-extension ./*.vsix --force
   完成后让我手动执行 "Developer: Reload Window"。
5. 重载后用各扩展自己的命令验证：Chat Kit 与 UI Tweaks 用 "Check Compatibility"，
   Claude Notify 用 "Test Notification"，Claude Cockpit 打开 Context 视图；
   Claude Actions 的消息框内按钮是可选的，需要 argv.json 并完全重启。
6. 逐个扩展询问对我工作流有用的设置，只改我确认过的项。

在扩展目录之外写文件、编辑 argv.json 或 ~/.claude/settings.json、把内容移入
/Applications、退出 VS Code 或卸载任何东西之前，先征得我的同意。

最后汇报：安装了哪些扩展及版本、你在仓库之外改了什么、证明每个扩展可用的命令，
以及磁盘上还留下了什么。
```

安装指南里还有一段对应的卸载提示词。

## 开发

每个扩展位于 `extensions/` 下各自的目录中，拥有自己的 `package.json`、构建脚本和 `CHANGELOG.md`。请一次构建一个扩展，例如：

```sh
cd extensions/claude-context-panel && npm ci && npm run compile
```

## 许可证

MIT。参见 [LICENSE](LICENSE)。第三方署名信息见 [NOTICE](NOTICE)。
