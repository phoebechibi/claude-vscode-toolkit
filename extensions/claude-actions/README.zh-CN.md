# Claude Actions

**[English](README.md)** | 简体中文

在你已经在工作的地方使用 Claude：在 Source Control 消息框里生成提交信息、解释选中的代码、根据诊断给出快速修复、在提交前审阅改动、解决合并冲突，以及解释或修复你在终端里刚运行过的命令。每个动作都是一次独立的 `claude -p` 调用，没有常驻进程。

这是一个非官方扩展，与 Anthropic 或 Microsoft 无关联，亦未获得其认可或赞助。

## 功能

| 动作 | 入口 | 结果 |
| --- | --- | --- |
| **Generate Commit Message** (`claudeActions.generate`) | Source Control 消息框内的闪光按钮、Source Control 的 `…` → **Claude**、命令面板 | 打开 Source Control，等待时在空消息框里显示提示动画，随后边生成边逐字写入，不会提交 |
| **Review Changes** (`claudeActions.reviewChanges`) | Source Control 的 `…` → **Claude** | 在编辑器旁打开 Markdown 审阅报告 |
| **Explain Selection** (`claudeActions.explainSelection`) | 选中文本后右键 | 在编辑器旁打开 Markdown 解释 |
| **Explain File** (`claudeActions.explainFile`) | 未选中时右键 | 在编辑器旁打开 Markdown 解释 |
| **Explain This Change** (`claudeActions.explainChange`) | 在 Source Control 中右键改动的文件 | 面向审阅的 `HEAD` diff 解释 |
| **Resolve Merge Conflicts** (`claudeActions.resolveConflicts`) | 右键冲突文件、Source Control 的 `…` → **Claude**，或命令面板 | 用解析后的内容替换冲突文件并保存 |
| **Fix with Claude** | 错误/警告的灯泡菜单（<kbd>⌘</kbd>/<kbd>Ctrl</kbd>+<kbd>.</kbd>） | 重写诊断附近的代码块，可撤销 |
| **Explain Last Command** (`claudeActions.explainTerminal`) | 在已启用 shell integration 的终端里右键 | 用 Markdown 解释上一条命令及其输出 |
| **Fix Last Failed Command** (`claudeActions.fixTerminal`) | 在已启用 shell integration 的终端里右键 | 给出可能的原因和修正命令；不会执行任何命令 |

提交信息和审阅使用的 diff：有暂存改动时用暂存区，否则用工作区加未跟踪文件；由 `claudeActions.scope` 控制。锁文件、压缩后的 bundle 和 source map 只会出现在文件名列表里，内容不发送，这样文件很多时真正需要描述的 diff 不会被挤掉。解释和修复只发送选中的代码，或诊断前后 `fixContextLines` 行。冲突解决发送整个冲突文件并要求返回完整结果；扩展不会替你执行暂存。

终端动作通过 **shell integration** 读取上一条命令（VS Code 默认启用）。每个终端只保留最近一条命令，会去掉 ANSI 转义序列，长输出只保留末尾 20,000 字符。扩展不会向终端写入任何内容，也不会执行建议的命令；结果只出现在 Markdown 标签页里。

## 前提

- 已安装并登录 [Claude Code CLI](https://docs.claude.com/en/docs/claude-code)。扩展会依次在 `PATH`、常见的 Homebrew 与本地安装位置、以及你的登录 shell 中查找 `claude`。
- VS Code 1.140 或更高版本（`engines.vscode` 为 `^1.140.0`）。

从 [GitHub Releases](https://github.com/phoebechibi/claude-vscode-toolkit/releases)
安装 `.vsix`；在 Open VSX 上架后也可从那里安装。它无法上架 VS Code Marketplace：
第三方扩展不允许使用 proposed API，而消息框内按钮需要 `scm/inputBox`。

```sh
code --install-extension claude-actions-<版本>.vsix
```

## 卸载

直接卸载扩展即可——它不保存任何自身状态。它可能写过的两处内容会保留：

- `~/.vscode/argv.json` 中的 `"enable-proposed-api": ["phoebechibi.claude-actions"]`
  条目（Insiders 为 `.vscode-insiders`，便携模式则位于应用目录旁）。没有扩展时它
  不产生作用；想要干净的文件可手动删除。
- `settings.json` 中的 `claudeActions.*` 设置。VS Code 会保留已卸载扩展的设置。

## 消息框内的按钮

要在 Source Control 输入框**内部**放按钮，只能使用 VS Code 的预览版 API（`scm/inputBox`），而 VS Code 要求按扩展在 `argv.json` 中显式开启：

```jsonc
{
  "enable-proposed-api": ["phoebechibi.claude-actions"]
}
```

运行 **Claude: Set Up the Message-Box Button (argv.json)**（`claudeActions.setupInputBox`）并确认即可——扩展会保留注释和其他配置，只补上这一项。然后**完全退出 VS Code**（macOS 上为 <kbd>Cmd</kbd>+<kbd>Q</kbd>）再重新打开；仅重载窗口不够，因为 `argv.json` 只在启动时读取。

没有这一项时，提交命令仍可从 Source Control 菜单和命令面板使用。扩展在安装后会提示一次这项设置。

预览版 API 本身不稳定。若未来 VS Code 改动该菜单，消息框内的按钮可能暂时不再出现，直到扩展跟进；其他入口和动作不受影响。

## 设置

| 设置 | 默认值 | 作用 |
| --- | --- | --- |
| `claudeActions.cliPath` | `""` | `claude` 可执行文件的路径。留空则按上文自动查找。 |
| `claudeActions.model` | `haiku` | 传给 `claude --model` 的模型。留空使用 CLI 自身配置的默认值。 |
| `claudeActions.style` | `conventional` | `conventional` 生成 `type(scope): summary`；`plain` 生成纯标题行。 |
| `claudeActions.language` | `auto` | 提交信息、解释和审阅使用的语言：`auto` 跟随 VS Code 显示语言；也可填任意语言名。 |
| `claudeActions.instructions` | `""` | 追加到提交信息提示中的额外要求。 |
| `claudeActions.scope` | `auto` | `auto` = 有暂存用暂存，否则用工作区；`staged` = 只用暂存区；`all` = 全部。 |
| `claudeActions.maxDiffCharacters` | `100000` | 提交信息/审阅发送的 diff 上限。 |
| `claudeActions.maxContextCharacters` | `60000` | 解释/修复发送的代码上限。 |
| `claudeActions.fixContextLines` | `30` | 修复时允许重写的诊断上下行数。 |
| `claudeActions.timeoutSeconds` | `180` | CLI 多久没有任何输出就取消请求；只要还在持续返回内容就会允许继续完成。 |
| `claudeActions.keepExisting` | `false` | 消息框已有内容时保留在生成结果下方，而不是覆盖。 |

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

用 `code --install-extension claude-actions-<版本>.vsix --force` 安装打包好的
`.vsix` 并重载窗口。完整的安装顺序——包括本扩展消息框内按钮所需的 `argv.json`
步骤——见仓库中的[安装与卸载指南](https://github.com/phoebechibi/claude-vscode-toolkit/blob/main/docs/install-and-uninstall.zh-CN.md)。

## 隐私

与仓库中的其他扩展不同，这个扩展**并非**纯本地：它读取的代码和 diff 会通过你自己安装的 Claude Code 发送给 Anthropic，并使用该安装的登录凭据。除此之外不会发往任何地方，不包含遥测，本扩展也不保存任何内容。如果不希望某个仓库的代码离开本机，请不要在那里运行这些动作。

所有动作都以 `--safe-mode` 运行，不启用工具、不持久化会话，因此不会加载项目指令、hooks、插件或 MCP 服务器，也不会在磁盘上留下 transcript。

## 许可证

MIT。参见 [LICENSE](LICENSE)。
