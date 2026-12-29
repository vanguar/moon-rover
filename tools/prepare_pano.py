"""Photo strip of a site's horizon (public/data/<site>/pano.webp) from a public-domain NASA panorama.

    python tools/prepare_pano.py jezero   PIA24264~orig.jpg       (2.7 MB, Mastcam-Z, sol 3)
    python tools/prepare_pano.py gale     PIA25176~orig.jpg       (2.0 MB, Mastcam, sol 3423, Greenheugh)
    python tools/prepare_pano.py apollo15 jsc2011e118361~orig.jpg (1.7 MB, AS15-92-12420..12438, by the ALSEP)
    python tools/prepare_pano.py apollo17 jsc2004e20304~orig.jpg  (1.9 MB, AS17-145-22159..22181, station 5)
    (all from images.nasa.gov; add --debug to see the DTM's skyline drawn on the photo)

Its heading and tilt (and, for the Apollo mosaics, joined by hand, their uneven scale) are found by
matching the skyline to the one computed from the game's own DTMs. The strip is
azimuth (0 = north, clockwise) x elevation (EL0..EL1 degrees, top row = EL1):
  RGB   photo / its own local mean, 128 = 1: relief and colour of the slopes without the light
        level and the haze of that afternoon (the game adds its own);
  alpha distance of the surface seen there, so that hidden slopes do not get the picture of the
        ridge in front: 0 = sky or foreground, 1..128 = 1..FAR km (log), 255 = hills beyond the DTM.
Read by src/terrain/FarTerrain.ts; the point, EL0, EL1 and FAR stand in src/world.ts too.
"""
import json
import os
import sys

import numpy as np
from PIL import Image
from scipy.optimize import differential_evolution, least_squares
from scipy.ndimage import binary_dilation, binary_erosion, binary_opening, gaussian_filter, label, map_coordinates, median_filter, uniform_filter1d

import heightmap_io

DATA = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "public", "data")
MARS, MOON = 3389500.0, 1737400.0
# at: where the photo was taken (None = the landing point); cut: people and machines in front of the
# hills, as boxes of photo pixels (x0, y0, x1, y1); near: nothing closer than this gets the photo.
SITES = {
    "jezero": dict(dir="mars", R=MARS, mast=2.0, at=None, el=(-1.2, 5.2), size=(8192, 160), far=25, near=1400, beyond=True),
    "gale": dict(dir="gale", R=MARS, mast=2.0, at=(-1074, -62), el=(-5.5, 13.0), size=(4096, 224), far=45, near=1800, head=330),
    "apollo15": dict(dir="", R=MOON, mast=1.5, at=(529, -1613), el=(-1.0, 14.0), size=(8192, 352), far=45, near=2200, moon=True, head=270, row=290,
                     cut=((3050, 0, 3700, 9999), (5600, 180, 5860, 9999), (7370, 150, 7490, 9999), (7950, 0, 8900, 9999))),
    "apollo17": dict(dir="apollo17", R=MOON, mast=1.5, at=(633, 187), el=(-1.0, 14.0), size=(8192, 352), far=45, near=2200, moon=True, head=296, row=390,
                     cut=((4150, 380, 4420, 9999), (5180, 310, 5460, 9999))),
}
S = SITES[sys.argv[1]]
DEBUG = "--debug" in sys.argv
ROOT = os.path.join(DATA, S["dir"])
(EL0, EL1), (OUT_W, OUT_H), R_BODY, MAST = S["el"], S["size"], S["R"], S["mast"]
moon, whole = S.get("moon", False), S.get("beyond", False)

T = json.load(open(os.path.join(ROOT, "terrain.json")))
f = T["far"]
far = f["min"] + np.asarray(Image.open(os.path.join(ROOT, "far_height.png"))).astype(float) / 65535 * (f["max"] - f["min"])
near = heightmap_io.load(ROOT).astype(float) * (T.get("heightStep") or (T["maxHeight"] - T["minHeight"]) / 65535)
HF, SF, HN, PN = f["size"] / 2, f["spacing"], T["sizeX"] / 2, T["pixelSize"]
h_far = lambda x, z: map_coordinates(far, [(z + HF) / SF, (x + HF) / SF], order=1, mode="nearest")
h_near = lambda x, z: map_coordinates(near, [(z + HN) / PN, (x + HN) / PN], order=1, mode="nearest")
g = np.linspace(-HN * 0.93, HN * 0.93, 60)
gx, gz = np.meshgrid(g, g)
off = np.median(h_far(gx, gz) - h_near(gx, gz))

# What the DTMs show from the mast: for every heading the elevation profile, and the distance
# of the surface seen at every elevation of the strip.
x0, z0 = S["at"] or (T["landing"]["x"], T["landing"]["z"])
eye = h_near(np.array([x0]), np.array([z0]))[0] + MAST
N = OUT_W
az = (np.arange(N) + 0.5) / N * 360
sky, plain = np.full(N, -9.0), np.full(N, -9.0)
rows_el = EL1 - (np.arange(OUT_H) + 0.5) / OUT_H * (EL1 - EL0)
depth = np.zeros((OUT_H, N))
for r in np.concatenate([np.arange(30, 3000, 8), np.arange(3000, HF * 1.45, 30)]):
    x, z = x0 + r * np.sin(np.radians(az)), z0 - r * np.cos(np.radians(az))
    h = np.where((abs(x) < HN - 9) & (abs(z) < HN - 9), h_near(x, z), h_far(x, z) - off) - r * r / (2 * R_BODY)
    e = np.where((abs(x) < HF - 100) & (abs(z) < HF - 100), np.degrees(np.arctan2(h - eye, r)), -9)
    new = (rows_el[:, None] <= e) & (depth == 0)
    depth[new] = r
    sky = np.maximum(sky, e)
    if r < S["near"]:
        plain = np.maximum(plain, e)

photo = np.asarray(Image.open(sys.argv[2]).convert("RGB")).astype(float)
H, W = photo.shape[:2]
if moon:
    # The crosses of the camera's reseau plate: thin dark lines, filled from around them.
    grey = photo.mean(2)
    thin = median_filter(grey, 13) - grey
    cross = binary_dilation((thin > 14) & (binary_opening(thin > 14, np.ones((1, 15))) | binary_opening(thin > 14, np.ones((15, 1)))), iterations=2)
    keep = (~cross).astype(float)
    for i in range(3):
        photo[..., i] = np.where(cross, gaussian_filter(photo[..., i] * keep, 6) / np.maximum(gaussian_filter(keep, 6), 1e-3), photo[..., i])
k = W / 360
L = photo.mean(2)
a10 = np.arange(3600) / 10
A = np.c_[np.ones(3600), np.cos(np.radians(a10)), np.sin(np.radians(a10))]
sky_at = lambda a: np.interp(np.asarray(a) % 360, az, sky, period=360)
trust = np.ones(N)
if whole:
    g = uniform_filter1d(photo[40:420].mean(2), 5, axis=0)
    drop = g[:-8] - g[8:]
    edge = np.array([np.where(c > 0.45 * c.max())[0][0] + 44 for c in drop.T], dtype=float)
    edge = median_filter(edge, 41, mode="wrap")
    prof = np.interp(a10 * k, np.arange(W), edge)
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
    pa = a10[good]
    sk = np.interp((pa + head) % 360, az, sky, period=360)
    score = [np.median(map_coordinates(L, [row_of(pa, sk) + d - 2, pa * k]) - map_coordinates(L, [row_of(pa, sk) + d + 2, pa * k])) for d in range(-4, 14)]
    shift = int(np.argmax(score)) - 4
    print(f"heading {head:.1f} deg, {good.mean():.0%} of the skyline matched, rms tilt {np.hypot(c[1], c[2]):.1f}, shift {shift} px")

    pa = (az - head) % 360
    rr = row_of(pa[None, :], rows_el[:, None]) + shift
    # The photo's own skyline, in strip elevation.
    edge_el = np.interp(pa * k, np.arange(W), edge + shift, period=W)
    edge_el = c[0] + c[1] * np.cos(np.radians(pa)) + c[2] * np.sin(np.radians(pa)) - (edge_el - shift) / k
elif moon:
    # Black sky: the first lit rows from the top. The mosaic was joined by hand: its scale is uneven,
    # and its ends need not meet, so the headings get a stretch and a smooth bend.
    lit = uniform_filter1d(L, 5, axis=0) > 28
    edge = median_filter(np.where(lit.any(0), lit.argmax(0), 0).astype(float), 41, mode="nearest")
    seen, HZ = np.ones(W), S["row"]  # (the photo row of the level horizon, roughly)
    for bx0, by0, bx1, _ in S["cut"]:
        if by0 == 0:
            seen[bx0:bx1] = 0
    prof, ok = np.interp(a10 * k, np.arange(W), edge), np.interp(a10 * k, np.arange(W), seen) > 0.5
    u = a10 / 180 - 1
    ORD, VO = 7, 4
    waves = np.stack([np.sin((i + 1) * np.pi * (u + 1) / 2) for i in range(ORD)])
    look = lambda p: p[0] + 180 + 180 * u * p[1] + p[7:7 + ORD] @ waves
    size = lambda p: p[2] * (1 + p[7 + ORD:] @ waves[:VO] / 10)
    level = lambda p, row: size(p) * (HZ - row) / k + p[3] + p[4] * np.cos(np.radians(a10)) + p[5] * np.sin(np.radians(a10)) + p[6] * u
    err = lambda p: np.r_[(level(p, prof) - sky_at(look(p))) * ok / 0.12, (p[1] - 1) * 40, (p[2] - 1) * 40, p[4:7] * 1.0, p[7:7 + ORD] * 1.0, p[7 + ORD:] * 1.5]
    cand = []
    for h0 in np.arange(S["head"] - 12, S["head"] + 13, 3):
        p0 = np.r_[h0, 1, 1, 0, 0, 0, 0, np.zeros(ORD + VO)]
        r = least_squares(err, p0, loss="soft_l1", x_scale=np.r_[5, 0.03, 0.03, 1, 1, 1, 1, np.ones(ORD) * 2, np.ones(VO)], max_nfev=300)
        cand.append((r.cost, r.x))
    P = min(cand, key=lambda q: q[0])[1]
    left = sky_at(look(P)) - level(P, prof)
    good = (abs(left) < 0.3) & ok
    print("parameters", P.round(2))
    print(f"heading {P[0] % 360:.1f}, {good[ok].mean():.0%} of the skyline within 0.3 deg, median {np.median(abs(left[ok])):.2f}")
    # A frame set a little high or low: follow the photo's own skyline where it is the hills'.
    fits = gaussian_filter(((abs(left) < 0.5) & ok).astype(float), 25)
    left = gaussian_filter(np.where((abs(left) < 0.5) & ok, left, 0), 12) / np.maximum(gaussian_filter(((abs(left) < 0.5) & ok).astype(float), 12), 0.05)
    lk = look(P)
    assert (np.diff(lk) > 0).all(), "the bend folds the photo"
    turn = lambda v, end: np.interp(lk[0] + (az - lk[0]) % 360, lk, v, right=end)
    pa = turn(a10, a10[-1])
    rr = HZ + (turn(level(P, HZ) + left, 0)[None, :] - rows_el[:, None]) * k / turn(size(P), 1)
    edge_el = turn(level(P, prof) + left, -9)
    # No photo in the gap between the ends, nor where its hills are not the DTM's; behind people, below.
    trust = np.clip(gaussian_filter(np.clip(turn(fits, 0) * 1.6 - 0.5, 0, 1), 60, mode="wrap") * 2 - 1, 0, 1)
else:
    # The frames end in black steps and the haze hides the rim: no skyline to trace. The DTM's one is
    # laid where the photo darkens downward most, over all headings at once.
    void = binary_dilation(L < 6, iterations=5)
    lg = np.log(np.maximum(L, 6))
    fall = np.zeros_like(L)
    for sg in (1, 3):
        q = gaussian_filter(lg, (sg, 1.5), mode=("nearest", "wrap"))
        d = np.zeros_like(L)
        d[2:-2] = q[:-4] - q[4:]
        fall += np.clip(d / 0.12, 0, 1)
    fall[void] = 0
    fall = [gaussian_filter(fall, (sg, 1), mode=("nearest", "wrap")) for sg in (6, 0.7)]
    row = lambda p, pa: (p[1] + p[2] * np.cos(np.radians(pa)) + p[3] * np.sin(np.radians(pa)) - sky_at(p[0] + pa)) * k
    def cost(p, im):
        return -map_coordinates(im, [row(p, a10), a10 * k], order=1, mode="constant").mean() + 0.002 * np.hypot(p[2], p[3])
    c0 = H / k / 4
    best = differential_evolution(cost, [(S["head"] - 15, S["head"] + 15), (0, H / k / 2), (-12, 12), (-12, 12)], args=(fall[0],), seed=1, popsize=40, maxiter=300)
    fine = differential_evolution(cost, [(v - w, v + w) for v, w in zip(best.x, (2, 1.5, 1.5, 1.5))], args=(fall[1],), seed=1, popsize=40, maxiter=300)
    P = fine.x
    print("heading, level, tilt", P.round(2), "score", -best.fun, -fine.fun)
    pa = (az - P[0]) % 360
    rr = (P[1] + P[2] * np.cos(np.radians(pa)) + P[3] * np.sin(np.radians(pa)) - rows_el[:, None]) * k
    edge_el = sky
cc = np.broadcast_to(pa * k, rr.shape)
strip = np.stack([map_coordinates(photo[..., i], [rr, cc], order=1, mode="nearest") for i in range(3)], -1)
land = rows_el[:, None] < (np.maximum(edge_el, sky) if whole else np.minimum(edge_el, sky))[None, :] - 0.04
# Rocks and ground close to the rover hide the foot of the hills.
clear = rows_el[:, None] > plain[None, :] + 0.12
hills = land & clear & (((depth == 0) & whole) | (depth > S["near"]))
beyond = hills & (depth == 0)
D = OUT_H / (EL1 - EL0) / 25  # rows per degree, 1 = as in Jezero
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
if DEBUG:
    dbg = np.clip(strip, 0, 255).astype(np.uint8)
    for line, col in ((sky, (255, 40, 40)), (edge_el, (40, 255, 40))):
        q = np.round((EL1 - line) / (EL1 - EL0) * OUT_H).astype(int)
        ok = (q >= 0) & (q < OUT_H)
        dbg[q[ok], np.where(ok)[0]] = col
    dbg[~hills] = dbg[~hills] // 2
    Image.fromarray(dbg).save("raw_data/pano/debug_%s.png" % sys.argv[1])
lin = np.clip(strip, 1, 255) ** 2.2
if not whole:
    # Where the photo's own ridge stands a little lower than the DTM's, the slope goes on up to it.
    lost = land & (rows_el[:, None] > edge_el[None, :] - 0.08) & (rows_el[:, None] > sky[None, :] - 0.7)
    for y in range(OUT_H - 2, -1, -1):
        lin[y] = np.where(lost[y][:, None], lin[y + 1], lin[y])
        rr[y] = np.where(lost[y], rr[y + 1], rr[y])
good_px = hills
if not whole:
    # Weight of the photo: nothing from outside its frame, none of the people and machines.
    inside = (rr > 3) & (rr < H - 4)
    used = map_coordinates((L > 6).astype(float), [np.clip(rr, 0, H - 1), cc], order=1, mode="nearest") > 0.99
    for bx0, by0, bx1, by1 in S.get("cut", ()):
        used &= ~((cc > bx0) & (cc < bx1) & (rr > by0) & (rr < by1))
    # (Deep shadow has no picture either.)
    if moon:
        used = binary_opening(used, iterations=2)
    bad = binary_opening(hills & ~(inside & used), iterations=3)
    if not moon:
        # (The camera's own foreground and the bright sky must not hem the hills.)
        fg = binary_dilation(~hills & (rows_el[:, None] < sky[None, :]), iterations=3)
        bad |= hills & (fg | (rows_el[:, None] > sky[None, :] - 0.25))
    good_px = hills & ~binary_dilation(bad, iterations=3)
# Boulders of the plain stand out dark against the hazy hills behind: cut them out.
lum0 = lin.mean(2)
back = hills & ((depth > 3500) | beyond)
near_plain = rows_el[:, None] < plain[None, :] + 0.6
ref = gaussian_filter(lum0 * back, (8, 60), mode=("nearest", "wrap")) / np.maximum(gaussian_filter(back.astype(float), (8, 60), mode=("nearest", "wrap")), 1e-4)
rocks = np.zeros_like(back) if not whole else binary_dilation(back & near_plain & (lum0 < 0.72 * ref), iterations=2) | (back & (rows_el[:, None] < plain[None, :] + 0.2))
hills &= ~rocks
# Each distance is compared with its own kind: haze makes the rim bright and the delta dark.
ratio = np.ones_like(lin)
s, wrap = (12 * D, 110 * OUT_W / 8192), ("nearest", "wrap")
gain = np.ones((OUT_H, N, 1))
# (The Moon has no air.)
BANDS = ((1400, 3500, 1.0), (3500, 9000, 1.0), (9000, 16000, 1.0), (16000, 50000, 1.0)) if moon else ((1400, 3500, 1.3), (3500, 7000, 1.6), (7000, 60000, 2.2), (0, 1, 2.4))
for lo, hi, k_air in BANDS:
    m = good_px & (depth >= lo) & (depth < hi)
    den = gaussian_filter(m.astype(float), s, mode=wrap)
    for i in range(3):
        mean = gaussian_filter(lin[..., i] * m, s, mode=wrap) / np.maximum(den, 1e-4)
        ratio[..., i] = np.where(m, lin[..., i] / np.maximum(mean, 1e-3), ratio[..., i])
    gain[m] = k_air
if not whole:
    v = np.where(good_px, np.log(np.clip(ratio.mean(2), 0.05, 20)), 0)
    if not moon:
        # Vignetting and exposure of the single frames: vertical steps. (The floor's own marks lie flat.)
        n = good_px.sum(0)
        v -= np.where(good_px, v.sum(0) / np.maximum(n, 1) * np.clip(n / 50, 0, 1), 0)
    # Broad light and shade belong to that day's Sun: mostly out. What is left keeps within bounds.
    den = gaussian_filter(good_px.astype(float), (7 * D, 40 * OUT_W / 8192), mode=wrap)
    v -= 0.65 * gaussian_filter(v, (7 * D, 40 * OUT_W / 8192), mode=wrap) / np.maximum(den, 1e-3)
    v = 0.4 * np.tanh(v / 0.4)
    ratio = np.repeat(np.exp(np.where(good_px, v, 0))[..., None], 3, axis=2)
lum = ratio.mean(2, keepdims=True)
# (The colour of a JPEG is coarse: only its broad part.)
tone = np.stack([gaussian_filter((ratio - lum)[..., i], (2, 4), mode=wrap) for i in range(3)], -1)
# Kilometres of dusty air flattened the photo; the game's haze is applied again on top.
out = np.clip(1 + (lum - 1) * gain + tone * gain * 0.6, 0.4, 1.7)
out[~binary_erosion(hills, iterations=1)] = 1
if not whole:
    # Weight of the photo: soft edges everywhere except at the ridges themselves.
    soft = 1 - np.clip(gaussian_filter(binary_dilation(bad, iterations=int(6 * D) + 2).astype(float), (4 * D, 14 * OUT_W / 8192), mode=wrap) * 2.2, 0, 1)
    weight = soft * trust[None, :]
alpha = np.where(depth > 0, 1 + 127 * np.log(np.clip(depth, 1000, S["far"] * 1000) / 1000) / np.log(S["far"]), 0)
alpha = np.where(hills, alpha, 0)
# The hills beyond go on below the edge of the plain: seen from higher up no gap opens there.
low = np.cumsum(beyond, axis=0) > 0
alpha[(beyond | (low & ~hills))] = 255
if whole:
    img = np.dstack([np.clip(out * 128, 0, 255), alpha])
else:
    # R, G: brightness (the hills are nearly grey), B: weight.
    v = np.clip(1 + (out.mean(2) - 1) * weight, 0, 1.99) * 128
    # (Carried on past the ridges: no bright or dark hem in the smaller mip levels.)
    img = np.dstack([v, v, weight * 255, alpha])
img = img.round().astype(np.uint8)
dst = os.path.join(ROOT, "pano.webp")
Image.fromarray(img, "RGBA").save(dst, quality=90, method=6, exact=True, alpha_quality=100)
print(img.shape, os.path.getsize(dst) // 1024, "KB; beyond the DTM:", f"{beyond.any(0).mean():.0%} of headings")
