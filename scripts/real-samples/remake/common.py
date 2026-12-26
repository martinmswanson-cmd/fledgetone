# Shared by the recipes in this folder: sets made again from their libraries' original recordings
# with more care than convert.py's one way for all (which recordings to use, noise in a decay taken
# out, levels evened by what a listener hears, longer loops). Each recipe is run as
#   python3 <recipe>.py <repo root> <folder of downloaded recordings>
# and writes public/fledgetone-samples/<set>/ and that set's line of src/audio/hostedSets.ts.
import hashlib
import math
import os
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
from convert import NAMES, SR, align_layers, each, envelope, mono, retune, start_of  # noqa: E402,F401

PITCH = {'c': 0, 'd': 2, 'e': 4, 'f': 5, 'g': 7, 'a': 9, 'b': 11}


def note_midi(name):
    """'gb3', 'F#3' or 'Fs3' -> MIDI, octave 4 holding middle C."""
    m = re.fullmatch(r'([a-g])(#|s|b)?(-?\d)', name.lower())
    return PITCH[m[1]] + {'#': 1, 's': 1, 'b': -1, None: 0}[m[2]] + 12 * (int(m[3]) + 1)


def file_name(midi, layer, take):
    return f'{NAMES[midi % 12]}{midi // 12 - 1}_{layer}_{take}.mp3'


def read(path, channels=1):
    """A recording as (channels, samples) at SR."""
    raw = subprocess.run(['ffmpeg', '-v', 'quiet', '-i', path, '-ac', str(channels), '-ar', str(SR), '-f', 'f32le', '-'], capture_output=True).stdout
    return np.frombuffer(raw, np.float32).astype(np.float64).reshape(-1, channels).T.copy()


def read_all(paths, channels=1):
    with ThreadPoolExecutor(8) as ex:
        return dict(zip(paths, ex.map(lambda p: read(p, channels), paths)))


def loudness(x, window):
    """
    How loud `window` (seconds) of a recording is to a listener, dB: BS.1770's K-weighting (flat
    but for the lowest rumble and 4 dB more above 2 kHz). A-weighting, which convert.py levels by,
    hardly hears a bass's lows: levelled by it, neighbouring notes were up to 10 dB apart.
    """
    m = mono(x)
    seg = m[int(window[0] * SR): int(window[1] * SR)]
    f = np.maximum(np.fft.rfftfreq(len(seg), 1 / SR), 1.0)
    p = np.abs(np.fft.rfft(seg)) ** 2
    high = 1 / (1 + (38 / f) ** 4)
    shelf = 1 + (10 ** 0.4 - 1) * (f / 1700) ** 4 / (1 + (f / 1700) ** 4)
    return 10 * math.log10(float(np.sum(p * high * shelf)) * 2 / len(seg) ** 2 + 1e-20)


def cents_off(x, midi, a=0.15, b=1.2, harmonics=6):
    """Cents a note is off `midi`: the middle one of its harmonics' own, weighed by their strength."""
    m = mono(x)
    # (only while it sounds: a high plucked note is gone in a third of a second)
    env, h = envelope(m)
    top = int(np.argmax(env))
    b = min(b, (top + int(np.argmax(np.append(env[top:] < env[top] - 30, True)))) * h / SR)
    a = min(a, max(0.02, b - 0.4))
    w = m[int(a * SR): int(b * SR)]
    if len(w) < 4000:
        w = m[: int(0.3 * SR)]
    n = 1 << 19
    mag = np.abs(np.fft.rfft(w * np.hanning(len(w)), n))
    f = np.fft.rfftfreq(n, 1 / SR)
    hz = 440 * 2 ** ((midi - 69) / 12)
    found = []
    for k in range(1, harmonics + 1):
        i = np.nonzero((f > hz * k * 0.955) & (f < hz * k * 1.047))[0]
        if len(i):
            j = i[mag[i].argmax()]
            found.append((1200 * math.log2(f[j] / (hz * k)), mag[j]))
    found.sort()
    total = np.cumsum([w for _, w in found])
    return found[int(np.searchsorted(total, total[-1] / 2))][0]


def tuned(x, midi, most=60, **how):
    """`x` played on its note, and how many cents it was off."""
    c = cents_off(x, midi, **how)
    return (each(x, lambda ch: retune(ch, c)) if 1 < abs(c) < most else x), c


def repitch(x, semitones):
    """`x` played `semitones` higher (and as much faster), its spectrum kept exactly."""
    n = x.shape[1]
    pad = np.pad(x, ((0, 0), (0, int(0.1 * SR))))
    size = 1 << math.ceil(math.log2(pad.shape[1]))
    spec = np.fft.rfft(pad, size, axis=1)
    out = 2 * round(size / 2 ** (semitones / 12) / 2)
    keep = min(spec.shape[1], out // 2 + 1)
    y = np.zeros((x.shape[0], out // 2 + 1), complex)
    y[:, :keep] = spec[:, :keep]
    return np.fft.irfft(y, out, axis=1)[:, : int(n * out / size)] * out / size


# ---- noise in a decay ----

def quiet_decay(x, above=600, after=0.25, room=3.0):
    """
    A plucked note's highs only ever die away; what comes back after the pluck is the string
    touching a fret or the player's hand. In each third of an octave above `above` Hz, from
    `after` seconds on, the level is held to where it had already fallen (and `room` dB over),
    so a burst is taken down to the decay it interrupted and the note under it is left alone.
    Returns it and the most taken off (dB).
    """
    n, hop = 2048, 512
    win = np.hanning(n + 1)[:-1]
    length = x.shape[1]
    pad = np.pad(x, ((0, 0), (n, 2 * n)))
    count = (pad.shape[1] - n) // hop
    idx = np.arange(n)[None, :] + hop * np.arange(count)[:, None]
    spec = np.fft.rfft(pad[:, idx] * win, axis=2)
    f = np.fft.rfftfreq(n, 1 / SR)
    centres = above * 2 ** (np.arange(0, math.log2(18000 / above), 1 / 3))
    power = (np.abs(spec) ** 2).mean(axis=0)
    first = int((after * SR + n / 2) / hop)
    gains = np.zeros((count, len(centres)))
    for b, c in enumerate(centres):
        band = (f >= c * 2 ** (-1 / 6)) & (f < c * 2 ** (1 / 6))
        e = 10 * np.log10(power[:, band].mean(axis=1) + 1e-16)
        smooth = np.convolve(np.pad(e, 4, mode='edge'), np.ones(9) / 9, mode='valid')
        # (where it has fallen to: the loudest of the last third of a second, so two partials beating,
        # which dip and come back, aren't taken for noise)
        lately = np.max(np.lib.stride_tricks.sliding_window_view(np.pad(smooth, (28, 0), mode='edge'), 29), axis=1)
        lately[first: first + 28] = [smooth[first: first + i + 1].max() for i in range(min(28, count - first))]
        cap = np.minimum.accumulate(lately[first:]) + room
        gains[first:, b] = np.minimum(0, cap - np.convolve(np.pad(e[first:], 1, mode='edge'), np.ones(3) / 3, mode='valid'))
    # (between the bands' middles, and none under the lowest)
    at = np.log2(np.maximum(f, 1))
    shape = np.stack([np.interp(at, np.concatenate([[math.log2(above) - 1 / 3], np.log2(centres)]), np.concatenate([[0], g])) for g in gains])
    spec *= 10 ** (shape / 20)
    out = np.zeros_like(pad)
    norm = np.zeros(pad.shape[1])
    frames = np.fft.irfft(spec, n, axis=2) * win
    for i in range(count):
        out[:, i * hop: i * hop + n] += frames[:, i]
        norm[i * hop: i * hop + n] += win ** 2
    return (out / np.maximum(norm, 1e-6))[:, n: n + length], float(-gains.min())


def comes_back(x, lo=2000, hi=6000):
    """How many dB a pluck's highs rise again after it (string noise), while within 60 dB of the note."""
    spec = np.fft.rfft(mono(x))
    f = np.fft.rfftfreq(x.shape[1], 1 / SR)
    spec[(f < lo) | (f > hi)] = 0
    e, _ = envelope(np.fft.irfft(spec, x.shape[1]), 0.02)
    whole, _ = envelope(mono(x), 0.02)
    e = np.convolve(e, np.ones(5) / 5, mode='valid')[10:]
    up = e - np.minimum.accumulate(e)
    return float(np.max(np.where(e > whole.max() - 60, up, 0)))


def shelf(x, hz, db):
    """The sound above `hz` `db` louder (a gentle shelf, no change of phase)."""
    n = x.shape[1]
    f = np.fft.rfftfreq(n, 1 / SR)
    s = (f / hz) ** 2 / (1 + (f / hz) ** 2)
    return np.fft.irfft(np.fft.rfft(x, axis=1) * 10 ** (db * s / 20), n, axis=1)


# ---- levels ----

def curve(levels, degree=2, tilt=1.0):
    """{midi: dB} onto the smooth curve through them (`tilt` of its slope): {midi: what to add}."""
    notes = sorted(levels)
    fit = np.polyval(np.polyfit(notes, [levels[m] for m in notes], min(degree, len(notes) - 1)), notes)
    fit = np.mean(fit) + tilt * (fit - np.mean(fit))
    return {m: float(v - levels[m]) for m, v in zip(notes, fit)}


# ---- held notes ----

def find_loop(x, midi, start, end, shortest, fade):
    """
    The stretch of a held note between `start` and `end` seconds, at least `shortest` long, whose
    two ends sound most alike: as loud, the same tone, and in step. (start, end) in samples.
    """
    m = mono(x)
    e, h = envelope(m, 0.05)
    hop = int(0.05 * SR)
    n = 4096
    bands = np.geomspace(80, 12000, 25)
    f = np.fft.rfftfreq(n, 1 / SR)
    which = np.digitize(f, bands)

    def tone(i):
        seg = m[max(0, i - 3 * n): i]
        if len(seg) < 3 * n:
            return None
        p = sum(np.abs(np.fft.rfft(seg[k * n: (k + 1) * n] * np.hanning(n))) ** 2 for k in range(3))
        b = np.array([p[which == q].sum() for q in range(1, len(bands))])
        return 10 * np.log10(b + b.sum() * 1e-6)
    starts = [i for i in range(int(start * SR), int((end - shortest) * SR), hop * 2)]
    ends = [i for i in range(int((start + shortest) * SR), int(end * SR) + 1, hop * 2)]
    tones = {i: tone(i) for i in {*starts, *ends}}
    best = None
    for a in starts:
        for b in ends:
            if b - a < shortest * SR or tones[a] is None or tones[b] is None or a < fade * SR + 200:
                continue
            la, lb = e[max(0, a // h - 6): a // h].mean(), e[max(0, b // h - 6): b // h].mean()
            cost = np.abs(tones[a] - tones[b]).mean() + 1.5 * abs(la - lb) - 0.35 * (b - a) / SR
            if best is None or cost < best[0]:
                best = (cost, a, b)
    if best is None:
        return None
    _, a, b = best
    period = SR / (440 * 2 ** ((midi - 69) / 12))
    f_ = int(fade * SR)
    ref = m[b - f_: b]
    scores = [(float(np.dot(m[a + d - f_: a + d], ref) / (np.linalg.norm(m[a + d - f_: a + d]) * np.linalg.norm(ref) + 1e-12)), a + d)
              for d in range(-int(period), int(period) + 1) if a + d - f_ >= 0]
    rho, a = max(scores)
    return a, b, rho


def level_out(x, a, b, most=4.0, over=0.4, leave=0.0):
    """A held note's slow swells from `a` to `b` samples (which a loop would bring round again) brought to its middle level, by at most `most` dB, easing in over the 0.3 s before, `leave` of them left (a player is never quite still)."""
    h = int(0.01 * SR)
    m = mono(x)
    n = len(m) // h
    k = int(over / 0.01)
    p = np.pad(np.mean(m[: n * h].reshape(n, h) ** 2, axis=1), k // 2, mode='edge')
    e = 10 * np.log10(np.convolve(p, np.ones(k) / k, mode='valid')[:n] + 1e-20)
    want = float(np.median(e[a // h: b // h]))
    g = np.clip((want - e) * (1 - leave), -most, most)
    t = np.arange(n)
    g *= np.clip((t - (a // h - 30)) / 30, 0, 1)
    return x * 10 ** (np.interp(np.arange(x.shape[1]), t * h + h / 2, g) / 20)


def bake_loop(x, a, b, fade, rho=0.0, tail=0.3):
    """`x` ending a little after `b`, its end crossfaded into what comes before `a`, so a player jumping from `b` to `a` (samples) hears no seam. (x, (start, end) in seconds)"""
    f = int(fade * SR)
    t = np.linspace(0, np.pi / 2, f)
    # (as loud all through: straight across for two sounds in step, equal power for two that aren't)
    up, down = np.sin(t), np.cos(t)
    k = 1 / np.sqrt(up ** 2 + down ** 2 + 2 * max(0.0, rho) * up * down)
    y = x[:, :b].copy()
    y[:, b - f: b] = (x[:, b - f: b] * down + x[:, a - f: a] * up) * k
    return np.concatenate([y, x[:, a: a + int(tail * SR)]], axis=1), (a / SR, b / SR)


def hold(x, midi, start=0.6, shortest=2.0, fade=0.25, end=None, most=4.0):
    """A held note with a long loop of its own sustain: (the note, its loop in seconds)."""
    end = end or x.shape[1] / SR - 0.1
    found = find_loop(x, midi, start, end, min(shortest, max(0.4, (end - start) * 0.6)), fade)
    if not found:
        return x, None
    a, b, rho = found
    return bake_loop(level_out(x, a - int(fade * SR), b, most), a, b, fade, rho)


def carry_on(x, midi, a, b, until, seed=0, piece=(0.45, 1.1), fade=0.12):
    """
    A held note whose steady part (samples `a` to `b`) is short, carried on to `until` seconds and
    ready to loop: pieces of that part, of different lengths from different places, one after
    another, each joined where its wave is in step with what it follows. One short stretch looped
    brings the same swell round every second, which the ear picks out at once; this has none that
    regular. Returns it and its loop (seconds): the pieces, all but the first.
    """
    rng = np.random.default_rng(seed)
    m = mono(x)
    f = int(fade * SR)
    period = SR / (440 * 2 ** ((midi - 69) / 12))
    reach = max(int(period * 1.05), 1)
    t = np.linspace(0, np.pi / 2, f)
    up, down = np.sin(t), np.cos(t)

    def join(y, ym, near):
        """Where in the steady part near `near` the wave is most in step with the end of `y`: (place, how alike)."""
        ref = ym[-f:]
        lo = int(np.clip(near, a, b - 2 * f - 2 * reach))
        seg = m[lo: lo + f + 2 * reach]
        c = np.correlate(seg, ref, 'valid')
        e = np.sqrt(np.convolve(seg ** 2, np.ones(f), 'valid') * np.dot(ref, ref)) + 1e-12
        k = int(np.argmax(c / e))
        return lo + k, float(c[k] / e[k])

    def add(y, start, length, rho):
        k = 1 / np.sqrt(up ** 2 + down ** 2 + 2 * max(0.0, rho) * up * down)
        seg = x[:, start: start + f + length]
        return np.concatenate([y[:, :-f], (y[:, -f:] * down + seg[:, :f] * up) * k, seg[:, f:]], axis=1)
    # (a long one as it is for the first half, then pieces from all of it)
    y = x[:, : max(a + 3 * f, min(b, int(until * SR / 2)))].copy()
    first = y.shape[1]
    last = None
    while y.shape[1] < until * SR:
        room = b - a - 2 * f - 2 * reach
        if room < int(0.15 * SR):
            return x, None
        length = int(min(room, rng.uniform(*piece) * SR))
        # (the best-joining of a few places, not close to the last one)
        tries = [join(y, mono(y[:, -f:]), a + rng.uniform(0, max(1, b - a - f - length - 2 * reach))) for _ in range(8)]
        tries = [q for q in tries if last is None or abs(q[0] - last) > 0.1 * SR] or tries
        start, rho = max(tries, key=lambda q: q[1])
        length = min(length, b - start - f)
        y = add(y, start, length, rho)
        last = start + length
    # The loop: from a little after the first join to the end, its end leading back into its start
    la, lb = first + f, y.shape[1]
    ym = mono(y)
    ref = ym[lb - f: lb]
    marks = [(float(np.dot(ym[la + d - f: la + d], ref) / (np.linalg.norm(ym[la + d - f: la + d]) * np.linalg.norm(ref) + 1e-12)), la + d) for d in range(0, 2 * reach)]
    rho, la = max(marks)
    return bake_loop(y, la, lb, fade, rho, tail=0.2)


def steady_span(x, start=0.3, end=0.1, drop=5.0):
    """A held note's steady part, samples: from `start` seconds after it first comes near its loudness to `end` before it last falls `drop` dB under it."""
    e, h = envelope(mono(x), 0.02)
    e = np.convolve(np.pad(e, 2, mode='edge'), np.ones(5) / 5, mode='valid')
    loud = np.median(e[e > e.max() - 12])
    on = np.nonzero(e > loud - drop)[0]
    return on[0] * h + int(start * SR), on[-1] * h - int(end * SR)


def prompt(x, within=0.14, under=9.0, fade=0.03):
    """A held note that takes longer than `within` seconds to come near its loudness (`under` dB below), started later into itself so that it takes that long: neighbouring notes speak alike."""
    e, h = envelope(mono(x), 0.01)
    loud = np.median(e[e > e.max() - 12])
    there = int(np.argmax(e > loud - under)) * h
    cut = there - int(within * SR)
    if cut <= 0:
        return x, 0.0
    y = x[:, cut:].copy()
    y[:, : int(fade * SR)] *= np.sin(np.linspace(0, np.pi / 2, int(fade * SR))) ** 2
    return y, cut / SR


# ---- writing a set ----

def write_set(root, folder, sounds, loops=None, shared=None, fade=0.03, peak=0.89, gain=None):
    """
    The set's files from `sounds` ({(midi, layer, take): (channels, samples)}), one gain for all, and
    its line in hostedSets.ts. `loops` as {(midi, layer, take): (start, end)}; `shared` says what a
    recording left out of `sounds` plays ('<midi>_<layer>_<take>', or None for a neighbour).
    """
    notes = sorted({k[0] for k in sounds})
    layers = 1 + max(k[1] for k in sounds)
    takes = 1 + max(k[2] for k in sounds)
    gain = gain or peak / max(float(np.abs(x).max()) for x in sounds.values())
    out = os.path.join(root, 'public', 'fledgetone-samples', folder)
    os.makedirs(out, exist_ok=True)
    for old in os.listdir(out):
        if old.endswith('.mp3'):
            os.remove(os.path.join(out, old))
    seconds = {}

    def one(item):
        key, x = item
        y = x * gain
        f = min(int(fade * SR), y.shape[1] // 2)
        y[:, -f:] *= np.cos(np.linspace(0, np.pi / 2, f)) ** 2
        y[:, : int(0.002 * SR)] *= np.linspace(0, 1, int(0.002 * SR))
        path = os.path.join(out, file_name(*key))
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'f64le', '-ar', str(SR), '-ac', str(y.shape[0]), '-i', '-', '-codec:a', 'libmp3lame', '-q:a', '0', '-cutoff', '20000', path],
                       input=y.T.astype('<f8').tobytes(), check=True)
        seconds[key] = y.shape[1] / SR * y.shape[0]
    with ThreadPoolExecutor(8) as ex:
        list(ex.map(one, sounds.items()))
    h, size = hashlib.sha1(), 0
    for name in sorted(os.listdir(out)):
        if name.endswith('.mp3'):
            data = open(os.path.join(out, name), 'rb').read()
            h.update(name.encode())
            h.update(data)
            size += len(data)
    tenths = [math.ceil(round(seconds.get((m, l, t), 0) * 10, 6)) for m in notes for l in range(layers) for t in range(takes)]
    tail = ''
    if loops:
        tail += ', loops: {' + ', '.join(f"'{n}': [{round(a, 5)}, {round(b, 5)}]" for n, (a, b) in sorted((f'{m}_{l}_{t}', v) for (m, l, t), v in loops.items() if v)) + '}'
    if shared:
        tail += ', shared: {' + ', '.join(f"'{n}': " + (f"'{to}'" if to else 'null') for n, to in sorted(shared.items())) + '}'
    line = (f"  '{folder}': {{ notes: [{', '.join(map(str, notes))}], layers: {layers}, takes: {takes}, bytes: {size}, audio: {round(sum(seconds.values()), 1)}, "
            f"hash: '{h.hexdigest()[:10]}', tenths: [{','.join(map(str, tenths))}]{tail} }},")
    path = os.path.join(root, 'src', 'audio', 'hostedSets.ts')
    text = open(path, encoding='utf8').read().split('\n')
    head = next(i for i, l in enumerate(text) if l.startswith('export const HOSTED_SETS'))
    end = next(i for i, l in enumerate(text) if i > head and l == '};')
    rows = {re.match(r"  '([a-z0-9-]+)'", l)[1]: l for l in text[head + 1: end]}
    rows[folder] = line
    open(path, 'w', encoding='utf8', newline='\n').write('\n'.join(text[: head + 1] + [rows[k] for k in sorted(rows)] + text[end:]))
    print(f'{folder}: {len(notes)} notes x {layers} loudnesses x {takes} takes, {len(sounds)} files, {size / 1e6:.1f} MB, {sum(seconds.values()) * 48000 * 4 / 1e6:.0f} MB decoded, gain {20 * math.log10(gain):+.1f} dB')
    return gain
