/**
 * Glissando: a sweep of quick notes from one note to another, as a harpist's hand runs over the
 * strings, a pianist's thumb down the white keys, or a mallet along a row of bells. The sweep runs
 * between two selected notes, or from the lowest selected note to a chosen top note (up, down, or
 * up and back), through the song's scale (a harp's pedals set to the key), the chord's tones or
 * every white key. Up, and up and back, land on the beat; down falls into the lowest note where it is.
 *
 * Speed is in notes per second, worked out along the tempo map, so a sweep sounds as fast at 70
 * BPM as at 170; or it is fitted to fill a length. The run's notes rise in velocity into the landing and
 * are a touch loose in time, from a seed, so the same choice always writes the same notes.
 * Positions are bars from the clip's start, as in NoteEvent. No React, store or audio here, so
 * Node tests it (scripts/glissando.test.mjs); glissandoActions.ts writes what it gives.
 */
import type { NoteEvent } from './timelineTypes';
import { barsToDuration, durationToBars } from './timelineTypes';
import { chordNotes, midiOf, nameOf, SCALES, type Scale } from './noteTools';
import { barToSeconds, measureAt, meterAt, meterGridLine, secondsToBar, type Meter, type MeterMap, type Tempo } from '../audio/tempoMap';
import { seededRandom } from '../audio/seededNoise';

/** Where the sweep runs: between the first and last selected notes, or from the lowest selected note to a chosen top note. */
export type GlissEnds = 'between' | 'toNote';
/** Which notes it runs over: every step of the song's scale, the chord's tones, or every white key. */
export type GlissNoteSet = 'scale' | 'chord' | 'white';
/** From the lowest note up to the top one, from the top one down, or up to it and back down. */
export type GlissDirection = 'up' | 'down' | 'upDown';
/** A length for a fitted sweep to fill: a beat, two beats, a bar, two bars (as the meter counts them). */
export type GlissFit = 'beat' | 'twoBeats' | 'bar' | 'twoBars';
/** How fast: so many notes a second (whatever the tempo), or spread to fill a length (between two notes: the time between them). */
export type GlissSpeed = { kind: 'rate'; perSecond: number } | { kind: 'fit'; length: GlissFit };

/** What the musician picks in the Glissando dialog. */
export interface GlissSettings {
  ends: GlissEnds;
  /** The top note (MIDI), for `toNote` */
  top: number;
  noteSet: GlissNoteSet;
  /** For `toNote` (between two notes the sweep goes the way they do) */
  direction: GlissDirection;
  speed: GlissSpeed;
  /** How loose the timing is, 0 (exact) to 1 (a little loose: never out of order) */
  loose: number;
}

/** Where the sweep is written and what it plays over: worked out by the store from the song. */
export interface GlissPlace {
  /** The song bar the clip starts at (1 = the song's start) */
  clipStart: number;
  /** The clip's length in bars */
  clipLength: number;
  tempo: Tempo;
  meter: MeterMap;
  /** The song's scale */
  scale: Scale;
  /** The chord's pitch classes (0 = C), for `chord` (chordTones) */
  chord: readonly number[];
  /** The instrument's lowest and highest notes */
  range: readonly [number, number];
  /** Picks the looseness: the same seed gives the same notes */
  seed: number;
}

/** A sweep worked out: the new notes, and what to tell the musician. */
export interface GlissResult {
  /** The notes to add (the selected notes stay as they are) */
  notes: NoteEvent[];
  /** Notes in the sweep, both ends counted */
  count: number;
  /** Where it lands, in bars from the clip's start */
  landing: number;
  /** Its speed as written, notes a second */
  perSecond: number;
  /** Too many notes to play at the asked speed in the time there is (between two notes, or before the clip's start going down): spread over it instead */
  fitted: boolean;
}

/** The speeds offered, notes a second (a harp's sweeps run about 15 to 40). */
export const GLISS_RATES = [10, 15, 20, 30, 40] as const;
/** The slowest and fastest a sweep may go, notes a second (faster than about 80 the notes blur into one smear). */
export const MIN_RATE = 4;
export const MAX_RATE = 80;
/** The most notes one sweep writes. */
export const MAX_GLISS_NOTES = 200;
/** Where the velocity starts, as a share of the landing's, before it rises into it. */
const RISE_FROM = 0.45;

/** The first choice in the dialog. */
export const GLISS_DEFAULTS: Omit<GlissSettings, 'top'> = {
  ends: 'toNote',
  noteSet: 'scale',
  direction: 'up',
  speed: { kind: 'rate', perSecond: 20 },
  loose: 0.3,
};

const pcOf = (m: number) => ((m % 12) + 12) % 12;
const WHITE_KEYS = [0, 2, 4, 5, 7, 9, 11] as const;
const EPS = 1e-6;

/** The pitch classes (0 = C) a sweep may play. */
export function pitchClassesFor(set: GlissNoteSet, scale: Scale, chord: readonly number[]): number[] {
  if (set === 'white') return [...WHITE_KEYS];
  if (set === 'chord' && chord.length) return [...new Set(chord.map(pcOf))].sort((a, b) => a - b);
  return (SCALES[scale.id].steps as readonly number[]).map((s) => pcOf(s + scale.root)).sort((a, b) => a - b);
}

/**
 * The chord to sweep over: the pitch classes of the notes sounding there (`sounding`, MIDI) when
 * they make a chord (three or more different notes); else the triad of the song's scale on
 * `from`, as a harpist with only a melody note to go on would set it.
 */
export function chordTones(sounding: readonly number[], from: number, scale: Scale): number[] {
  const pcs = [...new Set(sounding.filter(Number.isFinite).map(pcOf))];
  if (pcs.length >= 3) return pcs.sort((a, b) => a - b);
  return [...new Set(chordNotes(from, 'diatonic', scale).map(pcOf))].sort((a, b) => a - b);
}

/** The notes strictly between `a` and `b` whose pitch class is in `pcs`, in order from `a` towards `b`. */
function notesBetween(a: number, b: number, pcs: ReadonlySet<number>): number[] {
  const out: number[] = [];
  const step = b > a ? 1 : -1;
  for (let m = a + step; m !== b; m += step) if (pcs.has(pcOf(m))) out.push(m);
  return out;
}

/**
 * The pitches of a sweep from `start` to `landing` (MIDI), both ends included whether or not
 * they're in `pcs`, through every note of `pcs` between; with `via`, up (or down) to it first and
 * back.
 */
export function sweepPath(start: number, landing: number, pcs: readonly number[], via?: number): number[] {
  const set = new Set(pcs.map(pcOf));
  if (via === undefined || via === start) return start === landing ? [start] : [start, ...notesBetween(start, landing, set), landing];
  return [start, ...notesBetween(start, via, set), via, ...notesBetween(via, landing, set), landing];
}

/**
 * The beat a sweep lands on, in bars: a quarter note in 4/4 and 3/4, an eighth in 7/8, a dotted
 * quarter in 6/8, 9/8 and 12/8 (where the beat is three eighths).
 */
export function landingStep(meter: Meter): number {
  if (meter.den === 8 && meter.num > 3 && meter.num % 3 === 0) return 3 / 8;
  return 1 / meter.den;
}

/** A fitted sweep's length in bars, from song bar `at`, as the meter there counts beats and bars. */
export function fitBars(length: GlissFit, at: number, meter: MeterMap): number {
  const beat = landingStep(meterAt(at, meter));
  const bar = measureAt(at, meter).length;
  return length === 'beat' ? beat : length === 'twoBeats' ? 2 * beat : length === 'bar' ? bar : 2 * bar;
}

/** A first top note for a sweep from `low`: `above` semitones up (an octave), kept in the instrument's range. */
export function defaultTop(low: number, range: readonly [number, number], above = 12): number {
  return Math.max(low + 1, Math.min(range[1], low + Math.max(1, above)));
}

const pitched = (notes: readonly NoteEvent[]) => notes.filter((n) => Number.isFinite(midiOf(n.note)));

/** The note a sweep starts from: the earliest selected note between two notes, else the lowest. Null with no pitched note. */
export function sweepStart(selected: readonly NoteEvent[], ends: GlissEnds): NoteEvent | null {
  const notes = pitched(selected);
  if (!notes.length) return null;
  return [...notes].sort((a, b) => (ends === 'between' ? a.startOffset - b.startOffset || midiOf(a.note) - midiOf(b.note) : midiOf(a.note) - midiOf(b.note) || a.startOffset - b.startOffset))[0];
}

/**
 * The sweep for the selected notes: the notes to add, or why there's none (a sentence to show).
 * Between two notes it runs from the earliest selected note to the latest and lands on the latest
 * where it is. To a top note it starts at the lowest selected note: up lands on the top note, up
 * and back on the lowest's pitch, each a new note on the first beat the sweep reaches at its speed
 * (or at the end of the length it fills); down starts on the top note and falls into the lowest
 * note where it is, the run written just before it (squeezed in after the clip's start if need be).
 * Notes sit 1/speed seconds apart, ending just before the landing, so a slow sweep between two
 * far-apart notes starts after the first one rings a while. The velocity rises over the run itself,
 * from where its first note is to the landing.
 */
export function glissando(selected: readonly NoteEvent[], settings: GlissSettings, place: GlissPlace, newId: () => string): GlissResult | string {
  const notes = pitched(selected);
  if (!notes.length) return 'Select a note to sweep from first.';
  const pcs = pitchClassesFor(settings.noteSet, place.scale, place.chord);
  const loose = Math.max(0, Math.min(1, Number.isFinite(settings.loose) ? settings.loose : 0));

  let path: number[];
  let t0: number;
  /** Where it lands (bars from the clip's start); NaN until worked out from the speed */
  let land = NaN;
  let target: number;
  let writeFirst = false;
  let writeLanding = true;
  let landingLength = 1 / 8;

  if (settings.ends === 'between') {
    if (notes.length < 2) return 'Select two notes: the sweep runs from the first to the last.';
    const byTime = [...notes].sort((a, b) => a.startOffset - b.startOffset || midiOf(a.note) - midiOf(b.note));
    const first = byTime[0];
    const last = byTime[byTime.length - 1];
    if (last.startOffset - first.startOffset < EPS) return 'Those notes start together: select two notes one after the other.';
    const a = midiOf(first.note);
    const b = midiOf(last.note);
    if (a === b) return 'Those two notes are the same pitch: select two different notes, or sweep to a top note.';
    path = sweepPath(a, b, pcs);
    t0 = first.startOffset;
    land = last.startOffset;
    target = last.velocity;
    writeLanding = false;
  } else {
    const low = sweepStart(notes, 'toNote')!;
    const lowMidi = midiOf(low.note);
    const top = Math.round(settings.top);
    if (!(top > lowMidi)) return `Pick a top note above ${low.note}.`;
    if (top > place.range[1]) return `${nameOf(top)} is above this instrument's highest note (${nameOf(place.range[1])}).`;
    path = settings.direction === 'down' ? sweepPath(top, lowMidi, pcs) : settings.direction === 'upDown' ? sweepPath(lowMidi, lowMidi, pcs, top) : sweepPath(lowMidi, top, pcs);
    t0 = low.startOffset;
    if (settings.direction === 'down') {
      // Down falls into the selected note where it is: the top note opens the run, the note itself lands it
      writeFirst = true;
      writeLanding = false;
      land = low.startOffset;
      target = low.velocity;
    } else {
      target = Math.min(1, low.velocity + 0.08);
      landingLength = Math.max(1 / 32, durationToBars(low.duration));
    }
  }

  const steps = path.length - 1;
  if (path.length < 3) return settings.ends === 'between' ? 'Nothing to sweep through: none of these notes lie between those two. Pick notes further apart.' : 'Nothing to sweep through: pick a top note further away.';
  if (path.length > MAX_GLISS_NOTES) return `That sweep would be ${path.length} notes: the most is ${MAX_GLISS_NOTES}. Pick notes closer together.`;

  // Seconds along the tempo map, so the speed is the same at any tempo
  const songBar = (offset: number) => place.clipStart + offset;
  const secondsAt = (offset: number) => barToSeconds(songBar(offset), place.tempo);
  const offsetAt = (seconds: number) => secondsToBar(seconds, place.tempo) - place.clipStart;
  const t0s = secondsAt(t0);
  const rate = settings.speed.kind === 'rate' ? Math.max(MIN_RATE, Math.min(MAX_RATE, settings.speed.perSecond)) : NaN;
  let spacing: number;
  let fitted = false;
  if (settings.ends === 'between') {
    const gap = secondsAt(land) - t0s;
    spacing = settings.speed.kind === 'rate' ? 1 / rate : gap / steps;
    if (spacing * steps > gap + 1e-9) {
      spacing = gap / steps;
      fitted = true;
    }
  } else if (writeFirst) {
    // Down: the run ends just before the note, starting a run's length earlier (no earlier than the clip's start)
    const landS = secondsAt(land);
    const room = landS - secondsAt(0);
    if (room < EPS) return `There's no room before ${nameOf(path[steps])} for a sweep down into it: move it later in the clip, or sweep up.`;
    const need = settings.speed.kind === 'rate' ? steps / rate : landS - barToSeconds(songBar(land) - fitBars(settings.speed.length, songBar(land) - EPS, place.meter), place.tempo);
    spacing = Math.min(need, room) / steps;
    fitted = need > room + 1e-9;
  } else {
    // The first beat the sweep reaches: at its speed, or at the end of the length it fills
    const reach = settings.speed.kind === 'rate' ? secondsToBar(t0s + steps / rate, place.tempo) : songBar(t0) + fitBars(settings.speed.length, songBar(t0), place.meter);
    const beat = landingStep(meterAt(reach - EPS, place.meter));
    land = meterGridLine(reach - EPS, beat, place.meter, 'ceil') - place.clipStart;
    spacing = settings.speed.kind === 'rate' ? 1 / rate : (secondsAt(land) - t0s) / steps;
  }
  if (spacing < 1 / MAX_RATE - 1e-9) return `That's ${Math.round(1 / spacing)} notes a second, too fast to hear as notes: ${settings.ends === 'between' ? 'select notes further apart in time, or closer in pitch' : fitted ? 'move the note later in the clip, or pick a top note closer to it' : 'pick a longer length, or a top note closer to the start'}.`;
  if (land > place.clipLength - 1 / 192) return `The sweep would land past the end of the clip: make the clip longer${settings.speed.kind === 'rate' ? ', pick a faster speed' : ', pick a shorter length'} or a top note closer to the start.`;

  // Each note's place, ending one spacing before the landing (the landing itself last; the start
  // note where it is, unless the sweep writes it, as down does)
  const landS = secondsAt(land);
  const at = path.map((_, j) => (j === 0 && !writeFirst ? t0 : j === steps ? land : offsetAt(landS - (steps - j) * spacing)));
  const rnd = seededRandom(place.seed);
  // The velocity rises over the run itself, from its first written note to the landing
  const runStart = writeFirst ? at[0] : at[1];
  const span = land - runStart;
  const velocityAt = (t: number) => target * (RISE_FROM + (1 - RISE_FROM) * Math.pow(Math.max(0, Math.min(1, (t - runStart) / span)), 1.5));
  const clampVel = (v: number) => Math.max(0.05, Math.min(1, Math.round(v * 1000) / 1000));

  // A little loose: each note in the run moved by up to 30% of the room beside it, so none swaps places
  const placed = at.map((t, j) => {
    if (j === 0 || j === steps || !loose) return { t, v: 0 };
    const room = Math.min(t - at[j - 1], at[j + 1] - t);
    return { t: t + (rnd() * 2 - 1) * loose * 0.3 * room, v: (rnd() * 2 - 1) * 0.06 * loose };
  });

  const out: NoteEvent[] = [];
  for (let j = 0; j <= steps; j++) {
    const isLast = j === steps;
    if ((j === 0 && !writeFirst) || (isLast && !writeLanding)) continue;
    const { t, v } = placed[j];
    if (isLast) {
      out.push({ id: newId(), note: nameOf(path[j]), startOffset: t, duration: barsToDuration(Math.min(landingLength, place.clipLength - t)), velocity: clampVel(target) });
      continue;
    }
    // Each note rings into the next two, as a string does, a 1/8 at most
    const next = placed[j + 1].t;
    const length = Math.max(1 / 192, Math.min(1 / 8, 2 * (next - t)));
    out.push({ id: newId(), note: nameOf(path[j]), startOffset: t, duration: barsToDuration(length), velocity: clampVel(velocityAt(t) + v) });
  }
  return { notes: out, count: path.length, landing: land, perSecond: 1 / spacing, fitted };
}

/**
 * Why a sweep can't go on an instrument, or null when it can: one whose notes swell in over a second
 * or more (`swellsIn`: the Bowed Vibraphone, the Swells) would play a sweep of short notes 30 dB or
 * more under the note it lands on, so nothing is written rather than a sweep no one hears.
 */
export function sweepBlocked(def: { name: string; swellsIn?: boolean }): string | null {
  return def.swellsIn ? `Notes on the ${def.name} swell in over a second or more, so a quick sweep on it can't be heard: put the glissando on a struck or plucked instrument (a harp, piano, bells...).` : null;
}
