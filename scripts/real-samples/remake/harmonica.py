# The harmonica made again from VCSL's recordings (Versilian Studios, CC0):
#   python3 harmonica.py <repo root> <downloads> special20|super64
# special20 (two ten-hole harps, in C and in F):
#   harmonica          soft, plain and accented notes, two takes of each, carried on so that no
#                      second comes round again
#   harmonica-long     notes held a while: a gentle vibrato of the hand or none played softly, the
#                      breath's own played hard, its second take bent up into its pitch
#   harmonica-short    quick notes, tongued short (the F harp's staccato, two takes)
#   harmonica-release  the reed as the breath stops
# super64: another instrument to compare, a chromatic harmonica, in the same sets' places
import glob
import re

from common import *

ROOT, DL, WHICH = sys.argv[1:4]
C, F, X = 'Special20-C', 'Special20-F', 'Super64'
found = {}
for p in sorted(glob.glob(os.path.join(DL, '*Harmonica-Hohner-*.wav'))):
    m = re.search(r'Harmonica-Hohner-(Special20-[CF]|Super64)__(Sustains|Releases)__(\w+?)__.*_([A-G]s?\d)(?:_?(?:rr)?(\d))?\.wav', p)
    if m and (WHICH == 'super64') == (m[1] == X):
        found.setdefault((m[1], m[2][0] + m[3]), {}).setdefault(note_midi(m[4]) + 12, []).append(p)
files = read_all([p for t in found.values() for v in t.values() for p in v], 1)
UNTIL = 5.5


def bend_in(x, cents=90, over=0.13):
    """A note that starts `cents` low and is bent up to its pitch."""
    n = int(over * 2 * SR)
    t = np.arange(n) / SR
    rate = 2 ** (-cents * 0.5 * (1 + np.cos(np.pi * np.clip(t / over, 0, 1))) / 1200)
    at = np.concatenate([[0], np.cumsum(rate)[:-1]])
    k = int(at[-1]) + 1
    return np.concatenate([np.stack([np.interp(at, np.arange(ch.shape[0]), ch) for ch in x]), x[:, k:]], axis=1), n - k


def held(path, was, midi, seed, scoop=False):
    x = files[path]
    x, _ = tuned(x[:, start_of(mono(x)):], was, a=0.3, b=2.0)
    if was != midi:
        x = repitch(x, midi - was)
    a, b = steady_span(x, 0.4, 0.35, drop=8)
    x = level_out(x, a, b, most=5, over=0.6, leave=0.4)
    if scoop:
        x, later = bend_in(x)
        a, b = a + later, b + later
    return carry_on(x, midi, a, b, UNTIL, seed=seed, piece=(0.9, 2.0), fade=0.15)


def pick(tables, midi, reach):
    """The nearest recording to a note among several kinds, the first kinds first."""
    for key in tables:
        table = found.get(key, {})
        near = sorted((abs(q - midi), q) for q in table if abs(q - midi) <= reach)
        if near:
            return table[near[0][1]][0], near[0][1]
    return None


GRID = [60, 64, 67, 72, 76, 79, 84, 88, 91, 96] if WHICH == 'special20' else sorted(found[(X, 'SNormal')])
if WHICH == 'special20':
    PLAIN = [[[(C, 'SSoft')], [(F, 'SHandVib'), (C, 'SSoft')]], [[(C, 'SNormal'), (C, 'SVib')], [(F, 'SNormal'), (F, 'SAccented')]], [[(F, 'SAccented'), (C, 'SVib')], [(C, 'SNormal')]]]
    LONG = [[[(F, 'SHandVib'), (C, 'SSoft')], [(C, 'SSoft')]], [[(C, 'SVib')], [(F, 'SVib'), (C, 'SVib')]]]
else:
    PLAIN = [[[(X, 'SNormal')], [(X, 'SAccented')]]]
    LONG = [[[(X, 'SVib')], [(X, 'SVib')]]]
jobs = []
for m in GRID:
    for l, takes in enumerate(PLAIN):
        for t, tables in enumerate(takes):
            got = pick(tables, m, 2 if t else 3) or pick(takes[0], m, 3)
            jobs.append((('plain', m, l, t), got, m, False))
    for l, takes in enumerate(LONG):
        for t, tables in enumerate(takes):
            got = pick(tables, m, 2) or pick(takes[0], m, 3)
            # (the harder second take bent up into its pitch)
            jobs.append((('long', m, l, t), got, m, t == 1 and l == len(LONG) - 1))
with ThreadPoolExecutor(6) as ex:
    made = dict(ex.map(lambda j: (j[0], held(j[1][0], j[1][1], j[2], sum(j[0][1:]) * 7 + j[0][1], j[3])), jobs))
plain = {k[1:]: v[0] for k, v in made.items() if k[0] == 'plain'}
long = {k[1:]: v[0] for k, v in made.items() if k[0] == 'long'}
# Every loudness's recording as loud (the app sets the loudness from the velocity), on a smooth curve
top = len(PLAIN) - 1
lv = {m: loudness(plain[(m, min(1, top), 0)], (0.05, 1.5)) for m in GRID}
add = curve(lv)
for table in (plain, long):
    for k in table:
        table[k] = table[k] * 10 ** ((lv[k[0]] + add[k[0]] - loudness(table[k], (0.05, 1.5))) / 20)
short = {}
if WHICH == 'special20':
    for m, ps in found[(F, 'SStac')].items():
        for t in (0, 1):
            x = files[ps[t % len(ps)]]
            short[(m, 0, t)] = tuned(x[:, start_of(mono(x)):], m, a=0.05, b=0.3)[0][:, : int(0.9 * SR)]
    # (the F harp has no low C: the C harp's, stopped)
    for t in (0, 1):
        x = plain[(60, 1, 0)][:, : int(0.32 * SR)].copy()
        x[:, -int(0.1 * SR):] *= np.linspace(1, 0, int(0.1 * SR)) ** 2
        short[(60, 0, t)] = x
    near = lambda m: min(GRID, key=lambda q: abs(q - m))
    for (m, l, t), x in short.items():
        q = near(m)
        short[(m, l, t)] = x * 10 ** ((loudness(plain[(q, 1, 0)], (0.0, 0.25)) - loudness(x, (0.0, 0.15))) / 20)
ends = {}
kind = (C, 'RNormal') if WHICH == 'special20' else (X, 'RNormal')
drop = []
for m, ps in found.get(kind, {}).items():
    x = files[ps[0]]
    src = files[found[(kind[0], 'SNormal')][m][0]] if m in found[(kind[0], 'SNormal')] else None
    if src is not None:
        drop.append(20 * math.log10(np.abs(x).max() / np.abs(src).max()))
    y = x[:, start_of(mono(x)):][:, : int(0.6 * SR)]
    ends[(m, 0, 0)] = y * 0.5 / np.abs(y).max()
if drop:
    print(f'a release peaks {np.median(drop):+.0f} dB against its note')
gain = 0.89 / max(np.abs(x).max() for t in (plain, long, short) for x in t.values())
write_set(ROOT, 'harmonica', plain, loops={k[1:]: v[1] for k, v in made.items() if k[0] == 'plain'}, gain=gain, fade=0.05)
write_set(ROOT, 'harmonica-long', long, loops={k[1:]: v[1] for k, v in made.items() if k[0] == 'long'}, gain=gain, fade=0.05)
if short:
    write_set(ROOT, 'harmonica-short', short, gain=gain, fade=0.1)
if ends:
    write_set(ROOT, 'harmonica-release', ends, fade=0.2)
