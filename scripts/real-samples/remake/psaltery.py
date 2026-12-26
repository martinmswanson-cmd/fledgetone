# The bowed psaltery made again from its library's recordings (VCSL, CC0):
#   python3 psaltery.py <repo root> <downloads>
# bowed-psaltery          long bows, carried on in pieces of different lengths; each note's second
#                         take is the string beside it, brought to its pitch
# bowed-psaltery-short    short strokes (its spiccato), for quick notes, two takes the same way
# bowed-psaltery-release  the string ringing on as the bow leaves it
import glob
import re

from common import *

ROOT, DL = sys.argv[1:3]


def folder(what):
    return {note_midi(re.search(r'BowedPsaltery_([A-G]s?\d)_', p)[1]) + 12: p for p in glob.glob(os.path.join(DL, f'*{what}__BowedPsaltery_*.wav'))}


long, short = folder('LongBow'), folder('Spiccato')
files = read_all([*long.values(), *short.values()], 2)
low = lambda x, hz: np.fft.irfft(np.fft.rfft(x, axis=1) / np.sqrt(1 + (hz / np.maximum(np.fft.rfftfreq(x.shape[1], 1 / SR), 1)) ** 8), x.shape[1], axis=1)
notes = sorted(long)
held, ends = {}, {}
for m, p in long.items():
    x = files[p]
    x, cents = tuned(low(x[:, start_of(mono(x)):], 130), m, a=0.5, b=2.0)
    x, _ = prompt(x, within=0.12)
    a, b = steady_span(x, 0.35, 0.15, drop=6)
    e, h = envelope(mono(x), 0.02)
    # The bow leaves the string where the level starts down for good
    lift = b + int(0.1 * SR)
    ends[m] = x[:, lift:]
    # (from just after it speaks: a bow that gathers for half a second made every note of a line swell)
    x = level_out(x, max(int(0.32 * SR), a - int(0.25 * SR)), b, most=9, over=0.2, leave=0.25)
    held[m] = (x, a, b)
    print(f'{NAMES[m % 12]}{m // 12 - 1} {cents:+.0f} cents, steady {(b - a) / SR:.1f} s, rings on {ends[m].shape[1] / SR:.1f} s, {loudness(ends[m], (0, 0.2)) - loudness(x[:, a:b], (0, 5)):+.0f} dB')


def beside(table, m):
    """The nearest other note of a table: 2 semitones off at most, the lower first."""
    return next(q for q in (m - 2, m + 2) if q in table)


sounds, loops, quick, ring = {}, {}, {}, {}
for m in notes:
    for t, q in enumerate((m, beside(held, m))):
        x, a, b = held[q]
        r = 2 ** ((m - q) / 12)
        if q != m:
            x, a, b = repitch(x, m - q), int(a / r), int(b / r)
        sounds[(m, 0, t)], loops[(m, 0, t)] = carry_on(x, m, a, b, 5.6, seed=m * 2 + t, piece=(0.6, 1.4))
        y = files[short[q]]
        y, _ = tuned(low(y[:, start_of(mono(y)):], 130), q, a=0.05, b=0.5)
        quick[(m, 0, t)] = (repitch(y, m - q) if q != m else y)[:, : int(2.2 * SR)]
        z = ends[q]
        ring[(m, 0, t)] = (repitch(z, m - q) if q != m else z)[:, : int(3 * SR)]
for table, window in ((sounds, (0.3, 2.0)), (quick, (0.0, 0.3))):
    lv = {m: loudness(table[(m, 0, 0)], window) for m in notes}
    add = curve(lv)
    print('evened (dB):', ' '.join(f'{m}:{add[m]:+.1f}' for m in notes))
    for (m, l, t), x in table.items():
        table[(m, l, t)] = x * 10 ** ((lv[m] + add[m] - loudness(x, window)) / 20)
# A short stroke's knock 5 dB under the start of a long one, which lasts
gap = -5 + np.mean([loudness(sounds[(m, 0, 0)], (0.1, 0.5)) - loudness(quick[(m, 0, 0)], (0.0, 0.3)) for m in notes])
quick = {k: x * 10 ** (gap / 20) for k, x in quick.items()}
for k, x in ring.items():
    ring[k] = x * 10 ** ((-20 - loudness(x, (0, 0.2))) / 20)
    ring[k][:, : int(0.06 * SR)] *= np.sin(np.linspace(0, np.pi / 2, int(0.06 * SR))) ** 2
gain = 0.89 / max(max(np.abs(x).max() for x in t.values()) for t in (sounds, quick))
write_set(ROOT, 'bowed-psaltery', sounds, loops=loops, gain=gain, fade=0.05)
write_set(ROOT, 'bowed-psaltery-short', quick, gain=gain, fade=0.8)
write_set(ROOT, 'bowed-psaltery-release', ring, fade=1.2)
