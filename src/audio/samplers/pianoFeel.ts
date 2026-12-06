/**
 * The Piano panel of a recorded piano's track (Track.pianoMic, Track.mechanics, Track.softPedal):
 * where the microphones are, how loud the keys and dampers are, and the soft pedal. Pure numbers
 * and rules, so Node can test them; samplerManager.ts plays them, read as each note starts, so a
 * change is heard from the next note. Nothing set: the piano plays exactly as it always has.
 *
 * - **Mic**: *Player* (the recordings as made: no setting at all), *Close* (over the strings:
 *   brighter, a little less of the room's boom, a sharper strike and more of the keys) or *Room*
 *   (further back: a softer top, the strike a touch rounder, a little quieter, the keys fainter,
 *   and a small stage's reflections around it, the same stage a dead-room recording plays in; see
 *   stageResponse). It's a tone stage on the voice, not the track's Distance: Distance belongs to
 *   the track strip (and to every instrument), and a mic that changed it would fight the fader-side
 *   setting and the frozen and bounced copies of the track.
 * - **Mechanics**: the level of the sounds of keys let go (the piano-release set, see
 *   ReleaseSounds), from off to double.
 * - **Soft pedal** (una corda): the hammers strike fewer strings, with a softer part of the felt,
 *   so every note is darker and rounder, and about 2 dB quieter. It reuses the felt pianos' work: a
 *   low-pass on the note as expressive playing's, with a lower floor (velocityTone.ts), and a
 *   strike that comes in a few milliseconds slower when played softly (noteAttack).
 */
import type { InstrumentDef } from '../instrumentCatalog';
import { expressiveCutoff, noteAttack } from './velocityTone';

/** Where a piano's microphones are, other than the player's (absent: the player's, as recorded). */
export type PianoMic = 'close' | 'room';
export const PIANO_MICS: readonly PianoMic[] = ['close', 'room'];

/** The Piano panel's settings as a voice reads them (absent: as recorded). */
export interface PianoFeel {
  mic?: PianoMic;
  /** The release sounds' level, 0 (off) to MECHANICS_MAX (double); absent: 1 */
  mechanics?: number;
  softPedal?: boolean;
}

/** The loudest the mechanics go: double */
export const MECHANICS_MAX = 2;

/** A recorded piano: a sampled instrument whose keys let go with the piano's damper sounds. */
export function isRecordedPiano(def: Pick<InstrumentDef, 'kind' | 'samples'>): boolean {
  return def.kind === 'sampled' && /\/piano-release\/$/.test(def.samples?.releases?.baseUrl ?? '');
}

/** A track's Piano panel settings, or undefined when none is set (the piano as recorded). */
export function pianoFeelOf(track: { pianoMic?: PianoMic; mechanics?: number; softPedal?: boolean }): PianoFeel | undefined {
  const { pianoMic, mechanics, softPedal } = track;
  if (!pianoMic && mechanics === undefined && !softPedal) return undefined;
  return { ...(pianoMic ? { mic: pianoMic } : {}), ...(mechanics !== undefined ? { mechanics } : {}), ...(softPedal ? { softPedal: true } : {}) };
}

/** True when `feel` changes nothing: the voice plays as it always has. */
export const isPlainFeel = (feel: PianoFeel | null | undefined): boolean => !feel || (!feel.mic && (feel.mechanics === undefined || feel.mechanics === 1) && !feel.softPedal);

/** One filter of a mic's tone stage (Web Audio biquad: a low-pass's `q` is its peak in dB). */
export interface MicFilter {
  type: 'peaking' | 'highshelf' | 'lowpass';
  hz: number;
  q: number;
  db?: number;
}

/**
 * What a mic does to the sound, after a note's own gain and tone: its filters in order, its
 * level (dB, on each note), the stage's reflections around it (dB under the direct sound; none:
 * none), how far the strike is lifted at its peak (a gain, 1: not at all) before it settles back
 * over PUNCH_TC, the least a note takes to come in (seconds), and the keys' level (dB on the
 * release sounds).
 */
export interface MicStage {
  filters: readonly MicFilter[];
  level: number;
  stage?: number;
  punch: number;
  rise: number;
  keys: number;
}

/**
 * The two mics. Close: 1.5 dB less boom at 300 Hz, 2 dB more hammer at 2.8 kHz and 3 dB more air
 * from 6 kHz; each strike lifted 3 dB at its peak; the keys 4 dB louder (a close mic hears the
 * action); 0.6 dB up, so it plays about as loud as the player's mics (measured). Room: 1.5 dB more
 * body at 250 Hz, 5 dB less top from 3 kHz and nothing much over 11 kHz; the strike coming in
 * over 8 ms; the keys 5 dB fainter, and the stage's reflections 9 dB under the direct sound; 2 dB
 * down, which the reflections bring back to about a dB quieter than the player's mics.
 */
export const MIC_STAGES: Readonly<Record<PianoMic, MicStage>> = {
  close: {
    filters: [
      { type: 'peaking', hz: 300, q: 0.9, db: -1.5 },
      { type: 'peaking', hz: 2800, q: 0.9, db: 2 },
      { type: 'highshelf', hz: 6000, q: 0.7, db: 3 },
    ],
    level: 0.6,
    punch: 1.41,
    rise: 0,
    keys: 4,
  },
  room: {
    filters: [
      { type: 'peaking', hz: 250, q: 0.8, db: 1.5 },
      { type: 'highshelf', hz: 3000, q: 0.7, db: -5 },
      { type: 'lowpass', hz: 11000, q: -3 },
    ],
    level: -2,
    stage: -9,
    punch: 1,
    rise: 0.008,
    keys: -5,
  },
};

/** How quickly a close mic's lifted strike settles back to the note's level (time constant, s) */
export const PUNCH_TC = 0.03;

/** How much quieter the soft pedal plays, dB */
export const SOFT_PEDAL_DB = -2;
/**
 * The soft pedal's tone: a note sounds as bright as one played at SOFT_TONE times its velocity
 * would, played expressively with SOFT_DEPTH octaves of darkening, down to SOFT_FLOOR Hz at the
 * softest (expressiveCutoff). Even a full-velocity note is well over an octave darker than without it.
 */
const SOFT_TONE = 0.5;
const SOFT_DEPTH = 3.5;
const SOFT_FLOOR = 2500;
/**
 * Under the soft pedal a note comes in this much slower (s): SOFT_ROUND_HARD played hard, up to
 * SOFT_ROUND_SOFT at the softest, on top of its own attack (so a felt piano's rounder still).
 */
export const SOFT_ROUND_HARD = 0.005;
export const SOFT_ROUND_SOFT = 0.015;

/** The low-pass cutoff (Hz) a note at `velocity` (0..1) and `noteHz` plays through under the soft pedal. */
export function softPedalCutoff(velocity: number, noteHz: number): number {
  return expressiveCutoff(Math.max(0, Math.min(1, velocity)) * SOFT_TONE, SOFT_DEPTH, noteHz, SOFT_FLOOR);
}

/** A note's level under `feel` (a gain: 1 with no mic and no soft pedal). */
export function pianoLevel(feel: PianoFeel): number {
  const db = (feel.softPedal ? SOFT_PEDAL_DB : 0) + (feel.mic ? MIC_STAGES[feel.mic].level : 0);
  return db === 0 ? 1 : 10 ** (db / 20);
}

/**
 * Seconds a note at `velocity` takes to come in under `feel`, for an instrument whose own
 * softest notes take `attack` (see noteAttack): its own, rounder under the soft pedal, never
 * quicker than the mic's rise.
 */
export function pianoAttack(feel: PianoFeel, attack: number, velocity: number): number {
  const v = Math.max(0, Math.min(1, velocity));
  const own = noteAttack(attack, velocity) + (feel.softPedal ? SOFT_ROUND_HARD + (SOFT_ROUND_SOFT - SOFT_ROUND_HARD) * (1 - v) : 0);
  return Math.max(own, feel.mic ? MIC_STAGES[feel.mic].rise : 0);
}

/**
 * The release sounds' level under `feel` (a gain: 0 for off, exactly 1 with nothing set), on the
 * note's own level before pianoLevel: the soft pedal moves the hammers, not the dampers, and a
 * mic's `keys` is all it does to them.
 */
export function mechanicsGain(feel: PianoFeel): number {
  const level = Math.max(0, Math.min(MECHANICS_MAX, feel.mechanics ?? 1));
  const db = feel.mic ? MIC_STAGES[feel.mic].keys : 0;
  return db === 0 ? level : level * 10 ** (db / 20);
}

/** A close mic's lift on a note's level `after` seconds past its peak (1: none). */
export function punchAt(punch: number, after: number): number {
  return punch === 1 ? 1 : 1 + (punch - 1) * Math.exp(-Math.max(0, after) / PUNCH_TC);
}
