"""Remove the afternoon light and shadows photographed into the far mosaic (CTX) of Jezero.

The far mosaic is used as albedo, but CTX imaged the crater rim with the Sun in the west:
every east-facing slope was nearly black at any time of the game's day, noon included.
(tools/deshade.py does the same for the near HiRISE photo.)

Method: fit the photo's Sun by correlating log-brightness with a Lambert hillshade of the
far DTM, regress and divide the shading out; what the 60 m DTM cannot explain on slopes
(shadows of smaller spurs) is compressed, down to the contrast real frames of the rim show
(Mastcam-Z PIA24802: the rim varies by about +-15 %).

Usage: python tools/deshade_far.py   (the original is kept in raw_data/mars/ortho_shaded)
"""
import json
import math
import os
import shutil

import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D = os.path.join(ROOT, "public", "data", "mars")
BK = os.path.join(ROOT, "raw_data", "mars", "ortho_shaded", "far_albedo.webp")


def shade(gx, gy, az, el):
    a, e = math.radians(az), math.radians(el)
    s = (math.sin(a) * math.cos(e), math.sin(e), -math.cos(a) * math.cos(e))
    return np.clip((-gx * s[0] + s[1] - gy * s[2]) / np.sqrt(gx * gx + gy * gy + 1), 0.02, None)


def main():
    if not os.path.exists(BK):
        os.makedirs(os.path.dirname(BK), exist_ok=True)
        shutil.copy(os.path.join(D, "far_albedo.webp"), BK)
    m = json.load(open(os.path.join(D, "terrain.json"), encoding="utf-8"))["far"]
    raw = np.asarray(Image.open(os.path.join(D, "far_height.png"))).astype(np.float64)
    h = raw / 65535 * (m["max"] - m["min"]) + m["min"]
    src = np.asarray(Image.open(BK).convert("L")).astype(np.float64)
    n = src.shape[0]
    # Heights at the photo's pixels (grid nodes at the edges, pixels at their centres).
    c = (np.arange(n) + 0.5) / n * (h.shape[0] - 1)
    H = ndimage.map_coordinates(h, np.meshgrid(c, c, indexing="ij"), order=3, mode="nearest")
    px = m["size"] / n
    gy, gx = np.gradient(ndimage.gaussian_filter(H, 1.5), px)
    lum = np.log(np.maximum(src, 6))
    big = 60
    hp = lambda a: a - ndimage.gaussian_filter(a, big)
    o = hp(lum)
    slope = np.hypot(gx, gy)
    sel = (slope > 0.07)[::2, ::2]
    best = None
    for az in range(200, 330, 5):
        for el in range(20, 61, 5):
            f = hp(np.log(shade(gx, gy, az, el)))[::2, ::2][sel]
            r = np.corrcoef(f, o[::2, ::2][sel])[0, 1]
            if best is None or r > best[0]:
                best = (r, az, el)
    r, az, el = best
    f = hp(np.log(shade(gx, gy, az, el)))
    s = f[::2, ::2][sel]
    beta = float(np.sum(s * o[::2, ::2][sel]) / np.sum(s * s))
    print(f"Photo Sun fit: azimuth {az}, elevation {el} (r = {r:.2f}), gain {beta:.2f}")
    base = lum - o
    rest = o - beta * f
    # The more relief, the less of the leftover contrast is real albedo.
    rough = np.clip((ndimage.gaussian_filter(slope, 6) - 0.04) / 0.12, 0, 1)
    lim = 0.35
    keep = 1 - 0.55 * rough
    rest = np.tanh(rest / lim) * lim * keep
    # The mean over ~2 km was darkened by shadows too: pull the slopes to the plains' level.
    flat = float(np.median(base[slope < 0.05]))
    base = base + rough * 0.6 * (flat - base)
    out = np.clip(np.exp(base + rest), 0, 255).astype(np.uint8)
    # The near window (and its edge) keeps its brightness: the game matches means there.
    Image.fromarray(out).convert("RGB").save(os.path.join(D, "far_albedo.webp"), quality=82, method=6)
    k = np.corrcoef(hp(np.log(np.maximum(out.astype(float), 6)))[::2, ::2][sel], s)[0, 1]
    print(f"Left over: r = {k:.2f}; contrast on slopes {np.std(o[::2, ::2][sel]):.2f} -> {np.std((rest)[::2, ::2][sel]):.2f}")


if __name__ == "__main__":
    main()
