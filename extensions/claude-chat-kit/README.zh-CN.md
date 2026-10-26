# Claude Chat Kit

**[English](README.md)** | 简体中文

一个 VS Code 扩展，为 Claude Code 原生聊天窗提供增强：可折叠的变更文件卡片（含逐文件 diff 与行数），以及默认开启的润色层 —— highlight.js 语法高亮、语言标签、针对窄面板调优的排版与可滚动表格。

本扩展为非官方扩展，与 Anthropic 或 Microsoft 无隶属、背书或赞助关系。

![每轮结束时折叠状态的修改文件卡片](https://raw.githubusercontent.com/phoebechibi/claude-vscode-toolkit/main/extensions/claude-chat-kit/docs/images/card-collapsed.png)
![展开的修改文件卡片，含每个文件的行数增减](https://raw.githubusercontent.com/phoebechibi/claude-vscode-toolkit/main/extensions/claude-chat-kit/docs/images/card-expanded.png)

## 功能说明

四项互相独立的聊天 Webview 增强：

1. **变更文件卡片** —— 每轮对话末尾显示一张可折叠的 **本轮修改文件（N）** 卡片。卡片列出 Claude 自上一张卡片以来编辑过的文件，每个文件带一个彩色状态圆点、行数增减（`+12 -3`，来自对照 `HEAD` 的 `git diff --numstat`），标题栏显示同一组合计；已删除的文件名带删除线。点击行会打开该文件，行内的 **Review** 按钮则打开该文件对照 `HEAD` 的差异（单文件使用普通双向 diff，不带文件导航栏）。列表默认折叠，因此即便一轮改动涉及数百个文件，也只占一行高度。改动文件多于一个时，标题栏的 **Review** 会把它们一起送进 VS Code 原生多差异编辑器，卡片列出的每个文件都会覆盖，包括通过 `Bash` 做的修改；面板使用 VS Code 自带的文件列表作为导航，不必一路下拉（见 `claudeChatKit.reviewFileList`）。这是以仓库的 HEAD 为基线，而不是逐轮快照：同一文件里更早轮次留下的未提交改动也会包含在内；不在 Git 仓库中的文件按新增处理。二进制文件和超过 2 MB 的文件会改为直接打开原文件。
   - **Review 同时落到 Problems**：每个改动 hunk 会在新文件一侧生成一条 Information 诊断（来源 `Claude Chat Kit`），于是这些改动既能在 diff 里看，也能在 Problems 面板点开跳转（见 `claudeChatKit.reviewDiagnostics`）。
   - **资源管理器标记**：本轮编辑过的文件在资源管理器中带一个 `C` 标记，直接读插件 hook 自己的状态，不再引入第二份真相（见 `claudeChatKit.fileDecorations`）。
2. **压缩不再丢失对话记录**（0.9.0 起，默认开启）—— 长会话重新打开时，以前只剩最后一次压缩之后的轮次。聊天窗的转录来自唯一一个调用（`get_session_request`），而对超过 5 MB 的会话文件，宿主只返回压缩之后的那一段。Webview 补丁包住这个调用：把缺失的压缩前轮次从同一个会话文件读回来，拼在返回消息的前面，于是 React 把它们当作**普通消息**渲染 —— 各自的气泡、时间戳和滚动位置，而不是一个替代它们的控件。视图里已经有的消息按 uuid 匹配、绝不重复插入，所以短会话完全不受影响。拼进转录的旧轮次带着文本、思考和工具调用（连同结果），所以它按当初的样子渲染——没有结果的调用会显示成永远没跑完。**兜底区块**里则会把它们单独列出来，一次调用一行、列为次要样式（`Read src/a.ts`），因为在那里它们是明确的历史而不是正在运行的调用。
   - **兜底区块**：如果仍有缺失（恢复读取失败，或未来版本在别处裁剪），第一条可见消息上方会出现一个折叠的 **Earlier conversation · 压缩前 N 条消息** 区块，列出剩下的部分。一旦视图已经完整它就自动隐藏，两者不会重复显示同一轮。
   - 设置：`claudeChatKit.history`（默认开）同时控制这两部分。
   - **压缩摘要折叠成一行**：摘要本身在磁盘上是一条 `user` 行（`isCompactSummary`），官方渲染器把它画成用户气泡 —— 于是几万字「你说过的话」其实你从没打过。现在它收成一条 `Compacted summary · 18k 字符，由 Claude Code 生成 — 展开`，点一下（或 Enter/空格）展开，展开后画成虚线系统面板而不是气泡，不会被误认成自己打的字；查找跳到里面时也会自动展开。这不是恢复逻辑注入的（那部分会跳过摘要行），是我们事后把它折起来。
   - 两条路径都不会把内容送回模型：Claude 仍然只依据压缩摘要工作，恢复的是你能看到的，不是它记得的。
3. **轮次时间轴**（0.9.0 起，默认开启）—— 转录左缘一条竖轨，每个提示词一根短横线。所有横线共用左边缘、长度不一，鼠标靠近时会在它左右两根上掀起一道波峰，于是整列读起来是长短阶梯式的坡道，而不是一排等长的短杠：亮起的那根是当前视口顶部的轮次，滚动时自动跟随；点击任意一根即跳到那一轮；悬停（或 Tab 聚焦）弹出简讯卡片——`第 N / 共 M 轮`、提示词首行作标题、其余作三行摘要。竖轨在面板内垂直居中，最高占面板高度的 64%；轮次多到放不下时只在这次区间内滚动（隐藏滚动条）并保持当前轮可见；面板变窄时自动缩短横线与波峰，保证点击区域仍然够用。已经到过的轮次会变淡，没读过的因此更醒目；压缩恢复出来的那半段之后有一道虚线断口。Tab 进入竖轨后它只是一个 Tab 停靠点：`j`/`k` 或 `↓`/`↑` 逐轮走，`Home`/`End` 与 `⌘`/`Ctrl` + 方向键跳到首尾。会话超过一轮才出现，随 React 重渲染保持同步，转录销毁时一并移除。不发任何内容给模型，也不留会话外的状态。
4. **回到最新**（0.11.2 起，默认开启）—— 转录会自己跟随新输出，但一旦往上滚就没有回头路，窄面板里等于把阅读位置丢在那里。向上滚约一屏后，输入框上方浮出一枚圆形向下箭头按钮（压不进输入框，始终可见）；点击（或聚焦后按 Enter/空格）平滑滑回末尾。你离开期间到达的回复记在它的 tooltip 与无障碍标签里（`3 条新消息 — 回到最新`），按钮本身只是一个箭头。官方既没有这个按钮也没有任何新消息标记，所以这是纯增量，不发任何内容给模型。
5. **编辑并回退本轮**（0.11.5 起，默认开启）—— 悬停某条提问，打开它的 `↰` 消息菜单，选 **Edit & rewind this turn**（排在官方 *Fork conversation from here* 之上）。会先弹一次确认，然后——官方 fork 会另开一个会话，这一项则留在原会话：磁盘上的转录被截回到这条提问**之前**那条回复，会话原地重启并从截短的文件 resume，面板随即重读转录（这一轮立刻从界面上消失，不必重开窗口），原提问回到输入框成为草稿，改完再发即可。改写前会把**被删掉的那几轮**另存一份（`<会话>.jsonl.rewound-<时间戳>`，追加回去即可还原），并且先校验截断点存在，再停进程，两者任一不满足都不会动任何东西。**本轮改过的文件不会回滚** —— 那要用官方菜单里 fork 副本上的 *Rewind code to here*。可用 `claudeChatKit.rewindEdit` 关闭。
6. **会话内查找**（0.11.10 起，默认开启）—— 在聊天面板里按 `⌘F` / `Ctrl+F`，转录上方浮出一根查找条：不区分大小写，`n/总数` 计数，`↑`/`↓` 或 Enter / Shift+Enter 逐个跳，`×` 或 Esc 关闭。高亮用的是 CSS Custom Highlight API —— 不往转录里插 span，所以 React 重渲染、工具行与卡片都不受影响；回复流式增长时它也会在后台重算，但保留你正停在的那一处；同一条消息里有几处命中时计数会显示 `3/13 · 2 here`。命中落在收起的内容里（工具输出、折叠的代码块、思考块、*Earlier conversation* 区块、官方 *Show more*）时，跳过去会先把它展开，区块内部的滚动区也会滚到那一行，所以落在文字上而不是落在一条空行上；实在展不开的内容不计入总数。只搜对话内容（不搜输入框与侧栏），这个 `⌘F` 也不会穿透到编辑器的查找。
7. **工具调用压成一行**（0.11.0 起，默认开启）—— 官方转录会把每次工具调用的参数网格和输出预览一直展开，一轮十次调用就把面板塞满、答案还没开始。现在每次调用只显示标题行（工具名 + 官方标题里已有的关键参数）和一行灰字输出摘要，点击、Enter 或空格展开完整记录。还在运行的调用没有 body，保持原样；展开状态在 React 重渲染后仍然保留。只有文本，没有耗时——webview 不暴露每步用时（见 `claudeChatKit.compactToolRows`）。
8. **Chat Polish**（0.5.0 起，默认开启）—— 面向助手消息的两层增强：
   - **真正的语法高亮**：highlight.js v11（BSD-3-Clause；打包了核心及约 25 种常用语法 —— TS/JS、Python、JSON、Bash、XML/HTML、CSS、Markdown、SQL、YAML、Go、Rust、Java、C/C++/C#、Ruby、PHP、Dockerfile、INI/TOML、diff、Kotlin、Swift、PowerShell、plaintext；压缩后约 125 KB）。Token 颜色优先解析 VS Code 注入的主题变量（`--vscode-symbolIcon-*`、终端 ANSI），并以 Light/Dark+ 调色板和高对比度安全模式作为回退。流式输出的代码块会随文本到达重新分词；超过 50 KB 的代码块保持纯文本；未知语言的围栏保留其标签，但不会被自动识别。
   - **针对面板调优的排版**：为窄侧边面板采用克制的字号体系（正文 14px / 行高 1.6，标题层级步进较小，段落间距适度），每个代码块带一个小号语言标签，代码块有细微边框（官方复制按钮保持不变），表格极简且可滚动，有序列表使用基于 `ch` 的标尺间距，思考块使用 13px 的次级样式。不支持 Mermaid，不更改字体；用户气泡和工具调用行保持纯文本，绝不被重新样式化。可通过 `claudeChatKit.chatPolish` 或 **Toggle Chat Polish** 命令切换。第三方许可证文本见：`media/third-party-licenses.txt`。

本扩展完全自包含：没有配套服务、没有账号，也不发起任何网络请求。它的一切行为都在[隐私与副作用](#隐私与副作用)一节中说明。

## 安装与要求

- **VS Code 1.94.0 或更高版本**（`engines.vscode`）。
- 已安装并启用官方 **Claude Code** 扩展 `anthropic.claude-code`。它被声明为 `extensionDependency`：本扩展会修补该扩展的 Webview bundle，缺少它便无法工作。
- 该功能仅存在于 Claude Code 的 **VS Code 原生界面**中。终端、桌面端和 SDK 会话不受影响。
- 从扩展视图安装打包好的 VSIX（**... → 从 VSIX 安装...**），或在命令行中执行：

  ```sh
  code --install-extension claude-chat-kit-0.11.27.vsix
  ```

- 安装、启用或禁用扩展后需重载窗口（**Developer: Reload Window**）。Webview 补丁只在聊天 Webview 加载时才会被读取。
- Hooks 在会话启动时加载，因此新卡片会出现在新会话中。

## 隐私与副作用

一切均在本地运行。本扩展只读写以下本地文件（当设置了 `CLAUDE_CONFIG_DIR` 环境变量时，以其替代 `~/.claude`）：

- **读取并修补官方 bundle。** 它向 VS Code 询问当前启用的 Claude Code 扩展（`vscode.extensions.getExtension`），读取并写回 `webview/index.js`（卡片、润色、RPC 桥）和 `extension.js`（小型的 `cc_review` git 辅助）。使用自定义 `--extensions-dir` 或 Remote-SSH 时同样有效。原始未修改的文件保留在旁边，名为 `webview/index.js.ccbak` 和 `extension.js.ccbak`。找不到预期锚点的文件不会被改动。
- **发布 Claude 插件。** 它把 `assets/plugin` 复制到本地目录市场 `~/.agents/claude-plugins/personal-marketplace/plugins/claude-chat-kit`（或 `known_marketplaces.json` 中记录的 `installLocation`），并更新该市场的 `.claude-plugin/marketplace.json`。
- **安装缓存副本。** 它把插件复制到 `~/.claude/plugins/cache/personal/claude-chat-kit/<version>/`。
- **写入插件记录。** 它会写入 `~/.claude/plugins/installed_plugins.json`、`~/.claude/plugins/known_marketplaces.json`，以及 `~/.claude/settings.json` 中的 `enabledPlugins` / `extraKnownMarketplaces`。如果 `settings.json` 含有注释，首次规范化重写前会在 `~/.claude/settings.json.ccf-bak` 保留一份一次性副本。每次 JSON 写入都是原子的（临时文件 + 重命名），已有的共享文件若解析失败绝不会被默认值覆盖。同步前它会读取这些相同的文件（包括 `settings.json`），以探测在 Claude 自己的插件 UI 中被禁用或卸载的插件。
- **安装清理辅助脚本**至 `~/.claude/hooks/chat-kit-cleanup.cjs`。
- **只读会话记录。** 当聊天在压缩边界处丢弃了轮次时，主机补丁会读取 `~/.claude/projects/<project>/<session-id>.jsonl`（Claude Code 自己写的那个文件）以恢复它们。只使用属于对话本身的行：子代理 sidechain、压缩摘要本身和工具结果都会被跳过，用户消息只在确实由人输入时才保留。该文件只读不写，结果按会话缓存在内存中，不会发送到任何地方。`claudeChatKit.history: false` 可关闭。
- **维护存活主机标记**于 `~/.claude/hooks/.changed-files-state/hosts.json`，其中包含运行本扩展的 VS Code 扩展宿主进程 PID（窗口打开期间每 30 秒刷新一次）。Hook 借助它在扩展被禁用时保持静默。
- **开启 VS Code 的 multi-diff 文件列表。** 当 `reviewFileList` 打开、且你尚未自行配置 `multiDiffEditor.experimental.fileList` 时，会写入一次该设置（全局用户设置），让 Review 面板带文件导航器。扩展会记录这一改动，并在功能被禁用或卸载时移除该设置。其他设置不会被触碰。
- **运行本地 Hooks。** 插件注册了 `Stop` 和 `PostToolUse` 两个 Hook，在 `Write`、`Edit`、`MultiEdit` 和 `NotebookEdit`（以及 `Stop`）时运行本地 Node 脚本。Hook 输入从 stdin 传入（会话 id、cwd、工具名、文件路径）。脚本把每个会话的编辑条目存到 `~/.claude/hooks/.changed-files-state/<session>.json`（`.lock` 文件、原子写入、7 天 TTL 清理），检查记录的文件是否仍然存在，并运行只读的 `git -C <cwd> rev-parse` 和 `git status --porcelain` 用于给状态徽标着色。它不读取文件内容或对话记录。
- **卸载路径。** 独立的清理程序在手动运行时移除上述所有产物。

不上传任何内容。没有网络请求，没有遥测，也没有统计分析。

## 兼容性

本扩展依赖 Claude Code 与 VS Code 中私有的、非公开的实现细节：

- `anthropic.claude-code` bundle 在 `webview/index.js` 中锚点处的确切结构（分别围绕 `sendInput`、`openFile`、`sendRequest` 和 `requestInit`），以及 `extension.js` 中的 `open_file_diffs` case、`fr1`，和用于打开单文件 diff 的 `D1`（`require("vscode")`）别名；
- Claude Code 本地目录市场的布局及其 `installed_plugins.json`、`known_marketplaces.json`、`settings.json` 和插件 Hook 格式；
- 对 Chat Polish 而言，是 markdown DOM 结构（一个 `span.root_<hash>`，其子节点为块级 hast 元素），刻意不依赖构建产物中带哈希的 CSS-module 类名。

每次 `anthropic.claude-code` 更新都会写入全新的 bundle 文件。激活时本扩展会向新文件重新附加其仅追加的片段。如果锚点消失，该部分会被跳过并记录日志（并给出一次性警告），卡片停止渲染，围栏降级为纯 JSON 代码块，而官方 Claude 面板仍可正常工作。更新后可执行 **Chat Kit: Re-apply After an Official Extension Update**，或重载窗口。

如果 Claude Code 更改了设置或插件记录的结构，同步会跳过该轮，而不会覆盖它无法解析的文件。如果 Chat Polish 的 DOM 标记不再匹配，样式层只是不生效而已，不会抛出异常。

## 架构：同步的两半

**Claude 侧 —— 一个原生 Claude Code 插件。** 激活时会把 `claude-chat-kit@personal` 发布并安装到用户的本地目录市场（与 `claude-notify@personal` 使用相同的机制）：

- 市场源：`~/.agents/claude-plugins/personal-marketplace/plugins/claude-chat-kit`
- 已安装副本：`~/.claude/plugins/cache/personal/claude-chat-kit/<version>/`
- 记录于 `installed_plugins.json` 和 `enabledPlugins`

该插件提供 Stop/PostToolUse Hooks，因此可以在 Claude 自己的插件 UI 中独立启用/禁用/卸载。其脚本在运行时仍会自行把关：`CLAUDE_CODE_ENTRYPOINT=claude-vscode`（终端/桌面/SDK 会话会静默退出）、扩展至少有一个宿主进程存活（`hooks/.changed-files-state/hosts.json`，30 秒心跳）。因此禁用 VS Code 扩展并重载，即便插件状态尚未同步，Hook 也会立即静默。

**VS Code 侧 —— bundle 补丁**（Claude 插件无法做到的部分）：对每个 `anthropic.claude-code-*` bundle 做受锚点约束的补丁，安装 `window.__ccFileOpen` / `window.__ccReviewFiles` RPC 桥、追加卡片渲染器，并在启用时追加 Chat Polish 片段：

- `/*cc-cf-open-a|b|c|d*/` —— 在 Webview 锚点处注入 RPC 桥。
- `/*cc-changed-files-card-start*/ … end*/` —— 卡片渲染器 IIFE。
- `/*cc-chat-polish-start*/ … end*/` —— Chat Polish IIFE（样式注入，外加一个 MutationObserver，按结构为 markdown 根 span 打上 `.cc-md` 标记，绝不依赖构建产物中带哈希的 CSS-module 类名）。
- `/*cc-cf-host-case*/` 和 `/*cc-cf-host-fn*/` —— 宿主 bundle 中的 `cc_review` 请求 case 及其 `git show HEAD:<path>` 辅助函数。

原始 bundle 保留为 `webview/index.js.ccbak` 和 `extension.js.ccbak`；如果未来的构建改变了某个 bundle 的结构，该部分会被跳过并记录日志，绝不会盲目修补。

主开关 `claudeChatKit.enabled` 会同时切换卡片相关的两半：开启 → 安装/启用插件 + 打补丁；关闭 → 禁用插件 + 还原 bundle（插件文件保留，与原生"已禁用"语义一致）。独立的 `chatPolish` 设置只增删 polish 片段，绝不触碰 Hooks、插件或卡片。切换任一设置都会重新打补丁并提示重载窗口。0.2 之前直接在 settings.json 中注册的 Hook 会被自动迁移移除。

`history`（默认开启）覆盖整套恢复：拼进转录的轮次与兜底的 **Earlier conversation** 区块。它在每次加载转录时读取，因此在下一个打开的会话即生效 —— 无需重打补丁或重载窗口。

`reviewFileList`（默认开启）只控制 VS Code 的 multi-diff 文件导航器：开启且你未配置 `multiDiffEditor.experimental.fileList` 时，会写入一次该设置，让 Review 带上文件列表/树；关闭 `reviewFileList`（或禁用功能）会将其移除。它不会改动卡片、Hooks 或补丁。如果你不想要多差异编辑器里的侧栏，可以用 VS Code 自带的 **Toggle Files** 动作关掉；扩展不会覆盖你显式设置过的值。

## 适用范围

该功能仅存在于 Claude Code 的 **VS Code 原生界面**中。

## 命令

- `Chat Kit: Toggle Enabled`
- `Chat Kit: Toggle Chat Polish` —— 独立于卡片切换助手消息的排版层。
- `Chat Kit: Re-apply After an Official Extension Update` —— 扩展在每次启动时也会自动重新检查。
- `Chat Kit: Doctor (Anchors, Generation, Backup)`（命令面板里也叫 **Check Compatibility**）—— 报告已安装的官方 Claude Code 版本、`webview/index.js` 与 `extension.js` 是否存在、每个补丁锚点的命中次数、磁盘上的补丁代次与本版本写入的代次、`index.js.ccbak` 是否仍是原始文件、卡片/RPC 桥/宿主 review 标记、六项设置，以及 Claude 插件是否已安装并启用；结论（`applied`、`not applied` 或 `incompatible`）写入输出通道。
- `Chat Kit: Disable and Restore Everything`

Webview 补丁在安装/启用/禁用后需要 **Developer: Reload Window**。Hooks 在会话启动时加载，因此新卡片会出现在新会话中。

## 设置、命令及其各自的清理范围

| 操作 | Hooks/卡片 | 插件文件 | Webview bundle |
|---|---|---|---|
| 在 Claude 插件 UI 中禁用插件 | 停止 | 保留 | 保留（不生效） |
| 设置 `enabled` 关闭 / Toggle 命令 | 停止 | 保留 | 从 `.ccbak` 还原 |
| **Disable and Restore Everything** 命令 | 停止 | **删除**（插件、缓存、市场条目、状态） | 还原 |
| VS Code 扩展"Disable"开关 + 重载 | 停止（无存活宿主） | 保留 | 保留（不生效） |
| 卸载 VSIX 而未执行还原 | 停止（扩展目录已消失） | 保留但休眠 | 保留但休眠 |

**彻底卸载（零残留）：** 执行 **Disable and Restore Everything**，重载窗口，然后卸载 VSIX。如果你先卸载了，休眠的残留是无害的（Hook 会自行静默），可以用独立清理脚本移除：

```bash
node ~/.claude/hooks/chat-kit-cleanup.cjs
```

它会剥离 Webview 补丁与宿主 review 辅助函数（仅当其中确实带有本扩展的标记时），随后移除插件记录/缓存/市场条目、遗留的直接 Hook 注册、状态缓存以及其自身。共享文件（其他插件、notify hooks、市场本身）绝不会被触碰；已有但解析失败的 JSON 文件会被原样保留，而不会被覆盖。其他扩展的追加快照段（例如 claude-ui-tweaks）会被保留，这正是优先做外科式剥离而不是复制 `.ccbak` 的原因。

### 启用/禁用语义

- 从 Claude 自己的插件 UI 对插件执行原生禁用/卸载会被**尊重**：后续的自动激活不会重新启用或重新安装它。只有显式的 VS Code 开关或 Re-apply 命令才会。
- VS Code "Disable" + 重载：没有扩展宿主会在 `hooks/.changed-files-state/hosts.json` 中登记存活 PID，因此 Hook 会在下一次被调用时自行静默（PID 通过信号 0 探测；已失效的条目会被清除）。
- 设置文件以原子方式写入（tmp + rename）；`settings.json` 中的注释会在首次规范化重写前一次性备份到 `settings.json.ccf-bak`。

## 卡片数据载荷

Stop Hook 要求模型逐字回显一个围栏代码块：

```changed-files
{"version":2,"cwd":"/abs/cwd","files":[{"p":"rel/path","s":"modified","e":true}]}
```

位于会话 cwd 之外的文件会额外带一个 `"a"` 字段，值为绝对路径。v1 结构（`version:1`、`files:[{abs,rel,status,exists}]`，每张卡片最多 200 个文件）仍会被渲染。在未打补丁的客户端上，该围栏会降级为纯 JSON 代码块；渲染器会把每个格式正确的代码块替换为卡片（MutationObserver + 定时器，因此流式重渲染也能正确对账）。

## 统计口径

卡片显示 Claude 自**同一会话中的上一张卡片以来**通过 `Write | Edit | MultiEdit | NotebookEdit` 修改的文件（会话状态存于 `~/.claude/hooks/.changed-files-state`，TTL 7 天）。它不统计 Bash 命令修改的文件或手动编辑的文件 —— 这与官方 Rewind 功能使用的边界一致。

`+N -M` 是**本轮自身**的改动行数，由 hook 从工具入参直接统计，所以即使本轮里已经提交，数字也不会消失。`Edit` 只算真正不同的行（相同的前半段和后半段会先剥掉，因此大段里改一行是 `+1 -1` 而不是 `+100 -100`），同一文件多次编辑会累加，`Write` 按写入内容计。hook 看不到的改动（通过 `Bash` 改的、或本轮之外动的文件）回退到对照 `HEAD` 的 git 统计，这解释了为什么个别行的数字会晚一拍出现。

## 已知限制

- **整机级而非窗口级把关**：只要机器上任意一个 VS Code 窗口运行着已启用的本扩展，存活宿主检查就会通过，而 Webview 补丁是 `~/.vscode/extensions` 下的共享文件。因此在同一台机器上混用"已启用"和"工作区已禁用"的窗口时，两者无法相互隔离。
- **路径信任**：卡片行渲染自工具记录的编辑事件，但 JSON 围栏由模型生成，未经密码学认证。点击只会于编辑器中打开文件（绝不执行任何内容）；会话 cwd 之外的路径会以绝对路径显示。
- **统计边界**：只有 `Write | Edit | MultiEdit | NotebookEdit` 工具调用会被计入，与官方 Rewind 语义一致。Bash 编辑和手动编辑不会列出；git status 仅用于给状态徽标着色。
- 如果未来的官方构建重塑了全部三个 bundle 锚点，该版本将保持未打补丁状态（会显示一次性警告），围栏会以纯 JSON 代码块的形式出现，直到本扩展更新其锚点。
- **恢复的历史仅用于显示**：它找回的是读者丢掉的内容，不是模型丢掉的内容。Claude 仍然只依据压缩摘要工作，所以对它说“前面讨论过的”并不会把这些轮次送回上下文；恢复会话才会。
- **恢复出的轮次接近原样，但有上限**：文本、思考块、以及**工具调用连同结果**（结果在转录里是另一条 `user` 行，我们按 `tool_use_id` 配回去），所以工具行是真的工具行、可展开。上限来自它每次加载都要拼进转录，而视图对渲染行数有 600 条上限：超过之后它会整类删除——先删思考行、再删工具行——所以恢复得越多、读者看到的反而越少。上限本身只是那个 bundle 里的一个常量，补丁会把它抬高（`claudeChatKit.historyRows`，默认 1200，设成 600 即保持官方原值），预算再按**压缩段**分摊：每一段历史都保留自己最新的工具调用与思考（默认档下跨段合计约 260 次调用、440 条思考），对话文本覆盖整个会话；参数截到 500 字符、结果截到 240、单条思考截到 400。历史还是**按页载入**的：拼进转录的只有最新一页，转录上方的 *Load earlier conversation* 按钮再要下一页（每点一次细节翻倍，直到行数上限）。超出预算的轮次保留文本、丢掉其余部分，绝不画成半成品。再往深，视图根本不读的会话记账字段（`requestRef`、`message.usage`、`thinkingDurationMs` 等）不再随行带回——在两天的转录上它们占了载荷的 40%。**消息本身按原样带回**——`origin`、`is_meta`、`message.model` 决定它被画成提问、回答还是系统提示。结果落在扫描窗口外的调用会被整个去掉，而不是画成「一直没跑完」。
- **恢复出的轮次是只读的**：它们不是当前会话文件里的行，所以悬停不会有消息菜单（Fork / 回退都不可用），也不能被回退掉。
- **恢复是完整取回，不是抽样**：最近一次压缩边界之前的全部内容都会取回，最多 600 条 / 约 400 KB（与转录自身保留的 600 行上限一致），单条截断到 16 KB。实现是从文件末尾按 256 KB 分块倒着读，先按字节匹配再解码，因此代价是读取而非整文件解析：17 MB 会话首次打开约 60–180 ms 的异步 I/O，之后（按大小 + mtime 缓存，文件增长才重读）约 0.5 ms。扫描在 64 MB 或收够 600 条后停止。
- **Chat Polish 的范围**：它只样式化助手的 markdown —— 用户气泡和工具调用行保持原样 —— 且不渲染 Mermaid 图表。超过 50 KB 的代码块保持纯文本，未知语言的围栏保留标签但不会被自动识别。polish 标记器按 DOM 结构（`span.root_<hash>`，其子节点为块级 hast 元素）识别 markdown 根，而不依赖每次构建的哈希值本身。如果未来的构建改变了该组件的形态，样式层只是不生效（绝不报错）；该片段仍可干净移除。关闭主开关会还原原始 bundle，包括 polish 在内一并还原。

## 开发

本扩展位于 `claude-vscode-toolkit` monorepo 中。在此目录下执行：

```sh
npm ci
npm run compile    # bundles dist/extension.js and media/chat-polish.js
npm run watch      # rebuild on change
npm run package    # vsce package --no-dependencies
```

`vscode:prepublish` 会在打包前自动运行 `node esbuild.js --production`。打包必须在编译之后执行，以保证 `media/chat-polish.js` 和 `dist/extension.js` 是最新的。

## 许可证

MIT。见 [LICENSE](../../LICENSE)。

随附的 Chat Polish 片段包含 highlight.js v11，Copyright (c) 2006 Ivan Sagalaev and contributors，以 BSD-3-Clause 许可发布。完整的第三方许可证文本随扩展发布于 [`media/third-party-licenses.txt`](media/third-party-licenses.txt)。
