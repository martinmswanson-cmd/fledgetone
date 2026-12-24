import * as Tone from 'tone';
import { AUTO_STABLE, readPlaybackChoice, type PlaybackMode } from './playbackChoice';

/**
 * How the browser buffers live audio, chosen per browser (Inspector > Master > Playback) and
 * applied when the app starts, before the mix is built (the browser fixes an audio context's
 * buffer when it's created). Imported first by main.tsx.
 *
 * - responsive: the browser's smallest buffer and Tone's usual 0.1 s look-ahead. Least delay
 *   between a key pressed on a MIDI keyboard and its sound.
 * - stable: the browser's playback-sized buffer and a 0.25 s look-ahead, so a busy moment (on the
 *   audio thread or the page) is absorbed instead of heard as a crackle or a late note. Adds a
 *   few tens of milliseconds of delay to live playing.
 *
 * The setting remembers whether the person chose it or the app switched to Stable by itself
 * (playbackChoice.ts), so the app never overrides a choice made on purpose.
 */
export type { PlaybackMode } from './playbackChoice';

const KEY = 'bosBeatbox.playbackMode';

/** The setting as stored (null: never set, or storage blocked). */
export function storedPlaybackChoice(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

const read = (): PlaybackMode => readPlaybackChoice(storedPlaybackChoice()).mode;

/** The mode this page started with. */
export const PLAYBACK_MODE: PlaybackMode = read();

/** Remember a mode the person chose for the next start (it applies after a reload). */
export function choosePlaybackMode(mode: PlaybackMode): void {
  try {
    localStorage.setItem(KEY, mode);
  } catch {
    // Storage blocked: the choice can't be kept
  }
}

/** The app switches to Stable for the next start by itself (see perfMonitor.ts): not a choice the person made. */
export function switchToStableByItself(): void {
  try {
    localStorage.setItem(KEY, AUTO_STABLE);
  } catch {
    // Storage blocked
  }
}

/** The mode chosen for the next start (may differ from PLAYBACK_MODE until a reload). */
export const chosenPlaybackMode = (): PlaybackMode => read();

// On file pages the standardized context wraps each processor in a blob:null URL,
// which Chrome rejects. Use a native context so the bundled data URLs reach the worklet.
const fromDisk = typeof window !== 'undefined' && window.location.protocol === 'file:' && typeof AudioContext !== 'undefined';
if (typeof window !== 'undefined' && (fromDisk || PLAYBACK_MODE === 'stable')) {
  // The context Tone made when it was imported isn't used: let it go (its clock and audio device)
  const unused = Tone.getContext();
  const stable = PLAYBACK_MODE === 'stable';
  const latencyHint = stable ? 'playback' : 'interactive';
  Tone.setContext(new Tone.Context({
    ...(fromDisk ? { context: new AudioContext({ latencyHint }) } : {}),
    latencyHint,
    lookAhead: stable ? 0.25 : 0.1,
  }), true);
  void (unused as Tone.Context).close?.().catch(() => {});
}
