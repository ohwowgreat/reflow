#!/bin/bash
# One-time installer for automated publishing on macOS.
#
# Registers auto-sync.mjs as a launchd user agent that runs every day at a
# fixed hour (default: schedule.hour from wiki-site.config.json, falling back
# to 18:00). If the Mac is asleep at that time, launchd runs the job when it
# next wakes. Re-running this script replaces the job, so use it to change the
# hour too.
#
#   ./install-autosync.sh        # publish daily at the configured hour
#   ./install-autosync.sh 7      # publish daily at 07:00
#
# Prerequisite (once): put the model API key in the macOS Keychain so the job
# can read it without any shell profile. The service name must match the
# config's provider.apiKeyEnv (the installer prints the exact command).
#
# To uninstall:
#   launchctl unload ~/Library/LaunchAgents/com.course-site.<name>.plist
#   rm ~/Library/LaunchAgents/com.course-site.<name>.plist

set -euo pipefail

REPO="$(cd "$(dirname "$0")" && pwd)"
NAME="$(basename "$REPO")"
PLIST="$HOME/Library/LaunchAgents/com.course-site.$NAME.plist"
LOG="$HOME/Library/Logs/course-site-$NAME.log"

NODE="$(PATH="/opt/homebrew/bin:/usr/local/bin:$PATH" command -v node)" || {
  echo "node not found — install Node 22+ first" >&2
  exit 1
}

CONFIG_HOUR="$("$NODE" -e 'import("./config.mjs").then(m=>m.loadConfig()).then(c=>console.log(c.schedule.hour)).catch(()=>console.log(18))' 2>/dev/null || echo 18)"
HOUR="${1:-$CONFIG_HOUR}"
KEY_ENV="$("$NODE" -e 'import("./config.mjs").then(m=>m.loadConfig()).then(c=>console.log(c.provider.apiKeyEnv)).catch(()=>console.log("ANTHROPIC_API_KEY"))' 2>/dev/null || echo ANTHROPIC_API_KEY)"

mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"

cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.course-site.$NAME</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NODE</string>
    <string>$REPO/auto-sync.mjs</string>
  </array>
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key><integer>$HOUR</integer>
    <key>Minute</key><integer>0</integer>
  </dict>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF

launchctl unload "$PLIST" 2>/dev/null || true
launchctl load "$PLIST"

echo "Installed: the site publishes itself daily at $(printf '%02d' "$HOUR"):00."
echo "  Log:        $LOG"
echo "  Test now:   launchctl start com.course-site.$NAME"
echo "  Uninstall:  launchctl unload $PLIST && rm $PLIST"

if ! security find-generic-password -s "$KEY_ENV" -w >/dev/null 2>&1; then
  echo ""
  echo "⚠ No $KEY_ENV in the Keychain yet. Add it once with:"
  echo "  security add-generic-password -U -a \"\$USER\" -s $KEY_ENV -w '<your api key>'"
fi
