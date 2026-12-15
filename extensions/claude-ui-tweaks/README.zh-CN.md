# Claude UI Tweaks

**[English](README.md)** | 简体中文

这是一个 VS Code 扩展，用于调整 Claude Code 的会话管理面板：全宽搜索按钮、带日期分组的 Group/Timeline 切换、固定在底部的 Account & usage 栏、让会话行保持对齐的占位圆点、让两个 Claude 侧栏面板可以各自配色的底色拆分、对打开的会话标签页数量的上限控制，以及让 New session 复用已打开的空白对话标签页而不是再开一个。

这是一个非官方扩展。它与 Anthropic 或 Microsoft 没有隶属关系，也未获得其认可或赞助。

![Claude Code 会话管理面板：Group/Timeline 切换设为 Timeline、会话按日期分组，底部固定 Account & usage 栏](docs/images/session-manager-after.png)

## 功能

这里的多数调整都作用于 VS Code 原生 UI 中的 Claude Code **会话管理面板**。每项调整都可以在设置中单独关闭（见[设置](#设置)）。唯一的例外是[打开的会话标签页上限](#打开的会话标签页上限)，它通过公开的标签页 API 直接作用于编辑器标签页，不做任何补丁；[New session 复用空白对话](#new-session-复用空白对话)则更深一层，写入官方宿主 bundle。

### Claude Code 的新外观（new look）

Claude Code 可以用第二套外观（`claudeCode.newLook`）渲染面板。本扩展在新外观下改为适配而不是重复添加：Group/Timeline 切换照常出现在列表上方（新外观没有 header 行，工具栏挂在会话列表容器上），宿主自带的过滤、仅活跃和搜索控件被镜像到**同一行**——宿主原来那一行被移到屏幕外，所以搜索和过滤与 Group/Timeline 并排，而不再单独占一行；该行留下的分割线在搜索框关闭时一并去掉。没有状态灯的会话行仍会画出与旧外观相同的虚线占位圆点，位置就在宿主自己的圆点列里。Timeline 隐藏分组标题时会把新外观更深的组内缩进拉平，让所有标题共享同一列。Account & usage 页脚继续由宿主自己固定在底部，“Session manager”标题、固定底栏和全宽 Search 按钮只在旧外观下生效。两种外观下会话标题都比面板正文略大，让每行的主题先于时间戳被看到。

### 全宽搜索按钮

*仅限经典外观——新外观使用它自己的搜索控件（见上文）。*

把面板中那个小小的搜索图标替换为一个全宽的 **Search** 按钮，直接位于 **New session** 下方。该按钮在视觉上与“New session”行完全一致（相同的高度、内边距、悬停背景和字体），只是带有一个搜索图标和文字标签。

搜索行为本身没有改变：点击按钮完全交给面板自己的搜索开关处理，由宿主渲染并聚焦它真正的输入框。本扩展不保存任何搜索状态，因此不会出现状态不同步；按钮保持原位，之后的整个搜索交互都由面板负责。

### Group / Timeline 分段控件

在会话列表上方添加一个两按钮的分段控件：

- **Group** — 保留面板自己的会话分组；在这个模式下可以使用额外的“新建分组”按钮。
- **Timeline** — 把所有会话合并成一条全局的、最新优先的日期时间线。

面板原有的筛选按钮和“仅显示活跃”按钮与它并排在同一行工具栏中（在 Group 模式下，新建分组也会镜像为一个图标）。每个按钮都是一个镜像，点击时会把事件转发给面板中真实且从未移动过的按钮，因此宿主的行为与之前完全一致；状态筛选弹窗锚定在可见的镜像按钮上，从而在正确的位置打开。

在 **Timeline** 模式下，会话按日历日期分组，分为以下时间桶，最新的在前：

- 今天
- 昨天
- 3 天前
- 上周
- 本月
- 上个月
- 更早

分组依据是日历日比较（而不是按 24 小时切分），因此在 09:00 显示为“10h”的会话会被正确地归入“昨天”。在同一分组内，会话严格按最新优先排序。Timeline 模式下会隐藏面板自带的分组标题，用户之前折叠过的任何区块都会自动展开，以免其中的会话丢失；切回 Group 模式时会重新折叠这些区块。

布局变更仅通过属性、CSS `order`、CSS `display:contents` 和伪元素完成——不会插入、删除或实际移动任何会话行，从而保持面板的 React 协调过程完好。较新的 Claude Code 构建会把每个会话分组包进自己的元素中（旧构建只重复分组标题），而 CSS `order` 只在同一个父元素内排序；因此 Timeline 模式下这个包裹元素会被移出布局（`display:contents`），让所有会话进入同一个全局日期顺序，切回 Group 时再恢复它的盒子。

### 固定在底部的 Account & usage 栏

*仅限经典外观——新外观已经把自己的 Account & usage 页脚固定在面板底部。*

面板的 **Account & usage** 区块变成一条固定在面板底部的栏，而不是位于列表上方、随列表一起滚走。点击这条栏，用量详情会以浮层的形式从栏上方展开，打开用量面板绝不会把会话列表往下推；再次点击即收起。**View details** 仍然会打开完整的用量对话框。

当列表比面板矮时，栏贴在面板底部；列表一旦溢出，栏保持固定，列表从它下方滚过。

列表上方的 **SESSION MANAGER** 标题随之隐藏——**New session** 行和工具栏就是面板的顶部了。该标题持有列表唯一的折叠开关，因此宿主折叠过的会话列表会通过同一个开关被再次展开；隐藏标题绝不会让列表无法访问。

两处改动都只通过属性和作用在面板自身区块行上的 CSS 完成——`order`、`position:sticky` 和一个脱离文档流的浮层——不会向面板的 React 树中插入或移动任何东西。两者独立生效：隐藏标题在面板一渲染就应用，而底栏在用量区块出现时才启用（刚重载时，宿主要等账户数据解析完才会渲染用量区块）。如果宿主改名了区块标签或重构了面板，面板会回退到原始布局。

### 对齐的会话行（占位圆点）

面板中的会话标题只在存在真实状态灯的行上有缩进，因此没有状态灯的行会从不同的左边缘开始。本扩展会为没有状态灯的行绘制一个小的空心虚线占位圆点（8 px，与真实状态灯相同的盒子尺寸），使每个会话标题都从同一左边缘开始。真实状态灯永远不会被改动。它刻意做得低调且含义明确：虚线且半透明，不代表任何状态。

占位圆点在两种模式下都会出现；Group 模式使用行的名称 span，Timeline 模式在行侧槽中使用伪元素。

### 拆分的面板底色

会话列表面板改用主题的 `panel.background` 绘制自身，而会话面板（聊天）继续使用 `sideBar.background`。这样配色主题就可以给两个 Claude 侧栏面板不同的表面：修改 `sideBar.background` 只会改变聊天面板的颜色，会话列表保持不动。

Claude 的 webview 用它自己的 `--app-primary-background` 自定义属性绘制整个表面，其样式表在所有页面上都把它定义为 `sideBar.background`——而 VS Code 并没有 secondary side bar 的颜色 id 可供主题指定。补丁只在会话列表页面上重映射这一个自定义属性，因此所有使用它绘制的表面会一起跟随：根容器、列表、对话框与浮层，以及固定在底部的 Account & usage 栏。不修改任何 `--vscode-*` 主题变量，聊天面板不受影响。

页面身份由宿主自己的 `IS_SESSION_LIST_ONLY` 标志识别，而不是 DOM 特征——聊天页面的 DOM 里同样可能出现会话列表节点，结构选择器会同时匹配两边。如果会话列表面板被拖到 secondary side bar 之外的位置（视图可以拖拽），它仍跟随 `panel.background`，此时它的表面可能与承载它的侧边栏不同。

通过 `claudeUiTweaks.separatePanelBackgrounds` 关闭该功能。更改后需要重载。

### New session 复用空白对话

**New session** 过去每次点击都会新开一个标签页，点几次就会堆出一排一模一样的空白对话。开启 `claudeUiTweaks.reuseEmptySession`（默认开启）后，如果已经有一个空白对话，点击它会直接把那个标签页带到前台——效果就是“回到我已经有的那个空白对话”，不会再开第二个。

空白对话指宿主自己的占位标题 `Claude Code`、且还没有发出任何消息的标签页；会话有了 transcript 之后标题会被替换。恰好命名为 “Claude Code” 的会话不会被当作空白对话。

**实现方式。** 标签页由官方宿主自己创建，公开 API 无法否决，所以判断放在宿主内部：向官方扩展的 `extension.js` 注入一小段带标记的代码。当宿主的 panel factory 被要求新建对话（没有 session id、也没有首条 prompt）且已经有一个空白对话面板时，直接把它 reveal 出来，而不是再创建第二个。窗口重载刚结束时，恢复出来的标签页还不是“活”面板（VS Code 要等 webview 首次显示才反序列化），所以片段还有第二级：直接在标签页上找仍带着占位标题的那个，用编辑器自己的命令把它带到前台——这会按需触发反序列化。两种路径都不会创建第二个标签页。三类调用保持自己的路径：**Open in New Window**——那条命令承诺的是一个新窗口，而不是 reveal；以及已经携带首条 prompt 的调用——官方的 fork/rewind 流程和 Claude Chat Kit 的模板标签页交接，它们要的就是一个新面板，reveal 会吞掉 prompt。

这段代码是复用功能的唯一机制，也是本扩展唯一写入 `extension.js` 的部分。它只做插入，并由标记界定：移除时只剪掉自己这一块，所以同一文件里 **Claude Chat Kit** 的宿主补丁不受影响；写入前会重新解析整个文件——锚点位置变化的构建会被跳过而不是猜着改，New session 保持官方原样。和面板补丁一样，它需要重载窗口。

### 打开的会话标签页上限

最多保留 `claudeUiTweaks.maxOpenSessionTabs` 个会话标签页（默认 3）。只有能对上本窗口工作区真实会话的标签页才计入：空会话（占位标题、无 transcript）会被跳过，其他项目的会话同样不计入——它们在本窗口的目录下没有 transcript。当你打开超出上限的一个时，最近最少活跃的会话标签页会被关闭，直到数量重新符合上限——最久没看过的先关闭。

上限按窗口区分，而窗口即项目：会话管理器的列表按窗口的工作区文件夹查询，因此一个窗口能持有的会话标签页就是该项目的会话。其他项目的窗口永远不会被影响。

这一部分不做任何补丁：它监视公开的标签页 API（`vscode.window.tabGroups`），通过官方会话面板的 webview view type（`claudeVSCodePanel`——标签页 API 会以主进程的 `mainThreadWebview-` 句柄前缀报告它，两种写法都接受）识别会话标签页，并且立即生效——修改设置或总开关都不需要重载。

正在使用的标签页永远不会被关闭：

- 任何编辑器分组中当前激活的标签页；
- 已固定（pinned）、预览（preview）或有未保存更改（dirty）的标签页；
- 独自占据一个编辑器分组的标签页，因为关闭它会把整个分组一起关掉，打乱窗口布局；
- 仍在生成回复、或最后一轮尚未结束的会话。侧边栏的状态灯最清楚，但它活在官方面板的 webview 里，其他扩展够不着；代理信号是会话自己的 transcript（只读）：上限把标签页标题关联到它在 `~/.claude/projects` 下的文件，按会话看两个信号——最近 45 秒内有写入（正在流式输出、思考、刚发出提问），以及十分钟内最后一轮仍未结束（取自 transcript 自身的 `stop_reason`，所以一次几分钟不写文件的长时间工具调用同样会被保护）。提问或工具结果还在等待回复时也算未结束——此时 transcript 的最后一行是你自己的消息，等待模型首个 token 的这段时间同样受保护；用户侧只有 CLI 写入的 `[Request interrupted by user…]` 中断标记会结束一轮。标题关联能容忍宿主的标题截断（tab 标题会在约 20 字符处截断并追加省略号，匹配前会去掉）。
- 完全无法识别的标签页。标题匹配不到本工作区任何 transcript 的标签页（刚开、标题仍是占位符的新会话，或记录尚未跟上改名）状态未知，因此不做猜测、保持不动。某个 transcript 正在热写却匹配不到任何打开的 tab 时，会推迟所有关闭，直到它可被识别或安静下来。当超限的 tab 全部在跑时，检查每 8 秒自行复查，直到有一个安静下来。

只有会话标签页计入上限。其他编辑器、侧边栏中的会话管理面板、plan 预览都不受影响；`workbench.editor.limit.*` 等其他设置也可以与它同时工作。

关闭一个标签页绝不会连带关闭其他标签页。检查只在你打开会话标签页、或把已打开的会话带到前台时运行——而**关闭之后**由编辑器自动激活的相邻标签页不算你的选择，会被忽略，所以连关几个也不会级联。窗口加载时已经打开的标签页保持不动，因此重载窗口本身绝不会关闭标签页。把上限设为 `0` 即可关闭该功能。

被关闭的会话不会被删除：它仍然留在会话管理面板中，可以随时从那里重新打开。不过，如果某个会话正在生成回复，关闭它的标签页会丢失那一次回复——请把上限保持在你会同时保持运行的会话数量之上。

### 工作台布局改造（默认关闭）

VS Code 用同一个浮岛边框变量同时绘制编辑区与侧边栏，所以配色主题无法只压暗中间那一块。开启 `claudeUiTweaks.workbenchLayout` 后，扩展会先把窗口布局固定成这段样式所假设的样子：primary 侧边栏移到右侧，secondary 侧边栏移到左侧。关闭该设置不会把它们移回去。

随后扩展会向 VS Code 的 workbench 样式表追加一段带标记的样式，为编辑区覆盖这些变量并隐藏面板接缝。同时同步更新 `product.json` 中该样式表的校验和，使编辑器不会提示「安装已损坏」。

接缝颜色不是写死的十六进制值，而是把当前主题的 `editor.background` 混入黑色 —— 永远比主题自身的表面暗一点，并随主题切换实时更新。混合比例按主题类型区分：深色 7%、浅色 22%。因为 sRGB 是伽马编码的，同一个百分比在接近黑的底色上只挪动两三个色阶，在接近白的底色上却会挪动几十个。只改编辑区边框的颜色，不动布局。

**需要重启生效。** 样式表在 VS Code 启动时读取，重载窗口不一定够；请完全退出并重新打开 VS Code。

这是本扩展唯一会写到 Claude Code 之外的部分：

- 默认关闭，未开启前不会写入安装目录或你的设置中的任何内容。
- 开启时会把两个布局设置写入用户设置：`workbench.sideBar.location`，以及当前构建中 secondary 侧边栏的位置键。关闭时不会把它们移回去。
- 需要可写的应用安装目录。安装目录只读时，扩展只记一行日志，其余功能照常。
- 每次 VS Code 更新都会覆盖这两个文件；下次启动时会重新应用。关闭该设置会移除样式并恢复校验和。
- 只在仍暴露浮岛布局锚点的版本上生效；布局变化时直接跳过，不做猜测。

可与任何配色主题搭配：它改的是边框和接缝，不是颜色。

## 命令

- **UI Tweaks: Open Session Tabs…**（`claudeUiTweaks.listSessionTabs`）——列出所有打开的会话标签页，并显示与上限相同的判定（使用中、运行中、无法识别、已固定、预览、未保存、分组内唯一、空闲），可勾选关闭。隐藏标签栏或使用模态编辑器时，这是唯一能看到"到底开了哪些会话"的方式——上限看起来随机关标签页，通常是因为它在统计你看不见但确实打开的会话。空闲标签页会预先勾选；运行中和无法识别的标签页上限永远不会关闭。
- **UI Tweaks: Check and Repair Workbench Styles**（`claudeUiTweaks.repairWorkbench`）—— 重新应用工作台样式，或修正过期的校验和，并报告检查结果。
- **UI Tweaks: Re-apply After an Official Extension Update**（`claudeUiTweaks.reapply`）——重新同步已安装的 Claude Code webview，并在本次处理中强制启用所有调整，同时在输出通道中报告修补了哪些内容。
- **UI Tweaks: Disable and Restore Everything**（`claudeUiTweaks.restore`）——关闭 `claudeUiTweaks.enabled`，然后从它写入的全部三处剪除本扩展的片段：已修补的 webview、官方宿主的 `extension.js`，以及（如果曾开启）workbench 样式表——并重算 `product.json` 中的校验和，保证安装保持有效。
- **UI Tweaks: Check Compatibility**（`claudeUiTweaks.checkCompatibility`）——报告已安装的官方扩展版本、其 `webview/index.js` 是否存在、补丁标记是否存在，以及渲染器所需的 DOM 锚点是否仍然存在。结果是一行结论（fully applied、not applied yet 或 incompatible with this Claude Code build），详细信息写入输出通道。

## 设置

所有设置都位于 `claudeUiTweaks` 下。更改任意设置都会重新应用或移除补丁，并在需要时提示重载窗口。

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `claudeUiTweaks.enabled` | `true` | 总开关。关闭后会恢复原始 bundle。需要重载。 |
| `claudeUiTweaks.searchButton` | `true` | 把搜索图标替换为 **New session** 下方的全宽 **Search** 按钮。搜索行为本身不变。更改后需要重载。 |
| `claudeUiTweaks.modeSwitcher` | `true` | 在会话列表上方添加 Group/Timeline 分段控件，并把原有的筛选和活跃按钮放在旁边（Group 模式下还有新建分组）。在 Timeline 模式下，会话按日期分组。更改后需要重载。 |
| `claudeUiTweaks.defaultMode` | `"timeline"` | 会话管理器启动时使用的分组模式：`"timeline"`（按日期分组会话）或 `"group"`（使用面板自己的会话分组）。可以随时在面板中切换。更改后需要重载。 |
| `claudeUiTweaks.inactiveIndicator` | `true` | 在没有状态灯的会话行中绘制一个小的空心占位圆点，使每个会话标题都从同一左边缘开始。真实状态灯永远不会被改动。更改后需要重载。 |
| `claudeUiTweaks.separatePanelBackgrounds` | `true` | 会话列表面板改用主题的 `panel.background` 而不是 `sideBar.background` 绘制自身，使配色主题可以给聊天侧边栏和会话列表不同的表面。所有使用 webview 自身背景属性绘制的表面一起跟随——列表、对话框与浮层、固定在底部的 Account & usage 栏——且不修改任何 VS Code 主题变量。更改后需要重载。 |
| `claudeUiTweaks.maxOpenSessionTabs` | `3` | 打开的会话标签页超过该数量时，关闭其中最近最少活跃的那些。一个窗口的会话标签页就是该窗口项目的会话，因此每个窗口只管理自己，其他窗口不受影响；激活中、已固定、预览、有未保存更改以及独占一个分组的标签页永远不会被关闭；其他编辑器不计入；`0` 关闭该功能。立即生效，无需重载。 |
| `claudeUiTweaks.reuseEmptySession` | `true` | New session 会把已打开的空白对话标签页带到前台，而不是再开一个。官方宿主补丁会在标签页出现之前做出判断；携带 prompt 的打开（fork、rewind、Claude Chat Kit 的模板交接）和 **Open in New Window** 不受影响。补丁无法应用的构建上会跳过该功能。更改后需要重载。 |
| `claudeUiTweaks.workbenchLayout` | `false` | 默认关闭。开启后会改变窗口布局（primary 侧边栏固定右侧、secondary 固定左侧），并写入你的 VS Code 安装目录：向 workbench 样式表追加一段带标记的扁平边框样式，同时修改 `product.json` 的校验和。需要可写的安装目录，且必须完全退出并重新打开 VS Code 才生效；每次 VS Code 更新都会覆盖，直到扩展下次启动重新应用。关闭后会恢复样式和校验和，但不会把侧边栏移回原位。 |

## 安装与要求

1. 安装官方 **Claude Code** 扩展（`anthropic.claude-code`）。本扩展将其声明为扩展依赖，没有它就不会激活。
2. 通过 **Extensions: Install from VSIX…** 从 `.vsix` 安装 **Claude UI Tweaks**（或 `code --install-extension claude-ui-tweaks-<版本>.vsix`）；在 Marketplace / Open VSX 上架后也可以从那里安装。
3. 首次激活时会修补已安装的 Claude Code webview。如果改动了该 bundle，它会提示 **Reload Window**——接受该提示，以便打开的面板加载修补后的 bundle。
4. 打开 Claude Code 会话管理面板（会话列表）即可看到这些调整。

要求：

- VS Code `^1.140.0`（`engines.vscode` 的下限），或兼容的 Cursor 构建。扩展宿主必须是一个桌面应用：它需要访问扩展安装目录的文件系统，无法在 `vscode.dev` 中运行。
- Claude Code 原生 UI。终端 CLI、独立桌面应用和 JetBrains 插件不使用此 webview，因此不受影响。
- 已在 VS Code 中安装并启用官方 Claude Code 扩展。其位置通过 Extension API 解析，因此 Remote-SSH、便携安装和自定义扩展目录同样可用。

本扩展跟随面板，而不是工作区：它以全局方式安装，并作用于每个窗口。

## 卸载

先运行 **UI Tweaks: Disable and Restore Everything**，再卸载扩展并重载窗口。该命令
会关闭 `claudeUiTweaks.enabled`，并把本扩展的片段从已修补的 webview 与宿主 bundle
中剪除；若开启过 `workbenchLayout`，还会移除 workbench 样式表块并重算
`product.json` 的校验和。

- **若不还原直接卸载**，官方宿主中的守卫块会在下一个窗口启动时移除全部三段内容，
  界面依然会恢复。
- **侧边栏不会移回原位。** 关闭 `workbenchLayout` 从不移动侧边栏；请在它改过的设置里
  自行放回。
- `claudeUiTweaks.*` 设置会留在 `settings.json` 中，包括 `enabled: false`。
- 诊断文件 `os.tmpdir()/claude-ui-tweaks-host.log` 会保留。
- 不产生其他内容：没有 `.ccbak`、没有插件、没有缓存。

## 隐私

一切都在本地运行。不会上传任何内容，没有遥测，没有分析，也没有任何形式的网络请求。

读取的文件：

- 扩展自身安装目录中的 `media/session-tweaks.js`（它注入的载荷）。
- 已安装官方扩展的 `webview/index.js` 和 `extension.js`，通过 VS Code Extension API 定位（不再扫描目录）。
- `claudeUiTweaks.*` 的 VS Code 配置值。
- 哪些编辑器标签页是 Claude Code 会话——通过公开的标签页 API 读取它们的 webview view type 和标题，用于执行打开的会话标签页上限。标题只会出现在输出通道中。
- `~/.claude/projects/<转义文件夹>/` 下的 transcript 文件，只读，用于把会话标签页归属到其会话并判断是否仍在生成（只解析标题条目；绝不写入）。

写入的文件：

- 同一个 `webview/index.js` 文件。扩展会在文件最末尾追加 `window.__ccStweaksOpts={…};` 以及一个由 `/*cc-session-tweaks-start*/` 和 `/*cc-session-tweaks-end*/` 界定的 IIFE。当功能被禁用或设置发生变化时，它只移除末尾的这一段。
- 官方扩展的 `extension.js`，仅用于 New session 复用：一段由 `/*cc-stw-host-start*/` 和 `/*cc-stw-host-end*/` 界定的语句，插在宿主 panel factory 的开头。移除时只剪掉这一块；文件里其他补丁的文本除插入点外不会被读取或改写。紧随其后还有一个独立顶层语句块 `/*cc-stw-guard*/` … `/*cc-stw-guard-end*/`：每次窗口启动时检查本扩展是否仍被启用；若已被禁用或卸载（VS Code 的 Disable 不会调用扩展的 `deactivate()`），它会移除三段内容——webview、host 与 workbench 样式表——并重算样式表校验和。禁用扩展后界面能在下一个窗口恢复，靠的就是它。
- 你的用户（`global`）设置：当 `claudeUiTweaks.workbenchLayout` 开启时写入 `workbench.sideBar.location` 和当前构建中 secondary 侧边栏的位置键；当你运行 **UI Tweaks: Disable and Restore Everything** 时写入 `claudeUiTweaks.enabled: false`。
- 当 `claudeUiTweaks.workbenchLayout` 开启时，VS Code 安装目录本身：workbench 样式表会增加一段由 `/*cc-flat-secondary-border-start*/` 与 `/*cc-flat-secondary-border-end*/` 界定的样式块，并把 `product.json` 中该样式表的校验和改写为与之匹配的值。首次改动这两个文件之前，会在同目录各留一份 `workbench.desktop.main.css.ccbak` 与 `product.json.ccbak` 备份；只有当文件自上次备份以来又发生变化时才会重写，且从不读回——移除是直接剪掉样式块，再从当前文件重算校验和。
- `os.tmpdir()` 下的两个诊断文件：New session 片段在 `claude-ui-tweaks-host.log` 为每次 New session 形状的打开追加一行（实参形状与它看到的面板标题），让静默失效自己现形；guard 片段在扩展被禁用或卸载期间，每个窗口启动都向 `claude-ui-tweaks-selfheal.log` 追加一行，记录恢复了什么、或者什么都没找到。除上述路径外不写任何其他位置。

它不会创建或读取 Claude Code bundle 的 `.ccbak` 备份——那个文件名属于另一个打补丁的扩展——也不会写入你的工作区或 Claude Code 会话记录。其他诊断信息都进入 VS Code 中的 **Claude UI Tweaks** 输出通道。

## 兼容性

本扩展依赖于官方 Claude Code 扩展中并非公开 API 的细节，因此在设计上对版本很敏感。它只为 VS Code 原生 UI 的 webview bundle 构建。

它依赖以下内容：

- 官方扩展 id `anthropic.claude-code`（通过 `vscode.extensions.getExtension` 解析）及其扩展路径中的 `webview/index.js`。
- webview bundle 在每个页面上暴露 `window.IS_SESSION_LIST_ONLY`——会话列表页面上为 `true`，其他页面为 false。载荷会在它运行的每个页面上打上所承载面板的标记，唯一基于该标记的规则（拆分底色的重映射）只匹配会话列表页面；其他任何页面（包括聊天面板）都不受影响。
- 会话面板的 webview view type `claudeVSCodePanel`，打开的会话标签页上限据此识别会话标签页。标签页 API 会以主进程的 `mainThreadWebview-` 句柄前缀报告它，两种写法都接受。如果该类型发生变化，监视器就看不到会话标签页，上限随之不再生效——不会影响其他任何东西。**UI Tweaks: Check Compatibility** 会打印实际看到的 view type，因此这种变化会自己暴露，而不是静默失效。
- 宿主的 CSS 模块类名**前缀**（哈希后缀每次构建都会变化）：`sessionItem_`、`sessionName_`、`sessionTime_`、`headerRow_`、`sessionsBody_`、`searchRow_`、`searchRowActions_`、`searchRowTail_`、`searchToggleButton_`、`searchInput_`、`statusFilterMenuButton_`、`groupHeader_`、`groupSection_`、`sectionHeader_`、`sectionLabel_`、`sectionToggle_`、`sectionChevron_`、`accountUsageBody_`，以及包住未分组和已归档会话行的 `[data-folder]` 盒子。
- 面板区块标签 `Account & usage` 和 `Session manager`，按可见文本匹配：它们决定固定在底部的 Account & usage 栏的位置，并用于隐藏 Session manager 标题。文案变化时，面板保持原始布局。
- 宿主用于真实状态灯的 `[data-status-dot]` 标记。
- 宿主为尚无会话的对话使用的占位标签页标题 `Claude Code`，New session 靠它识别值得复用的空白标签页。文案变化时，新标签页保持打开。
- 宿主的 panel factory：`async createPanel(` 这个方法（类方法名，压缩不会改名）、它的前两个参数（session id、首条 prompt，通过 `arguments` 读取），以及 `panelComms` 注册表和每个面板的 `title`/`reveal()`。当锚点缺失或出现多次时，宿主补丁会被跳过，New session 保持官方原样。
- 会报告自身折叠状态的分组标题：经典外观下是 `title="Expand …"` / `title="Collapse …"`，较新外观下是 `aria-expanded`。Timeline 模式下会以程序方式点击它们来展开折叠的区块；两者都不报告的标题保持不动。
- 宿主使用的相对时间标签（`Now`、`5m`、`2h`、`3d`、`2mo`、`1y`），用于日期分桶。
- 宿主自带的筛选、仅活跃、搜索和新建分组按钮；工具栏只是镜像点击，而不是替换它们。

当这些发生变化时你会看到：

- 补丁是仅追加且基于标记的，因此即使官方更新重构了会话面板也不会破坏它：选择器只是不再匹配，调整不再生效，面板仍按发布时的样子正常工作。元素被重命名或 bundle 被重构时也是如此。
- 补丁进度会记录到 **Claude UI Tweaks** 输出通道，包括被跳过的每个安装项及原因。
- 在 Claude Code 更新后，请运行 **UI Tweaks: Re-apply After an Official Extension Update**（或重载窗口；激活会自动重新运行）。新版本会安装到新文件夹，下次激活时会被发现。
- 移除操作只是剪除由标记界定的片段——webview 尾部和宿主代码块——因此共同安装的其他补丁工具，尤其是 **Claude Chat Kit**，不受影响：它们的片段及其拥有的 `.ccbak` 从不会被读取、写入或干扰。在 `extension.js` 里双方都只剪除自己的标记，且写回前会重新解析文件，因此谁也不会把对方的代码弄坏。

如果某个官方构建不再被修补，安全的结局是面板保持原样，而不是损坏。

## 开发

本扩展是纯 TypeScript，包含两个 esbuild bundle（`esbuild.js`）：扩展宿主位于 `src/extension.ts` → `dist/extension.js`，注入的 IIFE 位于 `media-src/session-tweaks.ts` → `media/session-tweaks.js`，标记注释作为 esbuild 的 banner/footer 添加。

```sh
npm ci
npm run compile    # 生产构建，两个 bundle
npm run watch      # 改动后重建
npm run typecheck
npm test           # Node 测试套件，不需要 VS Code
npm run package    # vsce package --no-dependencies
node ../../scripts/verify-vsix.mjs   # 清单引用的文件都在包里
```

用 `code --install-extension claude-ui-tweaks-<version>.vsix --force` 安装打包好的 `.vsix` 并重载窗口，或者在 Extension Development Host 中运行（从仓库根目录执行 `code --extensionDevelopmentPath=extensions/claude-ui-tweaks`，或使用 F5 启动配置），然后打开会话管理面板。两种方式都会重写你已安装的 Claude Code 扩展的真实 webview bundle——完成后请使用 **UI Tweaks: Disable and Restore Everything**。

安装、确认以及日后移除本扩展的顺序，见仓库中的[安装与卸载指南](https://github.com/phoebechibi/claude-vscode-toolkit/blob/main/docs/install-and-uninstall.zh-CN.md)。monorepo 根目录有自己的 README 和构建说明。

## 许可证

MIT。参见 [LICENSE](LICENSE)。
