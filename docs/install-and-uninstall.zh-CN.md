# 安装、卸载，或交给 AI Agent

**[English](install-and-uninstall.md)** | 简体中文

本仓库包含五个相互独立的扩展。每个扩展都有各自的安装方式、前提条件和还原官方
Claude Code 界面的方法。请一次只处理一个扩展——这里没有安装包、没有根
`package.json`，也没有一键安装脚本。

本页是安装与卸载的统一入口。各扩展的 README 仍负责功能细节，并在行为描述上保持
权威；本页不重复这些内容。

## 前提一览

| 扩展（目录） | 依赖 | 平台 |
| --- | --- | --- |
| **Claude Cockpit**（`claude-context-panel`） | 本机至少使用过一次 Claude Code（读取 `~/.claude`）。官方扩展是可选的，仅用于跟随标签页。 | macOS、Linux、Windows（部分：进程存活探测与 macOS 代理探测在不支持的平台上降级或跳过） |
| **Claude Chat Kit**（`claude-chat-kit`） | 官方 `anthropic.claude-code` 扩展与 VS Code 原生界面。会修补该扩展已安装的文件。 | macOS、Linux、Windows |
| **Claude UI Tweaks**（`claude-ui-tweaks`） | 官方 `anthropic.claude-code` 扩展；需要能访问文件系统的桌面版宿主。可选的 `workbenchLayout` 还需要 VS Code 安装目录可写。 | macOS、Linux、Windows |
| **Claude Actions**（`claude-actions`） | `PATH` 中已安装并登录的 `claude` CLI（或配置 `claudeActions.cliPath`）。消息框内按钮还需要在 `argv.json` 中登记预览版 API。 | macOS、Linux、Windows |
| **Claude Notify**（`claude-notify`） | 仅 macOS。内置辅助应用为 Apple Silicon 构建，声明 macOS 27。仅本地会话。 | macOS |

五个扩展都要求 **VS Code 1.140 或更高版本**（`engines.vscode` 为 `^1.140.0`），
并且必须是桌面应用——都无法在 `vscode.dev` 中运行。从源码构建还需要
**Node 22 LTS**，与 CI 保持一致。

## 安装

### 从打包好的 VSIX 安装

从 [GitHub Releases](https://github.com/phoebechibi/claude-vscode-toolkit/releases)
下载对应扩展的 `.vsix`，或自行构建（见下一节），然后：

```sh
# 例如 claude-chat-kit-0.13.46.vsix
code --install-extension <extension>-<version>.vsix --force
# macOS 上 `code` 不在 PATH 时：
"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
  --install-extension <extension>-<version>.vsix --force
```

重装同一版本时 `--force` 是必须的：否则 VS Code 认为该构建已安装，什么也不做。
如果构建的发布者或 id 发生了变化，需要先卸载旧 id，确保任何时刻只有一个打补丁的
扩展在生效。

### 从源码安装

所有命令都在单个扩展目录内执行：

```sh
cd extensions/claude-chat-kit
npm ci
npm run package           # 构建 bundle 并生成 .vsix
code --install-extension ./*.vsix --force
```

### 安装之后

重载窗口（**Developer: Reload Window**）——对打补丁的扩展来说，补丁在扩展激活时
写入、在被修补的文件加载时读取。然后确认安装确实生效：

| 扩展 | 确认方式 |
| --- | --- |
| Claude Chat Kit | `Chat Kit: Check Compatibility` 会报告已应用、尚未应用或不兼容。 |
| Claude UI Tweaks | `UI Tweaks: Check Compatibility` 会报告官方版本以及标记与锚点是否仍在。 |
| Claude Cockpit | 在活动栏打开 **Claude Cockpit**；数字需要至少一个已结束的会话。 |
| Claude Actions | 如需消息框内按钮，运行 `Claude: Set Up the Message-Box Button (argv.json)`，然后完全退出 VS Code——仅重载窗口不够。 |
| Claude Notify | `Claude Notify: Set Up macOS Notifications`，再 `Claude Notify: Test Notification`。 |

各扩展的设置项与默认值见其 README；本页只点名带安装副作用的那些（`argv.json`、
`/Applications`、workbench 样式表）。

## 卸载

打补丁的扩展应先被告知还原目标，再离开。顺序在各处都一样：**先运行扩展自己的
还原命令，再卸载，然后重载窗口**。

| 扩展 | 先运行 | 然后 | 残留 |
| --- | --- | --- | --- |
| Claude Cockpit | — | `code --uninstall-extension phoebechibi.claude-context-panel` | VS Code 全局存储中的价格与 token 用量缓存、`claudeContextPanel.*` 设置，以及你通过其编辑器改过的配置文件（那些属于你，不属于扩展）。 |
| Claude Chat Kit | **Chat Kit: Disable and Restore Everything** | `code --uninstall-extension phoebechibi.claude-chat-kit` | 它安装的内容都会清除。若不还原直接卸载，被修补的官方宿主中的守卫会在下一个窗口还原聊天界面；之后可用 `node ~/.claude/hooks/chat-kit-cleanup.cjs` 移除休眠的插件文件。 |
| Claude UI Tweaks | **UI Tweaks: Disable and Restore Everything** | `code --uninstall-extension phoebechibi.claude-ui-tweaks` | 全局设置中会留下 `claudeUiTweaks.enabled: false`；侧边栏仍停在 `workbenchLayout` 放置的位置——关闭它不会把侧边栏移回去。若不还原直接卸载，同一守卫会在下一个窗口还原 webview、宿主片段与样式表。 |
| Claude Actions | — | `code --uninstall-extension phoebechibi.claude-actions` | `~/.vscode/argv.json` 中的 `"enable-proposed-api": ["phoebechibi.claude-actions"]` 会保留，需要的话手动删除。除此之外不保存任何状态。 |
| Claude Notify | **Claude Notify: Uninstall Plugin and Notifier** | `code --uninstall-extension phoebechibi.claude-notify` | 该命令会移除 Claude 插件记录并把 `Claude Notifier for VS Code.app` 移入废纸篓。`claudeNotify.enabled` 设置会保留，与下面提到的其他设置一样。 |

设置项就是普通的 VS Code 配置：卸载扩展不会把它自己的 `claude*.*` 键从
`settings.json` 中删掉。想要干净的文件就手动删除。

## 复制给 AI Agent

把下面的提示词粘贴给 Claude Code、Codex、Cursor、Copilot agent mode、Gemini CLI
或其他能访问终端与文件的 Agent。它让 Agent 去读本页，从而把步骤留在同一处；
Agent 应当照做而不是自行发挥。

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

若要卸载扩展，请使用下面这段独立的提示词。它本身就是一条完整的卸载指令，
不要把它拼接到安装提示词里：

```text
卸载我指定的 claude-vscode-toolkit 扩展，并遵循
docs/install-and-uninstall.zh-CN.md：
1. 先运行扩展自己的还原命令——"Chat Kit: Disable and Restore Everything"、
   "UI Tweaks: Disable and Restore Everything" 或
   "Claude Notify: Uninstall Plugin and Notifier"。Claude Cockpit 与
   Claude Actions 没有还原命令。
2. 再执行 code --uninstall-extension <id>，并提醒我重载窗口。
3. 汇报残留项（全局存储缓存、argv.json 中的 enable-proposed-api 条目、
   chat-kit 清理脚本），并询问是否清除。不要删除指南未点名的任何路径。

把任何内容移入废纸篓、编辑 argv.json 或 ~/.claude/settings.json、退出 VS Code，
或删除指南未点名的任何路径之前，先征得我的同意。
```

Agent 会执行 shell 命令，并可能改写已安装的 VS Code 文件。请先看一眼它要做什么，
并沿用扩展 README 里的同一条规则：一次只处理一个扩展。

## 给扩展作者

这里不改变 [AGENTS.md](../AGENTS.md) 中的仓库规则。一次发布仍然需要打包 VSIX、
运行 `scripts/verify-vsix.mjs`、用 `--force` 安装到真实 VS Code，并完成版本号与
CHANGELOG 的更新。
