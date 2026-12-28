"""Where Mars 2020's landing hardware lies, in game coordinates.

Registers the HiRISE frame of 19 Feb 2021 (PIA24333: rover, parachute, backshell, heat
shield, descent-stage crash - taken a day after the landing) to the game's own HiRISE
orthophoto with SIFT matches and prints each object's x/z. The points were picked by eye
in PIA24333~large.jpg (1920 px wide).
"""
import os

import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
A = cv2.imread(os.path.join(ROOT, "raw_data", "marsedl", "PIA24333L.jpg"), 0)
B = cv2.imread(os.path.join(ROOT, "public", "data", "mars", "ortho.webp"), 0)
SIZE = 5998.0
PTS = {"rover": (600, 537.3), "parachute": (157, 260), "backshell": (146.2, 271.5), "stage": (384, 292), "heatshield": (1221.5, 307.5)}

clahe = cv2.createCLAHE(3.0, (16, 16))
s = cv2.SIFT_create(12000, contrastThreshold=0.02)
ka, da = s.detectAndCompute(clahe.apply(A), None)
kb, db = s.detectAndCompute(clahe.apply(B), None)
m = cv2.FlannBasedMatcher(dict(algorithm=1, trees=5), dict(checks=200)).knnMatch(da, db, k=2)
g = [a for a, b in m if a.distance < 0.8 * b.distance]
P = np.float32([ka[i.queryIdx].pt for i in g])
Q = np.float32([kb[i.trainIdx].pt for i in g])
H, ok = cv2.estimateAffine2D(P, Q, ransacReprojThreshold=6, maxIters=20000, confidence=0.9999)
r = np.linalg.norm(P @ H[:, :2].T + H[:, 2] - Q, axis=1)[ok.ravel() > 0]
print(f"matches {len(g)}, inliers {len(r)}, rms {np.sqrt((r**2).mean()):.1f} px of {SIZE / B.shape[1]:.2f} m;", H.round(3).tolist())
for k, (x, y) in PTS.items():
    q = H @ np.array([x * A.shape[1] / 1280, y * A.shape[1] / 1280, 1])
    gx, gz = (q + 0.5) / B.shape[1] * SIZE - SIZE / 2
    print(f"{k:11s} x {gx:8.1f}  z {gz:8.1f}")
