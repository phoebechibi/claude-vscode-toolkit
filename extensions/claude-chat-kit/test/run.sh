#!/usr/bin/env bash
# Node suites for the patch logic. No VS Code needed: the bundles are compiled
# to test/.artifacts and evaluated against hand-rolled DOM / vscode stubs.
#
#   bash test/run.sh            # everything
#   bash test/run.sh rail       # only suites whose name matches "rail"
set -uo pipefail
cd "$(dirname "$0")" || exit 1
mkdir -p .artifacts

ESBUILD="../node_modules/.bin/esbuild"
[ -x "$ESBUILD" ] || { echo "esbuild missing: npm install first"; exit 1; }

# Two entry points: the extension itself (patch + decorations + doctor) and the
# plugin sync (used by the decorations suite for claudeHome()).
"$ESBUILD" ../src/extension.ts --format=cjs --platform=node \
  --outfile=.artifacts/extension.js --log-level=error || exit 1
"$ESBUILD" ../src/plugin-sync.ts --format=cjs --platform=node \
  --outfile=.artifacts/plugin-sync.js --log-level=error || exit 1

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
