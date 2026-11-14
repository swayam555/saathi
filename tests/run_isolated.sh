#!/bin/bash
# Runs the end-to-end tests inside an invisible GNOME session (gnome-shell --headless):
# its own screen, keyboard, D-Bus and runtime dir. Nothing appears on your screen.
#   tests/run_isolated.sh                 run the Playwright e2e suite
#   tests/run_isolated.sh --cmd CMD ...   run any command inside the invisible session
set -u
HERE="$(cd "$(dirname "$(readlink -f "$0")")/.." && pwd)"
PY=/usr/bin/python3

if [ "${1:-}" != "--inner" ]; then
  for v in $(env | grep -oE '^[A-Z_]+_VSCODE_SNAP_ORIG'); do
    o=${v%_VSCODE_SNAP_ORIG}; val="${!v}"; if [ -z "$val" ]; then unset "$o"; else export "$o=$val"; fi; unset "$v"
  done
  unset GSETTINGS_SCHEMA_DIR GTK_EXE_PREFIX GTK_PATH GIO_MODULE_DIR GTK_IM_MODULE_FILE LOCPATH
  RUN="$(mktemp -d /tmp/saathi-e2e.XXXXXX)"
  chmod 700 "$RUN"
  dbus-run-session -- bash "$0" --inner "$RUN" "$@"
  rc=$?
  # stop anything that still belongs to the invisible session
  for p in $(pgrep -u "$(id -u)"); do
    { tr "\0" "\n" < "/proc/$p/environ"; } 2>/dev/null | grep -qx "XDG_RUNTIME_DIR=$RUN" && kill "$p" 2>/dev/null
  done
  rm -rf "$RUN"
  exit $rc
fi

shift
RUN="$1"; shift
export XDG_RUNTIME_DIR="$RUN"
unset DISPLAY WAYLAND_DISPLAY
# Every GNOME setting written in this session goes to a throwaway dconf database, never
# to the real desktop's (~/.config/dconf/user). (The e2e tests also use a fake gsettings.)
DCONF_DB="saathi-e2e-$$"
printf 'user-db:%s\n' "$DCONF_DB" > "$RUN/dconf.profile"
export DCONF_PROFILE="$RUN/dconf.profile" GSETTINGS_BACKEND=dconf
trap 'rm -f "$HOME/.config/dconf/$DCONF_DB"' EXIT
$PY "$HERE/tests/fake_systemd.py" &   # lets gnome-shell start its X11 services
SYSTEMD_PID=$!
sleep 0.5
before="$(ls /tmp/.X11-unix)"
gnome-shell --headless --wayland --virtual-monitor 1280x800 --wayland-display wl-saathi-test \
  > "$RUN/shell.log" 2>&1 &
SHELL_PID=$!
for _ in $(seq 80); do [ -S "$RUN/wl-saathi-test" ] && break; sleep 0.25; done
for _ in $(seq 40); do
  new="$(comm -13 <(echo "$before" | sort) <(ls /tmp/.X11-unix | sort) | head -1)"
  [ -n "$new" ] && break; sleep 0.25
done
if [ ! -S "$RUN/wl-saathi-test" ] || [ -z "$new" ]; then
  echo "invisible GNOME session did not start; see $RUN/shell.log"; cat "$RUN/shell.log" | tail -20; kill $SHELL_PID; exit 1
fi
export WAYLAND_DISPLAY=wl-saathi-test DISPLAY=":${new#X}" SAATHI_ISOLATED=1
for _ in $(seq 20); do
  auth="$(ls "$RUN"/.mutter-Xwaylandauth.* 2>/dev/null | head -1)"; [ -n "$auth" ] && break; sleep 0.25
done
export XAUTHORITY="$auth"
sleep 2
# A headless GNOME screen has no keyboard, so windows never get keyboard focus.
# Keep a virtual keyboard plugged in (a remote-desktop session) and leave the overview.
$PY - <<'PY' &
import time
from gi.repository import Gio, GLib
bus = Gio.bus_get_sync(Gio.BusType.SESSION)
rd = "org.gnome.Mutter.RemoteDesktop"
sp = bus.call_sync(rd, "/org/gnome/Mutter/RemoteDesktop", rd, "CreateSession", None, None, 0, 5000, None).unpack()[0]
S = rd + ".Session"
bus.call_sync(rd, sp, S, "Start", None, None, 0, 5000, None)
time.sleep(1)
for down in (True, False):
    bus.call_sync(rd, sp, S, "NotifyKeyboardKeysym", GLib.Variant("(ub)", (0xff1b, down)), None, 0, 5000, None)
while True:
    time.sleep(3600)
PY
KEYBOARD_PID=$!
sleep 1
cd "$HERE"
if [ "${1:-}" = "--cmd" ]; then
  shift; "$@"; rc=$?
else
  SAATHI_E2E=1 npx playwright test -c tests/e2e/playwright.config.js "$@"; rc=$?
fi
kill $KEYBOARD_PID $SHELL_PID $SYSTEMD_PID 2>/dev/null
wait $SHELL_PID 2>/dev/null
exit $rc
