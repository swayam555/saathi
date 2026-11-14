"""Draws Saathi's logo (assets/saathi.png, 512 px) with cairo: a rounded indigo-violet tile
with a speech bubble holding a spark. Run: python3 assets/make_logo.py"""
import math
import os

import cairo

S = 512
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "saathi.png")
surf = cairo.ImageSurface(cairo.FORMAT_ARGB32, S, S)
c = cairo.Context(surf)


def rounded(x, y, w, h, r):
    c.new_sub_path()
    c.arc(x + w - r, y + r, r, -math.pi / 2, 0)
    c.arc(x + w - r, y + h - r, r, 0, math.pi / 2)
    c.arc(x + r, y + h - r, r, math.pi / 2, math.pi)
    c.arc(x + r, y + r, r, math.pi, 3 * math.pi / 2)
    c.close_path()


g = cairo.LinearGradient(0, 0, S, S)
g.add_color_stop_rgb(0, 0.36, 0.47, 1.0)
g.add_color_stop_rgb(1, 0.58, 0.36, 0.96)
rounded(16, 16, S - 32, S - 32, 112)
c.set_source(g)
c.fill()

# speech bubble
c.set_source_rgb(0.98, 0.98, 1.0)
rounded(104, 120, 304, 232, 76)
c.fill()
c.move_to(160, 300)
c.line_to(150, 410)
c.line_to(250, 345)
c.close_path()
c.fill()

# four-point spark inside the bubble
cx, cy, R, r = 256, 236, 78, 20
c.move_to(cx, cy - R)
for i in range(4):
    a1 = -math.pi / 2 + i * math.pi / 2
    a2 = a1 + math.pi / 4
    a3 = a1 + math.pi / 2
    c.curve_to(cx + r * math.cos(a2), cy + r * math.sin(a2), cx + r * math.cos(a2), cy + r * math.sin(a2),
               cx + R * math.cos(a3), cy + R * math.sin(a3))
c.close_path()
c.set_source(g)
c.fill()
surf.write_to_png(out)
print(out)
