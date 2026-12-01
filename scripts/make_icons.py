"""Generates build/icon.png and build/icon.ico: the DZA OS Agent robot (original design; run: python scripts/make_icons.py).
Geometry mirrors the in-app RobotMark (48x48 grid): one orange eye for Claude, one blue eye for ChatGPT."""
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parents[1] / "build"
OUT.mkdir(exist_ok=True)
S = 2048  # draw big, downsample for smooth edges
TILE, CREAM, ORANGE, BLUE = (31, 30, 29, 255), (245, 244, 239, 255), (232, 132, 95, 255), (59, 139, 255, 255)

img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
d.rounded_rectangle((0, 0, S - 1, S - 1), radius=int(S * 0.225), fill=TILE)

u = S / 48 * 0.74                       # robot scale
ox = (S - 48 * u) / 2
oy = (S - 48 * u) / 2 + 1.0 * u         # optical centring (antenna top ~y=2, base ~y=44.5)


def X(v): return ox + v * u
def Y(v): return oy + v * u


def rr(x, y, w, h, r, fill):
    d.rounded_rectangle((X(x), Y(y), X(x + w), Y(y + h)), radius=r * u, fill=fill)


def dot(cx, cy, r, fill):
    d.ellipse((X(cx - r), Y(cy - r), X(cx + r), Y(cy + r)), fill=fill)


d.line((X(24), Y(12), X(24), Y(6.5)), fill=CREAM, width=int(2.8 * u))   # antenna
dot(24, 5, 3.1, CREAM)
rr(3, 21, 5, 9, 2.5, CREAM)            # ears
rr(40, 21, 5, 9, 2.5, CREAM)
rr(8, 12, 32, 26, 9, CREAM)            # head
rr(12.5, 17, 23, 15.5, 6, TILE)        # face plate
dot(19.2, 24, 3.2, ORANGE)             # Claude eye
dot(28.8, 24, 3.2, BLUE)               # ChatGPT eye
rr(20.5, 28.6, 7, 1.9, 0.95, (245, 244, 239, 205))  # mouth
rr(15, 39.5, 18, 5, 2.5, CREAM)        # base

img = img.resize((1024, 1024), Image.LANCZOS)
img.save(OUT / "icon.png")
img.save(OUT / "icon.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
print("wrote", OUT / "icon.png", OUT / "icon.ico")
