# AGENTS.md

Working rules for AI coding agents (and humans) in this repository. Read this
before making changes. `CLAUDE.md` points here; if the two disagree, this file
wins.

For prose docs aimed at users see [README.md](README.md) and
[CONTRIBUTING.md](CONTRIBUTING.md). This file is the *machine-facing* contract:
what to run, what counts as done, and how to write a commit message.

## What this repo is

A monorepo of five independent, **unofficial** VS Code extensions that extend
the Claude Code experience inside VS Code. Publisher id: `phoebechibi`.

| Dir (commit scope) | Package id | Role | Fragile? |
| --- | --- | --- | --- |
| `extensions/claude-context-panel` → `context-panel` | `phoebechibi.claude-context-panel` | Context breakdown, cost, Token Usage page, config editors | reads Claude Code transcripts from disk |
| `extensions/claude-chat-kit` → `chat-kit` | `phoebechibi.claude-chat-kit` | Chat cards, restored history, turn rail, find, rewind, tool rows, highlighting, typography | **patches** the installed `anthropic.claude-code` bundle |
| `extensions/claude-ui-tweaks` → `ui-tweaks` | `phoebechibi.claude-ui-tweaks` | Session-manager UI tweaks | patches the webview bundle, the host `extension.js`, **and** VS Code's own workbench CSS |
| `extensions/claude-actions` → `actions` | `phoebechibi.claude-actions` | Commit messages, explanations, fixes, reviews, conflicts, terminal | spawns the Claude Code CLI |
| `extensions/claude-notify` → `notify` | `phoebechibi.claude-notify` | macOS notifications for finished tasks, permission prompts and questions; click focuses the existing project window | **owns** a Claude Code plugin and writes its marketplace/install records; reads VS Code `windowsState` |

Cross-cutting files (root `README*`, `CONTRIBUTING.md`, `.github/`, `scripts/`)
take the scope `repo`.

## Non-negotiables

1. **One extension at a time.** There is no workspace tooling and no root
   `package.json`. Always `cd extensions/<name>` first; every npm command below
   is run from inside that directory. Never add root-level build tooling that
   tries to drive all five.
2. **Bilingual docs.** Any change to a `README.md` must be mirrored in the
   sibling `README.zh-CN.md` in the same commit. Same for user-visible setting
   descriptions and command titles.
3. **Never commit generated or third-party state.** `dist/`, `*.vsix`,
   `*.ccbak`, `node_modules/`, `test/.artifacts/` are gitignored, as are the
   esbuild webview payloads under `media/` — but `media/card-renderer.js` is
   hand-written source and *is* tracked. See the per-file list in "Code
   conventions" before staging anything under `media/`. Never commit a modified
   copy of the official Claude Code bundle or the workbench CSS — those files
   live outside the repo and are patched in place.
4. **Never leave two copies of a patching extension active.** `chat-kit` and
   `ui-tweaks` both own a marker block in the same webview bundle, and each
   own a separate marker block in the same host `extension.js`; every patcher
   removes only its own block, never the other file's or the other
   extension's. When the publisher or version changes,
   `code --uninstall-extension <old-id>` first.
5. **Version fragility is the product risk.** These extensions key off private
   formats that change between releases. A fix must be anchored on structure,
   not on minified local variable names, and must degrade gracefully (detect →
   report → no-op) rather than corrupt the target file.
6. **Nothing ships that only works in an Extension Development Host.** Patching
   extensions take effect by rewriting installed files, so a change is invisible
   until the packaged build runs. See "Definition of done".

## Commands

Everything runs from inside an extension directory.

```bash
cd extensions/claude-chat-kit

npm ci                 # install (per-extension lockfile)
npm run compile        # one-shot build → dist/ (+ media/ for webview bundles)
npm run watch          # rebuild on change
npm run typecheck      # tsc --noEmit
npm test               # node suites; chat-kit, ui-tweaks, actions and notify have a test script
npm test -- rail       # filter suites by name — see each test/run.sh header
npm run package        # build the .vsix
node ../../scripts/verify-vsix.mjs   # every manifest-referenced file made it in
```

Two repo-wide checks (run from the repository root):

```bash
node scripts/check-readme-images.mjs   # every raw.githubusercontent image resolves
```

`scripts/verify-vsix.mjs` is *not* repo-wide: it reads the manifest in the
current working directory, so run it from inside an extension directory after
packaging.

CI (`.github/workflows/ci.yml`) does, per extension: `npm ci` → `typecheck`
→ `test` → `package` → `verify-vsix`, all with `--if-present`. The mirror of CI
before you push is:

```bash
for e in claude-context-panel claude-chat-kit claude-ui-tweaks claude-actions claude-notify; do
  (cd "extensions/$e" && npm ci && npm run typecheck --if-present \
    && npm test --if-present && npm run package \
    && node ../../scripts/verify-vsix.mjs) || echo "FAILED $e"
done
```

Release is tag-driven, one tag per extension, and the tag version must equal
`package.json`'s `version`:

```bash
git tag claude-chat-kit@0.11.61 && git push --tags   # → Marketplace + Open VSX
```

### Install into your own VS Code (required to see a change)

```bash
npm run compile && npm run package
"/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
  --install-extension ./*.vsix --force
# then run "Developer: Reload Window"
```

`--force` is mandatory (the version usually has not changed, so without it VS
Code no-ops). A missing `patched:` line in the Output panel almost always means
the reload was skipped, not that the patch failed.

To verify a patch actually landed, run the extension's own diagnostics rather
than assuming:

| Extension | Command palette |
| --- | --- |
| `chat-kit` | `Chat Kit: Check Compatibility`, `Chat Kit: Doctor (Anchors, Generation, Backup)` |
| `ui-tweaks` | `UI Tweaks: Check Compatibility`, `UI Tweaks: Check and Repair Workbench Styles` |
| `notify` | `Claude Notify: Show Status`, `Claude Notify: Test Notification` |
| both | `... Disable and Restore Everything` — confirms removal of the marker block and that the official panel still works |

Visual check without VS Code (chat-kit): `bash test/preview/shoot.sh` renders
the webview against a stand-in transcript in headless Chrome →
`test/preview/shot.png`. It copies `media/card-renderer.js` and
`media/chat-polish.js` into `test/preview/` first — those two copies and the
screenshot are build output, gitignored; never commit or hand-edit them.

## Definition of done

A change is not finished when the source compiles. It is finished when:

1. `npm run typecheck` and `npm test` pass in the affected extension;
2. `npm run package` and `node ../../scripts/verify-vsix.mjs` pass;
3. the VSIX is installed into the real VS Code with `--force` and the window is
   reloaded, and the behaviour is observed there;
4. `package.json` `version` is bumped (semver against user-visible behaviour:
   `patch` = fix/polish, `minor` = new command/setting/view, `major` = breaking
   or a target-format rewrite) **and** the extension's `CHANGELOG.md` gains an
   entry under a dated `## [x.y.z] - YYYY-MM-DD` heading, using Keep a
   Changelog's `Added` / `Changed` / `Fixed` sections;
5. the README pair (`README.md` + `README.zh-CN.md`) is updated if the change is
   user-facing, including the setting's default;
6. the commit is made, and it contains **only** source, `package.json` /
   `package-lock.json`, `CHANGELOG.md` and docs — never the `.vsix` or `dist/`.

A source-only commit is acceptable **only** when explicitly asked for (e.g. a
docs or CI-only change, or an in-progress branch).

## Commit convention

This repository uses [Conventional Commits](https://www.conventionalcommits.org/).
The history predating this file is prose-only ("Make the terminal panel read as
the editor's surface"); treat it as good *prose* and ignore it as a *template*.
New commits must be parseable.

```
<type>(<scope>)[!]: <imperative summary, ≤72 chars>

<body — why, what was observed before, what changed; wrap at ~76 chars>

<footer — optional>
```

**Types.** `feat` new user-visible capability · `fix` behaviour correction ·
`refactor` no behaviour change · `perf` · `docs` · `test` · `build`
(toolchain/manifest/packaging) · `ci` (workflows) · `chore` (everything else) ·
`revert`.

**Scopes** are the short names from the table at the top: `chat-kit`,
`context-panel`, `ui-tweaks`, `actions`, `notify`, `repo`. Omit the scope only
for a commit that genuinely touches no extension specifically.

**Rules that matter here:**

- The summary states the *effect*, not the technique — the body carries the
  mechanism. Bad: `fix(chat-kit): move bridges out of getSession wrapper`.
  Good: `fix(chat-kit): give new conversations their changed-files card`.
- Imperative mood, no trailing period, no capitalisation after the colon,
  ≤72 chars, one extension per commit. Separate a behaviour change from a
  reformat, and a `chat-kit` change from a `ui-tweaks` change.
- **Version and generation bumps belong in the body of the feature commit**,
  not in a standalone `chore` — a release commit with no code is a smell. Name
  them explicitly, because reviewers cannot see the marker strings from the
  diff alone: `Bumps to 0.11.61; webview generation gen58; host case v12.`
- Breaking changes get `!` after the scope **and** a `BREAKING CHANGE:` footer
  that explains the migration and any new setting that gates the old behaviour.
- Body prose stays in the repo's existing voice: plain English, explains what
  was observed before the change, no marketing. Never use `--no-verify` to skip
  a failure, and never write `git commit --amend` over a pushed commit.
- A `revert` is `revert(<scope>): <original summary>` with
  `This reverts commit <sha>.` in the body.

**Examples**

```
feat(actions): explain and fix the last terminal command

Shell integration gives the command line, exit code and output of
the last command. ANSI sequences are stripped, only the end of a long
output is kept, and the answer opens in a Markdown tab. Nothing is
ever executed for you.

Closes #41. Bumps to 0.4.0.
```

```
fix(chat-kit): announce card support on every patched page

A brand-new conversation takes its session id from the CLI's init line
and never re-reads it through getSession, so the card bridges —
installed inside that wrapper — did not exist for the whole first turn.
The page never announced card support, the Stop hook saw no claim, and
every turn of a fresh tab fell back to asking the model to echo the
fence.

Install the bridges when the page is patched instead, and let the host
name the session from the request's own channel.

Bumps to 0.11.60; webview generation gen56; host case v11.
```

```
docs(repo): record the commit convention and agent working rules

AGENTS.md is the single source of truth; CLAUDE.md only points at it.

Bumps nothing — tooling/docs only.
```

```
refactor(chat-kit)!: anchor patches on structure, not minified names

A rename inside a future Claude Code build used to make the anchor match
itself, which looped the "reload required" prompt forever. Anchors now
match on structure the minifier cannot touch, and the patch is verified
by re-minifying before it is written.

BREAKING CHANGE: bundles patched by 0.11.x are not removed automatically.
Run `Chat Kit: Disable and Restore Everything` once, then reload.

Bumps to 0.12.0; webview generation gen59.
```

## Code conventions

- TypeScript, `target: ES2022`, `strict` with `noUnusedLocals` /
  `noUnusedParameters` / `noFallthroughCasesInSwitch` on, `commonjs`,
  `types: ["node"]`; only `src/**` is type-checked, so a `media-src/` file is
  not covered by `npm run typecheck`. Bundles are built by the vendored
  `esbuild.js` in each extension — no other bundler.
- Webview code (`media-src/`, `media/`) is framework-free vanilla JS/CSS: no
  React/Vue/etc. without a very good reason and a matching README/CHANGELOG
  entry. `media/` mixes two kinds — **generated output is ignored,
  hand-written files are tracked** — so check which one you are in before
  staging:
  - `claude-context-panel/media/agent.js`,
    `claude-chat-kit/media/chat-polish.js`,
    `claude-chat-kit/media/ledger-panel.js`,
    `claude-ui-tweaks/media/session-tweaks.js` — esbuild output from
    `media-src/`, gitignored. `npm run compile` and `vscode:prepublish`
    regenerate them, so the VSIX is complete without them being committed.
    Never force-add one.
  - `claude-chat-kit/media/card-renderer.js` — hand-written source (it opens
    with the `cc-changed-files-card-start` marker), tracked. Edit and commit
    it directly; nothing generates it.
  - `claude-chat-kit/media/third-party-licenses.txt` — hand-maintained,
    tracked, and named by the banner `esbuild.js` writes into `chat-polish.js`,
    so update it whenever a dependency joins the bundle.
- VS Code theming: use the editor's own CSS variables
  (`--vscode-*`) and theme tokens. A panel must read as the editor's surface —
  hard-coded colours, one-off font stacks or a toolbar that wraps to a second
  row are bugs, not style. Never strand a single control on its own row:
  collapse it or overlay it.
- Patch marker strings are load-bearing. When changing a patch block in
  `chat-kit`/`ui-tweaks`, bump the generation markers (`PATCH_GEN`, e.g.
  `/*cc-changed-files-card-genNN*/`, `HOST_CASE_VERSION`, e.g. `vNN`, and
  ui-tweaks' host snippet `HOST_GEN`, e.g. `/*cc-stw-host-vN*/`) so a stale
  patched bundle cannot be mistaken for the current one, and record the bump
  in the commit body. New markers are matched by the catch-all pattern
  (`PATCH_ANY`, `cc-changed-files-card-gen\d+`), not by a growing list, so
  adding a generation needs no second edit — do not introduce an enumerated
  list of past generations, or the next release forgets to update it and old
  blocks stop being removable.
- `node:sqlite` (Node 22.5+, `context-panel`) opens VS Code's state databases
  **read-only in place**; never write them, and tolerate the editor's
  short write-lock by retrying.
- No `console.log` in shipped paths: keep diagnostics in the extension's own
  Output channel, and when a transcript-level log is asked for, write it to a
  file (a `console` sink in a patched webview is not observable by anyone).
- Transpile-free node tests live in `test/*.test.js` and run against hand-rolled
  DOM / `vscode` stubs from `test/.artifacts` — no VS Code needed. Add a suite
  alongside any patch-logic change; the convention is a test named after the
  thing it anchors (`rail.test.js`, `anchors.test.js`).
- Match the file you are editing: existing comment density, sentence-wrapped
  prose at ~76–80 columns, no trailing whitespace churn on untouched lines.

## Things that will get a change rejected

- A commit without a type/scope, or with a summary over 72 characters.
- A commit that bumps a version but leaves `CHANGELOG.md` untouched.
- A README edit that only touches one language.
- A "fix" keyed on a minified identifier that will rename itself next release.
- Source that compiles but was never installed into the real VS Code.
- A second copy of `chat-kit`/`ui-tweaks` left active after a version change.
- A root `package.json` or workspace tooling added "for convenience".
- A description of pixels you have not looked at: if a screenshot is involved,
  read it or delegate it — do not guess.

## Quick checklist

```
[ ] cd extensions/<one> first — no cross-extension edits in one commit
[ ] npm run typecheck && npm test pass
[ ] npm run package && scripts/verify-vsix.mjs pass
[ ] installed with --force, window reloaded, behaviour observed
[ ] version bumped + CHANGELOG.md entry under a dated heading
[ ] README.md and README.zh-CN.md both updated (user-facing change)
[ ] patch generation markers bumped and named in the commit body
[ ] commit message: <type>(<scope>): <imperative ≤72> + why-body
[ ] no dist/, *.vsix, *.ccbak or media/ build output staged
    (card-renderer.js and third-party-licenses.txt are source — they belong in
    the commit)
```
