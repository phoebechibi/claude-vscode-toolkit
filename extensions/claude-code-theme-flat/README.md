# Claude Code Theme - Flat

**English** | [简体中文](README.zh-CN.md)

Two flat Claude Code-inspired color themes for VS Code, plus an automatic workbench CSS repair that runs on activation, rewrites `product.json`'s checksum entry, and creates one-time `.ccbak` backups.

This is an unofficial extension. It is not affiliated with, endorsed by, or sponsored by Anthropic or Microsoft.

Claude is a product of Anthropic. This extension is an independent project; the name is used only to describe what the themes are modelled after.

![Claude Code Midnight Flat applied to the editor](https://raw.githubusercontent.com/phoebechibi/claude-vscode-toolkit/main/extensions/claude-code-theme-flat/docs/images/theme-dark.png)
![Claude Code Mono Light Flat applied to the editor](https://raw.githubusercontent.com/phoebechibi/claude-vscode-toolkit/main/extensions/claude-code-theme-flat/docs/images/theme-light.png)

## What it does

The extension contributes two color themes, both derived from the MIT-licensed
[`ashwingopalsamy/claude-code-theme`](https://github.com/ashwingopalsamy/claude-code-theme):

- **Claude Code Midnight Flat** (dark, based on `Claude Code Midnight`)
- **Claude Code Mono Light Flat** (light, based on `Claude Code Mono Light`)

For automatic day/night switching, assign them to
`workbench.preferredDarkColorTheme` and `workbench.preferredLightColorTheme`
and enable `window.autoDetectColorScheme`.

> Environment note: the layout work targets VS Code 1.142's rounded
> "floating island" (`floating-panels`, non-compact) layout.
> `workbench.activityBar.compact` only changes the activity bar width; it is not
> the compact edge-to-edge mode.

### Colors (measured values)

| Area | Dark | Light |
| --- | --- | --- |
| Shell chrome (sidebar / panel / status bar / activity bar) | `#0A0A09` | `#F8F6F4` |
| Center editor area (editor / terminal / gutter / minimap / tab bar) | `#151515` | `#FEFCFA` |
| Primary panel | same as upstream (`#0A0A09`) | same as upstream (`#F8F6F4`) |
| Secondary panel | `#0A0A09` (panel background locked) | `#F8F6F4` (panel background locked) |
| Accent `focusBorder` | `#D97757` | `#CC785C` |

Center-area borders (scope of the core patch, `.part.editor` only): dark
**#0F0F0E** (an inset seam) and light **#F0EDE8** (a light seam). Primary and
secondary island outlines keep their upstream colors.

### Differences from the upstream themes

**Borders and separators**

- **Hidden (transparent):** `sideBarSectionHeader.border`, `panelSection*.border`,
  `editorIndentGuide.*`, `tree.indentGuidesStroke`, `tree.tableColumnsBorder`,
  `panel.border` (legacy; extension webviews often use it for fine separators),
  `secondarySideBar.border`.
- **Deliberately kept functional lines:** `tab.lastPinnedBorder` (pinned tabs),
  `editorStickyScroll` / `terminalStickyScroll` (sticky scopes),
  `menu.separatorBackground` (menu groups), `editorGroup.border` (split editors),
  `terminal.border`, the overview ruler, and `modernPanel.border` (bottom-panel seam).
- **Secondary sidebar:** floating-island outline transparent plus background
  locked to the panel color (via the core patch).
- **Primary sidebar:** keeps the upstream outline and corner radius; the core
  patch detaches it from the Explorer icon rail into its own rounded card
  (8px gap, right corners restored, right edge self-drawn), while the icon rail
  becomes borderless and rounded.

**Surfaces**

- **Status bar** uses the shell color (dark `#0A0A09` / light `#F8F6F4`).
- **Center editor area** uses dark `#151515` / light `#FEFCFA` (editor, terminal,
  gutter, minimap, sticky scroll, breadcrumb, tab bar and individual tab
  backgrounds). The dark theme keeps 14 dark text tokens that sit on orange or
  light fills as pure black; the light theme keeps 14 comparable light text
  tokens as `#FAF9F5`.
- **Light-theme warmth:** the upstream chrome base `#F0EEE6` is cooled to
  `#F8F6F4`; the center area `#FEFCFA` keeps the same warm offset (R−B = +4) as
  the shell.

### Automatic workbench CSS injection

In the floating-island layout the primary and secondary sidebars share
`surface.background` / `surface.border`, so there is no token that targets one
side only. The secondary Claude Code panel is also an extension **webview**
(an isolated iframe) that host CSS variables cannot reach. Those asymmetric
details are therefore injected by
`$REPO/extensions/claude-code-theme-flat/core-patch/patch.mjs`. The injected
block does four things:

1. Sets the `.part.auxiliarybar` (secondary) floating-card stroke variables to
   transparent and locks the shell and title-bar background to
   `panel.background`.
2. Splits the primary panel from the Explorer icon rail (gap + corner radius +
   self-drawn right edge; borderless rail) and insets `.pane-body` by 3px on the
   right — the extension webview is an overlay anchored to it and otherwise
   covers the card's right border, so space is made in the box model.
3. In the compact layout, restores the `modernPanel.border` seam on the top edge
   of the bottom panel (that edge is transparent by default).
4. Gives `.part.editor` its own dark/light border, because it shares the stroke
   variable with the sidebars and no theme token can change only the center.

After injecting, the script recomputes the `product.json` checksum
(sha256/base64, padding removed) to avoid the "installation appears to be
corrupt" warning. The injected content has a single source of truth:
`resources/inject.css`, shared by the manual script and the extension's
auto-repair.

### Automatic repair on startup

Official VS Code updates overwrite `workbench.desktop.main.css`, which silently
removes the injected rules (this happened during the 1.143.1 upgrade). The
extension therefore activates on startup:

- Two seconds after activation it checks the core CSS. If the injected block is
  missing and the floating-panel anchors are present, it re-injects the block and
  updates the checksum.
- If the block is present but the checksum does not match, it fixes only the
  checksum.
- If the anchors are missing (a major VS Code structure change) or the directory
  is not writable, it skips and writes to the log; it never patches blind.
- After a repair the status bar says the change takes effect after a restart:
  the core CSS is loaded at process start, so a **full restart** is required.

Commands in the Command Palette:

- `Claude Code Flat: Check and Repair Workbench Styles` (manual run; reports the result)
- `Claude Code Flat: Show Log`

> Safety rails: it writes only when all anchors are present; the `.ccbak`
> backups are created only on the first application; every error is logged
> rather than thrown, so it cannot break VS Code startup.

### Manual operation

```sh
cd "$REPO/extensions/claude-code-theme-flat/core-patch"
node patch.mjs            # apply (idempotent)
node patch.mjs --check    # report status, change nothing
node patch.mjs --restore  # remove the injected block (marker-based, version-safe)
```

- Backups: `workbench.desktop.main.css.ccbak` and `product.json.ccbak`
  (created on first application).
- For a non-default install location, set `VSCODE_APP` to
  `.../Visual Studio Code.app/Contents/Resources/app`.
- **A core CSS change requires quitting VS Code completely (Cmd+Q) and
  reopening it**; Reload Window is not enough. Theme JSON changes only need a
  reload.

### Detailed notes

The original Chinese documentation, including the full experiment log and the
selector pitfalls found while building the patch, is preserved verbatim in
[`README.zh-CN.md`](README.zh-CN.md).

## Install and requirements

- VS Code **1.94.0 or newer** (as declared in `engines`). The color themes are
  plain color-theme JSON and work on any VS Code version that supports the
  format. The layout injection targets the floating-panels workbench shipped in
  VS Code 1.142+; on other layouts it skips itself and only the themes apply.
- No build step, no runtime dependencies, and no Claude Code installation is
  required for the themes. The secondary-sidebar styling assumes the Claude Code
  extension's sidebar webview is present.
- Install from the Marketplace listing for `phoebechibi.claude-code-theme-flat`, or
  install a VSIX with `code --install-extension <file>.vsix`.
- Choose a theme via **Preferences: Color Theme**, or set
  `workbench.colorTheme` to `Claude Code Midnight Flat` / `Claude Code Mono Light Flat`.
- The injection needs a writable VS Code application directory. If the
  directory is not writable, the themes still work; only the injection is skipped.

## Privacy

The extension runs entirely locally. It makes no network requests, includes no
telemetry, and uploads nothing.

Files it reads:

- `<appRoot>/out/vs/workbench/workbench.desktop.main.css`
- `<appRoot>/product.json`
- its own bundled `resources/inject.css`

Files it writes when activation applies or repairs the injection:

- `<appRoot>/out/vs/workbench/workbench.desktop.main.css` (the marked CSS block
  is appended; on restore it is removed)
- `<appRoot>/product.json` (the checksum entry for that CSS file)
- `workbench.desktop.main.css.ccbak` and `product.json.ccbak` (one-time backups,
  created next to the originals if they do not already exist)

`<appRoot>` is the path reported by `vscode.env.appRoot`. Log lines go to the
extension's VS Code output channel ("Claude Code Flat"), which VS Code manages.
No other files are read or written, and no data leaves the machine.

## Compatibility

The color themes themselves are plain color-theme JSON and are always safe. The
automatic repair depends on private VS Code internals and on Claude Code's
sidebar view, so treat it as experimental:

- **Internal VS Code CSS and layout:** the injected rules rely on the
  floating-panels variables `--modern-ui-floating-card-*`, the
  `floating-card-edge-color` anchor, and selectors such as `.part.auxiliarybar`,
  `.part.editor`, `.part.sidebar.right`, `.part.activitybar.right`,
  `.monaco-grid-view`, `.modern-ui-compact`, `.pane-body`, plus the variables
  `--vscode-cornerRadius-large`, `--vscode-panel-background` and
  `--vscode-modernPanel-border`. These are not public extension APIs.
- **Claude Code sidebar:** the secondary sidebar is a `type: "webview"` view
  registered by the Claude Code extension (view id `claudeVSCodeSidebarSecondary`).
  The injection styles the host pane, not the iframe contents. The rule
  containing `.chat-view-position-left .agent-sessions-container` also depends
  on Claude Code / workbench class names.
- **Bundle and checksum paths:** the extension modifies
  `out/vs/workbench/workbench.desktop.main.css` and rewrites the matching
  sha256/base64 (unpadded) value under `checksums` in `product.json`.

What you will see when those change:

- **VS Code updates:** every official update replaces the core CSS, so the
  injected styles disappear until the extension repairs them again (and you
  restart). Until then the extension behaves like a plain color theme.
- **Layout or token names change:** the anchor check fails, the extension logs a
  message saying the floating-panel anchors were not found, and it skips the
  write. Nothing breaks, but the asymmetric sidebar details are not applied.
- **Claude Code changes its sidebar markup:** the Claude-specific selector stops
  matching and that single rule silently has no effect.
- **Checksum mismatch:** if the CSS was modified without updating
  `product.json` (for example a partially applied update), VS Code shows its
  corruption-style warnings ("Your Code installation appears to be corrupt").
  The extension fixes the checksum on the next startup or via the repair
  command; the warning does not affect your data.
- **Non-writable install:** on many Linux and Windows system installs the
  application directory is read-only for the user. Writes then fail, the failure
  is logged, and the manual command shows a warning. The themes are unaffected.
- **Warnings are expected:** modifying the installed workbench triggers VS Code
  warnings by design. This is not a supported VS Code configuration.

The repair runs automatically on every activation and there is no setting that
turns it off: it rewrites `product.json`'s checksum entry and creates one-time
`.ccbak` backups the first time it applies the block. The themes themselves are
complete without the injection; if the repair cannot run (anchors missing or a
non-writable install), you keep both color themes and lose only the
secondary-sidebar stroke removal, the primary/rail split, and the
editor-island border. To remove an applied injection from a source checkout, run
`node patch.mjs --restore` and fully restart; because there is no opt-out, a
later launch may apply the injection again.

## Development

The extension is plain JavaScript with no build step (`main` is
`./extension.js`). The injection CSS lives in `resources/inject.css` and is used
by both `extension.js` and the manual `core-patch/patch.mjs` script. To try a
local copy, see the load/update snippet in
[`README.zh-CN.md`](README.zh-CN.md); the installed folder follows the
`phoebechibi.claude-code-theme-flat-<version>` naming convention. The repository's
development notes are in the root `README.md`.

## Attribution

The two themes are derived from
[`ashwingopalsamy/claude-code-theme`](https://github.com/ashwingopalsamy/claude-code-theme),
licensed under the MIT License, Copyright (c) 2024 Claude Theme. See
[`../../NOTICE`](../../NOTICE) for the full attribution.

## License

MIT. See [`../../LICENSE`](../../LICENSE).
