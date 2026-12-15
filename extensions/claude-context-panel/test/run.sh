#!/usr/bin/env bash
# Node suite for the timing figures. No VS Code needed: scanner.ts is compiled
# to test/.artifacts, and every transcript it reads is written to a temporary
# directory, so nothing here touches ~/.claude or the real state db.
#
#   bash test/run.sh            # everything
#   bash test/run.sh timing     # only suites whose name matches "timing"
set -uo pipefail
cd "$(dirname "$0")" || exit 1
mkdir -p .artifacts

ESBUILD="../node_modules/.bin/esbuild"
[ -x "$ESBUILD" ] || { echo "esbuild missing: npm install first"; exit 1; }

"$ESBUILD" ../src/scanner.ts --format=cjs --platform=node --bundle \
  --outfile=.artifacts/scanner.js --log-level=error || exit 1

filter="${1:-}"
fail=0
for f in *.test.js; do
  [ -n "$filter" ] && case "$f" in *"$filter"*) ;; *) continue ;; esac
  printf '%-24s ' "$f"
  if node "$f" > ".artifacts/$f.log" 2>&1; then
    echo "OK"
  else
    echo "FAIL"
    sed -n '1,60p' ".artifacts/$f.log"
    fail=1
  fi
done

exit $fail
