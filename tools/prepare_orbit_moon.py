"""The ground under Apollo 15's powered descent: from PDI ~500 km east of Hadley to the
site, for watching the landing from orbit (src/landing/OrbitTerrain.ts).

Sources (USGS Astrogeology, LRO): LOLA global LDEM 118 m (heights) and the LROC WAC
global mosaic 100 m (albedo). Both are uncompressed TIFFs stored row by row: only the
byte range of the needed longitudes is fetched from each row (HTTP range requests).

Output (public/data/): orbit_height.png (16-bit, 1 km grid), orbit_albedo.jpg (500 m),
orbit.json (grid, height range).
Usage: python tools/prepare_orbit_moon.py
"""
import json
import math
import os
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import requests
from PIL import Image
from scipy.ndimage import map_coordinates

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
import sys
# Site folder: public/data (Apollo 15) or e.g. "apollo17" as the first argument.
OUT = os.path.join(ROOT, "public", "data", *(sys.argv[1:2]))
R = 1737400.0
S3 = "https://asc-pds-services.s3.us-west-2.amazonaws.com/mosaic/"
SRC = {
    "lola": (S3 + "Lunar_LRO_LOLA_Global_LDEM_118m_Mar2014.tif", 118.4505876, 2, 92160),
    "wac": (S3 + "Lunar_LRO_LROC-WAC_Mosaic_global_100m_June2013.tif", 100.0, 1, 109164),
}
X0, Y0 = -5458203.0763469, 2729101.53817345
# Game window (m, frame centred on the site's map centre; +x east, +z south).
XMIN, XMAX, ZMIN, ZMAX = -160000.0, 640000.0, -180000.0, 180000.0


def strip_offsets(url):
    import rasterio
    os.environ["GDAL_DISABLE_READDIR_ON_OPEN"] = "EMPTY_DIR"
    with rasterio.open("/vsicurl/" + url.replace(S3, "https://planetarymaps.usgs.gov/mosaic/")) as s:
        o0 = int(s.get_tag_item("BLOCK_OFFSET_0_0", "TIFF", bidx=1))
        o1 = int(s.get_tag_item("BLOCK_OFFSET_0_1", "TIFF", bidx=1))
    return o0, o1 - o0


def fetch(key, lat0, lat1, lon0, lon1):
    url, res, bpp, width = SRC[key]
    o0, stride = strip_offsets(url)
    c0 = int((R * math.radians(lon0) - X0) / res)
    c1 = int((R * math.radians(lon1) - X0) / res) + 1
    r0 = int((Y0 - R * math.radians(lat1)) / res)
    r1 = int((Y0 - R * math.radians(lat0)) / res) + 1
    print(f"{key}: rows {r0}..{r1}, cols {c0}..{c1} ({(r1 - r0) * (c1 - c0) * bpp / 1e6:.0f} MB)", flush=True)
    sess = requests.Session()

    def row(r):
        a = o0 + r * stride + c0 * bpp
        for _ in range(6):
            try:
                b = sess.get(url, headers={"Range": f"bytes={a}-{a + (c1 - c0) * bpp - 1}"}, timeout=60).content
                if len(b) == (c1 - c0) * bpp:
                    return b
            except requests.RequestException:
                pass
        raise RuntimeError(f"row {r}")

    with ThreadPoolExecutor(24) as ex:
        rows = list(ex.map(row, range(r0, r1)))
    a = np.frombuffer(b"".join(rows), dtype="<i2" if bpp == 2 else "u1").reshape(r1 - r0, c1 - c0).astype(np.float32)
    lon_of = lambda c: math.degrees((X0 + (c0 + c + 0.5) * res) / R)
    lat_of = lambda r: math.degrees((Y0 - (r0 + r + 0.5) * res) / R)
    return a, lon_of, lat_of, res


def resample(a, lon_of, lat_of, res, clat, clon, step, box=None):
    x0, x1, z0, z1 = box or (XMIN, XMAX, ZMIN, ZMAX)
    xs = np.arange(x0, x1 + 1, step)
    zs = np.arange(z0, z1 + 1, step)
    X, Z = np.meshgrid(xs, zs)
    lat = clat - np.degrees(Z / R)
    lon = clon + np.degrees(X / (R * math.cos(math.radians(clat))))
    # Fractional source indices.
    lon00, lat00 = lon_of(0), lat_of(0)
    dpp = math.degrees(res / R)
    ci = (lon - lon00) / dpp
    ri = (lat00 - lat) / dpp
    return map_coordinates(a, [ri, ci], order=1, mode="nearest").astype(np.float32)


def main():
    meta = json.load(open(os.path.join(OUT, "terrain.json"), encoding="utf-8"))
    clat, clon = meta["centerLat"], meta["centerLon"]
    lat0, lat1 = clat - math.degrees(-ZMIN / R) - 0.3, clat + math.degrees(ZMAX / R) + 0.3
    k = R * math.cos(math.radians(clat))
    lon0, lon1 = clon + math.degrees(XMIN / k) - 0.5, clon + math.degrees(XMAX / k) + 0.5
    hgt, lo, la, res = fetch("lola", lat0, lat1, lon0, lon1)
    hgt *= 0.5  # LDEM 118 m: DN x 0.5 m
    h = resample(hgt, lo, la, res, clat, clon, 1000.0)
    # Relief along the track at LOLA's own ~120 m: a normal map (RG = slope x, z) for the
    # shading the 1 km mesh cannot carry (crater walls, ridges, the massif flanks), and a
    # coarser one (360 m) for the whole area.
    def nmap(box, step, name):
        hh = resample(hgt, lo, la, res, clat, clon, step, box).astype(np.float64)
        gz, gx = np.gradient(hh, step)
        rg = np.stack([np.clip(gx * 0.5 + 0.5, 0, 1), np.clip(gz * 0.5 + 0.5, 0, 1), np.full_like(gx, 0.5)], -1)
        Image.fromarray((rg * 255).round().astype(np.uint8)).save(os.path.join(OUT, name), optimize=True)
        print(name, hh.shape)
    nmap((-12000.0, 600000.0, -26000.0, 26000.0), 120.0, "orbit_track_n.png")
    nmap((XMIN, XMAX, ZMIN, ZMAX), 360.0, "orbit_n.png")
    hmin, hmax = float(h.min()), float(h.max())
    Image.fromarray(np.round((h - hmin) / (hmax - hmin) * 65535).astype(np.uint16), mode="I;16").save(os.path.join(OUT, "orbit_height.png"), optimize=True)
    alb, lo, la, res = fetch("wac", lat0, lat1, lon0, lon1)
    al = resample(alb, lo, la, res, clat, clon, 500.0)
    Image.fromarray(np.clip(al, 0, 255).astype(np.uint8)).save(os.path.join(OUT, "orbit_albedo.jpg"), quality=88, optimize=True, progressive=True)
    # A corridor along the ground track at the mosaic's own 100 m: what the crew saw below.
    cor = resample(alb, lo, la, res, clat, clon, 100.0, (-12000.0, 600000.0, -26000.0, 26000.0))
    Image.fromarray(np.clip(cor, 0, 255).astype(np.uint8)).save(os.path.join(OUT, "orbit_track.jpg"), quality=85, optimize=True, progressive=True)
    info = {"xmin": XMIN, "xmax": XMAX, "zmin": ZMIN, "zmax": ZMAX, "step": 1000.0, "hmin": hmin, "hmax": hmax,
            "track": [-12000.0, 600000.0, -26000.0, 26000.0],
            "source": "LRO LOLA LDEM 118 m + LROC WAC 100 m (USGS)"}
    json.dump(info, open(os.path.join(OUT, "orbit.json"), "w"), indent=1)
    print(info)


if __name__ == "__main__":
    main()
