# Another contrabass: VSCO 2 Community Edition's solo contrabass (Versilian Studios, CC0), bowed with
# the player's own vibrato at two loudnesses, and its spiccato for quick notes (two takes):
#   python3 other_contrabass.py <repo root> <downloads>
import glob
import re

from common import *

ROOT, DL = sys.argv[1:3]
long, quick = {}, {}
for p in glob.glob(os.path.join(DL, '*.wav')):
    m = re.search(r'_(SusVib|Spic)_([A-G]s?\d)_v([13])_rr(\d)', p)
    if m:
        midi = note_midi(m[2]) + 12
        if m[1] == 'SusVib':
            long[(midi, 0 if m[3] == '1' else 1, 0)] = p
        elif m[3] == '1' or not os.path.exists(p.replace('_v3_', '_v1_')):
            quick[(midi, 0, int(m[4]) - 1)] = p
files = read_all([*long.values(), *quick.values()])
sounds, loops, brief = {}, {}, {}
for k, p in long.items():
    x, c = tuned(files[p][:, start_of(mono(files[p])):], k[0], a=0.4, b=2.5)
    x, _ = prompt(x)
    a, b = steady_span(x, 0.35, 0.15, drop=7)
    x = level_out(x, a, b, most=5, over=0.5, leave=0.35)
    # (its vibrato runs through every join: longer pieces, so few of them)
    sounds[k], loops[k] = carry_on(x, k[0], a, b, 6.0, seed=k[0] * 2 + k[1], piece=(1.0, 2.2), fade=0.18)
    print(f'{file_name(*k)[:-4]} {c:+.0f} cents, steady {(b - a) / SR:.1f} s')
for k, p in quick.items():
    x, _ = tuned(files[p][:, start_of(mono(files[p])):], k[0], a=0.05, b=0.4)
    brief[k] = x[:, : int(1.5 * SR)]
for table, window, top in ((sounds, (0.1, 1.2), 1), (brief, (0.0, 0.3), 0)):
    notes = sorted({k[0] for k in table})
    lv = {m: loudness(table[(m, top, 0)], window) for m in notes}
    add = curve(lv)
    for k in table:
        table[k] = table[k] * 10 ** ((lv[k[0]] + add[k[0]] - loudness(table[k], window)) / 20)
both = [m for m in sorted({k[0] for k in sounds}) if (m, 0, 0) in brief]
gap = np.mean([loudness(sounds[(m, 1, 0)], (0.1, 0.4)) - loudness(brief[(m, 0, 0)], (0, 0.3)) for m in both])
brief = {k: x * 10 ** (gap / 20) for k, x in brief.items()}
gain = 0.89 / max(max(np.abs(x).max() for x in t.values()) for t in (sounds, brief))
write_set(ROOT, 'contrabass-vsco', sounds, loops=loops, gain=gain, fade=0.05)
write_set(ROOT, 'contrabass-vsco-short', brief, gain=gain, fade=0.4)
