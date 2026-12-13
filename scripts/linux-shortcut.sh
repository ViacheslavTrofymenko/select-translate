#!/usr/bin/env bash
# Assigns a GNOME keyboard shortcut that runs `select-translate --translate`.
# On Wayland apps can't register global hotkeys themselves, so the desktop does it.
#
#   scripts/linux-shortcut.sh                      # Super+T → select-translate from PATH
#   scripts/linux-shortcut.sh '<Ctrl><Alt>y'       # a different combination
#   scripts/linux-shortcut.sh '<Super>t' /path/to/Select_Translate.AppImage
#   scripts/linux-shortcut.sh --remove             # remove the shortcut
# Safe to re-run: nothing gets duplicated.
set -euo pipefail

SCHEMA=org.gnome.settings-daemon.plugins.media-keys
KEY_PATH=/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/select-translate/
REL="$SCHEMA.custom-keybinding:$KEY_PATH"
current="$(gsettings get $SCHEMA custom-keybindings)"

if [[ "${1:-}" == "--remove" ]]; then
  new="$(printf '%s' "$current" | sed "s#, '$KEY_PATH'##; s#'$KEY_PATH', ##; s#'$KEY_PATH'##")"
  [[ "$new" == "[]" ]] && new="@as []"
  gsettings set $SCHEMA custom-keybindings "$new"
  gsettings reset-recursively "$REL" 2>/dev/null || true
  echo "Shortcut removed"
  exit 0
fi

BINDING="${1:-<Super>t}"
APP="${2:-$(command -v select-translate || true)}"
if [[ -z "$APP" || ! -x "$APP" ]]; then
  echo "select-translate not found. Install the .deb, or pass the path to the app as the 2nd argument." >&2
  exit 1
fi
APP="$(readlink -f "$APP")"

if [[ "$current" != *"$KEY_PATH"* ]]; then
  if [[ "$current" == "@as []" || "$current" == "[]" ]]; then
    new="['$KEY_PATH']"
  else
    new="${current%]}, '$KEY_PATH']"
  fi
  gsettings set $SCHEMA custom-keybindings "$new"
fi
gsettings set "$REL" name "Translate selected text"
gsettings set "$REL" command "\"'$APP' --translate\""
gsettings set "$REL" binding "$BINDING"
echo "Done: $BINDING runs $APP --translate"
