/**
 * The store side of the Glissando tool (glissando.ts): works out what a sweep plays over from the
 * song (its tempo and meter, the key, the chord sounding where the sweep starts, the instrument's
 * range) and adds the notes to the clip as one undo step. The dialog (GlissandoDialog.tsx) calls it.
 */
import { editStep, songMeterOf, songTempo, useTimelineStore } from './timelineStore';
import { durationToBars, formatBarPosition, uid } from './timelineTypes';
import { detectKey } from './songKey';
import { isPitched } from './keyChange';
import { midiOf, nameOf, type Scale } from './noteTools';
import { chordTones, glissando, sweepBlocked, sweepStart, type GlissPlace, type GlissSettings } from './glissando';
import { INSTRUMENTS, type InstrumentKey } from '../audio/instrumentCatalog';
import { hashSeed } from '../audio/human';

const tl = () => useTimelineStore.getState();

/** The scale a sweep runs over: the piano roll's, when one is set there, else the song's key from its notes (C major with none). */
export function glissScale(rollScale: Scale | null | undefined): Scale {
  if (rollScale) return rollScale;
  const s = tl();
  const key = detectKey(s.clips, s.tracks);
  return key ? { root: key.root, id: key.mode } : { root: 0, id: 'major' };
}

/** The notes a sweep works from: the ones with these ids, or with none, all the clip's notes inside it. */
export function glissNotes(clipId: string, noteIds: readonly string[]) {
  const clip = tl().clips.find((c) => c.id === clipId);
  if (!clip) return [];
  if (noteIds.length) {
    const ids = new Set(noteIds);
    return clip.notes.filter((n) => ids.has(n.id));
  }
  return clip.notes.filter((n) => n.startOffset >= -1e-6 && n.startOffset < clip.lengthBars - 1e-6);
}

/** Why a sweep can't go on this instrument, or null when it can (see sweepBlocked). */
export function glissBlocked(key: InstrumentKey): string | null {
  const def = INSTRUMENTS[key];
  return def ? sweepBlocked(def) : null;
}

/** A pitched instrument's lowest and highest notes, for the clip's track. */
export function glissRange(clipId: string): readonly [number, number] {
  const s = tl();
  const clip = s.clips.find((c) => c.id === clipId);
  const track = clip && s.tracks.find((t) => t.id === clip.trackId);
  return (track && INSTRUMENTS[track.instrumentKey]?.range) ?? [0, 127];
}

/** The pitches of every note sounding at song bar `bar` on a pitched track (a chord to sweep over). */
function soundingAt(bar: number): number[] {
  const s = tl();
  const pitchedTracks = new Set(s.tracks.filter((t) => isPitched(t.instrumentKey)).map((t) => t.id));
  const out: number[] = [];
  for (const c of s.clips) {
    if (c.audio || !pitchedTracks.has(c.trackId)) continue;
    const at = bar - c.startBar;
    if (at < -1e-6 || at >= c.lengthBars) continue;
    for (const n of c.notes) {
      if (n.startOffset <= at + 1e-6 && n.startOffset + durationToBars(n.duration) > at + 1e-6) out.push(midiOf(n.note));
    }
  }
  return out.filter(Number.isFinite);
}

/**
 * Write a sweep into the clip, from the notes with `noteIds` (none: the whole clip), as one undo
 * step. Gives the words to show: what it wrote, or why it wrote nothing.
 */
export function writeGlissando(clipId: string, noteIds: readonly string[], settings: GlissSettings, rollScale?: Scale | null): { done: boolean; message: string } {
  const s = tl();
  const clip = s.clips.find((c) => c.id === clipId);
  const track = clip && s.tracks.find((t) => t.id === clip.trackId);
  if (!clip || !track || clip.audio) return { done: false, message: 'Pick a clip of notes first.' };
  if (!isPitched(track.instrumentKey)) return { done: false, message: 'A glissando needs a pitched instrument (a harp, piano, bells...).' };
  const blocked = glissBlocked(track.instrumentKey);
  if (blocked) return { done: false, message: blocked };
  const selected = glissNotes(clipId, noteIds);
  const start = sweepStart(selected, settings.ends);
  if (!start) return { done: false, message: 'Select a note to sweep from first.' };
  const scale = glissScale(rollScale);
  const meter = songMeterOf(s);
  const place: GlissPlace = {
    clipStart: clip.startBar,
    clipLength: clip.lengthBars,
    tempo: songTempo(s),
    meter,
    scale,
    chord: settings.noteSet === 'chord' ? chordTones([...soundingAt(clip.startBar + start.startOffset), midiOf(start.note)], midiOf(start.note), scale) : [],
    range: glissRange(clipId),
    seed: hashSeed(`${clip.id}|${start.startOffset}|${start.note}|${settings.top}`),
  };
  const r = glissando(selected, settings, place, () => uid('note'));
  if (typeof r === 'string') return { done: false, message: r };
  const added = editStep(() => {
    tl().setClipNotes(clip.id, [...clip.notes, ...r.notes]);
    return true;
  }, false);
  if (!added) return { done: false, message: '' };
  // Between two notes and down, the sweep lands on a selected note; else on the last note it wrote
  const landingNote = settings.ends === 'between' ? sweepEnd(selected) : settings.direction === 'down' ? start.note : r.notes[r.notes.length - 1]?.note;
  const where = formatBarPosition(clip.startBar + r.landing, meter);
  // (the notes it wrote: the sweep's ends are often notes that were there already)
  const n = r.notes.length;
  return {
    done: true,
    message: `${n} note${n === 1 ? '' : 's'} swept into ${landingNote ?? nameOf(midiOf(start.note))} at bar ${where}${r.fitted ? (settings.ends === 'between' ? ', spread over the time between them' : ", squeezed in after the clip's start") : ''}, ${Math.round(r.perSecond)} a second`,
  };
}

/** The note a between-two-notes sweep lands on: the latest selected note's pitch. */
function sweepEnd(selected: ReturnType<typeof glissNotes>): string | undefined {
  const pitched = selected.filter((n) => Number.isFinite(midiOf(n.note)));
  return [...pitched].sort((a, b) => b.startOffset - a.startOffset || midiOf(b.note) - midiOf(a.note))[0]?.note;
}
