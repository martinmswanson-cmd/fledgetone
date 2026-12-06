/**
 * How bright a recorded instrument's note is for its velocity when it plays expressively: the
 * cutoff of the low-pass each note goes through (samplerManager.ts). Pure, so Node can test it.
 *
 * - From velocity FULL_TONE up, no darkening at all: the recording as it was made (the filter is
 *   left out).
 * - Below it the cutoff falls smoothly from 20 kHz, `depth` octaves lower at the softest, so a
 *   soft note is darker, not just quieter, as with SFZ's fil_veltrack.
 * - Never under FLOOR Hz, so a low note keeps its pick, hammer and string definition (the curve
 *   used to start from the note's 48th harmonic at full velocity, which put an E1 bass under 2 kHz
 *   however hard it was played, and fell from there). A floor at the 48th harmonic would leave a
 *   middle C's softest notes over 12 kHz, hardly darker at all; at 7 kHz every note still darkens.
 *   An instrument can ask for a lower floor (the felt pianos' soft notes go down to about 1.8 kHz,
 *   as a felt hammer's do).
 *
 * Also how quickly a note comes in (noteAttack): the felt pianos' notes swell in over a few
 * milliseconds more when played softly, as a soft felt hammer rounds the strike.
 */

/** The velocity from which a note plays as recorded (no low-pass). */
export const FULL_TONE = 0.9;
/** The cutoff at and above FULL_TONE, Hz: open (the filter is left out). */
export const OPEN_CUTOFF = 20000;
/** The lowest cutoff, Hz (see the top). */
export const FLOOR = 7000;

/**
 * A note's low-pass cutoff (Hz) for `velocity` (0..1), `depth` octaves of darkening, at `noteHz`,
 * never under `floor` Hz (FLOOR unless the instrument asks for another).
 */
export function expressiveCutoff(velocity: number, depth: number, noteHz: number, floor = FLOOR): number {
  const v = Math.max(0, Math.min(1, velocity));
  if (v >= FULL_TONE) return OPEN_CUTOFF;
  // (and never under the note's own 3rd harmonic, for the highest notes)
  return Math.max(floor, 3 * noteHz, OPEN_CUTOFF * 2 ** (-depth * ((FULL_TONE - v) / FULL_TONE)));
}

/** The quickest a recorded note comes in, seconds: a recording stretched to another pitch doesn't always start at zero. */
export const QUICK_ATTACK = 0.004;

/**
 * How long a note at `velocity` (0..1) takes to come in, for an instrument whose softest notes
 * take `most` seconds: from `most` at the softest down to QUICK_ATTACK at full velocity, so a
 * soft note's strike is rounded and a hard one still speaks at once (fast passages stay clear).
 * An instrument with no slower attack of its own gets exactly `most`.
 */
export function noteAttack(most: number, velocity: number): number {
  if (most <= QUICK_ATTACK) return most;
  const v = Math.max(0, Math.min(1, velocity));
  return most + (QUICK_ATTACK - most) * v;
}
