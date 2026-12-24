/** Register and articulation curves for the recorded pianos, concert flute and the strings (a slur's light slide). */
const unit = (x: number) => Math.max(0, Math.min(1, x));

/** Fade towards key noise alone in the undamped treble. Long holds leave less string energy. */
export function damperGain(midi: number, held: number): number {
  const treble = unit((midi - 72) / 16);
  return 0.5 * (1 - 0.85 * treble) * (0.4 + 0.6 * Math.exp(-held / 2));
}

/** A brisk tongue speaks further into the take. Preserve the breath attack on longer notes.
 * Variation is in [-1, 1], keyed to the note and song position so loops repeat exactly.
 */
export function tongueAttack(seconds: number, skip: number, attack: number, variation: number) {
  const brisk = unit((0.36 - seconds) / 0.22);
  const offset = skip * (0.25 + 0.5 * brisk + 0.25 * variation);
  const fade = (attack * (1 - brisk) + 0.014 * brisk) * (1 - 0.35 * variation);
  return { offset, fade };
}

/** The most a light slide bends a note (semitones), and the leaps (semitones) over which it fades out. */
const LIGHT_MOST = 0.35;
const LIGHT_LEAP_FROM = 4;
const LIGHT_LEAP_TO = 7;

/**
 * A slurred change with only a hint of the finger's slide: how far off its own pitch the new note
 * starts (`from`, semitones, towards the old note) and the seconds it takes to get there. Within a
 * hand's reach it's a third of a semitone or so; a leap of a fifth or more lands clean (null), as
 * does the same pitch again. Over within a quarter of the new note's `seconds`, and shallower on
 * a short one. `interval` is the old note's pitch less the new one's.
 */
export function lightSlide(interval: number, seconds: number): { from: number; glide: number } | null {
  const size = Math.abs(interval);
  if (size < 0.5 || size >= LIGHT_LEAP_TO || !(seconds > 0)) return null;
  const leap = unit((LIGHT_LEAP_TO - size) / (LIGHT_LEAP_TO - LIGHT_LEAP_FROM));
  const from = Math.sign(interval) * Math.min(0.6 * size, LIGHT_MOST) * leap * unit(seconds / 0.25);
  return { from, glide: Math.min(0.045 + 0.008 * size, seconds / 4) };
}

/** settledEntry's step and window (seconds), how long the note must hold up from there, and how far (dB) it may sag. */
const SETTLE_STEP = 0.01;
const SETTLE_WINDOW = 0.03;
const SETTLE_FOR = 0.3;
const SETTLE_SAG = 8;
/** The furthest into its recording a slurred note starts by settledEntry (seconds). */
export const SETTLED_LATEST = 0.4;

/**
 * How far into a bowed recording a slurred note can start (seconds): the earliest point from
 * `earliest` on after which the level stays within SETTLE_SAG dB of the held note's for the next
 * SETTLE_FOR seconds. A bow often takes hold unevenly (it speaks, sags, then settles) at a moment
 * of its own in every recording, so no one entry suits them all. One that never settles by
 * SETTLED_LATEST starts where it sags least. `samples` is one channel of the recording.
 */
export function settledEntry(samples: Float32Array, sampleRate: number, earliest: number): number {
  const half = SETTLE_WINDOW / 2;
  const steps = Math.floor((samples.length / sampleRate - half) / SETTLE_STEP);
  /** The mean power around each step, up to the end of what's read as the held note (1.2 s) */
  const power: number[] = [];
  for (let i = 0; i <= Math.min(steps, Math.round(1.2 / SETTLE_STEP)); i++) {
    const a = Math.max(0, Math.round((i * SETTLE_STEP - half) * sampleRate));
    const b = Math.round((i * SETTLE_STEP + half) * sampleRate);
    let sum = 0;
    for (let k = a; k < b; k++) sum += samples[k] * samples[k];
    power.push(sum / Math.max(1, b - a));
  }
  const first = Math.round(0.5 / SETTLE_STEP);
  const held = power.slice(first).sort((x, y) => x - y);
  if (held.length < 10) return earliest;
  const floor = held[held.length >> 1] * 10 ** (-SETTLE_SAG / 10);
  const fade = Math.round(SETTLE_WINDOW / SETTLE_STEP);
  let best = earliest;
  let most = -1;
  for (let i = Math.round(earliest / SETTLE_STEP); i <= Math.round(SETTLED_LATEST / SETTLE_STEP); i++) {
    // (from a little after the entry: the crossfade covers its first moments)
    const least = power.slice(i + fade, i + fade + Math.round(SETTLE_FOR / SETTLE_STEP)).reduce((a, b) => Math.min(a, b), Infinity);
    if (least >= floor) return i * SETTLE_STEP;
    if (least > most) {
      most = least;
      best = i * SETTLE_STEP;
    }
  }
  return best;
}
