#!/usr/bin/with-contenv sh
# Jamfin add-on start script (no bashio). with-contenv: the base image runs s6 (/init), which hides the container's
# environment (SUPERVISOR_TOKEN) from services unless they ask for it. Options come from /data/options.json
# (written by the Supervisor).
set -e

OPTIONS=/data/options.json
LOG_LEVEL=info
JELLYFIN_URL=
GUEST_USER=
GUEST_BASE_URL=
GUEST_TRUSTED_PROXY=
if [ -f "$OPTIONS" ]; then
  LOG_LEVEL=$(jq -r '.log_level // "info"' "$OPTIONS" 2>/dev/null || echo info)
  JELLYFIN_URL=$(jq -r '.jellyfin_url // ""' "$OPTIONS" 2>/dev/null || echo)
  GUEST_USER=$(jq -r '.guest_user // ""' "$OPTIONS" 2>/dev/null || echo)
  GUEST_BASE_URL=$(jq -r '.guest_base_url // ""' "$OPTIONS" 2>/dev/null || echo)
  GUEST_TRUSTED_PROXY=$(jq -r '.guest_trusted_proxy // ""' "$OPTIONS" 2>/dev/null || echo)
fi

export JAMFIN_LOG_LEVEL="$LOG_LEVEL"
export JAMFIN_JELLYFIN_URL="$JELLYFIN_URL"
export JAMFIN_GUEST_USER="$GUEST_USER"
export JAMFIN_DATA=/data
export JAMFIN_PORT=8099
# Movie night guest links (outside ingress; only /j/ routes, only one-night link tokens).
export JAMFIN_GUEST_PORT=8098
export JAMFIN_GUEST_BASE_URL="$GUEST_BASE_URL"
export JAMFIN_GUEST_TRUSTED_PROXY="$GUEST_TRUSTED_PROXY"
export JAMFIN_WEB_DIR=/app/web/dist
# SUPERVISOR_TOKEN is provided by the Supervisor (homeassistant_api: true). Dev mode (JAMFIN_DEV=1) is never set here.

exec node /app/server/dist/index.js
