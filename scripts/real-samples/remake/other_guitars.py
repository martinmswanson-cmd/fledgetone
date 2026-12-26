# Other recordings of the electric guitar, from FreePats' FSBS electric guitar (Gonzalo and Roberto,
# CC0), a three-single-coil guitar's bridge pickup, plucked softly and hard:
#   python3 other_guitars.py <repo root> <downloads> guitar-fsbs|guitar-fsbs-driven
# guitar-fsbs          straight from the pickup, for the app's amps
# guitar-fsbs-driven   through a high-gain amp and speaker, as recorded
import glob
import re

from common import *

ROOT, DL, SET = sys.argv[1:4]
KEEP = 7.0
paths = {}
for p in sorted(glob.glob(os.path.join(DL, '*bridge__*'))):
    m = re.search(r'bridge__([A-G]s?\d)_s\d(_soft)?_0([12])\.', p)
    if m:
        paths[(note_midi(m[1]), 0 if m[2] else 1, int(m[3]) - 1)] = p
files = read_all(list(paths.values()))
sounds, off = {}, []


def one(item):
    k, p = item
    x, c = tuned(files[p][:, start_of(mono(files[p])):][:, : int(KEEP * SR)], k[0], most=60, a=0.2, b=1.5)
    return k, x, c


with ThreadPoolExecutor(6) as ex:
    for k, x, c in ex.map(one, paths.items()):
        sounds[k] = x
        off.append(c)
notes = sorted({k[0] for k in sounds})
shared = {}
for m in notes:
    for l in (0, 1):
        for t in (0, 1):
            if (m, l, t) not in sounds:
                shared[f'{m}_{l}_{t}'] = f'{m}_{l}_0' if (m, l, 0) in sounds else f'{m}_1_{t}' if (m, 1, t) in sounds else f'{m}_1_0'
print(f'{len(notes)} notes {notes[0]}-{notes[-1]}, tuned by {min(off):+.0f} to {max(off):+.0f} cents')
top = {m: loudness(sounds[(m, 1, 0)], (0, 1)) for m in notes}
add = curve(top)
for k in sounds:
    sounds[k] = sounds[k] * 10 ** ((top[k[0]] + add[k[0]] - loudness(sounds[k], (0, 1))) / 20)
write_set(ROOT, SET, sounds, shared=shared, fade=1.5)
