## Summary

<!-- Describe what was observed before and what this PR changes. -->

## Extension(s) affected

- [ ] `claude-context-panel`
- [ ] `claude-chat-kit`
- [ ] `claude-ui-tweaks`
- [ ] `claude-actions`
- [ ] `claude-notify`
- [ ] `repo` (docs / CI / scripts)

## Checklist

- [ ] Changes are scoped to one extension per commit (or `repo` only)
- [ ] `npm run typecheck` and `npm test` (where present) pass
- [ ] `npm run package` and `node ../../scripts/verify-vsix.mjs` pass
- [ ] Tested in a real VS Code window (`--install-extension ./*.vsix --force` + Reload Window) if runtime behaviour changed
- [ ] `package.json` version and `CHANGELOG.md` updated (if user-visible)
- [ ] Both `README.md` and `README.zh-CN.md` updated (if user-facing)
- [ ] Commit messages follow Conventional Commits (`AGENTS.md`)
