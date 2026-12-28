#!/usr/bin/env bash
# Turns a Raspberry Pi (Raspberry Pi OS with desktop) into a wall screen for the Claude Deck
# dashboard. Run it ON THE PI, as the desktop user, with the dashboard link from `npm run urls`:
#
#   curl -fsSL http://<mac>.local:4777/pi-kiosk.sh | bash -s -- "http://<mac>.local:4777/?key=<viewToken>&view=netz"
#
# The deck server hands this file out itself, so nothing has to be copied to the Pi.
# Run it again with another link to change what the screen shows.
#
# What it does:
#   - installs Chromium if it is missing
#   - writes ~/.local/bin/claude-deck-kiosk: waits until the Mac answers, then opens the link full screen
#   - starts that at login (labwc autostart and XDG autostart; a lock keeps it to one browser)
#   - turns on desktop autologin and turns off screen blanking (raspi-config)
#
# Undo: remove ~/.local/bin/claude-deck-kiosk, ~/.config/autostart/claude-deck-kiosk.desktop and the
# claude-deck-kiosk line in ~/.config/labwc/autostart.
set -euo pipefail

URL="${1:-}"
if [[ ! "$URL" =~ ^https?://[^/]+ ]]; then
  echo "Usage: pi-kiosk.sh \"http://<mac>.local:4777/?key=<viewToken>&view=netz\"" >&2
  exit 2
fi
[[ "$URL" == *"key="* ]] || echo "Note: the link has no key=…; the dashboard will ask for one." >&2
BASE="$(printf '%s' "$URL" | sed -E 's#^(https?://[^/]+).*#\1#')"

if [[ "$(id -u)" -eq 0 ]]; then
  echo "Run this as the desktop user, not as root (it asks for sudo where needed)." >&2
  exit 2
fi

BROWSER="$(command -v chromium || command -v chromium-browser || true)"
if [[ -z "$BROWSER" ]]; then
  echo "Installing Chromium…"
  sudo apt-get update -qq
  sudo apt-get install -y chromium || sudo apt-get install -y chromium-browser
  BROWSER="$(command -v chromium || command -v chromium-browser)"
fi
command -v curl >/dev/null || sudo apt-get install -y curl

# --- launcher ------------------------------------------------------------------
LAUNCHER="$HOME/.local/bin/claude-deck-kiosk"
mkdir -p "$(dirname "$LAUNCHER")"
( umask 077; cat > "$LAUNCHER" <<EOF
#!/usr/bin/env bash
# Written by pi-kiosk.sh. Opens the Claude Deck dashboard full screen.
URL='$URL'
BASE='$BASE'
# only one browser, however often the desktop starts this
exec 9>"\${XDG_RUNTIME_DIR:-/tmp}/claude-deck-kiosk.lock"
flock -n 9 || exit 0
# Chromium does not retry a page that failed to load: wait until the Mac answers
until curl -fsS -m 3 "\$BASE/api/health" >/dev/null 2>&1; do sleep 5; done
exec '$BROWSER' --kiosk --noerrdialogs --disable-infobars --no-first-run \\
  --disable-session-crashed-bubble --hide-crash-restore-bubble --disable-features=Translate \\
  --password-store=basic --autoplay-policy=no-user-gesture-required "\$URL"
EOF
)
chmod 700 "$LAUNCHER"

# --- start at login --------------------------------------------------------------
mkdir -p "$HOME/.config/autostart" "$HOME/.config/labwc"
cat > "$HOME/.config/autostart/claude-deck-kiosk.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Claude Deck Kiosk
Exec=$LAUNCHER
X-GNOME-Autostart-enabled=true
EOF
LABWC="$HOME/.config/labwc/autostart"
touch "$LABWC"
grep -q 'claude-deck-kiosk' "$LABWC" || echo "$LAUNCHER &" >> "$LABWC"

# --- autologin, no screen blanking -------------------------------------------------
if command -v raspi-config >/dev/null; then
  sudo raspi-config nonint do_boot_behaviour B4 || echo "Could not set desktop autologin: set it in raspi-config (System Options)." >&2
  sudo raspi-config nonint do_blanking 1 || echo "Could not turn off screen blanking: set it in raspi-config (Display Options)." >&2
else
  echo "raspi-config not found: turn on desktop autologin and turn off screen blanking by hand." >&2
fi

if curl -fsS -m 3 "$BASE/api/health" >/dev/null 2>&1; then
  echo "The Mac answers at $BASE."
else
  echo "The Mac does not answer at $BASE right now; the screen waits until it does." >&2
fi
echo "Done. Restart with: sudo reboot"
