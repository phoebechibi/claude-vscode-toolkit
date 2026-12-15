# Claude Notify

**English** | [简体中文](README.zh-CN.md)

macOS desktop notifications for Claude Code sessions running in VS Code: the
task finished, a permission is waiting, or Claude is asking you a question.
Clicking a notification brings the window that already has the project open to
the front — it does not open a second window for a subfolder.

This is an unofficial extension. It is not affiliated with, endorsed by, or
sponsored by Anthropic or Microsoft.

## Requirements

- macOS 27 or newer on Apple Silicon for the bundled helper. It declares
  `LSMinimumSystemVersion 27` and is an **arm64** build; on older macOS or an
  Intel Mac, replace `Claude Notifier for VS Code.app` with your own
  [terminal-notifier](https://github.com/julienXX/terminal-notifier) build. The
  plugin itself is architecture-neutral.
- VS Code 1.140 or newer (`engines.vscode` is `^1.140.0`). It also runs in VS
  Code Insiders, VSCodium, Cursor, Windsurf, Trae and ZCode.
- Claude Code sessions started from that editor. Terminal sessions stay silent,
  and remote workspaces (SSH, WSL, containers) do not notify.
- macOS. The extension declares `"os": ["darwin"]`, but that field does not stop
  VS Code installing it elsewhere — so on Windows and Linux it installs and
  stays inert (`activate()` returns before it registers anything), and its
  commands are hidden from the Command Palette with a `when: isMac` condition
  rather than offered and failing. The bundled notifier app is still on disk;
  it is simply never run.

## Install

Install the `.vsix` from
[GitHub Releases](https://github.com/phoebechibi/claude-vscode-toolkit/releases),
or from Open VSX once the extension is listed there:

```sh
code --install-extension claude-notify-<version>.vsix
```

Then:

1. On first activation the extension publishes the `claude-notify@personal`
   Claude Code plugin to the local marketplace and enables it. No separate
   plugin install is needed.
2. Run **Claude Notify: Set Up macOS Notifications** once. It copies
   `Claude Notifier for VS Code.app` into `/Applications`, registers it with LaunchServices,
   and opens System Settings when notification permission is still off.
3. Allow notifications for **Claude Notifier for VS Code** in
   System Settings → Notifications.

Use **Claude Notify: Test Notification** to confirm the setup.

To install, confirm, or later remove this extension, the repository's
[install and uninstall guide](https://github.com/phoebechibi/claude-vscode-toolkit/blob/main/docs/install-and-uninstall.md)
collects the order to do it in.

## Commands

| Command | What it does |
| --- | --- |
| **Claude Notify: Set Up macOS Notifications** (`claudeNotify.setup`) | Re-publishes/enables the plugin, installs or repairs the notifier app, and reports the permission state. |
| **Claude Notify: Test Notification** (`claudeNotify.test`) | Sends one notification with the Hero sound. |
| **Claude Notify: Show Status** (`claudeNotify.status`) | Writes plugin paths, install/enable state, app path and notification permission to the **Claude Notify** output channel. |
| **Claude Notify: Toggle Enabled** (`claudeNotify.toggle`) | Flips `claudeNotify.enabled`; the Claude plugin is enabled or disabled with it. |
| **Claude Notify: Uninstall Plugin and Notifier** (`claudeNotify.uninstall`) | Removes the plugin artifacts and moves the notifier app to the Trash. |

## Setting

`claudeNotify.enabled` (default `true`) keeps the Claude plugin enabled while
the extension is active. Turning it off leaves the plugin files and the app in
place, so turning it back on is immediate. Claude Code reads the plugin state
when it starts a session, so an already-running session keeps its hooks until a
new session starts.

Disabling or uninstalling the plugin from Claude's own `/plugin` UI is also
respected on later activations. Run **Set Up macOS Notifications** to override
that and re-enable it.

## How it works

Claude Code hooks call a small local plugin script for three events:

| Event | Notification |
| --- | --- |
| `Stop` | ✅ Task finished, with the last assistant sentence |
| `PermissionRequest` | ❗ Permission needed, with the command or file |
| `PreToolUse: AskUserQuestion` | ❓ Claude is asking a question |

The script walks the process ancestry to the host editor and stays silent in
terminals and unsupported apps. It also suppresses the notification while the
editor is frontmost. Notifications are grouped per project, so a later one
replaces the earlier one instead of piling up.

### Clicking a notification

The session's working directory is often a subproject or a subfolder of the
project, not the folder that VS Code has open. Handing that path to
LaunchServices makes the editor treat it as a new folder and open another
window. The click action therefore resolves the cwd against the editor's
`windowsState` first:

- a window opened on a single folder matches when the cwd is that folder or
  below it;
- a multi-root `.code-workspace` window matches when the cwd is inside any of
  its folders, and the workspace file is opened instead;
- a cwd in a Claude Code `.claude/worktrees/<name>` directory (or below it)
  is folded back to its repository root and matched there, so the worktree
  does not get a window of its own;
- when several windows contain the cwd, the longest (most specific) match
  wins, so a separately opened subproject is preferred over the repository
  root;
- when no open window contains the cwd, clicking only activates the editor.
  VS Code matches existing windows by exact folder only, so any path handed
  to it that is not a window root would open as a new folder — a second
  window for a "new project" — which is exactly what the click must not do.

The extension is the installer and owner of the Claude-side half. It publishes
the plugin, registers the `personal` marketplace, keeps one installed record and
one enabled flag, and refreshes the cache when the shipped content changes. It
touches only its own entries.

## Files written

The extension writes only what it needs to manage this one plugin:

- `~/.agents/claude-plugins/personal-marketplace/plugins/claude-notify/**`
  and its `marketplace.json` entry
- `~/.claude/plugins/known_marketplaces.json` (the `personal` entry)
- `~/.claude/plugins/installed_plugins.json` (the `claude-notify@personal` entry)
- `~/.claude/plugins/cache/personal/claude-notify/<version>/**`
- `~/.claude/settings.json` (`enabledPlugins` and `extraKnownMarketplaces`)
- `/Applications/Claude Notifier for VS Code.app` when you run the setup command

An existing shared JSON file that cannot be parsed is left untouched rather
than replaced; all writes are atomic.

## Privacy

No telemetry. Everything runs locally. The hook reads up to the last 128 KB of
the session transcript to put the last assistant sentence in the completion
notification, and reads the editor's `windowsState` to choose the click target.
Nothing is uploaded.

## Development

This extension lives in the `claude-vscode-toolkit` monorepo. From this
directory:

```sh
npm ci
npm run compile    # production build -> dist/extension.js
npm run watch      # rebuild on change
npm run typecheck
npm test           # node suite, no VS Code needed
npm run package    # vsce package --no-dependencies
node ../../scripts/verify-vsix.mjs   # every manifest-referenced file made it in
```

Install the packaged `.vsix` with
`code --install-extension claude-notify-<version>.vsix --force` and reload the
window.

### The bundled notifier app

`assets/plugin/assets/Claude Notifier for VS Code.app` is not built by this repository. It
was produced once, from public sources, and is committed as a binary:

1. Download the terminal-notifier 3.1.0 release
   ([github.com/julienXX/terminal-notifier](https://github.com/julienXX/terminal-notifier))
   and copy its `terminal-notifier.app`.
2. Rename it to `Claude Notifier for VS Code.app`, change `CFBundleName`,
   `CFBundleDisplayName` and `CFBundleIdentifier`
   (`fr.julienxx.oss.terminal-notifier.claude`) in `Contents/Info.plist`, and
   replace `Contents/Resources/icon.icns` with one rendered from
   `assets/icon.svg` (`rsvg-convert` each iconset size, then `iconutil -c icns`).
3. Re-sign it ad-hoc: `codesign --force --deep --sign - "Claude Notifier for VS Code.app"`.
   An ad-hoc signature cannot pop the notification prompt, so the setup command
   opens System Settings for the manual permission.

Replacing the app with your own terminal-notifier build works the same way; the
plugin and the extension only look for the bundle identifier and the executable
name.

## Troubleshooting

- **No notification.** Run **Test Notification**. If the test also does
  nothing, check System Settings → Notifications → Claude Notifier for VS Code, then
  **Show Status**.
- **Only some projects notify.** Notifications are suppressed while the host
  editor is frontmost; the notification is for the background case.
- **Remote sessions.** SSH, WSL and container sessions run on another machine
  and are intentionally silent.
- **Debug log.** Start a Claude session with `NOTIFY_DEBUG=1` in the extension
  host environment to write suppression and click-target reasons to
  `/tmp/claude-notify-debug.log`.

## Uninstall

Run **Claude Notify: Uninstall Plugin and Notifier**, then uninstall the
extension. The command removes the plugin from Claude's config and moves
`Claude Notifier for VS Code.app` to the Trash. To stop notifications without removing
anything, set `claudeNotify.enabled` to `false`.

## License

MIT. See [LICENSE](LICENSE). Third-party license text for the bundled
`terminal-notifier` helper is in
[assets/plugin/third-party-licenses.txt](assets/plugin/third-party-licenses.txt).

The icon is an original geometric drawing — a bell on the same dark tile and
orange the other extensions use — and reproduces no third-party mark. "Claude"
is a trademark of Anthropic, PBC and Visual Studio Code is a trademark of
Microsoft Corporation; they identify the products this unofficial,
unaffiliated extension integrates with. See the repository's
[NOTICE](https://github.com/phoebechibi/claude-vscode-toolkit/blob/main/NOTICE).
