#!/bin/zsh
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="local.claude-task-runner"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
NODE_BIN="$(command -v node)"

mkdir -p "$HOME/Library/LaunchAgents" "$APP_DIR/logs"

# launchd agents start with a minimal environment that does NOT include the
# shell's proxy variables. In geo-restricted regions the Anthropic API rejects
# direct (un-proxied) requests with "403 Request not allowed", so any claude/
# codex task the daemon spawns fails even though `claude auth status` passes.
# Capture the current shell's proxy settings (like PATH below) so spawned tasks
# inherit them. Only emit keys that are actually set to avoid clobbering a
# direct-capable setup with empty values.
PROXY_ENV=""
for var in http_proxy https_proxy all_proxy no_proxy HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY; do
  val="${(P)var:-}"
  [[ -n "$val" ]] && PROXY_ENV+="    <key>$var</key>
    <string>$val</string>
"
done

cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE_BIN</string>
    <string>$APP_DIR/server.js</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$APP_DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PORT</key>
    <string>4321</string>
    <key>PATH</key>
    <string>$PATH</string>
$PROXY_ENV  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$APP_DIR/logs/daemon.out.log</string>
  <key>StandardErrorPath</key>
  <string>$APP_DIR/logs/daemon.err.log</string>
</dict>
</plist>
PLIST

launchctl unload "$PLIST" >/dev/null 2>&1 || true
launchctl load "$PLIST"

echo "Installed $LABEL"
echo "Dashboard: http://localhost:4321"
