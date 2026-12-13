#!/usr/bin/env bash
# Удаляет горячую клавишу и ссылку в ~/.local/bin. Папка проекта остаётся.
set -euo pipefail

SCHEMA=org.gnome.settings-daemon.plugins.media-keys
KEY_PATH=/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/select-translate/

current="$(gsettings get $SCHEMA custom-keybindings)"
new="$(printf '%s' "$current" | sed "s#, '$KEY_PATH'##; s#'$KEY_PATH', ##; s#'$KEY_PATH'##")"
[[ "$new" == "[]" ]] && new="@as []"
gsettings set $SCHEMA custom-keybindings "$new"
gsettings reset-recursively "$SCHEMA.custom-keybinding:$KEY_PATH" 2>/dev/null || true

rm -f "$HOME/.local/bin/translate-selection"
echo "Удалено"
