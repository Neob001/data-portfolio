#!/bin/zsh
# Install (or remove) the macOS launchd job that runs workday_local.sh on the owner's Mac (owner OK 2026-11-30).
#
#   scripts/jobs_index/install_launchd.sh            # write ~/Library/LaunchAgents/com.factpipe.workday-local.plist and load it
#   scripts/jobs_index/install_launchd.sh --remove   # unload and delete it
#
# Why launchd instead of a Claude scheduled task: the task only ran when the Mac was awake with the Claude app open at
# 17:00 JST, and its session ended right after starting the script, so missed or failed runs went unnoticed (no push
# 11-21..25 and 11-27..29). launchd needs no app, runs a missed time once after the Mac wakes, and logs every result.
#
# Schedule: 13:00 and 17:00 local time, every day. The script's --if-due skips when it pushed < 20 h ago and during
# Workday's Saturday maintenance window, so it pushes at most once a day. Every result line (OK / FAIL / SKIP, with a
# UTC timestamp) is appended to ~/Library/Caches/factpipe-workday/history.log.
set -eu
LABEL=com.factpipe.workday-local
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
SCRIPT=${0:A:h}/workday_local.sh
WORK=${WORKDAY_LOCAL_DIR:-$HOME/Library/Caches/factpipe-workday}
NODE_DIR=${$(command -v node):h}

launchctl bootout "gui/$UID/$LABEL" 2>/dev/null || true
if [[ "${1:-}" == "--remove" ]]; then rm -f "$PLIST"; print "removed $LABEL"; exit 0; fi

[[ -x "$SCRIPT" ]] || { print "not executable: $SCRIPT"; exit 1; }
[[ -n "$NODE_DIR" ]] || { print "node not found on PATH"; exit 1; }
mkdir -p "$WORK" "${PLIST:h}"
x() { print -r -- "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }   # XML-escape
CMD="print -n \"\$(date -u +%Y-%m-%dT%H:%M:%SZ) \"; exec /usr/bin/caffeinate -i \"$SCRIPT\" --if-due"
cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/zsh</string><string>-c</string><string>$(x "$CMD")</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>$(x "$NODE_DIR"):/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>StartCalendarInterval</key>
  <array>
    <dict><key>Hour</key><integer>13</integer><key>Minute</key><integer>0</integer></dict>
    <dict><key>Hour</key><integer>17</integer><key>Minute</key><integer>0</integer></dict>
  </array>
  <key>StandardOutPath</key><string>$(x "$WORK/history.log")</string>
  <key>StandardErrorPath</key><string>$(x "$WORK/history.log")</string>
  <key>RunAtLoad</key><false/>
</dict>
</plist>
EOF
plutil -lint "$PLIST" >/dev/null
launchctl bootstrap "gui/$UID" "$PLIST"
print "installed $LABEL: 13:00 + 17:00 daily -> $SCRIPT --if-due (log: $WORK/history.log)"
