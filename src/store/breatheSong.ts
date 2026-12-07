/**
 * What Breathe works on in a song: the stretch (the loop, or the whole song when the loop is off)
 * and where its phrases end, every 4 or 8 measures, at the section markers, or where the music
 * rests (the selected track's notes, or every pitched track's). breathe.ts writes the tempo; the
 * store's breatheTempo and the Breathe dialog's preview both start here, so they agree.
 */
import { isAudioKind, isDropKind, isDrumKind, isFxKind } from '../audio/instrumentCatalog';
import type { MeterMap } from '../audio/tempoMap';
import { isMixTrack } from './buses';
import { phraseEndsAt, phraseEndsFromNotes, type BreatheEnds, type BreatheOptions } from './breathe';
import { durationToBars, type Clip, type LoopRegion, type Marker, type NoteEvent, type Track } from './timelineTypes';

/** How to breathe, as the menu and the dialog ask for it: the stretch and the phrase ends come from the song. */
export interface BreatheChoice {
  /** Measures in a phrase, when phrases end every so many measures */
  phrase: number;
  /** How much slower at a phrase's end (0.1: 10% slower) */
  amount: number;
  /** Where phrases end (absent: every `phrase` measures, as the quick menu items do) */
  ends?: BreatheEnds;
  recover?: number;
  easeBars?: number;
  ritardando?: boolean;
  replace?: boolean;
}

/** The parts of the song Breathe reads. */
export interface BreatheSong {
  clips: readonly Clip[];
  tracks: readonly Track[];
  markers: readonly Marker[];
  loopRegion: LoopRegion;
  selectedTrackId: string | null;
}

/** Where Breathe works: the loop when it's on, else from bar 1 to the end of the last clip. */
export function breatheStretch(song: Pick<BreatheSong, 'clips' | 'loopRegion'>): { from: number; to: number } {
  if (song.loopRegion.enabled) return { from: song.loopRegion.inBar, to: song.loopRegion.outBar };
  return { from: 1, to: song.clips.reduce((m, c) => Math.max(m, c.startBar + c.lengthBars), 1) };
}

/** A track that plays notes with a pitch: not drums, sound effects, drops, buses or audio. */
const pitched = (t: Track) => {
  const k = t.instrumentKey;
  return !isDrumKind(k) && !isFxKind(k) && !isDropKind(k) && !isAudioKind(k) && !isMixTrack(t);
};

/** The notes of `tracks` heard between `from` and `to`, placed in song bars. */
function notesOf(song: Pick<BreatheSong, 'clips'>, tracks: readonly Track[], from: number, to: number): Pick<NoteEvent, 'startOffset' | 'duration'>[] {
  const ids = new Set(tracks.map((t) => t.id));
  const out: Pick<NoteEvent, 'startOffset' | 'duration'>[] = [];
  for (const c of song.clips) {
    if (!ids.has(c.trackId) || c.audio) continue;
    for (const n of c.notes) {
      // (Notes trimmed off the clip's ends aren't heard)
      if (n.startOffset < 0 || n.startOffset >= c.lengthBars) continue;
      const at = c.startBar + n.startOffset;
      const bars = Math.min(durationToBars(n.duration), c.lengthBars - n.startOffset);
      if (at < to && at + bars > from) out.push({ startOffset: at, duration: `${bars}m` });
    }
  }
  return out;
}

/**
 * The track whose rests Breathe follows: the selected track when it's a pitched one with notes in
 * the stretch (the melody, say), else none, and every pitched track that's heard is followed together.
 */
export function restTrack(song: BreatheSong): Track | null {
  const { from, to } = breatheStretch(song);
  const t = song.tracks.find((x) => x.id === song.selectedTrackId);
  return t && pitched(t) && notesOf(song, [t], from, to).length ? t : null;
}

/** The options for breathe(): the stretch, and the phrase ends found the chosen way. A message if there are none to find. */
export function breatheOptions(song: BreatheSong, meter: MeterMap, choice: BreatheChoice): BreatheOptions | string {
  const { from, to } = breatheStretch(song);
  const { phrase, amount, ends, recover, easeBars, ritardando, replace } = choice;
  // (Only what was asked for: the quick menu items' four write exactly what they always did)
  const opts: BreatheOptions = {
    from,
    to,
    phrase,
    amount,
    ...(recover !== undefined ? { recover } : {}),
    ...(easeBars !== undefined ? { easeBars } : {}),
    ...(ritardando !== undefined ? { ritardando } : {}),
    ...(replace !== undefined ? { replace } : {}),
  };
  if (ends === 'markers') {
    // (Section markers: hit points are locked to a moment of a video, not to the music's form)
    const found = phraseEndsAt(song.markers.filter((m) => m.anchor === 'bar').map((m) => m.bar), from, to, meter);
    if (!found.length) return 'There are no section markers in there to end phrases on: add one where each section starts (M), or pick another way.';
    return { ...opts, ends: found };
  }
  if (ends === 'rests') {
    const own = restTrack(song);
    const tracks = own ? [own] : song.tracks.filter((t) => pitched(t) && !t.isMuted);
    const found = phraseEndsFromNotes(notesOf(song, tracks, from, to), from, to, meter);
    if (!found.length) return `The music doesn't rest in there${own ? ` on ${own.name}` : ''} (a quarter note or more between phrases): pick every 4 or 8 measures instead.`;
    return { ...opts, ends: found };
  }
  return opts;
}
