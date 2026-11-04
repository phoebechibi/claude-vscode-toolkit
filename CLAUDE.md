# CLAUDE.md

The working rules for this repository live in
[**AGENTS.md**](AGENTS.md) — read that file and follow it. It is the single
source of truth and is shared with other coding agents, so this file stays a
pointer instead of a copy.

Start with these three sections of AGENTS.md:

- **Non-negotiables** — one extension per change, bilingual READMEs, no
  generated files, no two active copies of a patching extension.
- **Definition of done** — typecheck, test, package, `verify-vsix`, installed
  into real VS Code with `--force` and observed, version bumped, CHANGELOG
  entry, commit.
- **Commit convention** — Conventional Commits,
  `<type>(<scope>): <imperative ≤72>`, scope = `chat-kit` / `context-panel` /
  `ui-tweaks` / `actions` / `notify` / `repo`. Version and patch-generation
  bumps go in the body of the feature commit.

If anything below or elsewhere conflicts with AGENTS.md, AGENTS.md wins.
User-facing prose docs are [README.md](README.md) and
[CONTRIBUTING.md](CONTRIBUTING.md).
