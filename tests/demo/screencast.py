# Records the invisible GNOME screen: Mutter ScreenCast -> PipeWire node -> gst-launch (VP8 WebM).
#   screencast.py OUT.webm START_FILE   (START_FILE gets the start time in ms; stop with SIGTERM)
import sys, signal, subprocess, time
from gi.repository import Gio, GLib
out = sys.argv[1]
bus = Gio.bus_get_sync(Gio.BusType.SESSION)
SC = "org.gnome.Mutter.ScreenCast"
sp = bus.call_sync(SC, "/org/gnome/Mutter/ScreenCast", SC, "CreateSession",
                   GLib.Variant("(a{sv})", ({},)), None, 0, 5000, None).unpack()[0]
st = bus.call_sync(SC, sp, SC + ".Session", "RecordMonitor",
                   GLib.Variant("(sa{sv})", ("", {"cursor-mode": GLib.Variant("u", 1)})), None, 0, 5000, None).unpack()[0]
loop = GLib.MainLoop()
proc = None
def added(conn, sender, path, iface, sig, params):
    global proc
    node = params.unpack()[0]
    open(sys.argv[2], "w").write(str(int(time.time() * 1000)))
    proc = subprocess.Popen(["gst-launch-1.0", "-e", "pipewiresrc", f"path={node}", "do-timestamp=true", "keepalive-time=100", "!",
        "videoconvert", "!", "videorate", "!", "video/x-raw,framerate=20/1", "!", "vp8enc", "deadline=1", "cpu-used=8", "target-bitrate=3000000", "!",
        "webmmux", "!", "filesink", f"location={out}"])
bus.signal_subscribe(SC, SC + ".Stream", "PipeWireStreamAdded", st, None, 0, added)
bus.call_sync(SC, sp, SC + ".Session", "Start", None, None, 0, 5000, None)
def stop(*a):
    if proc:
        proc.send_signal(signal.SIGINT); proc.wait(20)
    bus.call_sync(SC, sp, SC + ".Session", "Stop", None, None, 0, 5000, None)
    loop.quit()
signal.signal(signal.SIGTERM, stop)
GLib.timeout_add(200, lambda: True)
loop.run()
