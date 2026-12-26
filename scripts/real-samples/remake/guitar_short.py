# The electric guitar's notes played short, straight from the pickup (Black And Green Guitars,
# Karoryfer Samples, CC0): plucked and stopped after a quarter of a second, four takes of each, for
# riffs and fast repeated notes (SampleSource.articulations.short):
#   python3 guitar_short.py <repo root> <downloads>
import glob
import re

from common import *

ROOT, DL = sys.argv[1:3]
paths = {}
for p in glob.glob(os.path.join(DL, '**', '*staccato_*.wav'), recursive=True):
    m = re.search(r'staccato_([a-g]b?\d)_rr([1-4])\.wav', p)
    midi = note_midi(m[1]) - 12
    if (midi - 40) % 3 == 0 and midi >= 40:
        paths[(midi, 0, int(m[2]) - 1)] = p
files = read_all(list(paths.values()))
sounds = {}
for k, p in paths.items():
    x, _ = tuned(files[p][:, start_of(mono(files[p])):], k[0], most=40, a=0.05, b=0.3)
    sounds[k] = x[:, : int(0.7 * SR)]
notes = sorted({k[0] for k in sounds})
align_layers(sounds, notes, 1, 4, True)
# As loud as the long notes' medium picking (guitar-black's middle loudness), note for note
like = {m: read(os.path.join(ROOT, 'public', 'fledgetone-samples', 'guitar-black', file_name(m, 1, 0))) for m in notes}
add = curve({m: loudness(like[m], (0, 0.2)) for m in notes})


def bite(x):
    """How much of a note's start is over 1.5 kHz, dB."""
    seg = mono(x)[int(0.01 * SR): int(0.2 * SR)]
    p = np.abs(np.fft.rfft(seg * np.hanning(len(seg)))) ** 2
    f = np.fft.rfftfreq(len(seg), 1 / SR)
    return 10 * np.log10(p[(f > 1500) & (f < 8000)].sum() / p[(f > 60) & (f < 1500)].sum())


# (some were picked much nearer the bridge than the long notes either side of them)
hard = {m: read(os.path.join(ROOT, 'public', 'fledgetone-samples', 'guitar-black', file_name(m, 2, 0))) for m in notes}
goal = np.polyval(np.polyfit(notes, [0.65 * bite(like[m]) + 0.35 * bite(hard[m]) for m in notes], 2), notes)
for k in sounds:
    for _ in range(3):
        sounds[k] = shelf(sounds[k], 1300, float(np.clip(goal[notes.index(k[0])] - bite(sounds[k]), -10, 10)))
for k in sounds:
    want = loudness(like[k[0]], (0, 0.2)) + add[k[0]]
    sounds[k] = sounds[k] * 10 ** ((want - loudness(sounds[k], (0, 0.2))) / 20)
write_set(ROOT, 'guitar-black-short', sounds, gain=1.0)
