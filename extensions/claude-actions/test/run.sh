#!/usr/bin/env bash
# Node suites for the parts that do not touch VS Code: argv.json editing,
# commit-message prompting, and git diff collection.
#
#   bash test/run.sh              # everything
#   bash test/run.sh argv         # only suites whose name matches "argv"
set -uo pipefail
cd "$(dirname "$0")" || exit 1
mkdir -p .artifacts

ESBUILD="../node_modules/.bin/esbuild"
[ -x "$ESBUILD" ] || { echo "esbuild missing: npm install first"; exit 1; }

"$ESBUILD" ../src/argv.ts ../src/commit-prompt.ts ../src/git.ts ../src/text.ts \
  --format=cjs --platform=node --outdir=.artifacts --log-level=error || exit 1

filter="${1:-}"
fail=0
for f in *.test.js; do
  [ -n "$filter" ] && case "$f" in *"$filter"*) ;; *) continue ;; esac
  printf '%-28s ' "$f"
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
