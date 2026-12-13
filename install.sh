#!/usr/bin/env bash
# Устанавливает translate-selection и назначает горячую клавишу в GNOME.
# Повторный запуск безопасен: ничего не дублируется.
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

gsettings set "$REL" name "Перевод выделенного текста"
gsettings set "$REL" command "$DEST"
gsettings set "$REL" binding "$BINDING"

echo "Готово: $DEST, горячая клавиша $BINDING"
