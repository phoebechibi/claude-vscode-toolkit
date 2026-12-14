# Claude Chat Kit

**[English](README.md)** | 简体中文

一个 VS Code 扩展，为 Claude Code 的 VS Code 原生聊天窗提供增强：每轮运行一张可折叠的变更文件卡片（含逐文件 diff 与行数）、阶梯式轮次时间轴、被压缩丢掉的旧轮次、会话内查找、回到最新按钮、就地编辑并回退本轮、单行工具调用，以及可选的真实语法高亮与窄面板排版。

本扩展为非官方扩展，与 Anthropic 或 Microsoft 无隶属、背书或赞助关系。

![Claude Chat Kit 在 VS Code 原生聊天窗中的效果：轮次时间轴、单行工具调用，以及回复下方展开的变更文件卡片](https://raw.githubusercontent.com/phoebechibi/claude-vscode-toolkit/main/extensions/claude-chat-kit/docs/images/chat-overview.png)

## 功能说明

### 变更文件卡片

![回复下方展开的变更文件卡片，含逐文件行数与 Review 链接](https://raw.githubusercontent.com/phoebechibi/claude-vscode-toolkit/main/extensions/claude-chat-kit/docs/images/changed-files-card.png)

每次运行结束时会有一张折叠的 **Changed files (N)** 卡片，列出 Claude 改过的文件。每一行显示状态轮廓标记（`+` 新增、铅笔为修改、`×` 删除、箭头为重命名、`!` 为冲突）、文件名与行数增减（`+12 −3`）；被删除的文件名带删除线。

- **每次运行一张卡片，而不是每条回复一张。** 一个提示词仍在继续工作（后台子代理、排队的续跑）时，卡片会暂存并合并到最终回复下方，同一文件的多段改动相加。旧的逐回复行为可通过 `claudeChatKit.cardPerTurn` 打开。
- **行数是本轮自己的改动。** 本地 hook 直接按工具入参统计，所以即使本轮里已经提交，数字也不会消失。`Edit` 只算真正不同的行（大段里改一行是 `+1 −1`），同一文件多次编辑累加，`Write` 按写入内容计。hook 看不到的文件回退到 git，这解释了个别行会在卡片出现后一拍才补上数字。
- **统计边界：** 通过 `Write`、`Edit`、`MultiEdit`、`NotebookEdit` 修改的文件。通过 `Bash` 删除的文件会在 `Stop` 时与每个会话的工作区基线对账，因此也会以删除线出现，并带上 git 记得的行数。其他 `Bash` 改动、代码生成脚本和手动编辑不会单独列行，但仍会出现在 Review 打开的 diff 里。
- **Review。** 点击行会打开文件。行内的 **Review** 打开该文件对照 `HEAD` 的 diff；标题栏的 **Review** 把所有变更文件送入 VS Code 原生多差异编辑器，并以 VS Code 自带的文件列表作为导航（`claudeChatKit.reviewFileList`）。超过 2 MB 的文件和二进制文件改为直接打开原文件。
- **Problems 集成。** 打开 `claudeChatKit.reviewDiagnostics` 后，每个改动 hunk 还会在新文件一侧生成一条 Information 诊断（来源 `Claude Chat Kit`），可从 Problems 面板点开跳转。
- **资源管理器标记。** 打开 `claudeChatKit.fileDecorations` 后，本轮编辑过的文件在资源管理器中带 `C` 标记，直接读 hook 自己的状态，并在下一轮开始时清除。

卡片由本地 hook 投递，而不是由模型回显：payload 写在会话编辑状态旁边，打过补丁的页面自行拉取，因此不会为让模型打印 JSON 多花一轮。围栏 payload 仅作为无法拉取的页面的兜底。在能够拉取卡片的页面上，模型从旧上下文自己写出的过期围栏会被折叠，而不是变成第二张卡片。

### 压缩后恢复历史

长会话重新打开时可能只剩最后一次压缩之后的轮次。Webview 补丁从会话转录里把缺失的轮次读回来（与文件大小无关：Claude Code 2.1.332 自己的回溯会在压缩边界停下，所以 5 MB 以下的会话同样会丢前半段），拼在宿主返回的消息前面，于是 React 把它们当作普通消息渲染——各自的气泡、时间戳和滚动位置。视图已经有的消息按 uuid 匹配，绝不重复插入。

恢复出的轮次保留文本、思考和工具调用及其结果，所以读起来和当时一样，而不是一个摘要控件。压缩摘要本身会折叠成一行 `Compacted summary · Nk 字符，由 Claude Code 生成 — 展开`，不会让几千字由 Claude 写的内容冒充你打的提问。

历史按页取回：**Load earlier conversation** 按钮再要下一页，每点一次细节翻倍，直到行数上限。按钮在转录最上方，转录补齐后自动消失。`claudeChatKit.historyRows` 可抬高视图自己的行数上限（默认 1200，600 即保持官方原值）。如果仍有缺失，会出现一个折叠的 **Earlier conversation · 压缩前 N 条消息** 区块，列出剩下的部分，并在视图完整后自动隐藏。

这仅是显示层的恢复。Claude 仍然只依据压缩摘要工作，所以旧轮次是找给读者看的，不是喂回模型的；恢复出的轮次也是只读的，没有消息菜单。

### 轮次时间轴

转录边缘一条竖轨，每个提示词一根短横线。所有横线共用一侧边缘、长度不一，鼠标靠近时会在它左右两根上掀起一道波峰，于是整列读起来是长短阶梯式的坡道。亮起的那根跟随视口顶部；点击任意一根跳到该轮；悬停显示 `第 N / 共 M 轮`、提示词首行与三行摘要。已经到过的轮次会变淡，压缩恢复出的那半段之前有一道虚线断口。

竖轨在面板内垂直居中，最高占面板高度的 64%；轮次更多时只在这个区间内滚动，并保持当前轮可见。Tab 进入竖轨后它只是一个 Tab 停靠点：`j`/`k` 或 `↓`/`↑` 逐轮走，`Home`/`End` 与 `⌘`/`Ctrl` + 方向键跳到首尾。

新外观下竖轨移到转录的右缘（新外观的行从圆点列开始，左侧竖轨会压住提问块），横线从右缘向内侧伸展。

### 转录行内的活动标记

每一行左侧的标记说明「跑了什么」，而不只是「有没有结束」：终端表示命令、页面表示读取、`+` 表示写入、铅笔表示编辑、放大镜表示搜索、机器人表示子代理、地球表示网页、盒子表示技能、清单表示待办、大脑表示思考。失败与运行中的状态优先于类型标记——红色 `×` 表示失败，蓝色旋转标记表示运行中——因为失败的行必须先说自己失败了。折叠起来的一组工具调用会总结成一句话（`Read 5 files, searched 2 patterns, found files`），而不是一个光秃秃的数字。

即使关闭 `claudeChatKit.chatPolish`，这些标记仍会安装，因此关掉排版层不会把旧的彩色圆点带回来。

### 回到最新

向上滚约一屏后，输入框上方浮出一枚圆形向下箭头按钮，避开输入框而不是压在它后面。点击它，或聚焦后按 Enter/空格，会平滑滑回末尾。你离开期间到达的回复记在它的 tooltip 与无障碍标签里（`3 条新消息 — 回到最新`）；按钮本身只是一个箭头。

新外观自带同样的按钮，因此扩展自己的按钮在那种外观下不再出现——同一个输入框上方并排两枚箭头是在说同一件事。

### 提问气泡

在经典外观下，已发送的提问按内容收缩并靠在转录右侧，像聊天里发出的消息，不再整行铺满（最宽到面板的 85%）。提问行被移出官方的吸顶 header 和渐变遮罩，气泡留在对话流里。操作行位于气泡下方，悬停或用键盘聚焦时淡入：**Copy**、官方的 `↰` 消息菜单，以及提问在高度上限内需要滚动时出现的 **Expand**。气泡下方为操作行预留了空间，因此它不会盖住助手回复的第一行；这段预留区域本身也属于悬停范围，且鼠标离开后按钮还会保持一小段时间，足够移过去点击。Copy 只取提问文本——官方的 *Show more* 控件和附件条目不算在内——并在按钮上确认。Expand 取消高度上限，显示完整提问；本来就不需要滚动的提问不会出现这个按钮。`↰` 菜单保留 fork 与回退项，展开在操作行下方。

**新外观**保留官方提问原样：整宽的圆角“文档”，带印章和发件人行，以及它自带的官方操作行。靠右收缩的气泡在新外观下试过并放弃了——文档正文是一个收缩包裹的块级 span，`fit-content` 会塌缩成每行一个中文字。新外观下只应用两条布局事实：提问行脱离官方的吸顶 header（于是它随对话滚动，而不是浮在回复上方），以及文档内的发件人行不吸顶。**Copy** 和 **Expand** 属于经典外观的气泡层，在新外观下不会出现。

### 编辑并回退本轮

悬停或聚焦某条提问，打开气泡下方的 `↰` 消息菜单，选择 **Edit & rewind this turn**（排在官方 fork 项之上）。会先确认一次，然后把会话转录截回到这条提问之前的那条回复，停掉并从截短的文件重启 CLI，重读视图，并把原提问放回输入框成为草稿。

这一项按菜单自身的结构定位，不依赖官方文案，所以 Anthropic 改名（2.1.337 把 *Fork conversation from here* 改成了 *Fork session from here*）不会再把它弄丢。

改写前会把被删掉的几轮另存到转录旁边（`<会话>.jsonl.rewound-<时间戳>`）；把这个文件追加回去即可恢复。截断点会在停进程之前校验，备份 7 天后清理。**本轮改过的文件不会回滚**——那要用官方菜单里 fork 副本上的 *Rewind code to here*。可用 `claudeChatKit.rewindEdit` 关闭。

### 会话内查找

在聊天面板里按 `⌘F` / `Ctrl+F`，转录上方浮出查找条：不区分大小写，`n/总数`，`↑`/`↓` 或 Enter / Shift+Enter 逐个跳，`×` 或 Esc 关闭。高亮使用 CSS Custom Highlight API，不往转录里插 span，因此 React 重渲染不会吃掉它。回复流式增长时查找会在后台重算，但保留你正停在的那一处；同一条消息里有几处命中时显示 `3/13 · 2 here`。

命中落在收起的内容里（工具输出、折叠的代码块、思考块、官方 *Show more*、*Earlier conversation* 区块）时，跳过去会先展开；实在展不开的内容不计入总数。只搜索对话内容，不搜输入框与侧栏。

### 工具调用压成一行

官方转录会把每次工具调用的参数网格和输出预览一直展开，一轮十次调用就把面板塞满、答案还没开始。现在每次调用只显示标题行、从转录配出的耗时（`· 1.2s`，没有结果时不显示）和一行灰字预览；点击、Enter 或空格展开完整输入输出。仍在运行的调用保持展开。展开状态在 React 重渲染后仍然保留。可用 `claudeChatKit.compactToolRows` 关闭。

### Chat Polish

面向助手消息的可选增强层，默认开启：

- **真正的语法高亮**：highlight.js v11（BSD-3-Clause；打包核心及约 25 种常用语法）。Token 颜色优先解析 VS Code 注入的主题变量，并以 Light/Dark+ 调色板和高对比度安全模式作为回退。流式输出的代码块会随文本到达重新分词。超过 50 KB 的代码块保持纯文本；未知语言的围栏保留标签，但不会被自动识别。颜色绘制在聊天已经渲染出的文字之上，而不是替换它，因此代码块的内容始终保持 Claude Code 绘制时的样子。
- **长代码块折叠。** 超过 20 行的块只显示约十二行，并在截断处渐隐；语言标签变成 `TypeScript · 40 lines` 并带一个小三角；点击表头（或 Enter/空格）重新展开。官方复制按钮保持原位。
- **针对窄面板调优的排版**：克制的字号体系（正文 14px / 行高 1.6）、较小的标题步进、适度的段落间距、每个代码块一个小号语言标签、细微的代码块边框、紧凑可滚动的表格、基于 `ch` 的有序列表标尺，以及思考块 13px 的次级样式。

排版层只样式化助手的 markdown；上面的提问气泡版式来自卡片层，不渲染 Mermaid。可通过 `claudeChatKit.chatPolish` 或 **Chat Kit: Toggle Chat Polish** 切换。第三方许可证文本见 `media/third-party-licenses.txt`。

### 模板会话

锁定编辑器组里一个固定的 Claude 标签页可以当作启动器。当它还是空白时，在它里面输入的第一个提示词不会在这里运行：扩展会在同一个锁定组里、紧跟固定标签页之后打开一个新的会话标签页并直接开始回答，固定标签页保持空白，等待下一个问题。

只有当该标签页是本窗口中唯一一个仍为空的 Claude 会话标签页时才会触发。带附件、带选中文本，或窗口里还有其他空白 Claude 标签页时，提示词都在原地运行。可用 `claudeChatKit.templateTab` 关闭，立即生效。

如果已安装并加载了 **Claude Cockpit**，新标签页还会把它的 Context 视图切到前台：在你放置的位置展开显示，但不会把键盘焦点从新标签页抢走。没有安装 Cockpit，或版本较旧、没有该视图时，不做任何事。可用 `claudeChatKit.revealContextPanel` 关闭，立即生效。

### 复制会话 ID

Claude 标签页的右键 / `···` 菜单里有 **Chat Kit: Copy Session ID**，复制当前焦点会话的 id。

### 会话轨迹（Trajectory）面板

编辑器标题栏的 `$(git-commit)` 按钮——也在编辑器右键菜单、Claude 面板右键菜单里，对应命令 **Chat Kit: Open Session Trajectory**——会在旁边分栏打开一个面板，把本工作区的 Claude Code 会话转录铺成一本台账，每个事件一行：你的提示词、带 token 数和流式耗时的回复、每次工具调用及其结果（失败标红），以及轮次之间注入的上下文。行按 **Turn N** 分组、可折叠，分组头带本轮汇总（`1 call · in 25k · out 239 · 3 tools · 29m58s`），还有一个按钮一键折叠/展开所有轮次。

台账上方是三泳道 minimap——输入、模型、工具——铺开整个已加载会话：失败的调用保持通栏红色标记，聚焦带跟随可见区域，点击任意位置跳到对应行；一个开关可改按调用时长定宽，让慢调用一目了然。统计行汇总回复数和 token；筛选框显示 `shown/total`、在行内高亮命中并用 Enter 循环跳转；开关可把工具行收起。点击一行，右侧面板展示完整记录，标签页随行类型而定：**Overview**（元信息表加正文节选）、工具调用的 **Input** 和 **Result**、回复行的 **Preview**（思考过程折叠在正文上方，并可点工具 chip 跳到对应调用），以及按存储原样呈现的 **Raw**。Esc 关闭面板；minimap 悬停时会提示光标下的行。顶部下拉框可在本工作区最近的会话之间切换——按会话本身的最后活动时间排序（而不是文件时间）；面板默认打开你当前正在看的那个 Claude 标签页对应的会话，没有打开任何 Claude 标签页时打开最新会话。只有当前 Claude 标签页还没有会话（空白标签页）或属于其他工作区时，面板才留空并说明原因，而不是拿另一场对话充数。当前打开的会话会被实时跟随：轮询只读取转录新追加的字节，进行中的轮次会原地增长。

产生 Task 子代理的工具调用会在详情里列出它派生的子代理运行——以各自拿到的任务提示词为标签——打开后其转录会叠加在会话之上，工具栏出现返回按钮。详情栏左缘可拖拽调宽（双击复位）；**Reveal in chat** 按钮把 Claude Code 面板标签页带到前台——它不会滚动到对应消息，那需要给官方 webview 打新补丁，补丁面保持不动。

台账读取 `~/.claude/projects/<project>/<session>.jsonl`，与"压缩后恢复历史"是同一份数据——只读且全部在本地完成，没有任何数据离开本机。原始 API 请求捕获在这里无法实现：官方 CLI 不记录原始请求。


## 安装与要求

- **VS Code 1.140.0 或更高版本**（`engines.vscode` 为 `^1.140.0`）。
- 已安装并启用官方 **Claude Code** 扩展 `anthropic.claude-code`。它被声明为 `extensionDependency`：本扩展会修补该扩展的 Webview 与宿主 bundle，缺少它便无法工作。
- 仅适用于 Claude Code 的 **VS Code 原生界面**。终端、桌面端和 SDK 会话不受影响。

从打包好的 VSIX 安装（扩展视图 → **... → 从 VSIX 安装...**），或：

```sh
code --install-extension claude-chat-kit-<版本>.vsix
```

各版本的 `.vsix` 见 [GitHub Releases](https://github.com/phoebechibi/claude-vscode-toolkit/releases)。
在 Marketplace 或 Open VSX 上架后，`code --install-extension phoebechibi.claude-chat-kit` 效果相同。

安装、启用或禁用扩展后需重载窗口（**Developer: Reload Window**）：Webview 补丁只在聊天 Webview 加载时读取。Hooks 在会话启动时加载，因此新卡片会出现在新会话中。安装、确认以及日后移除本扩展的顺序，见仓库中的[安装与卸载指南](https://github.com/phoebechibi/claude-vscode-toolkit/blob/main/docs/install-and-uninstall.zh-CN.md)。

## 设置

所有设置都在 `claudeChatKit` 下。

| 设置 | 默认值 | 作用 | 生效方式 |
| --- | --- | --- | --- |
| `claudeChatKit.enabled` | `true` | 卡片、插件与补丁的总开关。关闭会还原原始 bundle，并一并关掉排版层。 | 重载窗口 |
| `claudeChatKit.chatPolish` | `true` | 助手消息的语法高亮、代码折叠与窄面板排版。关闭后活动标记仍然安装。 | 重载窗口 |
| `claudeChatKit.compactToolRows` | `true` | 把每次工具调用压成标题行、耗时和一行预览。 | 重载窗口 |
| `claudeChatKit.cardPerTurn` | `false` | 每条回复后都显示卡片，而不是每次运行一张。 | 重载窗口 |
| `claudeChatKit.history` | `true` | 恢复被压缩丢掉的轮次，并显示 *Earlier conversation* 兜底区块。 | 下次加载转录 |
| `claudeChatKit.historyRows` | `1200` | 视图开始删除行之前转录可保留的行数上限。`600` 保持官方原值。 | 重载窗口 |
| `claudeChatKit.rewindEdit` | `true` | 在已发送消息的操作菜单里加入 **Edit & rewind this turn**。 | 重载窗口 |
| `claudeChatKit.templateTab` | `true` | 让锁定组里固定且空白的 Claude 标签页启动新会话，而不是原地运行提示词。 | 立即 |
| `claudeChatKit.revealContextPanel` | `true` | 新会话标签页打开时，如果已安装并加载 Claude Cockpit，就把它的 Context 视图切到前台，但不抢键盘焦点。 | 立即 |
| `claudeChatKit.reviewDiagnostics` | `true` | 把审阅的每个 hunk 作为 Information 诊断发布到 Problems 面板。 | 每次审阅 |
| `claudeChatKit.reviewFileList` | `true` | 开启 VS Code 的 multi-diff 文件列表，让 Review 带可点击的导航。仅在你没有自行配置该 VS Code 设置时写入。 | 立即 |
| `claudeChatKit.fileDecorations` | `true` | 在本轮编辑过的文件上显示资源管理器 `C` 标记。 | 立即 |

## 命令

| 命令 | 作用 |
| --- | --- |
| **Chat Kit: Toggle Enabled** (`claudeChatKit.toggle`) | 切换 `claudeChatKit.enabled`。 |
| **Chat Kit: Toggle Chat Polish** (`claudeChatKit.togglePolish`) | 单独切换排版与高亮层。 |
| **Chat Kit: Re-apply After an Official Extension Update** (`claudeChatKit.reapply`) | 重新同步已安装的 Claude Code bundle，并报告补了什么。激活时也会自动检查。 |
| **Chat Kit: Check Compatibility** (`claudeChatKit.checkCompatibility`) | 一行结论：已应用、尚未应用，或与该 Claude Code 构建不兼容。 |
| **Chat Kit: Doctor (Anchors, Generation, Backup)** (`claudeChatKit.doctor`) | 报告已安装的 Claude Code 版本、锚点命中次数、补丁代次、备份状态、设置与插件状态。详情写入 **Claude Chat Kit** 输出通道。 |
| **Chat Kit: Copy Session ID** (`claudeChatKit.copySessionId`) | 复制当前焦点会话的 id。 |
| **Chat Kit: Open Session Trajectory** (`claudeChatKit.sessionHistory`) | 在分栏面板中打开焦点编辑器所属工作区的会话轨迹台账。也出现在每个编辑器标题栏（`$(git-commit)`）、编辑器右键菜单和 Claude 面板右键菜单里。 |
| **Chat Kit: Disable and Restore Everything** (`claudeChatKit.restore`) | 关闭功能、还原 bundle，并删除插件、缓存、市场条目与状态。 |

Claude Code 更新后，执行 **Chat Kit: Re-apply After an Official Extension
Update**（或重载窗口）。激活时会自动重跑。

## 隐私与副作用

一切均在本地运行。没有遥测、没有统计分析，也没有任何网络请求。本扩展只读写以下本地文件（当设置了 `CLAUDE_CONFIG_DIR` 环境变量时，以其替代 `~/.claude`）：

- **官方 bundle。** 它向 VS Code 询问当前启用的 Claude Code 扩展，读取 `webview/index.js`（卡片、排版与 RPC 桥）和 `extension.js`（`cc_review` git 辅助与卡片/历史/工具耗时请求），并写回。原始未修改的文件保留在旁边，名为 `webview/index.js.ccbak` 和 `extension.js.ccbak`。找不到预期锚点的文件不会被改动。
- **一个 Claude Code 插件。** 它把 `assets/plugin` 复制到本地目录市场
  `~/.agents/claude-plugins/personal-marketplace/plugins/claude-chat-kit`
  （或 `known_marketplaces.json` 里记录的 `installLocation`），安装缓存副本到
  `~/.claude/plugins/cache/personal/claude-chat-kit/<version>/`，并更新
  `installed_plugins.json`、`known_marketplaces.json` 以及
  `~/.claude/settings.json` 中的 `enabledPlugins` / `extraKnownMarketplaces`。
  如果 `settings.json` 含有注释，首次规范化重写前会在
  `~/.claude/settings.json.ccf-bak` 保留一份一次性副本。每次 JSON 写入都是原子的
  （临时文件 + 重命名），解析失败的共享文件绝不会被默认值覆盖。
- **Hook 状态。** 插件在 `SessionStart`、`PostToolUse`（`Write`、`Edit`、
  `MultiEdit`、`NotebookEdit`）和 `Stop` 时运行本地 Node 脚本。Hook 输入从
  stdin 传入。脚本把每个会话的编辑条目、删除基线、待取卡片 payload 存在
  `~/.claude/hooks/.changed-files-state/`（会话文件、`.cards.json`、
  `capability.json`、`hosts.json`、`template.log`；原子写入、7 天 TTL）。插件脚本在
  会话的工作目录里运行只读的 `git rev-parse` 与 `git status --porcelain`；宿主补丁只在
  你打开 Review 时运行 `git show HEAD:<path>` 与 `git diff --numstat`。Hook 不读取文件
  内容或对话记录。
- **会话转录，只读。** 宿主补丁与 hook 读取
  `~/.claude/projects/<project>/<session-id>.jsonl`，用于恢复历史、配对工具耗时、
  把卡片归位到所属轮次，以及判断模板会话标签页是否仍为空白。会话轨迹面板读取
  同样的转录来生成台账；面板打开期间只轮询新追加的字节。该文件不会被写入。
  **编辑并回退**是唯一例外：它会截断当前会话的转录，并先把被删掉的几轮另存为
  `<会话>.jsonl.rewound-<时间戳>`（7 天后清理）。
- **清理辅助脚本**位于 `~/.claude/hooks/chat-kit-cleanup.cjs`。
- **一个 VS Code 设置。** 当 `reviewFileList` 打开、且你尚未自行设置
  `multiDiffEditor.experimental.fileList` 时，会写入一次（全局用户设置），并在功能
  被禁用或卸载时移除。
- **诊断。** 扩展自己的输出通道，以及页面侧日志
  `os.tmpdir()/claude-chat-kit.log` 和模板判定日志
  `hooks/.changed-files-state/template.log`。打补丁的 Webview 里没有 `console` 输出。

不上传任何内容。

## 新外观（new look）

Claude Code 2.1.339 的 `claudeCode.newLook` 换掉了聊天页的骨架。本扩展在该模式下按页面的 `data-look="new"` 自适应：

- 转录行的标记改放在新外观自己的圆点列（20px 内边距、圆点在 3px 处），并跟随宿主在折叠组内的 16px 缩进；官方圆点的描边环与光晕随尺寸一并清除；
- 新外观自带的竖向连接线不再绘制；
- 轮次时间轴移到转录右缘，横线从右缘向内侧伸展；
- 提问气泡层让位给新外观自己的整行提问样式（官方渲染原样保留）；
- 扩展自己的「回到最新」按钮让位给官方按钮；
- 工具调用与旧外观一样折叠：每次调用一行，整段记录点开才显示。

变更文件卡片与旧外观完全一致。

## 兼容性

本扩展依赖 Claude Code 与 VS Code 中私有的、非公开的实现细节，并且按设计就是版本脆弱的。它只为 VS Code 原生界面的 Webview 与宿主 bundle 而做。

它依赖的内容：

- 官方扩展 id `anthropic.claude-code`，通过 `vscode.extensions.getExtension`
  解析，以及其扩展目录里的 `webview/index.js` 和 `extension.js`。
- 在重新压缩后仍保持稳定的锚点：协议消息名、方法名、组件 props、官方 UI 文案、
  对象键集合和文件末尾。扩展刻意不以压缩后的局部变量名为锚。
- Chat Polish 所依赖的 markdown DOM 结构（块级 markdown 根节点与块级子节点），
  而不是构建产物中带哈希的 CSS-module 类名。
- Claude Code 的本地目录市场布局、`installed_plugins.json`、
  `known_marketplaces.json`、`settings.json` 和插件 Hook 格式。

每次 `anthropic.claude-code` 更新都会写入全新的 bundle。激活时会把仅追加的片段重新打到新构建上，`extensions.onDidChange` 钩子也能捕获窗口打开期间的自动更新。如果锚点消失，对应功能会被跳过并记录日志：卡片降级为 JSON 代码块或停止渲染，而官方 Claude 面板仍正常工作。补丁在写盘前会先过语法校验，并以原子方式提交。

更新后请运行 **Chat Kit: Doctor**。它会报告锚点命中、磁盘上的代次与本版本写入的代次，以及 `.ccbak` 是否仍是原始文件。

## 工作原理

本扩展有同步的两半：

- **一个 Claude Code 插件**发布本地 Hooks，记录编辑并写入卡片 payload。它按
  `CLAUDE_CODE_ENTRYPOINT=claude-vscode` 和 `hosts.json` 里至少一个存活的 VS Code
  宿主 PID 自行把关，因此终端、桌面端和 SDK 会话保持静默。在 Claude 自己的插件 UI
  里禁用的插件会被尊重；后续激活不会重新启用它。
- **Bundle 补丁**安装 RPC 桥、卡片渲染器、Chat Polish 与活动标记 payload，以及宿主
  请求处理器。每个片段都有自己的标记注释，移除时只把该片段剪掉，因此另一个补丁器
  （尤其是 **Claude UI Tweaks**）的片段会被保留。原始文件保留为 `.ccbak`。

总开关 `claudeChatKit.enabled` 同时切换两半。其他独立设置只增删自己那一部分。

## 启用、禁用与卸载

| 操作 | Hooks 与卡片 | 插件文件 | Bundle |
| --- | --- | --- | --- |
| 在 Claude 插件 UI 中禁用插件 | 停止 | 保留 | 保留（不生效） |
| `claudeChatKit.enabled` 关闭 / **Toggle Enabled** | 停止 | 保留 | 从 `.ccbak` 还原 |
| **Chat Kit: Disable and Restore Everything** | 停止 | **删除**（插件、缓存、市场条目、状态） | 还原 |
| VS Code 扩展的 **Disable** 开关 + 重载 | 停止 | 保留但已禁用 | 下一次窗口启动时还原 |
| 卸载 VSIX 而未执行还原 | 停止 | 保留但休眠 | 下一次窗口启动时还原 |

VS Code 的 **Disable** 不会调用扩展的 `deactivate()`——代码要到下一次窗口启动才停止运行。因此被补丁的 Claude Code 宿主里带了一个小守卫：它启动时若在 VS Code 注册表中找不到本扩展，就执行清理脚本的 `--soft` 模式，剥离两处补丁、把插件启用标志置为关闭、撤回页面的 capability 声明，然后提示重载。插件文件保留，重新启用扩展即可全部恢复。

如果先卸载了 VSIX，同一个守卫会在下一次窗口启动时还原聊天界面；此后可以用独立清理脚本移除休眠的 Claude 侧残留：

```sh
node ~/.claude/hooks/chat-kit-cleanup.cjs
```

它只会从确实带有本扩展标记的 bundle 里剥离 Webview 补丁与宿主辅助函数，然后移除插件记录、缓存、市场条目、遗留 Hook 注册、状态缓存以及自身。共享文件绝不会被触碰，其他扩展的标记片段会被保留。加 `--soft` 只做还原那一半（补丁、插件标志、capability 声明）并保留已安装文件——宿主守卫用的就是这一模式。

## 已知限制

- **卡片只统计编辑工具，不是全部改动。** 只有
  `Write`/`Edit`/`MultiEdit`/`NotebookEdit` 调用会被记录，外加通过工作区基线对账出的
  `Bash` 删除。其他 `Bash` 改动、代码生成和手动编辑不会单独列行，本轮之前就已修改的
  文件也不计入。卡片显示 4、而提交涉及 5 个文件时，通常是有改动走了 `Bash`
  （`npm version`、构建脚本），或文件在轮次开始前就已经是脏的。
- **路径信任。** 卡片行通常来自 hook 记录的编辑事件。旧版兜底路径里，JSON 围栏由模型
  生成，未经密码学认证。点击行只会打开文件，绝不执行任何内容；会话工作目录之外的路径
  以绝对路径显示。
- **整机级而非窗口级把关。** Webview 补丁是扩展目录下的共享文件，只要机器上任意一个
  已启用窗口在运行，存活宿主检查就会通过。因此同一台机器上混用已启用与工作区已禁用的
  窗口时，两者无法隔离。
- **恢复的历史仅用于显示。** 它找回的是读者丢掉的内容，不是模型丢掉的内容。Claude
  仍然只依据压缩摘要工作，所以提到更早的轮次不会把它送回上下文。恢复出的轮次是只读的，
  没有消息菜单。
- **恢复的历史有上限。** 视图最多绘制 `historyRows` 行，超过上限会整类删除行（先思考、
  再工具行），所以恢复得越多反而可能看到越少。历史按压缩段分摊，很早的工具调用或思考
  可能被丢掉，而文本保留。参数与结果会被截断。
- **摘要只是折叠，不是删除。** 压缩摘要仍然是磁盘上的一条 `user` 行，扩展只折叠它的
  渲染。
- **Chat Polish 的范围。** 它只样式化助手的 markdown；提问气泡的版式由绘制转录界面的
  卡片层负责。不渲染 Mermaid；超过 50 KB 的代码块保持纯文本；未知语言的围栏保留标签，
  但不自动识别。
- **回退不会回滚文件。** 它只改对话转录并重启会话。要恢复工作区文件，请用官方菜单里
  fork 副本上的 *Rewind code to here*。转录里找不到锚点时会在停进程之前拒绝执行。
- **模板会话的触发条件。** 只有当它是锁定组里固定、且是窗口内唯一仍为空的 Claude
  标签页时才会触发。带附件、带选中文本、还有其他空白 Claude 标签页，或设置关闭时，
  提示词都在原地运行。
- **查找的上限。** 只搜索对话内容，单次搜索命中超过 400 处后停止计数。
- **版本脆弱。** 如果未来的 Claude Code 构建改了锚点所使用的协议名或官方文案，对应
  功能会降级，直到扩展更新。官方面板仍正常工作；Doctor 与输出通道会点名被跳过的部分。

## 开发

本扩展位于 `claude-vscode-toolkit` monorepo 中。在此目录下执行：

```sh
npm ci
npm run compile    # 打包 dist/extension.js 与 media/chat-polish.js
npm run watch      # 改动后重建
npm run typecheck
npm test           # Node 测试套件，不需要 VS Code
npm run package    # vsce package --no-dependencies
```

`vscode:prepublish` 会在打包前自动运行生产构建。打包必须在编译之后执行，以保证
`media/chat-polish.js` 和 `dist/extension.js` 是最新的。请一次只构建一个扩展；仓库没有
workspace 工具。

## 许可证

MIT。见 [LICENSE](LICENSE)。

随附的 Chat Polish 片段包含 highlight.js v11（Copyright (c) 2006 Ivan Sagalaev and
contributors，BSD-3-Clause）与 Lucide 图标路径数据（ISC）。完整的第三方许可证文本随扩展
发布于 [`media/third-party-licenses.txt`](media/third-party-licenses.txt)。
