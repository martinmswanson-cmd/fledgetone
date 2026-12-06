import { grooveFeelById } from './grooveFeels';
import { withFeel } from './drumGroove';
import { mathPattern, MATH_PATTERNS, type MathPatternId } from './mathPatterns';
import { create } from 'zustand';
import { allOrNothing, editStep, songMeterOf, useTimelineStore } from './timelineStore';
import { pastCapsWords } from './songCaps';
import type { Clip, InstrumentKey, NoteEvent } from './timelineTypes';
import { TOTAL_BARS, uid } from './timelineTypes';
import { detectKey, keyOf } from './songKey';
import type { SongKey } from './songKey';
import { accompany, ACCOMP_STYLES, bassFromChords, chordNameIn, chordNotesFor, chordSpans, clipChordSpans, DRUM_STYLES, drummer, drummerFeel, fillBar, harmonize, melodyOf, rollDrums } from './smartTools';
import { addMeasures, isPlainMeter, measureAt, measureCount, meterAt } from '../audio/tempoMap';
import type { Meter } from '../audio/tempoMap';
import type { AccompStyle, BassStyle, ChordStyle, DrumStyle, FillKind } from './smartTools';
import { INSTRUMENTS, isDropKind, isDrumKind } from '../audio/instrumentCatalog';
import { midiOf, nameOf } from './noteTools';
import { melodyVariation, MELODY_VARIATIONS, surprisePair, type MelodyVariation, type VariationPlace } from './melodyVariations';
import { fileMade, type FileMade } from './ownFiles';

/**
 * The store side of the writing helpers (smartTools.ts): each makes or changes one clip, as one
 * undo step, all or nothing: one that would go past the most a song can have does nothing at all
 * (no undo step, the redo history kept) and says so (see allOrNothing).
 */

const tl = () => useTimelineStore.getState();
/** Whether a track plays the Drop pad: its notes are moves on the whole mix, so no generated notes go on it. */
const onDropPad = (trackId: string) => isDropKind(tl().tracks.find((t) => t.id === trackId)?.instrumentKey ?? 'keys');
const newId = () => uid('note');

/** Which smart dialog is open, for which track and bar. */
export const useSmartDialog = create<{
  open: null | { mode: 'chords' | 'chills' | 'build' | 'drummer' | 'accompany' | 'melody' | 'math'; trackId: string; bar: number; clipId?: string; range?: { from: number; to: number }; trackIds?: string[] };
}>(() => ({ open: null }));

/** The song's key, from its notes (C major for a song with none yet). */
export function songKey(): SongKey {
  const s = tl();
  return detectKey(s.clips, s.tracks) ?? keyOf(0, 'major');
}

/** A new note clip on a track, selected (one undo step). Returns its id (null: none, see above). */
export function placeClip(trackId: string, atBar: number, lengthBars: number, notes: NoteEvent[], name: string, named: FileMade = {}): string | null {
  const s = tl();
  if (!s.tracks.some((t) => t.id === trackId)) return null;
  const clip: Clip = {
    id: uid('clip'),
    trackId,
    name,
    ...fileMade(named.nameFromFile),
    startBar: Math.max(1, Math.min(TOTAL_BARS + 1 - lengthBars, atBar)),
    lengthBars,
    notes,
    isSelected: true,
  };
  return editStep(() => {
    useTimelineStore.setState((st) => ({ clips: [...st.clips.map((c) => (c.isSelected ? { ...c, isSelected: false } : c)), clip] }));
    return clip.id;
  }, null);
}

/**
 * A new track right under `afterId`, holding `clip` (one undo step with it). Returns the track's
 * id; false if it would go past the caps (nothing done, a toast says so). `named` marks the
 * track's name as made from a file's or folder's (see ownFiles.ts).
 */
function trackWithClip(afterId: string, instrument: InstrumentKey, name: string, clip: Omit<Clip, 'id' | 'trackId' | 'isSelected'>, named: FileMade = {}): string | false {
  const done = allOrNothing(() => {
    const s = tl();
    s.checkpoint();
    const id = s.addTrack(instrument, name, named);
    // (no room for a track: nothing more, and allOrNothing puts the checkpoint back)
    if (!tl().tracks.some((t) => t.id === id)) return id;
    useTimelineStore.setState((st) => {
      const made = st.tracks.find((t) => t.id === id)!;
      const others = st.tracks.filter((t) => t.id !== id);
      const at = others.findIndex((t) => t.id === afterId) + 1;
      return {
        tracks: at > 0 ? [...others.slice(0, at), made, ...others.slice(at)] : st.tracks,
        clips: [...st.clips.map((c) => (c.isSelected ? { ...c, isSelected: false } : c)), { ...clip, id: uid('clip'), trackId: id, isSelected: true }],
        // (addTrack and this are one step)
        past: st.past.slice(0, -1),
      };
    });
    return id;
  });
  return done.done ? done.value : false;
}

/** A chord progression clip on a track. */
export function makeChordClip(trackId: string, atBar: number, chords: number[][], chordBars: number, style: ChordStyle, key?: SongKey): string | null {
  if (onDropPad(trackId)) return null;
  // A chord lasts chordBars measures as the ruler counts them (three beats a bar in 3/4)
  const map = songMeterOf(tl());
  const { spans, length } = chordSpans(atBar, chords.length, chordBars, map);
  const notes = chordNotesFor(chords, chordBars, style, newId, spans, { map, atBar });
  // Named after one pass of the progression (spelled as the key writes them)
  const names = chords.map((c) => chordNameIn(key, c));
  const period = names.findIndex((_, p) => p > 0 && names.length % p === 0 && names.every((n, i) => n === names[i % p]));
  return placeClip(trackId, atBar, length, notes, names.slice(0, period > 0 ? period : names.length).join(' '));
}

/** A drum part clip on a drum track. */
/** The time signature a drum style is written in at a bar: its own (a waltz's 3/4), else the song's there. */
export function drumMeterAt(style: DrumStyle, atBar: number): Meter {
  const s = tl();
  return DRUM_STYLES.find((d) => d.id === style)?.meter ?? meterAt(atBar, { base: s.meter, points: s.meterPoints });
}

/**
 * A drum part clip on a drum track: `bars` measures of the style. With `setMeter`, a style in a
 * time signature the song isn't in there (a waltz in a 4/4 song) also sets the song's time
 * signature for the clip's span (and back after it), in the same undo step.
 */
export function makeDrumClip(trackId: string, atBar: number, style: DrumStyle, bars: number, intensity: number, fillEvery: number, seed: number, setMeter = false, feelId = ''): string | null {
  const s = tl();
  const meter = drumMeterAt(style, atBar);
  const notes = drummer(style, bars, intensity, fillEvery, seed, newId, meter);
  const length = bars * (meter.num / meter.den);
  const songMeter = meterAt(atBar, { base: s.meter, points: s.meterPoints });
  // (the clip and the time signature changes all or nothing)
  const made = allOrNothing(() => {
    const id = placeClip(trackId, atBar, length, notes, `Drummer ${bars} bars`);
    if (!id) return null;
    const groove = DRUM_STYLES.find((d) => d.id === style)?.groove;
    if (groove) useTimelineStore.setState((st) => ({ clips: st.clips.map((c) => (c.id === id ? { ...c, groove } : c)) }));
    // A measured feel in place of the style's swing (the same undo step): the one picked, else the style's own
    const feelPick = drummerFeel(style, feelId);
    const feel = feelPick && grooveFeelById(feelPick) ? withFeel(groove, { id: feelPick, amount: 1 }) : null;
    if (feel) useTimelineStore.setState((st) => ({ clips: st.clips.map((c) => (c.id === id ? { ...c, groove: feel } : c)) }));
    if (setMeter && (songMeter.num !== meter.num || songMeter.den !== meter.den)) {
      // (placeClip made the undo step: the time signature changes join it)
      const past = tl().past;
      const after = meterAt(atBar + length, { base: s.meter, points: s.meterPoints });
      if (atBar <= 1 + 1e-6) tl().setMeter(meter);
      else tl().addMeterChange(atBar, meter);
      if (atBar + length <= TOTAL_BARS) tl().addMeterChange(atBar + length, atBar <= 1 + 1e-6 ? songMeter : after);
      useTimelineStore.setState({ past });
    }
    return id;
  });
  return made.done ? made.value : null;
}

/** A fill at the end of the bar under `songBar` in a drum clip (one undo step). */
export function fillClipBar(clipId: string, songBar: number, kind: FillKind): boolean {
  const s = tl();
  const clip = s.clips.find((c) => c.id === clipId);
  const track = clip && s.tracks.find((t) => t.id === clip.trackId);
  if (!clip || clip.audio || !track || !isDrumKind(track.instrumentKey)) return false;
  // The measure under `songBar` (a 3/4 measure is shorter than a bar), from the clip's start
  const m = measureAt(songBar, { base: s.meter, points: s.meterPoints });
  const barStart = Math.max(0, m.start - clip.startBar);
  if (barStart >= clip.lengthBars - 1e-6) return false;
  return editStep(() => {
    s.setClipNotes(clipId, fillBar(clip.notes, barStart, kind, clip.lengthBars, newId, true, Math.min(m.length, clip.lengthBars - barStart)));
    return true;
  }, false);
}

/**
 * Roll a drum clip's beat again (smartTools.ts rollDrums): new hats and percussion in the style it
 * sounds like, the kick and snare kept; `row` rolls that drum alone. One undo step.
 */
export function rollClipDrums(clipId: string, row?: string): boolean {
  const s = tl();
  const clip = s.clips.find((c) => c.id === clipId);
  const track = clip && s.tracks.find((t) => t.id === clip.trackId);
  if (!clip || clip.audio || !track || !isDrumKind(track.instrumentKey)) return false;
  const meter = meterAt(clip.startBar, { base: s.meter, points: s.meterPoints });
  return editStep(() => {
    s.setClipNotes(clipId, rollDrums(clip.notes, { lengthBars: clip.lengthBars, seed: (Math.random() * 2 ** 32) >>> 0, newId, meter, ...(row ? { row } : {}) }));
    return true;
  }, false);
}

/**
 * Chords for a melody clip, on a new keys track under it, over the same bars: a chord a bar (half
 * a bar for a clip of two bars or less), a bar being a measure as the ruler counts it. Returns the
 * chord names, or null if the clip has no notes (false: it would go past the caps, nothing done,
 * a toast says so).
 */
export function chordsForMelody(clipId: string, instrument: InstrumentKey = 'keys'): string[] | null | false {
  const s = tl();
  const clip = s.clips.find((c) => c.id === clipId);
  if (!clip || clip.audio) return null;
  const melody = melodyOf(clip.notes, clip.lengthBars);
  if (!melody.length) return null;
  const map = songMeterOf(s);
  const plain = isPlainMeter(map);
  // (In a song not in 4/4 a "bar" is a measure as the ruler counts it: three beats in 3/4)
  const chordBars = (plain ? clip.lengthBars : measureCount(clip.startBar, clip.startBar + clip.lengthBars, map)) <= 2 ? 0.5 : 1;
  const spans = plain ? undefined : clipChordSpans(clip.startBar, clip.lengthBars, chordBars, map);
  const key = songKey();
  const { chords } = harmonize(melody, key, clip.lengthBars, chordBars, spans);
  const notes = chordNotesFor(chords, chordBars, 'sustain', newId, spans).filter((n) => n.startOffset < clip.lengthBars - 1e-6);
  const names = chords.map((c) => chordNameIn(key, c));
  if (trackWithClip(clip.trackId, instrument, 'Chords', { name: names.join(' '), startBar: clip.startBar, lengthBars: clip.lengthBars, notes }) === false) return false;
  return names;
}

/**
 * A bass line under a chord clip, on a new bass track under it. Returns the new track's id, or null
 * if the clip has no notes (false: it would go past the caps, nothing done, a toast says so).
 */
export function bassForChords(clipId: string, style: BassStyle = 'eighths', instrument: InstrumentKey = 'bass'): string | null | false {
  const s = tl();
  const clip = s.clips.find((c) => c.id === clipId);
  if (!clip || clip.audio || !clip.notes.length) return null;
  const meter = meterAt(clip.startBar, songMeterOf(s));
  const notes = bassFromChords(clip.notes, clip.lengthBars, style, newId, 33, meter.num / meter.den);
  if (!notes.length) return null;
  return trackWithClip(clip.trackId, instrument, 'Bass line', { name: 'Bass line', startBar: clip.startBar, lengthBars: clip.lengthBars, notes });
}

/** Notes moved by octaves into an instrument's range (the part as a whole first, then any stragglers). */
export function fitToInstrument(notes: NoteEvent[], instrument: InstrumentKey): NoteEvent[] {
  const def = INSTRUMENTS[instrument];
  if (!def?.range || def.kind === 'drums' || !notes.length) return notes;
  const [lo, hi] = def.range;
  const midis = notes.map((n) => midiOf(n.note));
  let best = 0;
  let bestFit = -1;
  for (const k of [0, 12, -12, 24, -24]) {
    const fit = midis.filter((m) => m + k >= lo && m + k <= hi).length;
    if (fit > bestFit) {
      best = k;
      bestFit = fit;
    }
  }
  return notes.map((n, i) => {
    let m = midis[i] + best;
    while (m > hi && m - 12 >= lo) m -= 12;
    while (m < lo && m + 12 <= hi) m += 12;
    return { ...n, note: nameOf(m) };
  });
}

/**
 * An accompaniment for a chord clip (see ACCOMP_STYLES) on a new track under it, over the same
 * bars, in the song's time signature there. Returns the new track's id, or null if the clip has
 * no chords (false: it would go past the caps, nothing done, a toast says so).
 */
export function accompanyChords(clipId: string, style: AccompStyle, instrument?: InstrumentKey, seed = 1): string | null | false {
  const s = tl();
  const clip = s.clips.find((c) => c.id === clipId);
  if (!clip || clip.audio || !clip.notes.length) return null;
  const meter = meterAt(clip.startBar, { base: s.meter, points: s.meterPoints });
  const def = ACCOMP_STYLES.find((a) => a.id === style)!;
  const key = instrument ?? def.instrument;
  const notes = fitToInstrument(accompany(clip.notes, clip.lengthBars, style, newId, meter, seed), key);
  if (!notes.length) return null;
  return trackWithClip(clip.trackId, key, def.track, { name: def.track, startBar: clip.startBar, lengthBars: clip.lengthBars, notes });
}

/**
 * A variation of a melody clip (see melodyVariations.ts), in the song's key: after it on its track
 * (at the first free spot), in place of its notes, or on a new track under it with the same
 * instrument (a harmony to play along). One undo step. Returns what happened, or null if the clip
 * has no notes.
 */
export function varyMelody(clipId: string, kind: MelodyVariation, place: VariationPlace, seed = 1, inKey?: SongKey): string | null {
  const s = tl();
  const clip = s.clips.find((c) => c.id === clipId);
  const track = clip && s.tracks.find((t) => t.id === clip.trackId);
  if (!clip || !track || clip.audio || !clip.notes.length || isDrumKind(track.instrumentKey) || isDropKind(track.instrumentKey)) return null;
  const key = inKey ?? songKey();
  const meter = meterAt(clip.startBar, { base: s.meter, points: s.meterPoints });
  const visible = clip.notes.filter((n) => n.startOffset >= -1e-6 && n.startOffset < clip.lengthBars - 1e-6);
  const notes = fitToInstrument(melodyVariation(visible, kind, key, clip.lengthBars, meter.num / meter.den, meter.num, seed, newId), track.instrumentKey);
  if (!notes.length) return null;
  const what = kind === 'surprise' ? surprisePair(seed) : MELODY_VARIATIONS.find((v) => v.id === kind)!.name.toLowerCase();
  const name = `${clip.name} (${kind === 'surprise' ? 'variation' : MELODY_VARIATIONS.find((v) => v.id === kind)!.name.toLowerCase()})`;
  // Named after the clip (and the new track after its track): marked as they are (see ownFiles.ts)
  const named = fileMade(clip.nameFromFile);
  // (past the caps: nothing done, and what's said is why)
  const once = (edit: () => void): string | null => {
    const made = allOrNothing(edit, true);
    return made.done ? null : pastCapsWords(made.past);
  };
  if (place === 'replace') {
    return (
      once(() => {
        s.checkpoint();
        s.setClipNotes(clipId, notes);
      }) ?? `The clip is now ${what}`
    );
  }
  if (place === 'track') {
    return (
      once(() => {
        trackWithClip(track.id, track.instrumentKey, `${track.name} ${kind === 'harmony' ? 'harmony' : 'variation'}`, { name, ...named, startBar: clip.startBar, lengthBars: clip.lengthBars, notes }, fileMade(track.nameFromFile));
      }) ?? `${what[0].toUpperCase()}${what.slice(1)} on a new track under "${track.name}"`
    );
  }
  // After it: the first spot on its track where the variation fits
  const others = s.clips.filter((c) => c.trackId === track.id && c.id !== clip.id).sort((a, b) => a.startBar - b.startBar);
  let at = clip.startBar + clip.lengthBars;
  for (const c of others) if (c.startBar < at + clip.lengthBars - 1e-6 && c.startBar + c.lengthBars > at + 1e-6) at = c.startBar + c.lengthBars;
  if (at + clip.lengthBars > TOTAL_BARS + 1 + 1e-6) return 'No room after this clip on its track: try a new track';
  return (
    once(() => {
      placeClip(track.id, at, clip.lengthBars, notes, name, named);
    }) ?? `${what[0].toUpperCase()}${what.slice(1)} at bar ${Math.round(at * 100) / 100}`
  );
}

/** A Math patterns clip (mathPatterns.ts) on a pitched track, in `key`, `bars` long. */
export function makeMathClip(trackId: string, atBar: number, pattern: MathPatternId, key: SongKey, bars: number): string | null {
  if (onDropPad(trackId)) return null;
  // `bars` measures as the ruler counts them (three beats a bar in 3/4)
  const map = songMeterOf(tl());
  const length = addMeasures(atBar, bars, map) - atBar;
  const notes = mathPattern(pattern, { root: key.root, steps: key.steps }, length, newId, { start: atBar, map });
  return placeClip(trackId, atBar, length, notes, MATH_PATTERNS.find((m) => m.id === pattern)?.name ?? 'Math pattern');
}
