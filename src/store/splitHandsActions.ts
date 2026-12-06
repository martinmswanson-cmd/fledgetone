/**
 * The store side of Split hands (splitHands.ts): a piano or keys clip's left hand moved onto a new
 * track right under its own, playing the same sound, so each hand gets its own level, Human, EQ and
 * reverb. The right hand stays where it was. One undo step, all or nothing against the caps.
 */
import { allOrNothing, useTimelineStore } from './timelineStore';
import { isAudioKind, isDropKind, isDrumKind } from '../audio/instrumentCatalog';
import { isMixTrack } from './buses';
import { patternSize } from './patterns';
import { fileMade } from './ownFiles';
import { splitHands, type Hands, type SplitMode } from './splitHands';
import { flattenTakes } from './takes';
import { glueWithSecond, listenersOf, secondPlayer } from './secondPlayer';
import { captureWamStatesNow } from '../audio/wamHost';
import type { Clip } from './timelineTypes';
import { uid } from './timelineTypes';

const tl = () => useTimelineStore.getState();

/** The longest a track's name is (as renameTrack keeps it). */
const MAX_TRACK_NAME = 40;

/** Why a clip can't be split into hands (null: it can). */
export function splitHandsBlocked(clipId: string): string | null {
  const s = tl();
  const clip = s.clips.find((c) => c.id === clipId);
  const track = clip && s.tracks.find((t) => t.id === clip.trackId);
  if (!clip || !track || clip.audio) return 'Only a clip of notes can be split into hands.';
  if (isDrumKind(track.instrumentKey) || isDropKind(track.instrumentKey) || isAudioKind(track.instrumentKey) || isMixTrack(track)) return 'Split hands is for piano and keys parts.';
  if ((clip.takes?.length ?? 0) > 1) return 'This clip has takes: flatten them first.';
  if (patternSize(s.clips, clip.pattern) > 1) return 'This clip is linked to others: Make unique first.';
  if (!clip.notes.length) return 'This clip has no notes to split.';
  return null;
}

/**
 * The tracks listening to the clip's track (a Pump following its notes, a plugin's sidechain): after
 * the split they hear only the right hand (for the dialog to say so).
 */
export function splitHandsListeners(clipId: string): string[] {
  const s = tl();
  const trackId = s.clips.find((c) => c.id === clipId)?.trackId;
  return trackId ? listenersOf(s.tracks, trackId) : [];
}

/** What the clip's notes would split into (for the dialog's counts), or null if it can't be split. */
export function previewHands(clipId: string, mode: SplitMode, at?: number): Hands | null {
  const clip = tl().clips.find((c) => c.id === clipId);
  return clip && !splitHandsBlocked(clipId) ? splitHands(clip.notes, mode, at) : null;
}

/**
 * Split a clip's hands (see splitHands.ts): `mode` 'at' splits at the MIDI note `at` (absent: the
 * suggested one), 'hands' follows the hands. The left hand goes on a new track right under the
 * clip's, named "<track> LH", in a clip over the same bars (its pedal and other lanes, swing and
 * steps copied); the right hand stays in the clip. One undo step. Returns the new track's id and
 * how many notes each hand got; a string saying why nothing was done; or false if it would go past
 * the caps (nothing done, a toast says so). A plugin's knobs are read first where they can be at
 * once (built-in ones; the dialog waits for the others), so both hands play what was just turned.
 */
export function splitHandsToTrack(clipId: string, mode: SplitMode, at?: number): string | false | { trackId: string; left: number; right: number } {
  const blocked = splitHandsBlocked(clipId);
  if (blocked) return blocked;
  captureWamStatesNow();
  const s = tl();
  const clip = s.clips.find((c) => c.id === clipId)!;
  const source = s.tracks.find((t) => t.id === clip.trackId)!;
  const { left, right } = splitHands(clip.notes, mode, at);
  if (!left.length) return 'Every note is in the right hand: try a lower split note.';
  if (!right.length) return 'Every note is in the left hand: try a higher split note.';
  const done = allOrNothing(() => {
    s.checkpoint();
    const id = tl().addTrack(source.instrumentKey, `${source.name.slice(0, MAX_TRACK_NAME - 3)} LH`, fileMade(source.nameFromFile));
    // (no room for a track: nothing more, and allOrNothing puts the checkpoint back)
    if (!tl().tracks.some((t) => t.id === id)) return id;
    useTimelineStore.setState((st) => {
      const from = st.tracks.find((t) => t.id === source.id) ?? source;
      const made = secondPlayer(st.tracks.find((t) => t.id === id)!, from);
      const others = st.tracks.filter((t) => t.id !== id);
      const under = others.findIndex((t) => t.id === source.id) + 1;
      const tracks = under > 0 ? [...others.slice(0, under), made, ...others.slice(under)] : [...others, made];
      // The left hand's clip: the clip over the same bars (its lanes, swing and steps), not linked, no takes
      const leftClip: Clip = {
        ...structuredClone(clip),
        id: uid('clip'),
        trackId: id,
        name: `${clip.name} LH`,
        notes: left,
        isSelected: true,
      };
      delete leftClip.pattern;
      delete leftClip.takes;
      delete leftClip.comp;
      // (A take folder of one take is just a clip: its take, both hands, would bring the left hand
      // back into it when its end is drawn out again or it's recorded over)
      const rightClip = (c: Clip): Clip => flattenTakes({ ...c, notes: right, isSelected: false });
      // (Glue on: what it changed on the track is changed on the new one too, so off puts both back)
      const glue = st.master.glueMix && glueWithSecond(st.master.glueMix, source.id, id);
      return {
        tracks,
        clips: [...st.clips.map((c) => (c.id === clipId ? rightClip(c) : c.isSelected ? { ...c, isSelected: false } : c)), leftClip],
        ...(glue && glue !== st.master.glueMix ? { master: { ...st.master, glueMix: glue } } : {}),
        // (addTrack and this are one step)
        past: st.past.slice(0, -1),
      };
    });
    return id;
  });
  return done.done ? { trackId: done.value, left: left.length, right: right.length } : false;
}
