#!/bin/bash
# Installs Saathi for the current user: `saathi` command, app-menu entry and icon.
#   ./install.sh            install      ./install.sh --uninstall   remove
set -e
HERE="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
BIN="$HOME/.local/bin/saathi"
DESK="$HOME/.local/share/applications/saathi.desktop"
ICON="$HOME/.local/share/icons/hicolor/512x512/apps/saathi.png"
if [ "${1:-}" = "--uninstall" ]; then
  rm -f "$BIN" "$DESK" "$ICON"
  echo "Removed. Your sessions stay in ~/.config/Saathi (delete that folder to remove them)."
  exit 0
fi
[ -x "$HERE/node_modules/electron/dist/electron" ] || (cd "$HERE" && npm ci --omit=dev)
mkdir -p "$(dirname "$BIN")" "$(dirname "$DESK")" "$(dirname "$ICON")"
ln -sf "$HERE/bin/saathi" "$BIN"
cp "$HERE/assets/saathi.png" "$ICON"
cat > "$DESK" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Saathi
GenericName=AI meeting copilot
Comment=Live transcript, screen-aware answers and notes for meetings and interviews
Exec=$HERE/bin/saathi %U
Icon=saathi
Terminal=false
Categories=Office;Utility;
StartupWMClass=Saathi
Actions=assist;session;

[Desktop Action assist]
Name=Assist now
Exec=$HERE/bin/saathi --assist

[Desktop Action session]
Name=Start / stop listening
Exec=$HERE/bin/saathi --session
DESKTOP
update-desktop-database "$(dirname "$DESK")" >/dev/null 2>&1 || true
echo "Installed. Open Saathi from the app menu, or run: saathi"
