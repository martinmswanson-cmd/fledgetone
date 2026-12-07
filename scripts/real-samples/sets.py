# What each hosted recording set is made from: the source library, which of its files to use,
# how their names say the note, loudness and take, and how long to keep each note.
#
# fetch.py, measure.py and convert.py read this list. Each set becomes a folder in
# public/fledgetone-samples/ holding <note>_<layer>_<take>.mp3 (see README.md).
import re

# The libraries, all public domain (CC0) or free to redistribute; see src/credits.ts
REPOS = {
    'vsco': 'sgossner/VSCO-2-CE',
    'guitars': 'sfzinstruments/karoryfer.black-and-green-guitars',
    'bearsax': 'sfzinstruments/karoryfer.bear-sax',
    'meatbass': 'sfzinstruments/karoryfer.meatbass',
    'growlybass': 'sfzinstruments/karoryfer.growlybass',
    'emily': 'sfzinstruments/karoryfer.emilyguitar',
    'splendid': 'sfzinstruments/SplendidGrandPiano',
    'vcsl': 'sgossner/VCSL',
    'steeldrum': 'sfzinstruments/jlearman.SteelDrum',
    'epianos': 'sfzinstruments/GregSullivan.E-Pianos',  # CC BY 3.0: credit Greg Sullivan
    'ganjo': 'sfzinstruments/ganjo',
    'rustydrums': 'sfzinstruments/karoryfer.big-rusty-drums',
    'virtuosity': 'sfzinstruments/virtuosity_drums',  # CC0
    'unruly': 'sfzinstruments/karoryfer.unruly-drums',  # CC0
    'voice': 'sfzinstruments/legato_vocal_tutorial',
    # A repository on GitLab rather than GitHub is written 'gitlab:<owner>/<name>'
    'celesta': 'gitlab:echoparallax/a-sampled-celesta',  # audio CC0 (its LICENSE), by Neil Bickford
    # A library of separate files on a website rather than a repository is written 'url:<address>',
    # its files listed by each set (`files`): the University of Iowa's 2014 percussion recordings
    'iowa-mis': 'url:https://theremin.music.uiowa.edu/sound%20files/',
    'shiny': 'sfzinstruments/karoryfer.shinyguitar',  # CC0
    'darkblue': 'sfzinstruments/karoryfer.black-and-blue-basses',  # CC0
    'salamander': 'sfzinstruments/SalamanderGrandPiano',  # CC BY 3.0: credit Alexander Holm
    'bigcat': 'sfzinstruments/karoryfer-bigcat.cello',  # CC0, played by Kamila Borowiak
    # A library that is one zip on a website is written 'zip:<address>': fetch.py reads its listing
    # and the files a set uses out of it by HTTP range requests (the archive is 215 MB)
    'ewharp': 'zip:https://versilian-studios.com/Distro/EWHarp2CE_SFZ-Raw.zip',  # CC BY 4.0: credit Jordi Francis (Etherealwinds) and Versilian Studios
}

# How each kind of note is measured and cut:
#   tune    seconds after the note starts where its pitch is steady (for the tuning check)
#   level   seconds whose loudness is matched between a note's softer and louder recordings
#   cap     longest a note is kept (a fade ends it), seconds
KINDS = {
    # Loudness is matched over a note's first 0.8 s, about as long as most notes play: a soft bowed
    # note swells in slowly, and matched later it sounds far too quiet when played short
    'sustain': {'tune': (0.6, 1.6), 'level': (0.05, 0.8), 'cap': 9.5},
    'short': {'tune': (0.04, 0.2), 'level': (0.0, 0.25), 'cap': 2.0},
    # A hard-plucked low string starts sharp and settles: measured once it has
    'plucked': {'tune': (0.25, 0.8), 'level': (0.0, 0.5), 'cap': 4.0},
    'ringing': {'tune': (0.1, 0.5), 'level': (0.0, 0.5), 'cap': 8.0},
    'mallet': {'tune': (0.03, 0.15), 'level': (0.0, 0.3), 'cap': 4.0},
}

PITCH = {'c': 0, 'd': 2, 'e': 4, 'f': 5, 'g': 7, 'a': 9, 'b': 11}


def note_midi(name):
    """'F#3', 'Fs3', 'eb4', 'A#-1' -> MIDI, with octave 4 holding middle C (60)."""
    m = re.fullmatch(r'([a-gA-G])(#|s|b)?(-?\d)', name)
    if not m:
        raise ValueError(name)
    pc = PITCH[m.group(1).lower()] + {'#': 1, 's': 1, 'b': -1, None: 0}[m.group(2)]
    return pc + 12 * (int(m.group(3)) + 1)


def S(folder, repo, sources, layers, kind, takes=None, every=1, cap=None, lo=None, hi=None, retune=True, bend=True,
      pitched=True, even=True, kit=None, tail=False, sparse=False, sf2=None, iowa=None, xloop=False, steady=False, made=None,
      stereo=True, keep_start=False, files=None, fade=0.25, like=None, match=None, held=15, trim_start=None, leave=None, keep=None):
    """
    One set. `sources` is a list of (regex, octave[, midi function[, (lo, hi)[, layer map]]]): the regex matches a file's path in
    the repo, with the named groups `note` (or `index` plus a `midi` function), `layer` and,
    optionally, `take`; `octave` is how many octaves the library's note names sit below standard
    names (its "C3" is our C4: 1). Measuring confirms it (measure.py). A source can be limited to
    the notes lo..hi (MIDI). `layers` names the
    loudnesses softest first; `takes` names the takes kept (or a dict of them per layer), all of
    them when None, at most two. `every` keeps a note only every that many semitones (chromatic
    libraries); `lo`..`hi` limits the notes (MIDI). `retune` False leaves the tuning as recorded
    (a piano's upper notes are tuned sharp on purpose, as on every real piano). `bend` False leaves
    a held note's start as recorded (convert.py bends notes that scoop up into pitch; organ pipes
    don't, and their deep stops confuse the pitch tracking).
    A source's third item can also be a fixed MIDI note, for a sound with no note in its name (a
    drum). `pitched` False skips measuring: each file is the note its name or source says, as
    recorded (drums). `even` False leaves every note at its recorded level instead of evening it
    toward its neighbours (a drum kit's kick and hi-hat must keep their own levels). `kit` names
    the pieces of a drum kit that kit.py mixes from several microphones (see KITS); fetch.py
    leaves such a set to kit.py. `tail` True gives a ringing note recorded shorter than it rings
    (cut off while still sounding) the rest of its decay, at the rate it was dying away, up to the
    set's `cap` (see natural_tail in convert.py); `tail='faded'` does the same for notes the
    library faded out early, first taking its fade off (see unfade). `sparse` True keeps a library's gaps: a note
    recorded at fewer loudnesses than the set has gets no copies of its other recordings where the
    same loudness was recorded within a few semitones (the app stretches that one instead), and
    shares a file rather than duplicating it elsewhere. `sf2` names a SoundFont file in the repo
    that holds the recordings instead of separate files: fetch.py downloads it and unpacks each of
    its recordings (a left and right pair as one stereo file), and `sources` then match the
    recordings' names in it. `iowa` names a zip of the University of Iowa's recordings (scales of
    single notes) that iowa.py fetches and splits instead of fetch.py. `xloop` True loops a held
    note inside its own steady part (a long loop whose end is crossfaded into its start) instead of
    repeating a short stretch of it to the cap, and keeps the file only a little past the loop.
    `steady` True holds a note recorded without vibrato on its pitch all through (a bow's slow
    drift taken out), as the app gives it its vibrato. `made` names the script that makes the set's
    recordings itself instead of fetch.py (vocalset.py, the choir).
    A source's fifth item, a layer map ({token: loudness index}), says which of the set's loudnesses
    each of its files' layer tokens is, for a set whose sources name their loudnesses differently
    (pp/mf/ff, v3/v5/v9, vl1-vl4: a kit of several instruments); its fourth is then None when the
    source has no note range. `stereo` False folds the recordings to mono (a library's stereo
    files that are one microphone twice). `keep_start` True keeps a note's quiet start instead of
    starting it where it first comes within 40 dB of its peak (a swell, which would lose its first
    half second). `files` lists the paths a 'url:' library's set uses (it has no listing). `even`
    'peak' brings every note of a set of one loudness to the same level at its loudest moment
    (a swell's start is silence, and recordings made apart sit tens of dB apart). `fade` is how
    long a note cut at the cap fades out over (seconds): longer for a tam-tam still ringing there.
    `like` names a hosted set the recordings are tuned against instead of measured alone (see
    measure.py like): each file is the note its source gives (timpani rolls, like the hits).
    `match` (seconds, from and to) is where a note's loudnesses are matched instead of their start:
    a roll is heard for its body, and one loudness starts with an accent where another fades in.
    `held` (dB) is where an `xloop` note's held part ends: the last moment it is within that much of
    its loudest (15; less for a note that dies away once its bow stroke ends, so its loop holds it
    near its loudest rather than partway down its fade).
    `trim_start` (a regex) names the files whose slow fade-in is taken off: each starts where it
    first comes within 4 dB of its body (`match`), faded in over 30 ms. For a soft roll that
    creeps in over most of a second where the same drum's loud roll starts at once (matched only
    over their bodies, a short soft note would sound far quieter than its velocity says).
    `leave` (an `iowa` set) lists recordings iowa.py leaves out, as '<loudness> <MIDI>' ('mf 88'):
    a held note that swells in over its first second where the note's other loudnesses don't, so
    played short it sounds far quieter than they do, and held it grows louder than the loud one.
    The note's nearest other loudness stands in for it (convert.py), as for a note held_flaw finds.
    `keep` (an `iowa` set) lists recordings iowa.py keeps although held_flaw finds them too short to
    hold: a note's only steady take, where its others swell in (it is looped all the same).
    """
    return {'folder': folder, 'repo': repo, 'sources': sources, 'layers': layers, 'kind': kind,
            'takes': takes, 'every': every, 'cap': cap or KINDS[kind]['cap'], 'lo': lo, 'hi': hi, 'retune': retune, 'bend': bend,
            'pitched': pitched, 'even': even, 'kit': kit, 'tail': tail, 'sparse': sparse, 'sf2': sf2,
            'iowa': iowa, 'xloop': xloop, 'steady': steady, 'made': made, 'stereo': stereo, 'keep_start': keep_start,
            'files': files, 'fade': fade, 'like': like, 'match': match, 'held': held, 'trim_start': trim_start, 'leave': leave, 'keep': keep}


NOTE = r'(?P<note>[A-Ga-g][#sb]?-?\d)'
V = 'Strings/Violin Section'
VA = 'Strings/Viola Section'
C = 'Strings/Cello Section'
AE = 'Aerophones/Edge-blown Aerophones'
SI = 'Idiophones/Struck Idiophones'
SM = 'Membranophones/Struck Membranophones'

# How many octaves a few libraries' note names sit below standard names (measure.py confirms: the
# solo voice is a bass singing an octave under its files' names, as is the banjo)
OCT_HARMONICA = 1
OCT_OCARINA = 1
OCT_ZITHER = 1
OCT_EPIANO = 0
OCT_BANJO = -1
OCT_VOICE = -1

# Drum kits kit.py mixes: each piece's General MIDI note, its files' path ({mic}, {layer} and {take}
# standing for the microphone, loudness and take) and the microphones mixed: each close one at that
# many dB against the overheads ('oh', which set the pieces' levels against each other). The drums
# sound mostly from their close microphones, the overheads 3 dB under (the snare has one on each
# head), the cymbals mostly from the overheads, as their close microphones sit right on them.
RUSTY = 'Samples/{folder}/{{mic}}/{prefix}_vl{{layer}}_rr{{take}}.flac'
#: The Big Drums' kick: the 24" kick without its damping. Both it and the damped one (the studio
#: kit's) boom at about 30 Hz with no clicks as they die away; undamped it rings on longer (40 dB
#: down in 0.35 to 0.58 s against 0.24 to 0.31 s) and its boom sits lower (30 to 60 Hz 2 to 4 dB over
#: 60 to 100 Hz, where the damped one's are level), a big drum's rather than a band's
BIG_KICK = ('kick_24_nodamp/kick', 'k_nodamp')
VIRT = 'Samples/{{mic}}/{piece}/{{mic}}_{piece}_{art}_vl{{layer}}'
UNRULY = 'Samples/{piece}/{{mic}}/rr{{take}}/{name}_vl{{layer}}_rr{{take}}.flac'
KITS = {
    'studio-kit': {'repo': 'rustydrums', 'layers': 4, 'takes': 2, 'pieces': [
        (36, RUSTY.format(folder='kick_24/kick', prefix='k'), {'kick': 3, 'oh': 0}),
        (38, RUSTY.format(folder='snare_14/center', prefix='sn_center'), {'top': 3, 'btm': 0, 'oh': 0}),
        (41, RUSTY.format(folder='tom_22/center', prefix='t22'), {'cl': 3, 'oh': 0}),
        (42, RUSTY.format(folder='hihat_14/tc', prefix='ht_tc'), {'cl': 3, 'oh': 0}),
        (45, RUSTY.format(folder='tom_15/center', prefix='t15'), {'cl': 3, 'oh': 0}),
        (46, RUSTY.format(folder='hihat_14/open', prefix='ht_open'), {'cl': 3, 'oh': 0}),
        (48, RUSTY.format(folder='tom_14/center', prefix='t14'), {'cl': 3, 'oh': 0}),
        (49, RUSTY.format(folder='crash_17/cr', prefix='cr'), {'cl': -3, 'oh': 0}),
        (51, RUSTY.format(folder='ride_22/rd', prefix='rd'), {'cl': -3, 'oh': 0}),
    ]},
    # Virtuosity Drums: a kick and a snare microphone (each hears the whole kit), the overheads
    # and a room pair. Two toms: the low tom on the low row, the high tom's centre and off-centre
    # hits on the middle and high rows. Pieces recorded once a loudness (the snare, the toms) take
    # their next softer loudness as the second take. The clap row is the snare's rimshot, the
    # cowbell's the percussion's own cowbell (its middle microphone). The trims (last) balance the
    # pieces as the studio kit's are: the overheads hear the ride far under the snare (and the kick,
    # so its own microphone is far over them).
    'session-kit': {'repo': 'virtuosity', 'layers': 4, 'takes': 2, 'stereo': ('oh', 'room', 'mid'), 'pieces': [
        (36, VIRT.format(piece='kick', art='snon') + '_rr{take}.flac', {'kickmic': 20, 'oh': 0, 'room': -6}),
        (38, VIRT.format(piece='snare', art='center') + '.flac', {'snaremic': 3, 'oh': 0, 'room': -6}),
        (39, VIRT.format(piece='snare', art='rimshot') + '.flac', {'snaremic': 3, 'oh': 0, 'room': -6}, 1.5),
        (41, VIRT.format(piece='ltom', art='center') + '.flac', {'room': -3, 'oh': 0}),
        (42, VIRT.format(piece='hh', art='closed') + '_rr{take}.flac', {'room': -6, 'oh': 0}, 7),
        (45, VIRT.format(piece='htom', art='offcenter') + '.flac', {'room': -3, 'oh': 0}, 3.5),
        (46, VIRT.format(piece='hh', art='open') + '_rr{take}.flac', {'room': -6, 'oh': 0}, -1),
        (48, VIRT.format(piece='htom', art='center') + '.flac', {'room': -3, 'oh': 0}, -3),
        (49, VIRT.format(piece='crash', art='crash') + '_rr{take}.flac', {'room': -6, 'oh': 0}),
        (51, VIRT.format(piece='ride', art='ride') + '_rr{take}.flac', {'room': -6, 'oh': 0}, 9),
        (56, 'Samples/perc/{mic}/cowbell/Cowbell1_Normal_v{layer}_rr{take}_{Mic}.wav', {'mid': -14}, 9.5),
    ]},
    # Unruly Drums played with brushes: a 20-inch kick, the 14-inch snare, the three snares with
    # their snares off as toms (22, 14 and 13 inches), hi-hat, crash and ride swept with brushes
    # (close microphones and overheads; the snares' overheads two mono files). The clap row is the
    # snare's brushed rimshot, the cowbell's a woodblock. The trims lift the swept cymbals, which
    # are near silent against a brushed snare, and bring down the 14 and 13-inch toms.
    'brush-kit': {'repo': 'unruly', 'layers': 4, 'takes': 2, 'pieces': [
        (36, UNRULY.format(piece='k20', name='kick_clean'), {'in': 3, 'out': 0, 'oh': 0}, -1.5),
        (38, UNRULY.format(piece='s14', name='s14_b_center'), {'top': 3, 'btm': 0, 'oh': 0}),
        (39, UNRULY.format(piece='s14', name='s14_b_rimshot'), {'top': 3, 'btm': 0, 'oh': 0}, -2.5),
        (41, UNRULY.format(piece='s22', name='s22_tom_clean'), {'top': 3, 'oh': 0}, -2.5),
        (42, UNRULY.format(piece='h14', name='hh_closed_brush'), {'cl': 0, 'oh': 0}),
        (45, UNRULY.format(piece='s14', name='s14_tom_clean'), {'top': 3, 'oh': 0}, -9),
        (46, UNRULY.format(piece='h14', name='hh_open_brush'), {'cl': 0, 'oh': 0}, 8),
        (48, UNRULY.format(piece='s13', name='s13_tom_clean'), {'top': 3, 'oh': 0}, -6),
        (49, UNRULY.format(piece='c16', name='cr_brush'), {'cl': -3, 'oh': 0}, 12),
        (51, UNRULY.format(piece='r20', name='ride_brush'), {'cl': -3, 'oh': 0}, 14),
        (56, UNRULY.format(piece='wb', name='woodblock_hi'), {'cl': 0, 'oh': 0}, -1),
    ]},
    # The same library's hand percussion (its middle microphone, a stereo pair; the timbale only
    # has the overheads) on a kit's rows: tumba and conga for kick and snare, claves for clap,
    # shaker and tambourine for the hats, low and high bongo and a timbale for the toms, cowbell,
    # triangle for crash and agogo bell for ride. The trims bring the loud timbale and cowbell down
    # to the drums and lift the ringing triangle.
    'latin-percussion': {'repo': 'virtuosity', 'layers': 4, 'takes': 2, 'stereo': ('mid', 'oh'), 'pieces': [
        (36, 'Samples/perc/{mic}/tumba/Tumba_24_HitN_{layer}_rr{take}_{Mic}.wav', {'mid': 0}),
        (38, 'Samples/perc/{mic}/conga/Conga_22_HitN_{layer}_rr{take}_{Mic}.wav', {'mid': 0}),
        (39, 'Samples/perc/{mic}/claves/Claves1_Hit_v{layer}_rr{take}_{Mic}.wav', {'mid': 0}, 2),
        (41, 'Samples/perc/{mic}/bongol/BongoL_Hit1_v{layer}_rr{take}_{Mic}.wav', {'mid': 0}),
        (42, 'Samples/perc/{mic}/shaker/LShaker_Shake1D_rr{take}_{Mic}.wav', {'mid': 0}),
        (45, 'Samples/perc/{mic}/bongoh/BongoH_Hit1_v{layer}_rr{take}_{Mic}.wav', {'mid': 0}),
        (46, 'Samples/perc/{mic}/tambourine/Tamb1_Shake_rr{take}_{Mic}.wav', {'mid': 0}, 3),
        (48, 'Samples/perc/{mic}/timbales/timb13_vl{layer}_rr{take}.wav', {'oh': 0}, -6),
        (49, 'Samples/perc/{mic}/triangle/Triangle1_Hit_v{layer}_rr{take}_{Mic}.wav', {'mid': 0}, 8),
        (51, 'Samples/perc/{mic}/agogo/Agogo_High_v{layer}_rr{take}_{Mic}.wav', {'mid': 0}, 3),
        (56, 'Samples/perc/{mic}/cowbell/Cowbell1_Normal_v{layer}_rr{take}_{Mic}.wav', {'mid': 0}, -6),
    ]},
    # The rest of that percussion, as a second kit to layer with it: low timbale, woodblocks, guiro
    # (slow and fast scrapes), vibraslap, cabasa, sleigh bells, low agogo bell, bell tree and a
    # whistle (the woodblocks and timbale only have the overheads; the whistle is played at one
    # loudness, its middle microphone's files named apart from the others'). The trims lift the
    # scrapes, shakes and the bell tree, recorded far softer than the struck pieces.
    'percussion-extras': {'repo': 'virtuosity', 'layers': 4, 'takes': 2, 'stereo': ('mid', 'oh'), 'pieces': [
        (36, 'Samples/perc/{mic}/timbales/timb14_vl{layer}_rr{take}.wav', {'oh': 0}, -3),
        (38, 'Samples/perc/{mic}/woodblock/woodblock_lo_vl{layer}_rr{take}.wav', {'oh': 0}, -4),
        (39, 'Samples/perc/{mic}/woodblock/woodblock_hi_vl{layer}_rr{take}.wav', {'oh': 0}, -4),
        (41, 'Samples/perc/{mic}/guiro/Guiro_Med_rr{take}_{Mic}.wav', {'mid': 0}, 20),
        (42, 'Samples/perc/{mic}/cabasa/Cabasa1_Rub_v{layer}_rr{take}_{Mic}.wav', {'mid': 0}, 8),
        (45, 'Samples/perc/{mic}/guiro/Guiro_Fast_rr{take}_{Mic}.wav', {'mid': 0}, 16),
        (46, 'Samples/perc/{mic}/sleighbells/Sleighbells_Hit_rr{take}_{Mic}.wav', {'mid': 0}, 10),
        (48, 'Samples/perc/{mic}/vibraslap/Vibraslap1_1_Hit_{layer}_rr{take}_{Mic}.wav', {'mid': 0}, 10),
        (49, 'Samples/perc/{mic}/belltree/BellTree_Stroke_rr{take}_{Mic}.wav', {'mid': 0}, 22),
        (51, 'Samples/perc/mid/whistle/Main_BallWhistle_Short-00{take}.wav', {'mid': 0}, -3),
        (56, 'Samples/perc/{mic}/agogo/Agogo_Low_v{layer}_rr{take}_{Mic}.wav', {'mid': 0}, 7),
    ]},
    # Big drums for film and game music, from Big Rusty Drums as the studio kit: the 24" kick, the
    # 22" floor tom's rim struck with a stick (a click on the wood), the 22" and 18" toms and the
    # 14" tom struck with soft mallets (a big drum's boom, a smaller drum's light high strokes).
    # On the drum rows a drummer's battle and tribal patterns play: kick, rim, low, middle and high;
    # and on the hat rows, to keep time where another kit's hats would, clicks on the kick's hoop
    # and on its shell
    'big-drums': {'repo': 'rustydrums', 'layers': 4, 'takes': 2, 'pieces': [
        (36, RUSTY.format(folder=BIG_KICK[0], prefix=BIG_KICK[1]), {'kick': 3, 'oh': 0}),
        (37, RUSTY.format(folder='tom_22/rc', prefix='t22_rc'), {'cl': 3, 'oh': 0}),
        (42, RUSTY.format(folder='kick_24/rc', prefix='k_rc'), {'cl': 3, 'oh': 0}),
        (46, RUSTY.format(folder='kick_24/sc', prefix='k_sc'), {'cl': 3, 'oh': 0}),
        (41, RUSTY.format(folder='tom_22/mallet', prefix='t22_m'), {'cl': 3, 'oh': 0}),
        (45, RUSTY.format(folder='tom_18/mallet', prefix='t18_m'), {'cl': 3, 'oh': 0}),
        (48, RUSTY.format(folder='tom_14/mallet', prefix='t14_m'), {'cl': 3, 'oh': 0}),
    ]},
}

# The orchestral percussion kit's and the rolls' loudness maps: how each instrument's files name
# their loudnesses, against the set's four (a piece recorded at fewer than four fills the others
# from its nearest)
TOM_LAYERS = {'v2': 1, 'v3': 2, 'v4': 3}
# Where a roll's loudnesses are matched (seconds): its body, past its first accent or fade-in, to
# the end of its loop
ROLL_BODY = (1.0, 5.5)
# The VCSL timpani's five drums' notes (Timpani1 to Timpani5), as measuring the 'timpani' set's hits found them
TIMPANI_NOTES = [42, 47, 50, 52, 55]
TRIANGLE_LAYERS = {'v1': 1, 'v2': 3}
# The University of Iowa's 2014 percussion recordings (a website, 'iowa-mis'): its tam-tams and
# wind gong, and its crotales, every note of two octaves (named by the note they sound), struck ff
TAMTAMS = 'MIS Pitches - 2014/Percussion/Tamtams/'
CROTALES = 'MIS Pitches - 2014/Percussion/Crotales/'
CROTALE_NOTES = [f'{n}{o}' for o in (6, 7) for n in ('C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B')] + ['C8']
# The swells, one a key from C3 (MIDI 48), as the app's key table lists them (GUIDE.md): suspended
# cymbals rolled into a swell over 1.5 to 7.5 s, the bass drum's crescendo rolls, and cymbals
# bowed; then (tam-tams) the tam-tams and wind gong struck and bowed
SWELLS = [
    (rf'{SI}/Suspended Cymbal 1/susCymb1_cresc_1\.5s', 48),
    (rf'{SI}/Suspended Cymbal 1/susCymb1_cresc_2s', 49),
    (rf'{SI}/Suspended Cymbal 2/susCymb2_cresc_2\.5s2', 50),
    (rf'{SI}/Suspended Cymbal 1/susCymb1_cresc_4s', 51),
    (rf'{SI}/Suspended Cymbal 2/susCymb2_cresc_4s', 52),
    (rf'{SI}/Suspended Cymbal 2/susCymb2_cresc_7s', 53),
    (rf'{SI}/Suspended Cymbal 1/susCymb1_cresc_7\.5s', 54),
    (rf'{SM}/Bass Drum 2/bassdrum_cresc_short', 55),
    (rf'{SM}/Bass Drum 2/bassdrum_cresc_med', 56),
    (rf'{SI}/Suspended Cymbal 1/susCymb1_bow_7', 57),
    (rf'{SI}/Suspended Cymbal 1/susCymb1_bow_17', 58),
    # (not the second cymbal's bowed notes: recorded 45 to 53 dB under full scale, their hiss only
    # 25 to 30 dB under them)
    (rf'{SI}/Suspended Cymbal 1/susCymb1_bow_20', 59),
]
#: The bell tree's strokes (VCSL numbers them 1 to 10, five kept) by key, from E4
BELL_TREE_KEYS = {1: 64, 3: 65, 4: 66, 6: 67, 10: 68}
TAMTAM_KEYS = [('40tamtam.ff', 60), ('28tamtam.ff', 61), ('40tamtam.bow', 62), ('20windgong.ff', 63)]
# The same recordings' vibraphone played with a bow, every note from C3 to F6 (named by the note
# they sound), one loudness
VIBRAPHONE = 'MIS Pitches - 2014/Percussion/Vibraphone/'
VIBRAPHONE_NOTES = [f'{n}{o}' for o in (3, 4, 5) for n in ('C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B')] + ['C6', 'Db6', 'D6', 'Eb6', 'E6', 'F6']

SETS = [
    # ---- strings (VSCO 2 CE) ----
    S('cello-sustain', 'vsco', [(rf'{C}/susvib/susvib_{NOTE}_(?P<layer>v[13])_1\.wav', 1)], ['v1', 'v3'], 'sustain', xloop=True),
    S('cello-spiccato', 'vsco', [(rf'{C}/spic/spic_{NOTE}_(?P<layer>v[12])_(?P<take>RR[12])\.wav', 1)], ['v1', 'v2'], 'short'),
    S('violins-sustain', 'vsco', [(rf'{V}/susVib/VlnEns_susVib_{NOTE}_(?P<layer>v[12])\.wav', 1)], ['v1', 'v2'], 'sustain', xloop=True),
    S('violins-spiccato', 'vsco', [(rf'{V}/Spic/VlnEns_Spic_{NOTE}_(?P<layer>v[12])_(?P<take>rr[12])\.wav', 1)], ['v1', 'v2'], 'short'),
    S('violas-sustain', 'vsco', [(rf'{VA}/susvib/ViolaEns_susvib_{NOTE}_(?P<layer>v[12])_1\.wav', 1)], ['v1', 'v2'], 'sustain', xloop=True),
    S('violas-spiccato', 'vsco', [(rf'{VA}/spic/Violas_spic_{NOTE}_(?P<layer>v[12])_(?P<take>rr[12])\.wav', 1)], ['v1', 'v2'], 'short'),
    # The three sections' pizzicato and tremolo as one string section, low to high
    S('strings-pizzicato', 'vsco', [
        (rf'{C}/pizzT/pizzT_{NOTE}_(?P<layer>v[12])_(?P<take>RR[12])\.wav', 1),
        (rf'{VA}/pizz/(?:[A-Za-z]+_)?pizz_{NOTE}_(?P<layer>v[12])_(?P<take>rr[12])\.wav', 1),
        (rf'{V}/Pizz/VlnEns_Pizz_{NOTE}_(?P<layer>v[12])_(?P<take>rr[12])\.wav', 1),
    ], ['v1', 'v2'], 'plucked', cap=4.0),
    S('strings-tremolo', 'vsco', [
        (rf'{C}/trem/(?:[A-Za-z]+_)?trem_{NOTE}_(?P<layer>v[12])[_0-9]*\.wav', 1),
        (rf'{VA}/trem/(?:[A-Za-z]+_)?trem_{NOTE}_(?P<layer>v[12])[_0-9]*\.wav', 1),
        (rf'{V}/Trem/VlnEns_Trem_{NOTE}_(?P<layer>v[12])\.wav', 1),
    ], ['v1', 'v2'], 'sustain'),
    S('solo-violin', 'vsco', [(rf'Strings/Solo Violin/Arco Vib/LLVln_ArcoVib_{NOTE}_(?P<layer>[pf])\.wav', 0)], ['p', 'f'], 'sustain', xloop=True),
    S('harp', 'vsco', [(rf'Strings/Harp/KSHarp_{NOTE}_(?P<layer>mp|mf|f)\.wav', 0)], ['mp|mf|f'], 'ringing', cap=14.0, tail=True),
    # The same concert harp at two loudnesses (VCSL's copy of it, CC0): its medium recordings (the
    # files 'harp' has, a soft one on the three notes recorded no medium) and its loud ones, every
    # note but the lowest recorded both ways (E1 loud only). The loud ones ring 11 to 13 s and peak
    # about 8 dB over the medium ones, which were cut off about 7 s in while still ringing
    S('concert-harp', 'vcsl', [(rf'Chordophones/Composite Chordophones/Concert Harp/KSHarp_{NOTE}_(?P<layer>mp|mf|f|p)(?P<take>[123])\.wav', 0, None, None,
                                {'mp': 0, 'mf': 0, 'p': 0, 'f': 1})], ['mf', 'f'], 'ringing', cap=14.0, tail=True),
    # ---- woodwinds (VSCO 2 CE) ----
    S('flute', 'vsco', [(rf'Woodwinds/Flute/susvib/LDFlute_susvib_{NOTE}_(?P<layer>v1)_(?P<take>1)\.wav', 1)], ['v1'], 'sustain'),
    S('flute-staccato', 'vsco', [(rf'Woodwinds/Flute/stac/LDFlute_stac_{NOTE}_(?P<layer>v[123])_(?P<take>rr[12])\.wav', 1)], ['v1', 'v2', 'v3'], 'short'),
    S('oboe', 'vsco', [(rf'Woodwinds/Oboe/Vib/Oboe_Vib_{NOTE}_(?P<layer>v[13])_Main\.wav', 1)], ['v1', 'v3'], 'sustain'),
    # Matched over the note's first 0.8 s, not its first tenth: the loud recordings of D4, A#4 and D5
    # speak a tenth of a second later than the medium ones, and matched there those came out 8 to 19 dB quiet
    S('clarinet', 'vsco', [(rf'Woodwinds/Clarinet/susLong/DCClar_susLong_{NOTE}_(?P<layer>v[123])_rr1_sum\.wav', 1)], ['v1', 'v2', 'v3'], 'sustain',
      match=(0.05, 0.8)),
    S('bassoon', 'vsco', [(rf'Woodwinds/Bassoon/vib/PSBassoon_{NOTE}_(?P<layer>v[12])_(?P<take>1)\.wav', 1)], ['v1', 'v2'], 'sustain'),
    # ---- brass (VSCO 2 CE) ----
    S('horn-staccato', 'vsco', [(rf'Brass/F Horn/stac/MOHorn_stac_{NOTE}_(?P<layer>v[123])_(?P<take>rr[12])\.wav', 1)], ['v1', 'v2', 'v3'], 'short'),
    S('trumpet-staccato', 'vsco', [(rf'Brass/Trumpet/stac/Sum_SHTrumpet_stac_{NOTE}_(?P<layer>v[123])_(?P<take>rr[12])\.wav', 1)], ['v1', 'v2', 'v3'], 'short'),
    S('trombone-staccato', 'vsco', [(rf'Brass/Tenor Trombone/stac/tenortbn_stac_{NOTE}_(?P<layer>v[1234])_(?P<take>rr[12])\.wav', 1)], ['v1', 'v2', 'v3', 'v4'], 'short'),
    # ---- mallets and keys (VSCO 2 CE) ----
    S('marimba', 'vsco', [(rf'Percussion/Marimba/Marimba_hit_Outrigger_{NOTE}_(?P<layer>loud)_01\.wav', 1)], ['loud'], 'ringing', cap=4.0),
    S('xylophone', 'vsco', [(rf'Percussion/Xylo/Xylo_Medium_{NOTE}_(?P<layer>ff)_01_far\.wav', 1)], ['ff'], 'mallet', cap=2.5),
    S('glockenspiel', 'vsco', [(rf'Percussion/Glock/glock_medium_{NOTE}(?P<layer>)\.wav', 1)], [''], 'ringing', cap=5.0),
    S('upright-piano', 'vsco', [(r'Keys/Upright Piano/Player_(?P<layer>dyn[123])_rr1_(?P<index>\d{3})\.wav', 0, lambda i: 21 + 2 * i)],
      ['dyn1', 'dyn2', 'dyn3'], 'ringing', cap=20.0, retune=False),
    # The organ's files are numbered by key; its stops sound an octave under the key too, which is
    # why measuring can't name them. The pedal fills in below the manual's lowest note.
    S('pipe-organ', 'vsco', [(r'Keys/Organ/Loud/Rode_Man3Open_(?P<index>\d{2})(?P<layer>)\.wav', 0, lambda i: 35 + i),
                             (r'Keys/Organ/Loud/Rode_Pedal_(?P<index>\d{2})(?P<layer>)\.wav', 0, lambda i: 23 + i, (0, 35))], [''], 'sustain', bend=False),
    S('chapel-organ', 'vsco', [(r'Keys/Organ/Quiet/NT5_Man3Quiet_(?P<index>\d{3})_rr1(?P<layer>)\.wav', 0, lambda i: i - 86)], [''], 'sustain', bend=False),
    # ---- band (Karoryfer Lecolds, Splendid Grand Piano) ----
    # (The library faded its softer notes out from 40 dB down, 1.5 to 4 s in, and the amps lift a
    # note's tail, so a held note stopped short: `tail='faded'` takes the fade off and gives each
    # the rest of its decay at the rate it was dying away, to 5 and 6 s, as long as a hard-picked
    # note rings)
    S('guitar-black', 'guitars', [(rf'Samples/black/ord/twang_{NOTE}_(?P<layer>p|mf|f)_(?P<take>rr[123])\.wav', -1)], ['p', 'mf', 'f'], 'plucked',
      takes={'p': ['rr1', 'rr2'], 'mf': ['rr1', 'rr3'], 'f': ['rr1', 'rr3']}, every=3, cap=5.0, tail='faded'),
    S('guitar-green', 'guitars', [(rf'Samples/green/ord/twang_{NOTE}_(?P<layer>p|mf|f)_(?P<take>rr[123])\.wav', -1)], ['p', 'mf', 'f'], 'plucked',
      takes={'p': ['rr1', 'rr2'], 'mf': ['rr1', 'rr3'], 'f': ['rr1', 'rr3']}, every=3, cap=6.0, tail='faded'),
    S('guitar-flatwound', 'emily', [(rf'notes/{NOTE}_(?P<layer>p|mp|mf|f)_(?P<take>rr[12])\.wav', 0)], ['p', 'mp', 'mf', 'f'], 'plucked'),
    S('baritone-sax', 'bearsax', [(rf'Samples/{NOTE}_looped_(?P<layer>[pf])\.wav', 1)], ['p', 'f'], 'sustain', every=3),
    S('double-bass', 'meatbass', [(rf'Samples/arco/{NOTE}_(?P<layer>vl[123])_(?P<take>down|up)\.wav', 0)], ['vl1', 'vl2', 'vl3'], 'sustain'),
    S('upright-bass', 'meatbass', [(rf'Samples/pizz/{NOTE}_(?P<layer>vl[1234])_(?P<take>rr[12])\.wav', 0)], ['vl1', 'vl2', 'vl3', 'vl4'], 'plucked'),
    S('electric-bass', 'growlybass', [(rf'sustain/{NOTE}_(?P<layer>pp|p|f|ff)_(?P<take>rr[12])\.wav', -1)], ['pp', 'p', 'f', 'ff'], 'plucked'),
    S('grand-piano', 'splendid', [(rf'Samples/(?P<layer>PP|Mp|MF|FF) {NOTE}\.flac', 1)], ['PP', 'Mp', 'MF', 'FF'], 'ringing', cap=24.0, tail='faded', retune=False),
    # ---- more orchestra and colour (Versilian Community Sample Library, CC0) ----
    # The timpani's five drums are named by number, not note: measuring names them
    S('timpani', 'vcsl', [(r'Membranophones/Struck Membranophones/Timpani 1/Hit/Timpani(?P<index>\d)_Hit_(?P<layer>v[234])_(?P<take>rr\d)_Sum\.wav', 0, lambda i: None)],
      ['v2', 'v3', 'v4'], 'ringing', cap=5.0),
    S('tubular-bells', 'vcsl', [(rf'Idiophones/Struck Idiophones/Tubular Bells 1/chimes_{NOTE}_(?P<layer>pp|p|f|ff|fff)_(?P<take>rr\d)\.wav', 1)],
      ['pp|p', 'f|ff|fff'], 'ringing', cap=16.0),
    S('vibraphone', 'vcsl', [(rf'Idiophones/Struck Idiophones/Vibraphone/Soft Mallets/Vibes_soft_{NOTE}_(?P<layer>v[12])_(?P<take>rr1)_Main\.wav', 1)],
      ['v1', 'v2'], 'ringing', cap=12.0),
    S('harpsichord', 'vcsl', [(rf'Chordophones/Zithers/Harpsichord, Flemish/Sustains/(?:High|Low)/HarpsiRH_(?:High|Low)_Far_{NOTE}_(?P<take>rr\d)(?P<layer>)\.wav', 1)],
      [''], 'plucked', cap=4.0),
    S('kalimba', 'vcsl', [(rf'Idiophones/Plucked Idiophones/Kalimba, Kenya/Mbira6_Normal_MainSpirit_{NOTE}_k\d+_(?P<layer>vl3)_(?P<take>rr\d)\.wav', 1)],
      ['vl3'], 'ringing', cap=4.0),
    S('tenor-sax', 'vcsl', [(rf'Aerophones/Reed Aerophones/Tenor Saxophone/Non-Vibrato/BrettTenor_NV_Main_{NOTE}_(?P<layer>vl[23])_(?P<take>rr1)\.wav', 1)],
      ['vl2', 'vl3'], 'sustain', every=2),
    S('harmonica', 'vcsl', [(rf'Aerophones/Free Aerophones/Harmonica-Hohner-Special20-C/Sustains/Normal/Hohner-Special20_Normal_{NOTE}(?P<layer>)\.wav', OCT_HARMONICA)],
      [''], 'sustain'),
    S('ocarina', 'vcsl', [(rf'Aerophones/Edge-blown Aerophones/Ocarina, Typical/Sustains/Sus/StdOcarina_Sus_{NOTE}(?P<layer>)\.wav', OCT_OCARINA)],
      [''], 'sustain'),
    S('zither', 'vcsl', [(rf'Chordophones/Zithers/Dan Tranh/Normal/{NOTE}_(?P<layer>mf|f|ff)_(?P<take>1)\.wav', OCT_ZITHER)],
      ['mf', 'f', 'ff'], 'plucked'),
    # A concert bass drum, struck at five loudnesses: one note (a drum), as recorded
    S('concert-bass-drum', 'vcsl', [(r'Membranophones/Struck Membranophones/Bass Drum 2/bassdrum_hit_(?P<layer>pp|mp|mf|f|ff)(?P<take>[12]?)\.wav', 0, 36)],
      ['pp', 'mp', 'mf', 'f', 'ff'], 'ringing', cap=5.0, retune=False, pitched=False, even=False),
    # ---- more colour (jSteelDrum, Greg Sullivan's electric pianos, ganjo, Karoryfer's solo voice) ----
    # The steel drum's lower octave was re-recorded (jsdb_*) for its three softer loudnesses; its
    # loudest are the first recordings (SteelDrum_*), as its own mapping uses them. Of its five
    # loudnesses: the softest, the middle and the loudest. Measured as ringing, not struck: a hard
    # stroke starts sharp and settles
    S('steel-drums', 'steeldrum', [(rf'flac/jsdb_\d{{3}}_+{NOTE}_(?P<layer>[13])(?P<take>(?:-\d)?)\.flac', 0),
                                   (rf'flac/SteelDrum_\d{{3}}_+{NOTE}_(?P<layer>[134])(?P<take>(?:-\d)?)\.flac', 0)],
      ['1', '3', '4'], 'ringing', cap=4.0),
    # Sampled every few notes, not every loudness on every note (each loudness is stretched from
    # its own nearest recording, as the library's own mapping does), and cut off a few seconds in
    # while still ringing: each note is given the rest of its decay
    S('electric-piano', 'epianos', [(rf'Wurlitzer EP200/Samples/{NOTE}(?P<layer>pp|mp|f|ff)\.flac', OCT_EPIANO)],
      ['pp', 'mp', 'f', 'ff'], 'ringing', cap=16.0, tail=True, sparse=True),
    # A six-string banjo; its only articulation, with a second take where there is one
    S('banjo', 'ganjo', [(rf'Common/Banjo_Common - {NOTE}(?P<take>(?:_2)?)(?P<layer>)\.wav', OCT_BANJO)],
      [''], 'plucked', takes=['', '_2']),
    # A choir singing "aah", soft and loud: 20 singers of VocalSet (CC BY 4.0), each moved onto
    # the note from their own nearest held note and spread over the stage (vocalset.py). Each
    # singer is put exactly on the note there, so the notes aren't retuned or bent here (a whole
    # section's vibrato fools the measuring by up to half a semitone)
    S('choir', 'vocalset', [], ['soft', 'loud'], 'sustain', cap=4.5, made='vocalset.py', xloop=True, retune=False, bend=False),
    # The same singers on "ooh" (their held "u"): softer and rounder, for pads and film scores
    S('choir-ooh', 'vocalset', [], ['soft', 'loud'], 'sustain', cap=4.5, made='vocalset.py', xloop=True, retune=False, bend=False),
    S('solo-voice', 'voice', [(rf'Samples/vowel_sustain/a/vowel_a_{NOTE}(?P<layer>)\.wav', OCT_VOICE)],
      [''], 'sustain', every=2, lo=38),  # (his lowest note, C2, wavers in vocal fry)
    # ---- a celesta, recorders and a muted trumpet ----
    # A celesta recorded key by key in stereo (A Sampled Celesta, CC0): its recordings come in a
    # SoundFont, one stroke a note
    S('celesta', 'celesta', [(rf'{NOTE} (?P<take>rr1)(?P<layer>)', 0)], [''], 'ringing', cap=10.0, tail=True,
      sf2='Samples/Celesta Tuned Denoised Mix.sf2'),
    # Baroque recorders played straight (no vibrato), as one instrument: the alto, with the tenor
    # under it (below the alto's lowest F) and the soprano over it (above its highest E).
    S('recorder', 'vcsl', [(rf'{AE}/Baroque Alto Recorder/Sustain/AltRecorder_Sus_{NOTE}_(?P<take>rr1)_Main(?P<layer>)\.wav', 1),
                           (rf'{AE}/Baroque Tenor Recorder/Sustain/TenRecorder_Sus_{NOTE}_(?P<take>rr1)_Main(?P<layer>)\.wav', 1, None, (0, 64)),
                           (rf'{AE}/Baroque Soprano Recorder/Sustain/SopRecorder_Sus_{NOTE}_(?P<take>rr1)_Main(?P<layer>)\.wav', 1, None, (89, 127))],
      [''], 'sustain'),
    # The trumpet with a harmon mute, held, soft and loud
    S('muted-trumpet', 'vsco', [(rf'Brass/Trumpet/harmonM-sus/Sum_SHTrumpet_harmonM-sus_{NOTE}_(?P<layer>v[13])_rr1\.wav', 1)], ['v1', 'v3'], 'sustain'),
    # Solo strings by the University of Iowa (iowa.py): every semitone, pp, mf and ff, played
    # without vibrato in an anechoic room (the app adds the vibrato and the room), kept 4.5 s (a
    # long loop holds them on)
    S('violin', 'iowa', [], ['pp', 'mf', 'ff'], 'sustain', cap=4.5, iowa='Strings/violin2012/Violin.arco.mono.1644.1.zip', xloop=True, steady=True),
    S('viola', 'iowa', [], ['pp', 'mf', 'ff'], 'sustain', cap=4.5, iowa='Strings/viola2012/Viola.arco.mono.1644.1.zip', xloop=True, steady=True),
    S('cello', 'iowa', [], ['pp', 'mf', 'ff'], 'sustain', cap=4.5, iowa='Strings/cello2012/Cello.arco.mono.1644.1.zip', xloop=True, steady=True),
    # One cello's short strokes (Karoryfer x bigcat cello, CC0): every minor third, mf and f, two
    # takes each. The library names its notes an octave under the pitch they sound (its "A2" is
    # 221 Hz), and cuts each about 0.7 s in, 25 dB under its peak: given the rest of its decay
    S('solo-cello-staccato', 'bigcat', [(rf'Samples/staccato/{NOTE}_(?P<layer>mf|f)_(?P<take>[12])\.wav', 1)], ['mf', 'f'], 'short', cap=1.5, tail=True),
    S('contrabass', 'iowa', [], ['pp', 'mf', 'ff'], 'sustain', cap=4.5, iowa='Strings/doublebass2012/Bass.arco.mono.1644.1.zip', xloop=True, steady=True),
    # A nylon-string classical guitar by the University of Iowa (iowa.py): every semitone from the
    # low E to the high B, pp, mf and ff, plucked in an anechoic room (the app adds the room)
    S('nylon-guitar', 'iowa', [], ['pp', 'mf', 'ff'], 'plucked', cap=5.0, iowa='Piano_Other/guitar/Guitar.mono.1644.1.zip'),
    # ---- more pianos, winds and brass ----
    # A studio grand (a Steinway model B, its close microphones), every other note at three
    # loudnesses, and an old upright (a Knight) at two, both from the VCSL (CC0)
    S('studio-grand', 'vcsl', [(rf'Chordophones/Zithers/Grand Piano, Steinway B/Sus/JHPiano_Sus_Close_{NOTE}_(?P<layer>vl[234])_(?P<take>rr1)\.wav', 0)],
      ['vl2', 'vl3', 'vl4'], 'ringing', cap=24.0, retune=False),
    S('old-upright', 'vcsl', [(rf'Chordophones/Zithers/Upright Piano, Knight/Sustains/Player_(?P<layer>vl[12])_(?P<take>rr1)_{NOTE}\.wav', 1)],
      ['vl1', 'vl2'], 'ringing', cap=20.0, retune=False, hi=106),  # (its top keys measure a semitone out)
    # The piccolo, held (five notes, each stretched over its neighbours), and the French horn muted
    S('piccolo', 'vsco', [(rf'Woodwinds/Piccolo/Sus/piccolo_{NOTE}_sustain(?P<take>1)(?P<layer>)\.wav', 0)], [''], 'sustain', xloop=True),
    S('muted-horn', 'vsco', [(rf'Brass/F Horn/mute/MOHorn_mute_{NOTE}_(?P<layer>v[12])_1\.wav', 1)], ['v1', 'v2'], 'sustain'),
    # Winds and a bass trombone by the University of Iowa (iowa.py), every semitone at pp, mf and ff
    # in an anechoic room (the app adds the room): the soprano sax with vibrato, alto and bass
    # flutes, bass clarinet
    S('soprano-sax', 'iowa', [], ['pp', 'mf', 'ff'], 'sustain', cap=4.5, iowa='Woodwinds/sopranosaxophone/SopSax.Vib.zip', xloop=True),
    # (the alto flute's loudnesses matched over the note's body, as the clarinet's, and five takes
    # that swell in left out: its E6 at mf rises 17 dB over its first second, so held it came out
    # 10 dB louder than the loud one; its A4 at pp and G5 at mf rise 9 to 11 dB; and its B5 and C6
    # at mf, which the soft notes play too, peak 4 dB over the loud ones, so played medium-loud
    # they came out no louder than played medium-soft). Its top note, F#6, plays its mf take at every
    # loudness, as it always has (1.5 s long, too short by held_flaw, but steady): its ff take swells
    # in by 12 dB over two seconds, so held it came out 10 dB louder than E6 and F6, and so did G6
    # and G#6, which play it stretched
    S('alto-flute', 'iowa', [], ['pp', 'mf', 'ff'], 'sustain', cap=4.5, iowa='Woodwinds/altoflute/AltoFlute.zip', xloop=True,
      match=(0.05, 0.8), leave=['mf 88', 'pp 69', 'mf 79', 'mf 83', 'mf 84', 'ff 90'], keep=['mf 90']),
    S('bass-flute', 'iowa', [], ['pp', 'mf', 'ff'], 'sustain', cap=4.5, iowa='Woodwinds/bassflute/BassFlute.zip', xloop=True),
    S('bass-clarinet', 'iowa', [], ['pp', 'mf', 'ff'], 'sustain', cap=4.5, iowa='Woodwinds/bassclarinet/BassClarinet.zip', xloop=True),
    S('bass-trombone', 'iowa', [], ['pp', 'mf', 'ff'], 'sustain', cap=4.5, iowa='Brass/basstrombone/BassTrombone.zip', xloop=True),
    # Iowa's alto sax and trumpet with vibrato, French horn, tenor trombone and tuba: every semitone
    # at three loudnesses
    S('alto-sax-vib', 'iowa', [], ['pp', 'mf', 'ff'], 'sustain', cap=4.5, iowa='Woodwinds/altosaxophone/AltoSax.Vib.zip', xloop=True),
    S('trumpet-vib', 'iowa', [], ['pp', 'mf', 'ff'], 'sustain', cap=4.5, iowa='Brass/Bbtrumpet/Trumpet.vib.zip', xloop=True),
    S('french-horn', 'iowa', [], ['pp', 'mf', 'ff'], 'sustain', cap=4.5, iowa='Brass/frenchhorn/Horn.zip', xloop=True),
    S('tenor-trombone', 'iowa', [], ['pp', 'mf', 'ff'], 'sustain', cap=4.5, iowa='Brass/tenortrombone/TenorTrombone.zip', xloop=True),
    S('tuba-iowa', 'iowa', [], ['pp', 'mf', 'ff'], 'sustain', cap=4.5, iowa='Brass/tuba/tuba.zip', xloop=True),
    # ---- world and special instruments (VCSL, CC0) ----
    # A folk (lever) harp at two loudnesses; a glass harp (wine glasses rubbed: slow and fast
    # strokes as soft and loud, four glasses stretched over the range); a mbira (the Nyamaropa
    # tuning); a balafon struck with its traditional mallets; a bowed psaltery's long strokes;
    # hand chimes; a gong at four loudnesses (one note, as recorded); and a didgeridoo's drone
    S('folk-harp', 'vcsl', [(rf'Chordophones/Composite Chordophones/Folk Harp/EWHarp_Normal_{NOTE}_(?P<layer>v[23])_(?P<take>RR1)\.wav', 1)],
      ['v2', 'v3'], 'ringing', cap=10.0),
    # The same lever harp from its own library, Etherealwinds Harp II Community Edition (CC BY 4.0),
    # whose zip has every semitone (the folk harp's whole tones and the ones between), at the same
    # two loudnesses. Its first take of each only: with its second (RR2) the set came to 40.9 MB
    # against 21, for a harp whose notes seldom repeat quickly
    S('lever-harp', 'ewharp', [(rf'Samples/EWHarp_Normal_{NOTE}_(?P<layer>v[23])_(?P<take>RR[12])\.wav', 1)],
      ['v2', 'v3'], 'ringing', takes=['RR1'], cap=10.0),
    S('glass-harp', 'vcsl', [(rf'Idiophones/Friction Idiophones/Wine Glasses/Sustains/(?:Slow|Fast)/glass\d_{NOTE}_(?P<layer>Slow|Fast)_(?P<take>[12])_[Mm]ain\.wav', 1)],
      ['Slow', 'Fast'], 'sustain', cap=6.0, xloop=True),
    S('mbira', 'vcsl', [(rf'Idiophones/Plucked Idiophones/Mbira dzaVadzimu Nyamaropa, Zimbabwe, Low B/MBira4_pluck_Main_{NOTE}_\d+_50_100_(?P<take>rr\d)(?P<layer>)\.wav', 1)],
      [''], 'ringing', cap=5.0, tail=True),
    S('balafon', 'vcsl', [(rf'Idiophones/Struck Idiophones/Balafon/Traditional Mallet/EthnicXylo_tradM_{NOTE}_(?P<layer>vl[123])_(?P<take>rr1)_Mid\.wav', 1)],
      ['vl1', 'vl2', 'vl3'], 'mallet', cap=3.0),
    S('bowed-psaltery', 'vcsl', [(rf'Chordophones/Zithers/Psaltery, Bowed and Plucked/LongBow/BowedPsaltery_{NOTE}_Main_LongBow_(?P<take>rr\d)(?P<layer>)\.wav', 1)],
      [''], 'sustain', cap=6.0, xloop=True),
    S('hand-chimes', 'vcsl', [(rf'Idiophones/Struck Idiophones/Hand Chimes/sus_{NOTE}_(?P<take>r01)_main(?P<layer>)\.wav', 1)],
      [''], 'ringing', cap=10.0, tail=True),
    S('gong', 'vcsl', [(r'Idiophones/Struck Idiophones/Gong 1/gong_(?P<layer>p|mf|f|fff)(?P<take>)\.wav', 0, 36)],
      ['p', 'mf', 'f', 'fff'], 'ringing', cap=14.0, retune=False, pitched=False, even=False),
    S('didgeridoo', 'vcsl', [(r'Aerophones/Lip Aerophones/Didgeridoo/Didgeridoo1_Sus(?P<take>[238])_Main(?P<layer>)\.wav', 0, 37)],
      [''], 'sustain', cap=8.0, xloop=True, retune=False, pitched=False),  # (its drone is C#2, about 70 Hz: measuring hears some takes an octave low)
    # ---- cinematic percussion (VCSL, CC0; the University of Iowa) ----
    # An orchestra's percussion section as a drum kit, each instrument on its kit row's General MIDI
    # note: concert bass drum, snare (snares on), a rimshot, low and high concert toms (mallets), a
    # muted and an open triangle, a rope-tension field drum, clash cymbals, a suspended cymbal and
    # a mark tree. VCSL has one stereo pair, so a set fetched as any other, not mixed by kit.py; each
    # instrument's loudnesses mapped onto the kit's four (the bass drum's f and ff both its loudest,
    # as two takes; the mark tree's slow, medium and fast strokes)
    S('orchestral-percussion', 'vcsl', [
        (rf'{SM}/Bass Drum 2/bassdrum_hit_(?P<layer>pp|mp|mf|f|ff)(?P<take>[12]?)\.wav', 0, 36, None, {'pp': 0, 'mp': 1, 'mf': 2, 'f': 3, 'ff': 3}),
        (rf'{SM}/Snare Drum, Modern 1/Snare2_HitSN_(?P<layer>v[3579])_(?P<take>rr[12])_Mid\.wav', 0, 38, None, {'v3': 0, 'v5': 1, 'v7': 2, 'v9': 3}),
        (rf'{SM}/Snare Drum, Modern 3/Snare4_rimshot_(?P<layer>v[24])_(?P<take>rr[12])_Mid\.wav', 0, 39, None, {'v2': 1, 'v4': 3}),
        (rf'{SM}/Tom 2/Mallet/TomL_HitM_(?P<layer>v[234])_(?P<take>rr[12])_Mid\.wav', 0, 41, None, TOM_LAYERS),
        (rf'{SI}/Triangles/Triangle3_HitM_(?P<layer>v[12])_(?P<take>rr[12])_Mid\.wav', 0, 42, None, TRIANGLE_LAYERS),
        (rf'{SM}/Tom 1/Mallet/TomH_HitM_(?P<layer>v[234])_(?P<take>rr[12])_Mid\.wav', 0, 45, None, TOM_LAYERS),
        (rf'{SI}/Triangles/Triangle3_Hit_(?P<layer>v[12])_(?P<take>rr[12])_Mid\.wav', 0, 46, None, TRIANGLE_LAYERS),
        (rf'{SM}/Snare Drum, Rope Tension/Hi/RopeSnare_hi_sn_Main_(?P<layer>vl[1-4])_(?P<take>rr[1-3])\.wav', 0, 48, None, {'vl1': 0, 'vl2': 1, 'vl3': 2, 'vl4': 3}),
        (rf'{SI}/Clash Cymbals 1/cymbal_crash1_(?P<layer>pp|mp|mf|ff)(?P<take>[1-3])\.wav', 0, 49, None, {'pp': 0, 'mp': 1, 'mf': 2, 'ff': 3}),
        (rf'{SI}/Suspended Cymbal 2/susCymb2_hit_(?P<layer>pp|mp|mf|f|fff)1\.wav', 0, 51, None, {'pp': 0, 'mp': 1, 'mf': 1, 'f': 2, 'fff': 3}),
        # (one sweep at every loudness: a slow, a medium and a fast one, levelled by their starts as
        # the app levels a kit's loudnesses, came out loudest at a medium velocity)
        (rf'{SI}/Mark Trees/Legacy/windchimes_(?P<layer>asc1)\.wav', 0, 56, None, {'asc1': 3}),
    ], ['1', '2', '3', '4'], 'ringing', cap=8.0, retune=False, pitched=False, even=False),
    # Rolls held as long as the note (each looped inside its own roll): the concert bass drum, low
    # and high concert toms, the snare with its snares on, a suspended cymbal, the triangle and the
    # snare with them off, a key each from C2 (MIDI 36). The toms' soft rolls fade in over half a
    # second or more where their loud ones start at once: started where they've settled (the
    # cymbal's rolls all build up, soft and loud, and keep their start)
    S('percussion-rolls', 'vcsl', [
        (rf'{SM}/Bass Drum 2/bassdrum_roll_(?P<layer>pp|mp|mf|ff)\.wav', 0, 36, None, {'pp': 0, 'mp': 1, 'mf': 2, 'ff': 3}),
        (rf'{SM}/Tom 2/Mallet/TomL_RollM_(?P<layer>v[12])_(?P<take>rr1)_Mid\.wav', 0, 37, None, {'v1': 1, 'v2': 3}),
        (rf'{SM}/Snare Drum, Modern 1/Snare2_rollSN_(?P<layer>v[245])_rr[12]_Mid\.wav', 0, 38, None, {'v2': 0, 'v4': 2, 'v5': 3}),
        (rf'{SM}/Tom 1/Mallet/TomH_RollM_(?P<layer>v[12])_(?P<take>rr1)_Mid\.wav', 0, 39, None, {'v1': 1, 'v2': 3}),
        (rf'{SI}/Suspended Cymbal 2/susCymb2_roll_(?P<layer>pp1|f1|fff1)_nloop\.wav', 0, 40, None, {'pp1': 0, 'f1': 2, 'fff1': 3}),
        (rf'{SI}/Triangles/Triangle3_Roll_(?P<layer>v2)_(?P<take>rr1)_Mid\.wav', 0, 41, None, {'v2': 2}),
        (rf'{SM}/Snare Drum, Modern 1/Snare2_rollNS_(?P<layer>v[2-5])_rr1_Mid\.wav', 0, 42, None, {'v2': 0, 'v3': 1, 'v4': 2, 'v5': 3}),
    ], ['1', '2', '3', '4'], 'sustain', cap=6.0, xloop=True, retune=False, bend=False, pitched=False, even=False, match=ROLL_BODY,
      trim_start=r'Tom[LH]_RollM_v1_'),
    # The timpani rolled, soft and loud: its five drums named by number, the notes the hits measured
    # on them (the 'timpani' set), each roll tuned by lining it up with its drum's hit
    S('timpani-rolls', 'vcsl', [(rf'{SM}/Timpani 1/Roll/Timpani(?P<index>\d)_Roll_(?P<layer>v[2-5])_(?P<take>rr1)_Sum\.wav', 0, lambda i: TIMPANI_NOTES[i - 1])],
      ['v2|v3', 'v4|v5'], 'sustain', cap=6.0, xloop=True, bend=False, like='timpani', match=ROLL_BODY),
    # Swells kept whole from their quiet start (the app's key table gives when each peaks), and the
    # tam-tams struck and bowed, each as loud at its loudest as the others (recorded tens of dB
    # apart); a tam-tam still rings at the cap, so it fades out over its last 3 s
    S('cymbal-swells', 'vcsl', [(rx + r'(?P<layer>)\.wav', 0, midi) for rx, midi in SWELLS],
      [''], 'ringing', cap=20.0, keep_start=True, retune=False, pitched=False, even='peak', fade=3.0),
    S('tam-tams', 'iowa-mis', [(TAMTAMS + re.escape(name) + r'(?P<layer>)\.stereo\.aif', 0, midi) for name, midi in TAMTAM_KEYS],
      [''], 'ringing', cap=20.0, retune=False, pitched=False, even='peak', fade=3.0,
      files=[f'{TAMTAMS}{name}.stereo.aif' for name, _ in TAMTAM_KEYS]),
    # (the crotales' two channels are one microphone's, identical)
    # A bell tree's strokes (VCSL): the bells struck in a run from the top down, five strokes of one
    # loudness, one a key from E4 (MIDI 64, above the tam-tams), each as loud at its loudest as the
    # others (recorded about 43 dB under full scale)
    S('bell-tree', 'vcsl', [(rf'{SI}/Bell Tree/Stroke/BellTree_Stroke_(?P<index>\d+)_Mid(?P<layer>)\.wav', 0, lambda i: BELL_TREE_KEYS[i])],
      [''], 'ringing', cap=6.0, retune=False, pitched=False, even='peak'),
    S('crotales', 'iowa-mis', [(CROTALES + r'Crotale\.ff\.(?P<note>[A-G]b?[678])(?P<layer>)\.stereo\.aif', 0)],
      [''], 'ringing', cap=6.0, stereo=False, files=[f'{CROTALES}Crotale.ff.{n}.stereo.aif' for n in CROTALE_NOTES]),
    # ---- more guitars, bass, mallets and keys for film and game music ----
    # An archtop guitar with steel strings (Shinyguitar, CC0), its microphone's recordings (not its
    # pickup's): every third or fourth note at three of its four loudnesses (the softest, the third
    # and the loudest), two takes each
    S('guitar-archtop', 'shiny', [(r'Samples/acoustic/(?P<note>[a-g]b?\d)_(?P<layer>vl[134])_(?P<take>rr[13])_1\.wav', 0)],
      ['vl1', 'vl3', 'vl4'], 'plucked', cap=5.0),
    # A fingered electric bass (Black And Blue Basses' darker bass, CC0), every third note from its
    # low B at four loudnesses, two takes each
    S('bass-darkblack', 'darkblue', [(r'Samples/darkblack/reg/darkblack_(?P<note>[a-g]b?\d)_(?P<layer>p|mp|mf|f)_(?P<take>rr[13])\.wav', -1)],
      ['p', 'mp', 'mf', 'f'], 'plucked', every=3),
    # The vibraphone bowed (the University of Iowa, 2014): a bar sung with a bass bow, swelling in
    # and held, every other note, looped inside its own held part: where it is within 4 dB of its
    # loudest (each stroke lasts 2 to 4 s, then the bar rings away). Each note kept at the level it
    # was recorded at (all at one gain, and as loud as each other at their loudest; evening them by
    # their weighted loudness made the low notes 14 dB louder than the high). Its stereo files are a
    # microphone pair a few centimetres apart: folded to one channel
    S('bowed-vibraphone', 'iowa-mis', [(VIBRAPHONE + r'Vibraphone\.bow\.(?P<note>[A-G]b?[3-6])(?P<layer>)\.stereo\.aif', 0)],
      [''], 'sustain', every=2, cap=10.0, xloop=True, held=4, bend=False, stereo=False, even=False, files=[f'{VIBRAPHONE}Vibraphone.bow.{n}.stereo.aif' for n in VIBRAPHONE_NOTES]),
    # A concert grand's softer recordings (Salamander Grand Piano, CC BY 3.0), for the Felt Grand:
    # every minor third from the low A to A7, three of its sixteen loudnesses, soft to fairly loud
    # (4, 8 and 12: a felt piano is never struck hard; its softest, matched to the others' level, put
    # the top notes' hiss 25 dB under them). (Its top C, tuned 50 cents sharp as a piano's top is,
    # measures as a C#: A7 is stretched up to it instead)
    S('felt-grand', 'salamander', [(r'Samples/(?P<note>[A-G]#?\d)v(?P<layer>4|8|12)\.flac', 0)],
      ['4', '8', '12'], 'ringing', cap=16.0, retune=False, hi=105),
    # A studio drum kit: each hit mixed from its close microphones and the overheads by kit.py
    S('studio-kit', 'rustydrums', [], ['1', '2', '3', '4'], 'ringing', cap=3.0, retune=False, pitched=False, even=False, kit='studio-kit'),
    S('session-kit', 'virtuosity', [], ['1', '2', '3', '4'], 'ringing', cap=3.0, retune=False, pitched=False, even=False, kit='session-kit'),
    S('latin-percussion', 'virtuosity', [], ['1', '2', '3', '4'], 'ringing', cap=3.0, retune=False, pitched=False, even=False, kit='latin-percussion'),
    S('percussion-extras', 'virtuosity', [], ['1', '2', '3', '4'], 'ringing', cap=3.0, retune=False, pitched=False, even=False, kit='percussion-extras'),
    S('brush-kit', 'unruly', [], ['1', '2', '3', '4'], 'ringing', cap=3.0, retune=False, pitched=False, even=False, kit='brush-kit'),
    S('big-drums', 'rustydrums', [], ['1', '2', '3', '4'], 'ringing', cap=3.0, retune=False, pitched=False, even=False, kit='big-drums'),
]


def layer_index(st, token, src=None):
    """
    Which of the set's loudnesses a file's layer token is (alternatives are written 'a|b'): its
    source's layer map's, when the source (`src`, the set's source the file matched) has one.
    """
    if src is not None and len(src) > 4 and src[4] and token in src[4]:
        return src[4][token]
    for i, name in enumerate(st['layers'] or []):
        if token in name.split('|'):
            return i
    return None


def match(st, path):
    """(nominal MIDI or None when measured, layer token, take token, source index) for a file of the set, or None."""
    for i, src in enumerate(st['sources']):
        rx, octave = src[0], src[1]
        m = re.fullmatch(rx, path)
        if not m:
            continue
        g = m.groupdict()
        if 'index' in g and g['index'] is not None:
            midi = src[2](int(g['index'])) if src[2] else None
        elif g.get('note') is None and len(src) > 2 and isinstance(src[2], int):
            midi = src[2]  # one fixed note (a drum)
        else:
            midi = note_midi(g['note']) + 12 * octave
        if len(src) > 3 and src[3] is not None and midi is not None and not src[3][0] <= midi <= src[3][1]:
            return None
        return midi, g.get('layer') or '', g.get('take') or '', i
    return None

# Release sounds: what a key makes as it's let go (a harpsichord's jack falling back, a piano's
# damper settling on the string). The app plays them when a note is released early (see
# SampleSource.releases); measure.py can't read a pitch from them, so release.py gives them their
# main set's octave.
RELEASES = [
    S('harpsichord-release', 'vcsl', [(rf'Chordophones/Zithers/Harpsichord, Flemish/Releases/(?:High|Low)/HarpsiRH_(?:High|Low)Rel_Far_{NOTE}_(?P<take>rr\d)(?P<layer>)\.wav', 1)], [''], 'short', cap=1.5, retune=False),
    # The two electric guitars' strings damped by the fretting hand as a note is let go (the
    # library's own release sounds, every third note from the low E as the guitars' notes are)
    S('guitar-black-release', 'guitars', [(rf'Samples/black/rel/release_{NOTE}_(?P<take>rr[12])(?P<layer>)\.wav', -1)], [''], 'short', every=3, cap=1.0, retune=False, pitched=False),
    S('guitar-green-release', 'guitars', [(rf'Samples/green/rel/release_{NOTE}_(?P<take>rr[12])(?P<layer>)\.wav', -1)], [''], 'short', every=3, cap=1.0, retune=False, pitched=False),
    # The rolls' endings: the bass drum's and the suspended cymbal's last strokes ringing out, played
    # as a roll on their keys is let go (the other rolls stop as recorded)
    S('percussion-rolls-release', 'vcsl', [(rf'{SM}/Bass Drum 2/bassdrum_roll_(?P<take>mf|ff)_rel(?P<layer>)\.wav', 0, 36),
                                           (rf'{SI}/Suspended Cymbal 2/susCymb2_roll_(?P<take>f1|fff1)_rel(?P<layer>)\.wav', 0, 40)],
      [''], 'short', cap=6.0, retune=False, pitched=False, even=False),
    # The archtop's and the bass's strings damped as a note is let go (their libraries' own release
    # recordings, at the notes the sets have)
    S('guitar-archtop-release', 'shiny', [(r'Samples/acoustic/(?P<note>[a-g]b?\d)_release_(?P<take>rr[12])_1(?P<layer>)\.wav', 0)], [''], 'short', cap=1.0, retune=False, pitched=False),
    S('bass-darkblack-release', 'darkblue', [(r'Samples/darkblack/rel/darkblack_(?P<note>[a-g]b?\d)_rel_(?P<take>rr[12])(?P<layer>)\.wav', -1)], [''], 'short', every=3, cap=1.0, retune=False, pitched=False),
    S('piano-release', 'vcsl',[(rf'Chordophones/Zithers/Grand Piano, Kawai/Releases/GPiano_rel_{NOTE}_(?P<layer>v3)_(?P<take>rr1)_Player\.wav', 1)], ['v3'], 'short', cap=2.0, retune=False),
]
SETS += RELEASES
