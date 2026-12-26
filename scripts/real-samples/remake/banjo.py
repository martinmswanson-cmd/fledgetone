# The banjo made again from its library's recordings (Ganjo, Karoryfer Samples, CC0):
#   python3 banjo.py <repo root> <downloads>
# Of its 61 recordings about a third ring freely; the rest are choked after a moment, or the same one
# twice. Each note is made from the four nearest that ring (at most 4 semitones away), so four
# strokes in a row differ, all evened in loudness, brightness and how fast they die away; soft
# strokes darker, hard ones brighter.
import glob
import re

from common import *

ROOT, DL = sys.argv[1:3]
GRID = [39, 42, 45, 48, 51, 54, 57, 60, 63, 66, 69, 71]
BRIGHT = [-3, 2, 6]  # dB above 1200 Hz, soft to hard
KEEP = 1.9

paths = sorted(glob.glob(os.path.join(DL, '*.wav')))
files = read_all(paths, 2)
db = lambda x: 10 * math.log10(float(np.mean(x ** 2)) + 1e-20)


def fall(x, at):
    """How far a stroke has died away by `at` seconds, dB."""
    y = mono(x)
    return db(y[int(at * SR): int((at + 0.06) * SR)]) - db(y[int(0.02 * SR): int(0.08 * SR)])


def highs(x):
    y = mono(x)[: int(0.3 * SR)]
    p = np.abs(np.fft.rfft(y * np.hanning(len(y)))) ** 2
    f = np.fft.rfftfreq(len(y), 1 / SR)
    return 10 * math.log10(p[f > 1200].sum() / p.sum())


good, seen = [], []
for p in paths:
    m = re.search(r'- ([A-G]s?\d)(?:_\d+)?\.wav', p)
    midi = note_midi(m[1]) - 12
    x = files[p][:, start_of(mono(files[p])):]
    n = int(0.18 * SR)
    # (a high string dies away sooner by nature)
    if midi < 62 and (x.shape[1] < 1.0 * SR or fall(x, 0.3) < -21 or fall(x, 0.9) < -70):
        continue
    if midi >= 62 and (x.shape[1] < 0.85 * SR or fall(x, 0.3) < -27):
        continue
    if any(np.corrcoef(mono(x)[:n], s)[0, 1] > 0.995 for s in seen):
        continue
    seen.append(mono(x)[:n])
    x, c = tuned(x, midi, a=0.05, b=0.5)
    good.append((midi, m[0][2:-4], x, c))
print(f'{len(good)} of {len(paths)} ring:', ' '.join(f'{n}{c:+.0f}' for _, n, _, c in good))
bright = float(np.median([highs(x) for _, _, x, _ in good]))


def even_fall(x):
    """Dying away at one pace: 15 dB over the first 0.3 s, 34 by 0.9 s, changed by at most 14 dB, the recording's noise never raised."""
    t = np.arange(x.shape[1]) / SR
    want = np.interp([0.05, 0.3, 0.6, 0.9], [0.05, 0.3, 0.9], [0, -15, -34])
    has = [0.0] + [fall(x, a) for a in (0.3, 0.6, 0.9)]
    add = np.clip(np.array(want) - has, -14, 14)
    e, h = envelope(mono(x), 0.03)
    level = 20 * np.log10(np.interp(t, np.arange(len(e)) * h / SR, e) / e.max() + 1e-9)
    # (no more help from 45 dB down, none from 60)
    g = np.interp(t, [0.05, 0.3, 0.6, 0.9], add) * np.where(level > -45, 1, np.clip((level + 60) / 15, 0, 1))
    k = int(0.05 * SR)
    g = np.convolve(np.pad(g, k, mode='edge'), np.hanning(2 * k + 1) / np.hanning(2 * k + 1).sum(), 'valid')
    return x * 10 ** (g / 20)


sounds = {}
for m in GRID:
    near = sorted((g for g in good if abs(g[0] - m) <= 4), key=lambda g: (abs(g[0] - m), -fall(g[2], 0.3)))[:4]
    print(f'{NAMES[m % 12]}{m // 12 - 1}:', ' '.join(f'{n}({q - m:+d})' for q, n, _, _ in near))
    for t in range(4):
        q, name, x, _ = near[t % len(near)]
        x = even_fall(repitch(x, m - q) if q != m else x)[:, : int(KEEP * SR)]
        # Most of a take's difference in brightness taken out, some left
        x = shelf(x, 1200, float(np.clip(0.7 * (bright - highs(x)), -8, 8)))
        # The same recording again (few high notes ring): plucked a little nearer the bridge
        if t >= len(near):
            x = shelf(x, 900, 3.5)
        for l, b in enumerate(BRIGHT):
            sounds[(m, l, t)] = shelf(x, 1200, b)
lv = {m: float(np.mean([loudness(sounds[(m, 1, t)], (0, 0.5)) for t in range(4)])) for m in GRID}
add = curve(lv, tilt=0.5)
for k in sounds:
    sounds[k] = sounds[k] * 10 ** ((lv[k[0]] + add[k[0]] - loudness(sounds[k], (0, 0.5))) / 20)
write_set(ROOT, 'banjo', sounds, fade=0.4)
