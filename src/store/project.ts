import { ROOM_STYLE_IDS } from '../audio/effects/roomIR';
import type { RoomStyle } from '../audio/effects/roomIR';
import { normalizeExpression } from './expression';
import { normalizeStepLanes } from './stepLanes';
import { normalizeClipGlide } from './chordGlide';
import { normalizeClipArp, withoutStaleArp } from './clipArp';
import { normalizeNoteExpression } from './noteExpression';
import { normalizeChance, normalizeCond } from './noteChance';
import { compSegments, normalizeTakes } from './takes';
import { REVERB_SEND_MAX, RING_MAX, TOTAL_BARS, isAutomationParam, durationToBars, readNoteDuration } from './timelineTypes';
import { clampBpm, parseMeter, sortedPoints, type Meter, type MeterPoint, type TempoPoint } from '../audio/tempoMap';
import type { AutomationParam, CustomSample, EmbeddedSound, FrozenTrack, MasterFx, MasterSettings, Clip, CompSegment, InstrumentKey, LauncherSlot, LoopRegion, Marker, NoteEvent, Stinger, Track, TransitionRule, ProjectVideo, WamPlugin } from './timelineTypes';
import { normalizeSynthPatch } from './synthPatch';
import { parseBassFields } from './bassTools';
import { normalizeDrumDesign } from './drumDesign';
import { normalizeClipGroove } from './drumGroove';
import { normalizeMulti, normalizeRack } from './sampleKits';
import { DEFAULT_FRAME_RATE, DEFAULT_MASTER_FX, isFrameRate, isWobbleRate, normalizeMasterSettings, normalizeTrackFx } from './timelineTypes';
import type { FrameRate } from './timelineTypes';
import { currentInstrumentKey, isInstrumentKey } from '../audio/instrumentCatalog';
import { parseAutomation } from '../audio/automation';
import { MECHANICS_MAX } from '../audio/samplers/pianoFeel';
import { breakLoops } from './buses';
import { folderName, trackColor } from './folders';
import { parseMarkers } from './markers';
import { parseStingers } from './stingers';
import { parseGameSfx, type GameSfx } from './gameSfx';
import { parseCostumes, parseStateOptions, type Costume, type StateOptions } from './costumes';
import { parseGameParams, type GameParam } from './gameParams';
import { parseTransitions } from './transitions';
import { parseCurves, type IntensityCurve } from './intensity';
import { normalizeClipAudio, normalizeSlicer, parseEmbeddedSounds } from './audioClips';
import { normalizeUserTable } from '../audio/plugins/userTable';
import { isPrototypeName, withSafeIds } from './ownKey';
import { cutToBytes, noControls, notReserved, oneLineName, textName } from './kitNames';
import { capSong, overWords, type OverCaps } from './songCaps';
import { FILE_MARKS, withFileMarks, type FileNameOf } from './ownFiles';

/**
 * Project file format (.fledgetone.json) and browser autosave.
 * Selection state is not saved; everything else needed to rebuild the arrangement is.
 * Files and autosaves from before the rename (GrooveForge) still load.
 */
export const PROJECT_FORMAT = 'fledgetone-project';
/** Earlier names of the format, still opened */
const LEGACY_FORMATS = ['bos-beat-box-project', 'grooveforge-project'];
export const PROJECT_VERSION = 1;
const AUTOSAVE_KEY = 'bos-beat-box.autosave.v1';
const LEGACY_AUTOSAVE_KEYS = ['grooveforge.autosave.v1'];
/** The previous session, set aside at startup (see preservePreviousSession). */
const PREVIOUS_SESSION_KEY = 'bos-beat-box.autosave.previous';
/** An autosave that couldn't be read at startup, kept as it was rather than overwritten */
const UNREADABLE_KEY = 'bos-beat-box.autosave.unreadable';
/**
 * A full copy of the last session when it opened without some of it (past the most a song opens
 * with, see songCaps.ts): kept apart, so the autosave of what opened doesn't write over the only
 * copy with all of it.
 */
const LEFT_OUT_KEY = 'bos-beat-box.autosave.leftout';
/**
 * The id of the song being opened, until the studio (or Pocket) has shown it: still there at the
 * next startup, it means that song stopped the app from showing, so it isn't opened again by
 * itself (see markOpening, setAsidePreviousSession).
 */
const OPENING_KEY = 'fledgetone.opening';

export interface ProjectData {
  format: typeof PROJECT_FORMAT;
  version: number;
  name: string;
  bpm: number;
  swing: number;
  loopRegion: LoopRegion;
  tracks: Track[];
  clips: Omit<Clip, 'isSelected'>[];
  masterFx: MasterFx;
  /**
   * Timecode frame rate. Optional, so older versions of the app still open newer files (versions
   * that don't know 23.976 or 29.97 count those projects in 30 fps).
   */
  fps?: FrameRate;
  /** 29.97 timecode counted in drop-frame (optional; absent means non-drop). */
  dropFrame?: boolean;
  /**
   * What clips' mod wheel lanes are: 'dynamics' (soft to loud) in files saved since it became so.
   * In older files it was vibrato, and opening them moves those lanes to the Vibrato lane.
   */
  modWheel?: 'dynamics';
  /** Named points on the timeline (optional; older files have none). */
  markers?: Marker[];
  /**
   * The sound files the audio clips, Slicer and Sampler tracks play, by content hash (optional).
   * Save embeds them so the file is complete; the browser autosave keeps only their ids (the
   * sounds themselves stay in the browser's sound library, see src/audio/soundLibrary.ts).
   */
  sounds?: EmbeddedSound[];
  /** The master section's glue, OTT, stereo width and Level (optional; older files have the inserts off and no Level: 0 dB). */
  master?: Omit<MasterSettings, 'level'> & { level?: number };
  /** Game stingers (optional; older files have none). */
  stingers?: Stinger[];
  /** Game sound effects for the game kit (optional; older files have none). */
  sfx?: GameSfx[];
  /** Game costumes: the song played other ways (optional; older files have none). */
  costumes?: Costume[];
  /** Game parameters: named values the game sets, each moving several things (optional). */
  gameParams?: GameParam[];
  /** How each game state plays (shuffled pieces, silences), by section marker id (optional). */
  stateOptions?: Record<string, StateOptions>;
  /** Transitions into game states, by section marker id (optional; absent means straight cuts). */
  transitions?: Record<string, TransitionRule>;
  /** Intensity: the level now (0 to 1) and each stem group's curve (optional). */
  intensity?: { value: number; curves: Record<string, IntensityCurve> };
  /** The reference video (optional) */
  video?: ProjectVideo;
  /** Tempo changes after bar 1 (optional; absent means one tempo throughout) */
  tempoPoints?: TempoPoint[];
  /** The time signature from bar 1 (optional; absent means 4/4) */
  meter?: Meter;
  /** Time signature changes (optional) */
  meterPoints?: MeterPoint[];
  /**
   * Which song this is, the same through renames and saves (optional; a song from an older file
   * gets one when it opens). Its kept versions in this browser are found by it (versions.ts).
   */
  songId?: string;
  /**
   * 1 in a song whose every name made from a file's or a folder's name carries `nameFromFile`
   * (see ownFiles.ts): its marks alone say which names go when it leaves the machine. Absent in
   * older files, which are checked against their sounds' file names too.
   */
  fileMarks?: number;
}

export interface ProjectSnapshot {
  name: string;
  /** Which song this is (older projects don't say: they get one when they open) */
  songId?: string;
  /** Every name made from a file is marked (see ProjectData.fileMarks): absent in a song from before */
  fileMarks?: number;
  bpm: number;
  swing: number;
  loopRegion: LoopRegion;
  tracks: Track[];
  clips: Clip[];
  /** Shared reverb / delay settings (older projects don't have them). */
  masterFx?: MasterFx;
  /** Timecode frame rate (older projects don't have it: they counted in 30 fps). */
  fps?: FrameRate;
  /** Drop-frame timecode, only ever true at 29.97 (older projects don't have it). */
  dropFrame?: boolean;
  /** Markers, in position order (older projects don't have any). */
  markers?: Marker[];
  /** Embedded sound files (a saved file has them; autosaves and the store's own snapshot don't). */
  sounds?: EmbeddedSound[];
  /** The master section's inserts (older projects don't have them: both off). */
  master?: MasterSettings;
  /** Game stingers (older projects don't have any). */
  stingers?: Stinger[];
  /** Game sound effects (older projects don't have any). */
  sfx?: GameSfx[];
  /** Game costumes (older projects don't have any). */
  costumes?: Costume[];
  /** Game parameters (older projects don't have any). */
  gameParams?: GameParam[];
  /** How each game state plays, by section marker id. */
  stateOptions?: Record<string, StateOptions>;
  /** Transitions into game states, by section marker id. */
  transitions?: Record<string, TransitionRule>;
  /** Intensity: the level now and each stem group's curve. */
  intensity?: { value: number; curves: Record<string, IntensityCurve> };
  /** The reference video, if one is loaded */
  video?: ProjectVideo;
  /** Tempo changes (older projects don't have any) */
  tempoPoints?: TempoPoint[];
  /** The time signature from bar 1 (older projects are 4/4) */
  meter?: Meter;
  /** Time signature changes */
  meterPoints?: MeterPoint[];
  /**
   * Set by parseProject only: how many tracks and clips of the file couldn't be read and were
   * left out (from a newer version of the app, or damaged). Absent when everything was read.
   */
  unread?: {
    tracks: number;
    clips: number;
    /** Notes past the most a song opens with (songCaps.ts) */
    notes?: number;
    /** Of everything else, how many were past the most a song opens with (songCaps.ts) */
    over?: Omit<OverCaps, 'notes'>;
  };
}

export { MAX_CLIP_NOTES, MAX_SONG_NOTES } from './songCaps';

/**
 * What a song left out when it opened (see ProjectSnapshot.unread), in words: `parts` the tracks
 * and clips this version can't read ("2 tracks and 1 clip"), `over` what was past the most a song
 * opens with ("180,000 notes over the most a song opens with (20,000 in a clip, 200,000 in all)").
 */
export function unreadWords(unread: NonNullable<ProjectSnapshot['unread']>): { parts: string; over: string } {
  const { tracks, clips, notes = 0, over = {} } = unread;
  const n = (count: number, what: string) => `${count.toLocaleString('en-US')} ${what}${count === 1 ? '' : 's'}`;
  return {
    parts: [tracks ? n(tracks, 'track') : '', clips ? n(clips, 'clip') : ''].filter(Boolean).join(' and '),
    over: overWords({ ...over, ...(notes ? { notes } : {}) }),
  };
}

/** The master settings as a file has them: the Level only when it isn't 0 dB (files keep opening in older versions the same). */
function masterForFile({ level, ...rest }: MasterSettings): Omit<MasterSettings, 'level'> & { level?: number } {
  return level ? { ...rest, level } : rest;
}

/**
 * `song` as a file has it. `known` is every other name each sound's file is known by (the sound
 * library's, and those a song opened in this page carried: soundFileNames), for one from before the
 * marks: what makes it a song with them is checked against them all, not only the names the file
 * embeds, or a name made from one of the others would stay unmarked in a file judged by its marks.
 */
export function serializeProject(song: ProjectSnapshot, known?: FileNameOf): ProjectData {
  // A song from before the marks gets them here when its sounds go with it (Save embeds them)
  const p = withFileMarks(song, known);
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    modWheel: 'dynamics',
    name: p.name,
    ...(p.songId ? { songId: p.songId } : {}),
    ...(p.fileMarks ? { fileMarks: FILE_MARKS } : {}),
    bpm: p.bpm,
    swing: p.swing,
    loopRegion: p.loopRegion,
    tracks: p.tracks,
    // (an arpeggio its notes were edited away from stays out: it would be dropped on opening anyway)
    clips: p.clips.map(({ isSelected: _isSelected, ...rest }) => withoutStaleArp(rest)),
    masterFx: p.masterFx ?? DEFAULT_MASTER_FX,
    fps: p.fps ?? DEFAULT_FRAME_RATE,
    dropFrame: p.dropFrame === true && p.fps === 29.97,
    markers: p.markers ?? [],
    ...(p.sounds?.length ? { sounds: p.sounds } : {}),
    master: masterForFile(normalizeMasterSettings(p.master)),
    ...(p.stingers?.length ? { stingers: p.stingers } : {}),
    ...(p.sfx?.length ? { sfx: p.sfx } : {}),
    ...(p.costumes?.length ? { costumes: p.costumes } : {}),
    ...(p.gameParams?.length ? { gameParams: p.gameParams } : {}),
    ...(p.stateOptions && Object.keys(p.stateOptions).length ? { stateOptions: p.stateOptions } : {}),
    ...(p.transitions && Object.keys(p.transitions).length ? { transitions: p.transitions } : {}),
    ...(p.intensity && (Object.keys(p.intensity.curves).length || p.intensity.value !== 1) ? { intensity: p.intensity } : {}),
    ...(p.video ? { video: p.video } : {}),
    ...(p.tempoPoints?.length ? { tempoPoints: p.tempoPoints } : {}),
    ...(p.meter && (p.meter.num !== 4 || p.meter.den !== 4) ? { meter: p.meter } : {}),
    ...(p.meterPoints?.length ? { meterPoints: p.meterPoints } : {}),
  };
}

/** Tempo changes from a file: each needs a position after bar 1 and a tempo (clamped to range). */
function parseTempoPoints(raw: unknown): TempoPoint[] {
  if (!Array.isArray(raw)) return [];
  const points = raw
    .filter((v): v is Record<string, unknown> => isObj(v) && isNum(v.bar) && isNum(v.bpm))
    .map((v, i): TempoPoint => ({ id: isStr(v.id) && v.id ? v.id : `tempo-${i}`, bar: Math.min(TOTAL_BARS, v.bar as number), bpm: clampBpm(v.bpm as number), ramp: v.ramp === true, ...(v.source === 'breathe' ? { source: 'breathe' as const } : {}) }))
    // (bar 1's tempo is the song's own; two changes on one bar: the later one in the file)
    .filter((p) => p.bar > 1 + 1e-9);
  const byBar = new Map<number, TempoPoint>();
  for (const p of points) byBar.set(Math.round(p.bar * 1e6), p);
  return sortedPoints([...byBar.values()]);
}

function parseMeterValue(v: unknown): Meter | null {
  if (!isObj(v) || !isNum(v.num) || !isNum(v.den)) return null;
  return parseMeter(`${Math.round(v.num)}/${Math.round(v.den)}`);
}

function parseMeterPoints(raw: unknown): MeterPoint[] {
  if (!Array.isArray(raw)) return [];
  const out: MeterPoint[] = [];
  raw.forEach((v, i) => {
    const m = parseMeterValue(v);
    if (m && isObj(v) && isNum(v.bar) && v.bar > 1) out.push({ id: isStr(v.id) && v.id ? v.id : `meter-${i}`, bar: Math.min(TOTAL_BARS, v.bar), ...m });
  });
  return sortedPoints(out);
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';

/**
 * The Sampler's own sound: a sound library id, or, from projects saved before the library, the
 * audio file itself as a data: URL (loadProject moves it into the library). Kept only if it has one.
 */
function parseSample(v: unknown): CustomSample | undefined {
  if (!isObj(v)) return undefined;
  const soundId = isStr(v.soundId) && v.soundId ? v.soundId : undefined;
  const dataUrl = !soundId && isStr(v.dataUrl) && v.dataUrl.startsWith('data:') ? v.dataUrl : undefined;
  if (!soundId && !dataUrl) return undefined;
  return { name: isStr(v.name) ? v.name : 'Sample', ...(soundId ? { soundId } : { dataUrl }), root: isStr(v.root) ? v.root : 'C4' };
}

/** A frozen sound's level is at most this far from 0 dB (the clip gain's range, see freezeActions.ts). */
const FROZEN_GAIN_MAX_DB = 24;
/** A frozen sound is at most this long (an hour: more than the largest freeze the app keeps). */
const FROZEN_SECONDS_MAX = 3600;
/** The track EQ's range, as the app's own setter has it (setTrackEq). */
const EQ_MIN_DB = -24;
const EQ_MAX_DB = 12;
const eqDb = (v: unknown): number => (isNum(v) ? Math.max(EQ_MIN_DB, Math.min(EQ_MAX_DB, v)) : 0);

/** A frozen track's freeze (its sound isn't in the file: elsewhere the track plays live until frozen again). */
function parseFrozen(v: unknown): FrozenTrack | undefined {
  if (!isObj(v) || !isStr(v.soundId) || !isNum(v.startBar) || !isNum(v.seconds) || !isStr(v.fingerprint)) return undefined;
  // In what a freeze can be: on the timeline, and its level within the clip gain's ±24 dB (freezeActions.ts)
  return {
    soundId: v.soundId,
    startBar: Math.max(1, Math.min(TOTAL_BARS, v.startBar)),
    seconds: Math.max(0, Math.min(FROZEN_SECONDS_MAX, v.seconds)),
    gainDb: isNum(v.gainDb) ? Math.max(-FROZEN_GAIN_MAX_DB, Math.min(FROZEN_GAIN_MAX_DB, v.gainDb)) : 0,
    fingerprint: v.fingerprint,
  };
}

/** A track's launcher slots: one per scene (the first kept), each a clip without a place in the song. */
function parseSlots(raw: unknown, trackId: string): LauncherSlot[] {
  if (!Array.isArray(raw)) return [];
  const out: LauncherSlot[] = [];
  for (const x of raw.slice(0, 256)) {
    if (!isObj(x) || !isNum(x.scene) || x.scene < 0 || x.scene >= 64 || !isObj(x.clip)) continue;
    const scene = Math.floor(x.scene);
    if (out.some((o) => o.scene === scene)) continue;
    try {
      const c = parseClip({ ...x.clip, id: 'slot', trackId, startBar: 1 });
      out.push({
        scene,
        clip: {
          name: c.name,
          ...(c.nameFromFile ? { nameFromFile: true as const } : {}),
          lengthBars: c.lengthBars,
          notes: c.notes,
          ...(c.wobble ? { wobble: c.wobble } : {}),
          ...(c.groove ? { groove: c.groove } : {}),
          ...(c.audio ? { audio: c.audio } : {}),
          ...(c.expression ? { expression: c.expression } : {}),
          ...(c.stepLanes ? { stepLanes: c.stepLanes } : {}),
          ...(c.glide ? { glide: c.glide } : {}),
        },
      });
    } catch {
      // A slot this version can't read is left empty
    }
  }
  return out.sort((a, b) => a.scene - b.scene);
}

export function parseTrack(raw: unknown): Track {
  // A retired instrument opens on its replacement (RETIRED_INSTRUMENTS in the catalog)
  const v = isObj(raw) ? { ...raw, instrumentKey: currentInstrumentKey(raw.instrumentKey) } : raw;
  if (!isObj(v) || !isStr(v.id) || !isStr(v.name) || !isInstrumentKey(v.instrumentKey)) {
    throw new Error('a track is missing its id, name or instrument');
  }
  const eqObj = isObj(v.eq) ? v.eq : {};
  const automation = parseAutomation(v.automation);
  const slicer = normalizeSlicer(v.slicer);
  const synth = normalizeSynthPatch(v.synth);
  const frozen = parseFrozen(v.frozen);
  return {
    id: v.id,
    name: v.name,
    // Optional: its name was made from a file's or folder's (see ownFiles.ts)
    ...(v.nameFromFile === true ? { nameFromFile: true as const } : {}),
    // (A hex colour only: anything else is shown as a CSS value, and "url(...)" would be fetched)
    color: trackColor(v.color),
    instrumentKey: v.instrumentKey as InstrumentKey,
    isMuted: v.isMuted === true,
    isSoloed: v.isSoloed === true,
    isArmed: v.isArmed === true,
    // In range, whatever the file says (an out-of-range level throws in the audio engine)
    volume: isNum(v.volume) ? Math.max(-60, Math.min(6, v.volume)) : 0,
    pan: isNum(v.pan) ? Math.max(-1, Math.min(1, v.pan)) : 0,
    // In the range the EQ's own controls have (an out-of-range gain would be far louder than the app can set)
    eq: { low: eqDb(eqObj.low), mid: eqDb(eqObj.mid), high: eqDb(eqObj.high) },
    reverbSend: isNum(v.reverbSend) ? Math.max(0, Math.min(REVERB_SEND_MAX, v.reverbSend)) : 0,
    ...(isNum(v.distance) && v.distance > 0 ? { distance: Math.min(1, v.distance) } : {}),
    delaySend: isNum(v.delaySend) ? Math.max(0, Math.min(1, v.delaySend)) : 0,
    fx: normalizeTrackFx(v.fx),
    sample: parseSample(v.sample),
    // Optional: tracks from before automation (or without any) have none
    ...(automation ? { automation } : {}),
    // Optional: a Slicer track that has a sound loaded
    ...(slicer ? { slicer } : {}),
    // Optional: a Synth Designer track's patch
    ...(synth ? { synth } : {}),
    // Optional: a Drum Rack's pads, a Multi Sampler's sounds
    ...(normalizeRack(v.rack) ? { rack: normalizeRack(v.rack)! } : {}),
    ...(normalizeMulti(v.multi) ? { multi: normalizeMulti(v.multi)! } : {}),
    // Optional: a Designed Kit's drum sounds
    ...(normalizeDrumDesign(v.drumDesign) ? { drumDesign: normalizeDrumDesign(v.drumDesign)! } : {}),
    // Optional: a frozen track
    ...(frozen ? { frozen } : {}),
    // Optional: the bus it plays into (checked against the other tracks after they're read)
    ...(isStr(v.output) && v.output ? { output: v.output } : {}),
    // Optional: sends to return tracks (those to returns that aren't there are dropped on load)
    ...(Array.isArray(v.sends) && v.sends.some((x) => isObj(x) && isStr(x.to) && isNum(x.level))
      ? {
          sends: v.sends
            .filter((x): x is Record<string, unknown> => isObj(x) && isStr(x.to) && isNum(x.level))
            .slice(0, 32)
            .map((x) => ({ to: x.to as string, level: Math.max(0, Math.min(1, x.level as number)), ...(x.pre === true ? { pre: true } : {}) })),
        }
      : {}),
    // Optional: MIDI controller knobs mapped to its settings
    ...(Array.isArray(v.midiMap) && v.midiMap.some((x) => isObj(x) && isNum(x.cc) && isAutomationParam(x.param))
      ? {
          midiMap: v.midiMap
            .filter((x): x is Record<string, unknown> => isObj(x) && isNum(x.cc) && x.cc >= 0 && x.cc < 128 && isAutomationParam(x.param))
            .slice(0, 128)
            .map((x) => ({ cc: Math.round(x.cc as number), param: x.param as AutomationParam })),
        }
      : {}),
    // Optional: expressive playing (absent in projects from before it: they keep their sound)
    ...(v.expressive === true ? { expressive: true } : {}),
    // Optional: its clips in the clip launcher
    ...(parseSlots(v.slots, v.id).length ? { slots: parseSlots(v.slots, v.id) } : {}),
    // Optional: Web Audio Module plugins (the instrument of a Plugin track, and plugin effects)
    ...(parsePlugin(v.plugin) ? { plugin: parsePlugin(v.plugin)! } : {}),
    ...(Array.isArray(v.pluginFx) && v.pluginFx.some((p) => parsePlugin(p))
      ? { pluginFx: v.pluginFx.map(parsePlugin).filter((p): p is WamPlugin => !!p).slice(0, 16) }
      : {}),
    // Optional: its stem group for Intensity
    // (On one line, as marker names are: a group's name goes into the kits' file names and READMEs)
    ...(isStr(v.stemGroup) && oneLineName(v.stemGroup).trim() ? { stemGroup: oneLineName(v.stemGroup).trim().slice(0, 40) } : {}),
    // Optional: the folder it's in
    ...(isObj(v.folder) && isStr(v.folder.id) && v.folder.id
      ? {
          folder: {
            id: v.folder.id,
            // (cleaned as a typed name is, so a file and a link agree)
            name: (isStr(v.folder.name) && folderName(v.folder.name)) || 'Folder',
            color: trackColor(v.folder.color),
            ...(v.folder.collapsed === true ? { collapsed: true } : {}),
          },
        }
      : {}),
    // Optional: the heavy bass tools (the 808 designer, glide, the Sub enhancer)
    ...parseBassFields(v),
    // Optional: a recorded instrument's ring (seconds) and breath
    ...(isNum(v.ring) ? { ring: Math.max(0, Math.min(RING_MAX, v.ring)) } : {}),
    ...(v.breathe === false ? { breathe: false as const } : {}),
    // Optional: a recorded piano's Piano panel (its mics, mechanics and soft pedal)
    ...(v.pianoMic === 'close' || v.pianoMic === 'room' ? { pianoMic: v.pianoMic } : {}),
    ...(isNum(v.mechanics) ? { mechanics: Math.max(0, Math.min(MECHANICS_MAX, v.mechanics)) } : {}),
    ...(v.softPedal === true ? { softPedal: true as const } : {}),
    // Optional: a dialogue / SFX proxy the other tracks duck under
    ...(isObj(v.duckProxy) && isNum(v.duckProxy.depth) ? { duckProxy: { depth: Math.max(1, Math.min(30, v.duckProxy.depth)) } } : {}),
    // Optional: the track a bounce was rendered from
    ...(isStr(v.bounceOf) && v.bounceOf ? { bounceOf: v.bounceOf } : {}),
  };
}

/**
 * A plugin's settings as the plugin gave them, with Fledge Synth's user table (optional, see
 * userTable.ts) kept only when it's well formed: a damaged one is left out, and the synth plays
 * Basic shapes in its place.
 */
function pluginState(state: unknown): unknown {
  if (!isObj(state) || !('table' in state)) return state;
  const table = normalizeUserTable(state.table);
  const rest = { ...state };
  delete rest.table;
  return table ? { ...rest, table } : rest;
}

/** A plugin on a track, or null if it's unreadable. */
function parsePlugin(v: unknown): WamPlugin | null {
  if (!isObj(v) || !isStr(v.id) || !isStr(v.url) || !/^(https?:\/\/|builtin:)/.test(v.url)) return null;
  return {
    id: v.id,
    url: v.url,
    name: isStr(v.name) && v.name ? v.name.slice(0, 40) : 'Plugin',
    ...(v.nameFromFile === true ? { nameFromFile: true as const } : {}),
    ...(v.state !== undefined && v.state !== null ? { state: pluginState(v.state) } : {}),
    ...(v.bypass === true ? { bypass: true } : {}),
    ...(isStr(v.sidechain) && v.sidechain ? { sidechain: v.sidechain.slice(0, 200) } : {}),
  };
}

function parseNote(v: unknown): NoteEvent {
  // (a pitch, never a name every object has: notes are looked up by pitch in the instruments' tables)
  if (!isObj(v) || !isStr(v.id) || !isStr(v.note) || isPrototypeName(v.note) || !isNum(v.startOffset) || !isStr(v.duration)) {
    throw new Error('a note is malformed');
  }
  const duration = readNoteDuration(v.duration);
  return {
    id: v.id,
    note: v.note,
    // No further from its clip's start than the whole timeline (a note can sit before its trimmed clip's start)
    startOffset: Math.max(-TOTAL_BARS, Math.min(TOTAL_BARS, v.startOffset)),
    // A length the app can't read plays as a 16th rather than breaking playback; none is longer than the whole timeline
    duration,
    velocity: isNum(v.velocity) ? Math.max(0, Math.min(1, v.velocity)) : 0.8,
    ...(() => {
      // (its curves end with it: points past its end play nothing, see cutNoteLane)
      const expr = normalizeNoteExpression(v.expr, durationToBars(duration));
      return expr ? { expr } : {};
    })(),
    // Optional: notes that play only some of the time (see noteChance.ts)
    ...(() => {
      const chance = normalizeChance(v.chance);
      const cond = normalizeCond(v.cond);
      return { ...(chance !== undefined ? { chance } : {}), ...(cond ? { cond } : {}) };
    })(),
  };
}

function parseClip(v: unknown): Clip {
  if (!isObj(v) || !isStr(v.id) || !isStr(v.trackId) || !isNum(v.startBar) || !isNum(v.lengthBars) || !Array.isArray(v.notes)) {
    throw new Error('a clip is malformed');
  }
  const audio = normalizeClipAudio(v.audio);
  const expression = normalizeExpression(v.expression);
  const stepLanes = normalizeStepLanes(v.stepLanes);
  const glide = normalizeClipGlide(v.glide);
  const takes = normalizeTakes(v.takes, (n) => {
    try {
      return parseNote(n);
    } catch {
      return null;
    }
  });
  // On the timeline, whatever the file says
  const startBar = Math.max(1, Math.min(TOTAL_BARS, v.startBar));
  const lengthBars = Math.max(0.0625, Math.min(TOTAL_BARS + 1 - startBar, v.lengthBars));
  const comp = takes && Array.isArray(v.comp) ? v.comp.filter((s): s is CompSegment => isObj(s) && isNum(s.at) && isNum(s.take)) : [];
  // A note that can't be read is left out, not the whole clip
  const notes = v.notes.flatMap((n) => {
    try {
      return [parseNote(n)];
    } catch {
      return [];
    }
  });
  // An editable arpeggio: dropped (the notes stay) if it's unreadable or its notes were edited since
  // (`v.notes` as written too: a note the reading tidied without changing how it plays keeps it live)
  const readSource = (n: unknown) => {
    try {
      return parseNote(n);
    } catch {
      return null;
    }
  };
  const arp = audio || takes ? undefined : normalizeClipArp(v.arp, notes, readSource, v.notes);
  return {
    id: v.id,
    trackId: v.trackId,
    name: isStr(v.name) ? v.name : 'Clip',
    // Optional: its name was made from a file's (see ownFiles.ts)
    ...(v.nameFromFile === true ? { nameFromFile: true as const } : {}),
    startBar,
    // No clip is shorter than a 16th; a zero or negative length (a hand-edited file) would break edits
    lengthBars,
    notes,
    isSelected: false,
    // Optional: a rate this version doesn't know plays at the default
    ...(isWobbleRate(v.wobble) ? { wobble: v.wobble } : {}),
    // Optional: the clip's own swing
    ...(normalizeClipGroove(v.groove) ? { groove: normalizeClipGroove(v.groove)! } : {}),
    // Optional: an audio clip (on an Audio track) plays a sound file instead of notes
    ...(audio ? { audio } : {}),
    // Optional: pitch bend, mod wheel and sustain pedal lanes
    ...(expression ? { expression } : {}),
    // Optional: a take folder (its takes, and which plays where)
    ...(takes ? { takes, comp: compSegments({ takes, comp, lengthBars }) } : {}),
    // Optional: linked to the other clips of its pattern (a note clip only)
    ...(isStr(v.pattern) && v.pattern && !audio && !takes ? { pattern: v.pattern.slice(0, 40) } : {}),
    // Optional: step lanes (a note clip only)
    ...(stepLanes && !audio ? { stepLanes } : {}),
    // Optional: glide between chords (a note clip only; an older version plays the chords as written)
    ...(glide && !audio ? { glide } : {}),
    // Optional: an arpeggio that stays editable (a note clip only; an older version plays its notes as written)
    ...(arp ? { arp } : {}),
  };
}

/**
 * A file saved while the mod wheel lane was vibrato: every expression (clips', launcher slots',
 * takes') gets its mod wheel lane moved to the Vibrato lane, so the song sounds as it did.
 */
function modWheelWasVibrato(raw: unknown, depth = 0): void {
  if (depth > 8 || typeof raw !== 'object' || raw === null) return;
  if (Array.isArray(raw)) {
    for (const v of raw) modWheelWasVibrato(v, depth + 1);
    return;
  }
  const o = raw as Record<string, unknown>;
  const e = o.expression as Record<string, unknown> | undefined;
  if (e && typeof e === 'object' && 'mod' in e && !('vibrato' in e)) {
    const { mod, ...rest } = e;
    o.expression = { ...rest, vibrato: mod };
  }
  for (const [k, v] of Object.entries(o)) if (k !== 'expression' && k !== 'notes' && typeof v === 'object') modWheelWasVibrato(v, depth + 1);
}

/** The first item with each id, in order (one pass: a song with tens of thousands of clips opens as fast as a small one). */
function firstOfEachId<T extends { id: string }>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  return items.filter((x) => !seen.has(x.id) && !!seen.add(x.id));
}

/** Validate untrusted JSON (a file or autosave) into a snapshot. Throws with a readable reason. */
export function parseProject(raw: unknown): ProjectSnapshot {
  if (!isObj(raw) || !(raw.format === PROJECT_FORMAT || LEGACY_FORMATS.includes(raw.format as string))) {
    throw new Error("this is not a Fledgetone project file");
  }
  if (!isNum(raw.version) || raw.version > PROJECT_VERSION) {
    throw new Error("this project was saved by a newer version of Fledgetone");
  }
  if (!Array.isArray(raw.tracks) || !Array.isArray(raw.clips)) throw new Error('tracks or clips are missing');
  // (The file's own objects are changed: it was parsed for this)
  if (raw.modWheel !== 'dynamics') modWheelWasVibrato([raw.clips, raw.tracks, raw.launcher]);
  // At most so many tracks, clips, notes... (the rest left out, and counted): before anything walks them
  const { notes: unreadNotes = 0, ...over } = capSong(raw as Record<string, unknown> & { tracks: unknown[]; clips: unknown[] });
  const anyOver = Object.keys(over).length > 0;
  // No id a table lookup could mistake for one of every object's own names (ownKey.ts)
  withSafeIds(raw);

  // One of each id (a hand-edited or merged file can repeat one): the first is kept
  // A track or clip that can't be read (an instrument from a newer version, a damaged entry) is
  // left out, rather than the whole song: the rest still opens
  const tolerant = <T,>(items: unknown[], parse: (v: unknown) => T): T[] =>
    items.flatMap((v) => {
      try {
        return [parse(v)];
      } catch {
        return [];
      }
    });
  const parsedTracks = tolerant(raw.tracks, parseTrack);
  if (raw.tracks.length && !parsedTracks.length) parseTrack(raw.tracks[0]); // nothing readable: say why
  // A route loop (a return playing into a bus that sends back to it) would feed back louder and
  // louder: the send that closes it is dropped (buses.ts breakLoops; the same tracks when there's none)
  const tracks = breakLoops(firstOfEachId(parsedTracks));
  const parsedClips = tolerant(raw.clips, parseClip);
  // (A track's clips go with it, and clips whose track was deleted long ago are dropped quietly: neither counts here)
  const unreadTracks = raw.tracks.length - parsedTracks.length;
  const unreadClips = raw.clips.length - parsedClips.length;
  const trackIds = new Set(tracks.map((t) => t.id));
  const loop = isObj(raw.loopRegion) ? raw.loopRegion : {};
  const fps = isFrameRate(raw.fps) ? raw.fps : DEFAULT_FRAME_RATE;
  const bpm = isNum(raw.bpm) ? Math.max(40, Math.min(240, raw.bpm)) : 122;
  const tempoPoints = parseTempoPoints(raw.tempoPoints);
  const tempo = { bpm, points: tempoPoints };
  const meter = parseMeterValue(raw.meter);
  const meterPoints = parseMeterPoints(raw.meterPoints);
  const sounds = parseEmbeddedSounds(raw.sounds);
  const markers = parseMarkers(raw.markers, tempo);
  return {
    // On one line and with no control characters, as marker names are (it goes into file names, READMEs and messages)
    // (and no longer than the app lets you type: a name thousands of characters long could push a question's warning off screen)
    name: isStr(raw.name) && oneLineName(raw.name).trim() ? textName(oneLineName(raw.name)) : 'Untitled',
    ...(isStr(raw.songId) && /^[\w-]{1,64}$/.test(raw.songId) ? { songId: raw.songId } : {}),
    ...(isNum(raw.fileMarks) && raw.fileMarks >= FILE_MARKS ? { fileMarks: FILE_MARKS } : {}),
    bpm,
    swing: isNum(raw.swing) ? Math.max(0, Math.min(0.5, raw.swing)) : 0.2,
    // In order and on the timeline (an Out before the In would hold playback at the In)
    loopRegion: (() => {
      const inBar = isNum(loop.inBar) ? Math.max(1, Math.min(TOTAL_BARS, loop.inBar)) : 1;
      const outBar = isNum(loop.outBar) ? Math.min(TOTAL_BARS + 1, loop.outBar) : 5;
      return { inBar, outBar: outBar > inBar + 1 / 64 ? outBar : Math.min(TOTAL_BARS + 1, inBar + 4), enabled: loop.enabled !== false };
    })(),
    tracks,
    // A clip whose track is gone can't play or be seen. Older versions could save these (undo
    // after deleting a track), so skip them rather than refuse the whole file.
    clips: firstOfEachId(parsedClips).filter((c) => trackIds.has(c.trackId)),
    masterFx: parseMasterFx(raw.masterFx),
    fps,
    dropFrame: fps === 29.97 && raw.dropFrame === true,
    markers,
    ...(tempoPoints.length ? { tempoPoints } : {}),
    ...(meter ? { meter } : {}),
    ...(meterPoints.length ? { meterPoints } : {}),
    ...(sounds.length ? { sounds } : {}),
    master: normalizeMasterSettings(raw.master),
    stingers: parseStingers(raw.stingers, isInstrumentKey),
    sfx: parseGameSfx(raw.sfx),
    costumes: parseCostumes(raw.costumes, new Set(tracks.map((t) => t.id)), isInstrumentKey),
    gameParams: parseGameParams(raw.gameParams),
    stateOptions: parseStateOptions(raw.stateOptions, new Set(markers.map((m) => m.id))),
    transitions: parseTransitions(raw.transitions),
    intensity: {
      value: isObj(raw.intensity) && isNum(raw.intensity.value) ? Math.max(0, Math.min(1, raw.intensity.value)) : 1,
      curves: parseCurves(isObj(raw.intensity) ? raw.intensity.curves : undefined),
    },
    ...(isObj(raw.video) && isStr(raw.video.key) && isStr(raw.video.name)
      ? {
          video: {
            // (where this browser keeps it, never where it keeps a sound: its keys all start so, see videoStore keyOf)
            key: raw.video.key.startsWith('video:') ? raw.video.key : `video:${raw.video.key}`,
            name: raw.video.name,
            type: isStr(raw.video.type) ? raw.video.type : 'video/mp4',
            // (as the video's own setter has it: up to ten hours either way)
            start: isNum(raw.video.start) ? Math.max(-VIDEO_START_MAX, Math.min(VIDEO_START_MAX, raw.video.start)) : 0,
            ...(isStr(raw.video.data) && raw.video.data.startsWith('data:') ? { data: raw.video.data } : {}),
          },
        }
      : {}),
    ...(unreadTracks || unreadClips || unreadNotes || anyOver
      ? { unread: { tracks: unreadTracks, clips: unreadClips, ...(unreadNotes ? { notes: unreadNotes } : {}), ...(anyOver ? { over } : {}) } }
      : {}),
  };
}

/** How far a reference video may start from the song's start, in seconds (videoStore setStart). */
const VIDEO_START_MAX = 36000;

function parseMasterFx(v: unknown): MasterFx {
  if (!isObj(v)) return DEFAULT_MASTER_FX;
  const d = DEFAULT_MASTER_FX;
  return {
    reverbDecay: isNum(v.reverbDecay) ? Math.max(0.8, Math.min(12, v.reverbDecay)) : d.reverbDecay,
    delayTime: isStr(v.delayTime) && ['4n', '8n', '8n.', '16n'].includes(v.delayTime) ? v.delayTime : d.delayTime,
    delayFeedback: isNum(v.delayFeedback) ? Math.max(0, Math.min(0.8, v.delayFeedback)) : d.delayFeedback,
    ...(isStr(v.room) && v.room ? { room: v.room } : {}),
    ...(isStr(v.roomStyle) && (ROOM_STYLE_IDS as string[]).includes(v.roomStyle) ? { roomStyle: v.roomStyle as RoomStyle } : {}),
    // (0, as every song before there was a shimmer, is kept as nothing)
    ...(isNum(v.shimmer) && v.shimmer > 0 ? { shimmer: Math.min(1, v.shimmer) } : {}),
  };
}


/**
 * Projects in browser storage write each note as a short list ([note, startOffset, duration,
 * velocity, expr?, when?]) instead of an object with its id: about a third of the size, exactly
 * the same notes. (Browser storage holds about 5 MB, and a big song is mostly notes.) Notes get
 * new ids when read back. `when` is a note's chance and condition ({ chance?, cond? }), with expr
 * 0 before it when the note has none.
 */
function packForStorage<T extends { clips: Array<{ notes: NoteEvent[] }> }>(data: T): unknown {
  return {
    ...data,
    clips: data.clips.map((c) => {
      if (!c.notes.length) return c;
      const { notes, ...rest } = c;
      return {
        ...rest,
        N: notes.map((n) => {
          const packed: unknown[] = [n.note, n.startOffset, n.duration, n.velocity];
          const when = n.chance !== undefined || n.cond ? { ...(n.chance !== undefined ? { chance: n.chance } : {}), ...(n.cond ? { cond: n.cond } : {}) } : null;
          if (n.expr || when) packed.push(n.expr ?? 0);
          if (when) packed.push(when);
          return packed;
        }),
      };
    }),
  };
}

/** A stored project with its notes as objects again (one in the older, unpacked form passes through). */
function unpackStored(raw: unknown): unknown {
  if (!isObj(raw) || !Array.isArray(raw.clips)) return raw;
  let id = 0;
  return {
    ...raw,
    clips: raw.clips.map((c) => {
      if (!isObj(c) || !Array.isArray(c.N)) return c;
      const { N, ...rest } = c;
      const notes = (N as unknown[]).filter(Array.isArray).map((n) => ({
        id: `s${(id++).toString(36)}`,
        note: n[0],
        startOffset: n[1],
        duration: n[2],
        velocity: n[3],
        ...(n[4] ? { expr: n[4] } : {}),
        ...(isObj(n[5]) ? { chance: n[5].chance, cond: n[5].cond } : {}),
      }));
      return { ...rest, notes };
    }),
  };
}

/** A new song's id (see ProjectData.songId). */
export function newSongId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return c?.randomUUID ? c.randomUUID() : `song-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * A project as browser storage keeps it, as text: notes packed, and without embedded sounds (the
 * sounds stay in the browser's sound library). For kept versions (versions.ts).
 */
export function packedProject(p: ProjectSnapshot): string {
  return JSON.stringify(packForStorage(serializeProject({ ...p, sounds: undefined })));
}

/** A project packedProject wrote, read back (validated like any file). Throws if it can't be read. */
export function unpackProject(json: string): ProjectSnapshot {
  return parseProject(unpackStored(JSON.parse(json)));
}

/** The song (its id) that was opening when the app last stopped showing, as found at startup; null if none. */
const stoppedAtStart: string | null = readStored(OPENING_KEY);

/**
 * How long a song may take from starting to open until it has shown (markOpened) and still open
 * again by itself at the next startup. One that took longer froze the app for a while, or nearly
 * stopped it showing: it's offered at the next startup instead, as one that stopped it is.
 */
export const SLOW_OPEN_MS = 8000;

/** When the song noted as opening started to open (Date.now()), and which one. */
let opening: { songId: string; since: number } | null = null;
/** The last session found at startup, and how long reading it took (it was read before it started opening). */
let readAtStart: { songId: string; ms: number } | null = null;

/** Note that the song `songId` is opening (cleared by markOpened once it has shown). */
export function markOpening(songId: string, now = Date.now()): void {
  // (The last session read at startup started opening when it was read)
  const read = readAtStart?.songId === songId ? readAtStart.ms : 0;
  readAtStart = null;
  opening = { songId, since: now - read };
  try {
    localStorage.setItem(OPENING_KEY, songId);
  } catch {
    // Storage blocked: nothing reopens by itself then either
  }
}

/**
 * The song `songId` has shown: it may open again by itself at the next startup, unless it took
 * longer than SLOW_OPEN_MS to get there (then it stays noted, and is offered instead). (A note for
 * another song stays: one that stopped the app showing and wasn't opened again keeps its note
 * while an empty song shows in its place.) Returns whether the note was cleared.
 */
export function markOpened(songId: string, now = Date.now()): boolean {
  if (opening?.songId === songId && now - opening.since > SLOW_OPEN_MS) return false;
  try {
    if (localStorage.getItem(OPENING_KEY) !== songId) return false;
    localStorage.removeItem(OPENING_KEY);
    return true;
  } catch {
    // Storage blocked
    return false;
  }
}

/**
 * The song open stopped the app showing (the recovery screen's "set it aside"): it goes where the
 * Restore banner offers it, marked so it never opens again by itself, and the autosave is cleared
 * so the app starts fresh. If it can't be stored there (no room), the autosave keeps it and the
 * opening note stays, so the next startup still doesn't open it. Returns whether it was set aside.
 */
export function setAsideStoppedSong(p: ProjectSnapshot): boolean {
  const now = Date.now();
  try {
    localStorage.setItem(PREVIOUS_SESSION_KEY, JSON.stringify({ savedAt: now, keptAt: now, stopped: true, project: packForStorage(serializeProject(p)) }));
  } catch {
    markOpening(p.songId ?? '');
    return false;
  }
  try {
    // (An autosave of another song, the one a link replaced before it was autosaved over, stays: that one opens next time)
    for (const k of [AUTOSAVE_KEY, ...LEGACY_AUTOSAVE_KEYS]) {
      const json = localStorage.getItem(k);
      const raw: unknown = json ? JSON.parse(json) : null;
      if (json !== null && (!isObj(raw) || !p.songId || raw.songId === p.songId)) localStorage.removeItem(k);
    }
    localStorage.removeItem(OPENING_KEY);
  } catch {
    // Storage blocked meanwhile: the set-aside copy is marked all the same
  }
  return true;
}

/**
 * What the last session found at startup opened without (past the most a song opens with), in
 * words, or null: its full copy is kept apart (LEFT_OUT_KEY), or, without room for that, it stays
 * where it was and isn't written over (the autosave isn't written, a set-aside session stays set aside).
 */
export let sessionLeftOut: { words: string; keptApart: boolean } | null = null;
/** The full copy of a set-aside session that opened without some of it couldn't be kept apart: the slot keeps it. */
let previousOnlyCopy = false;

/** Keep `json`, a stored song that opened without some of it, apart. Returns whether it's kept. */
function keepLeftOutCopy(json: string, unread: NonNullable<ProjectSnapshot['unread']>): boolean {
  const { parts, over } = unreadWords(unread);
  const words = [parts && `${parts} this version can't read`, over].filter(Boolean).join(', and without ');
  try {
    if (localStorage.getItem(LEFT_OUT_KEY) !== json) localStorage.setItem(LEFT_OUT_KEY, json);
    sessionLeftOut = { words, keptApart: true };
    return true;
  } catch {
    sessionLeftOut = { words, keptApart: false };
    return false;
  }
}

/** True when the startup autosave couldn't be read (it was kept aside, not overwritten). */
export let autosaveUnreadable = false;
/**
 * The autosave is the only full copy of what's stored (nothing autosaves over it): 'unreadable', one
 * that couldn't be read and had no room to be copied aside; 'kept', one that opened without some of
 * it and had no room for its full copy apart.
 */
let onlyCopy: 'unreadable' | 'kept' | null = null;
/** True while the session the banner offers couldn't be copied aside (no room): autosave mustn't overwrite its only stored copy. */
let previousOnlyInAutosave = false;

/**
 * Why an autosave failed: the project doesn't fit in browser storage ('too-big'), it fits only
 * without the set-aside last session this page offers ('full': Dismiss makes room), the browser
 * blocks storage for the site ('blocked'), or the stored song is kept as it was because there's no
 * room to copy it aside: it couldn't be read ('unreadable'), or it opened without some of it
 * ('kept'). Nothing the user can dismiss makes room for those two.
 */
export type AutosaveFailure = 'too-big' | 'full' | 'blocked' | 'unreadable' | 'kept';
export type AutosaveResult = { ok: true } | { ok: false; reason: AutosaveFailure };

/**
 * Whether a session has work in it worth offering to restore: clips, markers (hit points
 * placed on a video before any music is written), or a sound built in a plugin before any notes.
 */
export const hasWork = (p: Pick<ProjectSnapshot, 'clips' | 'markers'> & { tracks?: ReadonlyArray<Pick<Track, 'plugin' | 'pluginFx'>> }): boolean =>
  p.clips.length > 0 || (p.markers?.length ?? 0) > 0 || (p.tracks ?? []).some((t) => !!t.plugin || (t.pluginFx?.length ?? 0) > 0);

/** True once this page has written an autosave (so the stored one is no longer the previous session). */
let wroteAutosave = false;
/** True while this page's Restore banner offers the set-aside session (until Restore or Dismiss). */
let offeringPrevious = false;

/**
 * Save to browser storage. The autosave also records when it was written (`savedAt`, ignored
 * by project parsing), so a restored session can say how old it is.
 *
 * The set-aside session shares the browser's storage limit (about 5 MB). If the project only
 * fits without it and has work in it (see hasWork), the project takes its space: the next startup
 * would set this project aside in its place anyway, and this page's banner still offers the older
 * session.
 */
export function writeAutosave(p: ProjectSnapshot): AutosaveResult {
  // The session the banner offers is stored only in the autosave: keep it until Restore or Dismiss
  if (offeringPrevious && previousOnlyInAutosave) return { ok: false, reason: 'full' };
  if (onlyCopy) return { ok: false, reason: onlyCopy };
  const json = JSON.stringify(packForStorage({ ...serializeProject(p), savedAt: Date.now(), tab: TAB_ID }));
  const failure = storeAutosave(json);
  if (failure !== 'too-big') return failure ? { ok: false, reason: failure } : { ok: true };

  const previous = readStored(PREVIOUS_SESSION_KEY);
  if (previous === null) return { ok: false, reason: 'too-big' };
  if (!hasWork(p)) {
    // An empty project wouldn't replace that session at the next startup, so it keeps its
    // space; the user can Dismiss it. Say so only when that certainly makes room: storage already
    // holds both, so a project no bigger than the two together fits without that session.
    const fitsAlone = json.length <= previous.length + (readStored(AUTOSAVE_KEY)?.length ?? 0);
    return { ok: false, reason: offeringPrevious && fitsAlone ? 'full' : 'too-big' };
  }
  try {
    localStorage.removeItem(PREVIOUS_SESSION_KEY);
  } catch {
    return { ok: false, reason: 'too-big' };
  }
  if (storeAutosave(json) === null) return { ok: true };
  // Too big even on its own: put the set-aside session back (its space is still free)
  try {
    localStorage.setItem(PREVIOUS_SESSION_KEY, previous);
  } catch {
    // Another tab took the space meanwhile; this page still offers the session until it closes
  }
  return { ok: false, reason: 'too-big' };
}

/** Write the autosave: null on success, or why it failed. */
function storeAutosave(json: string): 'too-big' | 'blocked' | null {
  try {
    localStorage.setItem(AUTOSAVE_KEY, json);
    wroteAutosave = true;
    return null;
  } catch (err) {
    // Full (a big Sampler sound), or blocked outright (some private modes, disabled site data)
    const full = err instanceof DOMException && (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED');
    return full ? 'too-big' : 'blocked';
  }
}

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

/**
 * The song the browser's autosave holds now, or null (none, or unreadable). With the app open in
 * more than one tab it may be another tab's song: "Free unused" keeps its sounds too.
 */
export function storedAutosave(): ProjectSnapshot | null {
  try {
    const json = readStored(AUTOSAVE_KEY);
    return json ? parseProject(unpackStored(JSON.parse(json))) : null;
  } catch {
    return null;
  }
}

/**
 * A session the app can offer to restore: when it was autosaved, or, for an autosave from an
 * older version (which didn't record that), when it was set aside, so it was saved before then.
 */
export interface SavedSession {
  project: ProjectSnapshot;
  savedAt: number | null;
  keptAt: number | null;
  /** Set aside this time round, by New, Open or a link replacing it (not found at startup) */
  replaced?: boolean;
  /** It stopped the app from showing when it last opened: offered, never opened again by itself */
  stopped?: boolean;
  /** Found stopped at this startup (not at an earlier one): kept as a version once, as it's set aside */
  stoppedNow?: boolean;
}

function timeOf(raw: unknown, field: string): number | null {
  const v = isObj(raw) ? raw[field] : undefined;
  return isNum(v) ? v : null;
}

/**
 * Run once at startup, before autosave can write: if the autosave holds a session with work in
 * it (clips or markers), copy it to a second slot, which the Restore banner offers until the user
 * restores or dismisses it. A later startup replaces it only with a newer session with work in it,
 * so clearing the timeline (or starting a blank one) and reloading doesn't lose it. Returns the
 * session to offer, or null.
 *
 * If the copy doesn't fit in storage, the session is still offered for as long as this page is open.
 */
export function preservePreviousSession(): SavedSession | null {
  const session = setAsidePreviousSession();
  offeringPrevious = session !== null;
  return session;
}

function setAsidePreviousSession(): SavedSession | null {
  let fromAutosave: SavedSession | null = null;
  try {
    // Autosaves from before the rename (GrooveForge) are still picked up
    const json = [AUTOSAVE_KEY, ...LEGACY_AUTOSAVE_KEYS].map((k) => localStorage.getItem(k)).find((v) => v !== null);
    if (json) {
      let raw: unknown;
      let project: ProjectSnapshot;
      const started = Date.now();
      try {
        raw = JSON.parse(json);
        project = parseProject(unpackStored(raw));
        if (project.songId) readAtStart = { songId: project.songId, ms: Date.now() - started };
      } catch {
        // Damaged, or from a newer version: keep it as it is, rather than let the first edit overwrite it
        autosaveUnreadable = true;
        try {
          localStorage.setItem(UNREADABLE_KEY, json);
        } catch {
          // No room for a copy: then the autosave itself is kept, and this session isn't autosaved
          onlyCopy = 'unreadable';
        }
        throw new Error('unreadable autosave');
      }
      // Opened without some of it (past the most a song opens with, or parts this version can't
      // read): its full copy is kept apart, or else the autosave is, as for an unreadable one
      if (project.unread && !keepLeftOutCopy(json, project.unread)) onlyCopy = 'kept';
      if (hasWork(project)) {
        const savedAt = timeOf(raw, 'savedAt');
        // An autosave from an older version doesn't say when it was saved, only that it was before
        // the first startup that set it aside: keep that time through later reloads
        const earlier = readPreviousSlot();
        const keptAt = (savedAt === null && earlier?.savedAt === null ? earlier.keptAt : null) ?? Date.now();
        // The song was opening when the app last stopped showing (or it did at an earlier startup
        // and is still the same autosave): it's offered, not opened again by itself
        const stoppedNow = stoppedAtStart !== null && (!stoppedAtStart || !project.songId || stoppedAtStart === project.songId);
        const stopped = stoppedNow || (!!earlier?.stopped && savedAt !== null && earlier.savedAt === savedAt && isObj(earlier.project) && earlier.project.songId === project.songId);
        fromAutosave = { project, savedAt, keptAt, ...(stopped ? { stopped } : {}), ...(stoppedNow ? { stoppedNow } : {}) };
        // If the copy doesn't fit, the autosave is its only stored copy: autosave leaves it be
        previousOnlyInAutosave = true;
        localStorage.setItem(PREVIOUS_SESSION_KEY, JSON.stringify({ savedAt, keptAt, ...(stopped ? { stopped } : {}), project: raw }));
        previousOnlyInAutosave = false;
        // Set aside where the banner offers it: the autosave goes, so a later startup doesn't take
        // it for a session to open again
        if (stopped) [AUTOSAVE_KEY, ...LEGACY_AUTOSAVE_KEYS].forEach((k) => localStorage.removeItem(k));
      }
    }
  } catch {
    // Unreadable autosave, blocked storage, or no room for the copy: fall through
  }
  if (fromAutosave) return fromAutosave;

  // An empty (or unreadable) autosave doesn't replace a session set aside earlier
  const slot = readPreviousSlot();
  if (!slot) return null;
  try {
    const project = parseProject(unpackStored(slot.project));
    if (project.unread && !keepLeftOutCopy(JSON.stringify(slot.project), project.unread)) previousOnlyCopy = true;
    return hasWork(project) ? { project, savedAt: slot.savedAt, keptAt: slot.keptAt, ...(slot.stopped ? { stopped: true } : {}) } : null;
  } catch {
    return null;
  }
}

/**
 * Set the current song aside as the session the Restore banner offers, before something replaces
 * it (New, Open, a shared link): so nothing is lost without a way back. Returns the session.
 */
export function setAsideSession(p: ProjectSnapshot): SavedSession {
  const now = Date.now();
  offeringPrevious = true;
  try {
    localStorage.setItem(PREVIOUS_SESSION_KEY, JSON.stringify({ savedAt: now, keptAt: now, project: packForStorage(serializeProject(p)) }));
    previousOnlyInAutosave = false;
  } catch {
    // No room or storage blocked: it's still offered while this page is open, and the autosave
    // (which may be its only stored copy) is left alone until Restore or Dismiss
    previousOnlyInAutosave = true;
  }
  return { project: p, savedAt: now, keptAt: now, replaced: true };
}

/** The set-aside session as stored (its project not yet validated), or null. */
function readPreviousSlot(): { project: unknown; savedAt: number | null; keptAt: number | null; stopped: boolean } | null {
  try {
    const json = localStorage.getItem(PREVIOUS_SESSION_KEY);
    const raw: unknown = json ? JSON.parse(json) : null;
    return isObj(raw) ? { project: raw.project, savedAt: timeOf(raw, 'savedAt'), keptAt: timeOf(raw, 'keptAt'), stopped: raw.stopped === true } : null;
  } catch {
    return null;
  }
}

/**
 * Forget the set-aside session (after Restore or Dismiss). If this page hasn't autosaved yet, the
 * autosave still holds that same session; dismissing removes it too, or the next startup would
 * offer it again. (If another tab still has that session open, it writes it straight back: see
 * autosaveRemovedBy.)
 */
export function clearPreviousSession(dismissed: boolean): void {
  offeringPrevious = false;
  previousOnlyInAutosave = false;
  // (Its only full copy: kept, and offered again at the next startup)
  if (previousOnlyCopy) return;
  try {
    localStorage.removeItem(PREVIOUS_SESSION_KEY);
    if (dismissed && !wroteAutosave) [AUTOSAVE_KEY, ...LEGACY_AUTOSAVE_KEYS].forEach((k) => localStorage.removeItem(k));
  } catch {
    // Storage blocked: nothing was kept anyway
  }
}

/**
 * What another tab's storage change (a `storage` event) removed: the autosave ('autosave'), the
 * set-aside session ('previous', which frees space), or neither (null).
 */
export function autosaveRemovedBy(e: StorageEvent): 'autosave' | 'previous' | null {
  if (e.newValue !== null) return null;
  if (e.key === AUTOSAVE_KEY) return 'autosave';
  return e.key === PREVIOUS_SESSION_KEY ? 'previous' : null;
}

/**
 * This page's id, written into each autosave it makes (`tab`, ignored by project parsing). The app
 * open in two tabs shares one autosave: a write that isn't this page's is another tab's (a reload
 * is a new page, but it writes no autosave before its first edit, so its old one is never "another tab's").
 */
const TAB_ID = newSongId();

/** The autosave another tab just wrote (a `storage` event's new value), or null when the event is about something else. */
export function autosaveWrittenBy(e: StorageEvent): string | null {
  return e.key === AUTOSAVE_KEY && e.newValue !== null ? e.newValue : null;
}

/**
 * The song in an autosave another tab wrote (see autosaveWrittenBy), or null: none (this page's
 * own, or unreadable). Read before this page's next autosave writes over it.
 */
export function songFromAnotherTab(json: string): ProjectSnapshot | null {
  try {
    const raw: unknown = JSON.parse(json);
    if (isObj(raw) && raw.tab === TAB_ID) return null;
    return parseProject(unpackStored(raw));
  } catch {
    return null;
  }
}

/**
 * File-system-safe base name for downloads: no path characters, at most 80 characters (never half
 * of one) and MAX_NAME_BYTES, and not a name Windows keeps for a device ("Aux" is "Aux_").
 */
export function safeFileName(name: string): string {
  const clean = noControls(name).trim().replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ');
  const short = clean.slice(0, /[\uD800-\uDBFF]/.test(clean[79] ?? '') ? 79 : 80);
  return notReserved(cutToBytes(short)) || 'Untitled';
}
