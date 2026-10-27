# Claude Commit Kit

**[English](README.md)** | 简体中文

用 Claude Code 根据暂存区改动生成提交信息，按钮就在 Source Control 的 Changes 消息框里。不需要 Copilot，也不需要聊天面板：一个命令，一个小扩展。

这是一个非官方扩展，与 Anthropic 或 Microsoft 无关联，亦未获得其认可或赞助。

## 功能

点击 **Changes** 消息框里的闪光按钮，或者在命令面板、Source Control 的 `…` 菜单里运行 **Claude Commit: Generate Commit Message**。扩展会：

1. 找到当前文件所在的仓库（否则取第一个工作区文件夹）；
2. 读取改动——有暂存改动时用暂存区，否则用工作区改动加未跟踪文件；
3. 把这段 diff 连同简短提示交给 **Claude Code CLI**；
4. 把返回的信息写入 Source Control 消息框，等你修改或提交。

扩展只填入消息框，不会自动提交；提交信息的内容和是否提交都由你决定。

## 前提

- 已安装并登录 [Claude Code CLI](https://docs.claude.com/en/docs/claude-code)。扩展会依次在 `PATH`、常见的 Homebrew 与本地安装位置、以及你的登录 shell 中查找 `claude`。
- VS Code 1.94 或更高版本。

## 消息框内的按钮

要在 Source Control 输入框**内部**放按钮，只能使用 VS Code 的预览版 API（`scm/inputBox`），而 VS Code 要求按扩展在 `argv.json` 中显式开启：

```jsonc
{
  "enable-proposed-api": ["phoebechibi.claude-commit-kit"]
}
```

运行 **Claude Commit: Set Up the Message-Box Button (argv.json)** 并确认即可——扩展会保留注释和其他配置，只补上这一项。然后**完全退出 VS Code**（macOS 上为 <kbd>Cmd</kbd>+<kbd>Q</kbd>）再重新打开；仅重载窗口不够，因为 `argv.json` 只在启动时读取。

没有这一项时，命令仍可从命令面板和 Source Control 的 `…` 菜单使用。安装后扩展会提示一次这项设置。

预览版 API 本身不稳定。若未来的 VS Code 改动或转正了这个菜单，消息框内的按钮可能暂时不再出现，直到扩展跟进；其他入口不受影响。

## 设置

| 设置 | 默认值 | 作用 |
| --- | --- | --- |
| `claudeCommitKit.cliPath` | `""` | `claude` 可执行文件的路径。留空则按上文自动查找。 |
| `claudeCommitKit.model` | `haiku` | 传给 `claude --model` 的模型。留空使用 CLI 自身配置的默认值。 |
| `claudeCommitKit.style` | `conventional` | `conventional` 生成 `type(scope): summary`；`plain` 生成纯标题行。 |
| `claudeCommitKit.language` | `auto` | `auto` 跟随 VS Code 显示语言；也可填任意语言名，例如 `English`、`Simplified Chinese`。 |
| `claudeCommitKit.instructions` | `""` | 附加提示，例如“提到 issue 编号”。 |
| `claudeCommitKit.scope` | `auto` | `auto` = 有暂存用暂存，否则用工作区；`staged` = 只用暂存区；`all` = 全部。 |
| `claudeCommitKit.maxDiffCharacters` | `100000` | 发送给模型的 diff 上限，超出部分按行截断并标注。 |
| `claudeCommitKit.timeoutSeconds` | `90` | CLI 的超时时间，超时后取消请求。 |
| `claudeCommitKit.keepExisting` | `false` | 消息框已有内容时，保留在生成结果下方而不是覆盖。 |

## 命令

- **Claude Commit: Generate Commit Message**（`claudeCommitKit.generate`）
- **Claude Commit: Set Up the Message-Box Button (argv.json)**（`claudeCommitKit.setupInputBox`）

生成过程有可取消的通知；失败时会显示 CLI 自身的错误信息，详细信息写入 **Claude Commit** 输出通道。

## 隐私

与仓库中的其他扩展不同，这个扩展**并非**纯本地：它读取的 diff 会通过你自己安装的 Claude Code 发送给 Anthropic，并使用该安装的登录凭据。除此之外不会发往任何地方，不包含遥测，生成的提交信息和 diff 也不会被本扩展保存。如果不希望某个仓库的 diff 离开本机，请不要在那里运行该命令。

CLI 以 `--safe-mode` 运行，不启用工具、不持久化会话，也不加载项目指令、hooks、插件或 MCP 服务器，因此发出去的只有提示词和 diff。

## 许可证

MIT。参见 [LICENSE](LICENSE)。
