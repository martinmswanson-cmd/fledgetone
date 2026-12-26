# New instruments: python3 new_instruments.py <repo root> <downloads> soft-piano|steel-guitar|erhu
#   soft-piano    Osiris Piano (Versilian Studios and Karoryfer Lecolds, CC0): a worn Yamaha C2
#                 grand played very softly with the soft pedal down. <downloads>: UC-Sus/A
#   steel-guitar  Meta Steel Guitar (Meta, CC0), from its 24-bit release: each note low on the neck,
#                 three strengths; the second take is the next fret's, a semitone down
#   erhu          aliexpress-erhu (sfzinstruments, CC0): bows of two takes carried on without a short
#                 loop, and erhu-short, its short strokes, four of each
import glob
import re

from voices import *

ROOT, DL, WHICH = sys.argv[1:4]


def ring(x, seconds, fade=0.8):
    """At most `seconds` of a ringing note, dying away over the last `fade`."""
    x = x[:, : int(seconds * SR)].copy()
    f = min(int(fade * SR), x.shape[1] // 2)
    x[:, -f:] *= np.cos(np.linspace(0, np.pi / 2, f)) ** 2
    return x


def narrow(x, width):
    """The two microphones brought closer together: spaced wide apart, some notes all but cancel in mono."""
    if x.shape[0] < 2:
        return x
    mid, side = (x[0] + x[1]) / 2, (x[0] - x[1]) / 2 * width
    return np.stack([mid + side, mid - side])


def power(x, window):
    """How loud both channels are together, dB."""
    return 10 * np.log10(sum(10 ** (loudness(c[None], window) / 10) for c in x) / len(x))


def even(sounds, layer, window, degree=2, others=None):
    """Every note on a smooth line of loudness, by its `layer`'s first take; the others moved with it, or each to it."""
    notes = sorted({k[0] for k in sounds})
    lv = {m: power(sounds[(m, layer, 0)], window) for m in notes}
    add = curve(lv, degree)
    for k in sounds:
        now = lv[k[0]] if others == 'with' else power(sounds[k], window)
        sounds[k] = sounds[k] * 10 ** ((lv[k[0]] + add[k[0]] - now) / 20)


if WHICH == 'soft-piano':
    paths = {}
    for p in glob.glob(os.path.join(DL, '*Piano_UC-Sus_MicA_*.flac')):
        m = re.search(r'MicA_([A-G])(-?\d)_vl([12])\.flac', p)
        # (its C3 is middle C)
        paths[(24 + 12 * int(m[2]) + 'C D EF G A B'.index(m[1]), int(m[3]) - 1, 0)] = p
    files = read_all(list(paths.values()), 2)
    sounds = {}
    for k, p in paths.items():
        x = files[p][:, start_of(mono(files[p])):]
        sounds[k] = ring(narrow(x, 0.5), float(np.interp(k[0], [30, 60, 90, 105], [8, 6.5, 3.5, 2.5])))
    for m in sorted({k[0] for k in sounds}):
        print(m, f'{cents_off(sounds[(m, 1, 0)], m) or 0:+.0f}', end='  ')
    even(sounds, 1, (0, 1.0), 3)
    write_set(ROOT, 'soft-piano', sounds)
elif WHICH == 'steel-guitar':
    STRINGS = [('LowE', 40, 44), ('A', 45, 49), ('D', 50, 54), ('G', 55, 58), ('B', 59, 63), ('HighE', 64, 84)]
    NOTES = range(40, 85, 3)
    paths = {}
    for p in glob.glob(os.path.join(DL, '*GuitarSteel_String*.wav')):
        m = re.search(r'String(\w+?)_Vel0(\d)_([A-G]s?\d)_', p)
        paths[(m[1], note_midi(m[3]), int(m[2]) - 1)] = p
    jobs = {}
    for m in NOTES:
        s = next(n for n, lo, hi in STRINGS if lo <= m <= hi)
        for l in range(3):
            jobs[(m, l, 0)] = (paths[(s, m, l)], m)
            jobs[(m, l, 1)] = (paths[(s, m + 1, l)], m + 1) if (s, m + 1, l) in paths else (paths[(s, m - 1, l)], m - 1)
    files = read_all([p for p, _ in jobs.values()], 2)
    sounds, off = {}, []
    for k, (p, was) in jobs.items():
        x = files[p][:, start_of(mono(files[p])):]
        y, cents = tuned(repitch(x, k[0] - was), k[0], most=40)
        off.append(cents or 0)
        sounds[k] = ring(narrow(y, 0.7), float(np.interp(k[0], [40, 64, 84], [5.5, 4.5, 2.5])))
    print('tuned by', f'{min(off):+.0f} to {max(off):+.0f} cents')
    even(sounds, 1, (0, 0.5))
    write_set(ROOT, 'steel-guitar', sounds)
elif WHICH == 'erhu':
    found = {}
    for p in glob.glob(os.path.join(DL, '*erhu_*_rr?.wav')):
        m = re.search(r'erhu_([a-g]b?\d)_(sus|stac)_rr(\d)\.wav', p)
        if m:
            # (its d5 is the erhu's lower open string, the D above middle C)
            found[(m[2], note_midi(m[1]) - 12, int(m[3]) - 1)] = p
    files = read_all(list(found.values()), 2)
    LOW = min(k[1] for k in found)
    f = sung_pitch(mono(files[found[('sus', LOW, 0)]]), 100, 1200)
    print('the lowest sounds', round(69 + 12 * math.log2(float(np.median(f[f > 0])) / 440), 1), 'named', LOW)
    GRID = [m for m in range(LOW, 82, 2) if ('sus', m, 0) in found]

    def bow(job):
        m, l, t = job
        x = files[found[('sus', m, t)]]
        x, _ = tuned(narrow(x[:, start_of(mono(x)):], 0.4), m, a=0.7, b=3.0)
        # (some bows reach their pitch only after a third of a second: brought there sooner)
        true = sing_true(x, m, 440 * 2 ** ((m - 72) / 12), 440 * 2 ** ((m - 66) / 12), 0.03, 0.14)
        x = x if true is None else true
        a, b = steady_span(x, 0.35, 0.2, drop=8)
        return job, *carry_on(level_out(x, a, b, most=5, over=0.6, leave=0.4), m, a, b, 6.0, seed=m * 3 + t, piece=(0.7, 1.6), fade=0.15)

    with ThreadPoolExecutor(6) as ex:
        made = list(ex.map(bow, [(m, 0, t) for m in GRID for t in (0, 1) if (m, t) != (80, 1)]))
    # (the top note's second take slides up into its pitch for half a second: its first plays again)
    sounds, loops = {k: x for k, x, _ in made}, {k: lp for k, _, lp in made}
    print('no loop found:', [k for k, lp in loops.items() if not lp])
    even(sounds, 0, (0.1, 2))
    short = {}
    for m in GRID:
        for t in range(4):
            x = files[found[('stac', m, t)]]
            x = tuned(narrow(x[:, start_of(mono(x)):], 0.4), m, a=0.05, b=0.25)[0][:, : int(0.8 * SR)]
            short[(m, 0, t)] = x * 10 ** ((power(sounds[(m, 0, 0)], (0.1, 0.5)) - power(x, (0, 0.2))) / 20)
    gain = 0.89 / max(np.abs(x).max() for table in (sounds, short) for x in table.values())
    write_set(ROOT, 'erhu', sounds, loops=loops, shared={'80_0_1': '80_0_0'}, gain=gain, fade=0.05)
    write_set(ROOT, 'erhu-short', short, gain=gain, fade=0.08)
