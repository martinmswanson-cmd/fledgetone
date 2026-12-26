# The plucked basses, made again from their libraries' original recordings:
#   python3 basses.py <repo root> <downloads> <recipe>
# electric-bass   Growlybass (Karoryfer Lecolds, CC0): of its four takes of each note at each
#                 loudness the two with the least string noise, that noise taken out of the decay,
#                 the notes evened by loudness, 6 s kept in place of 4
# electric-bass-release   its strings stopped as a note ends
# upright-bass    Meatbass's pizzicato (Karoryfer Lecolds, CC0): notes evened by loudness, tuned by
#                 their harmonics, and each loudness given the brightness its strength would have
# Other recordings of the same instruments, to put in their places:
# electric-bass-dark   Black And Blue Basses' five-string (Karoryfer Samples, CC0)
# upright-bass-2013    D. Smolken's double bass (CC0): the pizzicato, at three loudnesses
import glob
import re

from common import *

ROOT, DL, WHICH = sys.argv[1:4]
BASSES = {
    # set, files, loudnesses softest first, octaves its names sit over standard, brightness of each loudness (dB above 900 Hz), seconds kept
    'electric-bass': ('electric-bass', r'sustain/([a-g]b?\d)_(pp|p|f|ff)_rr(\d)\.wav', ['pp', 'p', 'f', 'ff'], 1, [0, -2, -3, 0], 6),
    'upright-bass': ('upright-bass', r'pizz/([a-g]b?\d)_(vl\d)_rr(\d)\.wav', ['vl1', 'vl2', 'vl3', 'vl4'], 0, [-3, -1, 1.5, 4], 5),
    'electric-bass-dark': ('electric-bass', r'darkblack_([a-g]b?\d)_(p|mp|mf|f)_rr(\d)\.wav', ['p', 'mp', 'mf', 'f'], 1, [0, 0, 0, 0], 5),
    'upright-bass-2013': ('upright-bass', r'pizz_([a-g]b?\d)_([pmf])([a-d])\.wav', ['p', 'm', 'f'], 0, [0, 0, 0], 6),
}
if WHICH == 'electric-bass-release':
    # The string stopped as the key comes up: two of the five takes of each, all as loud (the app sets how loud)
    stops = {}
    for path in sorted(glob.glob(os.path.join(DL, '*release*.wav'))):
        m = re.search(r'([a-g]b?\d)_rel_rr([12])\.wav', path)
        if m:
            x = read(path)
            x = x[:, start_of(mono(x)):][:, : int(0.35 * SR)]
            stops[(note_midi(m[1]) - 12, 0, int(m[2]) - 1)] = x * 10 ** ((-30 - loudness(x, (0, 0.15))) / 20)
    write_set(ROOT, WHICH, stops)
    sys.exit()
SET, pattern, names, up, bright, KEEP = BASSES[WHICH]
found = {}
for path in glob.glob(os.path.join(DL, '**', '*.wav'), recursive=True):
    m = re.search(pattern, path.replace('\\', '/').replace('__', '/'))
    if m:
        found.setdefault((note_midi(m[1]) - 12 * up, names.index(m[2])), []).append((m[3], path))
sounds, off, noise = {}, {}, {}
files = read_all([p for v in found.values() for _, p in v])
rises = {p: comes_back(x) for p, x in files.items()}


def ready_one(item):
    midi, path = item
    x = files[path][:, start_of(mono(files[path])):]
    x, c = tuned(x, midi, a=0.25)
    x, cut = quiet_decay(x[:, : int(KEEP * SR)])
    return path, (rises[path], loudness(x, (0, 1)), x, c, cut)


with ThreadPoolExecutor(6) as ex:
    made = dict(ex.map(ready_one, [(midi, p) for (midi, _), v in found.items() for _, p in v]))
for (midi, layer), takes in sorted(found.items()):
    ready = [made[p] for _, p in sorted(takes)]
    # The quietest-stringed two, leaving out one far from the others' level
    mid = float(np.median([r[1] for r in ready]))
    ready.sort(key=lambda r: max(0, r[0] - 3) + 2 * max(0, abs(r[1] - mid) - 1.5))
    for t, (rise, _, x, c, cut) in enumerate(ready[:2]):
        sounds[(midi, layer, t)] = shelf(x, 900, bright[layer])
        off[(midi, layer, t)] = c
        noise[(midi, layer, t)] = (rise, cut)
notes = sorted({k[0] for k in sounds})
align_layers(sounds, notes, len(names), 2, True)
# Every recording of a note as loud as its loudest loudness's, and those on a smooth curve
top = {m: float(np.mean([loudness(sounds[(m, len(names) - 1, t)], (0, 1)) for t in (0, 1)])) for m in notes}
add = curve(top, tilt=0.5 if SET == 'upright-bass' else 1.0)
for k in sounds:
    sounds[k] = sounds[k] * 10 ** ((top[k[0]] + add[k[0]] - loudness(sounds[k], (0, 1))) / 20)
print('evened (dB):', ' '.join(f'{file_name(m, 0, 0)[:-8]}{add[m]:+.1f}' for m in notes))
print(f'tuned by {min(off.values()):+.0f} to {max(off.values()):+.0f} cents; string noise over 10 dB in {sum(r > 10 for r, _ in noise.values())} of {len(noise)} kept (of all: {sum(r > 10 for r in rises.values())} of {len(rises)}), at most {max(c for _, c in noise.values()):.0f} dB taken out')
write_set(ROOT, SET, sounds, fade=1.5)
