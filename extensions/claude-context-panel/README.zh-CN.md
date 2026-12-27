# Claude Cockpit

**[English](README.md)** | 简体中文

Claude Code 的 VS Code 驾驶舱：看清上下文窗口都花在了哪里、每一轮对话实际消耗了多少成本、哪些子代理与进程正在运行、当前会话加载了哪些内容——并可直接编辑其背后的子代理、技能、MCP 服务器、Hooks、斜杠命令和插件。

*原名 **Claude Context Panel**。扩展 ID、命令 ID 与设置键均未改变，已有安装可继续使用。*

> 这是一个非官方扩展，与 Anthropic 或 Microsoft 不存在隶属关系，也未获得其认可或赞助。

![Context 视图：当前会话的上下文用量、六路拆分、缓存命中率与轮次统计](docs/images/context-panel.png)

## 功能概览

活动栏中有两个入口，都属于 **Claude Cockpit**：

| 视图 | 说明 |
|---|---|
| **Context** | 当前会话的实时上下文窗口用量、轮次统计、上下文来源、记忆文件、子代理、工作流运行和后台任务 |
| **Customize** | 配置编辑器（Subagents / Skills / MCP / Hooks / Commands）、插件编辑器（Plugins / Marketplace）与 Computer Use / Browser Use 设置页的启动器。它们都在各自的编辑器标签页中打开，而不是在侧边栏里，且不会自动打开任何内容。有已安装插件可更新时，Plugins 卡片右上角显示数量角标 |

Context 视图跟随当前激活的 Claude Code 标签页，切换标签页即切换数据。

![Customize 视图：Subagents、Skills、MCP servers、Hooks、Commands、Plugins、Computer Use 与 Browser Use 的启动卡片](docs/images/customize-view.png)

每张卡片会在自己的标签页中打开对应编辑器。例如 Subagents 编辑器会列出用户级与内置子代理及其模型、工具权限和提示词：

![Subagents 编辑器：用户级与内置子代理，含模型、工具权限与开关](docs/images/customize-editor.png)

右侧状态栏会显示今天在当前工作区中的 token 用量；点击即可打开覆盖整台机器的完整 [Token usage 页面](#token-usage)。

### Context 视图

| 区块 | 显示内容 |
|---|---|
| **Context** | 当前上下文大小占模型窗口的比例。进度条即六路拆分按各自颜色堆叠，未填充部分显示为轨道底色；百分比超过 60% 变琥珀色、超过 85% 变红色。实时数值取自最近一次真实请求，不会采用 Claude Code 在回复开始流式输出时写下的占位记录 |
| **Context windows** | 六路拆分，占比从大到小排列——消息部分由 transcript 推导并按实测上下文重新缩放，因此是近似值；系统提示词、系统工具、MCP 工具、技能和元上下文为估算值——每行带自己的颜色标识，外加缓存命中率——缓存读取占整个 prompt 的比例，主会话与子代理合计，与 `/cost` 同样是 token 加权口径（每次请求的均值和主会话/子代理拆分见 tooltip）。**Memory files** 是这份列表中的一行，与各分类行对齐、位于缓存命中率之上，默认收起：本次会话加载过的指令文件（实心点），随后是项目 memory 目录中其余的文件（空心点），每行显示文件大小（写入时间见 tooltip）；徽标显示「已加载 / 总数」，点击行打开文件，右键行可打开、在系统文件管理器中显示（macOS 为 Reveal in Finder）或删除——删除需经过一次确认，文件会移入废纸篓——项目完全没有 memory 时该行不出现 |
| **Turn stats** | Latest Rate 与 Recent (10)——由自带 thinking 计时的请求实测出的「此刻出词速度」——另有全会话解码速率估计、整轮速率、耗时、模型时间、工具时间、*你的*时间、空闲时间、输入/输出 token、缓存命中率、成本和请求数。折叠时徽标显示 Latest Rate，展开后徽标隐藏，由带 tooltip 的 Latest Rate 行呈现同一数字 |
| **Context sources** | 本次会话可用的技能（包括已启用插件贡献的技能）：按「启用 / 发现」计数，口径与 Skills 编辑器一致——frontmatter 里写了 `disable-model-invocation` 的技能仍然算启用，因为它可以用斜杠命令运行；tooltip 里另行给出「模型实际可见」的窄口径数字，并列出被排除的技能名。来自用户/项目配置和已启用插件的 MCP 服务器显示「可调用 / 已定义」的分数，因此被本项目关闭或仍待 `.mcp.json` 批准的服务器会以差额体现，而不是悄悄从计数里消失；插件显示「已启用 / 已安装」。每一行的 tooltip 还会列出本次会话**实际使用**了该来源下的哪些项，并给出这些使用占用的上下文大小：技能注入的正文、MCP 调用的输入与结果；transcript 没有记录大小时回退为调用次数 |
| **Subagents** | 每个 Task 子代理一行，从其自身的 transcript 增量读取：层级、实时计时器、请求数、token、成本和上下文。上下文和实际耗时按子代理分别统计；token、成本、请求数和缓存则是真实总计。点击行会在编辑器中打开该子代理的实时 transcript 视图：面板每秒轮询一次文件，你停在底部时自动跟随（否则显示「N new messages」胶囊），工具调用渲染为卡片并把配对结果折叠在内，thinking 折叠为一行预览，Edit/Write 带 +N −M 徽标和着色的统一 diff 视图，点击工具给出的路径可直接在工作区打开该文件，助手回复按 markdown 渲染并带代码高亮——排版、代码块样式、20 行折叠行为、语言集和主题配色与 chat-kit 扩展的 Chat Polish 完全一致 |
| **Workflow** | 一次 `Workflow(...)` 运行以三级树呈现（运行 → 阶段 → 子代理），状态取自 artifact journal；点击某个子代理会在编辑器中打开其完整 transcript |
| **Background** | 通过 `run_in_background` 启动的 shell 进程（包括因工具超时被自动转到后台的进程），从 transcript 重建，在 macOS/Linux 上提供尽力而为的停止按钮。Workflow 和 Background 在为空时都会隐藏 |

轮次统计的拆分刻意保持互斥：模型时间是一次 API 请求的耗时，工具时间是执行，你的时间是轮次之间的停顿，空闲时间是剩余部分；四行相加等于 Elapsed，长会话的大部分时间不会再失去归属。每次请求都会先重读整个 prompt 再出词，所以「输出 token ÷ 请求时间」把提示词处理也算进去，会随上下文增长而下滑；各速率行改为报告出词速度——取自自带 thinking 计时的请求，会话级数字则取「请求耗时对输出 token」回归的斜率。Latest Rate 跟着变慢立刻变化，Recent (10) 把它稳住，端到端数值留在 tooltip 里。Token 是会话的消耗量，不是上下文大小。完整方法（包括哪些数字是精确的、哪些是重建的）见 [measurement.md](docs/measurement.md)。

只有本身具有明确好→坏方向的指标才会着色（上下文用量、缓存命中率），配色使用 VS Code 主题的图表色板，因此能适配浅色/深色以及任何已安装主题。耗时、token 总量、成本和请求数保持中性色；缺省的值会显示为破折号，而不是一个笃定的 `0`。

### Token usage

状态栏会显示**当前工作区今日**的用量简讯：token 总量，以及有价格时的预估成本。悬停提示会显示项目名，并给出输入/输出/缓存拆分、请求数、会话数、模型数和缓存命中率。点击状态栏项（或在命令面板运行 `Claude Cockpit: Open Token Usage` (`claudeContextPanel.openTokenUsage`)）会打开一个覆盖整台机器的编辑器页面：

![Token Usage 页面：历史总量与 Today 卡片，含成本估算与缓存命中率拆分](docs/images/token-usage.png)

| 区块 | 显示内容 |
|---|---|
| **Today** | 今日 token 按输入、输出、缓存写入和缓存读取拆分，并显示成本、请求数、会话数、模型数、缓存命中率和工具调用次数 |
| **Daily tokens** | 最近 90 天，每天一列、按模型堆叠；可切换 **Total** / **Fresh**（Fresh 不含缓存读取），悬停查看当天拆分，点击固定详情卡片 |
| **Token activity** | 12 个月热力图，支持 **Daily**、**Weekly**、**Cumulative** 三种模式：按天着色、每周一根柱、或显示截至该周的累计量 |
| **Models** | 各模型的历史总 token、占比和预估成本；最大的四个模型各有颜色，其余合并为 **Other** |
| **Most used plugins & skills** | 按调用次数排序的已安装技能和 MCP 服务器 |

页面读取 `~/.claude/projects` 下的全部 transcript（包括子代理 transcript），因此统计覆盖整台机器，而不是当前工作区。首次扫描会读取完整历史（历史很多时需要几秒）；之后的扫描只重新打开大小或 mtime 发生变化的 transcript，并复用扩展全局存储中的缓存。成本与面板使用同一张价格表估算；没有价格的模型显示为 `—`，而不是编造一个数字。不会上传任何内容。

### 显示哪个会话

优先级依次为：当前激活的标签页、官方侧边栏的选中项，然后是当前工作区中活动最频繁的实时会话——`claude -p`、SDK 调用等无头运行会被跳过，因为它们背后没有标签页。用标题栏的列表按钮（*Select Session Manually*）可固定某个会话；固定期间切换标签页不会改变面板内容，选择器中提供“Follow active tab again”选项。两个都叫“Claude Code”的标签页靠各自持久化的 `state.sessionID` 区分，而不是只看标题。如果多个标签页仍然无法判定，面板会提示并请你手动选择一个。切换到空白的“New session”标签页时，面板会立即清空并显示新会话状态——绝不会保留上一个会话的内容。当 VS Code 为同一文件夹保留了一份废弃的存储目录时（复制配置或文件夹改指向），面板读取最近写入的那一份。标题使用 CLI 自己生成的会话标题——与官方标签页显示的是同一个；实时记录里的 slug（`<project>-<2 hex>`）不会被当作名称显示。详情见 [session-detection.md](docs/session-detection.md)。

### 性能

transcript 采用增量解析：每次刷新只读取自上次以来追加的字节，并将其折叠进运行中的状态，因此没有新字节的刷新耗时在亚毫秒级。子代理 transcript 每个文件使用一个增量游标。webview 在没有任何可见变化时跳过重绘，鼠标悬停在面板上时会延后一次重绘。刷新同时是事件驱动的——标签页切换和 transcript 写入都会立即触发更新——因此轮询间隔只是兜底手段。刷新进行中到达的标签页切换会被排队，并在该轮结束后立即重绘，而不是被丢弃、等到下一次轮询。

### 编辑器

Subagents、skills、MCP 服务器、Hooks 和斜杠命令是**一个编辑器带五个标签页**，共用一个作用域选择器；插件则是**另一个独立的编辑器，带两个标签页**，因为它们来自已安装记录加市场目录，而不是手写的配置文件。两个编辑器读写的文件与 Claude Code 完全一致，沿用 Claude Code 的 User / Project / Local 层级模型。插件编辑器的 Plugins 标签页带层级选择器（开关写入哪一层级的 `enabledPlugins`）；Marketplace 标签页锁定在用户层，因此从市场拉取的插件在每个项目中都可用。Project / Local 层级安装的插件只在所属项目中可见。，因此这里做的任何修改都会在下一个会话中被 CLI 读取。启用/停用子代理会重命名文件（`foo.md` ⇄ `foo.md.disabled`）；技能使用 `skillOverrides`；MCP 服务器覆盖 stdio、http、sse 和 ws，并遵循 `.mcp.json` 的批准列表。卡片会统计服务器配置了环境变量、请求头和 **工具** 的数量；工具数量的 chip 本身可点击，内嵌的圆形感叹号会弹出一个小列表，按行显示具体工具名。这份列表来自 Claude Code 最近一次会话 transcript 中记录的工具定义，因为 MCP 工具是连接后通过协议发现的，并不写在服务器配置文件里。属于其他层级的行在 Project / Local 视图中仍然可以编辑：编辑表单的 Scope 固定为文件所在的层级，保存或删除都写回那一层，而不是当前视图所在的存储。MCP 有两种开关。Project 和 Local 层级上的行按项目切换——写入本项目在 `~/.claude.json` 里的 `disabledMcpServers`（与 `/mcp disable` 写的是同一个键），当其他项目仍停用某服务器时卡片会显示*off in N projects*（在 N 个项目中关闭）。User 层级上用户自己的那一行的开关是**全局**的：关闭时把定义从 `mcpServers` 挪到 `~/.claude.json` 里 Claude Code 不读取的 `mcpServersOff` 键，于是所有项目都不再加载它，同时什么都没有删除——环境变量、请求头和 OAuth 配置都保留，重新打开时原样恢复。若某个项目仍需要该服务器，可以在它自己的 Project 或 Local 视图里打开：面板会把停放的定义复制进该项目的私有记录（即 `claude mcp add -s local` 写的那条），于是它只在这个项目运行，卡片显示*on in this project only*（仅本项目开启）或*off everywhere*（处处关闭，并列出已单独开启的项目）。这些按项目的记录写在 Claude Code 自己读取的键下——仓库的 git 根目录，worktree 则是主检出的根目录——因此在仓库子目录或 worktree 里打开的项目，开关行为与在仓库根部打开时一致。Claude Code 可以通过 OAuth 认证的远程 MCP 服务器，其卡片上会出现 **Auth** 按钮；CLI 已有凭证时变为 **Clear auth**。两者都会在后台终端运行 CLI（`claude mcp login/logout <server>`），随后执行 `claude mcp get`，浏览器流程不会抢焦点；按钮会显示加载态，并在一次流程完成前拒绝第二次操作。插件服务器使用带命名空间的名字（`plugin:<plugin>:<server>`）；面板只读取 CLI 的 `mcp-needs-auth-cache.json`，不保存凭证。Hooks 标签页写入 `settings.json` 的 `hooks` 对象，支持 command、HTTP、MCP tool、prompt 和 subagent 五种处理器；Commands 标签页写入 `commands/` 下的普通 `.md` 文件，支持命名空间（`frontend/component.md` → `/frontend:component`）。这两个标签页也会只读列出已启用插件提供的内容——命令和 Hooks 都按插件分组——因为插件更新会替换这些文件。插件编辑器直接从扩展运行 `claude plugin` CLI 并读取其 `--json` 结果，来安装、更新、卸载插件和添加或移除市场，而不是重新实现拉取逻辑或依赖后台终端；失败时会把 CLI 自己的消息和 failure code 报告回面板，进程退出后所有按钮都会解锁。已安装插件的卡片和明细页都有 **Uninstall**，会先确认一次（写明安装路径与层级），再从它安装时的层级移除。安装目录已丢失的注册表记录仍会列出并带一个 `files missing` 胶囊，以便卸载或重新安装修复。当市场提供比已安装版本更新的版本时，卡片会在当前版本旁显示该版本，并出现 **Update** 按钮——点击后会重新检查市场、确认版本变化，再在插件安装的层级运行 `claude plugin update`。只有双方都是版本号格式时才会比较，因此以提交 sha 安装的插件不会出现误报的按钮。通过市场命令源（command source）安装的插件会先在确认弹窗中显示命令及其哈希，只有你批准后才通过 CLI 的 `--accept-command` 接受。在市场分组上点击 **Remove** 会运行 CLI 的跨作用域移除，这也会同时卸载从该市场安装的插件，并删除它们保存的选项、密钥和数据。点击任意插件会打开明细页，按 Subagents、Skills、MCP servers、Commands、Hooks 分组展示它包含的组件。声明了 `userConfig` 的已安装插件还会在底部多出一块 Configuration，可在其中修改配置并保存到用户级 settings（Claude Code 只从这一层读取插件选项）。

**Computer Use** 页是 [agent-desktop](https://github.com/vercel-labs/agent-desktop) 的设置界面——它让代理在后台操作桌面应用，默认无头运行，不移动指针、不抢焦点。它以**技能 + CLI** 的方式接入，不写 MCP 服务器，因此它的 57 条命令不会预先占用上下文，只有技能引导代理去执行时才被调用。页面上的每一项都来自工具本身：二进制路径与版本、`status` 报告的辅助功能/屏幕录制/自动化三项状态（并说明 macOS 把这些授权给**启动 CLI 的应用**，也就是这里的 VS Code，而不是某个辅助进程），以及磁盘上的技能与 Claude Code 实际遵守的覆盖项。点击 `Grant` 或 `Unknown` 胶囊会运行 CLI 自带的 `permissions --guide`：它在「系统设置」上方浮出一个引导面板，指出要添加哪个应用，并自动走到下一个缺失项；Automation（Apple Events）是首次驱动某个应用时才按应用逐对询问，因此只有在 macOS 真的拒绝过时才会出现一行，而不是多出一个看起来像开关的胶囊。**Check** 会向 npm 查询最新版本（有新版时变为 **Update**，把升级交给终端执行）；查询时先看 `~/.local/bin`，再看 nvm 按版本划分的目录（新版本优先），**Install** / **Update** 运行 `npm install -g --prefix "$HOME/.local" agent-desktop` 和 `npm install -g --prefix "$HOME/.local" agent-desktop@latest`，因此升级或删除 nvm 的某个 Node 版本不会把 CLI 一起带走；安装 CLI 与技能、更新都会先确认，不会静默下载或授予权限。`agent-desktop` 技能会在 Skills 标签页里以只读的 **Computer Use** 分组出现，不带第二个开关。

**Browser Use** 页是同样形状的界面，对象是 [agent-browser](https://github.com/vercel-labs/agent-browser)——Vercel Labs 出品（Apache-2.0）的原生 CLI，让代理一次一条命令地驱动浏览器：返回可访问性快照与 `@e1` 引用。它报告 `agent-browser` CLI（路径与版本）、`agent-browser doctor` 报告它将要驱动的浏览器（自己 `install` 下载的 Chrome for Testing，或它找到的系统 Chrome）、以及它自己的 `session list` 列出的活动会话。这里没有桌面应用：**Install** 运行 `npm install -g --prefix "$HOME/.local" agent-browser`，**Update** 使用同样的前缀安装 `agent-browser@latest`，**Download** 运行 `agent-browser install`（使用页面解析到的 CLI 绝对路径）；查找 CLI 时先看 `~/.local/bin`，再看 nvm 按版本划分的目录，因此升级 nvm 的 Node 不会让二进制消失。开关写入的是 Claude Code 自己的 `skillOverrides`，而不是去动技能文件：那个目录与机器上所有其他 agent 共享，且 skills.sh 安装器会重建它，删掉它既会让影响范围超出 Claude Code，也会在下一次安装时被还原。当 skills 目录是共享的时候，开关的说明文字会明确写出；**Check** 会向 npm 查询最新版本，**Update** 执行安装，**Install skill** 把 skills.sh 安装器交给终端运行；不会静默下载任何内容。它的技能会在 Skills 标签页里以一个只读的 **Browser Use** 分组出现，不带开关。它没有 MCP 服务器、也没有系统权限可报告，页面通过不显示来如实表达这一点，而不是编造第二个开关。

| 入口 | 命令 |
|---|---|
| Customize（活动栏） | 启动器：Subagents / Skills / MCP / Hooks / Commands 打开配置编辑器；Plugins 打开插件编辑器；Computer Use 与 Browser Use 打开各自的设置页 |
| 仅命令面板 | `Claude Cockpit: Edit Subagents` (`claudeContextPanel.editAgents`) |
| 仅命令面板 | `Claude Cockpit: Edit Skills` (`claudeContextPanel.editSkills`) |
| 仅命令面板 | `Claude Cockpit: Edit MCP Servers` (`claudeContextPanel.editMcp`) |
| 仅命令面板 | `Claude Cockpit: Edit Hooks` (`claudeContextPanel.editHooks`) |
| 仅命令面板 | `Claude Cockpit: Edit Commands` (`claudeContextPanel.editCommands`) |
| 仅命令面板 | `Claude Cockpit: Edit Plugins` (`claudeContextPanel.editPlugins`) |
| 仅命令面板 | `Claude Cockpit: Open Token Usage`（`claudeContextPanel.openTokenUsage`） |
| 视图标题栏 | **Refresh**（`claudeContextPanel.refresh`） |
| 视图标题栏 | **Select Session Manually**（`claudeContextPanel.pickSession`） |

编辑器细节——作用域、frontmatter、工具选择器、插件状态和 webview 握手流程——见 [configuration.md](docs/configuration.md)。定价及模型费率的来源见 [pricing.md](docs/pricing.md)；会话解析见 [session-detection.md](docs/session-detection.md)；已知限制见 [limitations.md](docs/limitations.md)。

## 安装与要求

从打包好的 VSIX 安装：从
[GitHub Releases](https://github.com/phoebechibi/claude-vscode-toolkit/releases)
下载后使用 **Extensions: Install from VSIX…**，或：

```bash
code --install-extension claude-context-panel-<版本>.vsix
```

在 Marketplace 或 Open VSX 上架后，`code --install-extension phoebechibi.claude-context-panel` 效果相同。

从源码安装：

```bash
git clone https://github.com/phoebechibi/claude-vscode-toolkit.git
cd claude-vscode-toolkit/extensions/claude-context-panel
npm ci
npm run compile        # 或：npm run watch
npm run package        # 生成 claude-context-panel-<version>.vsix
```

然后用 `code --install-extension <file>.vsix --force` 安装生成的 `.vsix`（或使用下方 app bundle 内的 `code`），并重载窗口。完整流程——包括卸载顺序与残留项——见仓库中的[安装与卸载指南](https://github.com/phoebechibi/claude-vscode-toolkit/blob/main/docs/install-and-uninstall.zh-CN.md)。

如果 `code` 不在 PATH 中：

```bash
"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
  --install-extension <file>.vsix --force
```

也可以在 VS Code 中打开扩展目录并按 `F5` 启动 Extension Development Host——足以查看视图，但扩展只有在读取你已安装的 transcript 与设置时才会做真正的工作。面板会以 **Claude Cockpit** 出现在活动栏中。

要求：

- VS Code 1.140 或更高版本（`engines.vscode` 为 `^1.140.0`）。
- 同一台机器上使用过 Claude Code。面板读取 CLI 在 `~/.claude` 下写入的 transcript 和配置；它不会启动会话，也不会调用 API。部分功能还会读取 `~/.claude.json`。
- 不需要账号、token 或凭证。扩展永远不会碰你的凭证。
- 官方 `anthropic.claude-code` 扩展是**可选的**，仅在“跟随当前激活标签页”功能中需要（见兼容性）。

transcript 必须已存在：至少要启动过一个 Claude Code 会话，才可能看到数据。如果面板看起来卡住了，请查看 视图 → 输出 → **Claude Cockpit**，然后依次执行 *Select Session Manually* → *Follow active tab again*。

## 默认关闭或需要条件才出现的功能

核心视图无需任何开关即可使用，但下面这些功能只在条件满足时出现或生效：

| 功能 | 出现或生效的条件 |
| --- | --- |
| **Token Usage 页面** | 始终可打开，但要有至少一份 transcript 才有数据。从状态栏项或 `Claude Cockpit: Open Token Usage` 打开。 |
| **跟随当前激活标签页** | 需要官方 `anthropic.claude-code` 扩展，且运行中的 VS Code 暴露 `node:sqlite`。缺任意一个，面板回退到实时会话与手动选择，其他功能不受影响。 |
| **Memory files 行** | 项目没有 memory 时不显示；即使存在，也默认收起。 |
| **Workflow 与 Background 区块** | 为空时隐藏。Background 只列出用 `run_in_background` 启动的进程，其 **Stop** 按钮仅 macOS/Linux 可用。 |
| **估算的分类拆分** | 默认显示；`claudeContextPanel.showEstimates: false` 会隐藏六路拆分，只保留实测总量。 |
| **模型价格与成本** | 成本需要该模型有价格。内置表覆盖常见模型；`pricingFile` 可补充自定义价格，`pricingFetch: false` 会完全关闭价格表下载（此时未知模型显示 `—`）。 |
| **远程插件市场** | Marketplace 标签页只在你打开或刷新时请求目录；在此之前浏览是离线的。 |
| **Computer Use / Browser Use 页面** | 各自显示它所管理的工具（`agent-desktop`、`agent-browser`），CLI 不存在时提供 **Install**。未确认前不会下载任何内容。它们的 Skills 条目以只读方式出现，不带开关。 |
| **插件更新徽标** | 仅当已安装插件在你已拉取的某个市场里有新版本时出现。 |
| **会话轨迹 / 子代理 transcript** | 从某一行在编辑器标签页中打开；它们不是侧栏视图，也不会自动打开。 |

## 卸载

直接卸载扩展即可：它不修补任何文件，也不运行辅助进程。会保留的内容：

- `settings.json` 中的 `claudeContextPanel.*` 设置；VS Code 会保留已卸载扩展的设置。
- 它自己的价格列表与 token 用量缓存，位于 VS Code 的全局存储
  （Linux 为 `~/.config/Code/User/globalStorage/phoebechibi.claude-context-panel`，
  macOS 为 `~/Library/Application Support/Code/User/globalStorage/…`）。想要清除就
  删除该目录；下次安装时会重新生成。
- 你通过其编辑器改过的任何文件（子代理、技能、MCP、Hooks、命令、插件）——那是你的
  配置，不属于扩展。

## 设置

所有设置都位于 `claudeContextPanel` 下。完整表格（说明文字相同）见
[docs/configuration.md](docs/configuration.md#settings)。

| 设置 | 默认值 | 作用 |
| --- | --- | --- |
| `claudeContextPanel.refreshIntervalBusy` | `1` | 会话忙碌时的刷新间隔（秒）。 |
| `claudeContextPanel.refreshIntervalIdle` | `5` | 空闲时的刷新间隔（秒）。 |
| `claudeContextPanel.claudeHome` | `~/.claude` | 要读取的 Claude 配置目录。 |
| `claudeContextPanel.showEstimates` | `true` | 在 Context 视图中显示估算的分类拆分。 |
| `claudeContextPanel.pricingFile` | `~/.claude/context-panel-pricing.json` | 第三方价格（USD / MTok），按模型 id 索引。 |
| `claudeContextPanel.pricingFetch` | `true` | 拉取公开的模型价格表并缓存到磁盘（每个刷新周期一次 HTTPS 请求）。 |
| `claudeContextPanel.pricingUrl` | `https://openrouter.ai/api/v1/models` | `pricingFetch` 使用的接口地址。 |
| `claudeContextPanel.pricingRefreshHours` | `24` | 拉取到的价格表保持有效的时长。 |

## 隐私

所有内容都从本地文件读取。扩展会读取：

- `~/.claude/projects` 下完整的 Claude Code transcript（主会话、子代理 transcript 和工作流日志），以及 `~/.claude/sessions/*.json`、`~/.claude/tasks`、`~/.claude/plans` 和项目记忆目录；
- `~/.claude.json`、`~/.claude/mcp-needs-auth-cache.json`（哪些 MCP 服务器在等待登录；只有名字和时间戳），以及子代理、技能、MCP、Hooks、命令和插件配置文件——包括 `~/.claude/settings.json`、`.claude/settings.json`、`.claude/settings.local.json`、`.mcp.json`、`~/.claude/agents`、`~/.claude/skills`、`~/.claude/commands`、`.claude/commands`、`~/.claude/plugins/installed_plugins.json` 和 `~/.claude/plugins/known_marketplaces.json`；
- 每个 VS Code `workspaceStorage` 的 `state.vscdb`——每个数据库都以只读方式就地打开且从不修改；编辑器短暂的写入锁会通过重试来容忍——用于建立标签页到会话的映射。

只有在你使用编辑器时才会写入配置：即上面列出的子代理、技能、MCP、Hooks、命令和插件文件，包括删除某个子代理、技能或命令文件，以及移除某个 hook 处理器。除此之外，只会写入它自己缓存的模型价格列表和 token 用量缓存，存放在扩展的全局存储中。用量视图与 Token usage 页面都是只读的。

对外网络请求仅限以下三类，且均不发送任何会话数据、代码或凭证：

- **模型价格**（默认 `openrouter.ai`）：在 `claudeContextPanel.pricingFetch` 开启时，每个刷新周期发起一次 HTTPS GET 获取公开价格表，可随时关闭。
- **插件市场目录**（`api.github.com` 与 `raw.githubusercontent.com`）：仅在你在 Plugins 编辑器中浏览或刷新远程市场目录时发起（通过 `https-proxy-agent` 遵循系统代理）。
- **配套工具版本检查**（`registry.npmjs.org`）：仅在你打开 Computer Use / Browser Use 编辑器时查询 `agent-desktop` / `agent-browser` 最新版本号。

除此之外没有任何数据离开本机（在 Plugins 编辑器中执行操作会让被调用的 Claude Code CLI 发起该 CLI 自己的市场与插件下载请求）。

## 兼容性

“跟随当前激活标签页”需要官方 `anthropic.claude-code` 扩展，并且 VS Code 的 Node 构建需暴露 `node:sqlite`。缺少这些条件时，面板会回退到实时会话和手动选择会话，其他视图不受影响。

面板依赖于私有且未公开的磁盘格式，这些格式可能随 Claude Code 和 VS Code 版本变化：`~/.claude/projects` 下的 transcript JSONL schema、`sessions`、`tasks` 和 `plans` 的目录结构、上面提到的配置文件与插件注册表，以及 VS Code 的 `workspaceStorage` `state.vscdb` 和持久化的 webview 标签页状态（`state.sessionID`、官方扩展的 `panelTabSessions`，以及 `memento/webviewView.claudeVSCodeSidebarSecondary` 的选中项）。格式发生变化时，面板会报告解析错误或直接略去受影响的数字，而不是编造一个数值；无法识别的模型窗口会回退到 200K 并说明窗口是假设的，没有定价的模型会显示为 `?` 而不是估算。

`node:sqlite` 仅用于标签页到会话的映射，并有文档化的回退方案。如果运行中的 VS Code 没有暴露它，标签页跟随功能不可用，但其他视图仍可正常工作。

## 开发

```bash
npm ci
npm run watch      # rebuild on change
npm run compile    # production build
npm run typecheck
npm run package    # vsce package --no-dependencies
node ../../scripts/verify-vsix.mjs
```

按 `F5` 启动 Extension Development Host。源码结构、webview 脚本加载顺序和 `node:sqlite` 相关说明见 [development.md](docs/development.md)。

## 许可证

MIT。见 [LICENSE](LICENSE)。内联第三方库的许可证文本见 [media/third-party-licenses.txt](media/third-party-licenses.txt)。
