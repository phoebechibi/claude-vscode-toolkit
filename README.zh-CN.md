# Claude Code VS Code 工具集

**[English](README.md)** | 简体中文

一个 monorepo，包含四个相互独立的非官方 VS Code 扩展，用于在 VS Code 中增强 Claude Code 的使用体验。每个扩展都是自包含的：拥有自己的 `package.json`、构建脚本和更新日志，可以单独构建、安装和卸载。

**本项目与 Anthropic 或 Microsoft 无关联，亦未获得其认可或赞助。**

## 扩展

| 扩展 | 功能 | 状态 |
| --- | --- | --- |
| [`extensions/claude-context-panel`](extensions/claude-context-panel) | 上下文窗口用量明细、轮次耗时、成本，以及 subagents/skills/MCP/plugins 的编辑器。 | 计划首次公开发布。 |
| [`extensions/claude-changed-files-card`](extensions/claude-changed-files-card) | 在每个 Claude Code 轮次结束时显示可折叠的变更文件卡片，并提供聊天语法高亮与排版优化。 | 预发布。 |
| [`extensions/claude-session-tweaks`](extensions/claude-session-tweaks) | 会话管理器调整：全宽搜索按钮、按日期分组、会话行对齐。 | 预发布。 |
| [`extensions/claude-code-theme-flat`](extensions/claude-code-theme-flat) | 基于 MIT 许可上游项目的两套扁平配色主题，以及可选的 workbench CSS 注入。 | 主题已就绪，注入功能为实验性。 |

## 工作原理

这些扩展通过对接 VS Code 和 Claude Code 中并非公开扩展 API 的部分来工作：

- 其中两个（`claude-changed-files-card` 和 `claude-session-tweaks`）以追加方式修改官方 `anthropic.claude-code` webview bundle，修改位于标记注释之间，因此原始 bundle 内容得以保留，新增代码也有清晰边界。
- 其中一个（`claude-context-panel`）读取 Claude Code 的本地 transcript 文件，以计算其上下文、耗时和成本数据。
- 其中一个（`claude-code-theme-flat`）重写 VS Code 的 workbench CSS，并同步更新对应的 `product.json` 校验和，使修改后的 workbench 仍能正常加载。

由于这些方案依赖于其他项目所发布文件的确切内容和布局，这些扩展对版本较为敏感：一次 Claude Code 或 VS Code 更新就可能改变它们所针对的文件，导致扩展失效或功能降级，直至扩展随之更新。

## 隐私

四个扩展均完全在本地运行。它们都不会上传数据，也不包含任何遥测。

## 开发

每个扩展位于 `extensions/` 下各自的目录中，拥有自己的 `package.json`、构建脚本和 `CHANGELOG.md`。请一次构建一个扩展，例如：

```sh
cd extensions/claude-context-panel && npm ci && npm run compile
```

## 许可证

MIT。参见 [LICENSE](LICENSE)。第三方署名信息见 [NOTICE](NOTICE)。
