/** Stem and game layer selection shared by the export dialog and offline renderer. */
import type { Clip, Track } from '../store/timelineTypes';
import { audibleIds } from '../store/buses';
import { isDropTrack } from '../store/dropMoves';

interface Range {
  tracks: readonly Track[];
  clips: readonly Pick<Clip, 'trackId' | 'startBar' | 'lengthBars'>[];
  startBar: number;
  endBar: number;
  runInFrom?: number;
}

/** Tracks with clips inside the requested range, in timeline order. */
export function stemTracks(opts: Range): Track[] {
  const used = new Set(opts.clips.filter((c) => c.startBar < opts.endBar && c.startBar + c.lengthBars > opts.startBar).map((c) => c.trackId));
  const heard = audibleIds(opts.tracks);
  return opts.tracks.filter((t) => heard.has(t.id) && used.has(t.id) && !isDropTrack(t));
}

/**
 * The export dialog and the renderer must agree on which tracks to try. Game layers span
 * both files. Ordinary stems can start in the run-in, then renderStems discards any whose
 * sound has died away before the requested range. Seamless loops have no run-in.
 */
export function stemCandidates(opts: Range, includeIntro = false): Track[] {
  const startBar = includeIntro ? 1 : Math.min(opts.startBar, opts.runInFrom ?? opts.startBar);
  return stemTracks({ ...opts, startBar });
}
