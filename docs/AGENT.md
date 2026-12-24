# Working with your own agent

Fledgetone has no assistant built in, no account and no keys. Instead, an agent you already
use (one that can use MCP tools, the Model Context Protocol) can read your song and **suggest** changes.
You hear each suggestion before and after, and accept it (one undo step) or dismiss it. The agent
never changes the song itself, and nothing is accepted for you.

**Fledgetone sends nothing anywhere. Your agent sends what it reads to whoever runs it.**

This page is for setting it up, and it's also what the agent reads (the helper serves it to the
agent as `fledgetone://docs/ops`): the ops an agent suggests with, the song summary it reads, and
the connection between the studio and the helper.

- [Setting it up](#setting-it-up)
- [Two ways to work: files, or live with the studio](#two-ways-to-work)
- [Hearing a song file: render and listen](#hearing-a-song-file)
- [The tools](#the-tools)
- [The ops](#the-ops)
- [The song as the agent reads it](#the-song-as-the-agent-reads-it)
- [Suggestion files](#suggestion-files)
- [The connection](#the-connection)
- [Security and privacy](#security-and-privacy)

## Setting it up

You need Node 22 and a copy of the Fledgetone repository.

```sh
cd tools/cli && npm install && cd ../..
npm run build:cli
node tools/cli/dist/fledgetone.mjs --help
```

The helper is `fledgetone mcp`: an MCP server your agent starts and talks to over stdio. Point
`--root` at the folder with your songs (the agent can read and write files only there).

Add it to your agent's MCP settings as a server started by a command. An agent whose MCP
servers are listed in a JSON file takes something like this:

```json
{
  "mcpServers": {
    "fledgetone": {
      "command": "node",
      "args": ["/path/to/fledgetone/tools/cli/dist/fledgetone.mjs", "mcp", "--root", "/path/to/your/songs"]
    }
  }
}
```

To hear song files without the studio (`render_file`, and `listen` with a file; on the command
line `fledgetone render` and `fledgetone listen`), the helper renders them in a browser on your
computer that it starts and closes itself, with no window. That needs the app's renderer,

```sh
npm run build:runtime    # dist-runtime/fledgetone-render.js
```

playwright-core (which `npm install` in `tools/cli` brings: it's optional there, and downloads no
browser), and a browser: an installed Google Chrome or Chromium is found by itself (Edge too);
without one, `npx playwright-core install chromium` in `tools/cli` downloads one, or `--browser
<path>` names one. Behind a proxy, set `HTTPS_PROXY` (and `NODE_EXTRA_CA_CERTS` if it has a
certificate of its own) so recordings can download.

Songs with plugins from other sites (not Fledgetone's built-in ones) aren't rendered: the helper
doesn't run plugins from the internet, and says which tracks use them. Export those songs from
the studio instead. Nor are songs with plugins installed on your computer (VST3): only the
desktop app plays those, so listen there (with the studio connected).

Options of `fledgetone mcp`:

| Option | What it does |
| --- | --- |
| `--root <folder>` | The only folder the agent's file tools reach (default: the folder it starts in). Songs (`.fledgetone.json`, `.json`), suggestion files and saved hearings (`.json`), audio (`.wav`, `.mp3`, `.flac`, `.ogg`, `.opus`, `.m4a`, `.aac`) and pictures (`.png`) only. |
| `--port <n>` | The studio connects on `127.0.0.1:47123`; another port, or `0` for any free one (the pairing message says which). If 47123 is taken by another program, the helper doesn't move to another port by itself: it says so (on stderr, and `connect_studio` answers with what to do), tries 47123 again at each `connect_studio`, and the file tools work meanwhile. A port given with `--port` that's taken stops the helper with an error. |
| `--dev` | Also let the dev server's pages connect (`localhost:5173` and `5200`). For working on Fledgetone itself. |
| `--allow-origin <url>` | Also let pages from this exact origin connect (another dev server, a checking script). Can be given more than once. |
| `--studio` | Also serve the studio itself on `127.0.0.1:47200` and let it connect: for Safari and Brave, which won't let fledgetone.com reach the helper, and for a copy of the app on your computer (see [The studio from the helper](#the-studio-from-the-helper)). `--studio-port <n>` for another port, `--app <folder>` for another build. |
| `--samples <folder>` | Instrument recordings for renders, laid out like `public/fledgetone-samples` (the default, in a copy of the repository). |
| `--offline` | Renders download nothing: an instrument whose recordings aren't in the samples folder or kept from before can't play, and the render says so. |
| `--browser <path>` | The browser renders use (else Chrome, Playwright's Chromium, Edge, then the usual places). Also `FLEDGETONE_BROWSER`. |
| `--timeout <seconds>` | The longest a render or listen may take (default 600). |

## Two ways to work

**Files.** Give the tools a `file` and they read that song. `suggest` with `file` and `out` writes
a suggestion file; you apply it yourself:

```sh
node tools/cli/dist/fledgetone.mjs apply song.fledgetone.json more-bass.suggestion.json -o song-2.fledgetone.json
```

`apply` never writes over the song it reads, and refuses a suggestion whose song has changed
since (see [Suggestion files](#suggestion-files)).

**Live.** The agent calls `connect_studio` and tells you a 12-character code, like `K7QM-3XPD-9TBW`. In
Fledgetone, choose *Let an agent connect…* and type it, and tick what the agent may do: read the
song (always), see what you select, suggest changes, listen. Then the agent reads the song as it
is on screen, and its suggestions appear on the Suggestions panel with a title, an explanation,
what changes, any warnings, and a before-and-after to hear. Disconnect at any time from the panel.

## Hearing a song file

`listen` with `file` renders bars of a song file and measures them, on your computer, with no
studio open; `render_file` writes the song (or some bars of it) as a WAV or MP3 file in `--root`.
Both render exactly as the app's Export does (the same code, built into
`dist-runtime/fledgetone-render.js`), so what the agent measures is what the musician would
export. On the command line, `fledgetone listen` and `fledgetone render` do the same (see
[tools/cli/README.md](../tools/cli/README.md)).

A listen gives the same report as a live one, and more:

```json
{
  "range": { "fromBar": 9, "toBar": 17 },
  "seconds": 16,
  "heard": "the song as it is",
  "renderMode": "playback",
  "mix": {
    "lufs": -14.2, "shortTermMaxLufs": -12.0, "truePeakDbtp": -1.0, "crestDb": 9.1,
    "regions": [{ "name": "sub bass (under 60 Hz)", "db": -3.3 }, { "name": "bass (60-200 Hz)", "db": -3.4 }],
    "master": { "limiterMaxGrDb": 2.1, "clipperMaxDb": null }
  },
  "bars": [{ "bar": 9, "lufs": -14.8 }, { "bar": 10, "lufs": -14.0 }],
  "tracks": [{ "id": "track-2", "name": "Bass", "lufs": -20.1, "truePeakDbtp": -9.8, "crestDb": 11.2, "regions": [] }],
  "checks": [{ "id": "mud", "level": "note", "title": "Muddy low mids", "detail": "...", "trackIds": ["track-3"] }],
  "findings": ["Muddy low mids: There's 6.1 dB more between 200 and 500 Hz than ..."]
}
```

- `mix`: integrated loudness (LUFS), the loudest 3 seconds (whole 3-second windows only: `null`
  for less than 3 seconds), true peak (dBTP), crest (peak against
  average, dB), the balance (each part of the spectrum against the whole, dB), and how much the
  master's limiter and clipper took off the peaks (dB; `null`: the clipper is off).
- `bars`: the loudness of each bar (a bar under 0.4 seconds has none: `null`).
- `tracks` (with `perTrack: true`): each track that plays in the bars, rendered alone through its
  own strip, sends and the shared reverb and delay, without the master section.
- `checks` and `findings`: what the Mix check finds, in plain words, worst first (against the
  streaming target, -14 LUFS). Without `perTrack` only the checks that need no tracks (the level,
  the limiter, the clipper).

With `suggestion` (a suggestion file in `--root`, as `suggest` writes) or `ops`, it renders the
bars twice, before and after, and answers `{before, after, difference}`. `difference` has the
changes of the mix's numbers (after minus before), of each track's, and bar by bar. Its `lufs`
(the mix's, and each track's) compares the same moments of both renders: each one's own
integrated loudness can read the after louder when a change makes its quiet parts quieter still
(the gate then leaves them out), so it isn't simply the after's `lufs` minus the before's:

```json
{
  "bars": [
    { "bar": 4, "beforeLufs": -18.8, "afterLufs": -18.8, "lufsChange": 0, "differenceDb": null, "changed": false },
    { "bar": 5, "beforeLufs": -18.6, "afterLufs": -18.5, "lufsChange": 0.1, "differenceDb": -41.3, "changed": true }
  ],
  "changedBars": { "fromBar": 5, "toBar": 7 },
  "summary": ["Bars 5 to 6 sound different (what changed is up to -41.3 dBFS); the other bars sound the same."]
}
```

`differenceDb` is the level of what changed: the after's samples minus the before's, in dBFS
(`null`: the same; a bar a tempo change moved, so that it starts or ends at another time in the
after than in the before, can't be lined up, and counts as changed). A bar has `changed` when
that is above -70 dBFS. Renders are exact (the same song
renders to the same samples every time), so a bar the suggestion doesn't reach comes out the same,
and `changedBars` is where it's heard (often a bar or so past the notes it adds, as they ring
out). A suggestion file whose song has changed since it was made, or that was made for another
song, is refused, as `fledgetone apply` refuses it.

Limits are the live listen's: at most 64 bars or 90 seconds (before and after each), one listen or
render at a time, 10 listens a minute. `render_file` makes at most 10 minutes of audio, never
writes over a file unless `overwrite: true`, and only `.wav` and `.mp3` files inside `--root`.

On the command line, `fledgetone listen` and `fledgetone measure` (any audio file: `.wav`,
`.mp3`, `.flac`, `.ogg`, `.opus`, `.m4a`, `.aac`) can also hear the sound, on your computer and
with nothing sent anywhere:

```sh
fledgetone measure mix.wav --sound                                   # its character in words
fledgetone measure mix.wav --pictures pics --close 1:12              # PNG pictures, a close-up at 1:12
fledgetone listen song.fledgetone.json --bars 9-16 --pictures pics --close 12.3
fledgetone measure mix.wav --save mix.hearing.json                   # measurements only, no audio
fledgetone measure take-2.wav --against mix.hearing.json --against-from 60 --against-to 90
```

- `--sound` adds `sound`, the sound report, in ten groups: tone (the spectrum's balance, its
  centre, tilt and roll-off, narrow peaks), texture (tonal or noisy, smooth or rough, percussive,
  flat tops), movement (change over time, slow wobbles of a band), space (how long sounds ring on,
  how much is tail, a clear echo, the tails' width), dynamics (loudness, true peak, crest,
  range), attack (how often and how fast things start), stereo (correlation, balance, mono loss,
  width), pitch (tempo, key, tuning, pitch classes), register (where the pitched parts and the
  top line sit) and faults (clicks, clipping, DC offset, hum, digital silence, a channel fault), and one list of plain `words` for them all,
  which describe and never judge. The text output prints the words after the usual lines (with
  `--per-track`, each track's own under its line). With any of the hearing
  options (or `--from` / `--to`, or audio other than WAV), `measure --json` is the file's hearing:
  `file`, `range`, `seconds`, `channels`, `silent`, the loudness numbers rounded to a tenth,
  `regions`, a `note` when one is needed, and `sound`, `against` and `pictures` when asked.
  Without them, `measure --json` on a WAV is as it always was.
- `--pictures <folder>` writes PNG pictures there (a spectrogram, the stereo side signal, the
  level, the spectrum, the pitch classes, close-ups of faults and of moments asked for; with a
  suggestion, the after version's and a picture of the difference). `--json` lists each in
  `pictures` by `path`, with `shows`: a sentence saying what it shows.
- `--close`: a close-up. For `measure`, seconds (`90`, `1:30`) from the start of the file; for
  `listen`, a bar and quarter beat (`12.3`: bar 12, beat 3), counted in bars of four quarter notes
  whatever the meter. Where the ruler counts otherwise, the words also give its measure and beat.
- `--against <audio|hearing.json>` adds `against`: this sound read against the other,
  level-matched, its `differences` largest first and `notes` (read as which against which, and
  cautions such as different lengths). Compare like with like. With a suggestion, the after
  version is the one compared; the before and after are compared with each other as well
  (`difference.sound`).
- `--save <file.json>` writes a saved hearing: `{ "fledgetoneHearing": 1, "of", "range", "sound" }`,
  measurements only (with a suggestion, of the after version). A group whose rules have changed since can't be compared, and says so: hear
  the audio again.
- At most 15 minutes are heard at a time; `measure --from <s> --to <s>` names a stretch.

The first time a song uses a recorded instrument, its recordings download from fledgetone.com (the
same files, from the same addresses, the app downloads); they're kept (in `~/.cache/fledgetone`,
or `FLEDGETONE_CACHE`) so they download once. The browser the helper starts reaches nothing else.

## Hearing more than loudness

An agent can't hear. Two tools measure a sound and draw it, so the agent can read what a person
would listen for: `listen` with a song file (rendered on this computer) and `hear_audio` (an audio
file in `--root`). Both do it with signal maths on this computer: no model and no outside service
is involved, and nothing is sent anywhere. The command line does the same (`fledgetone measure` and
`fledgetone listen`, see [Hearing a song file](#hearing-a-song-file)).

Without the new options `listen` does no new work and gives the report it always gave. `hear_audio`
and the options of `listen` give the report as text first, which stands alone (every picture is
named in it with its path relative to `--root`, and what it shows), then up to six pictures as
image content, at most 3 MB of PNG in all: the spectrogram, the difference if there is one, the
close-ups, the level picture, the spectrum. Any picture not attached is named in the text
(`pictureImages.notAttached`). With `sound` and no `pictures`, no file is written and no image is
returned. `pictures` names a folder inside `--root` (made if it isn't there; a path that leaves
`--root`, through a link too, is refused) and must be a folder of its own: new, empty or holding only
`.png` files, since pictures of the same name are written over.

### What the sound report tells

`sound` has ten groups of measures and one list of plain `words` (a line for each finding that
applies, in the groups' order, then a line for each fault) that describe the sound and never
judge it:

- tone: the balance of the spectrum, where its weight sits (centre), its tilt and roll-off, and
  narrow peaks (a held note reads as one too; the words name the three strongest and list the
  rest). The words are things like bright and dark.
- texture: tonal or noisy, smooth or rough, percussive, flat tops. Rough means fast beating
  inside a band: distortion, notes close together and noise all read that way.
- movement: how the sound changes over time, and slow wobbles of a band, with their rate.
- space: how the sound sits in a room. `decayMs` is how long its notes and hits ring on after they
  end (the time, in ms, to fall 20 dB from where one ends); `wetShare` is how much of their energy
  is in those tails rather than in the direct sound (0 to 1); `echo` is a clear echo, with its time
  in ms, how many repeats stand out and, when the tempo is known, its note value (`1/8`, `1/4T`
  and the like; a dotted value has none); `tailWiderDb` is how much wider the tails are than the
  direct sound, in dB. Decay, wet share and width are `null` when fewer than three notes or hits
  end (a held pad, a riff with no gaps): `null` means not read, not none. The words say "Dry" when
  sounds fall 20 dB in under 150 ms, "Long tails" when they take over a second, "Much of it is
  tail" from a wet share of 0.3, an echo with both of its readings (`Repeats every 375 ms, 6
  standing out, each a step quieter: an echo, or a note played again more quietly.`), and wider
  tails from 3 dB.
- dynamics: loudness, true peak, crest and loudness range.
- attack: how many things start each second, how many of them stand out only above 5 kHz
  (`highShare`, 0 to 1: 90% or more of the power each adds, where it stands out, is up there;
  the words say so of a sound of 2 seconds or more that is not a single hit, when half or more
  of its onsets do and there is at least one a second:
  `100% of its onsets (7.8 a second in all) stand out only above 5 kHz.`), and how fast they start ("busy" and "sparse" are
  said only of a sound of 2 seconds or more; a single short hit gets one line with its rise, its
  fall and how loud its loudest 10 ms reads).
- stereo: correlation between the channels, balance, what is lost in mono, width.
- pitch: tempo, key, tuning and the pitch classes that sound.
- register: where the pitched parts sit. `lowHz`, `centreHz` and `highHz` are the 10th, 50th and
  90th percentiles of the pitch of the pitched energy (of the parts' fundamentals, not their
  overtones); `topHz` is the top line, the highest clear part over time; `octaves` is the share of
  the pitched energy in each octave from C1 to C8. The words name the nearest note to each
  reading: `Its pitched parts sit between C3 and B3 (132 Hz to 251 Hz), centred near F3.` and
  `The top line sits around F3.` A reading lies between the notes played when it falls between
  two of them (a C major scale can read "centred near F#3"), so a named note need not be one that
  sounds. A sound with no pitched part (noise, noisy drums) has no `register`; a kick or a tom
  with a clear pitch, or a snare's body tone, reads as a pitched part.
- faults: clicks, clipping, DC offset, hum, digital silence, a channel that differs.

Each fault in `faults` has its `kind`, a `detail` in words, where it is (`seconds`, and `at` with
the bar and beat for a song; `null` for a fault with no place, such as hum) and, for most kinds, a
`value` whose unit goes by the kind: a click's is the size of its jump from one sample to the
next, in dBFS; clipping's is its highest peak, in dBFS (with `count`, the number of places it
clips, `seconds` being the first); a DC offset's is the offset, in dBFS; hum's is its frequency,
in Hz; a quieter channel's is how far it is under the other, in dB. Digital silence has
`endSeconds` instead.

For an audio file every time read or given is a time in the file, whatever stretch of it was
heard: a fault's `seconds`, the words, the pictures' titles, labels and ranges, the close-ups'
names, `closeUps`, and `againstFromSeconds` and `againstToSeconds` (of a saved hearing as well). The
answer's `range` is the stretch heard, with `fileSeconds`, the file's length, when a stretch was
asked for. For a song, places are bars and beats; where seconds appear they are counted from the
start of the bars heard (a stretch of a hearing saved from a song as well). A moment is written as minutes, seconds and hundredths (`0:26.53`).

### The pictures and their axes

Every picture says what it shows in a `shows` sentence, and has labelled axes and a legend. Levels
are dB against a full-scale sine (0 dB is the top, -90 dB the bottom).

- `spectrogram`: time left to right, frequency bottom to top on a log scale (20 Hz to 20 kHz),
  colour is level from dark (-90 dB) through blue, purple, red and orange to pale yellow (0 dB).
  A range of more than 8 bars, or more than 30 seconds of a file, also gets detail spectrograms
  of 8 bars or 30 seconds each: at most twelve, spread evenly from the first to the last, so the
  details of a very long range do not cover all of it (hear a stretch for the rest).
  `stereo` is the same of the side signal (left minus right): wide sound shows, centred sound
  doesn't.
- `level`: the waveform of each channel against time, from -1 to +1, with each second's loudness
  as a line and the true peak marked.
- `spectrum`: level against frequency on a log scale; the gold line is the middle, the dim line
  the sides, in dB against full scale. With `against` it is drawn level-matched, as the
  comparison is: the gold line is this sound's total (middle and sides together) and the blue
  line the other sound's total, each against its own whole level (0 dB), so a difference in
  loudness does not show and a difference in tone does; the dim line is still this sound's sides
  (`against` makes no difference picture).
- `chroma`: the twelve pitch classes (C at the bottom to B at the top) against time; brightness is
  each note's strength.
- close-ups (`closeUps`, and one for each of the first six faults that have a place): 0.15 seconds round
  a moment, the waveform above and frequency (log scale) coloured by level below, with time in
  milliseconds from that moment. For a song file a close-up is a bar and its quarter beat, `"9.3"`
  (bar 9, beat 3) or `"9"` (its first beat), counted in bars of four quarter notes whatever the
  meter; for `hear_audio` it is seconds from the start of the file.
- `difference` (a before-and-after only): frequency against time, colour is the second
  sound's level minus the first's, red where the second is louder, blue where it is quieter,
  near-black where they match.

### Comparing

`against` takes an audio file or a saved hearing (a `.json` made by `save`) in `--root`, with
`againstFromSeconds` and `againstToSeconds` for a stretch of it. The two are level-matched first,
so the differences are of character and not of volume, and `against` in the answer lists them
largest first (`differences`) with `notes` saying which was read against which and `faults`, one
line for each kind of fault the two do not have the same number of (`Clicks: 1 in click.wav (at
0:12.50), none in clean.wav.`). When nothing differs by more than a step and the faults are the
same, the notes end by saying so; when no measure does but one sixth-octave band of the spectrum
still stands 1.5 dB or more apart (a narrow boost moves its region little), they name that band
and its change instead. `spectrum` holds the change of every band. What only one of the two has is not compared as a number: a
band's movement that one lacks is one difference that says which has it, with its rate and
depth, and a width is compared only where a side level stands above 50 dB under its sound's
whole in one of the two. Rise time and onsets are given as a ratio (`4 times as long`).

Space and register are compared where both sounds have a number: a `null` in either is not
compared. Decay and an echo's time are given as a ratio (`Decay: 705 ms against under 10 ms (more than
70 times as long).`), wet share and tail width as the difference of the two. An echo only one of the two has
is one difference that says which has it, with its time and note value (`Echo: only in echo.wav
(375 ms).`). The unit of `change` goes by the measure: for decay and an echo heard in both, as
for rise time and onsets, it is in octaves (doublings of the ratio: 1 is twice as long; a decay
under 10 ms, the frames it is read on, is taken as 10 ms in `change` and in the words' ratio, and
said as "under 10 ms", as the sound's own words say it); for an
echo only one has, it is that echo's time in ms; for wet share it is the difference of the two;
for tail width, dB. Register's centre, low, high and top line are compared in
octaves (a step is a quarter of an octave) and written as notes (`Register centre: F4 against F3
(+1.00 octaves).`). Between a wet sound and a dry one, a room alone can lift the register's high and top line
by a step or more, and the centre less often (see below); a difference in centre or low between
a wet and a dry sound is mostly the notes. A stretch
of a saved hearing is compared in tone, width and loudness only, and has no faults to compare.
Like must be compared with like: a
comparison is fair only between stretches of similar length and of the same kind of material (a
chorus with a chorus, a drum loop with a drum loop). With a suggestion, `listen` compares the after
version, and the before and after are compared with each other (`difference.sound`).

`save` writes a new `.json` file (one that already exists is never written over) holding the
measurements, never the audio. Only a saved hearing holds the per-second grids (`sound.along`: the
spectrum of the middle and the sides, the loudness and the pitch classes of each second, about 2 KB
a second), which a stretch of it is read from. Replies leave `along` out, of the mix, of each
track, and of a before and an after. A saved hearing goes stale: when the rules of a group change in a
later version, that group can't be compared with it, the answer says so, and the hearing must be
made again from the audio.

### What it can't tell you

These are limits of the tool, measured, not advice:

- It measures and draws; it does not hear. The words describe (bright, dark, rough, sharp, wide)
  and never say whether something is right for the song.
- Over a held sound, a hit whose lower part the held sound masks (a snare or a noise burst under a
  pad) stands out only above 5 kHz too, so `highShare` counts it with high hits such as hats.
- Onsets a second is approximate: hits faster than about 22 a second are not counted; tonal notes
  over a pad read a little low; an arpeggio over a thick pad can read high; hits folded into a swell
  that is still opening can be missed. "Busy" and "sparse" follow that number.
- A wobble bass with no drum hits reads as slow soft pulses at most; its rate is in the movement
  group.
- A mid band that dips and returns on every beat is said as that: sidechain pumping and parts
  played on the beat both read this way, and the report can't tell them apart.
- Faults can be missed: a hum within a hertz or two of a loud held bass note, under a walking
  bassline, or under a loud kick; a click within a fraction of a millisecond of a square wave's own
  corner; a small click (4 times the level around it) under hiss that is within about 20 dB of
  the sound it sits in. Dense crackle reads as a few clicks, not hundreds, and kick rolls of ten a second or more
  can read as a DC offset. Nothing reported is certain to be a fault: a close-up picture is made for
  each one so it can be looked at.
- A description does not change with playback level down to about 20 dB quieter. At 40 dB quieter
  some measures (the roughness of drums, the tilt of a pure tone, movement) shift.
- A spectrogram's windows are about 85 ms long at 48 kHz (each picture's `shows` gives its own), so a hit is smeared over that long, and a line
  below about 40 Hz is drawn a few pixels wide. A close-up is fine in time and coarse in pitch.
  Levels read from colour are within about 1 dB.
- Key and tempo are estimates; a three-note chord does not settle a key. The words give a key
  and a tuning only for a pitched sound (flatness of 0.15 or less) whose key is sure enough
  (confidence of 0.5 or more), so noise gets neither. Give `bpm` to
  `hear_audio` when the tempo is known. For a song, whose tempo is known and whose key is read
  from its notes, the words leave both out, and the tuning line with them; the estimates stay
  in `pitch`.
- A comparison is level-matched and only fair between like stretches of similar length. A saved
  hearing holds measurements, never audio, and must be made again from the audio when a group's rule
  version changes.
- Space needs notes or hits that end. A held pad gives no decay, and a sound with fewer than
  three ends that agree gives no decay, wet share or tail width. When in doubt the group says
  less: beside an echo there is no "Dry" line and no tail width, and, beside an echo, decay and
  wet share are left out when the notes themselves stop in under 150 ms; tail width is left out
  whenever the decay is under 150 ms (a short, wide stereo room then has no width read either)
  and when the tails are digital silence; decay and wet share are left out when most of the tail's energy is in ends
  that could not be timed.
- A reverb shorter than about 80 ms is not told from the sound itself: a very short room reads as
  part of the notes.
- An echo is told by its repeats: each comes a like step quieter than the one before (2 to 24 dB,
  the steps within 3 dB of each other) and sounds like what it repeats. Whether a repeat has an
  onset of its own is not looked at, so a note played again more quietly at an even spacing reads
  the same as an echo, and the line says both. The repeats must match the first sound's spectrum: different notes stepping quieter don't
  read as an echo, and neither do repeats that change sound (a struck piano through a 1/4 delay,
  a delay into a reverb).
- A delay can be missed, in a dense mix especially, and the sound then reads as whatever its
  notes do, often "Dry": tempo-synced delays on plain melodies are often missed, and so are very
  short notes through a delay, repeats with a high cut in them, and claps thrown from side to side
  over a dry beat. A delay under about 300 ms can count as tail (a 250 ms delay at half feedback
  reads a decay of about 840 ms). A delay heard on one channel only can read about twice its
  time. The repeat check can drop a real note about 2 dB quieter that falls on a multiple of the
  echo's time.
- Dense drum loops give no space reading: toms on every 1/16 note, fast fills, and six or more
  hits a second through a long reverb mostly read nothing. Drum wet share doesn't follow the
  reverb's mix (it stays low, so "Much of it is tail" is not said of drums). A hat over a hit that
  falls fast into a quiet, long reverb reads the decay short, often by a third or more. A hit that
  rings longer than the reverb can read a little under the dry beat. Drum loops with soft extra
  notes between the hits can read the decay up to about two thirds longer than it is. A gated reverb
  reads as dry: the gate's edge is a real stop.
- Dry drums or hats over parts that fall more slowly (plucks in a reverb, a long ringing low kick)
  read as the drums: often "Dry".
- Held and shaped notes with no reverb can read as a room: struck notes or chords held on read
  long tails, and so do pads whose attack takes about 180 ms or more, which can also read as much
  tail. A slow straight-line release can read "Dry", shorter than it is.
- Long, wet reverbs can read nothing: from about 3 s, mixed mostly wet.
- A tail of a single partial (a sine tom) through a reverb reads unevenly: often far off or
  nothing, and now and then as an echo.
- Tail width counts noise that differs between the channels as width: a noise floor or dither of
  its own in each channel widens the tails' reading where the tails are quiet.
- Register needs pitched sound: it says nothing for noise or noisy drums. A kick or a tom with a
  clear pitch reads as a pitched part (a swept electronic kick reads about 50 to 76 Hz), and so do
  a snare's body tone, a voice and low-passed noise under about 100 Hz.
- Register is measured at 12 kHz, on pitches up to about 4.2 kHz: a tone above 6 kHz alone gives
  no register, and neither does a pitched part 40 dB or more under sound above 6 kHz (loud hiss or
  hats).
- A reverb or a delay can lift the register's high and top line, often by a step or more; on a
  lone held note through a short, wet room, by more than two octaves, and that note's centre by
  an octave (its low can move too). Otherwise the centre moves less often: long tails can move it about half an octave either way on plain melodies, and a
  vowel-like pad through a wet room can be lifted by more than an octave and a half. An overtone
  that the room's colouring lifts a few dB over its neighbours is read as a note of its own, and
  an echo whose time fits a note's period lifts a run of its overtones (triads through short
  echoes can read their centre up to about an octave high). So a wet sound can read higher than
  the same notes dry.
- A vowel, a formant or a static resonance can read high even dry: a sung "ah" reads its high and
  top line on a formant, and a saw through a resonant low-pass often reads the resonance as a
  part.
- Chords over a bass often read low. A chord one to three octaves over a bass can read its centre
  at the bass when the chord is louder, and its high and top line a step low when it is quieter:
  the bass takes much of the chord's energy where their overtones meet. Chords of voices with few
  overtones (a choir on "oo", flutes, soft pads) over a saw bass read low as well. A root, fifth
  and octave chord loses its octave about two times in five (unless the octave is in phase with
  the root, the two partly cancel), and its centre then falls to the root. A sine an octave over
  a sine is lost.
- Inharmonic sounds such as a bell read off their notes, often well above them.
- At most 15 minutes are heard at a time (name a stretch), one at a time, 10 a minute, as `listen`
  is limited. The first listen of a song that uses a recorded instrument downloads its recordings,
  as above.

## The tools

| Tool | What it does |
| --- | --- |
| `studio_status` | Whether a studio is connected, what you allowed, how many suggestions are waiting |
| `connect_studio {waitSeconds?, newCode?}` | The pairing code and what to tell you; with `waitSeconds` (up to 60) it waits for you to type it |
| `get_song {file?}` | The song summary (below) |
| `get_notes {file?, trackId?, clipId?, fromBar?, toBar?, cursor?}` | Notes with their ids, 2000 at a time |
| `get_automation {file?, trackId?, param?}` | Automation lanes with every point |
| `get_view` | What you have open and selected (if you allow it) |
| `list_plugins {rescan?}` | The plugins installed on your computer (VST3), from the desktop app: `id` (for `add_plugin_track`), name, vendor, and whether each is an instrument. A studio in a browser has none and says so |
| `get_plugin {trackId, settings?, query?}` | A Plugin track's plugin as it plays now: its parameters (`id`, `name`, `value` 0 to 1, `default`; 200 at a time, `query` finds the rest by name) and, with `settings: true`, its whole settings as the plugin gives them (text, for `set_plugin_state`). Not playing yet (just added, still loading): with `settings: true`, the settings the song keeps for it, `playing: false` and no parameters; without, an error that says so |
| `wait_for_changes {since?, timeoutSeconds?}` | Waits (up to 25 seconds) for an edit, a selection, a suggestion accepted or dismissed, or a message from you (`user_message`). The helper keeps the last 200 events, and your messages apart from them (an edit never pushes one out); if some after `since` were dropped unread, the answer has `missed: true` and a hint: call `get_messages` and answer its `unanswered` |
| `listen {fromBar, toBar, suggestionId? \| ops?}` | Renders up to 64 bars (90 seconds) in the studio and measures it: loudness, true peak, balance, findings. Notes held into the range are heard, as the song plays them, and so is the release of one that ends just before it (it renders from up to 8 bars earlier and measures only the range, what the master's limiter and clipper did included; a note the sustain pedal holds counts, one a trim hides doesn't). One at a time, 10 a minute, never while the song plays ("busy", also when Play is pressed during one), and only if you allow listening |
| `listen {file, fromBar, toBar, perTrack?, suggestion? \| ops?}` | The same for a song file, rendered on your computer with no studio open, bar by bar, with each track's own with `perTrack`, and before and after with a suggestion file or ops (see [Hearing a song file](#hearing-a-song-file)) |
| `listen {file, fromBar, toBar, sound?, pictures?, closeUps?, against?, againstFromSeconds?, againstToSeconds?, save?}` | With a song file, the same, and the sound heard as well (it writes only when `pictures` or `save` is given): its character in words (`sound`), pictures written to a folder in `--root` (`pictures`) and returned as images (up to six, 3 MB in all, the rest named in the text), moments close up (`closeUps`: `"9.3"` is bar 9, quarter beat 3), the sound read against an audio file or a saved hearing (`against`, and its stretch), and the hearing saved (`save`, a new `.json` file). Not for the studio's live listen (see [Hearing more than loudness](#hearing-more-than-loudness)) |
| `hear_audio {file, fromSeconds?, toSeconds?, sound?, pictures?, closeUps?, bpm?, against?, againstFromSeconds?, againstToSeconds?, save?}` | Measures an audio file in `--root` (`.wav`, `.mp3`, `.flac`, `.ogg`, `.opus`, `.m4a`, `.aac`) and describes its sound in words (`sound`, on unless `false`), with pictures as for `listen`, `closeUps` in seconds, and `bpm` when the tempo is known. At most 15 minutes at a time; it shares `listen`'s one-at-a-time rule and rate limit |
| `render_file {file, out, fromBar?, toBar?, format?, sampleRate?, bitDepth?, overwrite?}` | Writes a song file (or bars of it) as a WAV or MP3 file in the working folder, as Export makes it (bars from part-way through the song with the notes held into them), with its length, loudness and true peak |
| `suggest {title, explanation, ops, focus?}` | A suggestion on your panel (live), or with `file` and `out` a suggestion file (the answer gives `regions`, where its changes are heard). At most 5 waiting, one every 3 seconds, 500 ops, 5000 added notes. Its before-and-after plays every place its changes are heard (see [What a suggestion's before-and-after plays](#what-a-suggestions-before-and-after-plays)). `focus` (`{fromBar, toBar}`) is bars you'd like heard as well: played along with them if it fits, never instead of them. Ops that change nothing are refused: "These changes leave the song as it is." (live, the error `no_change`), and no card appears |
| `preview_suggestion {ops, file?}` | A dry run: what the ops would change, warnings, errors |
| `get_suggestion {id?}`, `withdraw_suggestion {id}` | A suggestion's status (waiting, changed, accepted, undone, dismissed, out of date, other song), whether the musician heard it as it is (`heard`: Suggested played through every region, each to its end; never while it's `changed` and not made again yet), where its changes are heard (`regions`) and how that was found (`regionsBy`: `"rules"`, or `"rules and sound"` with `soundRegions`, the bars where the song renders differently with it, only while you're allowed to listen; `finding: true` while that's under way; `notBySound` when it can't be: the song is too long, the suggestion would make it too long, or the render failed, with `mayRingOn` when a tail the studio can't know may ring on past the regions. Without Listen you read the rules' regions alone and what a before-and-after of those plays, `heard` is whether Suggested played through every one of the rules' regions, there's no `finding`, and `notBySound` is only the song or the suggestion being too long to check: nothing you read moves with what the check by sound found), the stretches its before-and-after plays one after another (`audition`), and, when they can't hold every region, the bars left out (`unheard`) and the limit that left them out (`limit`: `"64 bars"` or `"90 seconds"`); `focusLeftOut` when your focus didn't fit. Or take one back |
| `say {text, about?, replyTo?}` | A short message on your panel (plain text, 4000 characters, one a second); `replyTo` (the id of one of your messages) shows it as the answer to it |
| `get_messages {since?, limit?}` | The conversation both ways, oldest first, 50 at a time (`last` back as `since` for the next page, `more` if there are more), with `unanswered`: your messages the agent hasn't replied to. Reading your messages shows them to you as seen |
| `point_at {target, note?}` | Highlights a track, a clip, bars, a marker or a control for you (one a second). A control is rung only if it's on screen; unless you let the agent see your view, the answer is the same whether it was there or not (what's on screen isn't the agent's to know) |
| `list_instruments`, `list_presets`, `list_starters`, `list_params`, `list_inserts`, `list_master` | What there is to choose from, with keys, defaults and ranges |
| `check_file {file}`, `diff_files {a, b}` | What the app would change opening a file; what changed between two |

There is no tool to accept a suggestion, and there never will be: only you accept.

### What a suggestion's before-and-after plays

A suggestion counts as heard only once the musician has heard every place its changes can be heard
(its `regions`, in whole bars, overlapping and touching ones joined): its Suggested side has
played through each of them, to its end, at least once (stopping early, or hearing only Now, is
hearing it in part). The regions are found two ways, and are both together, so they're never
fewer bars than the truth. First by rules:

- notes or a clip: their bars, and past them as they ring out: the instrument's release, then
  the track's own Delay and Reverb for as long as they ring (a delay until its repeats have
  fallen 60 dB, at the song's slowest tempo; a setting a lane moves at its longest, whether the
  lane is the track's automation, a clip's controller lane, CC 91 and 93 or one MIDI learn maps
  to a setting, or a clip's step lane), and those of every bus and return it plays into and the
  master reverb and delay it sends to (or a lane of any kind moves its send to), one after
  another; and, when another track's Pump ducks to that track's notes (it follows that track, or
  the drums), as long as the ducked track rings on; and, when that track is a proxy (the game's
  dialogue or sound effects, which every other track ducks under), wherever the others dip, from
  the dip's look-ahead before it to past its release by each of their tails. A note plays its
  whole length, past its clip's end too, so it's heard until it stops. Some instruments play a
  note by the notes before it, so a note added, changed or taken away (or a clip) changes later
  ones too: a recorded instrument that plays two takes of its notes in turn and a guitar's strums
  (down or up after the last), notes that play only on some passes, and a plugin instrument (whose
  own state the studio can't know: not sure) are heard from the change to where the track stops;
  a monophonic synth along the notes joined to it (each starting before the one before has rung
  out); an instrument where a new note can end one still sounding (every recorded instrument, by
  a bowed string's legato change, a fourth repeat of a pitch, or too many notes at once; the keys,
  wavetable pad and brass synths, whose voices run out; the designed synth in mono) along every
  note sounding over the change, to where it stops, and the notes joined to those, in the song as
  it is and as suggested (a short note added under a long held one cuts it there, and taking one
  away lets the held note ring on); and a swung clip all of it (its swing is decided over the
  whole clip: its own swing, or the song's for a clip with none of its own that starts off the
  song's 16th grid), as is a clip with a groove feel that takes its part from its track (chords
  or lead is decided by all its notes); on a track with notes that play only on some passes, a
  clip's change (its notes, its length, linking it to its copies or unlinking it) is heard from
  the clip's start, since its run of copies, and so its pass, can change;
- a change that makes a track's feel clips (a groove feel with no part of its own) play as
  another part: renaming the track ("Keys" to "Bass"), its notes anywhere (low notes far off
  moving its middle pitch), a Drum Rack's pad names: wherever those clips play, with their tail;
- a change of a track's sound (its level, pan, mute, instrument, synth sound, EQ, inserts, sends,
  routing, distance) or any of its automation (a lane holds its first value before its first
  point and its last after its last, so a lane is never heard only at its points; a send's,
  an instrument's or an insert's lane the same): wherever that track plays, its clips in the
  song as it is and as suggested, each with its tail (its notes ringing out, and its effects),
  and, for a bus or a return, wherever the tracks playing into it or sending to it play;
- a change of a clip with controller lanes (bend, mod, sustain, CCs) or step lanes (moved,
  resized, taken away, its notes): wherever its track plays (what the lanes hold carries into
  the track's later clips);
- a tempo or time signature change at bar N: bar N to the end of the song, from the change before
  it (or bar 1) when it glides or the change after it glides into it (a glide speeds up or slows
  down the bars before its own); the song's tempo or time signature, the master, a solo, or
  anything else: the whole song;
- a name, a marker or a link between clips: nothing to hear (but see the passes and the feel
  clips above).

Then by sound: the studio renders the whole song as it is and as suggested (in the background,
as soon as the suggestion arrives, never while the song plays, or when the musician presses
Hear, while the before-and-after already plays the rules' regions: the card says "Finding where
it changes…", and anything it finds besides makes the suggestion heard only in part until that's
played too) and compares them bar by bar, as `listen` with
ops does: every bar whose difference is above -70 dBFS joins the regions (`regionsBy` is then
`"rules and sound"`, and `soundRegions` names those bars). A song longer than 4 minutes (the
musician's song as it is: a suggestion can't make it so) isn't rendered whole, nor one a
suggestion would make longer than 5 minutes: its regions are the rules' alone (`notBySound`), and
the card says it wasn't checked by sound. If a tail the studio doesn't know is in them (a plugin
instrument or effect, an instrument's release it can't read), `mayRingOn` is true and Accept
always asks the musician for its second press: hearing it can't count as all of it. A suggestion file's `regions`
(file mode) are the rules' alone: `listen` with the file and the ops says where it sounds
different.

The before-and-after plays the regions one after another, in order, looped as one, each with the
bar before it (to hear it come in) when that fits too; a region that fits only without it is
played without it, never cut. Now and Suggested switch at the same place in the same region. All
of it is at most 64 bars and 90 seconds (in the slower of the song as it is and as suggested). A
region that doesn't fit is played as far as it does; what's left of it and every region after it
is `unheard` (a master change on a long song, say: the whole song is more than 90 seconds), the
card says which regions are heard and which aren't and which limit it was, and Accept takes it
only with a second press. Your `focus` is played too if it fits in what's left, else left out
(`focusLeftOut`). So for a change the musician can hear in one go, keep it to one place, or a few
close together.

**Names in what changes.** The names in a suggestion's words (a track's, a clip's, a marker's: you
may have written them) are shown on the card as names apart, never as part of the sentence. In
the plain words you get back (`changes`, `warnings`, `notes`, `preview_suggestion`, errors) each
name is in double quotes with its own quote and bracket characters taken out, so a name can't close
the quotes; your own name for yourself is shown without quote and bracket characters, and none at
all if it would read as the app's name (in any script's look-alike letters).

### Talking with the musician

The musician can write to the agent from the message box at the foot of the Suggestions panel. A
message goes only when they press Send (or Enter), only to the paired helper, and carries only
what they chose: the text (at most 2000 characters), the suggestion they asked about ("Ask about
this" on a card gives `suggestionId`), and their selection if they ticked "Include what I've
selected" while the agent may see it (`context: {selectedTrackId?, selectedClipIds?, editingClipId?, bars?}`, by the ids `get_song` and `get_view` give them).

The agent gets each message from `wait_for_changes` (event `user_message`) and can read the whole
conversation with `get_messages`. Each message on the panel says where it is: *Sent* (the helper
has it), *Seen by your agent* (it came back from `wait_for_changes` or `get_messages`, or the agent
replied to it), or *Not sent — the agent isn't connected* with **Retry**. A message that wasn't
sent is never sent later by itself; Retry sends it again with the same id, and the helper keeps it
once.

Each pairing is a connection of its own. A message not sent in one connection can be retried
only in it: after a new pairing it says *Not sent — that connection ended*, and the musician can
put it back in the box to send it as a new message. What goes with a message is decided at each
send and retry: the selection only while the agent may see it, the suggestion's id only while
that suggestion is on the panel. On the panel an earlier connection's messages are set off by a
line ("Earlier, with your agent (name)"), each agent's message with the name it came with. The
agent gets exactly what the musician sees: control characters and invisible characters go
(hidden tag text, word joiners, soft hyphens, stray variation selectors, direction overrides,
blank braille outside braille). Kept only where they do something: a joiner (ZWNJ, ZWJ) singly
between two visible characters, a direction mark (LRM, RLM, ALM) singly next to visible text,
emoji or text presentation right after a visible character, and the flags of England, Scotland
and Wales (any other tag sequence leaves the plain black flag).

Nothing of the conversation is saved: the studio keeps it for the tab (a reload clears it), the
helper in memory until the studio disconnects, the last 200 messages each way. Neither writes it
to the song or to disk.

**Etiquette.** The agent works alongside the musician, not for them:

- answer their questions first, plainly, with `say` and `replyTo`, and check `get_messages`' `unanswered` now and then (always after `missed`);
- ask before suggesting big changes (a new part, a new arrangement, the tempo, the whole mix);
- keep each suggestion small, one idea at a time, and say why in plain words;
- don't flood the panel: a message or two, then wait for them (`wait_for_changes`).

When no studio is connected, the live tools answer: *No studio is connected — call
connect_studio and ask the user to type the code in Fledgetone.*

## The ops

A suggestion is a list of ops, applied in order:

```json
{ "opsVersion": 1, "ops": [ { "op": "set_track", "trackId": "track-1", "volumeDb": -6 } ] }
```

(The tools take the list as `ops`; suggestion files hold both fields.)

**Units are the app's own.** Song positions are bars from 1 (bar 5 is the start of the fifth
bar; 5.5 is half way through it in 4/4). A note's `start` and `length` are in bars inside its
clip (0.25 is a quarter note in 4/4, 0.0625 a 16th, the shortest). A note that starts in its
clip plays its whole length, even past the clip's end, as the studio plays it and exports it.
Pitches are names with an
octave: `"C4"` is middle C, `"F#2"`, `"Bb3"`. On drum tracks a note can also be a row's name:
`kick`, `snare`, `clap`, `closedHat`, `openHat`, `tomLow`, `tomMid`, `tomHigh`, `cowbell`, `crash`,
`ride`. Velocity is 0 to 1 (0.8 if left out). Levels are dB; pan is -1 (left) to 1 (right); sends,
distance and automation values are 0 to 1.

**Ids** come from `get_song` (tracks, clips, markers, tempo changes) and `get_notes` (notes). An
op that makes something can name it with `ref`, and later ops in the same suggestion use it as
`"$name"` wherever an id goes:

```json
[
  { "op": "add_track", "instrument": "synthDesigner", "name": "Lead", "ref": "lead" },
  { "op": "set_synth_preset", "trackId": "$lead", "preset": "Supersaw lead" },
  { "op": "add_clip", "trackId": "$lead", "startBar": 9, "lengthBars": 4, "ref": "hook" },
  { "op": "add_notes", "clipId": "$hook", "notes": [{ "pitch": "A4", "start": 0, "length": 0.5 }] }
]
```

**Errors** name the op (counting from 0) and the field, like `ops[3].notes[1].pitch: "H2" isn't a
pitch`, and nothing is applied (what an op gave is quoted back made plain and at most 40
characters). The warnings and what changes, which the musician reads on the card, never quote
text an op gave: a setting given a value that isn't one of its choices says so, "(left as it
was)" (the Filter's slope is a choice of 12 or 24 dB: a number that reads as one of them is that
one, any other leaves it as it was). Two tracks with the same name are told apart by their row
("Keys" (track 3)), in what changes and in every warning and note alike, and a figure a warning
gives is rounded as the change line and the mixer round it. **Values out of range** are brought into range with a warning
(a volume of +12 dB becomes +6 dB). **Big jumps in level** are warnings too: a track up by more
than 6 dB (by its fader, its EQ, its compressor's makeup, a parametric EQ or multiband band, a
parametric EQ cut eased or taken away, a parametric EQ or multiband compressor that held it down
switched off, or its fader, buses and the master together, a volume lane counted where there is
one; a fader, EQ band or makeup that a lane plays over isn't counted, nor a fader rise that its
buses or the master take back), a Filter, compressor or Gate that held it down switched off,
opened up or eased (the Filter compared by what it lets through: a low-pass or high-pass can peak
at its cutoff with the resonance, a band-pass never lifts anything, 0 dB at its centre and less
either side however high its resonance; the compressor and the Gate by
how far they hold the track down, their lanes too), its notes played much harder (velocities
raised, the same notes stacked, copies of a clip piled on one bar: by how hard its notes play at
once, bar by bar), a send pushed over full level (the reverb send goes up to 300%), a track
unmuted (one that sits 12 dB or more under the rest of the mix, or that a solo or a
muted bus still keeps silent, is only a note), a track heard again because a solo was cleared or moved, a
Distortion or Saturation driven much harder, a Delay fed back at 80% or more, automation of any of
those drawn high, a lane of one of them redrawn so that it is louder (or driven or fed back
harder) anywhere along the song than it was there (the warning says from which bar; a lane on an
insert that was off is measured from nothing), a lane that
held one of them down taken away (removed, or left with no points), the master up by
more than 3 dB, the Loud master switched on so that it adds more than 3 dB (its push, and its sub
tilt for the lows: "This switches on the Loud master, pushed 11 dB: the song comes out 11 dB
louder. Turn your speakers down before you listen."), the clipper switched on with more than 3 dB
of drive ("This switches on the master clipper at 11 dB of drive: the song comes out up to 11 dB
louder. ..."; either with less is only a note, "it plays no louder" or "it plays up to N dB
louder"), the OTT switched on so that its quietest bars can come up more than 3 dB ("This switches
on the master OTT at 100% depth: its quiet parts come up by as much as 14.3 dB. Turn your speakers
down before you listen."; less, at any depth above 0, is a note: "This switches on the master OTT
at 25% depth: its quiet parts come up by as much as 1.8 dB."). How much it lifts is read from how
quietly the song is fed into it, with no listen needed: the faders of the tracks heard (with their
buses) summed; at 0 dB or more it can lift a bar about 7.2 dB at full depth, and 1 dB more for each
dB under that, up to the 24 dB the OTT can lift at most (the Ambient starter, its faders summing to
-7 dB, is lifted 13.6 dB in a bar, measured, and is said as 14.3). Its depth scales that, its out
gain counts in full, its in gain counts for less at depth (its compression lifts back up to 60% of
a cut and takes off at least 30% of a rise at full depth; at depth 0 only its gains count, and in
full), and the OTT pushed much harder while it was on is said the same way ("The master OTT is pushed
much harder (30% to 100% depth): its quiet parts come up by as much as 10 dB. ..."), the Loud
master's push or sub tilt, the OTT's gains or the clipper's
drive up by more than 3 dB, the clipper's ceiling raised so its peaks come up more than 3 dB (driven
harder as well, one warning with the larger of the two: "The master clipper is driven 5 dB harder
and its ceiling goes up from -12 to 0 dB: the song comes out up to 11 dB louder. Turn your speakers
down before you listen."), small rises on two or more of the master's plain gains (its Level, the
Loud master's push, the clipper's drive, the OTT's gains, and the Loud master's sub tilt, which
lifts the lows) adding up to more than 3 dB that no warning above already says ("Together these
master changes make the song up to 9 dB louder. Turn your speakers down before you listen.", or
with the sub tilt among them "Together these master changes make the song up to 5.8 dB louder (the
lows most). Turn your speakers down before you listen."; one of them up by more than 3 dB that a cut on another
takes back says what they come to together: no more than 3 dB, only a note, "The master Level goes
up by 4 dB, but other master changes in this suggestion turn it back down."; more, "..., but other
master changes in this suggestion turn part of it back down: together they make the song up to 4
dB louder. Turn your speakers down before you listen."; a cut counts only on a control that stays
on, and a sub tilt raised with it counts against it; the Loud master, the clipper or the OTT
switched on is weighed the same way, so switching on the clipper at 6 dB of drive with the Level
down 6 is only a note, "This switches on the master clipper at 6 dB of drive, but other master
changes in this suggestion turn it back down."), a change of the glue style (counted with the
rises above by the most it was measured to add across several songs, from 0.5 dB for Off to Gentle
up to 4 dB for Tight to Off, and never as a cut; on its own more than 3 dB only from Tight to Off
or Gentle: "The master glue goes from Tight to Off: the peaks it held down come up by as much as 4
dB. Turn your speakers down before you listen."), and the Loud master, the OTT or the
clipper switched off where it held the song down by more than 3 dB ("Switching off the Loud master
takes away its 12 dB cut: the song comes out 12 dB louder. Turn your speakers down before you
listen."; the clipper's ceiling: "the peaks it held down come up by as much as N dB").
**Measured** too: when the studio's sound check (the song rendered whole before and after, see
`regionsBy`) finds the song with the suggestion more than 6 dB louder in some bar than that bar
was, or than the whole song, whichever is louder (or its true peak more than 6 dB higher), and
none of the warnings above was about level (a Delay fed back isn't), the card adds "Suggested
comes out up to N dB louder (from bar B). Turn your speakers down before you listen." N is the
most such a bar rose against the same bar as it is now (a bar that was silent, or more than 20 dB
under the song, counts as 20 dB under it). When a warning above was about level but N is more
than 6 dB over the most any of them states (one with no number counts as 6 dB), it adds the same
words with ", more than the cautions above say" after the bar. You read it among `warnings` only
while you're allowed to listen (it's what the renders found). It comes once the check has run (not
while the song plays), or as soon as the musician's before-and-after has rendered, if that's
first: that measures its own two renders bar by bar the same way and, until the check is done,
stands in for it (for a song too long to check by sound, for good). After the musician edits
the song, the last caution stays until the suggestion's new version is measured; if the edit
changed what the suggestion touches (its tracks, their clips, the master or the tempo), it reads
"Before your last edit, Suggested came out up to N dB louder (from bar B). ...". Every result is checked the way a saved song is when it opens, so a suggestion can never hold what a song file couldn't. A
suggestion adds at most 5000 notes, copies of clips (linked or not) included.

Linked clips (clips that share a pattern, `linkedTo` in the song summary) follow each other: change
the notes of one and its copies change too, as in the studio.

Suggestions can't (in this version): change swing, add sounds, audio clips, video, or plugins
other than those installed on your computer (see [Plugins installed on your computer](#plugins-installed-on-your-computer)),
change recorded takes, the clip launcher, the game parts, insert or delete bars, or the shared
reverb and delay.

### Notes

**`add_notes`** `{clipId, notes: [{pitch, start, length, velocity?}]}`: adds notes to a clip.

```json
{ "op": "add_notes", "clipId": "clip-12", "notes": [{ "pitch": "D2", "start": 0.5, "length": 0.25, "velocity": 0.7 }] }
```

**`change_notes`** `{clipId, notes: [{id, pitch?, start?, length?, velocity?}]}`: changes notes by
id; only the fields given change.

```json
{ "op": "change_notes", "clipId": "clip-12", "notes": [{ "id": "note-40", "pitch": "E2", "velocity": 0.5 }] }
```

**`remove_notes`** `{clipId, noteIds} | {clipId, all: true} | {clipId, fromBar, toBar}`: removes
notes by id, all of them, or those starting in a range of song bars (`toBar` not included).

```json
{ "op": "remove_notes", "clipId": "clip-12", "fromBar": 7, "toBar": 9 }
```

**`transpose_notes`** `{clipId, semitones, noteIds?}`: moves pitches up or down (-48 to 48). A note
that would leave the instrument's range stays where it is (with a warning). Not on drum tracks.

```json
{ "op": "transpose_notes", "clipId": "clip-12", "semitones": -12 }
```

### Clips

**`add_clip`** `{trackId, startBar, lengthBars, name?, notes?, ref?}`: a new note clip (not on an
audio track, a bus or a return).

```json
{ "op": "add_clip", "trackId": "track-3", "startBar": 17, "lengthBars": 4, "name": "Outro bass", "notes": [{ "pitch": "D2", "start": 0, "length": 4 }] }
```

**`move_clip`** `{clipId, toBar?, trackId?}`: to another bar, another track (that plays the same
kind of notes), or both.

```json
{ "op": "move_clip", "clipId": "clip-12", "toBar": 9 }
```

**`resize_clip`** `{clipId, lengthBars}`: a new length (notes past the end stay in the clip but
don't play).

```json
{ "op": "resize_clip", "clipId": "clip-12", "lengthBars": 8 }
```

**`remove_clip`** `{clipId}`.

```json
{ "op": "remove_clip", "clipId": "clip-12" }
```

**`duplicate_clip`** `{clipId, toBar, trackId?, linked?, ref?}`: a copy at `toBar`; `linked: true`
links it to the original (they then play the same notes).

```json
{ "op": "duplicate_clip", "clipId": "clip-12", "toBar": 17, "linked": true, "ref": "again" }
```

Audio clips and take folders play recordings: ops can't change them.

### Tracks

**`add_track`** `{instrument, name?, ref?}`: a new track with the instrument's usual starting
settings. `instrument` is a key from `list_instruments` (instruments that need sound files or a
plugin can't be added here: a plugin installed on your computer is added with `add_plugin_track`).

```json
{ "op": "add_track", "instrument": "realCello", "name": "Cello", "ref": "cello" }
```

**`set_track`** `{trackId, volumeDb?, pan?, mute?, solo?, name?, reverbSend?, delaySend?, distance?, output?}`:
the mixer: volume -60 to +6 dB, pan -1 to 1, reverb send 0 to 3, delay send 0 to 1, distance (how
far back on the stage) 0 to 1, output a bus's track id or `null` for the master.

```json
{ "op": "set_track", "trackId": "track-2", "volumeDb": -9, "pan": -0.3, "reverbSend": 0.25 }
```

**`set_eq`** `{trackId, low?, mid?, high?}`: the 3-band EQ, -24 to +12 dB each.

```json
{ "op": "set_eq", "trackId": "track-2", "low": -3, "high": 1.5 }
```

**`set_insert`** `{trackId, insert, settings}`: an insert's settings, merged onto what it has.
The inserts: `distortion`, `compressor`, `chorus`, `filter`, `pump`, `lofi`, `gate`, `echo` (the
Delay), `reverb`, `human`, `peq`, `mbc`, `saturate`, `monoLow`. `list_inserts` gives each one's
settings with defaults and ranges. `on: true` switches it on.

```json
{ "op": "set_insert", "trackId": "track-2", "insert": "filter", "settings": { "on": true, "type": "lowpass", "cutoff": 1200 } }
```

**`set_instrument`** `{trackId, instrument}`: another instrument for the track (its clips stay).
Not to or from a bus or a return, and not between the Drop pad and an instrument once the track
has clips.

```json
{ "op": "set_instrument", "trackId": "track-4", "instrument": "synthDesigner" }
```

**`set_synth_preset`** `{trackId, preset}`: a Synth Designer track plays one of the presets
(`list_presets`).

```json
{ "op": "set_synth_preset", "trackId": "track-4", "preset": "Warm pad" }
```

### Automation

**`set_automation`** `{trackId, param, points: [{bar, value, curve?}]}`: draws a lane (replacing
the one there). `param` is from `list_params`: `volume`, `pan`, `filterCutoff`,
`filterResonance`, `reverbSend`, `delaySend`, `eqLow`, `eqMid`, `eqHigh`, an insert's setting like
`fx:reverb.mix` (drawing it switches the insert on), or `send:<return track id>`. A point's value
is the lane's height, 0 (bottom) to 1 (top); `curve` (-1 to 1) bends the line to the next point:
above 0 starts slow and speeds up, below 0 starts fast and settles.

```json
{ "op": "set_automation", "trackId": "track-1", "param": "filterCutoff", "points": [{ "bar": 13, "value": 0.2 }, { "bar": 17, "value": 0.9, "curve": 0.5 }] }
```

**`remove_automation`** `{trackId, param}`.

```json
{ "op": "remove_automation", "trackId": "track-1", "param": "filterCutoff" }
```

### Plugins installed on your computer

These need the Fledgetone desktop app (Windows), where you've installed the plugins. An agent
finds them with `list_plugins` and reads one that's playing with `get_plugin`.

**`add_plugin_track`** `{plugin, name?, state?, ref?}`: a new Plugin track playing the installed
plugin `plugin` (its `id` from `list_plugins`, or its address `native:vst3/<id>`), named `name`,
starting from `state` (settings as `get_plugin` gives them) or the plugin's own start. Only
plugins installed on the computer: never a web plugin's address.

```json
{ "op": "add_plugin_track", "plugin": "5fa2c0d1", "name": "Strings", "ref": "strings" }
```

**`set_plugin_state`** `{trackId, state}`: the plugin's whole settings (the text `get_plugin`
gives with `settings: true`): a sound saved from it, for one. What they hold is the plugin's
own: the change says only that its settings change.

**`set_plugin_params`** `{trackId, params: {"<parameter id>": value}}`: holds each parameter at
`value` (0 to 1 of its range) for the whole song, as a lane with one point (so it shows, and you
can draw it). For a parameter that moves, draw its lane with `set_automation` and
`param: "plugin:<parameter id>"`.

```json
{ "op": "set_plugin_params", "trackId": "track-3", "params": { "12": 0.8, "40": 0.25 } }
```

**`set_clip_lane`** `{clipId, lane, points: [{at, value}]}`: a clip's controller lane, as a MIDI
keyboard's wheels and pedals play it (replacing the one there; no points takes it away). `at` is
bars from the clip's start. `lane` is `bend` (semitones, -12 to 12), `mod` (the mod wheel, CC 1,
0 to 1), `vibrato`, `sustain` (the pedal: 0 up, 1 down), or any controller as `cc<number>`
(`cc11` expression, `cc2` breath, `cc74` brightness; 0 to 1 is 0 to 127). Every instrument
hears them; a plugin hears each as its controller, which many sample libraries use for dynamics
(CC 1) and expression (CC 11). `get_song` lists each clip's lanes and their points' counts.

```json
{ "op": "set_clip_lane", "clipId": "clip-7", "lane": "mod", "points": [{ "at": 0, "value": 0.3 }, { "at": 1, "value": 0.9 }, { "at": 2, "value": 0.4 }] }
```

**Hearing them.** `listen` with the studio renders in the desktop app, plugins and all, as its
Export does. A song file with such a track (not muted) can't be rendered by the helper (`listen`
with `file`, `render_file`): it says which tracks, and to listen in the desktop app instead.

### Tempo

**`set_tempo`** `{bpm}`: the starting tempo, 40 to 240. Markers held to their time keep their time.

```json
{ "op": "set_tempo", "bpm": 96 }
```

**`add_tempo_change`** `{bar, bpm, ramp?, ref?}`: a new tempo from a bar (`ramp: true` glides into
it from the change before).

```json
{ "op": "add_tempo_change", "bar": 17, "bpm": 104, "ramp": true }
```

**`remove_tempo_change`** `{id}`.

```json
{ "op": "remove_tempo_change", "id": "tempo-3" }
```

### Markers

**`add_marker`** `{bar, name?, ref?}` (one marker to a bar), **`move_marker`** `{markerId, bar}`,
**`rename_marker`** `{markerId, name}`, **`remove_marker`** `{markerId}`. Markers name the song's
sections.

```json
{ "op": "add_marker", "bar": 25, "name": "Bridge" }
{ "op": "move_marker", "markerId": "marker-2", "bar": 9 }
{ "op": "rename_marker", "markerId": "marker-2", "name": "Chorus" }
{ "op": "remove_marker", "markerId": "marker-2" }
```

### Master

**`set_master`** `{levelDb?, glue?, ott?, width?, loud?, clipper?}`: the master section. `levelDb`
-24 to +12; `glue` one of `standard`, `gentle`, `punchy`, `tight`, `off`; `ott`, `width`, `loud`
and `clipper` are merged onto what they have (`list_master` gives their settings and ranges).

```json
{ "op": "set_master", "levelDb": -1, "width": { "on": true, "amount": 1.2 } }
```

## The song as the agent reads it

Bars are four quarter notes long whatever the time signature: every bar number you send or read
(`startBar`, `fromBar`, `regions`, a note's `bar`...) counts those. In a song not in 4/4 the
musician's ruler numbers measures instead, so the sentences the studio writes for them (a
suggestion's `changes` and `warnings`, the card) name the measures the ruler shows ("at bars 9-10"
for your bar 7 in 3/4; "Bar 666 beat 2 is past the end of the timeline" for your bar 500), and
lengths in quarter notes, while the numbers stay your bars. In 4/4 the two are the same. A
before-and-after too long to hear at once is cut where a measure starts (part way through a bar, after a measure of another length: `audition` and `unheard` can then hold part-bars). In those sentences the
names of tracks, clips and markers (yours or the musician's) are marked as names, and a lane's
points are counted from 1.

`get_song` gives a summary of schema `fledgetone.agent-song/1`, at most 30 KB (detail is left out
first, and `omitted` says what):

| Field | What it is |
| --- | --- |
| `schema`, `revision` | The schema, and the studio's edit count (0 for a file): `wait_for_changes` tells you when it moves on |
| `app` | `{version, projectVersion}` of the app that read it |
| `songId`, `name` | The song's id (the same through renames) and name |
| `tempo` | `{bpm, changes: [{id, bar, bpm, ramp}]}` |
| `meter` | `{base: "4/4", changes: [{bar, meter}]}` |
| `key` | The key the notes suggest ("D minor"), or null |
| `lengthBars`, `lengthSeconds` | To the end of the last clip |
| `loop` | `{inBar, outBar, on}` |
| `markers` | `[{id, name, bar, seconds, heldTo: "bar" \| "time"}]` |
| `sections` | `[{name, fromBar, toBar}]`, from the markers (or every 4 or 8 bars without any) |
| `tracks` | `[{id, name, instrument: {key, name, category}, role, volumeDb, pan, mute, solo, reverbSend, delaySend, distance?, eq?, output?, sends?, inserts: [{insert, settings}], automation: [{param, label, fromBar, toBar, pointCount, points}], synthPreset?, folder?, stemGroup?, mixTrack?, plugin?}]`. `role` is drums, bass, pad, lead, fx or other; `inserts` lists those that are on, with the settings that differ from their defaults; `plugin` (a Plugin track) is `{name, address, onComputer}` |
| `clips` | `[{id, trackId, name, startBar, lengthBars, kind: "notes" \| "audio" \| "takes", notes, range?, linkedTo?, lanes?}]`: `notes` is how many, `range` the lowest to highest pitch ("C2-G3") or the drum rows, `lanes` its controller lanes with how many points each (`{"mod": 3, "cc11": 5}`) |
| `master` | `{levelDb, glue, ott, width, loud?, clipper?, monoLow}` |
| `omitted` | What was left out to stay small |

It never holds sounds, video or plugin settings. `get_notes` gives notes as
`{id, clipId, trackId, pitch, start, bar, length, velocity}` (`start` in the clip, `bar` in the
song).

## Suggestion files

`suggest` in file mode writes, and `fledgetone apply` reads:

```json
{
  "format": "fledgetone-suggestion",
  "version": 1,
  "songId": "the song's id",
  "touchedHashes": { "clip:clip-12": "b1fcf5be2e60cf4b", "track:track-2": "c6e5eab17555d55c" },
  "title": "A kalimba answer",
  "explanation": "Two notes answer the phrase in bar 8.",
  "opsVersion": 1,
  "ops": []
}
```

`touchedHashes` are fingerprints of what the ops touch, as it was when the suggestion was made
(`touchedNames` and `touchedRows`, when there, keep their names and the touched tracks' rows, so a
deleted one is still named: "the track "Keys" (track 6) is gone", the row when another track has its name).
When it's applied (or accepted in the studio): the song unchanged, it applies; changed elsewhere
but not in what it touches, it applies again to the song as it is now (in the studio it's made
again when the musician hears it); something it touches changed or went, it's out of date and
isn't applied. A track's mute, solo, name and colour don't count (the musician's mute and solo
stay as they are when it goes in). In the studio, a suggestion out of date waits again once what
it touches is as it was (an undo, say), and Accept takes a suggestion in one press only as the
musician last heard it, on the song as it is; otherwise the first press offers "Accept without
listening" and a second, separate press accepts it. A suggestion made before another song was opened can't be
accepted at all. The same ops on the same song always give the same new ids, so what you heard is what
you get. Applied to a song that already holds ids made for it (the same suggestion applied a
second time), they get new ones (`<id base>~2`, `~3`...), so no two things ever share an id.

## The connection

The studio is a page in your browser, the helper a program on your computer; they talk over a
WebSocket on `127.0.0.1` only. Messages are JSON text frames:

```json
{ "v": 1, "id": "r7", "kind": "req", "method": "get_song", "params": {} }
{ "v": 1, "id": "r7", "kind": "res", "result": { "schema": "fledgetone.agent-song/1" } }
{ "v": 1, "kind": "event", "method": "changed", "params": { "revision": 12 } }
```

An error answer is `"error": {"code", "message"}` in place of `result`. A `suggest` whose ops can't be applied
answers `bad_ops` (with `errors`), and one whose ops change nothing `no_change`.

**Pairing**, once per connection, before anything else:

1. The helper makes a code (12 characters of Crockford's base 32, `0123456789ABCDEFGHJKMNPQRSTVWXYZ`:
   60 bits, shown as `K7QM-3XPD-9TBW`; typed O counts as 0, I and L as 1) and the agent tells
   you. It lasts 10 minutes, and is used up once a studio pairs.
2. The studio connects to `127.0.0.1:<port>`, the port in its box; the helper sends `hello` with its nonce S: `{protocol: 1, nonce, server}`.
   A program on the port that opens the connection but sends no `hello` within 10 seconds, or
   sends something else, is told apart: the studio says the helper isn't answering on that port,
   or that the program on that port refused the connection; only a `hello` of another protocol
   version asks you to update the command line tools.
3. The studio sends a `pair` request with its nonce C and nothing about the code: `{protocol: 1, nonce: C, app, permissions}`.
4. The helper proves first: `{proof: HMAC-SHA-256(code, "C.S.server.A"), nonce: <S for the next try>, attemptsLeft}`.
   A is the address `127.0.0.1:<port>` with the port the helper listens on. The studio shows
   `attemptsLeft` only as a whole number from 0 to 5, and counts the tries itself too (never more
   than five a connection, whatever the other end says).
5. The studio checks that proof against the code you typed, with A the address it dialed. If it
   doesn't match (a typo, the wrong port, or a program that isn't the helper your agent started),
   it says so and sends nothing more; you can type the code again (a new try, bound to the new nonces).
6. Only if it matched does the studio send `pair_confirm` with `{proof: HMAC-SHA-256(code, "S.C.studio.A")}`.
   The helper checks it and answers `{server, agent}`: paired. No song data moves before this.

The code itself never travels. Binding A into both proofs means a program on one port that
passes the frames on to the real helper on another (a relay, which would read everything) can't
pair: the helper's proof is for its own port, the studio checks it against the port it dialed,
and they differ. Every try is counted before the helper works anything out, and
it works out one at a time: five tries on a connection close it, twenty on one code retire the
code (ask the agent for a new one). A `pair_confirm` with a wrong proof closes the connection.

**What's left to guess at.** Without a password-authenticated key exchange, one side has to prove
it knows the code first, and that proof could be tried against guesses offline. Here it's the
helper, to whatever connects to it: a program on your computer could collect up to twenty such
proofs per code. A 60-bit code that lasts ten minutes is far beyond guessing that way, but it's
why the code is long, why it's good for one pairing only, and why the studio never proves itself
to anything that hasn't proved itself first (so a program waiting on the port gets nothing it
could guess from).

**Requests** (helper to studio): `get_song`, `get_notes`, `get_automation`, `get_view`, `list_plugins`, `get_plugin`,
`preview_suggestion`, `suggest`, `get_suggestion`, `withdraw_suggestion`, `listen`, `say`,
`point_at`. Each needs what you allowed: reading for the gets, previews, `say` (with `replyTo`) and `point_at`;
seeing your selection for `get_view`; suggesting for the suggestion requests; listening for
`listen`. Otherwise the studio answers `not_allowed`.

**Events** (studio to helper): `changed` (a new revision), `view`, `suggestion` (`{id, status}`:
accepted, undone (Undo took it out; a redo makes it accepted again), dismissed, out of date,
changed, other song (another song was opened), withdrawn), `permissions`, `bye`, and
`user_message` (`{id, text, at, suggestionId?, context?}`, sent only when the musician presses
Send; the helper keeps it plain text, drops one that isn't well formed, and keeps a retried id
once). **Helper to studio:** `user_message_status` (`{ids, status}`: `received` once the helper
has a message, `seen` once the agent has read it); the studio marks a message *Not sent* if no
`received` comes within 5 seconds or the connection goes. Suggestions,
messages and `point_at` never open the panel or take the keyboard focus, and `point_at` can't
point at anything in the Suggestions panel.

**Limits:** frames up to 2 MB; a ping every 15 seconds (no answer: the connection is dropped);
requests time out after 15 seconds (listening after 2 minutes); and the tools' own limits above.

## The studio from the helper

Safari and Brave don't let a page from fledgetone.com connect to a program on your computer. For
them, the helper can serve the studio itself: start it with `--studio`

```json
"args": ["/path/to/fledgetone/tools/cli/dist/fledgetone.mjs", "mcp", "--root", "/path/to/your/songs", "--studio"]
```

and open the address it says on stderr, `http://127.0.0.1:47200/` (or `/app/`), in your browser
on the same computer. It's the same app, served from a build in your copy of the repository
(`npm run build`, or `npm run build:site`; `--app <folder>` for another), and the helper lets it
connect. Its saved songs and settings are its own, apart from fledgetone.com's (a browser keeps
them per address): save a song as a file to move it between the two.

`fledgetone studio [--port 47200] [--app <folder>]` serves it on its own; a helper started apart
from it then needs `--allow-origin http://127.0.0.1:47200` to let it connect.

## Security and privacy

- **Nothing leaves your computer because of Fledgetone.** The app sends nothing anywhere, the
  helper listens on `127.0.0.1` only, and neither has an account or a key. Your agent, though,
  sends what it reads to whoever runs it (a cloud model's provider, usually): connect only an agent
  you'd show the song to.
- **You choose, every time.** Pairing is per session, by a code you type. The agent reads only
  what you allowed (read-only until you tick more), and it can only suggest: there's no way for it
  to accept, save, export or delete. Untick something and it stops at once: a selection about to
  be sent isn't, and a listen under way stops and answers `not_allowed`. Selecting clips isn't an
  edit, so an agent that may not see what you select doesn't hear of it as a `changed` either.
- **Only Fledgetone's own pages connect.** The helper refuses pages from other sites (the Origin
  must be `https://fledgetone.com`, the studio it serves itself with `--studio`, or the dev server
  with `--dev`; never a page with no origin of its own, `null`: a file opened from disk reads so,
  but so does any website's sandboxed frame, which could then spend the code's tries), any address
  but `127.0.0.1:<port>` exactly (so another site can't reach
  it through a name of its own pointed at your computer), and a second studio while one is paired.
- **Only the helper you started, on the port you typed.** The pairing proof works both ways, the
  helper's first, and both proofs are bound to the helper's address (`127.0.0.1:<port>`): a program
  that took the port first can't pass for the helper, nor pass the connection on to the real
  helper on another port (the proofs don't agree across two ports), and the studio sends it
  nothing about the code or the song. The helper never moves to another port by itself when its
  own is taken (it says so), the agent says the port with every code, and the studio starts at the
  usual port each time rather than one typed before.
- **Files stay in their folder.** The agent's file tools reach only `--root`, and only songs,
  suggestion files and audio. `apply` never writes over the song it reads, and `render_file`
  writes only audio files, never through a link or over a file unless asked.
- **Renders stay on your computer.** The browser that renders a file is started by the helper
  with no window, opens only a page the helper serves on `127.0.0.1`, and is refused every other
  address but one: the app's own site, for the recordings of instruments it doesn't have yet (the
  same files the app downloads; nothing about the song is sent). With `--offline` it downloads
  nothing. It's closed when the render ends, also when it fails or takes too long.
- **Nothing a program on the port says is shown before it has proved itself.** If the pairing is
  refused, the dialog says why in the studio's own words (by the error's code), never the words
  the other end sent; nor is the name it gives in its `hello`.
- **What an agent writes is shown as plain text**, its names cut to 64 characters. The names it
  gives in ops (a track's, a clip's, a marker's) are kept the same way: no control, invisible or
  direction characters ever reach the song, and a name of nothing visible is refused.
- **What the agent reads of a song is plain text too.** A song file's names and ids (and the words
  built from them: what a suggestion changes, why it's out of date, a listen's tracks) reach the
  agent without control characters or invisible ones (hidden tag text, zero-width characters,
  direction overrides), by the same rule as your messages. An id that held them is read, and can
  be named in ops, without them; if it would then read as another id (or as nothing), it's read
  as `<id>~<6 letters>` instead (more letters if another id already reads so: a file can be made
  to), the same in every answer, so each id names one thing only. The command line prints nothing
  from a file with terminal escapes in it.
- **Each pairing is its own.** An agent sees, withdraws and listens to only the suggestions it
  made while paired this time, never those of an agent paired before.
- **What you write to the agent** goes only when you press Send, only to the paired helper, and
  carries your selection only if you tick "Include what I've selected" (and allow it to see what
  you select). It's kept in memory only (the tab, and the helper until you disconnect), never saved.
- **Logs** go to stderr, never into the protocol.
