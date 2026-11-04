#!/bin/bash
# claude-notify · 卸载通知应用（移入废纸篓，可恢复；并注销 LaunchServices）
# 注意：先在 Claude Code 里 /plugin 禁用或卸载本插件，再跑本脚本。
set -euo pipefail

DST="/Applications/Claude Notifier.app"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

if [ -d "$DST" ]; then
  osascript -e 'tell application "Finder" to delete POSIX file "/Applications/Claude Notifier.app"' >/dev/null
  "$LSREGISTER" -u "$DST" >/dev/null 2>&1 || true
  echo "Claude Notifier.app 已移入废纸篓并注销。"
else
  echo "未发现 $DST，无需处理。"
fi
echo "如需清除通知授权残留：tccutil reset UserNotification fr.julienxx.oss.terminal-notifier.claude"
