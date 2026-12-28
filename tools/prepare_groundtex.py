"""Ground close-up of Jezero from a real photograph, for the sand and gravel near the camera.

Source: PIA25340 (Perseverance's WATSON camera, sol 653: the ground at Three Forks round a
sample tube; the 18.6 cm tube gives the scale, 3.9 mm per pixel). A clean 1.5 m square
of it, its uneven light flattened, colour kept only as deviations from its mean (the game's
albedo comes from HiRISE). Output: public/data/mars/ground.webp, 384 x 384, mean 0.5.

Usage: python tools/prepare_groundtex.py
"""
import os

import numpy as np
from PIL import Image
from scipy import ndimage

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
im = Image.open(os.path.join(ROOT, "raw_data", "marsedl", "PIA25340.jpg")).convert("RGB")
a = np.asarray(im.crop((6, 850, 390, 1234))).astype(np.float32) / 255
a = np.maximum(a, 0.02) ** 2.2
low = np.stack([ndimage.gaussian_filter(a[..., c], 45, mode="reflect") for c in range(3)], -1)
r = a / low
lum = r @ np.array([0.3, 0.59, 0.11])
r = lum[..., None] * (1 + 0.6 * (r / lum[..., None] - 1))
r = 1 + 0.5 * np.tanh((r / r.mean() - 1) / 0.5)
r /= r.mean()
Image.fromarray(np.clip(r * 127.5, 0, 255).astype(np.uint8)).save(os.path.join(ROOT, "public", "data", "mars", "ground.webp"), quality=82, method=6)
