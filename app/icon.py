"""Draws the app icon (PNG + Windows .ico) with plain Python, no image libraries needed."""
import os
import struct
import zlib

APP_DIR = os.path.dirname(os.path.abspath(__file__))
PNG_PATH = os.path.join(APP_DIR, "web", "icon.png")
ICO_PATH = os.path.join(APP_DIR, "app.ico")

STOPS = [(0.0, (255, 146, 60)), (0.45, (240, 76, 32)), (1.0, (170, 20, 38))]   # ember: orange -> flame red -> crimson


def _grad(t):
    for (t0, c0), (t1, c1) in zip(STOPS, STOPS[1:]):
        if t <= t1:
            k = (t - t0) / (t1 - t0)
            return tuple(int(c0[i] * (1 - k) + c1[i] * k) for i in range(3))
    return STOPS[-1][1]


def _inside_round_rect(x, y, x0, y0, x1, y1, r):
    if x < x0 or x > x1 or y < y0 or y > y1:
        return False
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r


def _dist_to_segment(px, py, ax, ay, bx, by):
    dx, dy = bx - ax, by - ay
    t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / float(dx * dx + dy * dy)))
    qx, qy = ax + t * dx, ay + t * dy
    return ((px - qx) ** 2 + (py - qy) ** 2) ** 0.5


def _sample(u, v):
    """u, v in 0..1 -> RGBA."""
    if not _inside_round_rect(u, v, 0.02, 0.02, 0.98, 0.98, 0.22):
        return (0, 0, 0, 0)
    t = max(0.0, min(1.0, (u * 0.55 + v * 0.85) / 1.4))
    bg = _grad(t)
    # envelope
    if _inside_round_rect(u, v, 0.2, 0.3, 0.8, 0.72, 0.05):
        if _dist_to_segment(u, v, 0.2, 0.32, 0.5, 0.54) < 0.035 or _dist_to_segment(u, v, 0.8, 0.32, 0.5, 0.54) < 0.035:
            return bg + (255,)
        return (255, 255, 255, 255)
    return bg + (255,)


def render_png(size, ss=3):
    rows = []
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            acc = [0, 0, 0, 0]
            for sy in range(ss):
                for sx in range(ss):
                    r, g, b, a = _sample((x + (sx + 0.5) / ss) / size, (y + (sy + 0.5) / ss) / size)
                    acc[0] += r * a
                    acc[1] += g * a
                    acc[2] += b * a
                    acc[3] += a
            n = ss * ss
            a = acc[3] / n
            if a:
                row += bytes((int(acc[0] / acc[3]), int(acc[1] / acc[3]), int(acc[2] / acc[3]), int(a)))
            else:
                row += b"\0\0\0\0"
        rows.append(bytes(row))
    raw = b"".join(rows)

    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")


def ensure():
    if os.path.exists(PNG_PATH) and os.path.exists(ICO_PATH):
        return
    sizes = [256, 64, 48, 32, 16]
    pngs = [render_png(s, ss=2 if s >= 128 else 4) for s in sizes]
    os.makedirs(os.path.dirname(PNG_PATH), exist_ok=True)
    with open(PNG_PATH, "wb") as f:
        f.write(pngs[0])
    header = struct.pack("<HHH", 0, 1, len(sizes))
    offset = 6 + 16 * len(sizes)
    entries, blobs = b"", b""
    for s, data in zip(sizes, pngs):
        entries += struct.pack("<BBBBHHII", 0 if s >= 256 else s, 0 if s >= 256 else s, 0, 0, 1, 32, len(data), offset)
        blobs += data
        offset += len(data)
    with open(ICO_PATH, "wb") as f:
        f.write(header + entries + blobs)


if __name__ == "__main__":
    ensure()
