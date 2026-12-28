"""Photo strip of the Jezero horizon (public/data/mars/pano.webp) from NASA's PIA24264.

    python tools/prepare_pano.py PIA24264~orig.jpg       (2.7 MB, images.nasa.gov, public domain)

Mastcam-Z took this 360-degree panorama at the landing point on sol 3. Its heading and tilt are
found by matching the skyline to the one computed from the game's own DTMs. The strip is
azimuth (0 = north, clockwise) x elevation (EL0..EL1 degrees, top row = EL1):
  RGB   photo / its own local mean, 128 = 1: relief and colour of the slopes without the light
        level and the haze of that afternoon (the game adds its own);
  alpha distance of the surface seen there, so that hidden slopes do not get the picture of the
        ridge in front: 0 = sky or foreground, 1..128 = 1..25 km (log), 255 = hills beyond the DTM.
Read by src/terrain/FarTerrain.ts.
"""
import json
import os
import sys

import numpy as np
from PIL import Image
from scipy.ndimage import binary_dilation, binary_erosion, gaussian_filter, label, map_coordinates, median_filter, uniform_filter1d

import heightmap_io

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "data", "mars")
EL0, EL1, OUT_W, OUT_H = -1.2, 5.2, 8192, 160
R_MARS, MAST = 3389500.0, 2.0

T = json.load(open(os.path.join(ROOT, "terrain.json")))
f = T["far"]
far = f["min"] + np.asarray(Image.open(os.path.join(ROOT, "far_height.png"))).astype(float) / 65535 * (f["max"] - f["min"])
near = heightmap_io.load(ROOT).astype(float) / 65535 * (T["maxHeight"] - T["minHeight"])
h_far = lambda x, z: map_coordinates(far, [(z + 15000) / 60, (x + 15000) / 60], order=1, mode="nearest")
h_near = lambda x, z: map_coordinates(near, [(z + 2999) / 2, (x + 2999) / 2], order=1, mode="nearest")
g = np.linspace(-2800, 2800, 60)
gx, gz = np.meshgrid(g, g)
off = np.median(h_far(gx, gz) - h_near(gx, gz))

# What the DTMs show from the mast: for every heading the elevation profile, and the distance
# of the surface seen at every elevation of the strip.
x0, z0 = T["landing"]["x"], T["landing"]["z"]
eye = h_near(np.array([x0]), np.array([z0]))[0] + MAST
N = OUT_W
az = (np.arange(N) + 0.5) / N * 360
sky, plain = np.full(N, -9.0), np.full(N, -9.0)
rows_el = EL1 - (np.arange(OUT_H) + 0.5) / OUT_H * (EL1 - EL0)
depth = np.zeros((OUT_H, N))
for r in np.concatenate([np.arange(30, 3000, 8), np.arange(3000, 22000, 30)]):
    x, z = x0 + r * np.sin(np.radians(az)), z0 - r * np.cos(np.radians(az))
    h = np.where((abs(x) < 2990) & (abs(z) < 2990), h_near(x, z), h_far(x, z) - off) - r * r / (2 * R_MARS)
    e = np.where((abs(x) < 14900) & (abs(z) < 14900), np.degrees(np.arctan2(h - eye, r)), -9)
    new = (rows_el[:, None] <= e) & (depth == 0)
    depth[new] = r
    sky = np.maximum(sky, e)
    if r < 1400:
        plain = np.maximum(plain, e)

photo = np.asarray(Image.open(sys.argv[1]).convert("RGB")).astype(float)
H, W = photo.shape[:2]
k = W / 360
g = uniform_filter1d(photo[40:420].mean(2), 5, axis=0)
drop = g[:-8] - g[8:]
edge = np.array([np.where(c > 0.45 * c.max())[0][0] + 44 for c in drop.T], dtype=float)
edge = median_filter(edge, 41, mode="wrap")
a10 = np.arange(3600) / 10
prof = np.interp(a10 * k, np.arange(W), edge)
A = np.c_[np.ones(3600), np.cos(np.radians(a10)), np.sin(np.radians(a10))]
best = None
for head in np.arange(0, 360, 0.1):
    y = np.interp((a10 + head) % 360, az, sky, period=360) + prof / k
    w = np.ones(3600)
    for _ in range(8):
        c = np.linalg.lstsq(A * w[:, None], y * w, rcond=None)[0]
        w = 1 / (1 + ((y - A @ c) / 0.06) ** 2)
    s = np.minimum(abs(y - A @ c), 0.3).mean()
    if best is None or s < best[0]:
        best = (s, head, c, abs(y - A @ c) < 0.12)
_, head, c, good = best
row_of = lambda pa, el: (c[0] + c[1] * np.cos(np.radians(pa)) + c[2] * np.sin(np.radians(pa)) - el) * k
# The edge detector fires a few rows early: slide to where the sky really ends.
L = photo.mean(2)
pa = a10[good]
sk = np.interp((pa + head) % 360, az, sky, period=360)
score = [np.median(map_coordinates(L, [row_of(pa, sk) + d - 2, pa * k]) - map_coordinates(L, [row_of(pa, sk) + d + 2, pa * k])) for d in range(-4, 14)]
shift = int(np.argmax(score)) - 4
print(f"heading {head:.1f} deg, {good.mean():.0%} of the skyline within 0.12 deg, shift {shift} px")

pa = (az - head) % 360
rr = row_of(pa[None, :], rows_el[:, None]) + shift
cc = np.broadcast_to(pa * k, rr.shape)
strip = np.stack([map_coordinates(photo[..., i], [rr, cc], order=1, mode="nearest") for i in range(3)], -1)
# The photo's own skyline, in strip elevation.
edge_el = np.interp(pa * k, np.arange(W), edge + shift, period=W)
edge_el = c[0] + c[1] * np.cos(np.radians(pa)) + c[2] * np.sin(np.radians(pa)) - (edge_el - shift) / k
land = rows_el[:, None] < np.maximum(edge_el, sky)[None, :] - 0.04
# Rocks and ground close to the rover hide the foot of the hills.
clear = rows_el[:, None] > plain[None, :] + 0.12
hills = land & clear & ((depth == 0) | (depth > 1400))
beyond = hills & (depth == 0)
# Only whole ridges: a scrap a few degrees wide would stand on the horizon like a cut-out.
lab, n = label(beyond)
for i in range(1, n + 1):
    if np.ptp(np.where((lab == i).any(0))[0]) < 300:
        hills[lab == i] = beyond[lab == i] = False
        continue
    # Where the photo's haze swallows a ridge, it sinks into the plain instead of ending in a wall.
    m = lab == i
    cols = np.where(m.any(0))[0]
    for end, step in ((cols[0], 1), (cols[-1], -1)):
        if depth[m[:, end], (end - step) % N].any() or end in (0, N - 1):
            continue
        for t in range(400):
            q = end + step * t
            if not 0 <= q < N or not m[:, q].any():
                break
            rs = np.where(m[:, q])[0]
            cut = rs[: int(round(len(rs) * (1 - np.sin(t / 400 * np.pi / 2))))]
            hills[cut, q] = beyond[cut, q] = False
lin = np.clip(strip, 1, 255) ** 2.2
# Boulders of the plain stand out dark against the hazy hills behind: cut them out.
lum0 = lin.mean(2)
back = hills & ((depth > 3500) | beyond)
near_plain = rows_el[:, None] < plain[None, :] + 0.6
ref = gaussian_filter(lum0 * back, (8, 60), mode=("nearest", "wrap")) / np.maximum(gaussian_filter(back.astype(float), (8, 60), mode=("nearest", "wrap")), 1e-4)
rocks = binary_dilation(back & near_plain & (lum0 < 0.72 * ref), iterations=2) | (back & (rows_el[:, None] < plain[None, :] + 0.2))
hills &= ~rocks
# Each distance is compared with its own kind: haze makes the rim bright and the delta dark.
ratio = np.ones_like(lin)
s, wrap = (12, 110), ("nearest", "wrap")
gain = np.ones((OUT_H, N, 1))
for lo, hi, k_air in ((1400, 3500, 1.3), (3500, 7000, 1.6), (7000, 30000, 2.2), (0, 1, 2.4)):
    m = hills & (depth >= lo) & (depth < hi)
    den = gaussian_filter(m.astype(float), s, mode=wrap)
    for i in range(3):
        mean = gaussian_filter(lin[..., i] * m, s, mode=wrap) / np.maximum(den, 1e-4)
        ratio[..., i] = np.where(m, lin[..., i] / np.maximum(mean, 1e-3), ratio[..., i])
    gain[m] = k_air
lum = ratio.mean(2, keepdims=True)
# (The colour of a JPEG is coarse: only its broad part.)
tone = np.stack([gaussian_filter((ratio - lum)[..., i], (2, 4), mode=wrap) for i in range(3)], -1)
# Kilometres of dusty air flattened the photo; the game's haze is applied again on top.
out = np.clip(1 + (lum - 1) * gain + tone * gain * 0.6, 0.4, 1.7)
out[~binary_erosion(hills, iterations=1)] = 1
alpha = np.where(depth > 0, 1 + 127 * np.log(np.clip(depth, 1000, 25000) / 1000) / np.log(25), 0)
alpha = np.where(hills, alpha, 0)
# The hills beyond go on below the edge of the plain: seen from higher up no gap opens there.
low = np.cumsum(beyond, axis=0) > 0
alpha[(beyond | (low & ~hills))] = 255
img = np.dstack([np.clip(out * 128, 0, 255), alpha]).round().astype(np.uint8)
dst = os.path.join(ROOT, "pano.webp")
Image.fromarray(img, "RGBA").save(dst, quality=90, method=6, exact=True, alpha_quality=100)
print(img.shape, os.path.getsize(dst) // 1024, "KB; beyond the DTM:", f"{beyond.any(0).mean():.0%} of headings")
