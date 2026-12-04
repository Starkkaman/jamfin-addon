#!/usr/bin/with-contenv sh
# Jamfin add-on start script (no bashio). with-contenv: the base image runs s6 (/init), which hides the container's
# environment (SUPERVISOR_TOKEN) from services unless they ask for it. Options come from /data/options.json
# (written by the Supervisor).
set -e

OPTIONS=/data/options.json
LOG_LEVEL=info
JELLYFIN_URL=
GUEST_USER=
if [ -f "$OPTIONS" ]; then
  LOG_LEVEL=$(jq -r '.log_level // "info"' "$OPTIONS" 2>/dev/null || echo info)
  JELLYFIN_URL=$(jq -r '.jellyfin_url // ""' "$OPTIONS" 2>/dev/null || echo)
  GUEST_USER=$(jq -r '.guest_user // ""' "$OPTIONS" 2>/dev/null || echo)
fi

export JAMFIN_LOG_LEVEL="$LOG_LEVEL"
export JAMFIN_JELLYFIN_URL="$JELLYFIN_URL"
export JAMFIN_GUEST_USER="$GUEST_USER"
export JAMFIN_DATA=/data
export JAMFIN_PORT=8099
export JAMFIN_WEB_DIR=/app/web/dist
# SUPERVISOR_TOKEN is provided by the Supervisor (homeassistant_api: true). Dev mode (JAMFIN_DEV=1) is never set here.

exec node /app/server/dist/index.js
