/** Register and articulation curves for the recorded pianos and concert flute. */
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
