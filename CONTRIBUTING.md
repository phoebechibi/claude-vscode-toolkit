# Contributing

## Layout

Each extension is self-contained under `extensions/` with its own
`package.json`, build script, and `node_modules`. There is no workspace tooling;
work inside one directory at a time.

```
extensions/claude-context-panel      TypeScript, esbuild
extensions/claude-changed-files-card TypeScript, esbuild, bundles a Claude Code plugin
extensions/claude-session-tweaks     TypeScript, esbuild, patches a webview bundle
extensions/claude-code-theme-flat    plain JavaScript, no build step
```

## Build and run

```bash
cd extensions/claude-context-panel
npm ci
npm run compile          # one-shot build into dist/ and media/
npm run watch            # rebuild on change
npm run typecheck
```

Then open the repository in VS Code and press <kbd>F5</kbd>. The Extension
Development Host starts with only that extension loaded.

`npm run package` builds a VSIX; `scripts/verify-vsix.mjs` checks that every
file the manifest references actually made it into the archive. CI runs both.

## Testing a patch-based extension

`claude-changed-files-card` and `claude-session-tweaks` rewrite the installed
`anthropic.claude-code` webview bundle. To test that path:

1. Install the official Claude Code extension in the Extension Development Host.
2. Activate the extension under test once.
3. Confirm the patched bundle contains the marker comments, then run the
   extension's *Restore* command and confirm the markers are gone and the
   official panel still works.

Never commit a modified bundle or a `.ccbak` file; both are ignored.

## Pull requests

- One topic per pull request. Separate a behaviour change from a reformat.
- Describe what you observed before the change, not only what you changed.
- If you touch a README, update both `README.md` and `README.zh-CN.md`.
- If you add a setting, wire it to something and document its default.

## Reporting bugs

Use the issue template. The two version numbers it asks for (VS Code and the
Claude Code extension) decide most reports, because every extension here
depends on private formats that change between releases.
