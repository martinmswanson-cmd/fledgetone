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
 * The downbeat on `from` (and a V's glide back up just after it) belongs to the phrase ending
 * there, so the breathing before the stretch stays whole.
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
export const breathesAlready = (points: readonly TempoPoint[], from: number, to: number): boolean => breathingIn(points, from, to).size > 0;

/**
 * The points marked as breathing after a breathe() call: the fresh ones, but not one that took
 * the place of the person's own point on the same bar (that one stays theirs).
 */
export function markBreathing(points: readonly TempoPoint[], before: readonly TempoPoint[], fresh: ReadonlySet<string>): TempoPoint[] {
  const own = before.filter((p) => !isBreath(p)).map((p) => p.bar);
  return points.map((p) => (fresh.has(p.id) && !p.source && !own.some((b) => Math.abs(b - p.bar) < EPS) ? { ...p, source: 'breathe' as const } : p));
}

/** A tempo point after the person edits it by hand: when it changed, breathing becomes their own. */
export function editedByHand(was: TempoPoint, now: TempoPoint): TempoPoint {
  if (!now.source || (now.bar === was.bar && now.bpm === was.bpm && now.ramp === was.ramp)) return now;
  const out = { ...now };
  delete out.source;
  return out;
}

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
  const gone = legacy || !opts.replace ? new Set<TempoPoint>() : breathingIn(points, from, to);
  const kept = points.filter((p) => !gone.has(p));
  // A glide after the stretch that started on breathing taken out starts on `to` instead, where
  // the new breathing ends: from the tempo it started from before
  const sorted = sortedPoints(points);
  const next = sorted.findIndex((p) => p.bar > to + EPS && !gone.has(p));
  const anchor = next > 0 && sorted[next].ramp && gone.has(sorted[next - 1]) ? { bar: to, bpm: sorted[next - 1].bpm, ramp: false } : null;
  const anchored: TempoPoint[] = anchor ? [...kept, { id: '', ...anchor }] : kept;
  const base: Tempo = legacy ? tempo : { bpm: baseBpm(tempo), points: anchored };
  const mine = legacy ? [] : sortedPoints(kept);
  const glides: TempoPoint[] = legacy ? [] : sortedPoints(anchored);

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
  // (the first's starts after the glide back up from a V on `from`, breathing before the stretch)
  const lead = legacy ? -1 : sorted.findIndex((p, i) => p.bar > from + EPS && !gone.has(p) && upFrom(p, sorted[i - 1], from));
  let after = lead > 0 ? sorted[lead].bar : from;
  ends.forEach((end, i) => {
    const last = i === ends.length - 1 && ends.length > 1 && opts.ritardando !== false;
    // Where the ease starts: the last measure of the phrase (the last two for the final one)
    const back = easeStart(end, last ? ease * 2 : ease, meter);
    // (Never back past the phrase before: a short last phrase would tangle with its ease)
    const start = Math.max(from, after, back);
    after = end;
    if (end - 1 / 16 - start < EPS) return;
    // The person's own tempo changes: a phrase with one inside, or under a glide, is left alone;
    // one on the downbeat or just after it plays as they wrote it, so the tempo jumps back there
    if (mine.some((p) => p.bar > start + EPS && p.bar < end - EPS) || underGlide(glides, start, end)) {
      skipped.push(end);
      return;
    }
    const onEnd = mine.some((p) => Math.abs(p.bar - end) < EPS);
    const beat = 1 / measureAt(end + EPS, meter).meter.den;
    const wanted = legacy ? 0 : Math.max(0, opts.recover ?? 0) * beat;
    const recover = wanted > EPS && !onEnd && !mine.some((p) => p.bar > end - EPS && p.bar < end + wanted + EPS) && !underGlide(glides, end, end + wanted) ? wanted : 0;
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
  // (The last phrase left alone: the glide after the stretch still starts on `to`)
  if (anchor && !added.some((p) => Math.abs(p.bar - to) < EPS)) added.push({ id: newId(), ...anchor, source: 'breathe' });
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

/**
 * True when one of the person's own glides in `points` passes over some of `from` to `to` (a glide
 * runs from the point before it). Breathing's glides aren't in the way: breathing can follow on.
 */
function underGlide(points: readonly TempoPoint[], from: number, to: number): boolean {
  return points.some((p, i) => p.ramp && !isBreath(p) && (i > 0 ? points[i - 1].bar : 1) < to - EPS && p.bar > from + EPS);
}

/** True when `p` glides up from the bottom of a V on `at` (`prev`, the point before it): the way back up. */
function upFrom(p: TempoPoint, prev: TempoPoint | undefined, at: number): boolean {
  return !!prev && isBreath(prev) && isBreath(p) && prev.ramp && Math.abs(prev.bar - at) < EPS && p.ramp && p.bpm > prev.bpm;
}

/**
 * The breathing written before that belongs to the stretch from `from` to `to`: its points from
 * `from` to `to`, and the glide back up just after a V on `to`. A phrase's downbeat (the jump back
 * after its glide down, or the bottom of its V and the glide back up after it) belongs to the
 * phrase ending there: on `from` it stays, being the breathing before the stretch. A held point
 * on `to`, where a later phrase starts to ease in, stays too.
 */
function breathingIn(points: readonly TempoPoint[], from: number, to: number): Set<TempoPoint> {
  const sorted = sortedPoints(points);
  const gone = new Set<TempoPoint>();
  // A phrase's downbeat: the bottom of a V, or the jump back just after a glide down
  const downbeat = (p: TempoPoint, prev: TempoPoint | undefined) => p.ramp || (!!prev && isBreath(prev) && prev.ramp);
  sorted.forEach((p, i) => {
    const prev = sorted[i - 1];
    if (!isBreath(p)) return;
    if (Math.abs(p.bar - from) < EPS) {
      if (!downbeat(p, prev)) gone.add(p);
    } else if (Math.abs(p.bar - to) < EPS) {
      if (downbeat(p, prev)) gone.add(p);
    } else if (p.bar > from && p.bar < to) {
      if (!upFrom(p, prev, from)) gone.add(p);
    } else if (p.bar > to && prev && gone.has(prev) && upFrom(p, prev, to)) gone.add(p);
  });
  // (Where one of the person's own glides starts on breathing, that point stays: their glide plays as they heard it)
  sorted.forEach((p, i) => {
    if (i > 0 && p.ramp && !isBreath(p)) gone.delete(sorted[i - 1]);
  });
  return gone;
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
