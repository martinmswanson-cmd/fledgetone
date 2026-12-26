# The choirs made again from the same singers (VocalSet; Wilkins, Seetharaman, Wahl and Pardo, 2018,
# CC BY 4.0): python3 choir.py <repo root> <downloads> choir|choir-ooh
# Every singer was held by the same three-second loop, so the whole choir swelled together each time
# it came round. Here each singer is carried on alone, in pieces of their own, comes in a little
# after or before the others, and drifts in level by themselves; only then are they mixed. Two
# takes of each note, whose singers start, stand and drift differently. Notes are moved at most
# five semitones (seven where nobody sang nearer), the vowels staying where they are.
import glob
import re

from voices import *

ROOT, DL, SET = sys.argv[1:4]
VOWEL = {'choir': 'a', 'choir-ooh': 'u'}[SET]
STYLES = {'pp': 0, 'straight': 0, 'forte': 1}
NOTES = list(range(41, 84, 3))
MEN, WOMEN = (41, 65), (55, 84)
RANGE = {'m': (75, 520), 'f': (150, 1000)}
LENGTH = 6.5

paths = [p for p in sorted(glob.glob(os.path.join(DL, f'*_{VOWEL}.wav'))) if re.search(r'([mf]\d+)_long_(pp|straight|forte)_', p)]
files = read_all(paths)
with ThreadPoolExecutor(6) as ex:
    found = list(ex.map(lambda p: held_notes(mono(files[p]), *RANGE[os.path.basename(p)[0]]), paths))
takes = {0: [], 1: []}
for p, notes in zip(paths, found):
    singer, style = re.search(r'([mf]\d+)_long_(\w+)_', os.path.basename(p)).groups()
    for a, b, midi in notes:
        takes[STYLES[style]].append((singer, midi, mono(files[p])[int(max(0, a - 0.06) * SR): int(b * SR)]))
print(f'{len({t[0] for v in takes.values() for t in v})} singers, held notes: {len(takes[0])} soft, {len(takes[1])} loud')


def one_voice(take, target, rng, seed):
    """One singer on a note, held for LENGTH, or None."""
    singer, midi, y = take
    lo, hi = RANGE[singer[0]]
    y = psola(y, 2 ** ((target - midi) / 12), lo, hi)
    x = y[None, :]
    a, b = steady_span(x, 0.35, 0.15, drop=7)
    if b - a < 0.8 * SR:
        return None
    # On the note, but for the few cents singers differ by
    f = sung_pitch(y[a:b], lo * 0.7, hi * 1.45)
    f = f[f > 0]
    if len(f) < 20:
        return None
    off = 12 * math.log2(float(np.median(f)) / 440) + 69 - target
    if abs(off) > 1:
        return None
    r = 2 ** ((rng.normal(0, 0.05) - off) / 12)
    x = repitch(x, 12 * math.log2(r))
    a, b = int(a / r), int(b / r)
    x = level_out(x, a, b, most=6, over=0.5, leave=0.35)
    x, _ = carry_on(x, target, a, b, LENGTH + 1.2, seed=seed, piece=(0.7, 1.8), fade=0.16)
    if x.shape[1] < LENGTH * SR:
        return None
    x = x[0] / 10 ** (loudness(x, (0.3, 3)) / 20)
    # Drifting in level by about a decibel, each at a pace of their own
    t = np.arange(len(x)) / SR
    drift = sum(rng.normal(0, 0.7) * np.sin(2 * np.pi * t / rng.uniform(1.3, 4.5) + rng.uniform(0, 6.3)) for _ in range(3))
    return x * 10 ** (drift / 20)


def section(target, layer, t):
    rng = np.random.default_rng(target * 100 + layer * 10 + t)
    voices = []
    for singer in sorted({q[0] for q in takes[layer]}):
        lo, hi = MEN if singer[0] == 'm' else WOMEN
        mine = sorted((abs(q[1] - target), k) for k, q in enumerate(takes[layer]) if q[0] == singer)
        # (the nearest note they sang, their next nearest for the second take where it's near too)
        for reach in (5.3, 7.3):
            near = [k for d, k in mine if d <= reach]
            if near:
                break
        if not lo <= target <= hi or not near:
            continue
        k = near[t] if t < len(near) and abs(takes[layer][near[t]][1] - target) < 5.3 else near[0]
        v = one_voice(takes[layer][k], target, rng, int(rng.integers(1 << 30)))
        if v is not None:
            voices.append(v)
    out = np.zeros((2, int((LENGTH + 0.6) * SR)))
    for v, pan in zip(voices, rng.permutation(np.linspace(-0.85, 0.85, max(2, len(voices))))):
        d = int(SR * abs(rng.normal(0, 0.035)))
        n = min(len(v), out.shape[1] - d)
        g = 10 ** (rng.normal(0, 1.2) / 20)
        out[0, d: d + n] += g * math.cos((pan + 1) * math.pi / 4) * v[:n]
        out[1, d: d + n] += g * math.sin((pan + 1) * math.pi / 4) * v[:n]
    # (each note's loop as long as no other's, so a chord's notes never come round together)
    x, loop = bake_loop(out, int(rng.uniform(1.4, 2.8) * SR), int((LENGTH - 0.1) * SR), 0.6, 0.0, tail=0.1)
    return (target, layer, t), x, loop, len(voices)


if __name__ == '__main__':
    sounds, loops = {}, {}
    with ThreadPoolExecutor(6) as ex:
        for k, x, loop, n in ex.map(lambda j: section(*j), [(m, l, t) for m in NOTES for l in (0, 1) for t in (0, 1)]):
            sounds[k], loops[k] = x, loop
            if k[2] == 0:
                print(f'{NAMES[k[0] % 12]}{k[0] // 12 - 1} {"loud" if k[1] else "soft"}: {n} singers', end='; ')
    print()
    lv = {m: loudness(sounds[(m, 1, 0)], (0.3, 3)) for m in NOTES}
    add = curve(lv)
    for k in sounds:
        sounds[k] = sounds[k] * 10 ** ((lv[k[0]] + add[k[0]] - loudness(sounds[k], (0.3, 3))) / 20)
    write_set(ROOT, SET, sounds, loops=loops, fade=0.05)
