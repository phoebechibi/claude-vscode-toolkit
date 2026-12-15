# AGENTS.md

Working rules for AI coding agents (and humans) in this repository. Read this
before making changes. `CLAUDE.md` points here; if the two disagree, this file
wins.

For prose docs aimed at users see [README.md](README.md),
[CONTRIBUTING.md](CONTRIBUTING.md) and
[docs/install-and-uninstall.md](docs/install-and-uninstall.md) (install,
uninstall, and the copy-paste agent prompt; bilingual, so both files change
together). This file is the *machine-facing* contract: what to run, what counts
as done, and how to write a commit message.

## What this repo is

A monorepo of five independent, **unofficial** VS Code extensions that extend
the Claude Code experience inside VS Code. Publisher id: `phoebechibi`.

| Dir (commit scope) | Package id | Role | Fragile? |
| --- | --- | --- | --- |
| `extensions/claude-context-panel` → `context-panel` | `phoebechibi.claude-context-panel` | Context breakdown, cost, Token Usage page, config editors | reads Claude Code transcripts and `state.vscdb` from disk |
| `extensions/claude-chat-kit` → `chat-kit` | `phoebechibi.claude-chat-kit` | Chat cards, restored history, turn rail, find, rewind, tool rows, highlighting, typography | **patches** the installed `anthropic.claude-code` bundle |
| `extensions/claude-ui-tweaks` → `ui-tweaks` | `phoebechibi.claude-ui-tweaks` | Session-manager UI tweaks | patches the webview bundle, the host `extension.js`, **and** VS Code's own workbench CSS |
| `extensions/claude-actions` → `actions` | `phoebechibi.claude-actions` | Commit messages, explanations, fixes, reviews, conflicts, terminal | spawns the Claude Code CLI; uses proposed `scm/inputBox` API |
| `extensions/claude-notify` → `notify` | `phoebechibi.claude-notify` | macOS notifications for finished tasks, permission prompts and questions; click focuses the existing project window | **owns** a Claude Code plugin and writes its marketplace/install records; reads VS Code `windowsState` |

Cross-cutting files (root `README*`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/`,
`NOTICE`, `.github/`, `.vscode/`, `scripts/`) take the scope `repo`.

## Non-negotiables

1. **One extension at a time.** There is no workspace tooling and no root
   `package.json`. Always `cd extensions/<name>` first; every npm command below
   is run from inside that directory. Never add root-level build tooling that
   tries to drive all five.
2. **Bilingual docs.** Any change to a `README.md` must be mirrored in the
   sibling `README.zh-CN.md` in the same commit. Same for what the READMEs say
   about a user-visible setting or command: the extensions carry no
   `package.nls*.json`, so the README pair *is* the bilingual surface, and an
   English-only setting description or command title in a README is a missing
   translation, not a style choice.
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
7. **Keep `SECURITY.md` and `NOTICE` truthful.** Whenever a change adds an
   outbound network call, a new disk write path, or a bundled third-party
   library, update `SECURITY.md`, root `NOTICE`, the extension's
   `third-party-licenses.txt` (full license text, not a summary), and both
   READMEs in the same change.

## Commands

Everything runs from inside an extension directory (Node 22 LTS matches CI).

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

Repo-wide check (run from the repository root):

```bash
node scripts/check-readme-images.mjs   # every README image reference and relative Markdown link resolves
```

README images use relative paths (`docs/images/x.png`), never absolute
`raw.githubusercontent.com` URLs: a private repository answers raw URLs with
404 for anonymous readers. `vsce`'s `--baseImagesUrl` rewrites the relative
paths to raw URLs inside the packaged README, so the VSIX and Marketplace copy
still works.

`scripts/verify-vsix.mjs` is *not* repo-wide: it reads `package.json` in the
current working directory, so run it from inside an extension directory after
packaging.

CI (`.github/workflows/ci.yml`) runs on Node 22 per extension: `npm ci` →
`typecheck` → `test` → `package` → `verify-vsix`, all with `--if-present`.
Mirror CI locally before pushing:

```bash
for e in claude-context-panel claude-chat-kit claude-ui-tweaks claude-actions claude-notify; do
  # claude-notify declares os: ["darwin"], so npm refuses it on Linux; CI and
  # this loop pass --force there, which skips the manifest check only.
  force=""; [ "$e" = claude-notify ] && [ "$(uname -s)" != "Darwin" ] && force="--force"
  (cd "extensions/$e" && npm ci $force && npm run typecheck --if-present \
    && npm test --if-present && npm run package \
    && node ../../scripts/verify-vsix.mjs) || echo "FAILED $e"
done
```

Release is tag-driven, one tag per extension, and the tag version must equal
`package.json`'s `version`:

```bash
git tag claude-chat-kit@0.13.39 && git push --tags
# → runs tests & verify-vsix → GitHub Release (.vsix) + Marketplace + Open VSX
#   (Marketplace is skipped automatically when package.json declares enabledApiProposals)
```

### Install into your own VS Code (required to see a change)

Non-patching extensions (`context-panel`, `actions`) can be launched via `F5`
using `.vscode/launch.json`. For patching extensions — and before shipping any
extension — install the packaged VSIX:

```bash
npm run compile && npm run package
code --install-extension ./*.vsix --force
# macOS fallback if `code` is not on PATH:
# "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" --install-extension ./*.vsix --force
# then run "Developer: Reload Window"
```

`--force` is mandatory (the version usually has not changed, so without it VS
Code no-ops). A missing `patched:` line in the Output panel almost always means
the reload was skipped, not that the patch failed.

Confirm a patch landed with the extension's own diagnostics:

| Extension | Command palette |
| --- | --- |
| `chat-kit` | `Chat Kit: Check Compatibility`, `Chat Kit: Doctor (Anchors, Generation, Backup)` |
| `ui-tweaks` | `UI Tweaks: Check Compatibility`, `UI Tweaks: Check and Repair Workbench Styles` |
| `notify` | `Claude Notify: Show Status`, `Claude Notify: Test Notification` |
| `chat-kit` / `ui-tweaks` | `... Disable and Restore Everything` — confirms marker removal and that the official panel still works |

Visual check without VS Code (`chat-kit`): `bash test/preview/shoot.sh` renders
the webview against a stand-in transcript in headless Chrome →
`test/preview/shot.png`. It copies `media/card-renderer.js` and
`media/chat-polish.js` into `test/preview/` first — those copies and the
screenshot are gitignored build output; never commit or hand-edit them.

## Definition of done

A runtime change is finished when:

1. `npm run typecheck` and `npm test` (where present) pass in the affected
   extension;
2. `npm run package` and `node ../../scripts/verify-vsix.mjs` pass;
3. the VSIX is installed into the real VS Code with `--force`, the window is
   reloaded, and the behaviour is observed there;
4. `package.json` `version` is bumped (semver against user-visible behaviour:
   `patch` = fix/polish/bundled-dep security fix, `minor` = new
   command/setting/view, `major` = breaking or a target-format rewrite) **and**
   the extension's `CHANGELOG.md` gains an entry under a dated
   `## [x.y.z] - YYYY-MM-DD` heading (`Added` / `Changed` / `Fixed`);
5. both `README.md` and `README.zh-CN.md` are updated if user-facing (including
   setting defaults), plus `SECURITY.md` / `NOTICE` if network/disk/third-party
   surface changed;
6. the commit contains **only** source, `package.json` / `package-lock.json`,
   `CHANGELOG.md` and docs — never `.vsix`, `dist/` or generated `media/`
   bundles.

Pure docs, CI, or `devDependencies`-only commits do not need a version bump.

## Commit convention

This repository uses [Conventional Commits](https://www.conventionalcommits.org/).
Older commits predating this file are prose-only; new commits must be parseable:

```
<type>(<scope>)[!]: <imperative summary, ≤72 chars>

<body — why, what was observed before, what changed; wrap at ~76 chars>

<footer — optional>
```

**Types:** `feat` · `fix` · `refactor` · `perf` · `docs` · `test` · `build`
(toolchain/deps/manifest) · `ci` · `chore` · `revert`.

**Scopes:** `chat-kit` · `context-panel` · `ui-tweaks` · `actions` · `notify` ·
`repo`. Omit the scope only when a commit genuinely touches none of these.

**Rules:**

- Summary states the *effect*, not the technique; the body carries the
  mechanism. Imperative mood, no trailing period, lowercase after the colon,
  ≤72 chars, one extension per commit.
- **Version and generation bumps belong in the body of the feature/fix
  commit**, not in a standalone `chore`:
  `Bumps to 0.13.39; webview generation gen58; host case v12.`
- Breaking changes get `!` after the scope **and** a `BREAKING CHANGE:` footer
  explaining the migration.
- Body prose stays plain English, no marketing. Never use `--no-verify`, and
  never `git commit --amend` over a pushed commit.
- A `revert` is `revert(<scope>): <original summary>` with
  `This reverts commit <sha>.` in the body.

**Examples:**

```
fix(chat-kit): announce card support on every patched page

A brand-new conversation takes its session id from the CLI's init line
and never re-reads it through getSession, so the card bridges — installed
inside that wrapper — did not exist for the whole first turn.

Install the bridges when the page is patched instead, and let the host
name the session from the request's own channel.

Bumps to 0.11.60; webview generation gen56; host case v11.
```

```
refactor(chat-kit)!: anchor patches on structure, not minified names

A rename inside a future Claude Code build used to make the anchor match
itself, looping the "reload required" prompt. Anchors now match on
structure the minifier cannot touch.

BREAKING CHANGE: bundles patched by 0.11.x are not removed automatically.
Run `Chat Kit: Disable and Restore Everything` once, then reload.

Bumps to 0.12.0; webview generation gen59.
```

## Code conventions

- TypeScript, `target: ES2022`, `strict` with `noUnusedLocals` /
  `noUnusedParameters` / `noFallthroughCasesInSwitch`, `commonjs`,
  `types: ["node"]`; only `src/**` is type-checked (`media-src/` is not covered
  by `npm run typecheck`). Bundles are built by each extension's `esbuild.js`.
- Webview code (`media-src/`, `media/`) is framework-free vanilla JS/CSS.
  `media/` mixes **generated (gitignored)** and **hand-written (tracked)**
  files — check before staging:
  - Generated (gitignored, regenerated by `compile` / `vscode:prepublish`):
    `claude-context-panel/media/agent.js`,
    `claude-chat-kit/media/chat-polish.js`,
    `claude-chat-kit/media/ledger-panel.js`,
    `claude-ui-tweaks/media/session-tweaks.js`. Never force-add one.
  - Hand-written (tracked): `claude-chat-kit/media/card-renderer.js`,
    `claude-chat-kit/media/third-party-licenses.txt`,
    `claude-context-panel/media/third-party-licenses.txt`.
- VS Code theming: use `--vscode-*` CSS variables and theme tokens. No
  hard-coded colours, one-off font stacks, or toolbars wrapping onto a second
  row.
- Patch marker strings are load-bearing. When changing a patch block in
  `chat-kit` or `ui-tweaks`, bump the generation markers (`PATCH_GEN`,
  `HOST_CASE_VERSION`, `HOST_GEN`) and name them in the commit body. Keep
  removal matched by catch-all regex (`cc-changed-files-card-gen\d+`), never an
  enumerated list of past generations.
- `node:sqlite` (Node 22.5+, `context-panel`) opens VS Code's state databases
  **read-only in place**; never write them, and retry past short write-locks.
- No `console.log` in shipped paths: write diagnostics to the extension's
  Output channel (or a file when transcript-level logging is requested).
- Transpile-free Node tests live in `test/*.test.js` and run against hand-rolled
  DOM / `vscode` stubs in `test/.artifacts`. Add a suite alongside any
  patch-logic change.
- Match surrounding style: ~76–80 column prose wrapping, no whitespace churn on
  untouched lines.

## Things that will get a change rejected

- A commit without a type/scope, or with a summary over 72 characters.
- A commit that bumps a version without updating `CHANGELOG.md`.
- A README edit that only touches one language.
- A new network call or bundled dependency missing from `SECURITY.md` / `NOTICE`.
- A "fix" keyed on a minified identifier that will rename next release.
- Source that compiles but was never installed into real VS Code.
- A second copy of `chat-kit` / `ui-tweaks` left active after a version change.
- A root `package.json` or workspace tooling added "for convenience".
- Describing pixels you have not actually inspected in an image.

## Quick checklist

```
[ ] cd extensions/<one> first — no cross-extension edits in one commit
[ ] npm run typecheck && npm test (if present) pass
[ ] npm run package && node ../../scripts/verify-vsix.mjs pass
[ ] installed with --force, window reloaded, behaviour observed (runtime changes)
[ ] version bumped + CHANGELOG.md entry under a dated heading (runtime changes)
[ ] README.md and README.zh-CN.md both updated (user-facing changes)
[ ] SECURITY.md / NOTICE / third-party-licenses.txt updated (if surface changed)
[ ] patch generation markers bumped and named in the commit body
[ ] commit message: <type>(<scope>): <imperative ≤72> + why-body
[ ] no dist/, *.vsix, *.ccbak or generated media/ files staged
```
