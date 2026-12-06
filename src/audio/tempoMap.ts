/**
 * The song's tempo map and meter map: tempo changes (a jump, or a glide from the tempo before)
 * and time-signature changes along the timeline.
 *
 * Positions everywhere in the app are "bars" of four quarter notes, 1-based (bar 1 is the start),
 * whatever the meter: a clip at 5.75 sits 19 quarter notes in. The meter decides only how that
 * is counted and drawn (where measure lines fall, what "beat 1" is, what the metronome accents),
 * so changing a time signature never moves a note. The tempo decides how long each quarter note
 * lasts, so it turns positions into seconds and back.
 *
 * A glide changes the tempo linearly in time from the previous point's tempo to its own, which is
 * exactly how the Transport ramps its tempo, so the seconds worked out here are what plays.
 *
 * Pure (no audio imports), so it's unit tested (scripts/tempoMap.test.mjs).
 */

export interface TempoPoint {
  id: string;
  /** Where the new tempo is reached (a jump happens here; a glide ends here). Always after bar 1. */
  bar: number;
  bpm: number;
  /** Glide to this tempo from the previous point (or the song's tempo), instead of jumping. */
  ramp: boolean;
  /** Written by Breathe (breathe.ts), so breathing it again replaces it and leaves the person's own changes alone */
  source?: 'breathe';
}

export interface TempoMap {
  /** The tempo at bar 1. */
  bpm: number;
  points: readonly TempoPoint[];
}

/** A tempo: one for the whole song, or a map. */
export type Tempo = number | TempoMap;

export interface Meter {
  /** Beats per measure */
  num: number;
  /** The beat's note value: 4 is a quarter note, 8 an eighth */
  den: number;
}

export interface MeterPoint extends Meter {
  id: string;
  /** Where the new meter starts: always the start of a measure. */
  bar: number;
}

export interface MeterMap {
  /** The meter from bar 1. */
  base: Meter;
  points: readonly MeterPoint[];
}

export const FOUR_FOUR: Meter = { num: 4, den: 4 };
export const MIN_BPM = 40;
export const MAX_BPM = 240;
const EPS = 1e-9;

export const clampBpm = (bpm: number) => Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(bpm * 100) / 100));

// ---------- tempo ----------

/** A stretch of the timeline at one tempo, or gliding between two. */
interface Segment {
  bar: number;
  /** Seconds from bar 1 to the segment's start */
  seconds: number;
  /** Tempo at the start and at the end (equal unless it glides) */
  from: number;
  to: number;
  /** Where it ends (Infinity for the last) */
  end: number;
  /** Its length in seconds (Infinity for the last) */
  span: number;
}

const compiled = new WeakMap<TempoMap, Segment[]>();

/** Seconds that `beats` quarter notes take, gliding linearly in time from `from` to `to` BPM over `total` beats. */
function rampSeconds(beats: number, from: number, to: number, total: number): number {
  if (Math.abs(to - from) < EPS) return (60 * beats) / from;
  const T = (120 * total) / (from + to);
  const a = (to - from) / (2 * T);
  // beats(τ) = (from·τ + a·τ²) / 60
  return (-from + Math.sqrt(from * from + 4 * a * 60 * beats)) / (2 * a);
}

/** Quarter notes played in the first `tau` seconds of a glide (see rampSeconds). */
function rampBeats(tau: number, from: number, to: number, span: number): number {
  return (from * tau + ((to - from) * tau * tau) / (2 * span)) / 60;
}

/** The points in order, after bar 1, one per position (the last one written wins). */
export function sortedPoints<P extends { bar: number }>(points: readonly P[]): P[] {
  const sorted = [...points].filter((p) => p.bar > 1 + EPS).sort((a, b) => a.bar - b.bar);
  return sorted.filter((p, i) => i === sorted.length - 1 || sorted[i + 1].bar - p.bar > EPS);
}

function segments(map: TempoMap): Segment[] {
  const hit = compiled.get(map);
  if (hit) return hit;
  const points = sortedPoints(map.points);
  const out: Segment[] = [];
  let bar = 1;
  let seconds = 0;
  let tempo = map.bpm;
  for (let i = 0; i <= points.length; i++) {
    const next = points[i];
    if (!next) {
      out.push({ bar, seconds, from: tempo, to: tempo, end: Infinity, span: Infinity });
      break;
    }
    const to = next.ramp ? next.bpm : tempo;
    const beats = (next.bar - bar) * 4;
    const span = next.ramp ? (120 * beats) / (tempo + to) : (60 * beats) / tempo;
    out.push({ bar, seconds, from: tempo, to, end: next.bar, span });
    seconds += span;
    bar = next.bar;
    tempo = next.bpm;
  }
  compiled.set(map, out);
  return out;
}

const isMap = (t: Tempo): t is TempoMap => typeof t !== 'number';

/** True when the tempo never changes. */
export const isSteady = (t: Tempo) => !isMap(t) || t.points.every((p) => Math.abs(p.bpm - t.bpm) < EPS);

/** The tempo at bar 1. */
export const baseBpm = (t: Tempo) => (isMap(t) ? t.bpm : t);

function segmentAtBar(segs: Segment[], bar: number): Segment {
  let lo = 0;
  let hi = segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid].bar <= bar + EPS) lo = mid;
    else hi = mid - 1;
  }
  return segs[lo];
}

function segmentAtSeconds(segs: Segment[], seconds: number): Segment {
  let lo = 0;
  let hi = segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (segs[mid].seconds <= seconds + EPS) lo = mid;
    else hi = mid - 1;
  }
  return segs[lo];
}

/** Seconds from the start of bar 1 to `bar`. Before bar 1 counts back at the starting tempo. */
export function barToSeconds(bar: number, tempo: Tempo): number {
  if (!isMap(tempo)) return ((bar - 1) * 240) / tempo;
  if (bar <= 1) return ((bar - 1) * 240) / tempo.bpm;
  const seg = segmentAtBar(segments(tempo), bar);
  const beats = (bar - seg.bar) * 4;
  if (seg.from === seg.to) return seg.seconds + (60 * beats) / seg.from;
  return seg.seconds + rampSeconds(beats, seg.from, seg.to, (seg.end - seg.bar) * 4);
}

/** The bar playing `seconds` after the start of bar 1. */
export function secondsToBar(seconds: number, tempo: Tempo): number {
  if (!isMap(tempo)) return (seconds * tempo) / 240 + 1;
  if (seconds <= 0) return (seconds * tempo.bpm) / 240 + 1;
  const seg = segmentAtSeconds(segments(tempo), seconds);
  const tau = seconds - seg.seconds;
  if (seg.from === seg.to) return seg.bar + (tau * seg.from) / 240;
  return seg.bar + rampBeats(Math.min(tau, seg.span), seg.from, seg.to, seg.span) / 4;
}

/** The tempo at `bar` (part way through a glide, the tempo at that moment). */
export function tempoAt(bar: number, tempo: Tempo): number {
  if (!isMap(tempo)) return tempo;
  const seg = segmentAtBar(segments(tempo), Math.max(1, bar));
  if (seg.from === seg.to) return seg.from;
  const tau = barToSeconds(bar, tempo) - seg.seconds;
  return seg.from + ((seg.to - seg.from) * tau) / seg.span;
}

/** Seconds between two positions. */
export const secondsBetween = (from: number, to: number, tempo: Tempo) => barToSeconds(to, tempo) - barToSeconds(from, tempo);

/** Whether the tempo holds steady from `from` to `to`: no change, nor part of a glide, in between. */
export function steadyBetween(from: number, to: number, tempo: Tempo): boolean {
  if (!isMap(tempo)) return true;
  const seg = segmentAtBar(segments(tempo), Math.max(1, from));
  return seg.from === seg.to && seg.end >= to - EPS;
}

/**
 * How the tempo moves from `bar` on, for the Transport: the tempo there, and if it's gliding, the
 * tempo it reaches and how many seconds later (null when it holds steady until the next point).
 */
export function tempoFrom(bar: number, tempo: Tempo): { bpm: number; glide: { to: number; seconds: number } | null } {
  if (!isMap(tempo)) return { bpm: tempo, glide: null };
  const seg = segmentAtBar(segments(tempo), Math.max(1, bar));
  const bpm = tempoAt(bar, tempo);
  if (seg.from === seg.to || !Number.isFinite(seg.end)) return { bpm, glide: null };
  return { bpm, glide: { to: seg.to, seconds: barToSeconds(seg.end, tempo) - barToSeconds(Math.max(1, bar), tempo) } };
}

/** Where the tempo changes (each point's bar), for the Transport to act on. */
export const tempoChangeBars = (tempo: Tempo): number[] => (isMap(tempo) ? sortedPoints(tempo.points).map((p) => p.bar) : []);

/**
 * The same map with every point after `at` moved by `bars` (inserting time there; negative
 * removes it). Points inside a removed stretch go.
 */
export function shiftTempoPoints<P extends { bar: number }>(points: readonly P[], at: number, bars: number): P[] {
  return points
    .filter((p) => !(bars < 0 && p.bar > at + EPS && p.bar < at - bars - EPS))
    .map((p) => (p.bar > at + EPS ? { ...p, bar: p.bar + bars } : p));
}

// ---------- meter ----------

/** A measure's length in bars (whole notes): 3/4 is 0.75, 6/8 is 0.75, 7/8 is 0.875. */
export const measureBars = (m: Meter) => m.num / m.den;

export const formatMeter = (m: Meter) => `${m.num}/${m.den}`;

export function parseMeter(text: string): Meter | null {
  const m = text.trim().match(/^(\d{1,2})\s*\/\s*(\d{1,2})$/);
  if (!m) return null;
  const num = Number(m[1]);
  const den = Number(m[2]);
  // What the editor offers (and the metronome can click: it counts in 16ths)
  if (num < 1 || num > 16 || ![2, 4, 8, 16].includes(den)) return null;
  return { num, den };
}

/** A stretch of measures in one meter. */
interface MeterSection {
  bar: number;
  /** The measure number the section starts on (1-based) */
  measure: number;
  meter: Meter;
}

const meterCompiled = new WeakMap<MeterMap, MeterSection[]>();

function meterSections(map: MeterMap): MeterSection[] {
  const hit = meterCompiled.get(map);
  if (hit) return hit;
  const out: MeterSection[] = [{ bar: 1, measure: 1, meter: map.base }];
  for (const p of sortedPoints(map.points)) {
    const last = out[out.length - 1];
    const len = measureBars(last.meter);
    // A change lands on a measure start of the meter before it
    const measures = Math.max(1, Math.round((p.bar - last.bar) / len));
    const bar = last.bar + measures * len;
    if (bar <= last.bar + EPS) continue;
    out.push({ bar, measure: last.measure + measures, meter: { num: p.num, den: p.den } });
  }
  meterCompiled.set(map, out);
  return out;
}

const isFourFour = (map: MeterMap) => map.base.num === 4 && map.base.den === 4 && map.points.every((p) => p.num === 4 && p.den === 4);

function sectionAt(sections: MeterSection[], bar: number): MeterSection {
  let s = sections[0];
  for (const sec of sections) {
    if (sec.bar <= bar + EPS) s = sec;
    else break;
  }
  return s;
}

/** The meter at `bar`. */
export const meterAt = (bar: number, map: MeterMap): Meter => sectionAt(meterSections(map), bar).meter;

/** The start of the measure that `bar` is in, and that measure's number and meter. */
export function measureAt(bar: number, map: MeterMap): { start: number; measure: number; meter: Meter; length: number } {
  const sec = sectionAt(meterSections(map), bar);
  const len = measureBars(sec.meter);
  const k = Math.floor((bar - sec.bar) / len + EPS);
  return { start: sec.bar + k * len, measure: sec.measure + k, meter: sec.meter, length: len };
}

/** The position where measure `n` (1-based) starts. */
export function measureStart(n: number, map: MeterMap): number {
  const sections = meterSections(map);
  let sec = sections[0];
  for (const s of sections) {
    if (s.measure <= n) sec = s;
    else break;
  }
  return sec.bar + (n - sec.measure) * measureBars(sec.meter);
}

/**
 * The position `n` measures after `bar` (any amount, fractions too: half a measure is half of
 * that measure), keeping where in its measure `bar` is: one "bar" of a clip or a chord in 3/4 is
 * three beats. In plain 4/4 this is `bar + n`.
 */
export function addMeasures(bar: number, n: number, map: MeterMap): number {
  if (isFourFour(map) || bar < 1) return bar + n;
  const m = measureAt(bar, map);
  const at = m.measure + (bar - m.start) / m.length + n;
  const k = Math.floor(at + EPS);
  const start = measureStart(k, map);
  return start + Math.max(0, at - k) * measureBars(meterAt(start, map));
}

/** Every measure that starts in [from, to): its position, number and meter. */
export function measuresBetween(from: number, to: number, map: MeterMap): Array<{ bar: number; measure: number; meter: Meter }> {
  const out: Array<{ bar: number; measure: number; meter: Meter }> = [];
  let m = measureAt(Math.max(1, from), map);
  if (m.start < from - EPS) m = measureAt(m.start + m.length, map);
  while (m.start < to - EPS && out.length < 100000) {
    out.push({ bar: m.start, measure: m.measure, meter: m.meter });
    m = measureAt(m.start + m.length + EPS, map);
  }
  return out;
}

/**
 * How many measures [from, to) spans, in the meters where they fall: a part-measure at either end
 * counts as its share of that measure (a 3/4 measure and one beat is 1.333333). In plain 4/4 this
 * is `to - from`.
 */
export function measureCount(from: number, to: number, map: MeterMap): number {
  if (isFourFour(map)) return to - from;
  const at = (bar: number) => {
    const m = measureAt(bar, map);
    return m.measure + (bar - m.start) / m.length;
  };
  return +(at(to) - at(from)).toFixed(6);
}

/** The nearest measure start to `bar`, where a time signature can change. */
export function nearestMeasureStart(bar: number, map: MeterMap): number {
  const m = measureAt(bar, map);
  return bar - m.start > m.length / 2 ? m.start + m.length : m.start;
}

/**
 * Where a clip made from a right-click at `bar` (a snapped spot on a lane) starts: the start of the
 * bar clicked in, as the ruler counts bars (a hair under a bar line counts as on it). The lane's
 * right-click menu's dialogs (Chord progression, Frisson tool, Drummer…) and its "New empty
 * clip" all start their clip here.
 */
export const clickedBarStart = (bar: number, map: MeterMap): number => measureAt(Math.max(1, bar) + 1e-6, map).start;

/**
 * The start of the beat `bar` is in, counted in the meter there (in 7/8 the beats are eighths from
 * the measure's start): where a clip made at `bar` starts. In plain 4/4 the quarter at or before it.
 */
export function beatFloor(bar: number, map: MeterMap): number {
  if (isFourFour(map) || bar < 1) return Math.floor(bar * 4 + 1e-6) / 4;
  const m = measureAt(bar, map);
  const step = 1 / m.meter.den;
  return m.start + Math.min(m.meter.num - 1, Math.max(0, Math.floor((bar - m.start) / step + 1e-6))) * step;
}

/**
 * The song's next bar ('bar') or beat ('beat') line after `bar`, counted in the meter there: a 3/4
 * bar is three beats, a beat in 7/8 is an eighth. In plain 4/4 the next whole note or quarter.
 */
export function nextMeterLine(bar: number, unit: 'bar' | 'beat', map: MeterMap): number {
  const m = measureAt(bar, map);
  if (unit === 'bar') return m.start + m.length;
  return beatFloor(bar, map) + 1 / m.meter.den;
}

/** True when `bar` is on one of the song's bar ('bar') or beat ('beat') lines. */
export function onMeterLine(bar: number, unit: 'bar' | 'beat', map: MeterMap): boolean {
  return Math.abs((unit === 'bar' ? measureAt(bar, map).start : beatFloor(bar, map)) - bar) < 1e-6;
}

/**
 * A game state's phrase lines, as the game kit's players find them (every `phraseBars`-th of the
 * bar lines the manifest gives, see gridTimes): every `phraseBars` measures from the first measure
 * that starts in [from, to). A part-measure the state starts in comes before the first phrase.
 */
export function phraseLines(from: number, to: number, phraseBars: number, map: MeterMap): number[] {
  const step = Math.max(1, Math.round(phraseBars));
  return measuresBetween(measureAt(from + EPS, map).start, to, map)
    .filter((m) => m.bar >= from - 1e-6)
    .filter((_, i) => i % step === 0)
    .map((m) => m.bar);
}

/**
 * `bar` on the nearest measure line, for the tools that place things "at bar N": in plain 4/4 the
 * nearest whole bar as they always rounded it (Math.round), otherwise nearestMeasureStart.
 */
export const roundToMeasure = (bar: number, map: MeterMap): number => (isFourFour(map) ? Math.round(bar) : nearestMeasureStart(bar, map));

/**
 * The position `n` measures on from the measure `at` is in (back for a negative `n`, stopping at
 * bar 1), counted in the meter of each measure passed; a fraction of a measure is that part of the
 * last one (-0.5 from a measure start is half way through the measure before it).
 */
export function measuresFrom(at: number, n: number, map: MeterMap): number {
  const whole = Math.floor(n + EPS);
  const target = measureAt(at, map).measure + whole;
  if (target < 1) return 1;
  const start = measureStart(target, map);
  const part = n - whole;
  return part > EPS ? start + part * measureAt(start, map).length : start;
}

/**
 * The next (dir 1) or previous (dir -1) bar line from `at`, as the ruler counts bars: from part-way
 * through a bar, back goes to that bar's own start. In plain 4/4 a whole note either way, as before.
 */
export function stepMeasure(at: number, dir: 1 | -1, map: MeterMap): number {
  if (isFourFour(map)) return at + dir;
  const m = measureAt(at, map);
  if (dir < 0) return at - m.start > EPS ? m.start : measuresFrom(at, -1, map);
  return measuresFrom(at, 1, map);
}

/**
 * How long one measure inserted at the measure start `at` is: the meter the music before it is
 * in, so a time signature change right at `at` moves later with the music after it and stays on
 * a measure line (at bar 1, the song's first meter).
 */
export const insertedMeasureBars = (at: number, map: MeterMap): number => measureAt(at > 1 + EPS ? at - 1e-6 : at, map).length;

/**
 * A position as measure, beat and hundredths of a beat, counted in the meter there: in 6/8 the
 * beats are eighths. In plain 4/4 this is the same as before meters existed.
 */
export function toMeasureBeat(bar: number, map: MeterMap): { measure: number; beat: number; hundredths: number } {
  if (isFourFour(map) || bar < 1) {
    const total = Math.floor(Math.max(0, (bar - 1) * 400) + 1e-6);
    return { measure: Math.floor(total / 400) + 1, beat: Math.floor((total % 400) / 100) + 1, hundredths: total % 100 };
  }
  const m = measureAt(bar, map);
  const beatLen = 1 / m.meter.den;
  const total = Math.floor(((bar - m.start) / beatLen) * 100 + 1e-6);
  return { measure: m.measure, beat: Math.floor(total / 100) + 1, hundredths: total % 100 };
}

/** The position of measure, beat and hundredths in the meter there, or null if the beat doesn't exist. */
export function fromMeasureBeat(measure: number, beat: number, hundredths: number, map: MeterMap): number | null {
  const start = measureStart(measure, map);
  const meter = measureAt(start + EPS, map).meter;
  if (beat < 1 || beat > meter.num || hundredths < 0 || hundredths > 99) return null;
  return start + ((beat - 1) + hundredths / 100) / meter.den;
}

/**
 * The position `n` whole measures after `bar` (before it when `n` is negative), at the same place
 * in its measure as `bar` is in its own (or the measure's end, when a shorter time signature there
 * hasn't that much room).
 */
export function measuresAfter(bar: number, n: number, map: MeterMap): number {
  const m = measureAt(bar, map);
  const start = measureStart(m.measure + n, map);
  return start + Math.min(bar - m.start, measureAt(start + EPS, map).length);
}

/**
 * A length from `from`, counted as the ruler counts it: whole measures from there (each at the
 * same place in its measure), then beats in the meter where they fall and hundredths of a beat.
 */
export function toMeasureBeatLength(from: number, bars: number, map: MeterMap): { measures: number; beats: number; hundredths: number } {
  const end = from + Math.max(0, bars);
  let measures = 0;
  let at = from;
  while (measures < 100000) {
    const next = measuresAfter(from, measures + 1, map);
    if (next > end + 1e-6) break;
    measures++;
    at = next;
  }
  const den = measureAt(at + EPS, map).meter.den;
  const total = Math.floor(Math.max(0, (end - at) * den * 100) + 1e-6);
  return { measures, beats: Math.floor(total / 100), hundredths: total % 100 };
}

/** The length (in bars) of measures, beats and hundredths from `from`, or null if there aren't that many beats in the measure. */
export function fromMeasureBeatLength(from: number, measures: number, beats: number, hundredths: number, map: MeterMap): number | null {
  const at = measuresAfter(from, measures, map);
  const meter = measureAt(at + EPS, map).meter;
  if (beats < 0 || beats >= meter.num || hundredths < 0 || hundredths > 99) return null;
  return at + (beats + hundredths / 100) / meter.den - from;
}

const onStep = (x: number, step: number) => Math.abs(x / step - Math.round(x / step)) < 1e-6;

/** True when every measure of the map starts on a line of a `step`-bar grid counted from bar 1 (any grid up to a quarter in 4/4 or 3/4). */
export function gridFitsMeasures(step: number, map: MeterMap): boolean {
  return meterSections(map).every((s) => onStep(s.bar - 1, step) && onStep(measureBars(s.meter), step));
}

/**
 * The line of a `step`-bar grid nearest `bar` ('round'), at or before it ('floor') or at or after
 * it ('ceil'). The grid counts from the start of the measure holding `bar`, and every measure start
 * is a line too, so in 7/8 a quarter grid still has a line on each downbeat. Where every measure
 * starts on the grid from bar 1 (4/4, 3/4, 6/8 with grids up to a quarter) this is the same as
 * counting from bar 1, to the last bit.
 */
export function meterGridLine(bar: number, step: number, map: MeterMap, mode: 'round' | 'floor' | 'ceil' = 'round'): number {
  if (!(step > 0)) return bar;
  if (gridFitsMeasures(step, map)) {
    const k = (bar - 1) / step;
    const n = mode === 'round' ? Math.round(k) : mode === 'floor' ? Math.floor(k + 1e-9) : Math.ceil(k - 1e-9);
    return n * step + 1;
  }
  const m = measureAt(bar, map);
  const end = m.start + m.length;
  const down = m.start + Math.floor((bar - m.start) / step + 1e-9) * step;
  const up = Math.min(end, m.start + Math.ceil((bar - m.start) / step - 1e-9) * step);
  if (mode === 'floor') return down;
  if (mode === 'ceil') return up;
  return bar - down < up - bar ? down : up;
}

/**
 * The line of a `step`-bar grid (as meterGridLine counts them) just past `bar` going forward
 * (dir 1) or back (dir -1), for the arrow keys: in 7/8 a quarter grid from the measure's last
 * eighth goes on to the next downbeat, not past it. Null where every measure starts on the grid
 * (4/4, 3/4 …): there the arrows keep moving whole grid steps, as they always have.
 */
export function meterGridStep(bar: number, step: number, map: MeterMap, dir: 1 | -1): number | null {
  if (!(step > 0) || gridFitsMeasures(step, map)) return null;
  return meterGridLine(bar + dir * 1e-6, step, map, dir > 0 ? 'ceil' : 'floor');
}

/** The lines of a `step`-bar grid (as meterGridLine counts them) in [from, to). */
export function meterGridLines(from: number, to: number, step: number, map: MeterMap): number[] {
  const out: number[] = [];
  if (!(step > 0)) return out;
  for (let at = meterGridLine(from, step, map, 'ceil'); at < to - 1e-9 && out.length < 100000; ) {
    out.push(at);
    const next = meterGridLine(at + 1e-6, step, map, 'ceil');
    at = next > at + 1e-9 ? next : at + step;
  }
  return out;
}

/** True when the meter map is plain 4/4 throughout. */
export const isPlainMeter = (map: MeterMap) => isFourFour(map);

/**
 * The measures a clip at `from`, `length` bars long, plays across, for the tools that write a
 * pattern a measure at a time: each one's start in bars from the clip's start (the first can be
 * before 0 when the clip starts part-way into a measure), its length and its meter. In plain 4/4
 * a whole note each from the clip's start, as many as the clip needs (the last may run past it).
 */
export function clipMeasures(from: number, length: number, map: MeterMap): Array<{ start: number; length: number; meter: Meter }> {
  if (isFourFour(map) || from < 1) return Array.from({ length: Math.max(1, Math.ceil(length - EPS)) }, (_, i) => ({ start: i, length: 1, meter: FOUR_FOUR }));
  const out = measuresBetween(measureAt(from, map).start, from + Math.max(length, EPS), map).map((m) => ({ start: m.bar - from, length: measureBars(m.meter), meter: m.meter }));
  return out.length ? out : [{ start: 0, length: measureBars(meterAt(from, map)), meter: meterAt(from, map) }];
}

/** The beats (in bars) of every measure in [from, to), for drawing grids: the measure starts flagged. */
export function beatsBetween(from: number, to: number, map: MeterMap): Array<{ bar: number; downbeat: boolean }> {
  const out: Array<{ bar: number; downbeat: boolean }> = [];
  for (const m of measuresBetween(measureAt(Math.max(1, from), map).start, to, map)) {
    for (let b = 0; b < m.meter.num; b++) {
      const bar = m.bar + b / m.meter.den;
      if (bar >= from - EPS && bar < to - EPS) out.push({ bar, downbeat: b === 0 });
    }
  }
  return out;
}

/**
 * The song's measure and beat lines inside a stretch that starts at `from` and is `length` bars
 * long (a clip), for drawing its grid and ruler: each at `at` bars from `from`, with the song's
 * measure number and the beat in that measure (1 is the measure's start). A beat is the meter's
 * own (an eighth in 7/8).
 */
export function spanMeterLines(from: number, length: number, map: MeterMap): Array<{ at: number; measure: number; beat: number }> {
  const out: Array<{ at: number; measure: number; beat: number }> = [];
  const to = from + length;
  for (const m of measuresBetween(measureAt(Math.max(1, from), map).start, to, map)) {
    for (let b = 0; b < m.meter.num; b++) {
      const bar = m.bar + b / m.meter.den;
      if (bar >= from - 1e-6 && bar < to - 1e-6) out.push({ at: bar - from, measure: m.measure, beat: b + 1 });
    }
  }
  return out;
}

/**
 * Where the bar lines and beats of [from, to) fall, in seconds from `from`, when the tempo or the
 * time signature changes in there, or it starts part-way through a measure (a game player can't
 * find them from one beat length then); null when they run evenly from `from`. A beat is the
 * meter's own (an eighth in 6/8).
 */
export function gridTimes(
  from: number,
  to: number,
  tempo: Tempo,
  meter: MeterMap
): { barTimes: number[]; beatTimes: number[]; tempoChanges: Array<{ seconds: number; bpm: number; timeSignature: [number, number] }> } | null {
  // (From the measure `from` is in: its later beats are the state's too)
  const all = measuresBetween(measureAt(from + EPS, meter).start, to, meter);
  const measures = all.filter((m) => m.bar >= from - 1e-6);
  const at = (bar: number) => +secondsBetween(from, bar, tempo).toFixed(6);
  const beats = all.flatMap((m) => Array.from({ length: m.meter.num }, (_, k) => m.bar + k / m.meter.den)).filter((b) => b >= from - 1e-6 && b < to - 1e-6);
  const barTimes = measures.map((m) => at(m.bar));
  const beatTimes = beats.map(at);
  const even = beatTimes.every((x, i) => i < 2 || Math.abs(x - beatTimes[i - 1] - (beatTimes[1] - beatTimes[0])) < 1e-5);
  const oneMeter = measures.every((m) => m.meter.num === measures[0].meter.num && m.meter.den === measures[0].meter.den);
  // (A state starting part-way through a measure has its bar lines off its start, too)
  const steady = even && oneMeter && measures.length > 0 && Math.abs(measures[0].bar - from) < 1e-6;
  if (steady) return null;
  // Where the tempo or time signature changes, a bar at a time (a glide, as each bar's own tempo),
  // for tools that keep tempo markers (FMOD)
  const tempoChanges: Array<{ seconds: number; bpm: number; timeSignature: [number, number] }> = [];
  measures.forEach((m, i) => {
    const end = measures[i + 1]?.bar ?? Math.min(to, m.bar + m.meter.num / m.meter.den);
    const bpm = +(((end - m.bar) * 240) / Math.max(1e-9, secondsBetween(m.bar, end, tempo))).toFixed(2);
    const last = tempoChanges[tempoChanges.length - 1];
    if (!last || Math.abs(last.bpm - bpm) > 0.005 || last.timeSignature[0] !== m.meter.num || last.timeSignature[1] !== m.meter.den) tempoChanges.push({ seconds: barTimes[i], bpm, timeSignature: [m.meter.num, m.meter.den] });
  });
  return { barTimes, beatTimes, tempoChanges };
}
