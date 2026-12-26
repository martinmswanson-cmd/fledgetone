# The solo voice made again from its library's recordings (Legato Vocal Tutorial, sung by a bass,
# CC0): python3 solo_voice.py <repo root> <held and short notes> <transitions>
# solo-voice        held "ah"s, two different recordings of each note (its own and the semitone
#                   above, brought down), carried on with no second coming round again; a softer
#                   loudness, darker
# solo-voice-short  quick notes, four recordings each
# solo-voice-slur   one note sung into the next: a recording for each pair up to an octave apart,
#                   its name's take the interval + 12 (songSamples.ts slurTake)
import glob
import re

from voices import *

ROOT, DL, CHANGES = sys.argv[1:4]
paths = {}
for p in glob.glob(os.path.join(DL, '*.wav')):
    m = re.search(r'vowel_a_([a-g]b?\d)(?:_short_rr(\d))?\.wav', p)
    if m:
        paths[(note_midi(m[1]) - 12, int(m[2]) - 1 if m[2] else -1)] = p
files = read_all(list(paths.values()))
notes = sorted({k[0] for k in paths if k[1] < 0})
GRID = [m for m in notes if (m - notes[0]) % 2 == 0]
UNTIL = 7.0


# (his lowest two notes growl up to a semitone and a half sharp: the next ones, brought down)
LOW = 38


def held(job):
    m, t = job
    q = max(m, LOW) + t if m + t in notes else m - 1
    x = files[paths[(q, -1)]]
    x, c = tuned(x[:, start_of(mono(x)):], q, a=0.4, b=3.0)
    if abs(q - m) == 1:
        x = repitch(x, m - q)
    elif q != m:
        x = psola(mono(x), 2 ** ((m - q) / 12), 50, 420)[None]
    a, b = steady_span(x, 0.45, 0.3, drop=6)
    x = level_out(x, a, b, most=5, over=0.6, leave=0.4)
    return (m, t), carry_on(x, m, a, b, UNTIL, seed=m * 3 + t, piece=(0.8, 1.9), fade=0.16), c


sounds, loops, off = {}, {}, []
with ThreadPoolExecutor(6) as ex:
    for (m, t), (x, loop), c in ex.map(held, [(m, t) for m in GRID for t in (0, 1)]):
        sounds[(m, 0, t)] = x
        loops[(m, 0, t)] = loops[(m, 1, t)] = loop
        off.append(c)
print(f'tuned by {min(off):+.0f} to {max(off):+.0f} cents')
WIN = (0.1, 1.5)
lv = {m: loudness(sounds[(m, 0, 0)], WIN) for m in GRID}
add = curve(lv)
target = lambda m: float(np.interp(m, GRID, [lv[q] + add[q] for q in GRID]))
for m in GRID:
    for t in (0, 1):
        x = sounds[(m, 0, t)] * 10 ** ((target(m) - loudness(sounds[(m, 0, t)], WIN)) / 20)
        sounds[(m, 1, t)] = x
        soft = shelf(x, 800, -7)
        sounds[(m, 0, t)] = soft * 10 ** ((target(m) - loudness(soft, WIN)) / 20)
quick = {}
for (m, t), p in paths.items():
    if t >= 0:
        # (his short low notes land anywhere near: each tuned by what it sang, the lowest from the notes above)
        q = m if m >= 40 else m + 4
        y = mono(files[paths[(q, t)]])
        y = y[start_of(y[None][0]):]
        f = sung_pitch(y[int(0.04 * SR):], 45, 420)
        off = 69 + 12 * math.log2(float(np.median(f[f > 0])) / 440) - q
        assert abs(off) < 2.5, (m, t, off)
        x = repitch(y[None], -off)
        if q != m:
            x = psola(mono(x), 2 ** ((m - q) / 12), 45, 420)[None]
        quick[(m, 0, t)] = x * 10 ** ((target(m) - loudness(x, (0.03, 0.18))) / 20)


def track(y, lo, hi, hop=0.005, win=0.04):
    """The sung pitch (MIDI) every `hop` seconds, looked for between `lo` and `hi`."""
    w = int(win * SR)
    a, b = int(SR / (440 * 2 ** ((hi - 69) / 12))), int(SR / (440 * 2 ** ((lo - 69) / 12))) + 1
    out = []
    for i in range(0, len(y) - w - b, int(hop * SR)):
        s = y[i:i + w + b]
        r = np.fft.irfft(np.fft.rfft(s, 1 << 13) * np.conj(np.fft.rfft(s[:w], 1 << 13)))[: b + 1]
        e = np.cumsum(np.concatenate([[0], s * s]))
        c = r / np.sqrt((e[w: w + b + 1] - e[: b + 1]) * e[w] + 1e-12)
        out.append(69 + 12 * math.log2(SR / (a + int(np.argmax(c[a:b]))) / 440))
    return np.array(out)


changes = {}
for p in glob.glob(os.path.join(CHANGES, '*.wav')):
    m = re.search(r'vowel_a_([a-g]b?\d)_from([a-g]b?\d)', p)
    changes[(note_midi(m[1]) - 12, note_midi(m[2]) - 12)] = p
sung = read_all(list(changes.values()))


def slur(item):
    (to, fr), p = item
    y = mono(sung[p])
    t = track(y, min(to, fr) - 2, max(to, fr) + 2)
    past = (t > (to + fr) / 2) == (to > fr)
    k = next((i for i in range(len(past) - 8) if past[i: i + 8].all()), -1)
    if not 0.05 <= k * 0.005 <= 0.35:
        return (to, fr), None, 0
    # (from just before the voice moves, for as long as the app plays of it)
    a = int((k * 0.005 + 0.02 - 0.045) * SR)
    x = sing_true(y[max(0, a):], to, 440 * 2 ** ((min(to, fr) - 72) / 12), 440 * 2 ** ((max(to, fr) - 66) / 12), 0.06, 0.15)
    if x is None or to < LOW:
        return (to, fr), None, 0
    x = x[None, : int(0.55 * SR)]
    f = sung_pitch(x[0][int(0.18 * SR):], 440 * 2 ** ((to - 74) / 12), 440 * 2 ** ((to - 64) / 12))
    f = f[f > 0]
    cents = 100 * (69 + 12 * math.log2(float(np.median(f)) / 440) - to) if len(f) > 5 else 99
    if abs(cents) > 30:
        return (to, fr), None, 0
    return (to, fr), x * 10 ** ((target(to) - loudness(x, (0.15, 0.5))) / 20), cents


slurs, shared, lost, worst = {}, {}, [], []
with ThreadPoolExecutor(6) as ex:
    for (to, fr), x, c in ex.map(slur, changes.items()):
        if x is None or abs(to - fr) > 12 or to == fr:
            lost.append(f'{fr}>{to}')
        else:
            slurs[(to, 0, fr - to + 12)] = x
            worst.append(c)
for m in sorted({k[0] for k in slurs}):
    for t in range(25):
        if (m, 0, t) not in slurs:
            shared[f'{m}_0_{t}'] = None
print(f'{len(slurs)} slurs, {len(lost)} left out: {" ".join(lost)}; landing {np.percentile(worst, 5):+.0f} to {np.percentile(worst, 95):+.0f} cents off')
gain = 0.89 / max(np.abs(x).max() for t in (sounds, quick, slurs) for x in t.values())
write_set(ROOT, 'solo-voice', sounds, loops=loops, gain=gain, fade=0.05)
write_set(ROOT, 'solo-voice-short', quick, gain=gain, fade=0.03)
write_set(ROOT, 'solo-voice-slur', slurs, shared=shared, gain=gain, fade=0.05)
