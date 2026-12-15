#!/bin/bash
# claude-notify · 卸载通知应用（移入废纸篓，可恢复；并注销 LaunchServices）
# 注意：先在 Claude Code 里 /plugin 禁用或卸载本插件，再跑本脚本。
set -euo pipefail

DST="/Applications/Claude Notifier for VS Code.app"
OLD="/Applications/Claude Notifier.app"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

FOUND=0
for APP in "$DST" "$OLD"; do
  if [ -d "$APP" ]; then
    osascript -e "tell application \"Finder\" to delete POSIX file \"$APP\"" >/dev/null
    "$LSREGISTER" -u "$APP" >/dev/null 2>&1 || true
    echo "$APP 已移入废纸篓并注销。"
    FOUND=1
  fi
done

if [ "$FOUND" = 0 ]; then
  echo "未发现 $DST，无需处理。"
fi
echo "如需清除通知授权残留：tccutil reset UserNotification fr.julienxx.oss.terminal-notifier.claude"
