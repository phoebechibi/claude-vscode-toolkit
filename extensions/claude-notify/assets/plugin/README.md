# claude-notify

A Claude Code plugin that sends a macOS system notification the moment one of
these happens in a session running inside a **VS Code-family editor**:

| Event | Notification | When |
|---|---|---|
| `Stop` | ✅ Task finished (Hero sound, with the last assistant sentence) | As soon as the answer ends |
| `PermissionRequest` | ❗ Permission needed (Glass sound, showing the command or file) | As soon as Claude is blocked on an approval |
| `PreToolUse: AskUserQuestion` | ❓ Claude is asking a question (Funk sound, showing the question) | As soon as Claude asks |

The host editor being in the foreground is itself a suppression: notifications
are for the background case, and they are grouped per project so a later one
replaces the earlier one instead of piling up.

The **Claude Notify** VS Code extension publishes and enables this plugin
automatically: it writes it into the local `personal` marketplace
(`~/.agents/claude-plugins/personal-marketplace`) and registers it under
`~/.claude`. You can also install it by hand, as described below.

## Where it fires

The script walks the process ancestry to identify the host: it notifies only
when the process tree ends in a supported editor, and exits silently when it
ends in another `.app` (iTerm, Ghostty, Terminal, …) or when it cannot tell.
That is what keeps terminal and desktop sessions quiet.

Supported: Visual Studio Code (Stable and Insiders), VSCodium, ZCode, Trae
(including the China build), Cursor, Windsurf. Remote workspaces (SSH, WSL,
containers) do not notify.

## Install by hand

```bash
claude plugin marketplace add ~/.agents/claude-plugins/personal-marketplace
claude plugin install claude-notify@personal
```

One-time macOS setup (installs the notifier app and walks through the
permission):

```bash
bash "${CLAUDE_PLUGIN_ROOT:-$HOME/.agents/claude-plugins/personal-marketplace/plugins/claude-notify}/scripts/setup-macos.sh"
```

## Enable, disable, uninstall

- Temporary switch: in a Claude Code session, `/plugin` → claude-notify →
  Enable/Disable.
- Uninstall the plugin: `claude plugin uninstall claude-notify@personal`.
- Remove the macOS notifier app too: `bash scripts/uninstall-macos.sh` (moves it
  to the Trash, so it can be restored).

## Debugging

Simulate an event from a terminal (a terminal is gated as "not an editor", so
add `NOTIFY_FORCE=1`):

```bash
echo '{"hook_event_name":"Stop","cwd":"'"$PWD"'","stop_hook_active":false}' \
  | NOTIFY_FORCE=1 node scripts/notify.js
```

- `NOTIFY_FORCE=1` — bypass the foreground suppression and the host gate.
- `NOTIFY_DEBUG=1` — write suppression/skip reasons and the click target to
  `/tmp/claude-notify-debug.log`.
- `NOTIFY_EDITOR_BUNDLE=...` — name the host bundle id yourself.
- `NOTIFY_EDITOR_APP=...` — name the host `.app` path yourself.
- `NOTIFY_USER_DATA_DIR=...` — name the editor's user data directory yourself
  (normally derived from the extension host process's `--user-data-dir`).

## How it works

- Notifications are sent by `/Applications/Claude Notifier for VS Code.app`, a renamed,
  ad-hoc re-signed build of **terminal-notifier 3.1.0**. The app has to live in
  `/Applications` or the click callback cannot bring the editor forward. The
  bundled build is arm64 and declares `LSMinimumSystemVersion 27`; on an older
  macOS or an Intel Mac replace it with your own terminal-notifier build. The
  repository's `extensions/claude-notify/README.md` documents how it was
  produced and re-signed.
- The click action runs `open -b <host bundle> <window root>`: when the editor
  is running, LaunchServices delivers an open event and **no new process
  starts**, so the existing window just comes forward. `code -r` is
  deliberately not used — the CLI launcher spawns a transient Electron
  forwarder and the screen shows a new VS Code appearing and vanishing.
- The "window root" is resolved from the host's `windowsState`
  (`<user data dir>/User/globalStorage/storage.json`): the open folder that
  contains the session's cwd; when the cwd sits inside a folder of a
  multi-root `.code-workspace`, the workspace file is opened instead. A cwd
  inside a Claude Code–derived `.claude/worktrees/<name>` (or below it) is
  folded back to the repository root before matching. VS Code matches existing
  windows by exact folder only, so when no window contains the cwd the click
  **only activates the editor** — never hand it the cwd, because a path that
  is not any window's root opens as a new folder in a new window.
