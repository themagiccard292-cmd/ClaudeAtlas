"""Render the approved app mark to PNG and the Windows shell's multi-size ICO."""
from pathlib import Path
from xml.etree import ElementTree

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "build"
OUT.mkdir(exist_ok=True)
S = 2048  # draw big, downsample for smooth edges
svg = ElementTree.parse(ROOT / "src" / "vector.svg").getroot()
ns = {"svg": "http://www.w3.org/2000/svg"}
tile = svg.find("svg:rect", ns)

img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
assert tile is not None
d.rounded_rectangle((0, 0, S - 1, S - 1), radius=round(float(tile.attrib["rx"]) * S / 100), fill=tile.attrib["fill"])
for shape in svg.findall("svg:polygon", ns):
    points = [tuple(float(n) * S / 100 for n in pair.split(",")) for pair in shape.attrib["points"].split()]
    d.polygon(points, fill=shape.attrib["fill"])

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


(OUT / "icon.ico").write_bytes(ico_bytes(img))
print("wrote", OUT / "icon.png", OUT / "icon.ico")
