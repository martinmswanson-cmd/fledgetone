/**
 * The store side of Orchestrate (orchestrate.ts): a piano or keys clip spread across orchestral
 * sections, each on a new track under the clip's (in a folder of their own), with a clip over the
 * same bars. The piano's clip is left as it was; the piano can be muted, and the sections can swell
 * into each phrase on the mod wheel. One undo step, all or nothing against the caps.
 */
import { allOrNothing, useTimelineStore } from './timelineStore';
import { isAudioKind, isDropKind, isDrumKind } from '../audio/instrumentCatalog';
import { isMixTrack } from './buses';
import { groupTracks } from './folders';
import { ENSEMBLES, orchestrate, type Ensemble, type OrchestratedPart } from './orchestrate';
import { swellLane } from './swell';
import type { Clip, Track, TrackFolder } from './timelineTypes';
import { uid } from './timelineTypes';

const tl = () => useTimelineStore.getState();

/** How deep the swells are (as the starters' string pads swell: about halfway). */
const SWELL_DEPTH = 0.5;

/** Orchestrate's choices (see the dialog). */
export interface OrchestrateChoice {
  ensemble: Ensemble;
  /** Play every note as the piano does, instead of holding repeated chords */
  keepRhythm?: boolean;
  /** A swell on the mod wheel over each phrase */
  swell?: boolean;
  /** Mute the piano's track */
  mutePiano?: boolean;
}

/** Why a clip can't be orchestrated (null: it can). */
export function orchestrateBlocked(clipId: string): string | null {
  const s = tl();
  const clip = s.clips.find((c) => c.id === clipId);
  const track = clip && s.tracks.find((t) => t.id === clip.trackId);
  if (!clip || !track || clip.audio) return 'Only a clip of notes can be orchestrated.';
  if (isDrumKind(track.instrumentKey) || isDropKind(track.instrumentKey) || isAudioKind(track.instrumentKey) || isMixTrack(track)) return 'Orchestrate is for piano and keys parts.';
  if (!clip.notes.length) return 'This clip has no notes to orchestrate.';
  return null;
}

/** The parts a clip would be spread into (for the dialog's counts), or null if it can't be. */
export function previewOrchestra(clipId: string, choice: OrchestrateChoice): OrchestratedPart[] | null {
  const clip = tl().clips.find((c) => c.id === clipId);
  if (!clip || orchestrateBlocked(clipId)) return null;
  return orchestrate(clip.notes, { ensemble: choice.ensemble, keepRhythm: choice.keepRhythm, sustain: clip.expression?.sustain, clipLength: clip.lengthBars, newId: () => 'preview' });
}

/**
 * Orchestrate a clip (see orchestrate.ts): each section on a new track right under the clip's
 * track (after its folder, if it's in one), all in a new folder named after the ensemble, each with
 * a clip over the same bars (the clip's swing kept; with `swell`, a mod wheel swell over each
 * phrase). With `mutePiano` the clip's track is muted. One undo step. Returns the new tracks' ids;
 * a string saying why nothing was done; or false if it would go past the caps (nothing done, a
 * toast says so).
 */
export function orchestrateClip(clipId: string, choice: OrchestrateChoice): string | false | { trackIds: string[]; folderId: string } {
  const blocked = orchestrateBlocked(clipId);
  if (blocked) return blocked;
  const s = tl();
  const clip = s.clips.find((c) => c.id === clipId)!;
  const source = s.tracks.find((t) => t.id === clip.trackId)!;
  const parts = orchestrate(clip.notes, { ensemble: choice.ensemble, keepRhythm: choice.keepRhythm, sustain: clip.expression?.sustain, clipLength: clip.lengthBars, newId: () => uid('note') });
  if (!parts.length) return 'This clip has no notes to orchestrate.';
  const done = allOrNothing(() => {
    tl().checkpoint();
    // (the checkpoint is this step's only undo entry: each new track would push one of its own)
    const past = tl().past;
    const ids: string[] = [];
    for (const part of parts) {
      const id = tl().addTrack(part.instrument, part.name);
      // (no room for a track: nothing more, and allOrNothing puts everything back)
      if (!tl().tracks.some((t) => t.id === id)) return null;
      ids.push(id);
    }
    const folder: TrackFolder = { id: uid('folder'), name: ENSEMBLES.find((e) => e.id === choice.ensemble)?.label ?? 'Orchestra', color: tl().tracks.find((t) => t.id === ids[0])!.color };
    useTimelineStore.setState((st) => {
      const made = new Map(st.tracks.filter((t) => ids.includes(t.id)).map((t) => [t.id, t]));
      const others = st.tracks.filter((t) => !made.has(t.id)).map((t): Track => (t.id === source.id && choice.mutePiano ? { ...t, isMuted: true } : t));
      const section = parts.map((part, i): Track => {
        const t = made.get(ids[i])!;
        return part.volume ? { ...t, volume: part.volume } : t;
      });
      const under = others.findIndex((t) => t.id === source.id) + 1;
      const placed = under > 0 ? [...others.slice(0, under), ...section, ...others.slice(under)] : [...others, ...section];
      const clips = parts.map((part, i): Clip => ({
        id: uid('clip'),
        trackId: ids[i],
        name: part.name,
        startBar: clip.startBar,
        lengthBars: clip.lengthBars,
        notes: part.notes,
        isSelected: i === 0,
        ...(clip.groove ? { groove: structuredClone(clip.groove) } : {}),
        ...(choice.swell ? { expression: { mod: swellLane(undefined, part.notes, 'swell', SWELL_DEPTH) } } : {}),
      }));
      return {
        // (in a folder of their own, together under the piano: after its folder when it's in one)
        tracks: groupTracks(placed, new Set(ids), folder),
        clips: [...st.clips.map((c) => (c.isSelected ? { ...c, isSelected: false } : c)), ...clips],
        selectedTrackId: ids[0],
        past,
      };
    });
    return { trackIds: ids, folderId: folder.id };
  });
  if (!done.done) return false;
  return done.value ?? false;
}
