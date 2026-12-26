# The vocal chops made again: python3 chops.py <repo root> <downloads> <recipe>
# soul            the same bass as before (Legato Vocal Tutorial, CC0), four different recordings
#                 of each note: a short "ah", the start of a held one, one he slid up into and one
#                 he let fall (his own recorded slides); in tune, no recording twice.
#                 <downloads> holds voice/ and vtrans/
# airy            the kit as it was, but for the whispers with no pitch and the syllables that
#                 were mostly breath: those keys, and a second take of the others, are a breathy
#                 alto's "ha", "la", "noh"... (OddVoices "Air", CC0, fetched by oddvoices.py), and
#                 up high, where she would be moved too far, the kit's own good syllables from the
#                 keys beside. <downloads> holds air/ and airy-was/ (public/fledgetone-samples/
#                 chops-airy as vocal-chops/build.py made it)
# Others to compare, all from VocalSet:
# soul-belt       two men singing out: "ah", "oh", "eh". <downloads> holds vbelt/
# airy-breath     two women singing breathily: "ah", "oh", "oo", "eh". <downloads> holds vbreath/
import glob
import re

from voices import *

ROOT, DL, WHICH = sys.argv[1:4]
AT = -15.5


def level(x):
    """How loud its first 0.3 s are, as heard."""
    return loudness(x, (0, 0.3))


def finish(x, seconds, end=0.05):
    """At most `seconds` of it, 3 ms in and `end` s out, at the kit's level."""
    x = x[:, : int(seconds * SR)].copy()
    a, b = int(0.003 * SR), min(int(end * SR), x.shape[1] // 3)
    x[:, :a] *= np.linspace(0, 1, a)
    x[:, -b:] *= np.cos(np.linspace(0, np.pi / 2, b)) ** 2
    return x * 10 ** ((AT - level(x)) / 20)


def on_note(x, midi, lo, hi, a=0.06, b=0.25):
    """`x` on its note by the pitch sung between `a` and `b` seconds, at most 80 cents moved."""
    f = sung_pitch(mono(x)[int(a * SR): int((b + 0.05) * SR)], lo, hi)
    f = f[f > 0]
    if len(f) < 5:
        return x, None
    off = 12 * math.log2(float(np.median(f)) / 440) + 69 - midi
    return (repitch(x, -off), 100 * off) if abs(off) < 0.8 else (x, None)


def airy(x):
    """Her breath brought up towards the kit's: above 2 kHz lifted at most 8 dB."""
    y = mono(x)
    p, f = np.abs(np.fft.rfft(y * np.hanning(len(y)))) ** 2, np.fft.rfftfreq(len(y), 1 / SR)
    high = 10 * math.log10(p[(f >= 2000) & (f < 6000)].sum() / p[(f >= 80) & (f < 2000)].sum())
    return shelf(x, 2000, min(8.0, max(0.0, -15 - high)))


sounds = {}
if WHICH == 'soul':
    voice = {}
    for p in glob.glob(os.path.join(DL, 'voice', '*.wav')):
        m = re.search(r'vowel_a_([a-g]b?\d)(?:_short_rr(\d))?\.wav', p)
        if m:
            voice[(note_midi(m[1]) - 12, int(m[2] or 0))] = p
    slides = {}
    for p in glob.glob(os.path.join(DL, 'vtrans', '*.wav')):
        m = re.search(r'vowel_a_([a-g]b?\d)_from([a-g]b?\d)', p)
        slides[(note_midi(m[1]) - 12, note_midi(m[2]) - 12)] = p
    files = read_all([*voice.values(), *slides.values()])
    top = max(k[0] for k in voice)
    LO, HI = 50, 420

    def short_one(q, rr):
        x = files[voice[(q, rr)]]
        x = x[:, start_of(mono(x)):]
        f = sung_pitch(mono(x)[int(0.04 * SR):], 45, 420)
        off = 69 + 12 * math.log2(float(np.median(f[f > 0])) / 440) - q
        return finish(repitch(x, -off), 0.3, 0.04)

    def chop(q, t):
        """Take `t` of the note he sang, `q`."""
        if t == 0:
            return short_one(q, 1 + q % 4)
        if t == 1:
            x = files[voice[(q, 0)]]
            return finish(on_note(x[:, start_of(mono(x)):], q, LO, HI, 0.1, 0.35)[0], 0.46, 0.12)
        # Up into it from a third or so below; or off it, down a third, at the end
        for d in ((3, 4, 2, 5) if t == 2 else (3, 4, 2, 5)):
            key = (q, q - d) if t == 2 else (q - d, q)
            if key not in slides:
                continue
            y = mono(files[slides[key]])
            f = sung_pitch(y, LO, HI)
            m = np.where(f > 0, 69 + 12 * np.log2(np.maximum(f, 1) / 440), np.nan)
            past = (m > q - d / 2) if t == 2 else (m < q - d / 2)
            k = next((i for i in range(len(past) - 6) if past[i: i + 6].all()), None)
            if k is None or not 10 <= k <= 60:
                continue
            at = k * 0.005 + 1 / LO
            if t == 2:
                a = max(0, int((at - 0.07) * SR))
                x = sing_true(mono(files[slides[key]])[a:], q, LO, HI, 0.1, 0.2)
                return finish(x[None], 0.44, 0.1) if x is not None else None
            x, _ = on_note(files[slides[key]], q, LO, HI, 0.0, max(0.06, at - 0.06))
            return finish(x, at + 0.1, 0.1)
        return None

    for m in range(36, 67, 2):
        q = min(max(m, 40), top)
        for t in range(4):
            # (the lowest notes have nothing below to slide from: another short one)
            x = chop(q, t)
            if x is None:
                x = short_one(q, 1 + (q + t) % 4)
            if q != m:
                # (above his highest, a different one of his top notes for each take, his vowel kept)
                # (and for the lowest two, which he growled sharp, the notes just above them)
                base = top - t if m > top else 40 + t
                x = chop(base, t) if chop(base, t) is not None else x
                x = finish(psola(mono(x), 2 ** ((m - base) / 12), LO, HI)[None], 1)
            sounds[(m, 0, t)] = x
elif WHICH == 'airy':
    was = {note_midi(os.path.basename(p).split('_')[0]): read(p) for p in glob.glob(os.path.join(DL, 'airy-was', '*.mp3'))}
    LO, HI = 160, 1100

    def said(cv, vowel, m, at):
        """Her "ha" (say): the consonant going into the vowel, then the held vowel from `at` s, on MIDI `m`."""
        a, v = (mono(tuned_to(read(os.path.join(DL, 'air', n + '.wav')), 62)) for n in (cv, vowel))
        n = len(a) - int(0.1 * SR)
        f = int(0.03 * SR)
        v = v[int(at * SR):]
        # (the vowel joined where its wave runs in step with the end of the consonant's)
        end = a[n - f: n]
        k = max(range(int(SR / 250)), key=lambda k: float(end @ v[k: k + f]))
        v = v[k:] * math.sqrt(float(np.mean(end ** 2)) / float(np.mean(v[k: k + f] ** 2) + 1e-12))
        w = np.sin(np.linspace(0, np.pi / 2, f)) ** 2
        y = np.concatenate([a[: n - f], end * (1 - w) + v[:f] * w, v[f: int(0.7 * SR)]])
        return finish(airy(psola(y, 2 ** ((m - 62) / 12), LO, HI)[None]), 0.5, 0.12)

    def tuned_to(x, m):
        f = sung_pitch(mono(x), 200, 420)
        f = f[f > 0]
        return repitch(x, m - 69 - 12 * math.log2(float(np.median(f)) / 440)) if len(f) > 4 else x

    def moved(m, by):
        return finish(psola(mono(was[m - by]), 2 ** (by / 12), LO, HI)[None], 0.75, 0.04)

    HERS = [('hA', 'A'), ('loU', 'oU'), ('nA', 'A'), ('hu', 'u'), ('lae', 'ae'), ('noU', 'oU'), ('hE', 'E'), ('lA', 'A'), ('hoU', 'oU'), ('nE', 'E'), ('lu', 'u'), ('huh', 'uh'), ('jE', 'E'), ('doU', 'oU'), ('nuh', 'uh')]
    UNSUNG, i = {53, 59, 61, 65}, 0
    for m in range(53, 80, 2):
        for t in range(2):
            if m <= 71 and (t == 1 or m in UNSUNG):
                sounds[(m, 0, t)] = said(*HERS[i], m, 1 + 0.2 * i)
                i += 1
            elif m <= 71 or (t == 0 and m in (75, 79)):
                sounds[(m, 0, t)] = finish(on_note(was[m], m, LO, HI, 0.04, 0.2)[0], 0.75, 0.04)
            else:
                sounds[(m, 0, t)] = moved(m, {(73, 0): 2, (73, 1): -2, (75, 1): 4, (77, 0): 2, (77, 1): -2, (79, 1): 4}[(m, t)])
else:
    men = WHICH == 'soul-belt'
    folder = 'vbelt' if men else 'vbreath'
    LO, HI = (80, 620) if men else (160, 1100)
    GRID = list(range(36, 67, 2)) if men else list(range(53, 80, 2))
    paths = sorted(glob.glob(os.path.join(DL, folder, '*.wav')))
    files = read_all(paths)

    def notes_of(p):
        y = mono(files[p])
        singer, vowel = re.match(r'([mf]\d+)_.*_([aeiou])\.wav', os.path.basename(p)).groups()
        got = []
        for a, b, midi in held_notes(y, LO, HI, shortest=0.24):
            seg = y[int(a * SR): int((b + 0.05) * SR)]
            got.append({'singer': singer, 'vowel': vowel, 'midi': midi, 'x': seg, 'level': level(seg[None]), 'seconds': b - a})
        return got

    with ThreadPoolExecutor(6) as ex:
        found = [n for v in ex.map(notes_of, paths) for n in v]
    # The singers with the most keys near a note they sang, one for each take
    cover = {}
    for n in found:
        cover.setdefault(n['singer'], set()).update(m for m in GRID if abs(m - n['midi']) <= 2.5)
    singers = sorted(cover, key=lambda s: -len(cover[s]))
    print('keys each singer has near:', ' '.join(f'{s}:{len(cover[s])}' for s in singers))
    VOWELS = 'aoe' if men else 'aoue'

    def sung_chop(m, i, singer, reach=7):
        want = VOWELS[i % len(VOWELS)]
        near = sorted((max(0, abs(n['midi'] - m) - 1) + (0 if n['vowel'] == want else 1.5) + (0 if n['seconds'] > 0.3 else 0.7), k) for k, n in enumerate(found) if n['singer'] == singer and abs(n['midi'] - m) <= reach)
        for _, k in near[:14]:
            n = found[k]
            y = psola(n['x'], 2 ** ((m - n['midi']) / 12), LO, HI, steady=0.6)
            x, off = on_note(y[None], m, LO * 0.6, HI * 1.6)
            if off is None:
                continue
            x = finish(x, 0.42 if men else 0.5, 0.12)
            # (only one that stays on its note)
            f = sung_pitch(mono(x)[int(0.04 * SR): -int(0.06 * SR)], 440 * 2 ** ((m - 78) / 12), 440 * 2 ** ((m - 60) / 12))
            f = 1200 * np.log2(f[f > 0] / (440 * 2 ** ((m - 69) / 12)))
            if len(f) > 10 and abs(np.median(f)) <= 25 and np.percentile(f, 90) - np.percentile(f, 10) <= 130:
                return x
        return None

    for i, m in enumerate(GRID):
        for t, s in enumerate((singers[0], singers[1])):
            x = sung_chop(m, i + t, s)
            if x is not None:
                sounds[(m, 0, t)] = airy(x) if not men else x
    missing = [k for m in GRID for k in ((m, 0, t) for t in range(2)) if sounds.get(k) is None]
    print('nothing near for:', missing)
shared = {}
for m in {k[0] for k in sounds}:
    for t in range(max(k[2] for k in sounds) + 1):
        if sounds.get((m, 0, t)) is None:
            sounds.pop((m, 0, t), None)
            shared[f'{m}_0_{t}'] = f'{m}_0_{next(u for u in range(9) if sounds.get((m, 0, u)) is not None)}'
write_set(ROOT, 'chops-' + WHICH.split('-')[0], sounds, shared=shared or None, fade=0.004)
