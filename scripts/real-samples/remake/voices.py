# Sung notes moved to other pitches with the voice's own formants kept (TD-PSOLA: its glottal
# pulses set closer together or further apart), with nothing but numpy.
from common import *


def sung_pitch(y, lo, hi, hop=0.005):
    """The sung pitch (Hz; 0 where there is none) every `hop` seconds, between `lo` and `hi` Hz."""
    a, b = int(SR / hi), int(SR / lo) + 1
    w = 2 * b
    size = 1 << math.ceil(math.log2(w + b + 1))
    out = []
    loud = np.sqrt(np.mean(y ** 2)) * 0.03
    for i in range(0, len(y) - w - b, int(hop * SR)):
        s = y[i: i + w + b]
        if np.sqrt(np.mean(s ** 2)) < loud:
            out.append(0.0)
            continue
        r = np.fft.irfft(np.fft.rfft(s, size) * np.conj(np.fft.rfft(s[:w], size)), size)[: b + 1]
        e = np.cumsum(np.concatenate([[0], s * s]))
        c = r / np.sqrt((e[w: w + b + 1] - e[: b + 1]) * e[w] + 1e-12)
        seg = c[a:b]
        best = seg.max()
        # The shortest period nearly as good (a voice repeats at twice its period too)
        ups = np.where((seg[1:-1] >= seg[:-2]) & (seg[1:-1] >= seg[2:]) & (seg[1:-1] > best - 0.06))[0]
        if best < 0.6 or not len(ups):
            out.append(0.0)
            continue
        k = a + 1 + int(ups[0])
        p, q, s2 = c[k - 1], c[k], c[k + 1]
        out.append(SR / (k + (0.5 * (p - s2) / (p - 2 * q + s2) if p - 2 * q + s2 else 0)))
    return np.array(out)


def held_notes(y, lo, hi, shortest=1.5, hop=0.005):
    """The held notes of a recording: [(start s, end s, MIDI)], each where its pitch (over 0.4 s, vibrato averaged out) stays within 0.9 of a semitone."""
    f = sung_pitch(y, lo, hi, hop)
    m = np.where(f > 0, 69 + 12 * np.log2(np.maximum(f, 1) / 440), np.nan)
    w = int(0.2 / hop)
    sm = np.full(len(m), np.nan)
    for i in range(len(m)):
        q = m[max(0, i - w): i + w + 1]
        q = q[np.isfinite(q)]
        if len(q) > w * 0.7:
            sm[i] = np.median(q)
    out, i = [], 0
    while i < len(sm):
        if not np.isfinite(sm[i]):
            i += 1
            continue
        j = i
        ref = sm[i]
        while j < len(sm) and np.isfinite(sm[j]) and abs(sm[j] - ref) < 0.9:
            ref += (sm[j] - ref) * 0.02
            j += 1
        if (j - i) * hop >= shortest:
            out.append((i * hop, j * hop, float(np.median(sm[i:j]))))
        i = max(j, i + 1)
    return out


def psola(y, ratio, lo, hi, steady=1.0):
    """
    `y` sung `ratio` times as high, as long as it was. `steady`: how much of its pitch's own
    wandering around its middle is kept (1: all).
    """
    hop = 0.005
    f = sung_pitch(y, lo, hi, hop)
    if (f > 0).sum() < 10:
        return y
    t = (np.arange(len(f)) * hop + 1 / lo) * SR
    on = f > 0
    mid = float(np.median(f[on]))
    f = np.where(np.abs(np.log2(np.maximum(f, 1) / mid)) < 0.6, f, 0)
    on = f > 0
    pitch = np.interp(np.arange(len(y)), t[on], f[on])
    want = mid * (pitch / mid) ** steady * ratio
    # The glottal pulses: the peaks of the sound with its highs taken off, a period apart
    spec = np.fft.rfft(y)
    fr = np.fft.rfftfreq(len(y), 1 / SR)
    z = np.fft.irfft(spec / (1 + (fr / (mid * 1.8)) ** 6), len(y))
    p = int(SR / mid)
    marks = [int(np.argmax(z[: 2 * p]))]
    while True:
        T = SR / pitch[min(marks[-1], len(y) - 1)]
        a, b = marks[-1] + int(0.75 * T), marks[-1] + int(1.25 * T) + 1
        if b + 2 >= len(y):
            break
        marks.append(a + int(np.argmax(z[a:b])))
    marks = np.array(marks)
    out = np.zeros(len(y) + 4 * p)
    at = float(marks[0])
    while at < marks[-1]:
        k = int(np.argmin(np.abs(marks[max(0, np.searchsorted(marks, at) - 1): np.searchsorted(marks, at) + 2] - at))) + max(0, np.searchsorted(marks, at) - 1)
        c = marks[k]
        T = int(SR / pitch[c])
        a, b = c - T, c + T
        if a >= 0 and b < len(y):
            o = int(round(at)) - T
            if o >= 0:
                out[o: o + 2 * T] += y[a:b] * np.hanning(2 * T) / ratio
        at += SR / want[min(int(at), len(y) - 1)]
    return out[: len(y)]


def sing_true(y, midi, lo, hi, begin, full, hop=0.005):
    """
    `y` brought onto `midi` as it goes: not at all before `begin` seconds, all the way from `full`
    on (its drift, slower than vibrato, taken out). None where its pitch there can't be told.
    One channel, or (channels, samples) moved together.
    """
    f = sung_pitch(y if y.ndim == 1 else mono(y), lo, hi, hop)
    off = np.where(f > 0, 69 + 12 * np.log2(np.maximum(f, 1) / 440) - midi, np.nan)
    t = np.arange(len(f)) * hop + 1.5 / lo
    late = t >= begin
    if np.isfinite(off[late]).sum() < 0.6 * late.sum() or late.sum() < 10:
        return None
    ok = np.isfinite(off)
    off = np.interp(np.arange(len(off)), np.where(ok)[0], off[ok])
    w = 12
    off = np.array([np.median(off[max(0, i - w): i + w + 1]) for i in range(len(off))])
    n = np.arange(y.shape[-1])
    move = np.interp(n / SR, t, off) * np.clip((n / SR - begin) / (full - begin), 0, 1)
    at = np.concatenate([[0], np.cumsum(2 ** (-move / 12))[:-1]])
    at = at[at < len(n) - 1]
    return np.interp(at, n, y) if y.ndim == 1 else np.stack([np.interp(at, n, c) for c in y])
