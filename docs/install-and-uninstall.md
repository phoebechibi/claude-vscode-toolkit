# Install, uninstall, or let an agent do it

**English** | [简体中文](install-and-uninstall.zh-CN.md)

Five independent extensions live in this repository. Each has its own install,
its own requirements, and its own way of putting the official Claude Code
interface back the way it was. Install and remove them one at a time — there
is no bundle, no root `package.json`, and no installer script.

This page is the source of truth for both jobs. The per-extension READMEs carry
the details and stay authoritative for behaviour; this page does not repeat
them.

## Requirements at a glance

| Extension (directory) | Needs | Platform |
| --- | --- | --- |
| **Claude Cockpit** (`claude-context-panel`) | At least one Claude Code session used on this machine (`~/.claude`). The official extension is optional, for tab following. | macOS, Linux, Windows (partial: process liveness and macOS proxy detection degrade or are skipped where unavailable) |
| **Claude Chat Kit** (`claude-chat-kit`) | The official `anthropic.claude-code` extension, VS Code native UI. Patches that extension's installed files. | macOS, Linux, Windows |
| **Claude UI Tweaks** (`claude-ui-tweaks`) | The official `anthropic.claude-code` extension; a desktop host with filesystem access. The optional `workbenchLayout` also needs a writable VS Code installation. | macOS, Linux, Windows |
| **Claude Actions** (`claude-actions`) | The `claude` CLI on `PATH`, signed in (or `claudeActions.cliPath`). The message-box button also needs a proposed-API entry in `argv.json`. | macOS, Linux, Windows |
| **Claude Notify** (`claude-notify`) | macOS. The bundled helper is Apple Silicon and declares macOS 27. Local sessions only. | macOS |

All five need **VS Code 1.140 or newer** (`engines.vscode` is `^1.140.0`) and a
desktop application — none works in `vscode.dev`. Building one from source also
needs **Node 22 LTS**, the version CI uses.

## Install

### From a packaged VSIX

Download the extension's `.vsix` from
[GitHub Releases](https://github.com/phoebechibi/claude-vscode-toolkit/releases),
or build it yourself (next section), then:

```sh
# e.g. claude-chat-kit-0.13.46.vsix
code --install-extension <extension>-<version>.vsix --force
# macOS, if `code` is not on PATH:
"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
  --install-extension <extension>-<version>.vsix --force
```

`--force` matters when you are reinstalling the same version: without it VS Code
considers the build already installed and does nothing. Installing from a build
whose publisher or id changed means uninstalling the old id first, so that only
one copy of a patching extension is ever active.

### From source

Everything runs inside one extension directory:

```sh
cd extensions/claude-chat-kit
npm ci
npm run package           # builds the bundle and produces the .vsix
code --install-extension ./*.vsix --force
```

### After installing

Reload the window (**Developer: Reload Window**) — for the patching
extensions, the patch is applied when the extension activates and is read when
the patched file loads. Then confirm the install actually landed:

| Extension | Confirmation |
| --- | --- |
| Claude Chat Kit | `Chat Kit: Check Compatibility` reports applied, not applied yet, or incompatible. |
| Claude UI Tweaks | `UI Tweaks: Check Compatibility` reports the official version and whether the markers and anchors are present. |
| Claude Cockpit | Open **Claude Cockpit** in the activity bar; figures need one finished session. |
| Claude Actions | Run `Claude: Set Up the Message-Box Button (argv.json)` if you want the in-box button, then quit VS Code completely — a reload is not enough. |
| Claude Notify | `Claude Notify: Set Up macOS Notifications`, then `Claude Notify: Test Notification`. |

Each extension's README lists its settings and defaults; this page only names
the ones with a setup side effect (`argv.json`, `/Applications`, the workbench
stylesheet).

## Uninstall

Patching extensions should be told to restore their target before they leave.
The order is the same everywhere: **run the extension's own restore command,
then uninstall, then reload**.

| Extension | Run first | Then | What remains |
| --- | --- | --- | --- |
| Claude Cockpit | — | `code --uninstall-extension phoebechibi.claude-context-panel` | Its price and token-usage caches in VS Code's global storage, the `claudeContextPanel.*` settings, and any config file you edited through its editors (those are yours, not the extension's). |
| Claude Chat Kit | **Chat Kit: Disable and Restore Everything** | `code --uninstall-extension phoebechibi.claude-chat-kit` | Nothing it installed. If you uninstall without restoring, the guard inside the patched official host restores the chat on the next window; then `node ~/.claude/hooks/chat-kit-cleanup.cjs` removes the dormant plugin files. |
| Claude UI Tweaks | **UI Tweaks: Disable and Restore Everything** | `code --uninstall-extension phoebechibi.claude-ui-tweaks` | `claudeUiTweaks.enabled: false` stays in your global settings, and the side bars stay where `workbenchLayout` put them — turning it off never moves them back. If you uninstall without restoring, the same guard restores the webview, host snippet and stylesheet on the next window. |
| Claude Actions | — | `code --uninstall-extension phoebechibi.claude-actions` | The `"enable-proposed-api": ["phoebechibi.claude-actions"]` entry in `~/.vscode/argv.json` stays; delete it by hand if you want it gone. It stores nothing else. |
| Claude Notify | **Claude Notify: Uninstall Plugin and Notifier** | `code --uninstall-extension phoebechibi.claude-notify` | The command removes the Claude plugin records and moves `Claude Notifier for VS Code.app` to the Trash. The `claudeNotify.enabled` setting stays, like every other setting below. |

Settings entries are normal VS Code configuration: uninstalling an extension
does not remove its `claude*.*` keys from `settings.json`. Remove them by hand
if you want a clean file.

## Copy this to your AI agent

Paste the block below into Claude Code, Codex, Cursor, Copilot agent mode,
Gemini CLI, or any other agent with shell access. It points the agent at this
page so the steps stay in one place; the agent should read it rather than
improvise.

```text
Install and configure the VS Code extensions in the claude-vscode-toolkit
repository for my local VS Code.

1. Read docs/install-and-uninstall.md in that repository first and follow it
   as the source of truth, then the README.md of each extension you touch. Do
   not guess ids, flags or paths. If you are not already in a clone, clone
   https://github.com/phoebechibi/claude-vscode-toolkit.
2. Check the environment and report it before changing anything:
   code --version (needs 1.140 or newer), node --version (builds use Node 22),
   the platform, and code --list-extensions.
3. Name the extension(s) you are about to install and what each needs:
   claude-chat-kit and claude-ui-tweaks need anthropic.claude-code;
   claude-actions needs the claude CLI signed in; claude-notify is macOS only
   and needs the bundled helper. Stop and tell me if a requirement is missing.
4. Install from a published .vsix when one exists; otherwise build it:
     cd extensions/<dir> && npm ci && npm run package
     code --install-extension ./*.vsix --force
   Then ask me to run "Developer: Reload Window".
5. After the reload, prove each extension works with its own command:
   Chat Kit and UI Tweaks have "Check Compatibility"; Claude Notify has
   "Test Notification"; Claude Cockpit shows its Context view; the Claude
   Actions message-box button is optional and needs argv.json plus a full
   restart.
6. Offer the settings that matter for my workflow, one extension at a time,
   and change only what I confirm.

Ask me before writing outside the extension directories, editing argv.json or
~/.claude/settings.json, moving anything into /Applications, quitting VS Code,
or uninstalling anything.

Finish with: what was installed (name and version), what you changed outside
the repository, the command that proves each extension works, and what is
still left on disk.
```

To remove extensions instead, use this separate prompt. It is a complete
uninstall instruction on its own — do not paste it into the install prompt:

```text
Uninstall the claude-vscode-toolkit extension(s) I name, following
docs/install-and-uninstall.md:
1. Run the extension's own restore command first — "Chat Kit: Disable and
   Restore Everything", "UI Tweaks: Disable and Restore Everything", or
   "Claude Notify: Uninstall Plugin and Notifier". Claude Cockpit and Claude
   Actions have none.
2. Then code --uninstall-extension <id>, and tell me to reload the window.
3. Report what remains (global-storage caches, the argv.json
   enable-proposed-api entry, the chat-kit cleanup helper) and offer to remove
   it. Do not delete anything outside the paths the guide names.

Ask me before moving anything into the Trash, editing argv.json or
~/.claude/settings.json, quitting VS Code, or deleting anything outside the
paths the guide names.
```

The agent will run shell commands and can rewrite installed VS Code files.
Review what it is about to do, and keep the same rule the extension READMEs use:
one extension at a time.

## For extension authors

Nothing here changes the repository rules in [AGENTS.md](../AGENTS.md). A
release still needs the packaged VSIX, `scripts/verify-vsix.mjs`, a real
install with `--force`, and a version bump with a CHANGELOG entry.
