"""Shaded-relief pictures of each resort's mountains, for the backs of the cards on the resorts list.

From AWS Terrain Tiles (Terrarium, USGS 3DEP in the US; the same elevation data as the map), zoom 13,
centred on each resort's forecast point (data/resorts.json). Lit from the northwest as maps usually
are; sunlit slopes come out pale blue-white and brighter the higher they are, shadowed ones
black. Written to img/relief/<resort>.jpg; the page lays it over the card with mix-blend-mode: screen,
so the black drops out and the card's own colour shows through.

Needs numpy and Pillow (tools/requirements.txt). Run: python3 tools/resort_relief.py
"""
import io
import json
import math
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / 'tools' / '.cache' / 'terrarium'
OUT = ROOT / 'img' / 'relief'
URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
Z = 13
W, H = 640, 320                # picture size, px (two of the data's pixels per picture pixel; ~19 x 9 km)
SCALE = 2                      # data pixels per picture pixel
SUN_AZ, SUN_ALT = 315, 40      # degrees
EXAGGERATE = 1.6


def tile(x, y):
    f = CACHE / str(Z) / str(x) / f'{y}.png'
    if not f.exists():
        f.parent.mkdir(parents=True, exist_ok=True)
        req = urllib.request.Request(URL.format(z=Z, x=x, y=y), headers={'User-Agent': 'north-colorado-bc-atlas'})
        with urllib.request.urlopen(req, timeout=60) as r:
            f.write_bytes(r.read())
    a = np.asarray(Image.open(f).convert('RGB'), dtype=np.float64)
    return a[..., 0] * 256 + a[..., 1] + a[..., 2] / 256 - 32768


def world_px(lat, lon):
    n = 256 * 2 ** Z
    x = (lon + 180) / 360 * n
    y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n
    return x, y


def elevation(lat, lon):
    """Elevation grid (m) of W*SCALE x H*SCALE data pixels centred on the point, and metres per pixel"""
    cx, cy = world_px(lat, lon)
    w, h = W * SCALE, H * SCALE
    x0, y0 = int(cx - w / 2), int(cy - h / 2)
    tx0, ty0, tx1, ty1 = x0 // 256, y0 // 256, (x0 + w) // 256, (y0 + h) // 256
    rows = [np.hstack([tile(tx, ty) for tx in range(tx0, tx1 + 1)]) for ty in range(ty0, ty1 + 1)]
    big = np.vstack(rows)
    ox, oy = x0 - tx0 * 256, y0 - ty0 * 256
    m_per_px = 40075016.686 * math.cos(math.radians(lat)) / (256 * 2 ** Z)
    return big[oy:oy + h, ox:ox + w], m_per_px


def relief(dem, m_per_px):
    dy, dx = np.gradient(dem * EXAGGERATE, m_per_px)
    slope = np.arctan(np.hypot(dx, dy))
    aspect = np.arctan2(-dx, dy)
    az, alt = math.radians(360 - SUN_AZ + 90), math.radians(SUN_ALT)
    shade = np.sin(alt) * np.cos(slope) + np.cos(alt) * np.sin(slope) * np.cos(az - aspect)
    shade = np.clip(shade, 0, 1)
    # Down to the picture's size: average SCALE x SCALE blocks
    def down(a):
        return a.reshape(H, SCALE, W, SCALE).mean(axis=(1, 3))
    shade, dem = down(shade), down(dem)
    lo, hi = np.percentile(dem, 5), np.percentile(dem, 99.5)
    high = np.clip((dem - lo) / (hi - lo), 0, 1)
    lit = np.clip((shade - 0.45) / 0.5, 0, 1) ** 1.2
    alpha = np.clip(lit * (0.25 + 0.75 * high ** 1.4), 0, 1)
    # Pale ice blue, whiter up high
    r = 150 + 105 * high
    g = 195 + 60 * high
    b = np.full_like(high, 255)
    rgb = np.dstack([r * alpha, g * alpha, b * alpha]).astype(np.uint8)
    return Image.fromarray(rgb)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for r in json.loads((ROOT / 'data' / 'resorts.json').read_text())['resorts']:
        dem, mpp = elevation(r['point']['lat'], r['point']['lon'])
        img = relief(dem, mpp)
        buf = io.BytesIO()
        img.save(buf, 'JPEG', quality=60, optimize=True, progressive=True)
        (OUT / f"{r['id']}.jpg").write_bytes(buf.getvalue())
        print(r['id'], f'{len(buf.getvalue()) / 1024:.0f} KB', f'{W * SCALE * mpp / 1000:.1f} x {H * SCALE * mpp / 1000:.1f} km')


if __name__ == '__main__':
    main()
