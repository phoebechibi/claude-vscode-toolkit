# Contributing

## Layout

Each extension is self-contained under `extensions/` with its own
`package.json`, build script, and `node_modules`. There is no workspace tooling;
work inside one directory at a time.

```
extensions/claude-context-panel   TypeScript, esbuild
extensions/claude-chat-kit        TypeScript, esbuild, bundles a Claude Code plugin,
                                  patches the Claude Code webview and host bundles
extensions/claude-ui-tweaks       TypeScript, esbuild, patches the webview and host
                                  bundles and VS Code's workbench stylesheet
extensions/claude-actions         TypeScript, esbuild, spawns the Claude Code CLI
extensions/claude-notify          TypeScript, esbuild, bundles a Claude Code plugin
                                  and a macOS notifier app
```

## Build and run

```bash
cd extensions/claude-context-panel
npm ci
npm run compile          # one-shot build into dist/ and media/
npm run watch            # rebuild on change
npm run typecheck
npm test                 # node suites (where present)
```

Then open the repository in VS Code and press <kbd>F5</kbd>. The Extension
Development Host starts with only that extension loaded.

`npm run package` builds a VSIX. Run `node ../../scripts/verify-vsix.mjs` from
inside the same extension directory afterwards: it checks that every file the
manifest references actually made it into the archive, and it reads the
`package.json` in the current working directory, so it is not repo-wide. CI
runs both.

## Install into your own VS Code to see a change

An Extension Development Host is not enough for these extensions. They take
effect by rewriting files that are already installed — a webview bundle, the
workbench stylesheet — so a change is invisible until the packaged extension
runs and rewrites them again. After every source change:

```bash
npm run compile
npm run package
code --install-extension ./*.vsix --force
# then run "Developer: Reload Window" in VS Code
```

`--force` matters: the version usually has not changed, and without it VS Code
considers the build already installed and does nothing.

If `code` is not on your PATH, use the binary inside the app bundle:

```bash
"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
  --install-extension ./*.vsix --force
```

**Never leave two copies active.** `claude-chat-kit` and
`claude-ui-tweaks` both own a marker block in the same webview bundle and in
the same host `extension.js`, and each removes **only its own** block — never
the other file's or the other extension's. When you change the publisher or
the version, uninstall the old id first:

```bash
code --uninstall-extension phoebechibi.claude-chat-kit
```

Then confirm the patch actually landed rather than assuming it: run the
extension's **Check Compatibility** command, or open the Output panel and look
for the `patched:` line. The old build keeps running until you reload, so a
missing line usually means the reload was skipped.

## Testing a patch-based extension

`claude-chat-kit` and `claude-ui-tweaks` rewrite the installed
`anthropic.claude-code` webview bundle. To test that path:

1. Install the official Claude Code extension in the Extension Development Host.
2. Activate the extension under test once.
3. Confirm the patched bundle contains the marker comments, then run the
   extension's *Restore* command and confirm the markers are gone and the
   official panel still works.

Never commit a modified bundle or a `.ccbak` file; both are ignored.

## Pull requests

- Commit messages follow
  [Conventional Commits](https://www.conventionalcommits.org/) — the types,
  scopes and body rules are spelled out in [`AGENTS.md`](AGENTS.md).
- One topic per pull request. Separate a behaviour change from a reformat.
- Describe what you observed before the change, not only what you changed.
- If you touch a README, update both `README.md` and `README.zh-CN.md`.
- If you add a setting, wire it to something and document its default.

## Reporting bugs

Use the issue template. The two version numbers it asks for (VS Code and the
Claude Code extension) decide most reports, because every extension here
depends on private formats that change between releases.
