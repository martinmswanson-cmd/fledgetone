import type { ProjectSnapshot } from './project';
import type { Step } from './demoSong';
import { toNotes } from './demoSong';
import { clip, D, master, project, track } from './starterKit';
import { breathe } from './breathe';
import { accompany, drummer, fillBar } from './smartTools';
import { arpNotes } from './chordTools';
import { makeClipArp } from './clipArp';
import { withFeel } from './drumGroove';
import { presetPatch } from './synthPatch';
import { barToSeconds, secondsToBar } from '../audio/tempoMap';
import type { Meter, MeterMap, TempoPoint } from '../audio/tempoMap';
import { barsToDuration, DEFAULT_MASTER_FX, uid } from './timelineTypes';
import type { ArpSettings, Clip, ClipExpression, NoteEvent, PeqBand, Track } from './timelineTypes';

/**
 * The Film & Game starters: a music-box waltz in 3/4 (a felt piano's two hands on their own
 * tracks, strings that swell in, harp arpeggios that ring, a breath at every phrase end) and an
 * artcore piece at 174 BPM (a felt piano intro, harpsichord arpeggios you can still edit and a
 * short-bowed cello over a chopped breakbeat, a solo cello line, a cymbal swell and a tempo dip
 * into the drop, where one big drum lands). Both write their tempo as Breathe would, before the
 * section markers are placed, so the markers sit on their bars at the tempo that plays.
 *
 * Steps are 16th notes, as in every starter: a 3/4 measure is 12 of them (0.75 of a bar). The
 * faders are set for the parts as they play once opened, expressively (asNewSong in starters.ts),
 * which plays the recorded parts' softer notes a few dB quieter.
 */

// ---------- Helpers ----------

/** A length in 16ths as a note duration. */
const len = (sixteenths: number) => barsToDuration(sixteenths / 16);

/** Notes one after another from `at` (16ths): [note or chord or rest (null), length in 16ths]. */
function line(at: number, items: Array<[string | string[] | null, number]>, vel: (i: number, step: number) => number, hold = 1): Step[] {
  const out: Step[] = [];
  let t = at;
  items.forEach(([n, l], i) => {
    if (n) out.push([t, n, vel(i, t), len(l * hold)]);
    t += l;
  });
  return out;
}

const lowCut = (freq: number): PeqBand => ({ on: true, type: 'lowcut', freq, gain: 0, q: Math.SQRT1_2 });
const band = (type: PeqBand['type'], freq: number, gain: number, q = 1): PeqBand => ({ on: true, type, freq, gain, q });
const peq = (...bands: PeqBand[]) => ({ on: true, bands });
/** HUMAN: timing and dynamics `amount` (0 to 1), no pitch drift. */
const human = (amount: number) => ({ on: true, timing: amount, dynamics: amount, pitch: 0 });

/** A clip with controller lanes. */
const withLanes = (c: Clip, expression: ClipExpression): Clip => ({ ...c, expression });
/** The sustain pedal changed at each of `every` bars over `bars` (down a hair after the change, as a pianist pedals). */
const pedal = (bars: number, every: number): ClipExpression => ({
  sustain: Array.from({ length: Math.round(bars / every) }, (_, i) => [{ at: i * every, value: 0 }, { at: i * every + 0.03, value: 1 }]).flat(),
});

/** A clip of ready-made notes (from the app's own tools) at `startBar`, `bars` long. */
const notesClip = (t: Track, name: string, startBar: number, bars: number, notes: NoteEvent[]): Clip => ({
  id: uid('clip'), trackId: t.id, name, startBar, lengthBars: bars, notes, isSelected: false,
});

const newNoteId = () => uid('note');
const newTempoId = () => uid('tempo');

/** The project's master reverb length (the Master tab's spaces). */
const withReverb = (p: ProjectSnapshot, reverbDecay: number): ProjectSnapshot => ({ ...p, masterFx: { ...DEFAULT_MASTER_FX, ...p.masterFx, reverbDecay } });

// ---------- Music Box Waltz ----------

const WALTZ: Meter = { num: 3, den: 4 };
/** 16ths in a 3/4 measure. */
const M = 12;
/** A quarter note (a waltz beat) in 16ths. */
const Q = 4;
/** The song bar where measure `m` (from 1) of the waltz starts. */
const measureBar = (m: number) => 1 + (m - 1) * 0.75;

/**
 * The waltz's harmony, a measure each, in D major: [the bass, the "pah-pah" chord on beats two
 * and three, the strings' voicing].
 */
type WaltzChord = [bass: string, pah: string[], strings: string[]];
const W: Record<string, WaltzChord> = {
  D: ['D2', ['F#3', 'A3', 'D4'], ['D3', 'A3', 'D4', 'F#4']],
  Bm: ['B1', ['F#3', 'B3', 'D4'], ['B2', 'F#3', 'B3', 'D4']],
  G: ['G1', ['G3', 'B3', 'D4'], ['G2', 'D3', 'B3', 'D4']],
  A7: ['A1', ['G3', 'C#4', 'E4'], ['A2', 'E3', 'G3', 'C#4']],
  'F#m': ['F#2', ['F#3', 'A3', 'C#4'], ['A2', 'F#3', 'A3', 'C#4']],
  'D/F#': ['F#2', ['A3', 'D4', 'F#4'], ['F#2', 'D3', 'A3', 'D4']],
  Em: ['E2', ['G3', 'B3', 'E4'], ['E2', 'E3', 'G3', 'B3']],
  'A/C#': ['C#2', ['A3', 'C#4', 'E4'], ['C#3', 'E3', 'A3', 'C#4']],
};
/** The theme's eight measures (A), the middle eight (B), and the coda's four. */
const THEME = ['D', 'Bm', 'G', 'A7', 'D', 'Bm', 'A7', 'D'];
const MIDDLE = ['Bm', 'F#m', 'G', 'D/F#', 'Em', 'A/C#', 'G', 'A7'];
const CODA = ['D', 'Bm', 'A7', 'D'];

/** The theme: a rising first phrase that sighs onto E, then up to the high F# and home. [note, beats] */
const THEME_TUNE: Array<[string | null, number]> = [
  ['F#5', 2], ['A5', 1], ['D6', 2], ['C#6', 1], ['B5', 1], ['A5', 1], ['G5', 1], ['E5', 3],
  ['F#5', 2], ['A5', 1], ['D6', 2], ['F#6', 1], ['E6', 2], ['C#6', 1], ['D6', 3],
];
/** The middle eight's answer, lower and in steps, climbing back to the theme. */
const MIDDLE_TUNE: Array<[string | null, number]> = [
  ['B4', 1], ['C#5', 1], ['D5', 1], ['C#5', 2], ['A4', 1], ['B4', 1], ['D5', 1], ['G5', 1], ['F#5', 3],
  ['G5', 1], ['F#5', 1], ['E5', 1], ['C#5', 2], ['E5', 1], ['G5', 2], ['B5', 1], ['A5', 1], ['G5', 1], ['E5', 1],
];
/** The music box winding up alone: broken chords drifting down into the theme's first note. */
const WIND_UP: Array<[string | null, number]> = [
  ['D6', 1], ['A5', 1], ['F#5', 1], ['B5', 1], ['G5', 1], ['D5', 1], ['A5', 1], ['F#5', 1], ['D5', 1], ['A5', 1], ['G5', 1], ['E5', 1],
];

/** A tune in beats as steps from `at`, louder on each measure's first beat, with a gentle arch over each four measures. */
function waltzTune(at: number, tune: Array<[string | null, number]>, vel: number, hold = 1): Step[] {
  return line(at, tune.map(([n, beats]) => [n, beats * Q]), (_, t) => {
    const rel = t - at;
    const inPhrase = (rel % (4 * M)) / (4 * M);
    const arch = 1 - 0.12 * Math.abs(inPhrase - 0.55) * 2;
    return Math.round(vel * arch * (rel % M === 0 ? 1 : 0.86) * 100) / 100;
  }, hold);
}

/** Oom-pah-pah from measure 0 of the clip: the bass on one, the chord on two and three. */
function oomPahPah(chords: string[], vel: number, octaves = false): Step[] {
  return chords.flatMap((name, m): Step[] => {
    const [bass, pah] = W[name];
    const low: string[] = octaves ? [bass, bass.replace(/\d$/, (o) => String(Number(o) + 1))] : [bass];
    return [
      [m * M, low, vel, len(Q * 0.95)],
      [m * M + Q, pah, vel * 0.62, len(Q * 0.7)],
      [m * M + 2 * Q, pah, vel * 0.55, len(Q * 0.7)],
    ];
  });
}

/** The strings' held chords, a measure each (legato: each a hair into the next), `vel` rising by `rise` over them. */
const heldChords = (chords: string[], vel: number, rise = 0): Step[] =>
  chords.map((name, m): Step => [m * M, W[name][2], Math.round((vel + (rise * m) / Math.max(1, chords.length - 1)) * 100) / 100, len(M + 1)]);

/** Chord notes (one per measure, a measure long) for the app's accompaniments to follow. */
const chordNotes = (chords: string[]): NoteEvent[] =>
  toNotes(chords.map((name, m): Step => [m * M, [W[name][0].replace(/\d$/, '3'), ...W[name][1]], 0.6, len(M)]));

/** A harp's sweep up the D major scale from `from` to `to` (MIDI), landing on the beat at `land` (16ths). */
function harpSweep(from: number, to: number, land: number, sixteenths: number): Step[] {
  const scale = [0, 2, 4, 5, 7, 9, 11];
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const run: number[] = [];
  for (let m = from; m <= to; m++) if (scale.includes(((m - 2) % 12 + 12) % 12)) run.push(m);
  return run.map((m, i): Step => {
    const at = land - sixteenths + (sixteenths * i) / (run.length - 1);
    return [Math.round(at * 48) / 48, `${names[m % 12]}${Math.floor(m / 12) - 1}`, Math.round((0.32 + (0.4 * i) / (run.length - 1)) * 100) / 100, len(i === run.length - 1 ? M : 6)];
  });
}

function musicBoxWaltz(): ProjectSnapshot {
  const bpm = 138;
  const box = track('Music box', 'musicBoxTine', { volume: -3, pan: 0.15, reverbSend: 0.4, delaySend: 0.08, fx: { human: human(0.15) } });
  const right = track('Felt piano', 'realFeltPiano', { volume: 5.5, pan: 0.05, reverbSend: 0.3, pianoMic: 'close', fx: { human: human(0.25) } });
  const left = track('Felt piano LH', 'realFeltPiano', { volume: -2.5, pan: -0.05, reverbSend: 0.3, fx: { human: human(0.25), peq: peq(lowCut(35)) } });
  const strings = track('Strings', 'realStrings', { volume: -14.5, reverbSend: 0.35, fx: { peq: peq(lowCut(70), band('bell', 3000, -2, 0.8)) } });
  // (On the two-loudness concert harp its arpeggios came out 0.7 LU quieter in the mix: its fader is up as much)
  const harp = track('Harp', 'realConcertHarp', { volume: -12.8, pan: -0.3, reverbSend: 0.35, fx: { human: human(0.2) } });
  const celesta = track('Celesta', 'realCelesta', { volume: -7, pan: 0.35, reverbSend: 0.5 });

  // Intro (1-4), Theme (5-12), Middle (13-20), Reprise (21-28), Coda (29-32), in measures
  const measures = 32;
  const songBars = measures * 0.75;
  const theme = waltzTune(0, THEME_TUNE, 0.66);
  const clips: Clip[] = [
    // The music box: wound up alone, the theme, a few echoes in the middle eight, the theme louder, and the coda
    clip(box, 'Wind-up', measureBar(1), 3, waltzTune(0, WIND_UP, 0.56, 1.1)),
    clip(box, 'Theme', measureBar(5), 6, theme),
    clip(box, 'Echoes', measureBar(13), 6, [
      [3 * M + Q, 'A5', 0.42, len(Q)], [3 * M + 2 * Q, 'D6', 0.46, len(Q * 2)],
      [7 * M + Q, 'C#6', 0.44, len(Q)], [7 * M + 2 * Q, 'E6', 0.48, len(Q)],
    ]),
    clip(box, 'Reprise', measureBar(21), 6, waltzTune(0, THEME_TUNE, 0.8)),
    clip(box, 'Coda', measureBar(29), 3, waltzTune(0, THEME_TUNE.slice(8), 0.52, 1.2)),
    // The left hand's oom-pah-pah from the theme on, its bass in octaves for the reprise
    withLanes(clip(left, 'Oom-pah-pah', measureBar(5), 6, oomPahPah(THEME, 0.5)), pedal(6, 0.75)),
    withLanes(clip(left, 'Oom-pah-pah', measureBar(13), 6, oomPahPah(MIDDLE, 0.54)), pedal(6, 0.75)),
    withLanes(clip(left, 'Oom-pah-pah', measureBar(21), 6, oomPahPah(THEME, 0.6, true)), pedal(6, 0.75)),
    withLanes(clip(left, 'Coda', measureBar(29), 3, [
      ...oomPahPah(CODA.slice(0, 3), 0.46),
      [3 * M, ['D2', 'A2', 'D3'], 0.42, len(M)],
    ]), pedal(3, 0.75)),
    // The right hand sings the middle eight, doubles the reprise's tune an octave under (a chord
    // note under it through each measure), and ends on a rolled chord
    withLanes(clip(right, 'Middle eight', measureBar(13), 6, waltzTune(0, MIDDLE_TUNE, 0.8)), pedal(6, 0.75)),
    withLanes(clip(right, 'Reprise', measureBar(21), 6, [
      ...waltzTune(0, THEME_TUNE.map(([n, b]) => [n && n.replace(/\d$/, (o) => String(Number(o) - 1)), b]), 0.5),
      ...['D4', 'B4', 'G4', 'C#4', 'D4', 'B4', 'C#5', 'A4'].map((n, m): Step => [m * M, n, 0.34, len(M - 1)]),
    ]), pedal(6, 0.75)),
    withLanes(clip(right, 'Last chord', measureBar(32), 0.75, [[0, 'F#4', 0.4, len(M)], [0.5, 'A4', 0.38, len(M)], [1, 'D5', 0.42, len(M)]]), pedal(0.75, 0.75)),
    // Strings creep in under the middle eight and open up for the reprise
    clip(strings, 'Middle eight', measureBar(13), 6, heldChords(MIDDLE, 0.4, 0.18)),
    clip(strings, 'Reprise', measureBar(21), 6, heldChords(THEME, 0.62, 0.08)),
    clip(strings, 'Coda', measureBar(29), 3, [[0, W.D[2], 0.42, len(2 * M + 1)], [2 * M, W.A7[2], 0.36, len(M + 1)], [3 * M, ['D3', 'A3', 'F#4'], 0.32, len(M)]]),
    // The harp rolls the chords from the middle eight on, every string left to ring, sweeps up
    // into the reprise, and rolls the last chord
    notesClip(harp, 'Harp arpeggios', measureBar(13), 12, [
      ...accompany(chordNotes([...MIDDLE, ...THEME]), 12, 'harpArp', newNoteId, WALTZ, 3),
      ...toNotes(harpSweep(62, 86, 8 * M, Q)),
    ].sort((a, b) => a.startOffset - b.startOffset)),
    clip(harp, 'Last chord', measureBar(32), 0.75, ['D3', 'A3', 'D4', 'F#4', 'A4', 'D5'].map((n, i): Step => [i * 0.5, n, 0.34 + i * 0.03, len(M - i * 0.5)])),
    // The celesta twinkles over the reprise
    notesClip(celesta, 'Sparkle', measureBar(21), 6, accompany(chordNotes(THEME), 6, 'sparkle', newNoteId, WALTZ, 5)),
  ];
  // The tune breathes: a little slower into every four measures' end, back up over the next first
  // beat (a V), and a ritardando at the very end. Written before the markers, which go by it.
  const meter: MeterMap = { base: WALTZ, points: [] };
  const breath = breathe([], { bpm, points: [] }, meter, { from: 1, to: 1 + songBars, phrase: 4, amount: 0.06, recover: 1, ritardando: true }, newTempoId);
  const tempoPoints = typeof breath === 'string' ? [] : breath;
  return withReverb(project(
    'Music Box Waltz',
    bpm,
    0,
    [1, 1 + songBars],
    [box, right, left, strings, harp, celesta],
    clips,
    [[measureBar(1), 'Music box'], [measureBar(5), 'Waltz'], [measureBar(13), 'Strings'], [measureBar(21), 'Reprise'], [measureBar(29), 'Coda']],
    master({ on: false }, { on: true, amount: 1.25 }),
    { meter: WALTZ, tempoPoints }
  ), 3.2);
}

// ---------- Artcore Breaks ----------

/**
 * The harmony in F# minor, a bar each: the piano's voicing (bass first), the chord the harpsichord
 * rolls, the short cello's 8ths (3+3+2), the sub's root.
 */
type BreakChord = { piano: string[]; arp: string[]; cello: string[]; sub: string };
const B: Record<string, BreakChord> = {
  Dmaj7: { piano: ['D2', 'A2', 'F#3', 'A3', 'C#4'], arp: ['D4', 'F#4', 'A4', 'C#5'], cello: ['D3', 'A3', 'D4', 'D3', 'A3', 'D4', 'C#4', 'A3'], sub: 'D2' },
  E: { piano: ['E2', 'B2', 'G#3', 'B3', 'F#4'], arp: ['E4', 'G#4', 'B4'], cello: ['E3', 'B3', 'E4', 'E3', 'B3', 'E4', 'F#4', 'B3'], sub: 'E2' },
  'C#m7': { piano: ['C#2', 'G#2', 'E3', 'G#3', 'B3'], arp: ['C#4', 'E4', 'G#4', 'B4'], cello: ['C#3', 'G#3', 'C#4', 'C#3', 'G#3', 'C#4', 'B3', 'G#3'], sub: 'C#2' },
  'F#m': { piano: ['F#2', 'C#3', 'F#3', 'A3', 'C#4'], arp: ['F#4', 'A4', 'C#5'], cello: ['F#3', 'C#4', 'F#4', 'F#3', 'C#4', 'F#4', 'E4', 'C#4'], sub: 'F#2' },
  Bm7: { piano: ['B1', 'F#2', 'D3', 'A3', 'D4'], arp: ['B3', 'D4', 'F#4', 'A4'], cello: ['B2', 'F#3', 'B3', 'B2', 'F#3', 'B3', 'A3', 'F#3'], sub: 'B1' },
  'C#7': { piano: ['C#2', 'G#2', 'F3', 'G#3', 'B3'], arp: ['C#4', 'F4', 'G#4', 'B4'], cello: ['C#3', 'G#3', 'C#4', 'C#3', 'G#3', 'C#4', 'B3', 'F3'], sub: 'C#2' },
};
const LOOP_A = ['Dmaj7', 'E', 'C#m7', 'F#m'];
const LOOP_B = ['Bm7', 'E', 'Dmaj7', 'C#7'];
const BREAKDOWN = ['Dmaj7', 'E', 'Bm7', 'C#7'];

/** The hook, in 8ths: down from the major seventh, up through the minor chord, a leap to the high F# and back to the leading note. */
const HOOK: Array<[string | null, number]> = [
  ['C#6', 3], ['B5', 1], ['A5', 2], ['F#5', 2],
  ['G#5', 3], ['A5', 1], ['B5', 4],
  ['E5', 3], ['G#5', 1], ['B5', 2], ['C#6', 2],
  ['A5', 4], ['G#5', 2], ['F#5', 2],
  ['D6', 3], ['C#6', 1], ['B5', 2], ['A5', 2],
  ['G#5', 3], ['A5', 1], ['B5', 2], ['E6', 2],
  ['F#6', 3], ['E6', 1], ['C#6', 2], ['A5', 2],
  ['G#5', 4], ['F5', 2], ['G#5', 2],
];
/** The solo cello's long line: under the hook in the drop, alone over the piano in the breakdown. [note, 8ths] */
const CELLO_DROP: Array<[string | null, number]> = [
  ['A4', 8], ['G#4', 4], ['B4', 4], ['G#4', 8], ['A4', 4], ['C#5', 4],
  ['D5', 8], ['B4', 8], ['A4', 4], ['F#4', 4], ['G#4', 4], ['F4', 4],
];
const CELLO_BREAKDOWN: Array<[string | null, number]> = [['F#4', 6], ['E4', 2], ['G#4', 4], ['B4', 4], ['A4', 6], ['F#4', 2], ['G#4', 4], ['F4', 4]];

/** A tune in 8ths from `at` (16ths), each note a little shorter than its time, louder on the beats. */
const tune8 = (at: number, items: Array<[string | null, number]>, vel: number, hold = 0.92): Step[] =>
  line(at, items.map(([n, e]) => [n, e * 2]), (_, t) => Math.round(vel * ((t - at) % 16 === 0 ? 1 : (t - at) % 4 === 0 ? 0.92 : 0.84) * 100) / 100, hold);

/** The harpsichord's arpeggio over these chords, kept editable (the piano roll's ARP shows its settings). */
function harpsichordArp(t: Track, name: string, startBar: number, chords: string[], vel: number, seed: number): Clip {
  const source = toNotes(chords.map((c, b): Step => [b * 16, B[c].arp, vel, '1m']));
  const settings: ArpSettings = { style: 'upDown', octaves: 2, rateBars: 1 / 16, gate: 0.9, seed };
  const notes = arpNotes(source, undefined, settings, newNoteId);
  return { ...notesClip(t, name, startBar, chords.length, notes), arp: makeClipArp(settings, source, undefined, notes) };
}

/** The short cello's 8ths, accented 3+3+2. */
const celloEighths = (chords: string[], vel: number): Step[] =>
  chords.flatMap((c, b) => B[c].cello.map((n, i): Step => [b * 16 + i * 2, n, Math.round(vel * ([0, 3, 6].includes(i) ? 1 : 0.72) * 100) / 100, '16n.']));

/** The sub's root in 3+3+2 under each bar. */
const subPulse = (chords: string[], vel: number): Step[] =>
  chords.flatMap((c, b): Step[] => [[b * 16, B[c].sub, vel, len(5.5)], [b * 16 + 6, B[c].sub, vel * 0.85, len(5.5)], [b * 16 + 12, B[c].sub, vel * 0.9, len(3.5)]]);

/** The piano's chords, a bar each, rolled a hair from the bass up. */
const pianoBars = (chords: string[], vel: number, hold = 16): Step[] =>
  chords.flatMap((c, b) => B[c].piano.map((n, i): Step => [b * 16 + i * 0.12, n, Math.round(vel * (i ? 0.85 : 1) * 100) / 100, len(hold - i * 0.12)]));

function artcoreBreaks(): ProjectSnapshot {
  const bpm = 174;
  const piano = track('Felt piano', 'realFeltPiano', { volume: 1, reverbSend: 0.3, fx: { human: human(0.2), peq: peq(lowCut(40)) } });
  const drums = { ...track('Break', 'breakbeatKit', { volume: -12, fx: { compressor: { on: true, threshold: -18, ratio: 3, makeup: 2 }, peq: peq(lowCut(40)) } }), stemGroup: 'Percussion' as const };
  const big = { ...track('Big drum', 'realBigDrums', { volume: 3.5, reverbSend: 0.3 }), stemGroup: 'Percussion' as const };
  const harpsichord = track('Harpsichord', 'realHarpsichord', { volume: -9, pan: -0.3, reverbSend: 0.2, delaySend: 0.1, fx: { peq: peq(lowCut(180), band('highshelf', 7000, -3, 0.7)) } });
  const box = { ...track('Music box', 'musicBoxTine', { volume: -3, pan: 0.25, reverbSend: 0.35, delaySend: 0.15 }), stemGroup: 'Climax' as const };
  const short = track('Cello short', 'realSoloCelloShort', { volume: -3, pan: 0.2, reverbSend: 0.15, fx: { human: human(0.2) } });
  const cello = track('Cello', 'realSoloCello', { volume: 0, pan: -0.15, reverbSend: 0.35 });
  const sub = track('Sub', 'subBass', { volume: -4 });
  const pad = { ...track('Pad', 'synthDesigner', { volume: -20, reverbSend: 0.4, synth: presetPatch('Soundtrack pad'), fx: { peq: peq(lowCut(150)) } }), stemGroup: 'Ambient' as const };
  const swell = track('Swell', 'realSwells', { volume: -4.5, reverbSend: 0.3 });
  const sparkle = { ...track('Sparkle', 'realCrotales', { volume: 2, pan: 0.4, reverbSend: 0.5 }), stemGroup: 'Climax' as const };

  // Intro (1-4), Break (5-12), Breakdown (13-16), Drop (17-24), Outro (25-28)
  const song = [...LOOP_A, ...LOOP_A, ...LOOP_B, ...BREAKDOWN, ...LOOP_A, ...LOOP_B, ...LOOP_A];
  const end = 1 + song.length;
  // The tempo breathes into the breakdown and, deepest, into the drop: a V, slowest on the
  // downbeat and back up over its first beat; written before the markers and the swell, which go by it
  const breath = breathe([], { bpm, points: [] }, { base: { num: 4, den: 4 }, points: [] }, { from: 1, to: end, phrase: 4, amount: 0.12, ends: [13, 17], recover: 1, ritardando: false }, newTempoId);
  const tempoPoints: TempoPoint[] = typeof breath === 'string' ? [] : breath;
  const tempo = { bpm, points: tempoPoints };
  // The cymbal swell (D3: loudest 2.1 s in) started so it peaks on the drop
  const swellAt = secondsToBar(barToSeconds(17, tempo) - 2.1, tempo);

  const breakGroove = withFeel(undefined, { id: 'artcoreBreathe', amount: 1 }) ?? undefined;
  const drumClip = (name: string, startBar: number, notes: NoteEvent[]): Clip => ({ ...notesClip(drums, name, startBar, 8, notes), ...(breakGroove ? { groove: breakGroove } : {}) });
  // A snare build in the breakdown's last bar
  const build = fillBar([], 0, 'build', 1, newNoteId, false);

  const clips: Clip[] = [
    // The felt piano: the hook alone over its chords, then the breakdown's chords and the outro's,
    // the last one held (the pad holds the harmony under the break and the drop)
    withLanes(clip(piano, 'Intro', 1, 4, [...pianoBars(LOOP_A, 0.52), ...tune8(0, HOOK.slice(0, 14).map(([n, e]) => [n && n.replace(/\d$/, (o) => String(Number(o) - 1)), e]), 0.6)]), pedal(4, 1)),
    withLanes(clip(piano, 'Breakdown', 13, 4, pianoBars(BREAKDOWN, 0.5)), pedal(4, 1)),
    withLanes(clip(piano, 'Outro', 25, 4, [...pianoBars(LOOP_A.slice(0, 3), 0.44), ...B['F#m'].piano.map((n, i): Step => [48 + i * 0.5, n, 0.42, '1m']), [48 + 3, 'G#4', 0.34, len(13)]]), pedal(4, 1)),
    // The break: chopped and breathing, busier for the drop
    drumClip('Break', 5, drummer('break', 8, 0.55, 4, 7, newNoteId)),
    { ...clip(drums, 'Build', 16, 1, []), notes: build },
    drumClip('Break', 17, drummer('break', 8, 0.85, 4, 11, newNoteId)),
    // One big drum on the drop
    clip(big, 'Drop', 17, 1, [[0, D.kick, 0.95, '1m']]),
    // Harpsichord arpeggios, editable (ARP in the piano roll)
    harpsichordArp(harpsichord, 'Arpeggio', 5, [...LOOP_A, ...LOOP_B], 0.62, 3),
    harpsichordArp(harpsichord, 'Arpeggio', 17, [...LOOP_A, ...LOOP_B], 0.7, 5),
    harpsichordArp(harpsichord, 'Arpeggio', 25, LOOP_A.slice(0, 2), 0.5, 9),
    // The music box: the hook's second half as a hint in the break, all of it in the drop, an echo to close
    clip(box, 'Hint', 9, 4, tune8(0, HOOK.slice(14), 0.58)),
    clip(box, 'Hook', 17, 8, tune8(0, HOOK, 0.78)),
    clip(box, 'Echo', 25, 4, [...tune8(0, HOOK.slice(0, 7), 0.5), [32, 'E5', 0.44, '1m'], [48, 'F#5', 0.46, '1m']]),
    // Cellos: short 8ths driving the break and the drop; the long line in the breakdown and under the hook
    clip(short, 'Ostinato', 5, 8, celloEighths([...LOOP_A, ...LOOP_B], 0.66)),
    clip(short, 'Ostinato', 17, 8, celloEighths([...LOOP_A, ...LOOP_B], 0.74)),
    clip(cello, 'Breakdown', 13, 4, tune8(0, CELLO_BREAKDOWN, 0.6, 1.02)),
    clip(cello, 'Line', 17, 8, tune8(0, CELLO_DROP, 0.66, 1.02)),
    clip(cello, 'Last notes', 25, 4, tune8(0, [['A4', 8], ['G#4', 8], ['E4', 8], ['A3', 8]], 0.48, 1.02)),
    // The sub under the break and the drop
    clip(sub, 'Sub', 5, 8, subPulse([...LOOP_A, ...LOOP_B], 0.7)),
    clip(sub, 'Sub', 17, 8, subPulse([...LOOP_A, ...LOOP_B], 0.75)),
    // The pad holds the chords from the start to the end, two bars each
    clip(pad, 'Pad', 1, song.length, song.flatMap((c, b): Step[] => (b % 2 ? [] : [[b * 16, B[c].arp, 0.5, '2m']]))),
    // The cymbal swell into the drop, and crotales sparkling over it (from the drop's second beat,
    // clear of the crash and the big drum on its downbeat)
    clip(swell, 'Into the drop', Math.floor(swellAt), 17.25 - Math.floor(swellAt), [[(swellAt - Math.floor(swellAt)) * 16, 'D3', 0.8, len((17.25 - swellAt) * 16)]]),
    clip(sparkle, 'Sparkle', 17, 8, [[4, 'A6', 0.5, '2n'], [10, 'C#7', 0.4, '4n'], [32, 'G#6', 0.48, '2n'], [64, 'F#6', 0.5, '2n'], [70, 'A6', 0.4, '4n'], [96, 'C#7', 0.46, '2n'], [112, 'F7', 0.42, '2n']]),
  ];
  return withReverb(project(
    'Artcore Breaks',
    bpm,
    0,
    [1, end],
    [piano, drums, big, harpsichord, box, short, cello, sub, pad, swell, sparkle],
    clips,
    [[1, 'Intro'], [5, 'Break'], [13, 'Breakdown'], [17, 'Drop'], [25, 'Outro']],
    master({ on: true, depth: 0.2 }, { on: true, amount: 1.1 }),
    { tempoPoints }
  ), 2.4);
}

export const FILM_BUILDERS = { musicBoxWaltz, artcoreBreaks };
