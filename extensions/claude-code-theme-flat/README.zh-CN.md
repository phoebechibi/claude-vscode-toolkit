# Claude Code Theme - Flat

**[English](README.md)** | 简体中文

两款受 Claude Code 启发的扁平配色主题，另含在激活时自动运行的工作台 CSS 修复：它会重写 `product.json` 的校验和条目，并创建一次性 `.ccbak` 备份。

本扩展为非官方扩展，与 Anthropic 或 Microsoft 无隶属关系，亦未获其背书或赞助。

Claude 是 Anthropic 的产品。本扩展是独立项目；名称仅用于说明主题所模仿的对象。

![Claude Code Midnight Flat 深色主题效果](https://raw.githubusercontent.com/phoebechibi/claude-vscode-toolkit/main/extensions/claude-code-theme-flat/docs/images/theme-dark.png)
![Claude Code Mono Light Flat 浅色主题效果](https://raw.githubusercontent.com/phoebechibi/claude-vscode-toolkit/main/extensions/claude-code-theme-flat/docs/images/theme-light.png)

## 功能

两个复刻主题（母版均来自 `ashwingopalsamy.claude-code-theme`）：

- **Claude Code Midnight Flat**（深色，母版 `Claude Code Midnight`）→ `workbench.preferredDarkColorTheme`
- **Claude Code Mono Light Flat**（浅色，母版 `Claude Code Mono Light`）→ `workbench.preferredLightColorTheme`

开了 `window.autoDetectColorScheme` 后由系统明暗自动切换。

> 环境：VS Code 1.142 的圆角浮岛（floating-panels，非 compact）布局。`workbench.activityBar.compact` 只影响活动栏宽度，不等于 compact 贴边模式。

### 配色（实测值）

| 区域 | 深色 | 浅色 |
|---|---|---|
| 外壳 chrome（侧栏/面板/状态栏/活动栏） | `#0A0A09` | `#F8F6F4` |
| 中间编辑区（editor/terminal/gutter/minimap/tab 条） | `#151515` | `#FEFCFA` |
| primary 面板 | 与原版同（`#0A0A09`） | 与原版同（`#F8F6F4`） |
| secondary 面板 | `#0A0A09`（锁 panel 底色） | `#F8F6F4`（锁 panel 底色） |
| 橙色强调 `focusBorder` | `#D97757` | `#CC785C` |

中间区边框（核心补丁作用域，仅作用于 `.part.editor`）：深色 **#0F0F0E**（内凹暗缝）、浅色 **#F0EDE8**（浅接缝）。primary / secondary 浮岛描边保持原色。

### 与原版的区别

**边框 / 分隔线**

- **隐藏（透明）**：`sideBarSectionHeader.border`、`panelSection*.border`、`editorIndentGuide.*`、`tree.indentGuidesStroke`、`tree.tableColumnsBorder`、`panel.border`（legacy，扩展 webview 常借它做细分隔）、`secondarySideBar.border`。
- **刻意保留的功能线**：`tab.lastPinnedBorder`（固定标签）、`editorStickyScroll`/`terminalStickyScroll`（钉顶作用域）、`menu.separatorBackground`（菜单分组）、`editorGroup.border`（分屏）、`terminal.border`、overview-ruler、`modernPanel.border`（底部面板接缝）。
- **secondary**：浮岛描边透明 + 背景锁 panel 底色（核心补丁）。
- **primary**：保持原版描边与圆角；通过核心补丁与 explore 图标轨**拆开**为独立圆角卡片（8px 间距、恢复右侧圆角、自画右边沿），图标轨去边并圆角化。

**表面色**

- **status bar** → 外壳色（深 `#0A0A09` / 浅 `#F8F6F4`）。
- **中间编辑区** → 深 `#151515` / 浅 `#FEFCFA`（含 editor、terminal、gutter、minimap、sticky scroll、breadcrumb、tab 条与各 tab 背景）；深色保留了 14 个压在橙/亮底上的深色文字为纯黑，浅色保留了 14 个同类浅色文字为 `#FAF9F5`。
- **浅色暖度**：原 chrome 底 `#F0EEE6` → 更冷的 `#F8F6F4`；中间区 `#FEFCFA`（暖偏移 R−B=+4，与外壳一致）。

### 工作台 CSS 自动注入

浮岛布局里 primary 与 secondary 共用 `surface.background` / `surface.border`，没有「只给一侧」的 token；且 secondary 的 Claude Code 面板是扩展 **webview（独立 iframe）**，宿主 CSS 变量穿不进去。因此非对称那几笔由 `core-patch/patch.mjs` 注入完成，当前注入块做四件事：

1. `.part.auxiliarybar`（secondary）浮岛描边变量置透明；壳与标题条背景锁 `panel.background`。
2. primary 面板与 explore 图标轨拆分（间距 + 圆角 + 自画右边沿；图标轨去边），并给 `.pane-body` 右缩 3px——扩展 webview 是锚定其上的覆盖层、会盖住卡片右边框，需从盒模型让出。
3. compact 布局下给底部面板顶沿补 `modernPanel.border` 接缝（该顶沿默认被强制透明）。
4. 给 `.part.editor` 单独指定暗/浅描边（它与侧栏共用 stroke 变量，主题 token 无法只改中间）。

注入后会重算 `product.json` 校验和（sha256/base64 去填充），避免「安装已损坏」提示。注入内容单一来源：`resources/inject.css`，脚本与扩展自动修复共用同一份。

### 启动时自动修复

VS Code 官方更新会覆盖 `workbench.desktop.main.css`，注入随之丢失（1.143.1 升级时实际发生过）。因此扩展现在带激活逻辑：

- 启动后 2 秒自检核心 CSS：缺注入块且浮岛锚点存在 → 自动重新注入并更新校验和；
- 已有注入块但校验和不匹配 → 只修正校验和；
- 锚点不存在（VS Code 结构大改）或目录不可写 → 跳过并写日志，不会盲改；
- 修复后状态栏提示「重启后生效」——核心 CSS 在进程启动时已载入，**必须完整重启**才看得到效果。

命令面板：

- `Claude Code Flat: Check and Repair Workbench Styles`（手动触发，输出结果提示）
- `Claude Code Flat: Show Log`

> 安全护栏：只在锚点齐全时写入；首次应用才创建 `.ccbak` 备份；任何异常都只记日志、不抛错，不影响 VS Code 启动。

### 手动操作

```bash
cd $REPO/extensions/claude-code-theme-flat/core-patch
node patch.mjs            # 应用（幂等）
node patch.mjs --check    # 查看状态
node patch.mjs --restore  # 还原（依据注入标记，跨版本安全）
```

- 备份：`workbench.desktop.main.css.ccbak`、`product.json.ccbak`（首次应用时生成）。
- 非默认安装路径用 `VSCODE_APP` 指定到 `.../Visual Studio Code.app/Contents/Resources/app`。
- **改核心 CSS 必须 Cmd+Q 完全退出再打开**（Reload Window 不够）；只改主题 JSON 则 Reload 即可。

### 详细说明

构建补丁时的完整实验记录与选择器陷阱保留在下方。

**探索记录（避坑）**

**① primary 侧栏独立背景色：已放弃并还原。** 目标给 primary（Explorer 区 + 图标轨）独立表面色，最终放弃：

- primary / secondary 共用 `surface.background`、`sideBar.background`，没有单侧 token；
- secondary 是扩展注册的 `type: "webview"` 视图（id `claudeVSCodeSidebarSecondary`），跑在**独立 iframe**，宿主重定义 `--vscode-sideBar-background` 穿不进去；iframe 内变量直接取主题 token → 改主题会把 secondary 一起染色（变白）且救不回来；
- 与 primary 侧栏里的原生 TreeView 扩展（`claude-context-panel`）出现兼容问题；选择器依赖多层 DOM、升级易失效。

**② 扩展 webview 会盖住卡片描边。** 现象：点击面板、内容加载前边框正常，加载完消失。原因是它是**原生合成层 / 覆盖层**，DOM 的 `::after` 覆盖线（即使 `z-index`）与祖先 `overflow:hidden` 都压不住。有效办法是从**盒模型**让位：给它锚定的 `.pane-body` 加 `margin-right:3px`（1px 不够，覆盖层相对锚点外扩约 2px）。

**③ 选择器别写错空格。** `vs-dark` / `vs` 与 `.monaco-workbench` 在**同一元素**（自带 CSS 有 `.monaco-workbench.vs-dark`），必须写 `.vs-dark.monaco-workbench`，写成 `.vs-dark .monaco-workbench`（后代）会完全不匹配。

**④ 排查手法。** 用截图逐像素取色判断边界归属最快；对不确定由哪个 token 绘制的线，可把候选 token 临时设为 `#FF0000` 探针，Reload 后看哪里变红即可定位（记得还原）。

## 安装与要求

- VS Code **1.94.0 或更高版本**（由 `engines` 声明）。配色主题是普通 color-theme JSON，任何支持该格式的 VS Code 版本均可使用。布局注入面向 VS Code 1.142+ 提供的浮岛（floating-panels）工作台；在其他布局下会自行跳过，仅应用主题。
- 主题无需构建步骤、无运行时依赖，也不要求安装 Claude Code。secondary 侧栏样式假定 Claude Code 扩展的侧栏 webview 存在。
- 从 Marketplace 的 `phoebechibi.claude-code-theme-flat` 条目安装，或用 `code --install-extension <file>.vsix` 安装 VSIX。
- 通过 **首选项：颜色主题**（Preferences: Color Theme）选择主题，或将 `workbench.colorTheme` 设为 `Claude Code Midnight Flat` / `Claude Code Mono Light Flat`。
- 注入需要 VS Code 应用目录可写。若目录不可写，主题仍然可用，仅跳过注入。

## 隐私

本扩展完全在本地运行。不发起网络请求、不包含遥测，也不上传任何内容。

它读取的文件：

- `<appRoot>/out/vs/workbench/workbench.desktop.main.css`
- `<appRoot>/product.json`
- 其自带的 `resources/inject.css`

激活时应用或修复注入会写入的文件：

- `<appRoot>/out/vs/workbench/workbench.desktop.main.css`（追加带标记的 CSS 块；还原时删除）
- `<appRoot>/product.json`（该 CSS 文件的校验和条目）
- `workbench.desktop.main.css.ccbak` 与 `product.json.ccbak`（一次性备份，若原文件旁尚不存在则创建）

`<appRoot>` 是 `vscode.env.appRoot` 报告的路径。日志写入扩展的 VS Code 输出通道（“Claude Code Flat”），由 VS Code 管理。不读取或写入其他文件，数据不会离开本机。

## 兼容性

配色主题本身是普通 color-theme JSON，始终安全。自动修复依赖 VS Code 私有内部实现与 Claude Code 的侧栏视图，请视为实验性功能：

- **VS Code 内部 CSS 与布局：** 注入规则依赖浮岛变量 `--modern-ui-floating-card-*`、`floating-card-edge-color` 锚点，以及 `.part.auxiliarybar`、`.part.editor`、`.part.sidebar.right`、`.part.activitybar.right`、`.monaco-grid-view`、`.modern-ui-compact`、`.pane-body` 等选择器，还有 `--vscode-cornerRadius-large`、`--vscode-panel-background`、`--vscode-modernPanel-border` 等变量。这些都不是公开的扩展 API。
- **Claude Code 侧栏：** secondary 侧栏是由 Claude Code 扩展注册的 `type: "webview"` 视图（视图 id `claudeVSCodeSidebarSecondary`）。注入只作用于宿主窗格，不影响 iframe 内容。包含 `.chat-view-position-left .agent-sessions-container` 的规则也依赖 Claude Code / workbench 的类名。
- **Bundle 与校验和路径：** 扩展会修改 `out/vs/workbench/workbench.desktop.main.css`，并重写 `product.json` 中 `checksums` 下对应的 sha256/base64（去填充）值。

这些发生变化时你会看到：

- **VS Code 更新：** 每次官方更新都会替换核心 CSS，注入样式会消失，直到扩展再次修复（并重启）。在此之前，扩展的行为等同于普通配色主题。
- **布局或 token 名称变化：** 锚点检查失败，扩展会记录一条说明未找到浮岛锚点的消息，并跳过写入。不会有任何东西损坏，但非对称侧栏细节不会应用。
- **Claude Code 更改侧栏标记：** Claude 专用选择器不再匹配，该条规则会静默失效。
- **校验和不匹配：** 若 CSS 被修改但 `product.json` 未更新（例如更新只应用了一半），VS Code 会显示类似损坏的警告（“Your Code installation appears to be corrupt”）。扩展会在下次启动或通过修复命令修正校验和；该警告不影响你的数据。
- **安装目录不可写：** 在许多 Linux 与 Windows 系统安装中，应用目录对用户只读。此时写入失败、记录错误，手动命令会显示警告。主题不受影响。
- **出现警告是预期行为：** 修改已安装的 workbench 按设计会触发 VS Code 警告。这不是 VS Code 官方支持的配置。

修复会在每次激活时自动运行，没有可关闭它的设置；首次应用注入时会重写 `product.json` 的校验和条目，并创建一次性 `.ccbak` 备份。主题本身是完整的，并不需要注入；若修复无法运行（锚点缺失或安装目录不可写），你仍保留两套配色主题，只会失去 secondary 侧栏描边移除、primary/图标轨拆分，以及编辑区浮岛边框。要从源码检出中移除已应用的注入，运行 `node patch.mjs --restore` 并完全重启；由于没有退出选项，后续启动可能再次应用注入。

## 开发

无构建步骤（无 `dist` / `esbuild`）。风格对齐 `extensions/` 下其它扩展（`publisher: "phoebechibi"`、`engines: ^1.94.0`、`.vscodeignore`）。

本扩展是纯 JavaScript，无构建步骤（`main` 为 `./extension.js`）。注入 CSS 位于 `resources/inject.css`，由 `extension.js` 与手动脚本 `core-patch/patch.mjs` 共用。想在本地试用，可参考下方的加载/更新片段；已安装目录遵循 `phoebechibi.claude-code-theme-flat-<version>` 命名约定。仓库的开发说明见根目录 `README.md`。

**加载 / 更新（主题扩展本体）**

```bash
VER=$(python3 -c "import json;print(json.load(open('$REPO/extensions/claude-code-theme-flat/package.json'))['version'])")
rm -rf "$HOME/.vscode/extensions/phoebechibi.claude-code-theme-flat-"*
cp -R "$REPO/extensions/claude-code-theme-flat" \
      "$HOME/.vscode/extensions/phoebechibi.claude-code-theme-flat-$VER"
```

改主题 JSON 后记得同步到已装副本（或重跑上面整段）。

## 署名

两套主题派生自 [`ashwingopalsamy/claude-code-theme`](https://github.com/ashwingopalsamy/claude-code-theme)，以 MIT 许可证授权，Copyright (c) 2024 Claude Theme。完整署名见 [`../../NOTICE`](../../NOTICE)。

## 许可证

MIT。见 [`../../LICENSE`](../../LICENSE)。
