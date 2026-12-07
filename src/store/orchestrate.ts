/**
 * Orchestrate: a piano sketch spread across the sections of an orchestra. The notes are shared out
 * into four voices (bass line, tenor, alto, soprano) by voice-leading, and each section plays a
 * voice (or two), moved by octaves into its range: strings alone, strings with French horn and a
 * low brass line under the bass, or strings with flute, clarinet and bassoon. The brass and
 * woodwinds' tracks are set to sit a little under the string part each doubles (their recordings
 * are far quieter: see QUIETER), and a part one player plays (a tuba, a flute) plays one note at a time.
 *
 * The voices: notes played at once (splitHands.ts playedTogether) are cut low to high into the four
 * voices where it costs least: each voice moving as little as it can from where it last played, a
 * voice still holding a note less likely to take a new one, chords inside one voice (divisi), wide
 * stretches and crossing a voice that still holds a note costing more, and the piano's left hand
 * (splitHands.ts splitByHands) leaning to the lower two voices, the right hand to the upper two.
 * The top note over everything still sounding is the tune (the soprano's), and the lowest under it
 * all the bass's; a bass note is heard for a bar however short it's played, so an unpedalled left
 * hand rolling up from it goes to the tenor. A single line in one hand (a tune alone) stays in one
 * voice: the soprano, or the bass for a line all in the left hand. Every note goes to exactly one
 * voice. A chord inside one voice (divisi) costs more than a free voice reaching for the note, so
 * every voice plays before one doubles up. Notes that play on different passes (a step condition:
 * 1st of 2, 2nd of 2) are voiced apart, each with the notes that play every pass.
 *
 * Strings sustain: unless the rhythm is kept, a note struck again in a chord (a repeated chord) is
 * held on instead of struck again, and a note let go up to a bar before the voice's next one is
 * held into it (legato); a tune's repeated note, struck alone, is struck again. The piano's sustain
 * pedal is played as held notes first, and only the notes the clip plays count (not those hidden by
 * a trim). Pure, no randomness: the same notes always orchestrate the same way
 * (scripts/orchestrate.test.mjs).
 */
import type { ExprPoint, NoteEvent } from './timelineTypes';
import type { Hands } from './splitHands';
import { barsToDuration, durationToBars, uid } from './timelineTypes';
import { INSTRUMENTS, type InstrumentKey } from '../audio/instrumentCatalog';
import { nameOf } from './noteTools';
import { notePitch, playedTogether, splitByHands } from './splitHands';
import { sustainNotes } from './expression';

/** The four voices, lowest first. */
export type Voice = 'bass' | 'tenor' | 'alto' | 'soprano';
export const VOICES: readonly Voice[] = ['bass', 'tenor', 'alto', 'soprano'];

/** Which sections play the sketch. */
export type Ensemble = 'strings' | 'stringsBrass' | 'stringsWinds';

/** The ensembles offered, with what each one adds (for the dialog). */
export const ENSEMBLES: ReadonlyArray<{ id: Ensemble; label: string; hint: string }> = [
  { id: 'strings', label: 'Strings', hint: 'Double basses on the bass line, cellos and violas inside, violins on top.' },
  { id: 'stringsBrass', label: 'Strings and brass', hint: 'The strings, with French horns holding the middle voices and a tuba or trombone under the bass, a little under the strings.' },
  { id: 'stringsWinds', label: 'Strings and woodwinds', hint: 'The strings, with a flute an octave over the top line, and clarinet and bassoon inside, a little under the strings.' },
];

/** One section's part: the instrument, the voices it plays and how. */
export interface OrchestraPart {
  instrument: InstrumentKey;
  /** The track's name */
  name: string;
  voices: readonly Voice[];
  /** Semitones it plays its voices up (before moving into its range): a flute an octave over the top line */
  octave?: number;
  /** Always held, even when the rhythm is kept (a horn sustaining the middle voices) */
  held?: boolean;
  /**
   * Its notes this much as loud as the piano's (absent: 1). Over 1, only up to a velocity of 0.9:
   * past that the rest of the way to 1 is shared out (see playedVelocity), so the piano's loud notes
   * still differ instead of all reaching full velocity.
   */
  velocity?: number;
  /** Its track's level in dB (absent: 0) */
  volume?: number;
  /**
   * One player to a voice, one note at a time: of notes struck together the lowest (a low brass
   * line, a bassoon) or the top (a part on the upper voices), each let go where the next starts
   */
  solo?: 'low' | 'high';
}

/** A part with its notes. */
export interface OrchestratedPart extends OrchestraPart {
  notes: NoteEvent[];
}

const STRINGS: readonly OrchestraPart[] = [
  { instrument: 'realViolins', name: 'Violins', voices: ['soprano'] },
  { instrument: 'realViolas', name: 'Violas', voices: ['alto'] },
  { instrument: 'realCello', name: 'Cellos', voices: ['tenor'] },
  { instrument: 'realDoubleBass', name: 'Double Basses', voices: ['bass'] },
];

/** The brass and woodwinds sit this far under the string part they double (dB). */
const UNDER_DB = 6;
/** The horn and woodwinds play this much softer than the piano (a darker recording)... */
const UNDER_VELOCITY = 0.8;
/** ...the low brass this much harder: its recordings are the quietest, its fader can't make up the rest. */
const LOW_BRASS_VELOCITY = 1.25;

/**
 * A note's velocity in a part played `scale` times as loud as the piano. A plain multiple up to 0.9;
 * past there (for a part played harder: from 0.72 at 1.25) the rest of the piano's range is spread
 * over 0.9 to 1, so every velocity still gives its own. A multiple alone put every note from 0.8 up
 * at full velocity, and a part's accents and swells by velocity were lost. A sketch's usual
 * velocities (0.5 to 0.72) play as before, so the measured balance (QUIETER) holds.
 */
export function playedVelocity(velocity: number, scale: number): number {
  const v = Math.min(1, Math.max(0, velocity));
  const knee = 0.9 / scale;
  const out = scale <= 1 || v <= knee ? v * scale : 0.9 + ((v - knee) * 0.1) / (1 - knee);
  return Math.min(1, Math.max(0.05, Math.round(out * 1000) / 1000));
}

/**
 * How much quieter each added section's recording plays its part than the string part it doubles
 * does (dB, both tracks at 0 dB, at the velocities above): the mean over five sketches (triads under
 * a tune, a chorale, chords over octaves, an Alberti bass, a low tune), measured with
 * scripts/audio-check/orchestra-levels.js. The horn, tuba and bassoon recordings are far quieter
 * than the strings' (the double basses' the loudest of all), so a fixed few dB under left them
 * unheard. Each part's track is turned up by the difference, less UNDER_DB, as far as a fader goes.
 */
const QUIETER: Partial<Record<InstrumentKey, number>> = {
  realHorn: 10.6,
  realTuba: 12.7,
  realTrombone: 2.9,
  realFlute: 4.8,
  realClarinet: 4.4,
  realBassoon: 9.4,
};
/** The track level (dB) that puts `key` UNDER_DB under the string part it doubles (a fader's +6 dB at most). */
const levelFor = (key: InstrumentKey): number => Math.min(6, Math.round((QUIETER[key] ?? UNDER_DB) - UNDER_DB));

/**
 * The low brass under the bass line: a tuba when the line sits low (its middle note under C3),
 * else a trombone.
 */
export function lowBrassFor(bass: readonly Pick<NoteEvent, 'note'>[]): OrchestraPart {
  const ps = bass.map(notePitch).sort((a, b) => a - b);
  const middle = ps.length ? ps[Math.floor(ps.length / 2)] : 36;
  const tuba = middle < 48;
  const instrument = tuba ? 'realTuba' : 'realTrombone';
  return { instrument, name: tuba ? 'Tuba' : 'Trombone', voices: ['bass'], velocity: LOW_BRASS_VELOCITY, volume: levelFor(instrument), solo: 'low' };
}

/** The parts of an ensemble, top of the score first (woodwinds, brass, strings), for a sketch whose bass line is `bass`. */
export function partsFor(ensemble: Ensemble, bass: readonly Pick<NoteEvent, 'note'>[] = []): OrchestraPart[] {
  switch (ensemble) {
    case 'strings':
      return [...STRINGS];
    case 'stringsBrass':
      // (the horns: one player to each of the two voices)
      return [{ instrument: 'realHorn', name: 'French Horn', voices: ['tenor', 'alto'], held: true, velocity: UNDER_VELOCITY, volume: levelFor('realHorn'), solo: 'high' }, lowBrassFor(bass), ...STRINGS];
    case 'stringsWinds':
      return [
        { instrument: 'realFlute', name: 'Flute', voices: ['soprano'], octave: 12, velocity: UNDER_VELOCITY, volume: levelFor('realFlute'), solo: 'high' },
        { instrument: 'realClarinet', name: 'Clarinet', voices: ['alto'], velocity: UNDER_VELOCITY, volume: levelFor('realClarinet'), solo: 'high' },
        { instrument: 'realBassoon', name: 'Bassoon', voices: ['tenor'], velocity: UNDER_VELOCITY, volume: levelFor('realBassoon'), solo: 'low' },
        ...STRINGS,
      ];
  }
}

/** What a voice pays for a new note while it still holds one (semitones moved): the free voice is the likelier one. */
const BUSY = 4;
/**
 * What each note past the first costs a voice at one moment (a chord inside a section: divisi).
 * More than a free voice reaching for a note pays, so a left-hand triad under a tune fills bass,
 * tenor and alto, not bass and two notes in the tenor with the alto left out.
 */
const DIVISI = 20;
/**
 * What a note costs in a voice on the other hand's side while that voice still holds a note (the
 * left hand leans to bass and tenor); a free voice takes either hand's note.
 */
const OTHER_HAND = 6;
/** What a note costs a voice it would cross: under a note a lower voice still holds, or over a higher one's. */
const CROSS = 8;
/** What the top note sounding costs anywhere but the soprano, and the lowest anywhere but the bass. */
const OUTER = 10;
/** How long a bass note is heard under what follows it (bars), however short it's played. */
const BASS_HEARD = 1;
/** The widest a voice spreads a chord without paying for it (semitones). */
const VOICE_SPAN = 12;
/** A note let go less than this (bars) before its voice plays again is held into it: one note held on (a repeat), or legato. */
const HOLD_GAP = 1;
const EPS = 1e-9;

const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const quantile = (sorted: readonly number[], q: number): number => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];

/**
 * The sketch's four voices (see the file's comment). Every note is in exactly one, unchanged (the
 * same object), in the order it came in.
 */
export function findVoices(notes: readonly NoteEvent[]): Record<Voice, NoteEvent[]> {
  const out: Record<Voice, NoteEvent[]> = { bass: [], tenor: [], alto: [], soprano: [] };
  const voiceOf = voicesOf(notes, splitByHands(notes));
  notes.forEach((n, i) => out[VOICES[voiceOf[i]]].push(n));
  return out;
}

/** Each note's voice (0 bass to 3 soprano), by findVoices' rules, the hands already found. */
function voicesOf(notes: readonly NoteEvent[], hands: Hands): number[] {
  const voiceOf = new Array<number>(notes.length).fill(0);
  if (!notes.length) return voiceOf;
  const pitches = notes.map(notePitch);
  const sorted = [...pitches].sort((a, b) => a - b);
  const groups = playedTogether(notes);
  // The left hand leans to the lower voices, when there are two hands to tell apart
  const leftHand = hands.left.length && hands.right.length ? new Set(hands.left) : null;
  // One hand only: all of it the left hand's (a line low down), or the right's (a tune, chords)
  const lowOnly = !leftHand && hands.left.length > 0;
  // A single line in one hand, one note at a time: one voice, the tune's (a bass line's when low)
  if (!leftHand && groups.every((g) => g.length === 1)) return voiceOf.fill(lowOnly ? 0 : 3);
  // Where each voice starts: spread over the notes used, low to high
  const at = [quantile(sorted, 0.05), quantile(sorted, 0.35), quantile(sorted, 0.65), quantile(sorted, 0.95)];
  // The notes each voice has played, to know what it still holds
  // (`heard`: until when it's heard, a bass note for a bar at least: see below)
  const sounding: Array<{ pitch: number; end: number; heard: number; voice: number }> = [];
  for (const group of groups) {
    const start = notes[group[0]].startOffset;
    const ps = group.map((g) => pitches[g]);
    const k = group.length;
    const holding = sounding.filter((h) => h.end > start + EPS);
    const heard = sounding.filter((h) => h.heard > start + EPS);
    const busy = [0, 1, 2, 3].map((v) => holding.some((h) => h.voice === v));
    // The top note played now, when it's over everything still held, is the tune: the soprano's (a
    // left-hand note only when the right hand is silent); the lowest, under everything, the bass's
    const topIsTune = holding.every((h) => h.pitch <= ps[k - 1]) && (!leftHand || !leftHand.has(notes[group[k - 1]]) || !holding.length);
    // (A single note over a bass note still heard is a left hand rolling up from it, unpedalled: the
    // tenor's; the lowest note of a left-hand chord is a new bass note)
    const chord = (leftHand ? group.filter((g) => leftHand.has(notes[g])).length : k) > 1;
    const lowIsBass = (chord ? holding : heard).every((h) => h.pitch >= ps[0]) && (!leftHand || leftHand.has(notes[group[0]]));
    // (In one hand, a single note with nothing but its own line heard is that line's: the tune's,
    // or the bass line's when low, not pulled between the two)
    const lone = !leftHand && k === 1 && heard.every((h) => h.voice === (lowOnly ? 0 : 3));
    const top = topIsTune && !(lone && lowOnly);
    const low = lowIsBass && !(lone && !lowOnly);
    const blockCost = (v: number, from: number, to: number): number => {
      if (to <= from) return 0;
      let cost = (to - from - 1) * DIVISI;
      for (let i = from; i < to; i++) {
        const p = ps[i];
        cost += Math.abs(p - at[v]) + (busy[v] ? BUSY : 0);
        if (leftHand && busy[v] && leftHand.has(notes[group[i]]) !== v < 2) cost += OTHER_HAND;
        if (heard.some((h) => (h.voice < v && h.pitch > p) || (h.voice > v && h.pitch < p))) cost += CROSS;
        if (i === k - 1 && top && v !== 3) cost += OUTER;
        if (i === 0 && low && v !== 0) cost += OUTER;
      }
      const stretch = ps[to - 1] - ps[from] - VOICE_SPAN;
      return stretch > 0 ? cost + 4 * stretch : cost;
    };
    // The cuts between the voices (low to high, a voice may get none): the cheapest; of two as cheap, the first found
    let best = Infinity;
    let cuts = [0, 0, 0, 0, k];
    for (let a = 0; a <= k; a++)
      for (let b = a; b <= k; b++)
        for (let c = b; c <= k; c++) {
          const cost = blockCost(0, 0, a) + blockCost(1, a, b) + blockCost(2, b, c) + blockCost(3, c, k);
          if (cost < best - EPS) {
            best = cost;
            cuts = [0, a, b, c, k];
          }
        }
    for (let v = 0; v < 4; v++) {
      const from = cuts[v];
      const to = cuts[v + 1];
      if (to <= from) continue;
      for (let i = from; i < to; i++) {
        const n = notes[group[i]];
        voiceOf[group[i]] = v;
        // (A bass note is heard under what follows it for a bar, however short it's played: so a left
        // hand rolling up from it unpedalled is the tenor's, over the bass, not the bass line itself)
        const end = n.startOffset + durationToBars(n.duration);
        sounding.push({ pitch: ps[i], end, heard: v === 0 ? Math.max(end, n.startOffset + BASS_HEARD) : end, voice: v });
      }
      // The voice moves most of the way to where it now plays
      at[v] = 0.3 * at[v] + 0.7 * mean(ps.slice(from, to));
    }
    // (only what can still be held matters)
    if (sounding.length > 64) sounding.splice(0, sounding.length, ...sounding.filter((h) => h.heard > start + EPS));
  }
  return voiceOf;
}

/** Which passes a note plays on (its step condition): '' for every pass. */
const passOf = (n: Pick<NoteEvent, 'cond'>): string => (n.cond ? `${n.cond.n}/${n.cond.of}` : '');

/**
 * The notes struck in a chord: with another note of their own hand, or struck again in a chord
 * that was a chord the time before too (the same note in two chords running). A tune's note struck
 * alone isn't.
 */
function inChords(notes: readonly NoteEvent[], hands: Hands): Set<NoteEvent> {
  const left = new Set(hands.left);
  const out = new Set<NoteEvent>();
  let before = new Set<number>();
  for (const group of playedTogether(notes)) {
    for (const side of [group.filter((g) => left.has(notes[g])), group.filter((g) => !left.has(notes[g]))]) if (side.length > 1) for (const g of side) out.add(notes[g]);
    if (group.length > 1 && before.size > 1) for (const g of group) if (before.has(notePitch(notes[g]))) out.add(notes[g]);
    before = new Set(group.map((g) => notePitch(notes[g])));
  }
  return out;
}

/** One layer's notes (see layersOf): their voices, and which were struck in a chord. */
interface Layer {
  voices: Record<Voice, NoteEvent[]>;
  chords: Set<NoteEvent>;
}

/**
 * The sketch in layers: the notes played every pass, then those of each step condition (1st of 2,
 * 2nd of 2...), each voiced (as findVoices does) with the every-pass notes it sounds with. Notes
 * that never sound together are never one chord.
 */
function layersOf(notes: readonly NoteEvent[]): Layer[] {
  const passes = ['', ...new Set(notes.filter((n) => n.cond).map(passOf))];
  const layers: Layer[] = [];
  for (const pass of passes) {
    const all = notes.filter((n) => !n.cond || passOf(n) === pass);
    if (!all.some((n) => passOf(n) === pass)) continue;
    const hands = splitByHands(all);
    const voiceOf = voicesOf(all, hands);
    const chords = inChords(all, hands);
    const layer: Layer = { voices: { bass: [], tenor: [], alto: [], soprano: [] }, chords: new Set() };
    all.forEach((n, i) => {
      if (passOf(n) !== pass) return;
      layer.voices[VOICES[voiceOf[i]]].push(n);
      if (chords.has(n)) layer.chords.add(n);
    });
    layers.push(layer);
  }
  return layers;
}

/** A note being written: its pitch, span (bars), loudness and the note it came from. */
interface Line {
  pitch: number;
  start: number;
  end: number;
  /** Where the latest note held in it ends as written (before any legato) */
  own: number;
  velocity: number;
  from: NoteEvent;
}

const lineOf = (n: NoteEvent): Line => {
  const end = n.startOffset + durationToBars(n.duration);
  return { pitch: notePitch(n), start: n.startOffset, end, own: end, velocity: n.velocity, from: n };
};

/** Two notes that play on the same passes, as often (step condition and chance). */
const samePasses = (a: Line, b: Line): boolean => passOf(a.from) === passOf(b.from) && a.from.chance === b.from.chance;

/**
 * A voice's notes as strings play them: a note struck again in a chord (one of `chords`; absent:
 * any note struck again), within a bar of letting it go, is held on, at the louder of the two; a
 * note let go up to a bar before the voice's next one is held into it (legato). A note struck again
 * alone (a tune's repeated note) is struck again, the one before let go where it starts.
 */
function sustained(notes: readonly NoteEvent[], chords?: ReadonlySet<NoteEvent>): Line[] {
  const out: Line[] = [];
  // The notes the voice played last time, and each pitch's latest note
  let open = new Map<number, Line>();
  const latest = new Map<number, Line>();
  for (const group of playedTogether(notes)) {
    const start = notes[group[0]].startOffset;
    const next = new Map<number, Line>();
    for (const i of group) {
      const n = lineOf(notes[i]);
      // Held on: played last time and let go a little before, or still sounding now
      const last = latest.get(n.pitch);
      const same = next.get(n.pitch) ?? open.get(n.pitch) ?? (last && last.end >= n.start - EPS ? last : undefined);
      const tied = same !== undefined && samePasses(same, n) && (same === next.get(n.pitch) || (same.end >= n.start - HOLD_GAP - EPS && (!chords || chords.has(notes[i]))));
      if (tied) {
        same.end = Math.max(same.end, n.end);
        same.own = Math.max(same.own, n.own);
        same.velocity = Math.max(same.velocity, n.velocity);
        next.set(n.pitch, same);
      } else {
        // (the one before let go where it's struck again, or held into it as legato)
        if (last && samePasses(last, n) && last.start < n.start - EPS && (last.end > n.start || (open.get(n.pitch) === last && n.start - last.end <= HOLD_GAP + EPS))) last.end = n.start;
        out.push(n);
        next.set(n.pitch, n);
        latest.set(n.pitch, n);
      }
    }
    for (const [p, line] of open) if (!next.has(p) && line.end < start && start - line.end <= HOLD_GAP + EPS) line.end = start;
    open = next;
  }
  return out;
}

/** A voice's notes as played, each let go where the voice plays its note again (no note over itself). */
function asPlayed(notes: readonly NoteEvent[]): Line[] {
  const lines = notes.map(lineOf).sort((a, b) => a.start - b.start || a.pitch - b.pitch);
  for (let i = 0; i < lines.length; i++) {
    const again = lines.find((l, j) => j > i && l.pitch === lines[i].pitch && samePasses(l, lines[i]) && l.start > lines[i].start + EPS);
    if (again && again.start < lines[i].end) lines[i].end = again.start;
  }
  return lines;
}

/**
 * A part playing two voices (the horn): never two notes of one pitch at once. Held (`join`), they
 * become one note; else the first is let go where the next starts.
 */
function onePerPitch(lines: readonly Line[], join: boolean): Line[] {
  const out: Line[] = [];
  const latest = new Map<string, Line>();
  for (const l of [...lines].sort((a, b) => a.start - b.start || a.pitch - b.pitch)) {
    const key = `${l.pitch} ${passOf(l.from)} ${l.from.chance ?? ''}`;
    const prev = latest.get(key);
    if (prev && prev.end > l.start + EPS) {
      if (join || prev.start >= l.start - EPS) {
        prev.end = Math.max(prev.end, l.end);
        prev.own = Math.max(prev.own, l.own);
        prev.velocity = Math.max(prev.velocity, l.velocity);
        continue;
      }
      prev.end = l.start;
    }
    out.push(l);
    latest.set(key, l);
  }
  return out;
}

/**
 * A voice's notes for one player (a tuba, a bassoon): of notes struck together only the lowest
 * (`low`) or the top (`high`), and each note let go where the next one starts.
 */
function oneAtATime(lines: readonly Line[], keep: 'low' | 'high'): Line[] {
  const out: Line[] = [];
  for (const l of [...lines].sort((a, b) => a.start - b.start || (keep === 'low' ? a.pitch - b.pitch : b.pitch - a.pitch))) {
    const prev = out[out.length - 1];
    if (prev && l.start <= prev.start + EPS) continue;
    if (prev && prev.end > l.start) prev.end = l.start;
    out.push(l);
  }
  return out;
}

/**
 * Semitones (whole octaves) that move the most of `pitches` into `[lo, hi]`; of moves as good, the
 * smallest (up before down).
 */
export function octaveInto(pitches: readonly number[], [lo, hi]: readonly [number, number]): number {
  let best = 0;
  let fit = -1;
  for (const k of [0, 12, -12, 24, -24, 36, -36]) {
    const n = pitches.filter((p) => p + k >= lo && p + k <= hi).length;
    if (n > fit) {
      best = k;
      fit = n;
    }
  }
  return best;
}

/** A pitch moved by octaves into `[lo, hi]` (as near as it gets, for a range under an octave). */
function foldInto(p: number, [lo, hi]: readonly [number, number]): number {
  while (p > hi && p - 12 >= lo) p -= 12;
  while (p < lo && p + 12 <= hi) p += 12;
  return p;
}

/** Options for orchestrate. */
export interface OrchestrateOptions {
  ensemble: Ensemble;
  /** Play every note as the piano does (no holding repeated chords); the horn still holds */
  keepRhythm?: boolean;
  /** The piano clip's sustain pedal lane: notes it holds are held */
  sustain?: readonly ExprPoint[];
  /** The clip's length in bars: notes hidden by a trim are left out, and nothing is held on past it */
  clipLength?: number;
  /** New note ids */
  newId?: () => string;
}

/**
 * A piano sketch's notes spread across an ensemble's sections: each part's notes, top of the score
 * first, new notes with new ids (the sketch is left as it was). A part with no notes to play (a
 * sketch with no tenor) is left out.
 */
export function orchestrate(notes: readonly NoteEvent[], { ensemble, keepRhythm = false, sustain, clipLength = Infinity, newId = () => uid('note') }: OrchestrateOptions): OrchestratedPart[] {
  // Only the notes the clip plays, as the scheduler plays them (scheduler.ts groupClipNotes): none
  // hidden by a trim, the pedal played as held notes
  const shown = notes.filter((n) => n.startOffset >= -1e-6 && n.startOffset < clipLength - 1e-6);
  const layers = layersOf(sustainNotes(shown, sustain, clipLength));
  const parts: OrchestratedPart[] = [];
  for (const part of partsFor(ensemble, layers.flatMap((l) => l.voices.bass))) {
    const hold = !keepRhythm || !!part.held;
    // (the horn holds every note struck again, the strings a chord struck again)
    const voiced = layers.flatMap((l) =>
      part.voices.flatMap((v) => {
        const lines = hold ? sustained(l.voices[v], part.held ? undefined : l.chords) : asPlayed(l.voices[v]);
        return part.solo ? oneAtATime(lines, part.solo) : lines;
      })
    );
    const lines = part.voices.length > 1 ? onePerPitch(voiced, hold) : voiced;
    if (!lines.length) continue;
    const range = INSTRUMENTS[part.instrument].range;
    const up = part.octave ?? 0;
    // The part moved as a whole first (its line keeps its shape), then any notes still outside it
    const shift = up + octaveInto(lines.map((l) => l.pitch + up), range);
    const scale = part.velocity ?? 1;
    const played = lines
      .map((l): NoteEvent => {
        // (when it plays: a held note only ever holds notes that play on the same passes, as often)
        const keep = { ...(l.from.chance !== undefined ? { chance: l.from.chance } : {}), ...(l.from.cond ? { cond: { ...l.from.cond } } : {}) };
        // (held no further than the clip's end, unless the piano's own note rings past it)
        const end = Math.min(l.end, Math.max(clipLength, l.own));
        return {
          id: newId(),
          note: nameOf(foldInto(l.pitch + shift, range)),
          startOffset: l.start,
          duration: barsToDuration(end - l.start),
          velocity: playedVelocity(l.velocity, scale),
          ...keep,
        };
      })
      .sort((a, b) => a.startOffset - b.startOffset || notePitch(a) - notePitch(b));
    parts.push({ ...part, notes: played });
  }
  return parts;
}
