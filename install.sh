#!/usr/bin/env bash
# Installs translate-selection and assigns a GNOME hotkey.
# Safe to re-run: nothing gets duplicated.
set -euo pipefail

BINDING="${1:-<Super>t}"
SRC="$(cd "$(dirname "$0")" && pwd)/translate-selection"
DEST="$HOME/.local/bin/translate-selection"

chmod +x "$SRC"
mkdir -p "$HOME/.local/bin"
ln -sf "$SRC" "$DEST"

SCHEMA=org.gnome.settings-daemon.plugins.media-keys
KEY_PATH=/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/select-translate/
REL="$SCHEMA.custom-keybinding:$KEY_PATH"

current="$(gsettings get $SCHEMA custom-keybindings)"
if [[ "$current" != *"$KEY_PATH"* ]]; then
  if [[ "$current" == "@as []" || "$current" == "[]" ]]; then
    new="['$KEY_PATH']"
  else
    new="${current%]}, '$KEY_PATH']"
  fi
  gsettings set $SCHEMA custom-keybindings "$new"
fi

gsettings set "$REL" name "Translate selected text"
gsettings set "$REL" command "$DEST"
gsettings set "$REL" binding "$BINDING"

echo "Done: $DEST, hotkey $BINDING"
