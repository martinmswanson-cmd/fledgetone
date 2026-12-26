# Puts one or more of the overhauled instruments back as they were before, touching no other:
#   python3 scripts/real-samples/remake/put_back.py Banjo Choir ...      (from the repo's root)
# Their definition, their amp, their recordings and their lines in the index come from the commit
# before the overhaul; sets only the new version had are removed. Then: npm run samples-readme.
# Nothing is committed. The engine's additions stay: an instrument that doesn't ask for them plays
# as it did.
import os
import re
import shutil
import subprocess
import sys

BEFORE = '641118af'
SETS = 'public/fledgetone-samples/'
CATALOG, INDEX, AMPS = 'src/audio/instrumentCatalog.ts', 'src/audio/hostedSets.ts', 'src/audio/samplers/samplerManager.ts'
# name: (its key, sets it had before, sets only the new version has, its amp)
WHAT = {
    'ElectricBass': ('realElectricBass', ['electric-bass'], ['electric-bass-release'], None),
    'UprightBass': ('realUprightBass', ['upright-bass'], [], None),
    'CrunchGuitar': ('realCrunchGuitar', [], [], 'crunchAmp'),
    'DistortionGuitar': ('realLeadGuitar', [], [], 'leadAmp'),
    'Contrabass': ('realContrabass', ['contrabass'], [], None),
    'BassClarinet': ('realBassClarinet', ['bass-clarinet'], [], None),
    'BowedPsaltery': ('realBowedPsaltery', ['bowed-psaltery'], ['bowed-psaltery-short', 'bowed-psaltery-release'], None),
    'Banjo': ('realBanjo', ['banjo'], [], None),
    'Harmonica': ('realHarmonica', ['harmonica'], ['harmonica-long', 'harmonica-short', 'harmonica-release'], None),
    'SoloVoice': ('realSoloVoice', ['solo-voice'], ['solo-voice-short', 'solo-voice-slur'], None),
    'Choir': ('realChoir', ['choir'], [], None),
    'ChoirOoh': ('realChoirOoh', ['choir-ooh'], [], None),
    'AiryVocalChops': ('realChopsAiry', ['chops-airy'], [], None),
    'SoulVocalChops': ('realChopsSoul', ['chops-soul'], [], None),
}


def git(*args):
    return subprocess.run(['git', *args], capture_output=True, check=True).stdout


def read(path):
    return open(path, encoding='utf8', newline='').read()


def write(path, text):
    open(path, 'w', encoding='utf8', newline='').write(text)


def definition(text, key):
    return re.search(r'\n  ' + key + r': \{\n.*?\n  \},', text, re.S)[0]


def line(text, start):
    return next((l for l in text.split('\n') if l.startswith(start)), None)


names = sys.argv[1:]
unknown = [n for n in names if n not in WHAT]
if unknown or not names:
    sys.exit(f'Not an overhauled instrument: {unknown}. They are: {" ".join(WHAT)}')
was = {p: git('show', f'{BEFORE}:{p}').decode() for p in (CATALOG, INDEX, AMPS)}
now = {p: read(p) for p in was}
for name in names:
    key, sets, added, amp = WHAT[name]
    old = definition(was[CATALOG], key)
    # (the choirs' tuning table is gone from the new catalog: its numbers go in the definition)
    table = re.search(r'tune: CHOIR_LOUD_TUNE(?:\.choir|\[\'choir-ooh\'\])', old)
    if table:
        cents = re.search(r"\n  '?" + sets[0] + r"'?: (\{[^}]*\}),", was[CATALOG][was[CATALOG].index('const CHOIR_LOUD_TUNE'):])[1]
        old = old.replace(table[0], 'tune: ' + cents)
    now[CATALOG] = now[CATALOG].replace(definition(now[CATALOG], key), old)
    if amp:
        now[AMPS] = now[AMPS].replace(line(now[AMPS], f'  {amp}: '), line(was[AMPS], f'  {amp}: '))
    for s in sets:
        now[INDEX] = now[INDEX].replace(line(now[INDEX], f"  '{s}':"), line(was[INDEX], f"  '{s}':"))
        shutil.rmtree(SETS + s, ignore_errors=True)
        subprocess.run(['git', 'checkout', BEFORE, '--', SETS + s], check=True)
        subprocess.run(['git', 'reset', '-q', '--', SETS + s], check=True)
    for s in added:
        gone = line(now[INDEX], f"  '{s}':")
        if gone:
            now[INDEX] = now[INDEX].replace(gone + '\n', '')
        shutil.rmtree(SETS + s, ignore_errors=True)
# What nothing uses any more (the compiler would complain)
for const in ('BASS_LAYERS', 'GUITAR_BLACK_SHORT'):
    if len(re.findall(rf'\b{const}\b', now[CATALOG])) == 1:
        now[CATALOG] = re.sub(r'/\*\*(?:(?!\*/).)*?\*/\n(?:export )?const ' + const + r'\b[^\n]*\n', '', now[CATALOG], flags=re.S)
# (both guitars share these)
if 'guitar-black-short' not in now[CATALOG]:
    gone = line(now[INDEX], "  'guitar-black-short':")
    if gone:
        now[INDEX] = now[INDEX].replace(gone + '\n', '')
    shutil.rmtree(SETS + 'guitar-black-short', ignore_errors=True)
for p, text in now.items():
    if text != read(p):
        write(p, text)
print('Put back:', ' '.join(names))
