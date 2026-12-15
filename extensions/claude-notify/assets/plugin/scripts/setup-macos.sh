#!/bin/bash
# claude-notify · macOS 一次性安装脚本（幂等，可重复执行）
#
# 做四件事：
#   1. 把换标版 Claude Notifier for VS Code.app 装到 /Applications（点击回调要求 .app 必须在该位置）
#   2. 注册 LaunchServices，并清掉可能存在的 quarantine 标记
#   3. 检查通知授权；未授权时打开系统设置并提示手动允许
#   4. 失败时给出可复制的命令，不做静默降级
set -euo pipefail

PLUGIN_DIR="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$PLUGIN_DIR/assets/Claude Notifier for VS Code.app"
DST="/Applications/Claude Notifier for VS Code.app"
OLD="/Applications/Claude Notifier.app"
TN="$DST/Contents/MacOS/terminal-notifier"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

# 旧版叫 Claude Notifier.app，bundle id 相同：两份同时存在时 LaunchServices 可能
# 唤起旧的一份。安装前把它移入废纸篓（可恢复），并注销。
if [ -d "$OLD" ]; then
  osascript -e 'tell application "Finder" to delete POSIX file "/Applications/Claude Notifier.app"' >/dev/null 2>&1 \
    || rm -rf "$OLD"
  "$LSREGISTER" -u "$OLD" >/dev/null 2>&1 || true
  echo "已移除旧版 $OLD"
fi

if [ ! -d "$SRC" ]; then
  echo "找不到模板应用：$SRC" >&2
  exit 1
fi

# AppleScript 字符串里的单引号转义，用于管理员权限的兜底路径。
as_quote() { printf "%s" "$1" | sed "s/'/'\\\\''/g"; }

install_app() {
  if [ -e "$DST" ]; then
    rm -rf "$DST"
  fi
  cp -R "$SRC" "$DST"
}

if install_app 2>/dev/null; then
  echo "已安装 $DST"
else
  echo "$DST 需要管理员权限，正在请求授权…"
  SRC_Q="$(as_quote "$SRC")"
  DST_Q="$(as_quote "$DST")"
  osascript -e "do shell script \"rm -rf '$DST_Q' && ditto '$SRC_Q' '$DST_Q'\" with administrator privileges"
  echo "已安装 $DST（管理员权限）"
fi

chmod +x "$TN" 2>/dev/null || true
xattr -dr com.apple.quarantine "$DST" 2>/dev/null || true

"$LSREGISTER" "$DST" >/dev/null 2>&1 || true
echo "已注册 LaunchServices"

AUTH=$("$TN" -diagnose 2>/dev/null | grep -E "^\s*authorization" | awk '{print $2}' || true)
if [ "$AUTH" = "authorized" ]; then
  echo "通知权限：已授权 ✅"
else
  echo "通知权限：未授权（当前：${AUTH:-unknown}）"
  open "x-apple.systempreferences:com.apple.Notifications-Settings.extension" || true
  cat <<'EOF'

请在刚打开的「系统设置 → 通知」里找到 Claude Notifier for VS Code，打开“允许通知”。
（ad-hoc 签名的应用不会弹系统授权框，只能手动开一次。）
之后可运行验证：
  "/Applications/Claude Notifier for VS Code.app/Contents/MacOS/terminal-notifier" \
    -title "Claude" -message "测试通知" -sound Hero
EOF
fi
