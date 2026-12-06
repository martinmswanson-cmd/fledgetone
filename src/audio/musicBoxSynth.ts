/**
 * The Music Box's synth: renders one tine of a cylinder music box's steel comb, plucked by a pin,
 * into samples. A short metallic click, the tine's fundamental, its upper bending modes (a
 * cantilever's, about 1 : 6.27 : 17.5 the fundamental) dying away much faster than it, a little
 * second harmonic from the comb's mount, a small wooden box answering the click, and a quiet tick
 * of the mechanism. Also the damper's buzz, when a pin plucks a tine that still rings, and which
 * tine a note plucks and how it meets the tine's last pluck (meetPluck). Plain maths
 * into a Float32Array, no Web Audio, so a note renders the same in the app, in an export and in
 * Node's tests; the noise comes from a seed (seededNoise.ts), so it repeats exactly.
 *
 * Each partial is a decaying phasor turned one step a sample (a complex multiply, no sin() per
 * sample), so a five-second low tine renders in a few milliseconds. A note is made to a set
 * loudness (its fundamental at TINE_LEVEL), its peak never above TINE_CEILING, and it ends in
 * silence: it lasts until its fundamental has fallen 60 dB, then fades to exactly 0.
 */
import { seededRandom } from './seededNoise';

const TAU = Math.PI * 2;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** The comb's lowest and highest tines (MIDI): F3 to C7, a large comb's range. */
export const COMB_LOW = 53;
export const COMB_HIGH = 96;

/**
 * The tine's bending modes, as multiples of its fundamental: a clamped bar's (the second and third
 * are 6.27 and 17.55 times the first). Not harmonics, which is what makes a tine sound like steel.
 */
export const TINE_MODES = [1, 6.267, 17.55] as const;

/** The fundamental's amplitude in a rendered note (about -8 dBFS). */
export const TINE_LEVEL = 0.4;
/** The highest a rendered note's samples go: -1.5 dBFS. */
export const TINE_CEILING = 0.84;
/** The longest a note lasts, seconds (the lowest tine rings about this long). */
export const MAX_TINE_SECONDS = 5;
/** The fade at a note's very end, seconds, so it stops on 0 without a click. */
const END_FADE = 0.04;

/**
 * A MIDI note moved by octaves onto the comb (`lo` to `hi`), as a music box arranger fits a tune
 * onto the tines there are. Notes already on it stay where they are.
 */
export function combNote(midi: number, lo = COMB_LOW, hi = COMB_HIGH): number {
  if (!Number.isFinite(midi)) return midi;
  let m = Math.round(midi);
  while (m < lo) m += 12;
  while (m > hi) m -= 12;
  // (A comb under an octave wide can't hold every pitch class: the nearest end then)
  return clamp(m, lo, hi);
}

/** Hz of a MIDI note, `cents` off. */
export const tineHz = (midi: number, cents = 0): number => 440 * 2 ** ((midi - 69 + cents / 100) / 12);

/**
 * Seconds the fundamental of a tine takes to fall 60 dB: the long, heavy bass tines ring about
 * four seconds, the short top ones under one, as a real comb's do.
 */
export function tineRing(midi: number): number {
  return clamp(4 * (tineHz(COMB_LOW) / tineHz(midi)) ** 0.6, 0.8, 4.2);
}

/** How long each mode rings against the fundamental (60 dB times as a share of tineRing). */
const MODE_RING = [1, 0.09, 0.03];
/** Each mode's amplitude against the fundamental, as a pin plucking near the tip excites them. */
const MODE_LEVEL = [1, 0.42, 0.2];
/**
 * The harmonics the comb's mount and the box add (a little: the tine bends more one way than the
 * other, and the box answers it unevenly), the second and the third, which warm the bare sine.
 */
const HARMONICS = [
  { ratio: 2, level: 0.12, ring: 0.45 },
  { ratio: 3, level: 0.035, ring: 0.3 },
];

/** A time constant (seconds) from a 60 dB fall time. */
const tauOf = (t60: number) => t60 / Math.log(1000);

/** One biquad (RBJ cookbook), run sample by sample. */
class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private x1 = 0;
  private x2 = 0;
  private y1 = 0;
  private y2 = 0;
  constructor(type: 'highpass' | 'bandpass', freq: number, q: number, sampleRate: number) {
    const w = (TAU * clamp(freq, 10, sampleRate * 0.45)) / sampleRate;
    const alpha = Math.sin(w) / (2 * q);
    const cos = Math.cos(w);
    const a0 = 1 + alpha;
    if (type === 'highpass') {
      this.b0 = (1 + cos) / 2 / a0;
      this.b1 = -(1 + cos) / a0;
      this.b2 = (1 + cos) / 2 / a0;
    } else {
      // Constant peak gain: 1 at the centre
      this.b0 = alpha / a0;
      this.b1 = 0;
      this.b2 = -alpha / a0;
    }
    this.a1 = (-2 * cos) / a0;
    this.a2 = (1 - alpha) / a0;
  }
  run(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1;
    this.x1 = x;
    this.y2 = this.y1;
    this.y1 = y;
    return y;
  }
}

/**
 * Add a decaying sine of `amp` at `hz` with time constant `tau` (seconds) from sample 0 into
 * `out`, as a phasor turned and shrunk one step a sample. Above 0.45 of the rate it's left out
 * (it would fold back down out of tune), and it rolls off towards the top of hearing.
 */
function addPartial(out: Float64Array, sampleRate: number, hz: number, amp: number, tau: number, phase = 0): void {
  if (!(hz > 0) || hz > sampleRate * 0.45 || !(amp > 0)) return;
  const a = amp / (1 + (hz / 12000) ** 2);
  const w = (TAU * hz) / sampleRate;
  const r = Math.exp(-1 / (tau * sampleRate));
  const cr = r * Math.cos(w);
  const ci = r * Math.sin(w);
  let re = Math.cos(phase);
  let im = Math.sin(phase);
  // (Where it has fallen 100 dB it's no longer heard: stop there)
  const n = Math.min(out.length, Math.ceil(tau * Math.log(1e5) * sampleRate));
  for (let i = 0; i < n; i++) {
    out[i] += a * im;
    const t = re * cr - im * ci;
    im = re * ci + im * cr;
    re = t;
  }
}

/** A burst of noise from `random`, falling with time constant `tau`, `seconds` long, into a new array. */
function noiseBurst(random: () => number, sampleRate: number, seconds: number, tau: number): Float64Array {
  const x = new Float64Array(Math.ceil(seconds * sampleRate));
  for (let i = 0; i < x.length; i++) x[i] = (random() * 2 - 1) * Math.exp(-i / (tau * sampleRate));
  return x;
}

/** How a tine is rendered. */
export interface TineOptions {
  /** The mechanism's tick under each note: 0 none, 1 as a music box has it (default). */
  mechanism?: number;
  /** Cents the tine is tuned off true (default 0). */
  detuneCents?: number;
}

/**
 * One tine of the comb (MIDI `midi`, any note: it isn't folded here) plucked by its pin, at
 * `sampleRate`, the click's and the tick's noise from `seed`. Its fundamental at TINE_LEVEL, peak
 * at most TINE_CEILING, lasting until the fundamental has fallen 60 dB (at most MAX_TINE_SECONDS)
 * and ending on 0.
 */
export function renderTine(midi: number, sampleRate: number, seed: number, opts: TineOptions = {}): Float32Array {
  const hz = tineHz(midi, opts.detuneCents ?? 0);
  const ring = tineRing(midi);
  const seconds = Math.min(MAX_TINE_SECONDS, ring + END_FADE);
  const n = Math.max(1, Math.round(seconds * sampleRate));
  const random = seededRandom(seed);
  const tine = new Float64Array(n);

  // The tine: its bending modes, each starting where the pin let go (the upper ones at a phase the
  // seed picks, as each pluck catches them differently), and the mount's harmonics
  TINE_MODES.forEach((ratio, k) => addPartial(tine, sampleRate, hz * ratio, MODE_LEVEL[k], tauOf(ring * MODE_RING[k]), k === 0 ? 0 : random() * TAU));
  for (const h of HARMONICS) addPartial(tine, sampleRate, hz * h.ratio, h.level, tauOf(ring * h.ring), random() * TAU);

  // The pin's click: a few milliseconds of bright noise as it scrapes off the tip
  const click = noiseBurst(random, sampleRate, 0.006, 0.0007);
  const clickHp = new Biquad('highpass', 2800, 0.7, sampleRate);
  // The mechanism's tick: a duller knock of the cylinder and gears, well under the note
  const mech = clamp(opts.mechanism ?? 1, 0, 2);
  const tick = noiseBurst(random, sampleRate, 0.02, 0.003);
  const tickBp = new Biquad('bandpass', 1500, 1.2, sampleRate);
  // The little wooden box: a few short resonances, set ringing by the click and coloured a little by the tine
  const body = [new Biquad('bandpass', 480, 5, sampleRate), new Biquad('bandpass', 1250, 7, sampleRate), new Biquad('bandpass', 2300, 9, sampleRate)];

  const out = new Float32Array(n);
  let peak = 0;
  const mixed = new Float64Array(n);
  // (The upper modes and the click start off zero: a third of a millisecond's fade-in, quicker
  // than the ear hears as an attack, takes the step out)
  const fadeIn = Math.max(1, Math.round(0.0003 * sampleRate));
  for (let i = 0; i < n; i++) {
    const c = i < click.length ? clickHp.run(click[i]) * 0.5 : 0;
    const k = i < tick.length ? tickBp.run(tick[i]) * 0.05 * mech : 0;
    const drive = c + tine[i] * 0.3;
    let b = 0;
    for (const f of body) b += f.run(drive);
    const v = (tine[i] + c + k + b * 0.35) * (i < fadeIn ? 0.5 - 0.5 * Math.cos((Math.PI * i) / fadeIn) : 1);
    mixed[i] = v;
    peak = Math.max(peak, Math.abs(v));
  }
  // To its loudness by the fundamental (which carries the note), unless that would pass the ceiling
  const scale = Math.min(TINE_LEVEL, TINE_CEILING / Math.max(peak, 1e-9));
  const fadeLen = Math.min(n, Math.round(END_FADE * sampleRate));
  for (let i = 0; i < n; i++) {
    const left = n - 1 - i;
    const fade = left < fadeLen ? 0.5 - 0.5 * Math.cos((Math.PI * left) / fadeLen) : 1;
    out[i] = mixed[i] * scale * fade;
  }
  return out;
}

/** How long the damper's buzz lasts, seconds. */
const BUZZ_SECONDS = 0.08;

/**
 * The damper's buzz: a pin coming round to a tine still ringing presses the small damper spring
 * against it first, which rattles against the tine for a few hundredths of a second, once a swing
 * (a clipped, one-sided copy of the tine's fundamental and a tap of noise each time it touches).
 * Rendered at its loudest (a tine ringing at full level), peak about TINE_LEVEL, ending on 0.
 */
export function renderDamperBuzz(midi: number, sampleRate: number, seed: number): Float32Array {
  const hz = tineHz(midi);
  const n = Math.max(1, Math.round(BUZZ_SECONDS * sampleRate));
  const random = seededRandom(seed);
  const hp = new Biquad('highpass', 400, 0.7, sampleRate);
  const raw = new Float64Array(n);
  let peak = 0;
  const period = sampleRate / hz;
  let nextTouch = 0;
  let tap = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const env = Math.exp(-t / 0.02) * Math.min(1, i / (0.001 * sampleRate));
    // The tine pushes into the spring on one side of its swing only: a short, hard pulse a swing
    const swing = Math.sin(TAU * hz * t);
    const rattle = Math.max(0, swing - 0.5) * 2;
    if (i >= nextTouch) {
      tap = 1;
      nextTouch += period;
    }
    const noise = (random() * 2 - 1) * tap;
    tap *= Math.exp(-1 / (0.0004 * sampleRate));
    const v = hp.run((rattle * 0.8 + noise * 0.8) * env);
    raw[i] = v;
    peak = Math.max(peak, Math.abs(v));
  }
  const out = new Float32Array(n);
  const scale = TINE_LEVEL / Math.max(peak, 1e-9);
  const fadeLen = Math.round(0.01 * sampleRate);
  for (let i = 0; i < n; i++) {
    const left = n - 1 - i;
    const fade = left < fadeLen ? 0.5 - 0.5 * Math.cos((Math.PI * left) / fadeLen) : 1;
    out[i] = raw[i] * scale * fade;
  }
  return out;
}

/**
 * How loud a tine plucked at full level `since` seconds ago still rings, 0 to 1 (its fundamental's
 * fall): what the damper meets when its pin comes round again.
 */
export function stillRinging(midi: number, since: number): number {
  if (!(since >= 0)) return 0;
  return Math.exp(-since / tauOf(tineRing(midi)));
}

/**
 * Where a note of `hz` falls on the comb: its tine (combNote of the nearest note) and how many
 * cents it was off that note (Human's pitch drift hands a note over by its Hz: kept, as every
 * pitched instrument keeps it).
 */
export function tineOf(hz: number): { midi: number; cents: number } {
  const exact = 69 + 12 * Math.log2(hz / 440);
  if (!Number.isFinite(exact)) return { midi: NaN, cents: 0 };
  const near = Math.round(exact);
  return { midi: combNote(near), cents: (exact - near) * 100 };
}

/**
 * Plucks of one tine closer together than this, seconds, are one pluck: two notes of a chord
 * folded onto one tine, each moved by Human on its own (or played in calls of their own).
 */
export const ONE_PLUCK = 0.02;

/**
 * How a pluck at `t` meets the last pluck of its tine known, made at `was` (decided by time, not by
 * the order the notes came in): 'join', one pluck with it at its time (this one is no sooner);
 * 'lead', one pluck with it at this one's time (this one is sooner); 'under', sooner by more,
 * so it rings until that one's damper; 'next', later by more (or none known), so it damps that one.
 */
export function meetPluck(was: number | undefined, t: number): 'join' | 'lead' | 'under' | 'next' {
  if (was === undefined || t - was >= ONE_PLUCK) return 'next';
  if (t >= was) return 'join';
  return was - t < ONE_PLUCK ? 'lead' : 'under';
}
