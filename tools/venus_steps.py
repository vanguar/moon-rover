"""Cuts single footsteps out of field recordings into src/venus/steps.wav.

Sources (both CC0 1.0, freesound.org, converted to 32 kHz mono wav):
  705743  "Footsteps wearing sneakers and jeans walking on dry sand in the desert", felix.blume
  349079  "Hiking on Hard Ground 2", Yoyodaman234
Usage: python tools/venus_steps.py <folder with 705743.wav and 349079.wav> [spectrogram.png]
The file: 24 slots of SLOT seconds at 12 kHz: 16 steps on sand, then 8 on hard ground.
"""
import sys
import numpy as np
from scipy.io import wavfile
from scipy.signal import butter, resample_poly, sosfiltfilt

SLOT, OUT_RATE = 0.4, 12000


def steps(path, count, length, gap, low):
    rate, x = wavfile.read(path)
    x = sosfiltfilt(butter(4, low, 'highpass', fs=rate, output='sos'), x.astype(float) / 32768)
    win = int(rate * 0.012)
    env = np.sqrt(np.convolve(x * x, np.ones(win) / win, 'same'))
    # A step: the level jumps well above what was there just before.
    before, after = int(rate * 0.09), int(rate * 0.05)
    c = np.concatenate([[0], np.cumsum(env)])
    i = np.arange(before, len(x) - int(rate * 0.6), int(rate * 0.004))
    prev, nxt = (c[i] - c[i - before]) / before, (c[i + after] - c[i]) / after
    rise = nxt / (prev + 1e-5)
    found = []
    for k in np.argsort(-(rise * np.minimum(nxt / np.percentile(nxt, 95), 1))):
        if all(abs(i[k] - f) > rate * gap for f in found):
            found.append(i[k])
        if len(found) >= count * 2:
            break
    clips = []
    for f in found:
        a = f - int(rate * 0.012)
        clip = x[a:a + int(rate * SLOT)].copy()
        t = np.arange(len(clip)) / rate
        clip *= np.clip(t / 0.006, 0, 1) * np.clip((length - t) / (length * 0.45), 0, 1) ** 1.5
        clips.append(clip)
    # The most typical ones: no stray clicks (crest) and no odd loudness.
    level = np.array([np.sqrt((q * q).mean()) for q in clips])
    crest = np.array([abs(q).max() for q in clips]) / level
    odd = abs(np.log(level / np.median(level))) + 0.7 * np.clip(np.log(crest / np.median(crest)), 0, None)
    return rate, [clips[k] for k in np.argsort(odd)[:count]]


def main():
    src, out = sys.argv[1], []
    for name, count, length, gap, low in (('705743', 16, 0.38, 0.5, 110), ('349079', 8, 0.2, 0.4, 70)):
        rate, clips = steps(f'{src}/{name}.wav', count, length, gap, low)
        for q in clips:
            y = resample_poly(q, OUT_RATE // 1000, rate // 1000)[:int(SLOT * OUT_RATE)]
            y = np.pad(y, (0, int(SLOT * OUT_RATE) - len(y))) / np.sqrt((y * y).sum() / OUT_RATE) * 0.035
            e = np.cumsum(y * y) / (y * y).sum()
            p = abs(np.fft.rfft(y)) ** 2
            print(name, f'90% of the energy by {np.argmax(e > 0.9) / OUT_RATE * 1000:.0f} ms, centre {(p * np.fft.rfftfreq(len(y), 1 / OUT_RATE)).sum() / p.sum():.0f} Hz, peak {abs(y).max():.2f}')
            out.append(y)
    y = np.concatenate(out)
    y *= 0.95 / abs(y).max()
    wavfile.write('src/venus/steps.wav', OUT_RATE, (y * 32767).astype(np.int16))
    if len(sys.argv) > 2:
        from PIL import Image
        from scipy.signal import spectrogram
        S = 10 * np.log10(spectrogram(y, OUT_RATE, nperseg=256, noverlap=200)[2] + 1e-12)
        S = np.clip((S - S.max() + 60) / 60, 0, 1)[::-1]
        Image.fromarray((S * 255).astype('uint8')).resize((1500, 260)).save(sys.argv[2])


main()
