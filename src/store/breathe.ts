import { baseBpm, clampBpm, measureAt, measureStart, nearestMeasureStart, sortedPoints, tempoAt } from '../audio/tempoMap';
import type { MeterMap, Tempo, TempoPoint } from '../audio/tempoMap';
import { phrases } from './swell';
import type { NoteEvent } from './timelineTypes';

/**
 * Let the music breathe: the tempo eases back into the end of every phrase and picks up again
 * where the next one starts, as a pianist playing rubato does, written as tempo glides so the
 * live song and every export follow it. The last phrase slows further, a small ritardando, and
 * takes two measures to do it.
 *
 * Phrases are counted in measures from `from` (so 3/4 and changes of meter phrase correctly), or
 * end where the caller says: at section markers, or where the music rests (phraseEndsFromNotes).
 * Each phrase end gets three points: the tempo held where the ease starts, a glide to the slower
 * tempo arriving a 16th before the end, and the old tempo back on the next downbeat. With
 * `recover`, the slowest point is the downbeat itself and the tempo glides back up over the first
 * beat after it, a V rather than a jump.
 *
 * Called with only the four original options it writes exactly what it always did. With any of
 * the others, the points it writes are marked `source: 'breathe'`: breathing again with `replace`
 * takes those out first, and a phrase end with the person's own tempo change in the way is left alone.
 */

export interface BreatheOptions {
  /** Where to start and stop (bars, on measure lines) */
  from: number;
  to: number;
  /** Measures in a phrase (4 or 8) */
  phrase: number;
  /** How much slower at a phrase's end (0.1: 10% slower) */
  amount: number;
  /** Where the phrases end (bars on measure lines), in place of every `phrase` measures; `to` always ends the last */
  ends?: readonly number[];
  /** Beats after each downbeat the tempo takes to glide back up (0, absent: it jumps back on the downbeat) */
  recover?: number;
  /** Measures the tempo takes to ease into a phrase end (absent: 1; the last phrase takes twice as long) */
  easeBars?: number;
  /** The last phrase slows further, a ritardando (absent: yes) */
  ritardando?: boolean;
  /** Take out breathing written before in the stretch first (the person's own tempo changes stay) */
  replace?: boolean;
}

/** What breathing a stretch did: the new tempo points, the phrase ends it eased into, and those it left alone. */
export interface BreatheResult {
  points: TempoPoint[];
  ends: number[];
  /** Phrase ends left alone: a tempo change of the person's own is in the way */
  skipped: number[];
}

/** How the Breathe dialog finds phrase ends. */
export type BreatheEnds = 'measures' | 'markers' | 'rests';

const EPS = 1e-6;
/** A gap between notes at least this long (bars: a quarter note) is a rest the music breathes in. */
export const REST_BARS = 1 / 4;
/** Phrases found from markers or rests are at least this many measures long. */
const MIN_PHRASE_MEASURES = 2;

const isBreath = (p: TempoPoint) => p.source === 'breathe';

/** True when breathing written before is in the stretch from `from` to `to`. */
export const breathesAlready = (points: readonly TempoPoint[], from: number, to: number): boolean => points.some((p) => isBreath(p) && p.bar > from - EPS && p.bar < to + EPS);

/** The tempo points with breathing written in, or why it can't: a glide already in the range. */
export function breathe(points: readonly TempoPoint[], tempo: Tempo, meter: MeterMap, opts: BreatheOptions, newId: () => string): TempoPoint[] | string {
  const out = breatheDetail(points, tempo, meter, opts, newId);
  return typeof out === 'string' ? out : out.points;
}

/** breathe(), saying also which phrase ends it eased into and which it left alone. */
export function breatheDetail(points: readonly TempoPoint[], tempo: Tempo, meter: MeterMap, opts: BreatheOptions, newId: () => string): BreatheResult | string {
  const { from, to, phrase, amount } = opts;
  // The quick menu items pass only the original four: they write exactly what they always wrote
  const legacy = opts.ends === undefined && opts.recover === undefined && opts.easeBars === undefined && opts.ritardando === undefined && opts.replace === undefined;
  if (to - from < EPS) return 'Pick a stretch to breathe over: set the loop around it (I and O).';
  if (legacy && sortedPoints(points).some((p) => p.ramp && p.bar > from + EPS && p.bar < to + EPS)) {
    return 'There is a tempo glide in there already: remove it first (right-click its flag), or pick a stretch without one.';
  }
  if (!legacy && !opts.replace && breathesAlready(points, from, to)) return 'This stretch breathes already: tick Redo breathing to write it again.';

  // The points that stay: all of them, or, redoing, all but the breathing written before
  const kept = legacy ? [...points] : opts.replace ? withoutBreathing(points, from, to) : [...points];
  const base: Tempo = legacy ? tempo : { bpm: baseBpm(tempo), points: kept };
  const mine = legacy ? [] : sortedPoints(kept);

  const ends: number[] = [];
  if (opts.ends) {
    for (const bar of [...opts.ends].sort((a, b) => a - b)) if (bar > from + EPS && bar < to - EPS && (!ends.length || bar - ends[ends.length - 1] > EPS)) ends.push(bar);
  } else {
    const first = measureAt(from + EPS, meter).measure;
    for (let m = first + phrase; ; m += phrase) {
      const bar = measureStart(m, meter);
      if (bar > to + EPS) break;
      ends.push(bar);
    }
  }
  // A last, shorter phrase still ends on `to`
  if (!ends.length || ends[ends.length - 1] < to - EPS) ends.push(to);

  const ease = Math.max(0.25, Math.min(4, opts.easeBars ?? 1));
  const added: TempoPoint[] = [];
  const done: number[] = [];
  const skipped: number[] = [];
  // Where the last phrase's breathing ended: the next one's ease starts no earlier
  let after = from;
  ends.forEach((end, i) => {
    const last = i === ends.length - 1 && ends.length > 1 && opts.ritardando !== false;
    // Where the ease starts: the last measure of the phrase (the last two for the final one)
    const back = easeStart(end, last ? ease * 2 : ease, meter);
    // (Never back past the phrase before: a short last phrase would tangle with its ease)
    const start = Math.max(from, i > 0 ? after : from, back);
    after = end;
    if (end - 1 / 16 - start < EPS) return;
    // The person's own tempo changes: a phrase with one inside, or under a glide, is left alone;
    // one on the downbeat or just after it plays as they wrote it, so the tempo jumps back there
    if (mine.some((p) => p.bar > start + EPS && p.bar < end - EPS) || underGlide(mine, start, end)) {
      skipped.push(end);
      return;
    }
    const onEnd = mine.some((p) => Math.abs(p.bar - end) < EPS);
    const beat = 1 / measureAt(end + EPS, meter).meter.den;
    const wanted = legacy ? 0 : Math.max(0, opts.recover ?? 0) * beat;
    const recover = wanted > EPS && !onEnd && !mine.some((p) => p.bar > end - EPS && p.bar < end + wanted + EPS) && !underGlide(mine, end, end + wanted) ? wanted : 0;
    const held = tempoAt(start, base);
    const slow = held * (1 - (last ? Math.min(0.4, amount * 2) : amount));
    const back2 = tempoAt(end + EPS, base);
    const at = (p: Omit<TempoPoint, 'id'>): TempoPoint => (legacy ? { id: newId(), ...p } : { id: newId(), ...p, source: 'breathe' });
    if (start > 1 + EPS && !added.some((p) => Math.abs(p.bar - start) < EPS) && !mine.some((p) => Math.abs(p.bar - start) < EPS)) added.push(at({ bar: start, bpm: held, ramp: false }));
    if (recover) {
      // The V: slowest on the downbeat, then gliding back up over the first beat
      added.push(at({ bar: end, bpm: slow, ramp: true }));
      added.push(at({ bar: end + recover, bpm: back2, ramp: true }));
      after = end + recover;
    } else {
      added.push(at({ bar: end - 1 / 16, bpm: slow, ramp: true }));
      if (!onEnd) added.push(at({ bar: end, bpm: back2, ramp: false }));
    }
    done.push(end);
  });
  if (!legacy && !added.length) return skipped.length ? 'Your own tempo changes are at every phrase end there: it left them alone.' : 'The phrases there are too short to breathe in.';
  // The new points win where they land on an old one
  const left = kept.filter((p) => !added.some((a) => Math.abs(a.bar - p.bar) < EPS));
  const round = legacy ? (bpm: number) => Math.round(bpm * 100) / 100 : clampBpm;
  return { points: sortedPoints([...left, ...added]).map((p) => ({ ...p, bpm: round(p.bpm) })), ends: done, skipped };
}

/** Where an ease of `measures` (half a measure, one, two...) into `end` starts. */
function easeStart(end: number, measures: number, meter: MeterMap): number {
  let at = end;
  const whole = Math.floor(measures + EPS);
  for (let k = 0; k < whole; k++) at = measureAt(at - EPS, meter).start;
  const part = measures - whole;
  if (part > EPS) {
    const m = measureAt(at - EPS, meter);
    at = m.start + (1 - part) * m.length;
  }
  return at;
}

/** True when one of `points`' glides passes over some of `from` to `to` (a glide runs from the point before it). */
function underGlide(points: readonly TempoPoint[], from: number, to: number): boolean {
  return points.some((p, i) => p.ramp && (i > 0 ? points[i - 1].bar : 1) < to - EPS && p.bar > from + EPS);
}

/**
 * The tempo points without the breathing written before over `from` to `to`: its points in the
 * stretch, and the glide back up just after its last downbeat.
 */
function withoutBreathing(points: readonly TempoPoint[], from: number, to: number): TempoPoint[] {
  const sorted = sortedPoints(points);
  const gone = new Set<TempoPoint>();
  sorted.forEach((p, i) => {
    const prev = sorted[i - 1];
    if (!isBreath(p)) return;
    if (p.bar > from - EPS && p.bar < to + EPS) gone.add(p);
    else if (p.ramp && prev && gone.has(prev) && prev.bar > to - EPS) gone.add(p);
  });
  return points.filter((p) => !gone.has(p));
}

/**
 * Phrase ends from bars (section markers): each on its nearest measure line, between `from` and
 * `to`, in order, at least two measures apart.
 */
export function phraseEndsAt(bars: readonly number[], from: number, to: number, meter: MeterMap): number[] {
  const out: number[] = [];
  let prev = measureAt(from + EPS, meter).measure;
  for (const bar of [...bars].map((b) => nearestMeasureStart(b, meter)).sort((a, b) => a - b)) {
    if (bar < from + EPS || bar > to - EPS) continue;
    const measure = measureAt(bar + EPS, meter).measure;
    if (measure - prev < MIN_PHRASE_MEASURES) continue;
    out.push(bar);
    prev = measure;
  }
  return out;
}

/**
 * Phrase ends where the music rests: after each gap of a quarter note or more between notes
 * (`startOffset` in song bars here, not from a clip's start). The phrase ends on the first measure
 * line from where the rest begins (a 16th's leeway, for a last note held a hair long). When the
 * music starts again before that line, it ends on the line nearest the restart instead (a pickup
 * lands on its downbeat), and a rest in the middle of a measure with no line near it is passed over.
 */
export function phraseEndsFromNotes(notes: readonly Pick<NoteEvent, 'startOffset' | 'duration'>[], from: number, to: number, meter: MeterMap): number[] {
  const spans = phrases(notes);
  const ends: number[] = [];
  for (let i = 1; i < spans.length; i++) {
    const rest = spans[i - 1][1] - 1 / 16;
    const again = spans[i][0];
    if (again - spans[i - 1][1] < REST_BARS - EPS) continue;
    const m = measureAt(rest, meter);
    const line = m.start + m.length;
    if (line < again + EPS) ends.push(line);
    else if (nearestMeasureStart(again, meter) > rest - EPS) ends.push(nearestMeasureStart(again, meter));
  }
  return phraseEndsAt(ends, from, to, meter);
}
