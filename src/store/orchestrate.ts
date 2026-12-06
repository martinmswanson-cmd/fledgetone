/**
 * Orchestrate: a piano sketch spread across the sections of an orchestra. The notes are shared out
 * into four voices (bass line, tenor, alto, soprano) by voice-leading, and each section plays a
 * voice (or two), moved by octaves into its range: strings alone, strings with French horn and a
 * low brass line under the bass, or strings with flute, clarinet and bassoon.
 *
 * The voices: notes played at once (splitHands.ts playedTogether) are cut low to high into the four
 * voices where it costs least: each voice moving as little as it can from where it last played, a
 * voice still holding a note less likely to take a new one, chords inside one voice (divisi), wide
 * stretches and crossing a voice that still holds a note costing more, and the piano's left hand
 * (splitHands.ts splitByHands) leaning to the lower two voices, the right hand to the upper two.
 * The top note over everything still sounding is the tune (the soprano's), and the lowest under it
 * all the bass's; a bass note is heard for a bar however short it's played, so an unpedalled left
 * hand rolling up from it goes to the tenor. Every note goes to exactly one voice.
 *
 * Strings sustain: unless the rhythm is kept, a note a voice plays again (a repeated chord) is held
 * on instead of struck again, and a note let go up to a bar before the voice's next one is held
 * into it (legato). The piano's sustain pedal is played as held notes first. Pure, no randomness:
 * the same notes always orchestrate the same way (scripts/orchestrate.test.mjs).
 */
import type { ExprPoint, NoteEvent } from './timelineTypes';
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
  { id: 'stringsBrass', label: 'Strings and brass', hint: 'The strings, with a French horn holding the middle voices and a tuba or trombone under the bass, quieter.' },
  { id: 'stringsWinds', label: 'Strings and woodwinds', hint: 'The strings, with a flute an octave over the top line, and clarinet and bassoon inside.' },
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
  /** Its notes this much as loud as the piano's (absent: 1) */
  velocity?: number;
  /** Its track's level in dB (absent: 0) */
  volume?: number;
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

/** The brass and woodwinds sit this far under the strings (dB), and play this much softer. */
const UNDER_DB = -5;
const UNDER_VELOCITY = 0.8;

/**
 * The low brass under the bass line: a tuba when the line sits low (its middle note under C3),
 * else a trombone.
 */
export function lowBrassFor(bass: readonly Pick<NoteEvent, 'note'>[]): OrchestraPart {
  const ps = bass.map(notePitch).sort((a, b) => a - b);
  const middle = ps.length ? ps[Math.floor(ps.length / 2)] : 36;
  const tuba = middle < 48;
  return { instrument: tuba ? 'realTuba' : 'realTrombone', name: tuba ? 'Tuba' : 'Trombone', voices: ['bass'], velocity: UNDER_VELOCITY, volume: UNDER_DB - 1 };
}

/** The parts of an ensemble, top of the score first (woodwinds, brass, strings), for a sketch whose bass line is `bass`. */
export function partsFor(ensemble: Ensemble, bass: readonly Pick<NoteEvent, 'note'>[] = []): OrchestraPart[] {
  switch (ensemble) {
    case 'strings':
      return [...STRINGS];
    case 'stringsBrass':
      return [{ instrument: 'realHorn', name: 'French Horn', voices: ['tenor', 'alto'], held: true, velocity: UNDER_VELOCITY, volume: UNDER_DB }, lowBrassFor(bass), ...STRINGS];
    case 'stringsWinds':
      return [
        { instrument: 'realFlute', name: 'Flute', voices: ['soprano'], octave: 12, velocity: UNDER_VELOCITY, volume: UNDER_DB + 1 },
        { instrument: 'realClarinet', name: 'Clarinet', voices: ['alto'], velocity: UNDER_VELOCITY, volume: UNDER_DB },
        { instrument: 'realBassoon', name: 'Bassoon', voices: ['tenor'], velocity: UNDER_VELOCITY, volume: UNDER_DB },
        ...STRINGS,
      ];
  }
}

/** What a voice pays for a new note while it still holds one (semitones moved): the free voice is the likelier one. */
const BUSY = 4;
/** What each note past the first costs a voice at one moment (a chord inside a section: divisi). */
const DIVISI = 6;
/** What a note costs in a voice on the other hand's side (the left hand leans to bass and tenor). */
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
  if (!notes.length) return out;
  const pitches = notes.map(notePitch);
  const sorted = [...pitches].sort((a, b) => a - b);
  // Where each voice starts: spread over the notes used, low to high
  const at = [quantile(sorted, 0.05), quantile(sorted, 0.35), quantile(sorted, 0.65), quantile(sorted, 0.95)];
  // The left hand leans to the lower voices, when there are two hands to tell apart
  const hands = splitByHands(notes);
  const leftHand = hands.left.length && hands.right.length ? new Set(hands.left) : null;
  // The notes each voice has played, to know what it still holds
  // (`heard`: until when it's heard, a bass note for a bar at least: see below)
  const sounding: Array<{ pitch: number; end: number; heard: number; voice: number }> = [];
  const voiceOf = new Array<number>(notes.length).fill(0);
  for (const group of playedTogether(notes)) {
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
    const blockCost = (v: number, from: number, to: number): number => {
      if (to <= from) return 0;
      let cost = (to - from - 1) * DIVISI;
      for (let i = from; i < to; i++) {
        const p = ps[i];
        cost += Math.abs(p - at[v]) + (busy[v] ? BUSY : 0);
        if (leftHand && leftHand.has(notes[group[i]]) !== v < 2) cost += OTHER_HAND;
        if (heard.some((h) => (h.voice < v && h.pitch > p) || (h.voice > v && h.pitch < p))) cost += CROSS;
        if (i === k - 1 && topIsTune && v !== 3) cost += OUTER;
        if (i === 0 && lowIsBass && v !== 0) cost += OUTER;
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
  notes.forEach((n, i) => out[VOICES[voiceOf[i]]].push(n));
  return out;
}

/** A note being written: its pitch, span (bars), loudness and the note it came from. */
interface Line {
  pitch: number;
  start: number;
  end: number;
  velocity: number;
  from: NoteEvent;
}

const lineOf = (n: NoteEvent): Line => ({ pitch: notePitch(n), start: n.startOffset, end: n.startOffset + durationToBars(n.duration), velocity: n.velocity, from: n });

/**
 * A voice's notes as strings play them: a note the voice plays again (within a bar of letting it
 * go) is held on, at the louder of the two; a note let go up to a bar before the voice's next one is
 * held into it (legato).
 */
function sustained(notes: readonly NoteEvent[]): Line[] {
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
      if (same && same.end >= n.start - HOLD_GAP - EPS) {
        same.end = Math.max(same.end, n.end);
        same.velocity = Math.max(same.velocity, n.velocity);
        next.set(n.pitch, same);
      } else {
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
    const again = lines.find((l, j) => j > i && l.pitch === lines[i].pitch && l.start > lines[i].start + EPS);
    if (again && again.start < lines[i].end) lines[i].end = again.start;
  }
  return lines;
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
  /** The clip's length in bars (where the pedal lets go at the latest) */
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
  const voices = findVoices(sustainNotes(notes, sustain, clipLength));
  const parts: OrchestratedPart[] = [];
  for (const part of partsFor(ensemble, voices.bass)) {
    const lines = part.voices.flatMap((v) => (keepRhythm && !part.held ? asPlayed(voices[v]) : sustained(voices[v])));
    if (!lines.length) continue;
    const range = INSTRUMENTS[part.instrument].range;
    const up = part.octave ?? 0;
    // The part moved as a whole first (its line keeps its shape), then any notes still outside it
    const shift = up + octaveInto(lines.map((l) => l.pitch + up), range);
    const scale = part.velocity ?? 1;
    const played = lines
      .map((l): NoteEvent => {
        const keep = keepRhythm && !part.held ? { ...(l.from.chance !== undefined ? { chance: l.from.chance } : {}), ...(l.from.cond ? { cond: { ...l.from.cond } } : {}) } : {};
        return {
          id: newId(),
          note: nameOf(foldInto(l.pitch + shift, range)),
          startOffset: l.start,
          duration: barsToDuration(l.end - l.start),
          velocity: Math.min(1, Math.max(0.05, Math.round(l.velocity * scale * 1000) / 1000)),
          ...keep,
        };
      })
      .sort((a, b) => a.startOffset - b.startOffset || notePitch(a) - notePitch(b));
    parts.push({ ...part, notes: played });
  }
  return parts;
}
