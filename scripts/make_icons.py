"""Generates build/icon.png and build/icon.ico: the DZA Vector mark "Heading" (original design; run: python scripts/make_icons.py).
Geometry mirrors the in-app VectorMark (100x100 grid): a V whose right arm is an arrow."""
from pathlib import Path

from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parents[1] / "build"
OUT.mkdir(exist_ok=True)
S = 2048  # draw big, downsample for smooth edges
TILE, LINE = (38, 40, 43, 255), (255, 255, 255, 255)

img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
u = S / 100
d.rounded_rectangle((0, 0, S - 1, S - 1), radius=int(24 * u), fill=TILE)


def stroke(*pts, w=12):
    """A polyline with round caps and joins."""
    p = [(x * u, y * u) for x, y in pts]
    r = w * u / 2
    d.line(p, fill=LINE, width=int(w * u))
    for x, y in p:
        d.ellipse((x - r, y - r, x + r, y + r), fill=LINE)


stroke((24, 32), (45, 74), (73, 30))
stroke((54, 27), (75, 27), (75, 48))

img = img.resize((1024, 1024), Image.LANCZOS)
img.save(OUT / "icon.png")


def ico_bytes(src: Image.Image, sizes=(16, 24, 32, 48, 64, 128, 256)) -> bytes:
    """Write a Windows .ico the way the Windows shell expects it: sizes below 256 as classic 32-bit BMP (DIB + AND mask),
    256x256 as PNG. (Pillow's own writer PNG-compresses every size, which the taskbar/Explorer/NSIS can mishandle.)"""
    import io
    import struct

    entries = []
    for n in sizes:
        im = src.resize((n, n), Image.LANCZOS).convert("RGBA")
        if n >= 256:
            buf = io.BytesIO()
            im.save(buf, "PNG")
            data = buf.getvalue()
        else:
            px = im.tobytes("raw", "BGRA")
            rows = [px[y * n * 4:(y + 1) * n * 4] for y in range(n)][::-1]            # DIB rows are bottom-up
            mask = b"\x00" * (((n + 31) // 32) * 4 * n)                                # AND mask: all 0 (alpha channel does the work)
            data = struct.pack("<IiiHHIIiiII", 40, n, n * 2, 1, 32, 0, n * n * 4 + len(mask), 0, 0, 0, 0) + b"".join(rows) + mask
        entries.append((n, data))
    out = struct.pack("<HHH", 0, 1, len(entries))
    offset = 6 + 16 * len(entries)
    for n, data in entries:
        out += struct.pack("<BBBBHHII", n % 256, n % 256, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
    return out + b"".join(d for _, d in entries)


# Microsoft Store tiles (electron-builder's "appx" folder); Windows shows plain ones where a file is missing.
APPX = OUT / "appx"
APPX.mkdir(exist_ok=True)


def tile(name, w, h, mark):
    t = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    t.alpha_composite(img.resize((mark, mark), Image.LANCZOS), ((w - mark) // 2, (h - mark) // 2))
    t.save(APPX / name)


tile("StoreLogo.png", 50, 50, 50)
tile("Square44x44Logo.png", 44, 44, 44)
for n in (16, 24, 32, 48, 256):
    tile(f"Square44x44Logo.targetsize-{n}_altform-unplated.png", n, n, n)
tile("Square150x150Logo.png", 150, 150, 100)
tile("Wide310x150Logo.png", 310, 150, 100)

(OUT / "icon.ico").write_bytes(ico_bytes(img))
print("wrote", OUT / "icon.png", OUT / "icon.ico")
