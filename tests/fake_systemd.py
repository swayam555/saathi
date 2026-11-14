"""A stand-in for systemd's D-Bus manager on the private test bus.

gnome-shell asks systemd to start its X11 services before it lets X11 apps in.
The invisible test session has no systemd on its bus, so this answers every
StartUnit with a job that finishes at once. Only used by tests/run_isolated.sh.
"""
from gi.repository import Gio, GLib

XML = """
<node>
  <interface name="org.freedesktop.systemd1.Manager">
    <method name="Subscribe"/>
    <method name="StartUnit"><arg type="s" direction="in"/><arg type="s" direction="in"/>
      <arg type="o" direction="out"/></method>
    <method name="StopUnit"><arg type="s" direction="in"/><arg type="s" direction="in"/>
      <arg type="o" direction="out"/></method>
    <method name="GetUnit"><arg type="s" direction="in"/><arg type="o" direction="out"/></method>
    <signal name="JobRemoved"><arg type="u"/><arg type="o"/><arg type="s"/><arg type="s"/></signal>
  </interface>
</node>
"""
PATH = "/org/freedesktop/systemd1"
jobs = {"n": 0}


def on_call(conn, sender, path, iface, method, params, invocation):
    if method in ("StartUnit", "StopUnit"):
        jobs["n"] += 1
        job = f"{PATH}/job/{jobs['n']}"
        invocation.return_value(GLib.Variant("(o)", (job,)))
        unit = params.unpack()[0]
        GLib.timeout_add(50, lambda: conn.emit_signal(
            None, PATH, "org.freedesktop.systemd1.Manager", "JobRemoved",
            GLib.Variant("(uoss)", (jobs["n"], job, unit, "done"))) or False)
    elif method == "GetUnit":
        invocation.return_dbus_error("org.freedesktop.systemd1.NoSuchUnit", "no units here")
    else:
        invocation.return_value(None)


def on_bus(conn, name):
    info = Gio.DBusNodeInfo.new_for_xml(XML).interfaces[0]
    conn.register_object(PATH, info, on_call, None, None)


Gio.bus_own_name(Gio.BusType.SESSION, "org.freedesktop.systemd1", Gio.BusNameOwnerFlags.NONE,
                 on_bus, None, None)
GLib.MainLoop().run()
