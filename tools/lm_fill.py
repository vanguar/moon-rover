"""Paint out the LM descent stage (and its shadow) photographed by LROC decades after
the landing: the game places the 3D model there.

The old way, cv2.inpaint over a 13 m disc, smeared the edge colours across it - a flat,
dark (the LM's shadow lay on the edge), perfectly round spot under the model. Here the
disc gets real ground: a patch of the same photo from 3-4 radii away whose surrounding
ring matches best, its low frequencies corrected to the ring (a smooth correction field,
so there is no step in brightness), blended over a ragged band, never along a circle.

Usage: python tools/lm_fill.py   (patches the published Apollo 15 / 17 layers in place)
"""
import json
import math
import os

import cv2
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def fill_hardware(img, cx, cy, r, seed=1):
    """img: 2-D uint8/float array; (cx, cy, r) in pixels. Returns a new float array."""
    a = img.astype(np.float64)
    h, w = a.shape
    rng = np.random.default_rng(seed)
    yy, xx = np.mgrid[0:h, 0:w]
    dx, dy = xx - cx, yy - cy
    rho = np.hypot(dx, dy)
    th = np.arctan2(dy, dx)
    # Ragged outer edge of the replaced area: always beyond r (all of the old fill goes).
    edge = r * (1.12 + sum(rng.uniform(0.02, 0.06) * np.sin(k * th + rng.uniform(0, 6.3)) for k in (2, 3, 5, 8, 13)))
    feather = max(2.0, r * 0.18)
    alpha = np.clip((edge - rho) / feather, 0, 1)
    ring = (rho > r * 1.05) & (rho < r * 1.6)
    # Best source patch: same-shaped neighbourhood 3-4 radii away.
    R = int(math.ceil(r * 1.6)) + 2
    best, best_off = None, None
    for k in range(24):
        ang = k * math.pi / 12 + rng.uniform(-0.1, 0.1)
        for dist in (3.0, 3.5, 4.0):
            ox, oy = int(round(math.cos(ang) * dist * r)), int(round(math.sin(ang) * dist * r))
            x0, y0 = int(cx) + ox - R, int(cy) + oy - R
            if x0 < 0 or y0 < 0 or x0 + 2 * R + 1 > w or y0 + 2 * R + 1 > h:
                continue
            sx0, sy0 = int(cx) - R, int(cy) - R
            if sx0 < 0 or sy0 < 0 or sx0 + 2 * R + 1 > w or sy0 + 2 * R + 1 > h:
                continue
            tgt = a[sy0:sy0 + 2 * R + 1, sx0:sx0 + 2 * R + 1]
            src = a[y0:y0 + 2 * R + 1, x0:x0 + 2 * R + 1]
            m = ring[sy0:sy0 + 2 * R + 1, sx0:sx0 + 2 * R + 1]
            # Compare texture and level; a patch full of shadow or a crater rim loses.
            d = tgt[m] - src[m]
            score = (d ** 2).mean() + 4 * (tgt[m].std() - src[m].std()) ** 2
            if best is None or score < best:
                best, best_off = score, (ox, oy)
    ox, oy = best_off
    src = np.roll(np.roll(a, -oy, axis=0), -ox, axis=1)
    # Low-frequency correction: the patch's level and gradient matched to the ring.
    diff = (a - src)
    diff_s = cv2.GaussianBlur(diff, (0, 0), max(1.0, r * 0.35))
    corr_mask = ((rho < edge + feather) & ~ring).astype(np.uint8) * 255
    # Correction known on the ring (smoothed), filled smoothly inwards.
    lo, hi = float(diff_s.min()), float(diff_s.max())
    d8 = np.clip((diff_s - lo) / max(hi - lo, 1e-6) * 255, 0, 255).astype(np.uint8)
    d8 = cv2.inpaint(d8, corr_mask, 5, cv2.INPAINT_TELEA)
    corr = d8.astype(np.float64) / 255 * (hi - lo) + lo
    corr = cv2.GaussianBlur(corr, (0, 0), max(1.0, r * 0.2))
    fill = src + corr
    return a * (1 - alpha) + fill * alpha


def patch_rgb(path, cx, cy, r, seed, quality=None):
    im = Image.open(path)
    g = np.asarray(im.convert("L"))
    out = np.clip(fill_hardware(g, cx, cy, r, seed), 0, 255).round().astype(np.uint8)
    if path.endswith(".webp"):
        import sys
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        from to_webp import pick_quality
        res = Image.fromarray(out).convert("RGB")
        q = pick_quality(res) or 95
        res.save(path, "WEBP", quality=q, method=6)
        print(f"{os.path.relpath(path, ROOT)}: q{q}")
    else:
        Image.fromarray(out).save(path, quality=quality or 80, optimize=True, progressive=True)
        print(os.path.relpath(path, ROOT))


def locate(g, cx, cy, r, search):
    """The old inpainted disc: the spot with the least fine texture near the expected place."""
    a = g.astype(np.float64)
    hp = np.abs(a - cv2.GaussianBlur(a, (0, 0), 1.2))
    k = cv2.GaussianBlur(hp, (0, 0), max(1.0, r * 0.5))
    x0, x1 = int(max(0, cx - search)), int(min(g.shape[1], cx + search))
    y0, y1 = int(max(0, cy - search)), int(min(g.shape[0], cy + search))
    sub = k[y0:y1, x0:x1]
    iy, ix = np.unravel_index(np.argmin(sub), sub.shape)
    return x0 + ix, y0 + iy


def site(d, seed):
    meta = json.load(open(os.path.join(d, "terrain.json"), encoding="utf-8"))
    lm = meta["sites"]["lm"]
    layers = []
    sx = meta["sizeX"]
    layers.append(("ortho.webp", -sx / 2, -meta["sizeZ"] / 2, sx / 4096))
    hi = meta["orthoHi"]
    layers.append(("ortho_hi.webp", hi["x"] - hi["size"] / 2, hi["z"] - hi["size"] / 2, hi["size"] / 4096))
    if "detail" in meta:
        detail(d, meta["detail"], lm, seed)
    for name, x0, z0, px in layers:
        p = os.path.join(d, name)
        g = np.asarray(Image.open(p).convert("L"))
        ex, ey = (lm["x"] - x0) / px, (lm["z"] - z0) / px
        r = 13 / px
        if r >= 4:
            cx, cy = locate(g, ex, ey, r, max(4, 30 / px))
        else:
            cx, cy = ex, ey
        print(f"{name}: LM expected ({ex:.0f},{ey:.0f}) found ({cx:.0f},{cy:.0f}) r {r:.1f}px")
        patch_rgb(p, cx, cy, r + 1.5, seed)


def detail(d, de, lm, seed):
    """Detail tiles (512 px, 0.5 m): the LM's tile and its neighbours as one mosaic."""
    i, j = int((lm["x"] - de["x0"]) // de["tile"]), int((lm["z"] - de["z0"]) // de["tile"])
    n, px = 512, de["tile"] / 512
    mos = np.zeros((3 * n, 3 * n), np.uint8)
    have = {}
    for b in range(3):
        for a in range(3):
            p = os.path.join(d, "detail", f"{i + a - 1}_{j + b - 1}.jpg")
            if os.path.exists(p):
                mos[b * n:(b + 1) * n, a * n:(a + 1) * n] = np.asarray(Image.open(p).convert("L"))
                have[(a, b)] = p
    x0, z0 = de["x0"] + (i - 1) * de["tile"], de["z0"] + (j - 1) * de["tile"]
    ex, ey = (lm["x"] - x0) / px, (lm["z"] - z0) / px
    r = 13 / px
    cx, cy = locate(mos, ex, ey, r, 30 / px)
    print(f"detail: LM expected ({ex:.0f},{ey:.0f}) found ({cx:.0f},{cy:.0f}) r {r:.1f}px")
    out = np.clip(fill_hardware(mos, cx, cy, r + 1.5, seed), 0, 255).round().astype(np.uint8)
    for (a, b), p in have.items():
        old = mos[b * n:(b + 1) * n, a * n:(a + 1) * n]
        new = out[b * n:(b + 1) * n, a * n:(a + 1) * n]
        if np.abs(new.astype(int) - old).max() > 2:
            Image.fromarray(new).save(p, quality=80, optimize=True, progressive=True)
            print(os.path.relpath(p, ROOT))


if __name__ == "__main__":
    site(os.path.join(ROOT, "public", "data"), 15)
    site(os.path.join(ROOT, "public", "data", "apollo17"), 17)
