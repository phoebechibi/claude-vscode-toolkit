# Claude Code VS Code 工具集

**[English](README.md)** | 简体中文

一个 monorepo，包含五个相互独立的非官方 VS Code 扩展，用于在 VS Code 中增强 Claude Code 的使用体验。每个扩展都是自包含的：拥有自己的 `package.json`、构建脚本和更新日志，可以单独构建、安装和卸载。

**本项目与 Anthropic 或 Microsoft 无关联，亦未获得其认可或赞助。**

## 扩展

| 扩展 | 功能 | 状态 |
| --- | --- | --- |
| [`extensions/claude-context-panel`](extensions/claude-context-panel) | **Claude Cockpit**：上下文窗口用量明细、轮次统计与成本、子代理/工作流/后台任务、状态栏当日 token 用量与 Token Usage 页面，以及 subagents、skills、MCP、hooks、斜杠命令、plugins 与 Computer Use 的编辑器。 | 首次公开发布。 |
| [`extensions/claude-chat-kit`](extensions/claude-chat-kit) | 聊天窗工具集：每次运行一张变更文件卡片（逐文件 diff 与行数）、跨压缩恢复历史、轮次时间轴、会话内查找、就地编辑并回退、单行工具调用，以及语法高亮与窄面板排版。 | 预发布。 |
| [`extensions/claude-ui-tweaks`](extensions/claude-ui-tweaks) | 会话管理器调整：全宽搜索按钮、Group/Timeline 按日期分组、会话行对齐、固定 Account & usage 栏、打开会话标签数上限、New session 复用已打开的空白对话，以及可选的扁平化 workbench 边框。 | 预发布。 |
| [`extensions/claude-actions`](extensions/claude-actions) | 就地使用 Claude：Source Control 消息框生成提交信息、解释代码与改动、根据诊断快速修复、提交前审阅、解决合并冲突，以及解释与修复终端命令。 | 预发布。 |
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

## 开发

每个扩展位于 `extensions/` 下各自的目录中，拥有自己的 `package.json`、构建脚本和 `CHANGELOG.md`。请一次构建一个扩展，例如：

```sh
cd extensions/claude-context-panel && npm ci && npm run compile
```

## 许可证

MIT。参见 [LICENSE](LICENSE)。第三方署名信息见 [NOTICE](NOTICE)。
