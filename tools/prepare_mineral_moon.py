"""Colour-ratio ("mineral Moon") map of the orbital descent window, for the optional
mineral view from orbit (src/landing/OrbitTerrain.ts).

Source: USGS Astrogeology, Clementine UVVIS Warp Color Ratio global mosaic, 200 m
(public domain): R = 750/415 nm, G = 750/950 nm, B = 415/750 nm - the classic false
colour in which titanium-rich mare basalt reads blue, iron-rich/low-Ti mare orange and
the highlands red-brown. Read with HTTP range requests (rasterio /vsicurl), only the window.

Output: public/data/<site>/orbit_mineral.jpg (1 km, the orbit.json window): the colour
relative to grey (0.5 = neutral, per channel), cleaned of the mosaic's holes and strip seams.
Usage: python tools/prepare_mineral_moon.py [apollo17]
"""
import json
import math
import os
import sys

import numpy as np
from PIL import Image
from scipy.ndimage import map_coordinates

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "public", "data", *(sys.argv[1:2]))
R = 1737400.0
URL = "https://planetarymaps.usgs.gov/mosaic/Lunar_Clementine_UVVIS_Warp_ClrRatio_Global_200m.tif"
X0, Y0, RES = -5458203.07634699997, 2729156.1202039998, 200.134113


def main():
    import rasterio
    from rasterio.windows import Window

    os.environ["GDAL_DISABLE_READDIR_ON_OPEN"] = "EMPTY_DIR"
    meta = json.load(open(os.path.join(OUT, "terrain.json"), encoding="utf-8"))
    orb = json.load(open(os.path.join(OUT, "orbit.json"), encoding="utf-8"))
    clat, clon = meta["centerLat"], meta["centerLon"]
    k = R * math.cos(math.radians(clat))
    lat0, lat1 = clat - math.degrees(orb["zmax"] / R) - 0.3, clat - math.degrees(orb["zmin"] / R) + 0.3
    lon0, lon1 = clon + math.degrees(orb["xmin"] / k) - 0.5, clon + math.degrees(orb["xmax"] / k) + 0.5
    c0 = int((R * math.radians(lon0) - X0) / RES)
    c1 = int((R * math.radians(lon1) - X0) / RES) + 1
    r0 = int((Y0 - R * math.radians(lat1)) / RES)
    r1 = int((Y0 - R * math.radians(lat0)) / RES) + 1
    print(f"window rows {r0}..{r1} cols {c0}..{c1}", flush=True)
    # The raw window is kept in raw_data/ (minutes to download): re-runs reuse it.
    cache = os.path.join(ROOT, "raw_data", f"clementine_ratio_{os.path.basename(OUT)}_{r0}_{c0}.npy")
    if os.path.exists(cache):
        a = np.load(cache).astype(np.float32)
    else:
        with rasterio.open("/vsicurl/" + URL) as s:
            a = s.read(window=Window(c0, r0, c1 - c0, r1 - r0)).astype(np.float32)  # (3, h, w)
        os.makedirs(os.path.dirname(cache), exist_ok=True)
        np.save(cache, a.astype(np.uint8))
    step = 1000.0
    xs = np.arange(orb["xmin"], orb["xmax"] + 1, step)
    zs = np.arange(orb["zmin"], orb["zmax"] + 1, step)
    X, Z = np.meshgrid(xs, zs)
    lat = clat - np.degrees(Z / R)
    lon = clon + np.degrees(X / k)
    dpp = math.degrees(RES / R)
    lon00 = math.degrees((X0 + (c0 + 0.5) * RES) / R)
    lat00 = math.degrees((Y0 - (r0 + 0.5) * RES) / R)
    ci, ri = (lon - lon00) / dpp, (lat00 - lat) / dpp
    out = np.stack([map_coordinates(a[b], [ri, ci], order=0, mode="nearest") for b in range(3)], -1).astype(np.float64)
    out = clean(out)
    Image.fromarray(np.clip(out * 255, 0, 255).round().astype(np.uint8)).save(os.path.join(OUT, "orbit_mineral.jpg"), quality=90, optimize=True)
    print("orbit_mineral.jpg", out.shape, "mean", out.reshape(-1, 3).mean(0))


def clean(img):
    """Chroma only, free of the mosaic's artefacts: no-data holes filled (normalised
    convolution), the step in colour between the north-south imaging strips removed
    (column-mean offsets finer than ~60 km subtracted), smoothed to ~3 km (the colour is
    laid over the 100 m albedo, as in the 'mineral Moon' photographs), and returned as
    the colour relative to the local brightness (mean 1), stretched to unit contrast."""
    from scipy.ndimage import gaussian_filter, gaussian_filter1d
    ok = (img.sum(-1) > 3).astype(np.float64)
    out = np.empty_like(img)
    for b in range(3):
        c = img[..., b]
        w = gaussian_filter(ok, 3)
        v = gaussian_filter(c * ok, 3) / np.maximum(w, 1e-6)
        # Holes larger than the kernel: widen until filled.
        for sig in (10, 30, 80):
            hole = w < 0.2
            if not hole.any():
                break
            w2 = gaussian_filter(ok, sig)
            v = np.where(hole, gaussian_filter(c * ok, sig) / np.maximum(w2, 1e-6), v)
            w = np.where(hole, w2, w)
        out[..., b] = v
    # Strip seams: per-column offset relative to its smooth trend.
    for b in range(3):
        cm = out[..., b].mean(0)
        out[..., b] -= (cm - gaussian_filter1d(cm, 60, mode="nearest"))[None, :]
    out = np.stack([gaussian_filter(out[..., b], 1.5) for b in range(3)], -1)
    # Each ratio band on its own scale: relative to its mean over the window, then the
    # colour relative to the local brightness.
    out = out / np.maximum(out.reshape(-1, 3).mean(0), 1e-6)
    lum = out.mean(-1, keepdims=True)
    chroma = out / np.maximum(lum, 1e-6)
    d = chroma - 1.0
    d /= max(np.percentile(np.abs(d), 98), 1e-6)
    return np.clip(0.5 + 0.5 * d, 0, 1)


if __name__ == "__main__":
    main()
