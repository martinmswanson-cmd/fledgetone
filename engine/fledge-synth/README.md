# Fledge Synth

Fledgetone's own synthesizer, written in Rust. The same engine builds to WebAssembly for the
browser (the studio loads `public/fledgetone-plugins/fledge.wasm` through its plugin host) and
as a Rust library for a future desktop app.

- Two wavetable oscillators (tables generated from formulas, band-limited per octave and kept at
  32 samples a period of their top harmonic, so the linear reads stay over 70 dB clean; each
  octave level is made the first time a note reads it, so a table's first use costs a few ms and
  only the levels played take memory; or a user
  table made from a sound: `fledge_table_buffer` / `fledge_table_set`, see
  src/audio/plugins/userTable.ts), each with up to 16 unison voices, detune, blend and stereo width; FM from B to A, a sine sub and noise
- Filters: 12 and 24 dB low-pass, ladder, band-pass, high-pass, notch, comb (+/−) and formant
- Amp, filter, mod and pitch envelopes (the pitch one exponential or straight, for dives into
  each note); glide always or between joined notes only, at a constant time or rate, curved or
  straight
- Four LFOs: Free (one for every note, its phase read from the song position), Retrig, Envelope
  (one cycle, then it holds) and Sustain env (holds at a point while the key is down); delay,
  rise, smooth, key tracking, and when a mono note restarts them; synced to the song in straight,
  dotted and triplet values
- Per-note sources: note random (0..1 and −1..1), chaos (stepped random at a synced rate),
  velocity, note, release velocity, note pressure. Random values are seeded from the song
  position (within "Random repeat", 1 bar at first) and the note's place in a chord struck at
  once, not its pitch, so the live playback, an export and every re-export match, and a riff
  that comes round (on the same notes or the next chord's) plays each step the same way
- Mono restart: a mono or legato note that doesn't join the last starts afresh (oscillator
  phases, filters, LFOs), the last one fading out on a spare voice over 3 ms, so a repeating riff
  repeats exactly (older saved sounds run on, as they did)
- A 16-slot matrix, each slot with a curve (linear, exponential, logarithmic, S) and an optional
  "via" source scaling its amount
- Drive in three places: before the filters, after them (with a cabinet-style tone) and on the
  mids and highs after the voices (the lows stay clean); soft, warm, hard clip, fold, asymmetric,
  tube (antialiased), bitcrush and downsample, each levelled so it adds grit, not volume; the
  shapes run at twice the sample rate (polyphase half-band filters up and down, the
  antialiasing's droop made up), so they neither fold back nor dull the top, and a part mix
  doesn't comb
- The sub is mixed in clean and mono after the drive, the OTT and the effects (older saved sounds
  keep it with the voices, as they had it)
- Multiband upward/downward compression (OTT), effects, width, mono below a set frequency (180 Hz
  in new sounds, 120 Hz in older ones: after the unison, chorus and width) and a
  safety clipper that never lets a note pass −1 dB
- Even keyboard: the table's octave levels fade into each other (no step in brightness where
  one takes over), a note's random start follows its step, not its pitch, and the chorus leaves
  the lows alone; the unison's detune narrows above middle C ("Detune key tracking"). Older
  saved sounds keep the stepped tables, pitch seeds and cents they had
- Built-in presets for bass music, leads, chords and pads, their filters following the note so
  each keeps its tone from its lowest notes to its highest
- "Polyphony": 8, 12 or 16 notes at once in Poly (16 in new sounds, the pads, bells and long
  plucks; 8 in the other presets and in sounds saved before it, which take voices from their
  oldest notes exactly as they did). A voice with no note is skipped: 16 notes of the heaviest
  pad take about a fifth of a block's time in the browser, 8 about a tenth (`cargo run --release
  --example voices` times it natively)

Saved sounds keep their sound: parameters are only ever added at the end, and a sound saved
with fewer of them loads with the new ones set as it sounded then (`bb_legacy`).
When the host switches the whole sound (a preset, settings put back by an undo) it fades the output
out and back in around the change and calls `bb_settle` at the bottom of it: the output level goes
straight to the new one instead of easing over 10 ms (eased, a preset with a high level gave way
to a loud sound at that level for a moment), and the notes still held and still sounding strike
again as notes of the new sound with their level where it was (past its attack, never above it; a
mono or legato sound keeps the last key's, gliding to it from the first as a chord struck on it
does). A note that had died away (under -60 dB of its peak) stays silent: struck again from
nothing, a chord held until it died came back out of silence. Carried on as they were, a held
chord came in up to 6 dB over anything the new sound plays: three notes on a one-voice preset,
or a full sustain under a preset whose pitch drop had run out. Unison voices a
note doesn't play yet start at points of their own, and the OTT follows the sound while it's off,
so neither comes in as a burst when a preset or a lane turns it on mid-note
(`src/synth_switch_tests.rs`).
`tests/legacy_sound.rs` renders every older preset and an older saved sound and compares them
with numbers taken from the engine before the change. `cargo run --release --example movement`
measures how the presets' timbre moves on a riff of 16ths (src/analysis.rs), and how alike a riff
that repeats each bar is a bar apart; `cargo run --release --example bands` measures each preset's
band balance (presence and air, the low end's width, the sharpest narrow peak); `cargo run
--release --example range` plays every preset chromatically over its range and measures each
note's tone in harmonics, loudness, sub and width, and the largest jump between neighbours.
`tests/legacy_sound.rs` also holds every preset and a fresh synth as saved before the
keyboard-range work (`tests/data/range_sound.bin`), and as saved before "Polyphony", playing
more notes at once than eight voices hold (`tests/data/voices_sound.bin`).
A change meant to make every sound better, older ones too (the finer wavetables; each voice's
levels, pan, sub, noise and filter coefficients ramping a sample at a time instead of stepping
every 16 samples; the drives at twice the rate; the chorus and flanger read through a Hermite
curve; the low mids of the driven basses eased), takes the files' numbers again: `cargo test --release --test legacy_sound -- --ignored
rewrite_after_a_sound_change`.

## Build

```sh
./build.sh                                  # release WebAssembly into public/fledgetone-plugins/
node ../../scripts/plugins/catalog.mjs      # refresh the plugin catalog
cargo test --release -- --include-ignored   # engine tests
```

The filters, shapers, envelopes, delay line, OTT and the wavetable machinery are in
[`../fledge-dsp`](../fledge-dsp), shared with Fledgetone's other Rust plugins. The synth is a
`Plugin` ([`../fledge-plugin`](../fledge-plugin)), and [`../fledge-wasm`](../fledge-wasm) exports
it as the `bb_*` interface (`fledge_wasm::export!(Synth)` in `src/abi.rs`). All four crates are
members of the workspace in `engine/` (one `Cargo.lock`, one `target/`); `../build.sh` builds
every plugin family, `./build.sh` this one.

Needs Rust with the `wasm32-unknown-unknown` target (`rustup target add wasm32-unknown-unknown`).
The module has no imports and exports the `bb_*` plugin interface (see `src/abi.rs`,
`../fledge-wasm` and `scripts/plugins/bbplug.h`). Parameters keep their order: new ones are only ever added at the
end, so saved songs keep their sound.

## Licence

MIT (see `LICENSE` in the `engine` folder). The studio itself is GPL-3.0-or-later.
