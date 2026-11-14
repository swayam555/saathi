"""Takes a silent full-screen screenshot on GNOME (Wayland or X11) and prints the PNG path.

GNOME Shell only answers org.gnome.Shell.Screenshot for a few well-known bus names. The
GNOME Screenshot app owns org.gnome.Screenshot for this, so this helper does the same
(no dialog, no flash, no sound).   usage: gnome_screenshot.py OUT.png
"""
import sys

from gi.repository import Gio, GLib

out = sys.argv[1]
bus = Gio.bus_get_sync(Gio.BusType.SESSION)
reply = bus.call_sync("org.freedesktop.DBus", "/org/freedesktop/DBus", "org.freedesktop.DBus",
                      "RequestName", GLib.Variant("(su)", ("org.gnome.Screenshot", 4)),
                      GLib.VariantType("(u)"), 0, 3000, None)
if reply.unpack()[0] not in (1, 4):  # primary owner / already owner
    sys.exit("org.gnome.Screenshot is taken by another program")
ok, path = bus.call_sync("org.gnome.Shell.Screenshot", "/org/gnome/Shell/Screenshot",
                         "org.gnome.Shell.Screenshot", "Screenshot",
                         GLib.Variant("(bbs)", (False, False, out)),
                         GLib.VariantType("(bs)"), 0, 10000, None).unpack()
if not ok:
    sys.exit("GNOME Shell refused the screenshot")
print(path)
