"""Rockfall sounds for src/venus/falls.mp3 out of field recordings.

Sources (all CC0 1.0, freesound.org, converted to 32 kHz mono wav):
  675741  "S10-20 Heavy stone falling onto stone", craigsmith
  389303  "rockfall2a", AlanCat (rocks falling down a cliff)
  870683  "Earthquake Rumble, Low Frequency", CHallSmith
Usage: python tools/venus_falls.py <folder with the wavs>   (needs ffmpeg)
Layout, s: 5 impacts in slots of 1.2; from 6.0 a slide of 8; from 14.0 a rumble of 9.
"""
import subprocess
import sys
import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, resample_poly, sosfiltfilt

RATE = 16000


def load(name):
    rate, x = wavfile.read(f'{sys.argv[1]}/{name}.wav')
    x = resample_poly(x.astype(float) / 32768, RATE // 1000, rate // 1000)
    return sosfiltfilt(butter(3, 35, 'highpass', fs=RATE, output='sos'), x)


def cut(x, at, seconds, slot, rise, fall):
    n = int(seconds * RATE)
    y = x[int(at * RATE):int(at * RATE) + n].copy()
    y = np.pad(y, (0, n - len(y)))
    t = np.arange(n) / RATE
    y *= np.clip(t / rise, 0, 1) * np.clip((seconds - t) / fall, 0, 1) ** 1.5
    return np.pad(y / abs(y).max(), (0, int(slot * RATE) - n))


stone, slide, rumble = load('675741'), load('389303'), load('870683')
env = np.sqrt(np.convolve(stone ** 2, np.ones(160) / 160, 'same'))
hits, i = [], 0
while i < len(env) and len(hits) < 5:
    if env[i] > 0.12 * env.max():
        hits.append(i / RATE)
        i += int(1.4 * RATE)
    i += 1
print('impacts at', [round(h, 2) for h in hits])
out = [cut(stone, max(0, h - 0.02), 1.1, 1.2, 0.005, 0.5) for h in hits]
out += [cut(stone, max(0, hits[0] - 0.02), 1.1, 1.2, 0.005, 0.5)] * (5 - len(hits))
out += [cut(slide, 0.1, 8, 8, 0.05, 4), cut(rumble, 5, 9, 9, 2, 5)]
y = np.concatenate(out) * 0.9
wavfile.write('raw_data/venus/falls.wav', RATE, (y * 32767).astype(np.int16))
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', 'raw_data/venus/falls.wav', '-c:a', 'libmp3lame', '-b:a', '56k', 'src/venus/falls.mp3'], check=True)
