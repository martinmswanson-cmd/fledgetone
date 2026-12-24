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
