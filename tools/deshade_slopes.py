"""Remove the afternoon shading HiRISE photographed on the large slopes of Jezero.

tools/deshade.py divides out the shading of ridges a few metres wide; the scarps of the
delta and its remnants (15-40 degrees, hundreds of metres long) kept theirs: with the Sun in
the west their eastern faces are three times darker than the plain in the photograph, so in
the game they stayed black even with the Sun full on them.

Method: the photo's brightness relative to its surroundings, averaged over the slopes that
were lit alike (bins of the photo Sun's Lambert shade), is the shading; it is divided out,
by how steep the ground is. The rest of the contrast on the slopes (shadows of ledges
finer than the DTM) is halved.

Usage: python tools/deshade_slopes.py   (originals kept in raw_data/mars/ortho_slopes_shaded)
"""
import json
import os
import shutil
import sys

import numpy as np
from PIL import Image
from scipy import ndimage

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import deshade  # noqa: E402
import heightmap_io  # noqa: E402

ROOT = deshade.ROOT
D = os.path.join(ROOT, "public", "data", "mars")
BK = os.path.join(ROOT, "raw_data", "mars", "ortho_slopes_shaded")
AZ, EL = 275, 35


def main():
    m = json.load(open(os.path.join(D, "terrain.json"), encoding="utf-8"))
    os.makedirs(BK, exist_ok=True)
    for f in ("ortho.webp", "ortho_hi.webp"):
        if not os.path.exists(os.path.join(BK, f)):
            shutil.copy(os.path.join(D, f), os.path.join(BK, f))
    h = heightmap_io.load(D).astype(np.float64) * m.get("heightStep", (m["maxHeight"] - m["minHeight"]) / 65535)
    px = m["pixelSize"]
    hs = ndimage.gaussian_filter(h, 4)
    s = deshade.shade(hs, px, AZ, EL)
    slope = np.degrees(np.arctan(np.hypot(*np.gradient(hs, px))))
    w = np.clip((slope - 5) / 7, 0, 1)
    # Shadows cast by a scarp reach some 20 m beyond its foot.
    w = np.maximum(w, 0.9 * ndimage.gaussian_filter(ndimage.maximum_filter(w, 13), 4))
    src = Image.open(os.path.join(BK, "ortho.webp"))
    o = np.asarray(src.convert("L").resize(h.shape[::-1], Image.BOX)).astype(np.float64)
    # The level around: the flat ground within some 150 m.
    flat = 1 - w + 1e-3
    level = ndimage.gaussian_filter(o * flat, 75) / ndimage.gaussian_filter(flat, 75)
    rel = np.log(np.clip(o, 4, 255) / level)
    edges = np.linspace(np.percentile(s[w > 0.5], 1), np.percentile(s[w > 0.5], 99), 25)
    mid = (edges[1:] + edges[:-1]) / 2
    idx = np.digitize(s, edges)
    curve = np.array([np.average(rel[idx == k], weights=w[idx == k] + 1e-6) for k in range(1, 25)])
    curve = ndimage.gaussian_filter1d(curve, 1.5)
    print("shade -> brightness:", ", ".join(f"{a:.2f}:{np.exp(b):.2f}" for a, b in list(zip(mid, curve))[::4]))
    fit = np.interp(s, mid, curve)
    # What the fit leaves, smoothed: half of it goes too.
    left = ndimage.gaussian_filter(rel - fit, 3)
    fac = np.exp(np.clip(w * (fit + np.where(left < -0.25, 1.0, 0.6) * left), np.log(0.12), np.log(2.2)))
    fac_img = Image.fromarray(ndimage.gaussian_filter(fac, 0.8).astype(np.float32), mode="F")
    done = o / fac
    for name, a in (("before", o), ("after", done)):
        e = np.gradient(hs, px)[1] < -0.15
        print(name, "east faces", round(a[e].mean(), 1), "west faces", round(a[np.gradient(hs, px)[1] > 0.15].mean(), 1), "plain", round(a[slope < 3].mean(), 1))

    half = m["sizeX"] / 2
    for name, r in (("ortho.webp", None), ("ortho_hi.webp", m["orthoHi"])):
        im = Image.open(os.path.join(BK, name)).convert("RGB")
        n = im.size[0]
        if r is None:
            f = fac_img.resize((n, n), Image.BICUBIC)
        else:
            x0, z0, sz = (r["x"] - r["size"] / 2 + half) / px, (r["z"] - r["size"] / 2 + half) / px, r["size"] / px
            f = fac_img.transform((n, n), Image.EXTENT, (x0, z0, x0 + sz, z0 + sz), Image.BICUBIC)
        out = np.clip(np.asarray(im).astype(np.float32) / np.asarray(f)[..., None], 0, 255).astype(np.uint8)
        size = os.path.getsize(os.path.join(BK, name))
        p = os.path.join(D, name)
        for q in range(90, 40, -4):  # as heavy as it was: the download does not grow
            Image.fromarray(out).save(p, quality=q, method=6)
            if os.path.getsize(p) <= size * 1.03:
                break
        print(name, "quality", q, size, "->", os.path.getsize(p))


if __name__ == "__main__":
    main()
