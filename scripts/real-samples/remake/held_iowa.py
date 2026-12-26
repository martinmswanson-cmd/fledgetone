# Held orchestral instruments made again from the University of Iowa's recordings (split into notes
# by ../iowa.py), whose notes last two or three seconds:
#   python3 held_iowa.py <repo root> <dl folder> bass-clarinet|contrabass
# The steady part of each evened (a swell in it came round once a second as a held note looped),
# held on its pitch, and carried on in pieces of different lengths (carry_on); notes evened by
# loudness, and every loudness of a note as loud as the next (the app sets how loud).
import json

from common import *
from convert import flatten_drift

ROOT, DL, SET = sys.argv[1:4]
#: seconds kept; how long after the start the steady part begins; the slope kept of the levels' curve
KEEP, START, TILT = {'bass-clarinet': (5.0, 0.25, 1.0), 'contrabass': (5.5, 0.3, 1.0)}[SET]
files = json.load(open(os.path.join(DL, SET, 'plan.json')))['files']
heard = read_all([os.path.join(DL, SET, f['file']) for f in files])


def one(f):
    x = heard[os.path.join(DL, SET, f['file'])]
    midi, layer = f['nominal'], f['layer']
    x = x[:, start_of(mono(x)):]
    x, _ = prompt(x)
    a, b = steady_span(x, START)
    if b - a < 0.6 * SR:
        return (midi, layer), None
    x, cents = tuned(x, midi, most=70, a=a / SR, b=b / SR)
    a, b = steady_span(x, START)
    x, _ = flatten_drift(x, midi)
    a, b = steady_span(x, START)
    x = level_out(x, a, b, most=8, over=0.16, leave=0.2)
    y, loop = carry_on(x, midi, a, b, KEEP - 0.2, seed=midi * 3 + layer)
    return (midi, layer), (y, loop, cents, (b - a) / SR)


with ThreadPoolExecutor(6) as ex:
    made = {k: v for k, v in ex.map(one, files) if v and v[1]}
notes = sorted({m for m, _ in made})
print('left out:', ' '.join(f"{f['nominal']}/{f['layer']}" for f in files if (f['nominal'], f['layer']) not in made))
print(f"tuned by {min(v[2] for v in made.values()):+.0f} to {max(v[2] for v in made.values()):+.0f} cents; steady parts {min(v[3] for v in made.values()):.1f} to {max(v[3] for v in made.values()):.1f} s")
WINDOW = (0.1, 1.2)
lv = {k: loudness(v[0], WINDOW) for k, v in made.items()}
# A note without its loudest recording: as much under the curve as its others are
gap = {l: float(np.median([lv[(m, 2)] - lv[(m, l)] for m in notes if (m, 2) in lv and (m, l) in lv])) for l in range(3)}
top = {m: (lambda l: lv[(m, l)] + gap[l])(max(l for q, l in lv if q == m)) for m in notes}
add = curve(top, tilt=TILT)
sounds, loops, shared = {}, {}, {}
for m in notes:
    have = [l for l in range(3) if (m, l) in made]
    for l in range(3):
        if l in have:
            sounds[(m, l, 0)] = made[(m, l)][0] * 10 ** ((top[m] + add[m] - lv[(m, l)]) / 20)
            loops[(m, l, 0)] = made[(m, l)][1]
        elif any((q, l) in made and abs(q - m) <= 3 for q in notes):
            shared[f'{m}_{l}_0'] = None
        else:
            shared[f'{m}_{l}_0'] = f'{m}_{min(have, key=lambda q: abs(q - l))}_0'
print('evened (dB):', ' '.join(f'{m}:{add[m]:+.1f}' for m in notes))
write_set(ROOT, SET, sounds, loops=loops, shared=shared, fade=0.05)
