/**
 * Note clips to Transport events. createClipSchedule plays every note clip on a Transport (one
 * event per tick that has notes, shared by all clips and tracks, updated incrementally as clips
 * change), live and in exports; each note group goes to its track's instrument, looked up when it
 * plays. Also applies the loop region, tempo and swing to the live Transport (syncTransport).
 */
import { isDropTrack } from '../store/dropMoves';
import * as Tone from 'tone';
import { liveContext, liveTransport } from './liveContext';
import { applyTempoAt, barToSeconds, barToTicks, getLiveTempo, getSongMeter, noteLateness, scheduleTempo, setLiveTempo, swungNotes, ticksToBar } from './transport';
import type { Tempo } from './transport';
import { safely } from './instruments';
import type { PlayableNote, TrackInstrument, VoiceControl } from './instruments';
import { getLiveClipBus, onClipBusRebuilt, onInstrumentGone, onLiveNote, onTrackHeardAgain, onVoicesLetGo, pumpOnKick, pumpOnTrack, releaseAllLiveVoices, scheduledInstrument, songNotes, trackActivity } from './liveTracks';
import { releaseAuditionSamplers } from './samplers/samplerManager';
import { liveMix } from './engine';
import { createAudioClipSchedule } from './audioClipSchedule';
import type { AudioClipSchedule } from './audioClipSchedule';
import type { Clip, ClipGroove, DrumHit, InstrumentKey, LoopRegion, NoteEvent, Track, TrackFx } from '../store/timelineTypes';
import { clipHasConditions, clipRuns, isConditional, notePlays, ownClipId, passOf, type ClipRun } from '../store/noteChance';
import { INSTRUMENTS, pumpHitOf } from './instrumentCatalog';
import { detuned, noteDrift, noteSeed } from './human';
import { atSongPlace } from './songPlace';
import { humanVelocities, takesFollowPlaces, takesKind, trackTakes, type GroupTakes, type SongItem } from './takeTurns';
import { pitchCents, pitchEvents, sustainNotes, type PitchEvent } from '../store/expression';
import { chainSound, chordGlideSupport, glideChains, type GlideChain } from '../store/chordGlide';
import { isExpressive, noteStepper, type NoteStepper } from '../store/noteExpression';
import { durationToBars, playableDuration } from '../store/timelineTypes';
import { feelVelocity } from '../store/drumGroove';
import { drumRoleOf, feelNote, feelOf, feelPos, melodicRoleOf, type GrooveRole } from '../store/grooveFeels';
import { isPlainMeter, secondsBetween, type MeterMap } from './tempoMap';
import { padOfNote } from '../store/sampleKits';
import { feelPartOf } from './mixCheck';
import { pumpKitsOf } from '../store/freeze';
import { clipCcEvents, heldCcAt, type CcEvent } from './ccHold';
import { bendTailSeconds } from './auditionMath';
import { maxOf } from '../support/minMax';
import { FEED_AHEAD, FEED_EVERY } from './bendFeed';
import { FEED_START, createAllowance, createBendWindow, curveAt, fixedCurve, stepAfter, steppedCurve, type BendCurve, type BendWindow } from './bendWindow';

export { DRUM_NOTES } from './instruments';

/** Notes of one clip that start together with the same length (one chord / drum hit). */
interface NoteGroup {
  trackId: string;
  notes: PlayableNote[];
  /** A pitch bend / vibrato event of the clip's expression lanes instead of notes (see expression.ts) */
  pitch?: PitchEvent;
  /** A controller lane's value instead of notes (plugins get it as MIDI) */
  cc?: { cc: number; value: number };
  /** Each note's Human seed (see human.ts), in step with `notes` */
  seeds: number[];
  /** Swing plays it late (see swungNotes). */
  swung: boolean;
  /** The clip's own swing, in place of the song's */
  groove?: ClipGroove;
  /** Its row's own swing, in place of the clip's and the song's (see drumGroove.ts) */
  rowSwing?: { swing: number; grid: 8 | 16 };
  /** Its row plays early (negative) or late by this share of a 16th */
  shift?: number;
  /**
   * Notes that play only some of the time (see noteChance.ts): each note's chance and condition,
   * in step with `notes` (absent when every note always plays), and its clip, for the pass
   */
  conds?: Array<Pick<NoteEvent, 'chance' | 'cond'> | null>;
  clipId?: string;
  /**
   * As it plays, on a track whose instrument plays takes in turn or strums: each note's turns, in
   * step with `notes`, and which way a chord is strummed (see takeTurns.ts)
   */
  turns?: GroupTakes['turns'];
  down?: boolean;
  /**
   * Glide between chords (see chordGlide.ts): the notes of the group a gliding voice can play
   * instead, each with its key (`clip id:note id`): left out where a voice gliding into it is
   * sounding (see voiced), played as written otherwise (where the instrument doesn't glide, or
   * where playback began on it, the voice's last note)
   */
  chained?: ReadonlyMap<PlayableNote, string>;
  /**
   * A group of gliding voices instead, each starting at one of its notes, in step with `notes`
   * (each the voice's note there, as written): played only where the track's instrument glides,
   * each only if the voice isn't sounding already (begun at an earlier note: see voiced)
   */
  chains?: GlideStart[];
  /** Gliding voices as they play (see glided): each drifts by its own seed when the track's Human insert is on */
  voices?: true;
}

/** A gliding voice from one of its notes on (see NoteGroup.chains). */
interface GlideStart {
  chain: GlideChain;
  /** Which of its notes it starts at */
  from: number;
  /** Its notes from there on, each as `clip id:note id` (see voiced) */
  keys: string[];
  /** The clip's start (song bar) and its glide setting */
  clipStart: number;
  glide: NonNullable<Clip['glide']>;
  /** How loud each of its notes plays: its chord's loudest, as the chord synths play a chord */
  loud: ReadonlyMap<NoteEvent, number>;
  /**
   * Each of its notes' group, tick and Human seeds (its own, and its group's first: the drift of a
   * group played together), so each glide starts where that note would sound as written
   */
  parts: ReadonlyMap<NoteEvent, { group: NoteGroup; tick: number; seed: number; groupSeed: number }>;
  clipId: string;
}

/** A track's Human settings while they're on, and whether its notes can be detuned. */
interface HumanFeel {
  human: TrackFx['human'];
  pitched: boolean;
  /** Notes that start together stay together (one drift for the group) */
  together: boolean;
}

/**
 * Instruments whose notes are pitches. Drum kits, the FX hits and the slicer read a note name as
 * "which sound", so Human leaves their pitch alone (their timing and dynamics still drift).
 */
const PITCHED_KINDS = new Set(['synth', 'sampled', 'custom']);
/**
 * Instruments that play a group of notes as one thing: the one-note-at-a-time basses and leads
 * (the loudest note of a chord wins, and overlapping 808 notes slide) and the drum kits (an open
 * hat chokes the closed one). Pulling their notes apart would change what plays.
 */
const TOGETHER_KEYS = new Set(['bass', 'subBass', 'bass808', 'lead', 'wobbleBass', 'growlBass', 'reeseBass']);

/** How often a note's own bend and pressure are sent while they move (seconds). */
const NOTE_STEP_SECONDS = 0.004;
/** Seconds before a note's start its instrument's held bend goes back (so the note starts on it; as liveTracks.ts does it). */
const BACK_BEFORE_NOTE = 0.001;
/** A note's own bend this close to centre is at rest: a clip's bend has the instrument there (cents). */
const REST_CENTS = 0.01;

/** A clip's note groups by absolute tick, worked out once per version of the clip. */
interface ClipEntry {
  clip: Clip;
  /** The part its feel plays it as (see grooveFeels.ts): 'drums' reads each note's row, 'rack:...' each pad's part */
  role?: FeelPart;
  /** The song's meter its feel was placed in (a feel's steps count from each measure's start) */
  meter?: MeterMap;
  groups: Array<[tick: number, group: NoteGroup]>;
  /** Its controller lanes' values, as they're sent (see ccHold.ts) */
  ccs: CcEvent[];
  /** Whether its expression lanes bend (not only the mod wheel's dynamics) */
  bends: boolean;
}

/** A note with its own bend on an instrument that bends as a whole (see playExpressive). */
interface BentNote {
  trackId: string;
  instrument: TrackInstrument;
  start: number;
  /** Its end (or where it stopped holding its bend: its instrument's next note after a jump) */
  end: number;
  /**
   * Until when its bend stays with it after its end, through its release (an instrument bending as
   * a whole would otherwise play the tail of a bent note unbent): its end and its track's tail (see
   * bendTailSeconds), or sooner where its instrument's next note begins (see backBefore) or a
   * clip's bend off rest takes over. Where another note's bend takes over at its end: its end.
   */
  until: number;
  /** Where the song's bend after its release was sent, ahead (undefined: none) */
  backAt?: number;
  /** Its bend over its length (audio time, cents; live, worked out as it's needed: see bendWindow.ts) */
  steps: BendCurve;
  /** Where the song jumped away while it sounded: its bend stays as it was there */
  cut?: number;
  /** An export's: an earlier note's curve with its steps at the very same times (see playExpressive) */
  sameTimes?: BendCurve;
}

/** A note on a voice of its own (see playExpressive): its steps, those given to its voice so far, and its end. */
interface VoiceFeed {
  /** Its instrument's (forgotten with it, see ClipSchedule.forget) */
  instrument: TrackInstrument;
  voice: VoiceControl;
  /** Its bend and pressure steps (bars into the note), worked out as they're given */
  steps: NoteStepper;
  /** The first not yet given */
  next: number;
  /** Its start and seconds per bar (audio time) */
  time: number;
  spb: number;
  end: number;
  /** Live: the steps up to here have been given */
  to: number;
  /** Live: its pressure doesn't move, so it's given with its first step only (each one given costs the more the more it has) */
  still: boolean;
}

/** The part a clip's feel plays it as: one part, each drum row its own, or a Drum Rack's pads' parts (comma-separated, pad by pad). */
type FeelPart = GrooveRole | 'drums' | `rack:${string}`;

export interface ClipSchedule {
  /** Bring the Transport in line with the timeline. Cheap when little has changed. */
  update: (tracks: Track[], clips: Clip[]) => void;
  /** How far before its tick the earliest note pushed early (a feel, or a row's own shift) plays, in 16ths (0: none early) */
  earliest: () => number;
  /**
   * Set each track's controllers to their values at `bar` in a playback of the whole song (the
   * last value any of its clips sent before it, ended or not; at rest where none has: see
   * ccHold.ts), since a lane is sent only where its value changes. The schedule does this itself
   * whenever its Transport starts, moves or loops back; a render calls it too, before it starts,
   * so the plugins are set in time. Each track's bend too, as the song has it there (a note with
   * its own bend still sounding keeps it; else its clips' bend lane there, else centre), so a bend
   * from where the song was doesn't carry on where it plays now.
   */
  hold: (bar: number, time: number) => void;
  /**
   * The same for one track, where its Transport is at `time`, if it's playing: for a track heard
   * again (unmuted, its solo changed) or a plugin that has just loaded, which missed the values
   * sent meanwhile. A note with its own bend still sounding on it keeps that bend.
   */
  holdTrack: (trackId: string, time: number) => void;
  /** Every voice has been let go (Stop, Pause, Free memory): no note played so far sounds on, nor keeps its bend at a hold point. */
  letGo: () => void;
  /** `instrument` plays a note at `time` from outside the song (played live): a song note ringing on with its bend lets go of it (see BentNote.until). */
  letGoTail: (instrument: TrackInstrument, time: number) => void;
  /** `instrument` is gone (its track deleted, or given another instrument): its notes and the bends still to give it are forgotten. */
  forget: (instrument: TrackInstrument) => void;
  /**
   * Work out the takes of one track whose takes are out of date (see takesOf). True if one was
   * worked out; false when every track's are up to date.
   */
  workOutTakes: () => boolean;
  dispose: () => void;
}

function groupClipNotes(clip: Clip, role?: FeelPart, meter?: MeterMap): ClipEntry['groups'] {
  // Notes hidden by a trim don't play; the sustain pedal holds the ones let go while it's down
  const notes = sustainNotes(
    clip.notes.filter((note) => note.startOffset >= -1e-6 && note.startOffset < clip.lengthBars - 1e-6),
    clip.expression?.sustain,
    clip.lengthBars
  );
  const ticks = notes.map((note) => barToTicks(clip.startBar + note.startOffset));
  const groove = clip.groove && clip.groove.swing > 0 ? clip.groove : undefined;
  const clipStart = barToTicks(clip.startBar);
  // Which notes swing is decided by where they're written: a note begun again part way through,
  // by a render (auditionMath.ts restartHeldNotes), counts where it really begins, so the clip
  // swings as in the whole song, and isn't moved itself (it was struck before the render)
  const placed = notes.some((n) => n.heldFrom !== undefined) ? notes.map((n, i) => (n.heldFrom !== undefined ? barToTicks(n.heldFrom) : ticks[i])) : ticks;
  const swungAt = (at: readonly number[], grid: 8 | 16, which?: readonly number[]) => {
    const flags = swungNotes(at, clipStart, liveTransport.PPQ, grid);
    return placed === ticks ? flags : flags.map((f, k) => f && notes[which ? which[k] : k].heldFrom === undefined);
  };
  const swung = clip.groove && !groove ? ticks.map(() => false) : swungAt(placed, groove?.grid ?? 16);
  // Rows with a swing of their own swing by their own notes (a roll on the hats keeps only the hats' 8th straight)
  const rows = clip.groove?.rows;
  const rowSwing = new Map<string, { swing: number; grid: 8 | 16 }>();
  if (rows) {
    for (const [row, feel] of Object.entries(rows)) {
      if (feel.swing === undefined) continue;
      const own = { swing: feel.swing, grid: feel.grid ?? clip.groove?.grid ?? 16 };
      rowSwing.set(row, own);
      const mine = notes.flatMap((n, i) => (n.note === row ? [i] : []));
      const flags = own.swing > 0 ? swungAt(mine.map((i) => placed[i]), own.grid, mine) : mine.map(() => false);
      mine.forEach((i, k) => (swung[i] = flags[k]));
    }
  }
  // A measured feel: each note's part moves it and accents it at its step of the bar
  const measured = feelOf(clip.groove?.feel);
  const amount = measured ? clip.groove!.feel!.amount : 0;
  const partOf = (note: string): GrooveRole => {
    const r = clip.groove?.feel?.role ?? role ?? 'lead';
    if (r.startsWith('rack:')) return (r.slice(5).split(',')[padOfNote(note)] as GrooveRole | undefined) || 'perc';
    return r === 'drums' ? drumRoleOf(note) : (r as GrooveRole);
  };
  const sixteenth = liveTransport.PPQ / 4;
  // (In plain 4/4 from the bar line, in ticks; in another meter from the measure's start)
  const posOf = (tick: number) => (!meter || isPlainMeter(meter) ? (tick - barToTicks(Math.floor(ticksToBar(tick) + 1e-9))) / sixteenth : feelPos(ticksToBar(tick), meter));
  // Group notes by tick (and length) so chords trigger as one instrument call; a row with a feel
  // of its own plays apart from the rest (its swing and shift move it alone), as do notes the
  // measured feel moves apart
  const groups = new Map<string, [number, NoteGroup]>();
  // (each note's group and what it plays as, for the gliding voices)
  const groupOf = new Map<NoteEvent, [NoteGroup, PlayableNote, number]>();
  notes.forEach((note, i) => {
    const tick = ticks[i];
    const feel = rows?.[note.note];
    // (where the note really begins: a note begun again part way through, by a render, keeps its own place's drift, chance and accent)
    const own = note.heldFrom !== undefined ? barToTicks(note.heldFrom) : tick;
    const fx = amount > 0 ? feelNote(measured, amount, partOf(note.note), posOf(own)) : null;
    const shift = (feel?.shift ?? 0) + (fx?.shift ?? 0);
    const key = `${tick}|${note.duration}${feel ? `|${note.note}` : ''}${fx?.shift ? `|${fx.shift}` : ''}`;
    // The clip's wobble rate travels with each note to the instrument (the ones that wobble use it);
    // a part of a bar written "0.5m" plays as long as it reads, not that many seconds (playableDuration)
    const duration = playableDuration(note.duration);
    let playable: PlayableNote = clip.wobble || duration !== note.duration ? { ...note, duration, ...(clip.wobble ? { wobble: clip.wobble } : {}) } : note;
    if (feel && (feel.vel !== undefined || feel.offbeat !== undefined)) playable = { ...playable, velocity: feelVelocity(feel, note.velocity, own, liveTransport.PPQ) };
    if (fx && fx.vel !== 1) playable = { ...playable, velocity: Math.max(0.05, Math.min(1, playable.velocity * fx.vel)) };
    // (A held-over note's clip: its own clip's seed, see ownClipId)
    const seed = noteSeed(ownClipId(clip.id), note.note, own);
    const cond = isConditional(note) ? { chance: note.chance, cond: note.cond } : null;
    const group = groups.get(key);
    if (group) {
      group[1].notes.push(playable);
      group[1].seeds.push(seed);
      if (cond || group[1].conds) (group[1].conds ??= group[1].notes.slice(0, -1).map(() => null)).push(cond);
      groupOf.set(note, [group[1], playable, i]);
    } else {
      const own = feel ? rowSwing.get(note.note) : undefined;
      const g: NoteGroup = { trackId: clip.trackId, notes: [playable], seeds: [seed], swung: swung[i], ...(groove ? { groove } : {}), ...(own ? { rowSwing: own } : {}), ...(shift ? { shift } : {}), ...(cond ? { conds: [cond], clipId: clip.id } : {}) };
      groups.set(key, [tick, g]);
      groupOf.set(note, [g, playable, i]);
    }
  });
  if (clipHasConditions(clip)) for (const [, g] of groups.values()) g.clipId = clip.id;
  if (clip.glide) glideGroups(clip, notes, ticks, groups, groupOf);
  // Pitch bend and vibrato, as events of their own (played before the notes of the same tick)
  const pitch: ClipEntry['groups'] = pitchEvents(clip).map((ev) => [barToTicks(clip.startBar + ev.at), { trackId: clip.trackId, notes: [], seeds: [], swung: false, pitch: ev }]);
  // Controller lanes, every 64th where they move (from the clip's start)
  const cc: ClipEntry['groups'] = clipCcEvents(clip).map((ev) => [barToTicks(ev.at), { trackId: clip.trackId, notes: [], seeds: [], swung: false, cc: { cc: ev.cc, value: ev.value } }]);
  return [...pitch, ...cc, ...groups.values()];
}

/**
 * Glide between chords (see chordGlide.ts): each gliding voice's notes marked in their groups (left
 * out where the voices glide), and a group of voices at each of their notes but the last, a voice
 * starting there (the whole voice at its first; a later one should playback begin part way).
 */
function glideGroups(clip: Clip, notes: NoteEvent[], ticks: number[], groups: Map<string, [number, NoteGroup]>, groupOf: Map<NoteEvent, [NoteGroup, PlayableNote, number]>): void {
  const chains = glideChains(notes, clip.lengthBars);
  if (!chains.length) return;
  const loud = new Map<NoteEvent, number>();
  const parts = new Map<NoteEvent, { group: NoteGroup; tick: number; seed: number; groupSeed: number }>();
  const chained = new Map<NoteGroup, Map<PlayableNote, string>>();
  const keyOf = (n: NoteEvent) => `${clip.id}:${n.id}`;
  for (const chain of chains)
    for (const n of chain.notes) {
      const [g, playable, i] = groupOf.get(n)!;
      loud.set(n, maxOf(g.notes.map((p) => p.velocity)));
      parts.set(n, { group: g, tick: ticks[i], seed: g.seeds[g.notes.indexOf(playable)], groupSeed: g.seeds[0] });
      (chained.get(g) ?? chained.set(g, new Map()).get(g)!).set(playable, keyOf(n));
    }
  for (const [g, map] of chained) g.chained = map;
  // (a group of voices per group of first notes: each plays as late as its first note would, by swing, a row's shift...)
  const ids = new Map<NoteGroup, number>();
  for (const chain of chains)
    for (let from = 0; from < chain.notes.length - 1; from++) {
      const n = chain.notes[from];
      const [g, playable, i] = groupOf.get(n)!;
      if (!ids.has(g)) ids.set(g, ids.size);
      const key = `${ticks[i]}|glide|${ids.get(g)}`;
      const start: GlideStart = { chain, from, keys: chain.notes.slice(from).map(keyOf), clipStart: clip.startBar, glide: clip.glide!, loud, parts, clipId: clip.id };
      const seed = g.seeds[g.notes.indexOf(playable)];
      const group = groups.get(key);
      if (group) {
        group[1].notes.push(playable);
        group[1].seeds.push(seed);
        group[1].chains!.push(start);
      } else
        groups.set(key, [
          ticks[i],
          { trackId: clip.trackId, notes: [playable], seeds: [seed], swung: g.swung, ...(g.groove ? { groove: g.groove } : {}), ...(g.rowSwing ? { rowSwing: g.rowSwing } : {}), ...(g.shift ? { shift: g.shift } : {}), chains: [start] },
        ]);
    }
}

function newEntry(clip: Clip, role: FeelPart | undefined, meter: MeterMap | undefined): ClipEntry {
  const groups = groupClipNotes(clip, role, meter);
  const ccs: CcEvent[] = [];
  let bends = false;
  for (const [tick, g] of groups) {
    if (g.cc) ccs.push({ at: tick, cc: g.cc.cc, value: g.cc.value });
    if (g.pitch?.pitch) bends = true;
  }
  return { clip, role, meter, groups, ccs, bends };
}

/** A track's Human insert as the scheduler plays it (null while off). */
function humanFeelOf(t: Pick<Track, 'fx' | 'instrumentKey'>): HumanFeel | undefined {
  if (!t.fx.human.on) return undefined;
  const kind = INSTRUMENTS[t.instrumentKey]?.kind;
  return { human: t.fx.human, pitched: PITCHED_KINDS.has(kind), together: kind !== 'sampled' && kind !== 'custom' && (kind !== 'synth' || TOGETHER_KEYS.has(t.instrumentKey)) };
}

/**
 * A track's clips' groups (each clip's in its order, the clips in the song's) in the order the
 * scheduler plays them: by tick, then as given. Notes begun again part way through by a render
 * (auditionMath.ts restartHeldNotes) go where they really begin, as the whole song plays them.
 */
function playOrder(clipsGroups: Iterable<ClipEntry['groups']>): Array<[number, NoteGroup]> {
  const list: Array<[number, NoteGroup]> = [];
  for (const groups of clipsGroups)
    for (const [tick, g] of groups) {
      const from = g.notes.length && g.notes.every((n) => (n as NoteEvent).heldFrom !== undefined) ? (g.notes[0] as NoteEvent).heldFrom! : undefined;
      list.push([from !== undefined ? barToTicks(from) : tick, g]);
    }
  // (a stable sort: the same tick keeps the order given)
  return list.sort((a, b) => a[0] - b[0]);
}

/**
 * A track's groups (in play order, see playOrder) as takeTurns.ts counts them: each note group with
 * its place in the song (as fire works it out: swing and a row's shift by the tempo at its tick)
 * and the pass an export plays its clip on; the mod wheel's events on an instrument that has them.
 */
function takeItems(list: ReadonlyArray<[number, NoteGroup]>, o: { track: Pick<Track, 'instrumentKey'>; tempo: Tempo; swing: number; straight: boolean; ppq: number; runs: ReadonlyMap<string, ClipRun> }): SongItem[] {
  const wheel = !!INSTRUMENTS[o.track.instrumentKey]?.dynamics;
  return list.map(([tick, g]) => {
    if (g.pitch) return { tick, ...(wheel && (g.pitch.dyn !== undefined || g.pitch.end) ? { wheel: { value: g.pitch.end ? null : g.pitch.dyn!, end: !!g.pitch.end } } : {}) };
    if (g.cc || !g.notes.length || g.chains) return { tick };
    const place = barToSeconds(ticksToBar(tick), o.tempo) + (o.straight ? 0 : noteLateness(g, tick, o.swing, o.tempo, o.ppq));
    return { tick, notes: g.notes, seeds: g.seeds, ...(g.conds ? { conds: g.conds, pass: passOf(g.clipId ? o.runs.get(g.clipId) : undefined, 0, null) } : {}), place };
  });
}

/**
 * The takes of `clip`'s notes (see takeTurns.ts) played on their own on `track` from bar 1 at
 * `tempo`, as a stinger's or a cue's render plays them (stingerPlayer.ts renderStinger), by note
 * object (each of `clip.notes`): what its preview hands each note, so it plays as the file has it.
 */
export function clipTakes(track: Track, clip: Clip, tempo: Tempo): Map<object, { turns?: readonly number[]; down?: boolean }> {
  const out = new Map<object, { turns?: readonly number[]; down?: boolean }>();
  if (!takesKind(track.instrumentKey)) return out;
  const list = playOrder([groupClipNotes(clip)]);
  const items = takeItems(list, { track, tempo, swing: 0, straight: false, ppq: liveTransport.PPQ, runs: clipRuns([clip]) });
  const takes = trackTakes(track.instrumentKey, !!track.expressive, humanFeelOf(track), items);
  list.forEach(([, g], i) => {
    const x = takes[i];
    if (x) g.notes.forEach((n, k) => out.set(n, { ...(x.turns[k] ? { turns: x.turns[k] } : {}), ...(x.down !== undefined ? { down: x.down } : {}) }));
  });
  return out;
}

/** Can `prev`'s note groups be reused for `next`? (Selecting or renaming a clip doesn't move its notes.) */
const sameNotes = (prev: Clip, next: Clip) =>
  prev.notes === next.notes &&
  prev.startBar === next.startBar &&
  prev.lengthBars === next.lengthBars &&
  prev.trackId === next.trackId &&
  prev.wobble === next.wobble &&
  prev.groove === next.groove &&
  prev.expression === next.expression &&
  prev.glide === next.glide;

/** The part a clip's measured feel plays it as: each drum row its own (a Drum Rack's pads by their names), else the bass, chords or lead. */
function feelRole(clip: Clip, track: Track | undefined, clips: readonly Clip[], memo: Map<string, string>): FeelPart | undefined {
  if (!clip.groove?.feel || !track) return undefined;
  let r = memo.get(track.id);
  if (r === undefined) {
    r = feelPartOf(track, clips);
    memo.set(track.id, r);
  }
  return r === 'drums' || r.startsWith('rack:') ? (r as FeelPart) : melodicRoleOf(r, feelNotesOf(clip, clips));
}

/**
 * The notes a clip's chords or lead are told apart by (melodicRoleOf), each at its own place in
 * the clip: in a render that begins a held note again (auditionMath.ts restartHeldNotes) the clip's
 * own notes and those begun again, at the places they really begin, so the clip plays as it does in
 * the whole song.
 */
function feelNotesOf(clip: Clip, clips: readonly Clip[]): ReadonlyArray<{ startOffset: number }> {
  const own = ownClipId(clip.id);
  if (own === clip.id && !clip.notes.some((n) => n.heldFrom !== undefined)) return clip.notes;
  const start = clips.find((c) => c.id === own)?.startBar ?? clip.startBar;
  return clips.filter((c) => ownClipId(c.id) === own).flatMap((c) => c.notes.map((n) => ({ startOffset: n.heldFrom !== undefined ? n.heldFrom - start : n.startOffset })));
}

/**
 * Play the timeline's clips on `transport`, which picks up loop passes. Each note group goes to
 * its track's instrument, looked up when it plays (`instrumentFor` returns undefined for a track
 * that shouldn't sound). `onKick` hears of every kick drum note (C1), and every snare (D1) or clap (D#1) as a 'snare', at the time it plays,
 * on a drum kit whose rows really are those drums (pumpHitOf: not a percussion kit's conga),
 * whether or not that track sounds, for the Pump inserts to follow. `swing` is read as each
 * tick plays and delays the notes swungNotes picks out; the Transport's own swing stays off.
 *
 * There is one Transport event per tick that has notes, shared by every clip and track, and
 * it reads that tick's notes from a lookup table when it fires. An edit rebuilds the table
 * (reusing every unchanged clip's groups) and only adds or clears events for ticks that
 * gained their first note or lost their last. Tone's Transport.clear() is linear in the number
 * of events, so the old way, re-creating one event per note on every edit, took seconds on
 * big songs and stalled playback.
 */
export function createClipSchedule(
  transport: ReturnType<typeof Tone.getTransport>,
  instrumentFor: (trackId: string) => TrackInstrument | undefined,
  onKick?: (trackId: string, time: number, hit: DrumHit) => void,
  swing: () => number = () => 0,
  /** Every note group of every track as it plays (Pumps that follow a track) */
  onNotes?: (trackId: string, time: number) => void,
  /**
   * Everything a track plays (notes, bends, controllers), at `time` for `seconds` (its longest
   * note; 0 for the rest): the live mix wakes a sleeping track's channel for it (see sleep in
   * liveTracks.ts)
   */
  onActivity?: (trackId: string, time: number, seconds: number) => void,
  /**
   * The live loop (null while it's off), for the notes that play on some passes only: each time
   * round the loop counts as a further pass (see noteChance.ts). Exports leave it out: they count
   * a clip's copies only, so a seamless loop file plays the same every time round.
   */
  loopOf?: () => LoopRegion | null,
  /**
   * The song's meter, for the measured groove feels (their steps count from each measure's start).
   * Live playback reads the studio's (getSongMeter, kept in step with the song by the store); a
   * render passes its song's, so a render with no store (the command line's) plays the same.
   */
  meterOf: () => MeterMap = getSongMeter,
  /**
   * The loop the Transport goes round (its in and out, in ticks; null: none), live or in a
   * seamless render: a note played in it ends where it goes round (its release rings), so a note
   * longer than what's left of the pass doesn't sound on under the next pass's copy of itself,
   * piling up a copy every time round.
   */
  loopTicksOf: () => readonly [number, number] | null = () => null,
  /** The song's tempo map (live: the studio's; a render passes its song's): a note cut where the loop goes round is cut by it */
  tempoOf: () => Tempo = getLiveTempo
): ClipSchedule {
  /** The live mix's: notes played meanwhile from outside the song can let go of a song note's bend (see letGoTail) */
  const live = transport === liveTransport;
  let byTick = new Map<number, NoteGroup[]>();
  /** Drop tracks: their notes play on the beat as written (no swing or shift), as an export reads them (dropMoves.ts) */
  let straight = new Set<string>();
  let entries = new Map<string, ClipEntry>();
  let feel = new Map<string, HumanFeel>();
  /** How long each track's let-go notes keep their own bend (see BentNote.until) */
  let tails = new Map<string, number>();
  /** The drum kit each drum track plays (for the hits the Pumps hear). */
  let kitOf = new Map<string, InstrumentKey>();
  let runs = new Map<string, ClipRun>();
  /** The tracks whose instrument glides between chords (chordGlideSupport): their clips' gliding voices play, else their chords as written */
  let glideTracks = new Set<string>();
  /**
   * The notes (`clip id:note id`) a gliding voice begun since playback started, moved or came round
   * the loop plays: a voice starting at a later one of its notes (playback begun part way) isn't
   * begun again over it (see NoteGroup.chains)
   */
  const voiced = new Set<string>();
  /**
   * The voices gliding between chords given out (see playExpressive), until the song moves on
   * without them: a jump, Play again, Stop or Pause, the loop coming round, the instrument gone, the
   * glide switched off. Each is then let go with its own release from where it is, nothing given it
   * for later sounds, and its notes are no longer voiced (they play as written, or a voice begins
   * again at the next of them).
   */
  const glideVoices = new Set<{ trackId: string; instrument: TrackInstrument; voice: VoiceControl; fed: VoiceFeed; keys: readonly string[]; clipId?: string; end: number }>();
  const endGlides = (time: number, which: (g: { trackId: string; instrument: TrackInstrument; clipId?: string }) => boolean = () => true) => {
    for (const g of glideVoices) {
      if (!which(g)) continue;
      glideVoices.delete(g);
      voiceFeeds.delete(g.fed);
      for (const k of g.keys) voiced.delete(k);
      if (g.end > time) safely(() => g.voice.cut?.(time));
    }
  };
  const events = new Map<number, number>();
  // Times round the loop since playback started (or the loop moved)
  let wraps = 0;
  let wrapsFor = '';
  /** The live loop, the count starting again when it moves. */
  const currentLoop = () => {
    const loop = loopOf?.() ?? null;
    const at = `${loop?.inBar}|${loop?.outBar}`;
    if (at !== wrapsFor) {
      wrapsFor = at;
      wraps = 0;
    }
    return loop;
  };
  /** The controllers sent to each instrument since it was made: the ones that may be off their rest (see ccHold.ts). */
  const moved = new WeakMap<TrackInstrument, Set<number>>();
  /** The tracks some controller has been sent to. */
  const movedTracks = new Set<string>();
  const sendCc = (trackId: string, instrument: TrackInstrument, cc: number, value: number, time: number) => {
    let sent = moved.get(instrument);
    if (!sent) moved.set(instrument, (sent = new Set()));
    sent.add(cc);
    movedTracks.add(trackId);
    safely(() => instrument.cc!(cc, value, time));
  };
  /** Instruments the schedule has bent off centre (a clip's bend or vibrato, a note's own bend), and their tracks. */
  const bent = new WeakSet<TrackInstrument>();
  const bentTracks = new Set<string>();
  /**
   * Notes played with their own bend on an instrument that bends as a whole (see playExpressive),
   * kept while they may sound. A note's whole bend is sent when it starts, on the audio clock, so
   * a busy page can't hold a slide up and a render's ring-out hears it to its end; the instruments
   * start a later note at the bend in force when it starts (see bendTimeline.ts). A jump drops the
   * bends still to come (jumpAway), and Stop, Pause and Free memory drop them all (see
   * releaseAllLiveVoices).
   */
  const bentNotes = new Map<TrackInstrument, BentNote[]>();
  /**
   * Instruments holding a bent note's bend where the song jumped away from it (a move of the
   * playhead, the loop going round), until their next note begins or that note ends: then the
   * song's own bend there.
   */
  const holding = new Map<TrackInstrument, number>();
  /**
   * The latest end of the notes played on each instrument that bends: a note's bend rings on with
   * its release only where no other note sounds on past its end (one would be bent with it).
   */
  const soundsTo = new Map<TrackInstrument, number>();
  /**
   * The song jumps away at `time` (moved, or round the loop): a note with its own bend begun before
   * and still sounding keeps the bend it has now (its bends to come are dropped) until its
   * instrument's next note or its own end, where the song's bend there takes over.
   */
  const jumpAway = (time: number) => {
    for (const [instrument, list] of bentNotes) {
      // (One begun after it was from where the song was: its bends go too)
      const later = list.some((n) => n.start >= time);
      const kept = later ? list.filter((n) => n.start < time) : list;
      if (later) {
        bentNotes.set(instrument, kept);
        // (No later note sends its bend again over theirs)
        const w = windows.get(instrument);
        if (w) for (const n of list) if (n.start >= time) w.forget(n.steps);
      }
      const sounding = kept.filter((n) => n.end > time);
      const ringing = kept.filter((n) => n.end <= time && n.until > time);
      if (!sounding.length && !ringing.length && !later) continue;
      const trackId = (sounding[0] ?? ringing[0] ?? list[0]).trackId;
      sendBend(trackId, instrument, songBendAt(trackId, instrument, Math.round(transport.getTicksAtTime(time)), time), time, true);
      // One ringing on past its end keeps its bend through its release, where the song now plays
      // too (unless one still held has it): the song's bend once that's over (sent again: cut above)
      const last = sounding.length ? undefined : ringing.reduce<BentNote | undefined>((a, n) => (!a || n.until > a.until ? n : a), undefined);
      for (const n of ringing) {
        backAt(n, undefined);
        if (n !== last) n.until = Math.min(n.until, Math.max(n.end, time));
      }
      if (last) {
        backAt(last, last.until);
        sendBend(last.trackId, instrument, laneBendAt(last.trackId, Math.round(transport.getTicksAtTime(last.until)), last.until), last.until);
      }
      for (const n of sounding) {
        n.cut ??= time;
        // (Held where the song was: the song's bend at its end, as below)
        n.until = n.end;
        backAt(n, undefined);
        holding.set(instrument, time);
        // Its end: the song's bend there (unless its instrument's next note comes first, see
        // endHolding; or another held one sounds on past it: the last to end)
        if (sounding.some((m) => m.end > n.end)) continue;
        sendBend(n.trackId, instrument, laneBendAt(n.trackId, Math.round(transport.getTicksAtTime(n.end)), n.end), n.end);
      }
    }
  };
  /**
   * The song's bend on `instrument` takes over from a held one at `time` (its next note, or a clip's
   * bend lane): the held note is forgotten. Returns when the song's bend is to be sent (not before
   * the held one was: a note on the jump's own tick can come out a hair earlier), with the bends
   * sent for after it dropped (the held note's end), or undefined if it held none.
   */
  const endHolding = (instrument: TrackInstrument, time: number): number | undefined => {
    const heldAt = holding.get(instrument);
    if (heldAt === undefined) return undefined;
    holding.delete(instrument);
    for (const n of bentNotes.get(instrument) ?? []) {
      if (n.cut === undefined || !(n.end > time)) continue;
      n.end = n.until = time;
      windows.get(instrument)?.endAt(n.steps, time);
    }
    return Math.max(time, heldAt);
  };
  /**
   * Live, the notes on voices of their own (see playExpressive) whose bend and pressure steps are
   * still to be given to their voices: each step at most FEED_AHEAD ahead (see bendFeed.ts), then
   * the note's end.
   */
  const voiceFeeds = new Set<VoiceFeed>();
  let voiceFeedTimer: number | undefined;
  /** Live, how many steps the voices may be given now (see GIVE_RATE) */
  const voiceAllowance = createAllowance(liveContext.rawContext);
  /**
   * Give `f`'s voice its steps up to `must`, then up to `to` while it has been given fewer than
   * `most` (and its end once it has them all): whether it has.
   */
  const feedVoice = (f: VoiceFeed, to: number, must = to, most = Infinity): boolean => {
    // (a hair past: every step up to `to` worked out, whatever the rounding)
    f.steps.upTo(to === Infinity ? Infinity : (to - f.time) / f.spb + 1e-6);
    const steps = f.steps.steps;
    let given = 0;
    for (; f.next < steps.length; f.next++) {
      const st = steps[f.next];
      const at = f.time + st.at * f.spb;
      if (at > to || (at > must && given >= most)) {
        f.to = Math.max(f.to, Math.min(to, at));
        if (live) voiceAllowance.take(given);
        return false;
      }
      const first = f.next === 0;
      safely(() => {
        f.voice.bend(st.cents, at);
        if (first || !f.still) f.voice.pressure(st.pressure, at);
      });
      given++;
    }
    if (live) voiceAllowance.take(given);
    f.to = to;
    if (!f.steps.done) return false;
    safely(() => f.voice.off(f.end));
    return true;
  };
  /** Live, `f` given its steps FEED_AHEAD ahead, as many as may be given now, FEED_START ahead at least: whether it has them all. */
  const feedVoiceAhead = (f: VoiceFeed): boolean => {
    const now = liveContext.rawContext.currentTime;
    return feedVoice(f, now + FEED_AHEAD, now + FEED_START, voiceAllowance.left());
  };
  const stopFeeding = () => {
    voiceFeeds.clear();
    if (voiceFeedTimer !== undefined) liveContext.clearInterval(voiceFeedTimer);
    voiceFeedTimer = undefined;
  };
  const feedVoices = () => {
    // (The ones given the least far first)
    for (const f of [...voiceFeeds].sort((a, b) => a.to - b.to)) if (feedVoiceAhead(f)) voiceFeeds.delete(f);
    if (!voiceFeeds.size) stopFeeding();
  };
  /**
   * Live, the bends sent to each instrument that bends as a whole, given to it as they come due
   * (see bendWindow.ts): a long note's whole curve, and every later note's bend sent again over
   * the steps of the ones it sounds over, sent at once to the instrument, held the page up for
   * minutes with a few long notes over each other.
   */
  const windows = new Map<TrackInstrument, BendWindow>();
  /** An export's, the bend sent last for each time to each instrument, from about now (see sendAgain) */
  const exportSent = new Map<TrackInstrument, { at: Map<number, number>; most: number }>();
  /**
   * An export's instruments whose bends go through a bend window as live (see windowExport): sent
   * one by one, every later note's bend sent again over the steps of each earlier one it sounds
   * over, far ahead of the render, a few long bent notes begun one after another over each other
   * took minutes to export and held the page up for seconds at a time.
   */
  const windowedExport = new Set<TrackInstrument>();
  /** Whether `instrument`'s bends go through a bend window (live, always; an export's, see windowedExport). */
  const windowed = (instrument: TrackInstrument) => live || windowedExport.has(instrument);
  /** The clock the bend windows give by and their timers: live, the audio's; an export's, its Transport's (ahead of what it renders) */
  const windowClock = live ? liveContext.rawContext : transport.context;
  const windowTimers = live ? liveContext : transport.context;
  let windowTimer: number | undefined;
  const stopWindows = () => {
    windows.clear();
    if (windowTimer !== undefined) windowTimers.clearInterval(windowTimer);
    windowTimer = undefined;
  };
  const feedWindows = () => {
    for (const [instrument, w] of windows) {
      w.feed();
      if (!w.alive()) windows.delete(instrument);
    }
    if (!windows.size) stopWindows();
  };
  const windowFor = (trackId: string, instrument: TrackInstrument): BendWindow => {
    let w = windows.get(instrument);
    if (!w) {
      w = createBendWindow(windowClock, (cents, time, cut, sent) => {
        if (cents !== 0) {
          bent.add(instrument);
          bentTracks.add(trackId);
        }
        safely(() => instrument.bend!(cents, time, undefined, cut, sent));
      }, !live);
      windows.set(instrument, w);
    }
    windowTimer ??= windowTimers.setInterval(feedWindows, FEED_EVERY);
    return w;
  };
  /**
   * An export's `instrument` plays a note with its own bend at `time` over an earlier one still
   * sounding: from here its bends go through a bend window, as live (see windowedExport), the
   * ones sent so far for here and after given to it again from there.
   */
  const windowExport = (trackId: string, instrument: TrackInstrument, time: number) => {
    windowedExport.add(instrument);
    const at = [...(exportSent.get(instrument)?.at ?? [])].sort((a, b) => a[0] - b[0]);
    exportSent.delete(instrument);
    // (from the one in force at `time`)
    let first = at.length;
    while (first > 0 && at[first - 1][0] >= time) first--;
    const notes = (bentNotes.get(instrument) ?? []).map((n) => ({ curve: n.steps, start: n.start, end: n.end, back: n.backAt }));
    windowFor(trackId, instrument).seed(notes, at.slice(Math.max(0, first - 1)), time);
  };
  /** `n`'s song's bend after its release is now sent for `time` (undefined: none). */
  const backAt = (n: BentNote, time: number | undefined) => {
    n.backAt = time;
    windows.get(n.instrument)?.back(n.steps, n.start, n.end, time);
  };
  /** `instrument` is gone (see ClipSchedule.forget). */
  const forgetInstrument = (gone: TrackInstrument) => {
    // (its gliding voices gone with it: their next notes play on the new instrument, gliding or as written)
    endGlides(Infinity, (g) => g.instrument === gone);
    windows.delete(gone);
    if (!windows.size) stopWindows();
    for (const f of voiceFeeds) if (f.instrument === gone) voiceFeeds.delete(f);
    if (!voiceFeeds.size) stopFeeding();
    bentNotes.delete(gone);
    bentLooked.delete(gone);
    startOrder.delete(gone);
    holding.delete(gone);
    soundsTo.delete(gone);
    exportSent.delete(gone);
    windowedExport.delete(gone);
  };
  /** Every note let go (Stop, Pause, Free memory: the instruments have dropped their bends to come and centred). */
  const forgetNotes = () => {
    // (and their voices: let go too)
    voiced.clear();
    glideVoices.clear();
    stopFeeding();
    stopWindows();
    bentNotes.clear();
    bentLooked.clear();
    holding.clear();
    soundsTo.clear();
  };
  /**
   * `cut`: the bends sent for `time` and after are dropped first (see TrackInstrument.bend). The
   * bend can be one worked out when it's given (live: a note's curve far ahead, see bendWindow.ts).
   */
  const sendBend = (trackId: string, instrument: TrackInstrument, bend: number | (() => number), time: number, cut = false, now = false) => {
    if (windowed(instrument)) {
      windowFor(trackId, instrument).send(bend, time, cut, now);
      return;
    }
    const cents = typeof bend === 'function' ? bend() : bend;
    if (cents !== 0) {
      bent.add(instrument);
      bentTracks.add(trackId);
    }
    let sent = exportSent.get(instrument);
    if (!sent) exportSent.set(instrument, (sent = { at: new Map(), most: 4096 }));
    if (cut) {
      for (const t of sent.at.keys()) if (t >= time) sent.at.delete(t);
    } else if (sent.at.size > sent.most) {
      // (Only those after a note's start are asked for: the ones long played go)
      const played = transport.context.currentTime - 1;
      for (const t of sent.at.keys()) if (t < played) sent.at.delete(t);
      sent.most = Math.max(4096, 2 * sent.at.size);
    }
    sent.at.set(time, cents);
    safely(() => instrument.bend!(cents, time, undefined, cut));
  };
  /**
   * An export's bend at `time` sent again (a later note's over an earlier one's step, see
   * playExpressive): sent only where the one sent last for that very time isn't it already (the
   * same then, not sent again for every note sounding there).
   */
  const sendAgain = (trackId: string, instrument: TrackInstrument, cents: number, time: number) => {
    if (exportSent.get(instrument)?.at.get(time) !== cents) sendBend(trackId, instrument, cents, time);
  };
  /** `n`'s bend at `time` (held where the song jumped away from it). */
  const noteValue = (n: BentNote, time: number) => curveAt(n.steps, Math.min(time, n.cut ?? Infinity));
  /**
   * The note with its own bend whose bend `instrument` has at `time`: the latest-begun one still
   * held, else the last to end of those ringing on with theirs (see BentNote.until); undefined: none.
   */
  const noteInForce = (instrument: TrackInstrument, time: number): BentNote | undefined => {
    let held: BentNote | undefined;
    let ringing: BentNote | undefined;
    for (const n of bentNotes.get(instrument) ?? []) {
      if (n.start > time) continue;
      if (time < n.end) {
        if (!held || n.start >= held.start) held = n;
      } else if (time < n.until && (!ringing || n.end > ringing.end || (n.end === ringing.end && n.start >= ringing.start))) ringing = n;
    }
    return held ?? ringing;
  };
  /** The bend of the note in force at `time` on `instrument` (see noteInForce; undefined: none). */
  const noteBendAt = (instrument: TrackInstrument, time: number): number | undefined => {
    const best = noteInForce(instrument, time);
    return best ? noteValue(best, time) : undefined;
  };
  /** `instrument`'s bend at `time` (on `tick`) as the song has it: the note in force's (see noteInForce) where it's off rest, else its track's clips' (see laneBendAt). */
  const songBendAt = (trackId: string, instrument: TrackInstrument, tick: number, time: number): number => {
    const own = noteBendAt(instrument, time);
    return own !== undefined && Math.abs(own) >= REST_CENTS ? own : laneBendAt(trackId, tick, time);
  };
  /** The latest-begun note with its own bend held (not let go) at `time` on `instrument`, other than `not` (undefined: none). */
  const heldNoteAt = (instrument: TrackInstrument, time: number, not?: BentNote): BentNote | undefined => {
    const list = bentNotes.get(instrument) ?? [];
    const order = startOrder.get(instrument);
    // (In the order they began: the first held from the last, none before the longest one's length;
    // thousands of short notes over each other were each looked through for every one)
    if (order?.sorted) {
      for (let i = list.length - 1; i >= 0; i--) {
        const n = list[i];
        if (n.start < time - order.longest) break;
        if (n !== not && n.start <= time && time < n.end) return n;
      }
      return undefined;
    }
    let best: BentNote | undefined;
    for (const n of list) if (n !== not && n.start <= time && time < n.end && (!best || n.start >= best.start)) best = n;
    return best;
  };
  /**
   * `instrument`'s bentNotes that may still sound at `time` (in their order): all of them, but the
   * ones begun longer ago than the longest is long (see startOrder).
   */
  const soundingOf = (instrument: TrackInstrument, time: number): BentNote[] => {
    const list = bentNotes.get(instrument) ?? [];
    const order = startOrder.get(instrument);
    if (!order?.sorted) return list;
    let i = list.length;
    while (i > 0 && list[i - 1].start >= time - order.longest) i--;
    return i ? list.slice(i) : list;
  };
  /** Whether the steps of `a` and `b` are at the very same times. */
  const sameTimes = (a: BendCurve, b: BendCurve) => {
    if (a === b) return true;
    if (a.pts.length !== b.pts.length) return false;
    for (let i = 0; i < a.pts.length; i++) if (a.pts[i][0] !== b.pts[i][0]) return false;
    return true;
  };
  /** Each instrument's bentNotes count when they were last looked through in full (see keptBentNotes) */
  const bentLooked = new Map<TrackInstrument, number>();
  /**
   * `instrument`'s bentNotes still kept at `time` (a new array where some go): those whose bend may
   * still sound (and an export's whose song's bend after its release is still to come, unless its
   * bends go through a bend window). Mostly the ones from the first still kept on: every one looked
   * through for every bent note held thousands of short ones a second up (kept for seconds with
   * their tails); all of them looked through once there are twice as many as were last kept.
   */
  const keptBentNotes = (instrument: TrackInstrument, time: number, win: boolean): BentNote[] => {
    const list = bentNotes.get(instrument) ?? [];
    const kept = (x: BentNote) => x.until > time - 1 || (!win && (x.backAt ?? -Infinity) > time);
    if (list.length >= 2 * (bentLooked.get(instrument) ?? 0) + 64) {
      const all = list.filter(kept);
      bentLooked.set(instrument, all.length);
      return all;
    }
    let first = 0;
    while (first < list.length && !kept(list[first])) first++;
    return first ? list.slice(first) : list;
  };
  /** Whether each instrument's bentNotes are in the order they began, and the longest of them (seconds) */
  const startOrder = new Map<TrackInstrument, { sorted: boolean; longest: number }>();
  /**
   * The song's bend at `time` after a held note's end: `held`'s (see heldNoteAt) where it's off
   * rest, else the clips' (`lane`). Worked out when it's given (`held` and `lane` as they are now).
   */
  const heldOrLane = (held: BentNote | undefined, time: number, lane: number) =>
    held
      ? () => {
          const cents = noteValue(held, time);
          return Math.abs(cents) >= REST_CENTS ? cents : lane;
        }
      : lane;
  /**
   * `instrument`'s next note begins at `time` (on `tick`): a note ringing on with its bend (see
   * BentNote.until) lets go of it just before (the bends sent for later dropped: its bend's end
   * sent ahead), the song's bend there taking over, as a held MPE note's does (liveTracks.ts).
   */
  const backBefore = (trackId: string, instrument: TrackInstrument, tick: number, time: number) => {
    const list = bentNotes.get(instrument);
    if (!list?.length) return;
    let ringing: BentNote | undefined;
    for (const n of list) if (n.start < time && n.end <= time + 1e-9 && n.until > Math.max(n.end, time - BACK_BEFORE_NOTE) && (!ringing || n.end > ringing.end)) ringing = n;
    if (!ringing) return;
    const held = list.some((n) => n.start < time && n.end > time + 1e-9);
    const at = Math.max(ringing.end, time - BACK_BEFORE_NOTE);
    for (const n of list) {
      if (n.end > time + 1e-9 || n.start >= time) continue;
      n.until = Math.min(n.until, Math.max(n.end, at));
      backAt(n, undefined);
    }
    // (and those no longer kept, see playExpressive)
    windows.get(instrument)?.unbackEnded(time);
    // (One still held has the bend: its own sends stand)
    if (held) return;
    sendBend(trackId, instrument, laneBendAt(trackId, tick, at), at, true);
  };
  /**
   * `b`, held, no longer rings on with its bend after its end (another note begun under it sounds
   * on past it): the song's bend at its end, and where `b` sent its own again for after it (an
   * earlier one's song's bend after its release, see playExpressive) up to `was`, its old end of
   * ringing on: an earlier one still held has it there, else the clips'.
   */
  const letGoAtEnd = (trackId: string, instrument: TrackInstrument, b: BentNote, was: number) => {
    sendBend(trackId, instrument, songAfter(trackId, instrument, b, b.end), b.end);
    if (windowed(instrument)) {
      // (As one: thousands of short notes over each other each looked through every earlier one)
      windowFor(trackId, instrument).overBacks((t) => valueOf(songAfter(trackId, instrument, b, t)), b.start, b.end, was, b.steps);
      return;
    }
    for (const o of bentNotes.get(instrument) ?? []) if (o !== b && o.start <= b.start && o.backAt !== undefined && o.backAt > b.end && o.backAt < was) sendBend(trackId, instrument, songAfter(trackId, instrument, b, o.backAt), o.backAt);
  };
  const valueOf = (v: number | (() => number)) => (typeof v === 'function' ? v() : v);
  /** The song's bend at `t` once `b` is let go of (see letGoAtEnd): an earlier one still held has it there, else the clips'. */
  const songAfter = (trackId: string, instrument: TrackInstrument, b: BentNote, t: number) => heldOrLane(heldNoteAt(instrument, t, b), t, laneBendAt(trackId, Math.round(transport.getTicksAtTime(t)), t));
  /**
   * `instrument` plays a note at `time` from outside the song (a key, a pad, note repeat, a
   * preview): a song note ringing on with its bend lets go of it just before, the song's bend
   * there taking over, as for the song's own next note (see backBefore). Not with `cut`: the song
   * may have sent bends of its own for after it already (the look-ahead); the ringing ones' own
   * bends sent for after it are sent again as the song's instead. Live only.
   */
  const letGoTail = (instrument: TrackInstrument, time: number) => {
    if (!instrument.bend || transport.state !== 'started') return;
    const list = bentNotes.get(instrument) ?? [];
    const ringing = list.filter((n) => n.start < time && n.end <= time + 1e-9 && n.until > Math.max(n.end, time - BACK_BEFORE_NOTE));
    // (One held has the bend: the key is bent with it, as the instrument bends as a whole)
    if (!ringing.length || list.some((n) => n.start < time && n.end > time + 1e-9)) return;
    const trackId = ringing[0].trackId;
    const at = Math.max(maxOf(ringing.map((n) => n.end)), time - BACK_BEFORE_NOTE);
    const was = maxOf(ringing.map((n) => n.until));
    for (const n of ringing) n.until = Math.min(n.until, Math.max(n.end, at));
    const laneAt = (t: number) => laneBendAt(trackId, Math.round(transport.getTicksAtTime(t)), t);
    sendBend(trackId, instrument, laneAt(at), at);
    // (As one, see bendWindow.ts)
    windowFor(trackId, instrument).overBacks(laneAt, Infinity, at, was);
  };
  /**
   * The bend a track's clips have at `tick` in a playback of the whole song (cents, with the
   * vibrato's swing at `time`): the latest bend or vibrato event of its clips at or before it
   * (a clip's end puts it back to rest); 0 where none has bent it.
   */
  const laneBendAt = (trackId: string, tick: number, time: number): number => {
    let best: PitchEvent | undefined;
    let bestTick = -Infinity;
    for (const { clip, groups, bends } of entries.values()) {
      if (!bends || clip.trackId !== trackId) continue;
      // (Its bend events come first in its groups)
      for (const [at, g] of groups) {
        if (!g.pitch) break;
        if (at > tick) break;
        if (!g.pitch.pitch) continue;
        // (A clip's end before the next clip's start at the same tick, as they play)
        if (at > bestTick || (at === bestTick && best?.end && !g.pitch.end)) {
          best = g.pitch;
          bestTick = at;
        }
      }
    }
    return best ? pitchCents(best, time) : 0;
  };
  /**
   * Each track's bend (or only `only`'s) as the song has it at `tick`: a note with its own bend
   * still sounding keeps its bend, else its clips' bend there, else centre. Only for
   * the instruments the song bends, so a song without bends sends none. After the controllers'
   * reset (which centres a plugin's bend), at every hold point: a bend left by the place the song
   * came from (the loop's end, before a jump) doesn't carry on where it now plays.
   */
  const holdBends = (tick: number, time: number, only: string | undefined) => {
    const ids = new Set<string>();
    for (const id of bentTracks) if (!only || id === only) ids.add(id);
    for (const { clip, bends } of entries.values()) if (bends && (!only || clip.trackId === only)) ids.add(clip.trackId);
    for (const trackId of ids) {
      const instrument = instrumentFor(trackId);
      if (!instrument?.bend) continue;
      const cents = songBendAt(trackId, instrument, tick, time);
      if (cents === 0 && !bent.has(instrument)) continue;
      onActivity?.(trackId, time, 0);
      sendBend(trackId, instrument, cents, time);
    }
  };
  /** Each track's controllers (or only `only`'s) at their values at `tick`, then its bend (see ClipSchedule.hold). */
  const holdLanes = (tick: number, time: number, only?: string) => {
    const byTrack = new Map<string, CcEvent[][]>();
    for (const id of movedTracks) if (!only || id === only) byTrack.set(id, []);
    for (const { clip, ccs } of entries.values()) {
      if (!ccs.length || (only && clip.trackId !== only)) continue;
      const lists = byTrack.get(clip.trackId);
      if (lists) lists.push(ccs);
      else byTrack.set(clip.trackId, [ccs]);
    }
    for (const [trackId, lists] of byTrack) {
      const instrument = instrumentFor(trackId);
      if (!instrument?.cc) continue;
      // Moved since it was fresh: Reset All Controllers (CC 121) first, so every controller no clip
      // has set by here is as the fresh plugin has it, then the held values. A plugin whose reset
      // doesn't do all of that also gets the rests MIDI defines (see ccHold.ts).
      const sent = moved.get(instrument);
      let reset = false;
      let fresh = false;
      if (sent?.size && instrument.resetControllers) {
        reset = true;
        safely(() => void (fresh = instrument.resetControllers!(time)));
      }
      if (fresh) sent!.clear();
      const sends = heldCcAt(lists, tick, fresh ? undefined : sent);
      if (!sends.length && !reset) continue;
      onActivity?.(trackId, time, 0);
      for (const [n, value] of sends) sendCc(trackId, instrument, n, value, time);
    }
    holdBends(tick, time, only);
  };
  const onLoop = (time: number) => {
    endGlides(time);
    voiced.clear();
    if (loopOf) {
      currentLoop();
      wraps++;
    }
    jumpAway(time);
    holdLanes(Math.round(transport.getTicksAtTime(time)), time);
  };
  // (Tone says "start" when the Transport starts and when it's moved while playing: then "stop"
  // and "start" at one time, the voices sounding on, so their notes' bends are kept. Started again
  // after a real stop or pause, every voice was let go meanwhile.)
  let stoppedAt: number | null = null;
  const onStart = (time: number) => {
    wraps = 0;
    endGlides(time);
    voiced.clear();
    if (stoppedAt !== null && stoppedAt !== time) forgetNotes();
    stoppedAt = null;
    jumpAway(time);
    holdLanes(Math.round(transport.getTicksAtTime(time)), time);
  };
  const onStop = (time: number) => {
    wraps = 0;
    endGlides(time);
    stoppedAt = time;
  };
  const onPause = (time: number) => {
    endGlides(time);
    stoppedAt = time;
  };
  transport.on('loop', onLoop);
  transport.on('start', onStart);
  transport.on('stop', onStop);
  transport.on('pause', onPause);
  /**
   * A gliding voice from one of its notes, as it sounds at the song's tempo now (see chordGlide.ts
   * chainSound), each glide starting where its note would sound as written: as late as swing, a
   * feel, a row's shift and the Human insert play it (`lateOf`), live and in an export alike.
   */
  const glideNote = (c: GlideStart, written: PlayableNote, lateOf: (g: NoteGroup, tick: number) => number, trackId: string): PlayableNote => {
    const tempo = tempoOf();
    const f = feel.get(trackId);
    const late = (n: NoteEvent) => {
      const p = c.parts.get(n);
      if (!p) return 0;
      return lateOf(p.group, p.tick) + (f ? noteDrift(f.together ? p.groupSeed : p.seed, f.human).late : 0);
    };
    const s = chainSound(c.chain, c.from, c.glide, c.clipStart, tempo, (n) => c.loud.get(n) ?? n.velocity, late);
    const { expr: _none, ...plain } = written;
    return { ...plain, duration: s.duration, velocity: s.velocity, glide: { spb: s.spb, keys: c.keys, clipId: c.clipId }, ...(s.expr ? { expr: s.expr } : {}) };
  };
  /** A gliding voice's Human seed: its first note's own, or, where a group's notes drift together, its group's first. */
  const glideSeed = (c: GlideStart, trackId: string) => {
    const p = c.parts.get(c.chain.notes[c.from])!;
    return feel.get(trackId)?.together ? p.groupSeed : p.seed;
  };
  /**
   * The groups at a tick as they play with glide between chords (see NoteGroup.chained and
   * chains): on a track whose instrument glides, its gliding voices (each begun once) in place of
   * the notes they play, what's left of a chord at the chord's loudest (as it was struck); on any
   * other, the chords as written.
   */
  const glided = (groups: NoteGroup[], lateOf: (g: NoteGroup, tick: number) => number): NoteGroup[] => {
    if (!groups.some((g) => g.chains || g.chained)) return groups;
    const out: NoteGroup[] = [];
    const gliding = (trackId: string) => !!instrumentFor(trackId)?.glideVoice && glideTracks.has(trackId);
    // The voices first (a voice begun here takes its first note: see below)
    for (const g of groups) {
      if (!g.chains || !gliding(g.trackId)) continue;
      const notes: PlayableNote[] = [];
      const seeds: number[] = [];
      g.chains.forEach((c, i) => {
        if (voiced.has(c.keys[0])) return;
        for (const k of c.keys) voiced.add(k);
        notes.push(glideNote(c, g.notes[i], lateOf, g.trackId));
        seeds.push(glideSeed(c, g.trackId));
      });
      if (notes.length) out.push({ trackId: g.trackId, notes, seeds, swung: g.swung, ...(g.groove ? { groove: g.groove } : {}), ...(g.rowSwing ? { rowSwing: g.rowSwing } : {}), ...(g.shift ? { shift: g.shift } : {}), voices: true });
    }
    for (const g of groups) {
      if (g.chains) continue;
      if (!g.chained || !gliding(g.trackId)) {
        out.push(g);
        continue;
      }
      // (a note a voice is gliding into is the voice's; any other plays as written: where playback began on the voice's last note)
      const keep = g.notes.map((n) => {
        const key = g.chained!.get(n);
        return key === undefined || !voiced.has(key);
      });
      if (keep.every(Boolean)) out.push(g);
      else if (keep.some(Boolean)) {
        const loud = maxOf(g.notes.map((n) => n.velocity));
        const only = <T,>(list: readonly T[]) => list.filter((_, i) => keep[i]);
        out.push({
          ...g,
          notes: only(g.notes).map((n) => (n.velocity === loud ? n : { ...n, velocity: loud })),
          seeds: only(g.seeds),
          ...(g.turns ? { turns: only(g.turns) } : {}),
          ...(g.conds ? { conds: only(g.conds) } : {}),
        });
      }
    }
    return out;
  };

  /** The group with only the notes that play this time round (null: none of them). */
  const gate = (group: NoteGroup, tick: number): NoteGroup | null => {
    const conds = group.conds;
    if (!conds) return group;
    const loop = currentLoop();
    // (A loop that has come round but this tick is outside it: the loop was switched off)
    const inLoop = !!loop && tick >= barToTicks(loop.inBar) && tick < barToTicks(loop.outBar);
    const pass = passOf(group.clipId ? runs.get(group.clipId) : undefined, inLoop ? wraps : 0, loop);
    const keep = conds.map((c, i) => !c || notePlays(c, group.seeds[i], pass));
    if (keep.every(Boolean)) return group;
    if (!keep.some(Boolean)) return null;
    return { ...group, notes: group.notes.filter((_, i) => keep[i]), seeds: group.seeds.filter((_, i) => keep[i]), ...(group.turns ? { turns: group.turns.filter((_, i) => keep[i]) } : {}) };
  };

  /**
   * The tracks whose instrument plays takes in turn or strums (see takeTurns.ts): what their notes'
   * turns are worked out from, and a version that changes with it (set by update). Live, a track's
   * turns are worked out ahead of playing, a little at a time while the page is idle after a
   * change and before Play starts the Transport (see workOutTakes, liveTakesReady); a track edited
   * while playing is worked out when its note first plays after the edit, and only that track.
   */
  let takeTracks = new Map<string, { track: Track; entries: ClipEntry[]; version: number; byPlace: boolean }>();
  let takeVersions = 0;
  /** Each such track's groups' takes, as last worked out: for its version, the tempo map and the song's swing then */
  const takeCache = new Map<string, { version: number; tempo: Tempo; swing: number; of: Map<NoteGroup, GroupTakes> }>();
  /**
   * Whether a track's takes as last worked out are still right: for its version and, where they
   * follow the notes' places in seconds (takeTurns.ts takesFollowPlaces), the tempo map and swing now.
   */
  const takesCurrent = (t: { version: number; byPlace: boolean }, known: { version: number; tempo: Tempo; swing: number } | undefined, tempo: Tempo, songSwing: number) =>
    !!known && known.version === t.version && (!t.byPlace || (known.tempo === tempo && known.swing === songSwing));
  const workOut = (trackId: string, t: { track: Track; entries: ClipEntry[]; version: number }, tempo: Tempo, songSwing: number): Map<NoteGroup, GroupTakes> => {
    const list = playOrder(t.entries.map((e) => e.groups));
    const items = takeItems(list, { track: t.track, tempo, swing: songSwing, straight: straight.has(trackId), ppq: transport.PPQ, runs });
    const f = feel.get(trackId);
    const takes = trackTakes(t.track.instrumentKey, !!t.track.expressive, f, items);
    const of = new Map<NoteGroup, GroupTakes>();
    list.forEach(([, g], i) => {
      const x = takes[i];
      if (x) of.set(g, x);
    });
    takeCache.set(trackId, { version: t.version, tempo, swing: songSwing, of });
    return of;
  };
  /**
   * A track's groups' takes (see takeTracks), worked out again if anything they depend on changed.
   * Live while playing, a change of the tempo or the swing alone (a slider dragged) keeps the ones
   * worked out before until the track's turn comes round in workOutTakes, once the dragging stops
   * (see liveTakesSoon): working every track out again at each step of a drag held the page up. A
   * change of tempo or swing while playing plays the notes at other times than any export anyway.
   */
  const takesOf = (trackId: string): Map<NoteGroup, GroupTakes> | undefined => {
    const t = takeTracks.get(trackId);
    if (!t) return undefined;
    const tempo = tempoOf();
    const songSwing = swing();
    const known = takeCache.get(trackId);
    if (takesCurrent(t, known, tempo, songSwing)) return known!.of;
    if (live && known && known.version === t.version && transport.state === 'started') return known.of;
    return workOut(trackId, t, tempo, songSwing);
  };
  /** `group` with its notes' turns and its strum (see takesOf), as it's to play */
  const withTakes = (group: NoteGroup): NoteGroup => {
    if (group.pitch || group.cc || !takeTracks.has(group.trackId)) return group;
    const x = takesOf(group.trackId)?.get(group);
    return x ? { ...group, turns: x.turns, ...(x.down !== undefined ? { down: x.down } : {}) } : group;
  };

  /**
   * Play one group, each note drifting on its own when the track's Human insert is on (a chord's
   * notes then land a hair apart, as fingers do).
   */
  /**
   * One note with its own bend and pressure: on a voice of its own where the instrument has them,
   * else played as usual with the instrument bending as a whole.
   */
  const playExpressive = (trackId: string, instrument: TrackInstrument, note: PlayableNote, scheduled: number) => {
    // (A voice gliding between chords is counted at the tempo where it starts, see chordGlide.ts)
    const spb = note.glide?.spb ?? 240 / transport.bpm.value;
    // Played live after the page was held up, it starts late, as soon as it can: its bend from there,
    // so it starts at the start of its slide (an export plays every note at its time)
    const time = live ? Math.max(scheduled, liveContext.rawContext.currentTime) : scheduled;
    const length = durationToBars(note.duration);
    // Every 4 ms where it moves (no coarser than a 64th), so a slide or a dive glides rather than steps
    // (Worked out as they're given: a long note's thousands of steps at once held the page up)
    const steps = noteStepper(note.expr ?? {}, length, Math.min(1 / 64, NOTE_STEP_SECONDS / spb));
    // (A voice gliding between chords on a voice of its own, always; a note's own bend where the instrument has them)
    const voice = note.glide ? instrument.glideVoice?.(note, time) : instrument.noteVoice?.(note, time);
    if (note.glide && !voice) return;
    if (voice) {
      const pressure = note.expr?.pressure;
      const fed: VoiceFeed = { instrument, voice, steps, next: 0, time, spb, end: time + length * spb, to: -Infinity, still: live && !pressure?.some((p) => p.value !== pressure[0].value) };
      if (note.glide) {
        // (kept until the song moves on without it; those long over are let go of here)
        for (const g of glideVoices) if (g.end < time - 60) glideVoices.delete(g);
        glideVoices.add({ trackId, instrument, voice, fed, keys: note.glide.keys ?? [], clipId: note.glide.clipId, end: fed.end });
      }
      if (!live) feedVoice(fed, Infinity);
      // (Live, as many as may be given now: many notes begun at once don't each give a couple of seconds' worth)
      else if (!feedVoiceAhead(fed)) {
        voiceFeeds.add(fed);
        voiceFeedTimer ??= liveContext.setInterval(feedVoices, FEED_EVERY);
      }
      return;
    }
    // (Bent from its start, a dive: the bend goes first, so the note starts on it)
    steps.upTo(0);
    const first = steps.steps[0]?.cents;
    if (instrument.bend && note.expr?.bend?.length && first) sendBend(trackId, instrument, first, time, false, true);
    instrument.play([note], time);
    if (!instrument.bend || !note.expr?.bend?.length) return;
    // Its bends, then back to centre at its end, all sent now (on the audio clock: see bentNotes;
    // live, given to the instrument as they come due, see bendWindow.ts)
    const end = time + length * spb;
    const win = windowed(instrument);
    let curve: BendCurve;
    if (live) curve = steppedCurve(steps, time, spb);
    else {
      steps.upTo(Infinity);
      curve = fixedCurve(steps.steps.map((st): [number, number] => [time + st.at * spb, st.cents]));
    }
    // The latest-begun bent note sounding has the bend (see noteBendAt): one begun before and
    // still sounding had its bends and its end sent already, so where they fall while this one
    // sounds, this one's is sent again (sent later for the same time, it wins)
    const own = (t: number) => (live ? () => curveAt(curve, t) : curveAt(curve, t));
    // (Its bend rings on with its release, see BentNote.until)
    const until = end + (tails.get(trackId) ?? bendTailSeconds(undefined));
    const note2: BentNote = { trackId, instrument, start: time, end, until, steps: curve };
    const under = soundingOf(instrument, time).some((o) => o.start <= time && o.end > time);
    // (An export, over earlier ones: each sent again only where the one sent last for that time
    // isn't it already, see sendAgain; every note's steps sent again over every earlier one's held
    // a song of long bent notes over each other up for minutes. Not at its start: the voices begun
    // then take a bend sent for it again as a glide of their own)
    const again = (cents: number, t: number) => (win || !under || t <= time ? sendBend(trackId, instrument, cents, t) : sendAgain(trackId, instrument, cents, t));
    const sendAll = () => {
      // (Live, sent again over the earlier ones' steps as one, see bendWindow.ts; an export's too
      // once one has begun over an earlier one, see windowedExport)
      if (win) windowFor(trackId, instrument).steps(curve, time, end);
      else for (const [t, cents] of curve.pts) again(cents, t);
      // (Live, and at the song's bend sent for after the earlier ones' releases, see bendWindow.ts)
      if (win && bentNotes.get(instrument)?.length) windowFor(trackId, instrument).over(curve, time, under ? end : -Infinity, until);
      // (Live, the song's bend after the earlier ones' releases is sent again above: only those sounding)
      // (An export: the steps of one at the same times as one done already are sent again already)
      const done = new Set<BendCurve>();
      for (const o of win ? soundingOf(instrument, time) : (bentNotes.get(instrument) ?? [])) {
        if (o.start > time) continue;
        if (o.end > time) {
          const times = o.sameTimes ?? o.steps;
          if (!win && !done.has(times)) {
            done.add(times);
            const pts = o.steps.pts;
            for (let i = Math.max(0, stepAfter(o.steps, time)); i < pts.length && pts[i][0] < end; i++) again(curveAt(curve, pts[i][0]), pts[i][0]);
          }
          if (o.end < end) {
            if (win) sendBend(trackId, instrument, own(o.end), o.end);
            else again(curveAt(curve, o.end), o.end);
          }
        }
        // (and the song's bend sent for after one's release)
        if (!win && o.backAt !== undefined && o.backAt > time && o.backAt < until) again(curveAt(curve, o.backAt), o.backAt);
      }
      // At its end: back to an earlier one still held; else its bend stays with its release, and
      // the song's bend (a clip's there, else centre) comes back once that's over, or just before
      // its instrument's next note (see backBefore)
      const held = heldNoteAt(instrument, end, note2);
      // (Another note sounding on past it: back at its end too, see soundsTo)
      if (held || (soundsTo.get(instrument) ?? -Infinity) > end + 1e-9) {
        note2.until = end;
        sendBend(trackId, instrument, heldOrLane(held, end, laneBendAt(trackId, Math.round(transport.getTicksAtTime(end)), end)), end);
      } else {
        sendBend(trackId, instrument, laneBendAt(trackId, Math.round(transport.getTicksAtTime(until)), until), until);
        backAt(note2, until);
      }
    };
    if (win) windowFor(trackId, instrument).batch(time, sendAll, under);
    else sendAll();
    // Kept while it sounds, for a hold point to keep its bend (the ones long gone let go of)
    // (and one whose song's bend after its release is still to come: see playNotes)
    // (Live, one whose song's bend after its release is still to come isn't kept for it: the bend
    // window sends later notes' bends again there, see backAt)
    const list = keptBentNotes(instrument, time, win);
    // (An export: a chord's notes sliding alike have their steps at the same times, see sendAll)
    const twin = !win && under ? list.find((x) => x.end > time && sameTimes(x.steps, curve)) : undefined;
    if (twin) note2.sameTimes = twin.sameTimes ?? twin.steps;
    const order = list.length ? (startOrder.get(instrument) ?? { sorted: true, longest: 0 }) : { sorted: true, longest: 0 };
    order.sorted = order.sorted && (!list.length || list[list.length - 1].start <= note2.start);
    order.longest = Math.max(order.longest, note2.end - note2.start);
    startOrder.set(instrument, order);
    list.push(note2);
    bentNotes.set(instrument, list);
  };
  /** Play notes at `time`, the expressive ones each on its own. */
  const playNotes = (trackId: string, instrument: TrackInstrument, all: PlayableNote[], time: number) => {
    // A one-note instrument plays the loudest of them, its own bend with it (handed out one by one,
    // the plain notes then each with its own bend, it would play the last, sliding there from the others)
    const notes = all.length > 1 && instrument.oneNote?.() ? [all.reduce((a, b) => (b.velocity > a.velocity ? b : a))] : all;
    // (a voice gliding between chords always on a voice of its own: see playExpressive)
    const expressive = notes.filter((n) => n.glide || isExpressive(n.expr, durationToBars(n.duration)));
    const play = () => {
      if (instrument.bend) {
        const spb = 240 / transport.bpm.value;
        let to = soundsTo.get(instrument) ?? -Infinity;
        for (const n of notes) {
          const end = time + durationToBars(n.duration) * spb;
          to = Math.max(to, end);
          // Begun while a bent note is held and sounding on past it: that note's bend ends with it
          // (The song's bend it sent for after its release stays: a bent note begun later and still
          // sounding there sends its own again there, see playExpressive)
          for (const b of soundingOf(instrument, time)) {
            if (!(b.start < time && time < b.end && end > b.end + 1e-9 && b.until > b.end)) continue;
            const was = b.until;
            b.until = b.end;
            letGoAtEnd(trackId, instrument, b, was);
          }
        }
        soundsTo.set(instrument, to);
      }
      const plain = notes.filter((n) => !n.glide && !isExpressive(n.expr, durationToBars(n.duration)));
      if (plain.length) instrument.play(plain, time);
      for (const n of expressive) playExpressive(trackId, instrument, n, time);
    };
    // (A voice gliding between chords bends itself alone)
    const bending = expressive.filter((n) => n.expr?.bend?.length && !n.glide).length;
    // An export's first note with its own bend begun over an earlier one still sounding: from here
    // its instrument's bends go through a bend window (see windowedExport)
    if (!live && bending && instrument.bend && !windowedExport.has(instrument) && soundingOf(instrument, time).some((o) => o.start < time && o.end > time)) windowExport(trackId, instrument, time);
    if (!windowed(instrument) || !instrument.bend || !(bending || bentNotes.get(instrument)?.length)) {
      play();
      return;
    }
    // Live, the notes begun together as one: the bends they send again over each other's steps
    // (and over the earlier ones' they end) given once (a chord of many long bent notes, or
    // thousands of short ones over each other, held Play up for minutes)
    const sounding = soundingOf(instrument, time).some((o) => o.start <= time && o.end > time);
    windowFor(trackId, instrument).batch(time, play, bending > 0 && (sounding || bending > 1));
  };

  /**
   * `place`: where `time` is in the song (seconds from bar 1, see songPlace.ts), for what's picked
   * for each note by a hash: the same live and in an export, wherever playback began.
   */
  const playGroup = (instrument: TrackInstrument, group: NoteGroup, time: number, place: number) => {
    const f = feel.get(group.trackId);
    // A song's notes carry their turns and a chord its strum to the instrument (see takeTurns.ts)
    const taken = (n: PlayableNote, i: number): PlayableNote => (group.turns || group.down !== undefined ? { ...n, ...(group.turns?.[i] ? { turns: group.turns[i] } : {}), ...(group.down !== undefined ? { down: group.down } : {}) } : n);
    if (!f) {
      const notes = group.turns || group.down !== undefined ? group.notes.map(taken) : group.notes;
      atSongPlace(time, place, () => playNotes(group.trackId, instrument, notes, time));
      return;
    }
    const velocities = humanVelocities(group, f);
    const drifted = (n: PlayableNote, i: number, seed: number) => {
      const drift = noteDrift(seed, f.human);
      const note = f.pitched ? detuned(n.note, drift.cents, (name) => Tone.Frequency(name).toFrequency()) : n.note;
      return { note: { ...taken(n, i), note, velocity: velocities[i] }, late: drift.late };
    };
    // (gliding voices drift each by its own seed, its first note's drift: see glided)
    if (f.together && !group.voices) {
      const first = drifted(group.notes[0], 0, group.seeds[0]);
      const notes = group.notes.map((n, i) => (i === 0 ? first.note : drifted(n, i, group.seeds[0]).note));
      atSongPlace(time + first.late, place + first.late, () => playNotes(group.trackId, instrument, notes, time + first.late));
      return;
    }
    group.notes.forEach((n, i) => {
      const d = drifted(n, i, group.seeds[i]);
      atSongPlace(time + d.late, place + d.late, () => playNotes(group.trackId, instrument, [d.note], time + d.late));
    });
  };

  const fire = (tick: number) => {
    // Tone's TickSource can hand the Transport the same tick twice when it lands exactly on
    // the boundary between two clock updates (floating-point rounding). The WAV export steps
    // its clock in 128-sample blocks, so at 140 BPM that's the downbeat of every 8th bar:
    // those notes played twice (flammed kicks, +6 dB samples). A repeat at the same time is
    // skipped; a loop pass comes back at a later time and plays as normal.
    let lastTime = -Infinity;
    return (tickTime: number) => {
      if (Math.abs(tickTime - lastTime) < 1e-4) return;
      lastTime = tickTime;
      const all = byTick.get(tick);
      if (!all) return;
      // (with their takes: see takesOf)
      const taken = takeTracks.size ? all.map(withTakes) : all;
      // Notes that sit this pass out don't play, wake their track or pump anything
      const gated = taken.some((g) => g.conds) ? taken.map((g) => gate(g, tick)).filter((g): g is NoteGroup => !!g) : taken;
      // (Glide between chords: the gliding voices in place of the notes they play, where the instrument glides)
      const songSwingNow = swing();
      const tempoNow = tempoOf();
      const groups = glided(gated, (g, t) => (straight.has(g.trackId) ? 0 : noteLateness(g, t, songSwingNow, tempoNow, transport.PPQ)));
      // How late swing and a row's shift play a note: by the tempo the map has at its tick, the same
      // live and in every export, in a tempo glide too (see noteLateness)
      const songSwing = swing();
      const tempo = tempoOf();
      const lateOf = (g: NoteGroup) => (straight.has(g.trackId) ? 0 : noteLateness(g, tick, songSwing, tempo, transport.PPQ));
      // Bends first, so notes starting on the same tick start bent; a clip's end before the
      // next clip's start, so the next clip's bend wins
      for (const ends of [true, false]) {
        for (const { trackId, pitch } of groups) {
          if (!pitch || !!pitch.end !== ends) continue;
          const instrument = instrumentFor(trackId);
          // Bend and vibrato; the mod wheel is dynamics (handed back to velocity at the clip's end)
          if (pitch.pitch && instrument?.bend) {
            const reset = holding.size ? endHolding(instrument, tickTime) : undefined;
            // A note's own bend off rest wins over the clip's while it's held (the clip's, sent again
            // every 16th, pulled a slide back each time); ringing on after its end, until the clip
            // bends off rest, or at once where its own bend is back at rest (see BentNote.until)
            const own = reset === undefined ? noteInForce(instrument, tickTime) : undefined;
            const ownOff = own !== undefined && Math.abs(noteBendAt(instrument, tickTime) ?? 0) >= REST_CENTS;
            if (!own || (tickTime < own.end ? !ownOff : !ownOff || pitch.cents !== 0 || !!pitch.vib)) {
              if (own) for (const n of bentNotes.get(instrument) ?? []) if (n.end <= tickTime && n.until > tickTime) n.until = Math.max(n.end, tickTime - BACK_BEFORE_NOTE);
              sendBend(trackId, instrument, pitchCents(pitch, tickTime), reset ?? tickTime, reset !== undefined);
            }
          }
          if (instrument?.dynamics && (pitch.dyn !== undefined || pitch.end)) safely(() => instrument.dynamics!(pitch.end ? null : pitch.dyn!, tickTime));
        }
      }
      for (const { trackId, cc } of groups) {
        if (!cc) continue;
        const instrument = instrumentFor(trackId);
        if (instrument?.cc) sendCc(trackId, instrument, cc.cc, cc.value, tickTime);
      }
      // In a loop: a note ends where the loop goes round, at the latest (see loopTicksOf), by the
      // tempo between here and there (a note's length is read at the tempo where it starts)
      const loop = loopTicksOf();
      const left = loop && tick >= loop[0] && tick < loop[1] ? Math.round(secondsBetween(ticksToBar(tick), ticksToBar(loop[1]), tempoOf()) * ((transport.bpm.value * transport.PPQ) / 60) * 1e6) / 1e6 : Infinity;
      const ticksPerBar = transport.PPQ * 4;
      // Where this tick is in the song (from bar 1, along the tempo map), for what's picked for its
      // notes by a hash: the same on every pass, from wherever playback began, and in an export
      const place = barToSeconds(ticksToBar(tick), tempoOf());
      const inPass = (notes: PlayableNote[]) => (left === Infinity || !notes.some((n) => durationToBars(n.duration) * ticksPerBar > left + 1e-6) ? notes : notes.map((n) => (durationToBars(n.duration) * ticksPerBar > left + 1e-6 ? { ...n, duration: `${Math.max(1, Math.round(left))}i` } : n)));
      for (const group of groups) {
        const { trackId, seeds, swung, pitch, cc } = group;
        if (pitch || cc) continue;
        const notes = inPass(group.notes);
        const late = lateOf(group);
        const time = tickTime + late;
        const instrument = instrumentFor(trackId);
        if (!instrument) continue;
        // Its first note after a jump that left a bent note's bend held: the song's bend here first
        const reset = holding.size && instrument.bend ? endHolding(instrument, time) : undefined;
        if (reset !== undefined) sendBend(trackId, instrument, laneBendAt(trackId, tick, time), reset, true);
        // One ringing on with its bend lets go of it (see backBefore)
        else if (instrument.bend) backBefore(trackId, instrument, tick, time);
        // (The song's own notes, live: not ones played from outside it, see onLiveNote)
        const played = { trackId, notes, seeds, swung, ...(group.turns ? { turns: group.turns } : {}), ...(group.down !== undefined ? { down: group.down } : {}), ...(group.voices ? { voices: true as const } : {}) };
        if (live) songNotes(() => safely(() => playGroup(instrument, played, time, place + late)));
        else safely(() => playGroup(instrument, played, time, place + late));
      }

      if (onActivity) {
        const spb = 240 / transport.bpm.value;
        for (const group of groups) onActivity(group.trackId, tickTime + lateOf(group), inPass(group.notes).reduce((most, n) => Math.max(most, durationToBars(n.duration) * spb), 0));
      }
      if (onNotes) for (const group of groups) if (!group.pitch && !group.cc) onNotes(group.trackId, tickTime + lateOf(group));
      if (!onKick) return;
      for (const group of groups) {
        const key = kitOf.get(group.trackId);
        if (!key) continue;
        if (group.notes.some((n) => pumpHitOf(key, n.note) === 'kick')) onKick(group.trackId, tickTime + lateOf(group), 'kick');
        if (group.notes.some((n) => pumpHitOf(key, n.note) === 'snare')) onKick(group.trackId, tickTime + lateOf(group), 'snare');
      }
    };
  };

  return {
    update: (tracks, clips) => {
      const trackIds = new Set(tracks.map((t) => t.id));
      // A frozen drum track (live view: an audio track) still sends its kicks, by the kit it was
      kitOf = pumpKitsOf(tracks);
      feel = new Map();
      tails = new Map(tracks.map((t) => [t.id, bendTailSeconds(t)]));
      straight = new Set(tracks.filter(isDropTrack).map((t) => t.id));
      glideTracks = new Set(tracks.filter(chordGlideSupport).map((t) => t.id));
      const glidesOn = new Set(clips.filter((c) => c.glide).map((c) => c.id));
      for (const t of tracks) {
        const f = straight.has(t.id) ? undefined : humanFeelOf(t);
        if (f) feel.set(t.id, f);
      }
      const nextEntries = new Map<string, ClipEntry>();
      const nextByTick = new Map<number, NoteGroup[]>();
      const trackById = new Map(tracks.map((t) => [t.id, t]));
      const roleMemo = new Map<string, string>();
      // The tracks whose instrument plays takes in turn or strums, and their clips' groups (see takesOf)
      const takers = new Map<string, ClipEntry[]>();
      for (const t of tracks) if (takesKind(t.instrumentKey)) takers.set(t.id, []);
      for (const clip of clips) {
        if (!trackIds.has(clip.trackId)) continue;
        const prev = entries.get(clip.id);
        const role = feelRole(clip, trackById.get(clip.trackId), clips, roleMemo);
        const meter = role ? meterOf() : undefined;
        const entry = prev && prev.role === role && prev.meter === meter && sameNotes(prev.clip, clip) ? prev : newEntry(clip, role, meter);
        nextEntries.set(clip.id, entry);
        takers.get(clip.trackId)?.push(entry);
        for (const [tick, group] of entry.groups) {
          const list = nextByTick.get(tick);
          if (list) list.push(group);
          else nextByTick.set(tick, [group]);
        }
      }
      // A track's version changes with its instrument, Expressive switch, Human insert or any of its
      // clips' groups (a clip changed, moved, added, taken away or put in another order)
      const nextTakes = new Map<string, { track: Track; entries: ClipEntry[]; version: number; byPlace: boolean }>();
      for (const [id, list] of takers) {
        const track = trackById.get(id)!;
        const was = takeTracks.get(id);
        const same = !!was && was.track.instrumentKey === track.instrumentKey && !!was.track.expressive === !!track.expressive && was.track.fx.human === track.fx.human && was.entries.length === list.length && was.entries.every((e, i) => e === list[i]);
        nextTakes.set(id, { track, entries: list, version: same ? was.version : ++takeVersions, byPlace: takesFollowPlaces(track.instrumentKey, !!track.expressive) });
      }
      takeTracks = nextTakes;
      for (const id of takeCache.keys()) if (!takeTracks.has(id)) takeCache.delete(id);
      entries = nextEntries;
      // Gliding voices whose clip no longer glides (switched off, deleted) or whose track's instrument
      // no longer does: let go now, their next notes as written
      if (glideVoices.size && transport.state === 'started') {
        const now = live ? liveContext.rawContext.currentTime : transport.context.currentTime;
        endGlides(now, (g) => !glideTracks.has(g.trackId) || !g.clipId || !glidesOn.has(g.clipId));
      }
      byTick = nextByTick;
      runs = clipRuns(clips);

      for (const [tick, id] of events) {
        if (byTick.has(tick)) continue;
        transport.clear(id);
        events.delete(tick);
      }
      for (const tick of byTick.keys()) {
        if (!events.has(tick)) events.set(tick, transport.schedule(fire(tick), `${tick}i`));
      }
    },
    earliest: () => {
      let most = 0;
      for (const e of entries.values()) if (!straight.has(e.clip.trackId)) for (const [, g] of e.groups) if (g.shift && -g.shift > most) most = -g.shift;
      return most;
    },
    hold: (bar, time) => holdLanes(barToTicks(bar), time),
    holdTrack: (trackId, time) => {
      if (transport.state !== 'started') return;
      const ticks = transport.getTicksAtTime(time);
      if (!Number.isFinite(ticks)) return;
      // (A note with its own bend that sounds on while the track was silent keeps it; one that
      // ended, or was let go, isn't kept: see noteBendAt and letGo)
      holdLanes(Math.round(ticks), time, trackId);
    },
    letGo: forgetNotes,
    letGoTail,
    forget: forgetInstrument,
    workOutTakes: () => {
      const tempo = tempoOf();
      const songSwing = swing();
      for (const [id, t] of takeTracks) {
        if (takesCurrent(t, takeCache.get(id), tempo, songSwing)) continue;
        workOut(id, t, tempo, songSwing);
        return true;
      }
      return false;
    },
    dispose: () => {
      transport.off('loop', onLoop);
      transport.off('start', onStart);
      transport.off('stop', onStop);
      transport.off('pause', onPause);
      events.forEach((id) => transport.clear(id));
      events.clear();
      stopFeeding();
      stopWindows();
      byTick.clear();
      entries.clear();
    },
  };
}

let liveSchedule: ClipSchedule | null = null;
let liveAudioClips: AudioClipSchedule | null = null;
let liveSwing = 0;
let liveLoop: LoopRegion | null = null;

/** Bring the live Transport's events in line with the timeline clips. */
export function rescheduleClips(tracks: Track[], clips: Clip[]): void {
  liveSchedule ??= createClipSchedule(liveTransport, scheduledInstrument, pumpOnKick, () => liveSwing, pumpOnTrack, trackActivity, () => liveLoop, getSongMeter, () => (liveLoop ? [barToTicks(liveLoop.inBar), barToTicks(liveLoop.outBar)] : null));
  liveSchedule.update(tracks, clips);
  liveTakesSoon();
  // Audio clips play their sound files on the live mix's own Transport (the global one is the
  // export's while a WAV render sets up)
  liveAudioClips ??= createAudioClipSchedule(liveMix.bus.context.transport, getLiveClipBus, getLiveTempo);
  liveAudioClips.update(tracks, clips);
}

// An Audio track rebuilt while playing (its plugin effects changed) carries on on its new bus
onClipBusRebuilt((trackId) => liveAudioClips?.restartTrack(trackId));
// A track heard again, or its plugin just loaded, while playing: its controllers where the song is
onTrackHeardAgain((trackId) => liveSchedule?.holdTrack(trackId, liveContext.now()));
// Stop, Pause or Free memory let every voice go: no note's own bend is kept at a hold point after
onVoicesLetGo(() => liveSchedule?.letGo());
// A key played live on an instrument whose song note rings on with its bend
onLiveNote((inst, time) => liveSchedule?.letGoTail(inst, time));
// A track deleted, or given another instrument, while playing: nothing more goes to the old one
onInstrumentGone((inst) => liveSchedule?.forget(inst));

let tempoEvents: number[] = [];

/**
 * Apply loop region and tempo (a steady one or a map) to liveTransport, and swing to the clips
 * played on it. The tempo map plays as Transport events at each change and at the loop's In
 * point (where a loop jumps back to), and the tempo is set now for wherever the Transport is.
 */
export function syncTransport(loop: LoopRegion, tempo: Tempo, swing: number): void {
  liveTransport.loopStart = `${barToTicks(loop.inBar)}i`;
  liveTransport.loopEnd = `${barToTicks(loop.outBar)}i`;
  liveTransport.loop = loop.enabled;
  liveLoop = loop.enabled ? { ...loop } : null;
  for (const id of tempoEvents) liveTransport.clear(id);
  tempoEvents = scheduleTempo(liveTransport, tempo, loop.enabled ? loop.inBar : null);
  setLiveTempo(tempo);
  const now = liveContext.now();
  applyTempoAt(liveTransport, tempo, ticksToBar(liveTransport.getTicksAtTime(now)), now);
  liveSwing = swing;
  liveTakesSoon();
}

/**
 * How long the tempo, the swing and the song must stay as they are before the takes a change left
 * out of date are worked out (see takesOf): a slider or a note dragged changes them many times a
 * second, each worked out once only. Longer while playing, when the takes worked out before play on.
 */
const TAKES_SETTLE_MS = { playing: 250, stopped: 100 };
let takesTimer: ReturnType<typeof setTimeout> | null = null;
let takesIdle: number | null = null;
const stopTakesWork = () => {
  if (takesTimer !== null) clearTimeout(takesTimer);
  if (takesIdle !== null && typeof cancelIdleCallback === 'function') cancelIdleCallback(takesIdle);
  takesTimer = takesIdle = null;
};
/** Run `go` once the page has a moment (idle; at the latest `timeout` ms on) */
const whenIdle = (go: () => void, timeout: number) => {
  if (typeof requestIdleCallback === 'function') takesIdle = requestIdleCallback(go, { timeout });
  else takesTimer = setTimeout(go, 0);
};
/** Hand the page back for a moment between two tracks' takes (no 4 ms timer clamp) */
const yieldToPage = () =>
  new Promise<void>((resolve) => {
    const c = new MessageChannel();
    c.port1.onmessage = () => {
      c.port1.close();
      resolve();
    };
    c.port2.postMessage(0);
  });

/**
 * After a change to the song, the tempo or the swing: the live tracks' takes it left out of date
 * are worked out a track at a time once the changes stop for a moment (TAKES_SETTLE_MS), while
 * stopped when the page is idle (so Play finds them ready).
 */
function liveTakesSoon(): void {
  if (!liveSchedule) return;
  stopTakesWork();
  const next = () => {
    takesTimer = takesIdle = null;
    if (liveTransport.state === 'started') takesTimer = setTimeout(step, 0);
    else whenIdle(step, 500);
  };
  const step = () => {
    takesTimer = takesIdle = null;
    if (liveSchedule?.workOutTakes()) next();
  };
  takesTimer = setTimeout(next, liveTransport.state === 'started' ? TAKES_SETTLE_MS.playing : TAKES_SETTLE_MS.stopped);
}

/** Before Play, how long the takes are worked out for before the page is handed back for a moment */
const TAKES_SLICE_MS = 40;
/** Work out tracks' takes for up to TAKES_SLICE_MS (at least one track); false once none is left */
const takesSlice = (): boolean => {
  const from = performance.now();
  while (liveSchedule?.workOutTakes()) if (performance.now() - from >= TAKES_SLICE_MS) return true;
  return false;
};

/**
 * Before Play starts the Transport: every live track's takes worked out (in slices, the page
 * handed back between them), so the first notes aren't held up working them out in the
 * scheduler's first look-ahead. Null when they're all ready (worked out now, if it took little).
 */
export function liveTakesReady(): Promise<void> | null {
  if (!takesSlice()) return null;
  stopTakesWork();
  return (async () => {
    do await yieldToPage();
    while (takesSlice());
  })();
}

/**
 * Release sustained voices (tracks and deck) so nothing hangs after Stop. `heard`: on Pause, the
 * time on the audio clock being heard now (see releaseAllLiveVoices).
 */
export function releaseAllVoices(heard?: number): void {
  releaseAllLiveVoices(heard);
  releaseAuditionSamplers();
}
