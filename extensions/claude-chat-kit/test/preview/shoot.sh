#!/usr/bin/env bash
# Screenshot the rail against a stand-in transcript (no VS Code needed).
#   bash test/preview/shoot.sh              -> preview/shot.png
#   bash test/preview/shoot.sh "?n=60&cut=3"
set -euo pipefail
cd "$(dirname "$0")"
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
cp ../../media/card-renderer.js ../../media/chat-polish.js .
"$CHROME" --headless --disable-gpu --hide-scrollbars --force-device-scale-factor=2 \
  --window-size=760,620 --virtual-time-budget=4000 --screenshot=shot.png \
  "file://$PWD/index.html${1:-}" >/dev/null 2>&1
echo "wrote $(pwd)/shot.png"
