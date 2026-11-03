#!/usr/bin/env bash
# Node suites for the session-tab cap. No VS Code needed: the policy module is
# compiled to test/.artifacts and evaluated directly.
#
#   bash test/run.sh            # everything
#   bash test/run.sh select     # only suites whose name matches "select"
set -uo pipefail
cd "$(dirname "$0")" || exit 1
mkdir -p .artifacts

ESBUILD="../node_modules/.bin/esbuild"
[ -x "$ESBUILD" ] || { echo "esbuild missing: npm install first"; exit 1; }

# The policy and title modules have no `vscode` import, so they bundle standalone.
"$ESBUILD" ../src/session-tabs/select.ts --format=cjs --platform=node \
  --outfile=.artifacts/select.js --log-level=error || exit 1
"$ESBUILD" ../src/session-titles.ts --format=cjs --platform=node \
  --outfile=.artifacts/titles.js --log-level=error || exit 1
"$ESBUILD" ../src/session-tabs/turn.ts --format=cjs --platform=node \
  --outfile=.artifacts/turn.js --log-level=error || exit 1
# Blank-tab detection imports the title matcher, so it is bundled rather than
# transpiled one file at a time.
"$ESBUILD" ../src/session-tabs/blank.ts --bundle --format=cjs --platform=node \
  --outfile=.artifacts/blank.js --log-level=error || exit 1
# The host splice is pure string work over the official extension.js.
"$ESBUILD" ../src/session-patch/host.ts --format=cjs --platform=node \
  --outfile=.artifacts/host.js --log-level=error || exit 1
# The session-tweaks payload is a browser IIFE appended to the official
# webview bundle; the panel suite evaluates it against a hand-rolled DOM.
"$ESBUILD" ../media-src/session-tweaks.ts --bundle --format=iife --platform=browser \
  --outfile=.artifacts/session-tweaks.js --log-level=error || exit 1

filter="${1:-}"
fail=0
for f in *.test.js; do
  [ -n "$filter" ] && case "$f" in *"$filter"*) ;; *) continue ;; esac
  printf '%-24s ' "$f"
  if node "$f" > ".artifacts/$f.log" 2>&1; then
    echo "OK"
  else
    echo "FAIL"
    sed -n '1,40p' ".artifacts/$f.log"
    fail=1
  fi
done

[ "$fail" -eq 0 ] && echo "all suites passed" || echo "FAILURES (see test/.artifacts)"
exit "$fail"
