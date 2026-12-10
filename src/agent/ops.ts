/**
 * The agent's edit vocabulary (ops, version 1) and applyOps, which turns a list of ops into a new
 * song. An agent suggests a change as `{ opsVersion: 1, ops: [...] }`; applyOps checks every op's
 * shape (errors name the op's index and the field's path), applies them in order to a copy of the
 * song with the same rules the store's actions follow, and returns the new song with plain-words
 * changes, warnings and the bars to listen to. The song passed in is never changed.
 *
 * Units are the store's: song positions in bars from 1, note start and length in bars inside the
 * clip (lengths are written "<n>m"), levels in dB, sends and automation values 0 to 1. An op that
 * makes something (a track, a clip, a marker, a tempo change) can name it with `ref`; later ops
 * point at it as "$name" wherever an id goes.
 *
 * The result goes through the project file's own check (parse of serialize), so a suggestion can
 * never hold what a saved file couldn't; anything that check brought into range is a warning.
 * Ids come from withStableIds(idBase), so the same ops on the same song give the same song, ids
 * and all: what's heard before Accept is what Accept applies (the Human insert's drift follows the
 * ids). Plain logic: no store, no Web Audio, so it runs in Node and in the agent tools.
 */
import { parseProject, serializeProject, unreadWords, type ProjectSnapshot } from '../store/project';
import { makeTrack } from '../store/trackFactory';
import { switchedReverbSend } from '../store/trackFactory';
import { syncPatterns, unlinked } from '../store/patterns';
import { retimeAudioClips } from '../store/audioClips';
import { cleanMarkerName, createMarker, MARKER_NAME_MAX, nextMarkerName, placeMarker, retimeMarkers } from '../store/markers';
import { isBus, isMixTrack, isReturn, tidyRoutes, tidySends, wouldLoop } from '../store/buses';
import { DRUM_NOTES } from '../store/drumNotes';
import { midiOf, nameOf } from '../store/noteTools';
import { fitClipsCurves, withNoteLength } from '../store/noteExpression';
import { presetPatch, SYNTH_PRESETS } from '../store/synthPatch';
import { designedKitStart } from '../store/synthKits';
import { followTracks } from '../store/drumFollow';
import {
  defaultLoud,
  defaultTrackFx,
  DEFAULT_MONO_LOW,
  DEFAULT_SATURATE,
  FILTER_SLOPES,
  isAutomationParam,
  normalizeMasterSettings,
  normalizeTrackFx,
  REVERB_SEND_MAX,
  TOTAL_BARS,
  uid,
  withStableIds,
  type AutomationParam,
  type AutomationPoint,
  type Clip,
  type InstrumentKey,
  type Marker,
  type MasterSettings,
  type NoteEvent,
  type Track,
  type TrackFx,
} from '../store/timelineTypes';
import { INSTRUMENTS, canMoveClipBetween, isAudioKind, isDropKind, isDrumKind, isFxKind, isInstrumentKey } from '../audio/instrumentCatalog';
import { normalizePoints, specOf } from '../audio/automation';
import { clampBpm, sortedPoints, type TempoMap, type TempoPoint } from '../audio/tempoMap';
import { defaultClipper } from '../audio/effects/clipper';
import { diffSongs, lengthWordsIn, positionWords, trackLabeler, wordMeter, type SongDiff } from './songDiff';
import { louderSaid, safetyCautions } from './safety';
import { firstDifferencePath, stableJson } from './fingerprint';
import { agentLabel, LIMITS } from './protocol';
import { byAgentId, givenKey, givenText as quoted } from './agentText';
import { insertLabel, masterPartLabel, settingWord, valueWord } from './settingWords';
import { nm, plainNames, TRACK_REF_CLOSE, TRACK_REF_OPEN } from './names';
import { fileMade } from '../store/ownFiles';
import { EXPR_LANES, laneCc, tidyLane, type ExprLane } from '../store/expression';
import { nativeStateOf, nativeUidOf, nativeUrl, type NativeState } from '../audio/plugins/nativeAddress';


/** The version of the op vocabulary this file reads. */
export const OPS_VERSION = 1;
/** Most ops in one suggestion. */
export const MAX_OPS = LIMITS.maxOps;
/** Most notes one suggestion may add. */
export const MAX_ADDED_NOTES = LIMITS.maxAddedNotes;
/** Most automation points in one lane. */
export const MAX_LANE_POINTS = 2000;
/** The shortest note or clip, in bars (a 16th note in 4/4). */
export const MIN_LENGTH = 1 / 16;
/** The longest plugin settings an op may give (characters of the host's text): a synth sound's are some KB, a sample library's some hundred KB. */
export const MAX_PLUGIN_STATE = 1_500_000;

/** A note as an op writes it: a pitch ("C#3", or a drum row like "kick" on a drum track), where it starts and how long it is in bars inside its clip, and how hard it's played (0 to 1). */
export interface OpNote {
  pitch: string;
  start: number;
  length: number;
  velocity?: number;
}

/** A change to one note, found by its id: only the fields given change. */
export interface OpNoteChange {
  id: string;
  pitch?: string;
  start?: number;
  length?: number;
  velocity?: number;
}

/** Every op of version 1. Ids may be "$ref" names given by earlier ops. */
export type Op =
  | { op: 'add_notes'; clipId: string; notes: OpNote[] }
  | { op: 'change_notes'; clipId: string; notes: OpNoteChange[] }
  | { op: 'remove_notes'; clipId: string; noteIds?: string[]; all?: boolean; fromBar?: number; toBar?: number }
  | { op: 'transpose_notes'; clipId: string; semitones: number; noteIds?: string[] }
  | { op: 'add_clip'; trackId: string; startBar: number; lengthBars: number; name?: string; notes?: OpNote[]; ref?: string }
  | { op: 'move_clip'; clipId: string; toBar?: number; trackId?: string }
  | { op: 'resize_clip'; clipId: string; lengthBars: number }
  | { op: 'remove_clip'; clipId: string }
  | { op: 'duplicate_clip'; clipId: string; toBar: number; trackId?: string; linked?: boolean; ref?: string }
  | { op: 'add_track'; instrument: string; name?: string; ref?: string }
  | {
      op: 'set_track';
      trackId: string;
      volumeDb?: number;
      pan?: number;
      mute?: boolean;
      solo?: boolean;
      name?: string;
      reverbSend?: number;
      delaySend?: number;
      distance?: number;
      output?: string | null;
    }
  | { op: 'set_eq'; trackId: string; low?: number; mid?: number; high?: number }
  | { op: 'set_insert'; trackId: string; insert: string; settings: Record<string, unknown> }
  | { op: 'set_instrument'; trackId: string; instrument: string }
  | { op: 'set_synth_preset'; trackId: string; preset: string }
  | { op: 'add_plugin_track'; plugin: string; name?: string; state?: string; ref?: string }
  | { op: 'set_plugin_state'; trackId: string; state: string }
  | { op: 'set_plugin_params'; trackId: string; params: Record<string, number> }
  | { op: 'set_clip_lane'; clipId: string; lane: string; points: Array<{ at: number; value: number }> }
  | { op: 'set_automation'; trackId: string; param: string; points: Array<{ bar: number; value: number; curve?: number }> }
  | { op: 'remove_automation'; trackId: string; param: string }
  | { op: 'set_tempo'; bpm: number }
  | { op: 'add_tempo_change'; bar: number; bpm: number; ramp?: boolean; ref?: string }
  | { op: 'remove_tempo_change'; id: string }
  | { op: 'add_marker'; bar: number; name?: string; ref?: string }
  | { op: 'move_marker'; markerId: string; bar: number }
  | { op: 'rename_marker'; markerId: string; name: string }
  | { op: 'remove_marker'; markerId: string }
  | {
      op: 'set_master';
      levelDb?: number;
      glue?: string;
      ott?: Record<string, unknown>;
      width?: Record<string, unknown>;
      loud?: Record<string, unknown>;
      clipper?: Record<string, unknown>;
    };

export type OpName = Op['op'];

/** A suggestion's ops, as an agent sends them. */
export interface OpsDocument {
  opsVersion: number;
  ops: Op[];
}

/** Why an op can't be applied: which op (0-based), the field (`ops[2].notes[0].pitch`) and why, in plain words. */
export interface OpError {
  op: number;
  path: string;
  message: string;
}

/** What applyOps made. */
export interface ApplyResult {
  ok: true;
  /** The song with the ops applied (objects the ops didn't touch are the same objects as the song passed in). */
  song: ProjectSnapshot;
  /** Plain-words cautions: values brought into range, big level jumps, notes out of an instrument's range (names in plain quotes: names.ts). */
  warnings: string[];
  /** Plain-words things worth knowing that need no care (a quiet track unmuted): shown, not in amber. */
  notes: string[];
  /** The warnings and notes with each name marked, for showing the names apart (names.ts nameParts). */
  marked: { warnings: string[]; notes: string[] };
  /** Whether the level rules (safety.ts) warned about level (a caution that isn't, such as a delay fed back, doesn't count). */
  cautioned: boolean;
  /**
   * The largest rise those warnings about level state, dB (louderSaid), or null when none was
   * about level: a louder sound check then says something only if it measured clearly more (measuredCaution).
   */
  louderSaid: number | null;
  /** What changed, in plain words, with the tracks, clips and bars it touches (see songDiff.ts). */
  diff: SongDiff;
  /** The ids the ops' `ref` names stand for. */
  refs: Record<string, string>;
  /**
   * The id base the new ids were made from: the one asked for, or, when the song already holds ids
   * made from it (the same suggestion applied before), the first free one after it ("<base>~2"...).
   */
  idBase: string;
  /** How many ops ran, and how many notes they added. */
  stats: { ops: number; addedNotes: number };
}

export type ApplyOutcome = ApplyResult | { ok: false; errors: OpError[] };

/** ('settings': a plugin's saved settings, text far longer than any name) */
type FieldType = 'string' | 'settings' | 'number' | 'boolean' | 'id' | 'ids' | 'array' | 'object' | 'idOrNull';
type Spec = Record<string, [FieldType, boolean]>;

/** Each op's fields: their type and whether they're required. */
const OP_SPECS: Record<OpName, Spec> = {
  add_notes: { clipId: ['id', true], notes: ['array', true] },
  change_notes: { clipId: ['id', true], notes: ['array', true] },
  remove_notes: { clipId: ['id', true], noteIds: ['ids', false], all: ['boolean', false], fromBar: ['number', false], toBar: ['number', false] },
  transpose_notes: { clipId: ['id', true], semitones: ['number', true], noteIds: ['ids', false] },
  add_clip: { trackId: ['id', true], startBar: ['number', true], lengthBars: ['number', true], name: ['string', false], notes: ['array', false], ref: ['string', false] },
  move_clip: { clipId: ['id', true], toBar: ['number', false], trackId: ['id', false] },
  resize_clip: { clipId: ['id', true], lengthBars: ['number', true] },
  remove_clip: { clipId: ['id', true] },
  duplicate_clip: { clipId: ['id', true], toBar: ['number', true], trackId: ['id', false], linked: ['boolean', false], ref: ['string', false] },
  add_track: { instrument: ['string', true], name: ['string', false], ref: ['string', false] },
  set_track: {
    trackId: ['id', true],
    volumeDb: ['number', false],
    pan: ['number', false],
    mute: ['boolean', false],
    solo: ['boolean', false],
    name: ['string', false],
    reverbSend: ['number', false],
    delaySend: ['number', false],
    distance: ['number', false],
    output: ['idOrNull', false],
  },
  set_eq: { trackId: ['id', true], low: ['number', false], mid: ['number', false], high: ['number', false] },
  set_insert: { trackId: ['id', true], insert: ['string', true], settings: ['object', true] },
  set_instrument: { trackId: ['id', true], instrument: ['string', true] },
  set_synth_preset: { trackId: ['id', true], preset: ['string', true] },
  add_plugin_track: { plugin: ['string', true], name: ['string', false], state: ['settings', false], ref: ['string', false] },
  set_plugin_state: { trackId: ['id', true], state: ['settings', true] },
  set_plugin_params: { trackId: ['id', true], params: ['object', true] },
  set_clip_lane: { clipId: ['id', true], lane: ['string', true], points: ['array', true] },
  set_automation: { trackId: ['id', true], param: ['string', true], points: ['array', true] },
  remove_automation: { trackId: ['id', true], param: ['string', true] },
  set_tempo: { bpm: ['number', true] },
  add_tempo_change: { bar: ['number', true], bpm: ['number', true], ramp: ['boolean', false], ref: ['string', false] },
  remove_tempo_change: { id: ['id', true] },
  add_marker: { bar: ['number', true], name: ['string', false], ref: ['string', false] },
  move_marker: { markerId: ['id', true], bar: ['number', true] },
  rename_marker: { markerId: ['id', true], name: ['string', true] },
  remove_marker: { markerId: ['id', true] },
  set_master: { levelDb: ['number', false], glue: ['string', false], ott: ['object', false], width: ['object', false], loud: ['object', false], clipper: ['object', false] },
};

/** The op names of version 1, in the order the docs list them. */
export const OP_NAMES = Object.keys(OP_SPECS) as OpName[];

/** The inserts set_insert can change (the Bass Drive and plugins aren't in version 1). */
export const INSERT_NAMES = ['distortion', 'compressor', 'chorus', 'filter', 'pump', 'lofi', 'gate', 'echo', 'reverb', 'human', 'peq', 'mbc', 'saturate', 'monoLow'] as const;
export type InsertName = (typeof INSERT_NAMES)[number];

/** An insert's settings as they start (what set_insert merges onto when a track never had it). */
export function insertDefaults(insert: InsertName): Record<string, unknown> {
  if (insert === 'saturate') return { ...DEFAULT_SATURATE };
  if (insert === 'monoLow') return { ...DEFAULT_MONO_LOW };
  return { ...(defaultTrackFx()[insert] as unknown as Record<string, unknown>) };
}

/** Instruments a suggestion can't add or switch to: they play sound files or a plugin, which an agent can't give. */
const NEEDS_FILES = new Set(['custom', 'slicer', 'audio', 'plugin', 'rack', 'multi']);
/** Whether a suggestion may add or switch to this instrument. */
export const opInstrumentAllowed = (key: InstrumentKey): boolean => !NEEDS_FILES.has(INSTRUMENTS[key].kind);

const EPS = 1e-9;
/** Whether `n` plays: not hidden by a trim of its clip (a whole-clip edit leaves those alone, as the studio's tools do) */
const heard = (clip: Clip, n: NoteEvent) => n.startOffset >= -EPS && n.startOffset < clip.lengthBars - EPS;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const round = (v: number, places = 6) => Math.round(v * 10 ** places) / 10 ** places;
/**
 * A number an agent gave, as a warning echoes it: as it reads plainly ("20", "-0.25", to 4
 * decimals), or, when it's too large or too small for that (it would show as "1e+21"), null.
 */
export const plainGiven = (v: number): string | null => {
  const r = round(v, 4);
  return !Number.isFinite(v) || Math.abs(v) >= 1e9 || (v !== 0 && r === 0) ? null : String(r);
};
/** How a number too large or too small to read plainly (plainGiven) is worded: "a very large number", "a very small number". */
const sizeWords = (v: number) => `a very ${Math.abs(v) >= 1 ? 'large' : 'small'} ${v < 0 ? 'negative ' : ''}number`;
/**
 * `what` with the number an agent gave for it, as a warning says it: ""Keys" volume 20 dB", or for
 * a number too large or too small to read plainly, ""Keys" volume, given as a very large number,".
 */
export const givenWords = (what: string, v: number, unit = ''): string => {
  const plain = plainGiven(v);
  return plain === null ? `${what}, given as ${sizeWords(v)},` : `${what} ${plain}${unit ? ` ${unit}` : ''}`;
};
/**
 * Whether a value given and the value set read the same once worded (givenWords): 6.00001 set to
 * 6 reads "6" both times, so a caution that it was out of range would contradict itself. A value
 * that rounds (to 4 decimals) to the value set reads the same too: -0.00001 set to 0 is "0".
 */
const readsSame = (given: number, set: number) => round(given, 4) === round(set, 4) || givenWords('', given) === givenWords('', set);
/** A length in bars as a note duration ("0.25m"). */
const lengthText = (bars: number) => `${round(bars)}m`;

/** Insert settings that are a choice of numbers, not a range (normalizeTrackFx puts any other number back to the usual choice). */
const NUMBER_CHOICES: Partial<Record<InsertName, Record<string, readonly number[]>>> = { filter: { slope: FILTER_SLOPES } };

/** Thrown inside applyOps to stop at the first op that can't be applied. */
class OpFail extends Error {
  readonly path: string;
  constructor(path: string, message: string) {
    super(message);
    this.path = path;
  }
}

/** The shape checks: every op known, every field of the right type, nothing unknown. Errors for all of them, at most 50. */
export function checkOpsShape(doc: unknown): OpError[] {
  const errors: OpError[] = [];
  const fail = (op: number, path: string, message: string) => {
    if (errors.length < 50) errors.push({ op, path, message });
  };
  if (!isObj(doc)) return [{ op: -1, path: '', message: 'expected an object { "opsVersion": 1, "ops": [...] }' }];
  if (doc.opsVersion !== OPS_VERSION) fail(-1, 'opsVersion', `this is ops version ${OPS_VERSION}: set "opsVersion": ${OPS_VERSION}`);
  if (!Array.isArray(doc.ops)) {
    fail(-1, 'ops', 'expected a list of ops');
    return errors;
  }
  if (!doc.ops.length) fail(-1, 'ops', 'there are no ops: a suggestion changes at least one thing');
  if (doc.ops.length > MAX_OPS) fail(-1, 'ops', `${doc.ops.length} ops is too many: at most ${MAX_OPS} in one suggestion`);
  const refs = new Set<string>();
  doc.ops.slice(0, MAX_OPS).forEach((raw, i) => {
    const at = `ops[${i}]`;
    if (!isObj(raw)) return fail(i, at, 'expected an object with an "op" field');
    const name = raw.op;
    if (typeof name !== 'string' || !Object.hasOwn(OP_SPECS, name)) return fail(i, `${at}.op`, `unknown op ${quoted(name)}: the ops are ${OP_NAMES.join(', ')}`);
    const spec = OP_SPECS[name as OpName];
    for (const key of Object.keys(raw)) if (key !== 'op' && !Object.hasOwn(spec, key)) fail(i, `${at}.${givenKey(key)}`, `${name} has no field ${quoted(key)} (it has ${Object.keys(spec).join(', ')})`);
    for (const [key, [type, required]] of Object.entries(spec)) {
      const v = raw[key];
      const path = `${at}.${key}`;
      if (v === undefined) {
        if (required) fail(i, path, `${name} needs "${key}"`);
        continue;
      }
      const bad = (what: string) => fail(i, path, `expected ${what}`);
      switch (type) {
        case 'string':
          if (typeof v !== 'string') bad('text');
          else if (v.length > 2000) bad('at most 2000 characters');
          break;
        case 'settings':
          if (typeof v !== 'string') bad('text');
          else if (v.length > MAX_PLUGIN_STATE) bad(`at most ${MAX_PLUGIN_STATE} characters`);
          break;
        case 'number':
          if (!isNum(v)) bad('a number');
          break;
        case 'boolean':
          if (typeof v !== 'boolean') bad('true or false');
          break;
        case 'id':
          if (typeof v !== 'string' || !v || v.length > 120) bad('an id (or a "$name" an earlier op gave with ref)');
          break;
        case 'idOrNull':
          if (v !== null && (typeof v !== 'string' || !v || v.length > 120)) bad('an id, or null');
          break;
        case 'ids':
          if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x)) bad('a list of ids');
          break;
        case 'array':
          if (!Array.isArray(v)) bad('a list');
          break;
        case 'object':
          if (!isObj(v)) bad('an object');
          break;
      }
    }
    if (typeof raw.ref === 'string') {
      if (!/^[A-Za-z][\w-]{0,39}$/.test(raw.ref)) fail(i, `${at}.ref`, 'a ref is a name of letters, digits, - and _ (starting with a letter), at most 40 characters');
      else if (refs.has(raw.ref)) fail(i, `${at}.ref`, `ref "${raw.ref}" is already used by an earlier op`);
      refs.add(raw.ref);
    }
  });
  return errors;
}

/** The song as ops change it: the snapshot's parts the vocabulary reaches. */
interface Work {
  tracks: Track[];
  clips: Clip[];
  markers: Marker[];
  bpm: number;
  tempoPoints: TempoPoint[];
  master: MasterSettings;
}

const tempoOf = (w: Pick<Work, 'bpm' | 'tempoPoints'>): TempoMap => ({ bpm: w.bpm, points: w.tempoPoints });

/**
 * Apply `doc` (`{ opsVersion: 1, ops }`) to `base`. Never changes `base`. `idBase` makes the new
 * objects' ids: the studio gives each suggestion one of its own, unique to it ("sg-<random id>"),
 * and uses it again at Accept, so what was heard is what's applied. If `base` already holds ids
 * made from it, the next free one is used ("<idBase>~2"; the result's `idBase` says which), so no
 * id is ever given twice. Errors (shape, or the first op that can't be applied) come back with the
 * op's index.
 */
export function applyOps(base: ProjectSnapshot, doc: unknown, opts: { idBase: string }): ApplyOutcome {
  const out = applyMarked(base, doc, opts);
  // (the names in the words marked as they're made: in plain quotes here, apart on a card)
  if (!out.ok) return { ok: false, errors: out.errors.map((e) => ({ ...e, message: plainNames(e.message) })) };
  return { ...out, warnings: out.warnings.map(plainNames), notes: out.notes.map(plainNames), marked: { warnings: out.warnings, notes: out.notes } };
}

const upper = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** A track named in a warning while the ops run (applyMarked's tn), as it's held until the song is made. */
const TRACK_REF = new RegExp(`${TRACK_REF_OPEN}(\\d+)${TRACK_REF_CLOSE}`, 'g');

function applyMarked(base: ProjectSnapshot, doc: unknown, opts: { idBase: string }): ApplyOutcome {
  const shape = checkOpsShape(doc);
  if (shape.length) return { ok: false, errors: shape };
  const ops = (doc as OpsDocument).ops;
  const warnings: string[] = [];
  const warn = (text: string) => {
    if (!warnings.includes(text) && warnings.length < 100) warnings.push(text);
  };
  // A track a warning names, held by reference while the ops run and worded once the song is made,
  // as the change lines and the cautions name it: by its row too when another track has its name,
  // before or after (songDiff trackLabeler), so two tracks named "Keys" read apart and their
  // warnings aren't taken for one. The name is the one it had when the warning was made.
  const namedTracks: Array<Pick<Track, 'id' | 'name'>> = [];
  const refAt = new Map<string, number>();
  const tn = (t: Pick<Track, 'id' | 'name'>): string => {
    const key = `${t.id}\u0000${t.name}`;
    let i = refAt.get(key);
    if (i === undefined) {
      i = namedTracks.push({ id: t.id, name: t.name }) - 1;
      refAt.set(key, i);
    }
    return `${TRACK_REF_OPEN}${i}${TRACK_REF_CLOSE}`;
  };
  // (places and lengths in the musician's words: in a song not in 4/4, by measure as the ruler numbers them, lengths in quarter notes)
  const meter = wordMeter(base);
  // (in 4/4, to 4 decimals as plainGiven reads a number: "bar 399.1235", never every digit given)
  const exact = (v: number) => plainGiven(v) ?? String(round(v, 4));
  const at4 = (bar: number) => (meter ? positionWords(bar, meter) : `bar ${exact(bar)}`);
  const len4 = (bars: number) => (meter ? lengthWordsIn(bars, meter) : `${exact(bars)} bar${exact(bars) === '1' ? '' : 's'}`);
  /** A place an agent gave, as a warning says it: "bar 500", or "a bar given as a very large number" (see givenWords). */
  const atGiven = (bar: number) => (plainGiven(bar) === null ? `a bar given as ${sizeWords(bar)}` : at4(bar));
  const tempoGiven = (bpm: number) => (plainGiven(bpm) === null ? `A tempo given as ${sizeWords(bpm)}` : `A tempo of ${plainGiven(bpm)} BPM`);
  const shortest = meter ? 'a sixteenth note' : '1/16 bar';
  const refs = new Map<string, { kind: 'track' | 'clip' | 'marker' | 'tempo'; id: string }>();
  let addedNotes = 0;
  const w: Work = {
    tracks: base.tracks,
    clips: base.clips,
    markers: base.markers ?? [],
    bpm: base.bpm,
    tempoPoints: base.tempoPoints ?? [],
    // (the same object unless set_master changes it)
    master: base.master ?? normalizeMasterSettings(undefined),
  };

  const idBase = freeIdBase(base, opts.idBase);
  const notesBefore = base.clips.reduce((n, c) => n + c.notes.length, 0);
  let index = 0;
  try {
    withStableIds(idBase, () => {
      for (; index < ops.length; index++) {
        const before = w.clips;
        applyOne(ops[index], `ops[${index}]`);
        // Linked clips follow an edit of one of them, as the store's every change does
        if (w.clips !== before) w.clips = syncPatterns(before, w.clips) ?? w.clips;
      }
    });
  } catch (err) {
    if (err instanceof OpFail) return { ok: false, errors: [{ op: index, path: err.path, message: err.message }] };
    throw err;
  }

  // ---------- The ops ----------

  function applyOne(op: Op, at: string): void {
    switch (op.op) {
      case 'add_notes': {
        const clip = noteClip(op.clipId, `${at}.clipId`);
        const track = trackById(clip.trackId);
        const notes = readNotes(op.notes, `${at}.notes`, clip, track);
        replaceClip(clip, { ...clip, notes: [...clip.notes, ...notes] });
        return;
      }
      case 'change_notes': {
        const clip = noteClip(op.clipId, `${at}.clipId`);
        const track = trackById(clip.trackId);
        const byId = new Map<string, NoteEvent>();
        op.notes.forEach((raw, i) => {
          const path = `${at}.notes[${i}]`;
          if (!isObj(raw) || typeof raw.id !== 'string') throw new OpFail(path, 'expected { "id": "<note id>", ...the fields to change }');
          for (const k of Object.keys(raw)) if (!['id', 'pitch', 'start', 'length', 'velocity'].includes(k)) throw new OpFail(`${path}.${givenKey(k)}`, `a note change has id, pitch, start, length and velocity, not ${quoted(k)}`);
          const note = byAgentId(clip.notes, raw.id);
          if (!note) throw new OpFail(`${path}.id`, `clip ${nm(clip.name)} has no note ${quoted(raw.id)} (get_notes lists them)`);
          const pitch = raw.pitch === undefined ? note.note : readPitch(raw.pitch, `${path}.pitch`, track);
          const start = raw.start === undefined ? note.startOffset : readStart(raw.start, `${path}.start`, clip);
          const length = raw.length === undefined ? undefined : readLength(raw.length, `${path}.length`);
          const velocity = raw.velocity === undefined ? note.velocity : readVelocity(raw.velocity, `${path}.velocity`);
          const moved = { ...note, note: pitch, startOffset: start, velocity };
          // (made shorter, its curves cut to its new length, as the studio's edits do)
          byId.set(note.id, length !== undefined ? withNoteLength(moved, lengthText(length)) : moved);
        });
        replaceClip(clip, { ...clip, notes: clip.notes.map((n) => byId.get(n.id) ?? n) });
        return;
      }
      case 'remove_notes': {
        const clip = noteClip(op.clipId, `${at}.clipId`);
        const ways = [op.noteIds !== undefined, op.all === true, op.fromBar !== undefined || op.toBar !== undefined].filter(Boolean).length;
        if (ways !== 1) throw new OpFail(at, 'remove_notes takes one of: "noteIds", "all": true, or "fromBar" and "toBar" (song bars)');
        let keep: (n: NoteEvent) => boolean;
        if (op.noteIds) {
          const ids = new Set<string>();
          op.noteIds.forEach((id, i) => {
            const note = byAgentId(clip.notes, id);
            if (!note) throw new OpFail(`${at}.noteIds[${i}]`, `clip ${nm(clip.name)} has no note ${quoted(id)}`);
            ids.add(note.id);
          });
          keep = (n) => !ids.has(n.id);
        } else if (op.all) keep = (n) => !heard(clip, n);
        else {
          if (!isNum(op.fromBar) || !isNum(op.toBar) || op.toBar <= op.fromBar) throw new OpFail(`${at}.toBar`, 'give both fromBar and toBar, toBar after fromBar (song bars, toBar not included)');
          const from = op.fromBar - clip.startBar;
          const to = op.toBar - clip.startBar;
          keep = (n) => !heard(clip, n) || n.startOffset < from - EPS || n.startOffset >= to - EPS;
        }
        const notes = clip.notes.filter(keep);
        if (notes.length === clip.notes.length) warn(`Removing notes found none to remove in ${nm(clip.name)}.`);
        else replaceClip(clip, { ...clip, notes });
        return;
      }
      case 'transpose_notes': {
        const clip = noteClip(op.clipId, `${at}.clipId`);
        const track = trackById(clip.trackId);
        if (isDrumKind(track.instrumentKey) || isFxKind(track.instrumentKey) || isDropKind(track.instrumentKey))
          throw new OpFail(`${at}.clipId`, `${nm(track.name)} plays a drum, effect or move on each note, not a pitch: change the notes' pitch with change_notes instead`);
        if (!Number.isInteger(op.semitones) || Math.abs(op.semitones) > 48) throw new OpFail(`${at}.semitones`, 'expected a whole number of semitones, -48 to 48');
        const ids = op.noteIds
          ? new Set(
              op.noteIds.map((id, i) => {
                const note = byAgentId(clip.notes, id);
                if (!note) throw new OpFail(`${at}.noteIds[${i}]`, `clip ${nm(clip.name)} has no note ${quoted(id)}`);
                return note.id;
              }),
            )
          : null;
        const [lo, hi] = INSTRUMENTS[track.instrumentKey].range;
        let held = 0;
        const notes = clip.notes.map((n) => {
          if (ids ? !ids.has(n.id) : !heard(clip, n)) return n;
          const m = midiOf(n.note) + op.semitones;
          if (!Number.isFinite(m) || m < lo || m > hi) {
            held++;
            return n;
          }
          return { ...n, note: nameOf(m) };
        });
        if (held) warn(`${held} note${held === 1 ? '' : 's'} in ${nm(clip.name)} would leave ${INSTRUMENTS[track.instrumentKey].name}'s range (${nameOf(lo)} to ${nameOf(hi)}) and stayed where they were.`);
        replaceClip(clip, { ...clip, notes });
        return;
      }
      case 'add_clip': {
        const track = trackRef(op.trackId, `${at}.trackId`);
        clipHolder(track, `${at}.trackId`);
        const lengthBars = readClipLength(op.lengthBars, `${at}.lengthBars`);
        const startBar = readBar(op.startBar, `${at}.startBar`, lastStart(lengthBars));
        const count = w.clips.filter((c) => c.trackId === track.id).length + 1;
        const clip: Clip = {
          id: uid('clip'),
          trackId: track.id,
          name: cleanName(op.name, `${at}.name`) ?? `${track.name} ${count}`,
          // (Named after a track named after a file, it is too: see ownFiles.ts)
          ...fileMade(op.name === undefined && track.nameFromFile),
          startBar,
          lengthBars: fitLength(startBar, lengthBars),
          notes: [],
          isSelected: false,
        };
        const notes = op.notes ? readNotes(op.notes, `${at}.notes`, clip, track) : [];
        w.clips = [...w.clips, { ...clip, notes }];
        remember(op.ref, 'clip', clip.id);
        return;
      }
      case 'move_clip': {
        const clip = editableClip(op.clipId, `${at}.clipId`);
        if (op.toBar === undefined && op.trackId === undefined) throw new OpFail(at, 'move_clip needs "toBar", "trackId" or both');
        let trackId = clip.trackId;
        if (op.trackId !== undefined) {
          const to = trackRef(op.trackId, `${at}.trackId`);
          const from = trackById(clip.trackId);
          if (!canMoveClipBetween(from.instrumentKey, to.instrumentKey)) throw new OpFail(`${at}.trackId`, `a clip of ${nm(from.name)} (${INSTRUMENTS[from.instrumentKey].name}) can't play on ${nm(to.name)} (${INSTRUMENTS[to.instrumentKey].name})`);
          trackId = to.id;
        }
        const startBar = op.toBar === undefined ? clip.startBar : readBar(op.toBar, `${at}.toBar`, lastStart(clip.lengthBars));
        replaceClip(clip, { ...clip, startBar, trackId, lengthBars: fitLength(startBar, clip.lengthBars) });
        return;
      }
      case 'resize_clip': {
        const clip = editableClip(op.clipId, `${at}.clipId`);
        const lengthBars = readClipLength(op.lengthBars, `${at}.lengthBars`, TOTAL_BARS + 1 - clip.startBar);
        const hidden = clip.notes.filter((n) => n.startOffset >= lengthBars - EPS).length;
        if (hidden) warn(`${nm(clip.name)} gets shorter than ${hidden} of its notes: they stay in the clip but don't play.`);
        replaceClip(clip, { ...clip, lengthBars });
        return;
      }
      case 'remove_clip': {
        const clip = clipRef(op.clipId, `${at}.clipId`);
        w.clips = w.clips.filter((c) => c !== clip);
        return;
      }
      case 'duplicate_clip': {
        const clip = editableClip(op.clipId, `${at}.clipId`);
        let trackId = clip.trackId;
        if (op.trackId !== undefined) {
          const to = trackRef(op.trackId, `${at}.trackId`);
          const from = trackById(clip.trackId);
          if (!canMoveClipBetween(from.instrumentKey, to.instrumentKey)) throw new OpFail(`${at}.trackId`, `a clip of ${nm(from.name)} can't play on ${nm(to.name)}`);
          trackId = to.id;
        }
        const startBar = readBar(op.toBar, `${at}.toBar`, lastStart(clip.lengthBars));
        let copy: Clip;
        if (op.linked) {
          // As "Duplicate linked": the original joins a pattern (its own, or a new one) and the copy shares its content
          const pattern = clip.pattern ?? uid('pattern');
          const original = clip.pattern ? clip : { ...clip, pattern };
          replaceClip(clip, original);
          copy = { ...original, id: uid('clip'), trackId, startBar, lengthBars: fitLength(startBar, clip.lengthBars), isSelected: false, pattern };
        } else {
          copy = { ...unlinked(clip), id: uid('clip'), trackId, startBar, lengthBars: fitLength(startBar, clip.lengthBars), isSelected: false, notes: clip.notes.map((n) => ({ ...n, id: uid('note') })) };
        }
        // A copy's notes are notes the suggestion adds (a linked copy plays them too)
        countNotes(clip.notes.length, `${at}.clipId`);
        w.clips = [...w.clips, copy];
        remember(op.ref, 'clip', copy.id);
        return;
      }
      case 'add_track': {
        const key = readInstrument(op.instrument, `${at}.instrument`);
        const made = makeTrack(key, w.tracks, cleanName(op.name, `${at}.name`) ?? undefined);
        // A bus or a return sends nothing to the reverb itself unless asked (as the store's addTrack)
        const track = isMixTrack(made) ? { ...made, reverbSend: 0, delaySend: 0 } : made;
        w.tracks = [...w.tracks, track];
        remember(op.ref, 'track', track.id);
        return;
      }
      case 'set_track': {
        const track = trackRef(op.trackId, `${at}.trackId`);
        const next: Track = { ...track };
        if (op.volumeDb !== undefined) next.volume = clamped(op.volumeDb, -60, 6, `${tn(track)} volume`, 'dB');
        if (op.pan !== undefined) next.pan = clamped(op.pan, -1, 1, `${tn(track)} pan`);
        if (op.mute !== undefined) next.isMuted = op.mute;
        if (op.solo !== undefined) next.isSoloed = op.solo;
        if (op.name !== undefined) next.name = cleanName(op.name, `${at}.name`, 'a track name needs at least one letter')!;
        if (op.reverbSend !== undefined) next.reverbSend = clamped(op.reverbSend, 0, REVERB_SEND_MAX, `${tn(track)} reverb send`);
        if (op.delaySend !== undefined) next.delaySend = clamped(op.delaySend, 0, 1, `${tn(track)} delay send`);
        if (op.distance !== undefined) next.distance = clamped(op.distance, 0, 1, `${tn(track)} distance`);
        // (up front, 0, is how a saved song keeps it: with no distance at all)
        if (next.distance === 0) delete next.distance;
        if (op.output !== undefined) {
          if (op.output === null) delete next.output;
          else {
            const bus = trackRef(op.output, `${at}.output`);
            if (!isBus(bus)) throw new OpFail(`${at}.output`, `${nm(bus.name)} isn't a bus: a track plays into a bus, or the master (null)`);
            if (bus.id === track.id || wouldLoop(track.id, bus.id, w.tracks)) throw new OpFail(`${at}.output`, `${nm(track.name)} can't play into ${nm(bus.name)}: the sound would go round in a loop`);
            next.output = bus.id;
          }
        }
        replaceTrack(track, next);
        return;
      }
      case 'set_eq': {
        const track = trackRef(op.trackId, `${at}.trackId`);
        const eq = { ...track.eq };
        for (const band of ['low', 'mid', 'high'] as const) if (op[band] !== undefined) eq[band] = clamped(op[band]!, -24, 12, `${tn(track)} EQ ${band}`, 'dB');
        replaceTrack(track, { ...track, eq });
        return;
      }
      case 'set_insert': {
        const track = trackRef(op.trackId, `${at}.trackId`);
        if (!(INSERT_NAMES as readonly string[]).includes(op.insert)) throw new OpFail(`${at}.insert`, `unknown insert ${quoted(op.insert)}: the inserts are ${INSERT_NAMES.join(', ')}`);
        const insert = op.insert as InsertName;
        const defaults = insertDefaults(insert);
        for (const [k, v] of Object.entries(op.settings)) {
          if (!Object.hasOwn(defaults, k) && !(insert === 'pump' && ['source', 'shape', 'points'].includes(k))) throw new OpFail(`${at}.settings.${givenKey(k)}`, `the ${insert} insert has no setting ${quoted(k)} (it has ${Object.keys(defaults).join(', ')})`);
          const want = defaults[k];
          if (want !== undefined && typeof v !== typeof want && !(Array.isArray(want) && Array.isArray(v))) throw new OpFail(`${at}.settings.${givenKey(k)}`, `expected ${typeof want === 'number' ? 'a number' : typeof want === 'boolean' ? 'true or false' : Array.isArray(want) ? 'a list' : 'text'}`);
        }
        const settings = { ...op.settings };
        // A setting that is a choice of numbers (the Filter's slope, 12 or 24 dB): a number that reads as one
        // of them is that choice; any other is kept as it was, as a choice of words is
        const current = (track.fx[insert] as unknown as Record<string, unknown> | undefined) ?? defaults;
        for (const [k, choices] of Object.entries(NUMBER_CHOICES[insert] ?? {})) {
          const v = settings[k];
          if (typeof v !== 'number') continue;
          const pick = choices.find((c) => readsSame(v, c));
          if (pick !== undefined) settings[k] = pick;
          else {
            delete settings[k];
            warn(`${tn(track)} ${insertLabel(insert)} ${settingWord(k) ?? 'setting'}: the value given isn't one of its choices (left as it was).`);
          }
        }
        if (insert === 'pump' && settings.source !== undefined) {
          if (typeof settings.source !== 'string') throw new OpFail(`${at}.settings.source`, 'expected the id of the track the Pump ducks to');
          const source = trackRef(settings.source, `${at}.settings.source`);
          if (source.id === track.id) throw new OpFail(`${at}.settings.source`, `${nm(track.name)} can't duck to itself: give another track`);
          // The id itself, never the "$ref" it was given as
          settings.source = source.id;
        }
        const merged = { ...current, ...settings };
        const fx = normalizeTrackFx({ ...track.fx, [insert]: merged });
        const out = fx[insert] as unknown as Record<string, unknown>;
        for (const [k, v] of Object.entries(settings)) {
          if (typeof v === 'number' && typeof out[k] === 'number' && Math.abs((out[k] as number) - v) > 1e-9 && !readsSame(v, out[k] as number)) warn(`${givenWords(`${tn(track)} ${insertLabel(insert)} ${settingWord(k) ?? 'setting'}`, v)} is out of range: set to ${round(out[k] as number, 4)}.`);
          // (what the agent wrote is never echoed: it could read as the app's own words)
          if (typeof v === 'string' && out[k] !== v) warn(`${tn(track)} ${insertLabel(insert)} ${settingWord(k) ?? 'setting'}: the value given isn't one of its choices (${keptWords(current[k], out[k], k)}).`);
        }
        replaceTrack(track, { ...track, fx: fx as TrackFx });
        return;
      }
      case 'set_instrument': {
        const track = trackRef(op.trackId, `${at}.trackId`);
        const key = readInstrument(op.instrument, `${at}.instrument`);
        if (key === track.instrumentKey) {
          warn(`${tn(track)} already plays ${INSTRUMENTS[key].name}.`);
          return;
        }
        // The store's rules (setTrackInstrument): a bus or return is made as one, and the Drop pad's notes are moves, not notes
        if (isMixTrack({ instrumentKey: key })) throw new OpFail(`${at}.instrument`, 'a bus or a return is added with add_track, not switched to');
        if (isAudioKind(track.instrumentKey)) throw new OpFail(`${at}.trackId`, `${nm(track.name)} plays sound files: its instrument can't change`);
        if (isDropKind(key) !== isDropKind(track.instrumentKey) && w.clips.some((c) => c.trackId === track.id))
          throw new OpFail(`${at}.instrument`, `${nm(track.name)} has clips: they can't switch between the Drop pad and an instrument`);
        const meta = INSTRUMENTS[key];
        // (its reverb send as the studio's switch sets it: none for an instrument with its own room, see partKind.ts)
        const next: Track = { ...track, instrumentKey: key, name: meta.name, color: meta.color, reverbSend: switchedReverbSend(track.instrumentKey, key, track.reverbSend), ...(key === 'designedKit' ? designedKitStart(track) : {}) };
        // (The instrument's own name: none made from a file, see ownFiles.ts)
        delete next.nameFromFile;
        delete next.plugin;
        w.tracks = w.tracks.map((t) => (t === track ? next : t));
        if (isMixTrack(track)) w.tracks = tidySends(tidyRoutes(w.tracks));
        return;
      }
      case 'set_synth_preset': {
        const track = trackRef(op.trackId, `${at}.trackId`);
        if (track.instrumentKey !== 'synthDesigner') throw new OpFail(`${at}.trackId`, `${nm(track.name)} isn't a Synth Designer track (set_instrument to "synthDesigner" first)`);
        if (!SYNTH_PRESETS.some((p) => p.name === op.preset)) throw new OpFail(`${at}.preset`, `unknown preset ${quoted(op.preset)} (list_presets lists them)`);
        replaceTrack(track, { ...track, synth: presetPatch(op.preset) });
        return;
      }
      case 'add_plugin_track': {
        // Only a plugin installed on the computer (its id from list_plugins): a web plugin's address
        // would load code from anywhere, which only the musician chooses to do
        const uidOf = nativeUidOf(op.plugin) ?? (/^[0-9a-f]{8}$/i.test(op.plugin.trim()) ? op.plugin.trim().toLowerCase() : null);
        if (!uidOf) throw new OpFail(`${at}.plugin`, `expected the id of a plugin installed on the computer, as list_plugins gives it (8 hex digits, or "native:vst3/<id>")`);
        const name = cleanName(op.name, `${at}.name`) ?? 'Plugin';
        const state = op.state === undefined ? undefined : readPluginState(op.state, `${at}.state`, uidOf);
        const made = makeTrack('plugin', w.tracks, name);
        const track: Track = { ...made, plugin: { id: uid('plugin'), url: nativeUrl(uidOf), name, ...(state ? { state } : {}) } };
        w.tracks = [...w.tracks, track];
        remember(op.ref, 'track', track.id);
        return;
      }
      case 'set_plugin_state': {
        const track = trackRef(op.trackId, `${at}.trackId`);
        const uidOf = track.plugin ? nativeUidOf(track.plugin.url) : null;
        if (!track.plugin || !uidOf) throw new OpFail(`${at}.trackId`, `${nm(track.name)} doesn't play a plugin installed on the computer`);
        replaceTrack(track, { ...track, plugin: { ...track.plugin, state: readPluginState(op.state, `${at}.state`, uidOf) } });
        return;
      }
      case 'set_plugin_params': {
        const track = trackRef(op.trackId, `${at}.trackId`);
        if (!track.plugin) throw new OpFail(`${at}.trackId`, `${nm(track.name)} doesn't play a plugin`);
        const entries = Object.entries(op.params);
        if (!entries.length) throw new OpFail(`${at}.params`, 'give at least one parameter: { "<parameter id>": 0 to 1 }');
        let lanes = track.automation ?? [];
        for (const [id, value] of entries) {
          if (!id || id.length > 64 || id.includes(':')) throw new OpFail(`${at}.params.${givenKey(id)}`, 'expected a parameter id as get_plugin lists it');
          if (!isNum(value)) throw new OpFail(`${at}.params.${givenKey(id)}`, 'expected a number, 0 to 1 of the parameter’s range');
          // A lane with one point holds the parameter there for the whole song (the song keeps it, and so does an export)
          const param = `plugin:${track.plugin.id}:${id}` as AutomationParam;
          const lane = { param, points: [{ bar: 1, value: clamped(value, 0, 1, `${tn(track)} plugin parameter`) }] };
          lanes = lanes.some((l) => l.param === param) ? lanes.map((l) => (l.param === param ? lane : l)) : [...lanes, lane];
        }
        replaceTrack(track, { ...track, automation: lanes });
        return;
      }
      case 'set_clip_lane': {
        const clip = noteClip(op.clipId, `${at}.clipId`);
        const lane = op.lane as ExprLane;
        if (!EXPR_LANES.some((l) => l.lane === lane) && laneCc(op.lane) === null) throw new OpFail(`${at}.lane`, `unknown lane ${quoted(op.lane)}: the lanes are bend, mod, vibrato, sustain, or a controller as "cc<number>" (cc1 to cc119, e.g. "cc11" expression)`);
        if (op.points.length > MAX_LANE_POINTS) throw new OpFail(`${at}.points`, `at most ${MAX_LANE_POINTS} points in a lane`);
        const points = op.points.map((raw, i) => {
          const path = `${at}.points[${i}]`;
          if (!isObj(raw) || !isNum(raw.at) || !isNum(raw.value)) throw new OpFail(path, 'expected { "at": bars from the clip’s start, "value": its value (0 to 1; bend in semitones, -12 to 12) }');
          if (raw.at < -EPS || raw.at >= clip.lengthBars - EPS) throw new OpFail(`${path}.at`, `${raw.at} is outside the clip: from 0 to under ${round(clip.lengthBars, 4)} bars into ${nm(clip.name)}`);
          return { at: raw.at, value: raw.value };
        });
        const tidy = tidyLane(points, lane);
        const expression = { ...clip.expression };
        if (tidy.length) expression[lane] = tidy;
        else delete expression[lane];
        const next: Clip = { ...clip, expression };
        if (!Object.keys(expression).length) delete next.expression;
        replaceClip(clip, next);
        return;
      }
      case 'set_automation': {
        const track = trackRef(op.trackId, `${at}.trackId`);
        const param = readParam(op.param, `${at}.param`, track);
        if (op.points.length > MAX_LANE_POINTS) throw new OpFail(`${at}.points`, `at most ${MAX_LANE_POINTS} points in a lane`);
        const points: AutomationPoint[] = op.points.map((raw, i) => {
          const path = `${at}.points[${i}]`;
          if (!isObj(raw) || !isNum(raw.bar) || !isNum(raw.value)) throw new OpFail(path, 'expected { "bar": <song bar>, "value": 0 to 1, "curve"?: -1 to 1 }');
          if (raw.curve !== undefined && !isNum(raw.curve)) throw new OpFail(`${path}.curve`, 'expected a number, -1 to 1');
          // (the track's name marked as the agent's, the point counted from 1, its place as the ruler numbers it)
          const point = `${tn(track)} automation point ${i + 1}`;
          const bar = clamp(raw.bar, 1, TOTAL_BARS + 1);
          // (no caution when the place given reads as where it was put: bar 401.00001 is "bar 401")
          if (bar !== raw.bar && (raw.bar < 1 || atGiven(raw.bar) !== at4(bar))) warn(`${point} at ${raw.bar < 1 ? 'a bar before bar 1' : atGiven(raw.bar)} is off the timeline: put at ${at4(bar)}.`);
          const value = clamped(raw.value, 0, 1, `${point} value`);
          const curve = raw.curve === undefined ? undefined : clamped(raw.curve, -1, 1, `${point} curve`);
          return curve ? { bar, value, curve } : { bar, value };
        });
        const lanes = track.automation ?? [];
        const old = lanes.find((l) => l.param === param);
        const lane = { param, points: normalizePoints(points) };
        const automation = old ? lanes.map((l) => (l === old ? lane : l)) : [...lanes, lane];
        // A lane of an effect's setting only sounds while the effect is on, so drawing its first points turns it on (as the store does)
        const insert = specOf(param).insert;
        const switchOn = !!insert && lane.points.length > 0 && !old?.points.length && !(track.fx[insert] as { on?: boolean } | undefined)?.on;
        const fx = switchOn ? normalizeTrackFx({ ...track.fx, [insert]: { ...track.fx[insert], on: true } }) : track.fx;
        replaceTrack(track, { ...track, automation, fx });
        return;
      }
      case 'remove_automation': {
        const track = trackRef(op.trackId, `${at}.trackId`);
        // (a send's lane by its return's id as the agent reads it)
        const param = op.param.startsWith('send:') ? `send:${byAgentId(w.tracks, op.param.slice(5))?.id ?? op.param.slice(5)}` : op.param;
        if (!track.automation?.some((l) => l.param === param)) throw new OpFail(`${at}.param`, `${nm(track.name)} has no ${quoted(op.param)} automation`);
        const automation = track.automation.filter((l) => l.param !== param);
        const next: Track = { ...track, automation };
        if (!automation.length) delete next.automation;
        replaceTrack(track, next);
        return;
      }
      case 'set_tempo': {
        const bpm = clampBpm(op.bpm);
        if (Math.abs(bpm - op.bpm) > 0.005) warn(`${tempoGiven(op.bpm)} is out of range: set to ${bpm} (40 to 240).`);
        // A new tempo-change list too, so undoing the Accept brings the old tempo back (the store's
        // undo restores the starting tempo only along with a changed list)
        retempo(bpm, [...w.tempoPoints]);
        return;
      }
      case 'add_tempo_change': {
        const at1 = clamp(op.bar, 1 + 1 / 16, TOTAL_BARS);
        if (Math.abs(at1 - op.bar) > EPS) {
          // (the place it goes named as the card names it: positionWords, as songDiff's sentences do)
          const put = positionWords(at1, meter);
          // (its last bar only in 4/4: in another meter the timeline's end isn't at the start of a measure)
          if (op.bar > TOTAL_BARS) {
            if (atGiven(op.bar) !== put) warn(`A tempo change at ${atGiven(op.bar)} is past the end of the timeline: put at ${put}, ${meter ? 'the latest place a tempo change can go' : 'its last bar'}.`);
          } else
            warn(
              `${op.bar < 1 - EPS ? 'A tempo change before bar 1 is off the timeline' : "A tempo change can't go at the very start of the song"}: the start always plays the song's starting tempo, so the change goes just after it, at ${put}.`,
            );
        }
        const bpm = clampBpm(op.bpm);
        if (Math.abs(bpm - op.bpm) > 0.005) warn(`${tempoGiven(op.bpm)} is out of range: set to ${bpm} (40 to 240).`);
        const id = uid('tempo');
        retempo(w.bpm, sortedPoints([...w.tempoPoints.filter((p) => Math.abs(p.bar - at1) > 1e-6), { id, bar: at1, bpm, ramp: op.ramp === true }]));
        remember(op.ref, 'tempo', id);
        return;
      }
      case 'remove_tempo_change': {
        const id = resolveId(op.id, `${at}.id`, 'tempo');
        if (!w.tempoPoints.some((p) => p.id === id)) throw new OpFail(`${at}.id`, `no tempo change ${quoted(op.id)}`);
        retempo(w.bpm, w.tempoPoints.filter((p) => p.id !== id));
        return;
      }
      case 'add_marker': {
        const bar = readBar(op.bar, `${at}.bar`, TOTAL_BARS + 1);
        const name = op.name === undefined ? nextMarkerName(w.markers) : cleanMarkerName(agentLabel(op.name, MARKER_NAME_MAX));
        if (!name) throw new OpFail(`${at}.name`, 'a marker name needs at least one letter');
        const marker = createMarker(bar, tempoOf(w), name);
        const there = w.markers.find((m) => Math.abs(m.bar - marker.bar) < 1e-6);
        if (there) throw new OpFail(`${at}.bar`, `${nm(there.name)} is already at bar ${round(there.bar, 4)}`);
        w.markers = retimeMarkers([...w.markers, marker], tempoOf(w));
        remember(op.ref, 'marker', marker.id);
        return;
      }
      case 'move_marker': {
        const marker = markerRef(op.markerId, `${at}.markerId`);
        const bar = readBar(op.bar, `${at}.bar`, TOTAL_BARS + 1);
        const there = w.markers.find((m) => m !== marker && Math.abs(m.bar - bar) < 1e-6);
        if (there) throw new OpFail(`${at}.bar`, `${nm(there.name)} is already at bar ${round(there.bar, 4)}`);
        w.markers = retimeMarkers(
          w.markers.map((m) => (m === marker ? placeMarker(m, bar, tempoOf(w)) : m)),
          tempoOf(w)
        );
        return;
      }
      case 'rename_marker': {
        const marker = markerRef(op.markerId, `${at}.markerId`);
        const name = cleanMarkerName(agentLabel(op.name, MARKER_NAME_MAX));
        if (!name) throw new OpFail(`${at}.name`, 'a marker name needs at least one letter');
        w.markers = w.markers.map((m) => (m === marker ? { ...m, name } : m));
        return;
      }
      case 'remove_marker': {
        const marker = markerRef(op.markerId, `${at}.markerId`);
        w.markers = w.markers.filter((m) => m !== marker);
        return;
      }
      case 'set_master': {
        const m = normalizeMasterSettings(w.master);
        const next: Record<string, unknown> = { ...m };
        if (op.levelDb !== undefined) next.level = clamped(op.levelDb, -24, 12, 'The master Level', 'dB');
        if (op.glue !== undefined) {
          if (!['standard', 'gentle', 'punchy', 'tight', 'off'].includes(op.glue)) throw new OpFail(`${at}.glue`, 'expected one of standard, gentle, punchy, tight, off');
          next.glue = op.glue;
        }
        const part = (key: 'ott' | 'width' | 'loud' | 'clipper', start: Record<string, unknown>) => {
          const given = op[key];
          if (!given) return;
          for (const [k, v] of Object.entries(given)) {
            if (!Object.hasOwn(start, k)) throw new OpFail(`${at}.${key}.${givenKey(k)}`, `the master ${key} has no setting ${quoted(k)} (it has ${Object.keys(start).join(', ')})`);
            if (typeof v !== typeof start[k]) throw new OpFail(`${at}.${key}.${givenKey(k)}`, `expected ${typeof start[k] === 'number' ? 'a number' : typeof start[k] === 'boolean' ? 'true or false' : 'text'}`);
          }
          next[key] = { ...start, ...given };
        };
        part('ott', m.ott as unknown as Record<string, unknown>);
        part('width', m.width as unknown as Record<string, unknown>);
        part('loud', { crunch: 0, split: false, ...(m.loud ?? defaultLoud()) } as unknown as Record<string, unknown>);
        part('clipper', (m.clipper ?? defaultClipper()) as unknown as Record<string, unknown>);
        const out = normalizeMasterSettings(next);
        for (const key of ['ott', 'width', 'loud', 'clipper'] as const) {
          const given = op[key];
          const got = out[key] as unknown as Record<string, unknown> | undefined;
          if (!given || !got) continue;
          for (const [k, v] of Object.entries(given)) {
            // (A setting left out of the kept settings is at its default: the Loud master's crunch at 0, split off)
            const kept = got[k] !== undefined ? got[k] : key === 'loud' ? ({ crunch: 0, split: false } as Record<string, unknown>)[k] : undefined;
            if (typeof v === 'number' && typeof kept === 'number' && Math.abs(kept - v) > 1e-9 && !readsSame(v, kept)) warn(`${givenWords(`The master ${masterPartLabel(key)} ${settingWord(k) ?? 'setting'}`, v)} is out of range: set to ${round(kept, 4)}.`);
            if (typeof v === 'string' && got[k] !== v) warn(`The master ${masterPartLabel(key)} ${settingWord(k) ?? 'setting'}: the value given isn't one of its choices (${keptWords((m[key] as unknown as Record<string, unknown> | undefined)?.[k], got[k], k)}).`);
          }
        }
        w.master = out;
        return;
      }
    }
  }

  // ---------- Reading an op's values ----------

  function remember(ref: string | undefined, kind: 'track' | 'clip' | 'marker' | 'tempo', id: string) {
    if (ref) refs.set(ref, { kind, id });
  }

  /**
   * The id of the thing an agent names: as given, or the one it reads so (the agent reads ids as
   * agentIds gives them: a file's id with hidden text in it is named without it, or by an alias
   * of its own when that would read as another's). As given when none or several do.
   */
  function realId(value: string, kind: 'track' | 'clip' | 'marker' | 'tempo'): string {
    const list: ReadonlyArray<{ id: string }> = kind === 'track' ? w.tracks : kind === 'clip' ? w.clips : kind === 'marker' ? w.markers : w.tempoPoints;
    return byAgentId(list, value)?.id ?? value;
  }

  function resolveId(value: string, path: string, kind: 'track' | 'clip' | 'marker' | 'tempo'): string {
    if (!value.startsWith('$')) return realId(value, kind);
    const ref = refs.get(value.slice(1));
    if (!ref) throw new OpFail(path, `no earlier op made ${quoted(value)} (give ref: ${quoted(value.slice(1))} on the op that adds it)`);
    if (ref.kind !== kind) throw new OpFail(path, `${quoted(value)} is a ${ref.kind}, not a ${kind}`);
    return ref.id;
  }

  function trackRef(value: string, path: string): Track {
    const id = resolveId(value, path, 'track');
    const t = w.tracks.find((x) => x.id === id);
    if (!t) throw new OpFail(path, `no track ${quoted(value)} (get_song lists the tracks' ids)`);
    return t;
  }

  function trackById(id: string): Track {
    return w.tracks.find((t) => t.id === id)!;
  }

  function clipRef(value: string, path: string): Clip {
    const id = resolveId(value, path, 'clip');
    const c = w.clips.find((x) => x.id === id);
    if (!c) throw new OpFail(path, `no clip ${quoted(value)} (get_song lists the clips' ids)`);
    return c;
  }

  /** A clip whose notes and frame an op may change: not an audio clip or a take folder (they play recordings). */
  function editableClip(value: string, path: string): Clip {
    const c = clipRef(value, path);
    if (c.audio) throw new OpFail(path, `${nm(c.name)} is an audio clip: suggestions can't change audio clips yet`);
    if (c.takes?.length) throw new OpFail(path, `${nm(c.name)} is a take folder: suggestions can't change recorded takes`);
    return c;
  }

  function noteClip(value: string, path: string): Clip {
    return editableClip(value, path);
  }

  function markerRef(value: string, path: string): Marker {
    const id = resolveId(value, path, 'marker');
    const m = w.markers.find((x) => x.id === id);
    if (!m) throw new OpFail(path, `no marker ${quoted(value)}`);
    return m;
  }

  function clipHolder(track: Track, path: string) {
    if (isAudioKind(track.instrumentKey)) throw new OpFail(path, `${nm(track.name)} plays sound files: suggestions can't add audio clips`);
    if (isMixTrack(track)) throw new OpFail(path, `${nm(track.name)} is a ${isReturn(track) ? 'return' : 'bus'}: it holds no clips`);
  }

  function readInstrument(value: string, path: string): InstrumentKey {
    if (!isInstrumentKey(value)) throw new OpFail(path, `unknown instrument ${quoted(value)} (list_instruments lists their keys)`);
    if (!opInstrumentAllowed(value)) throw new OpFail(path, `${INSTRUMENTS[value].name} plays sound files or a plugin, which a suggestion can't give it`);
    return value;
  }

  /**
   * A plugin's settings as an agent gives them, kept as a song keeps them: the host's own text, as
   * get_plugin reads it (JUCE's: the size in bytes, a dot, then 6 bits a character), checked whole
   * (a copy cut short would load as other settings, or none).
   */
  function readPluginState(value: string, path: string, pluginUid: string): NativeState {
    const data = value.replace(/\s+/g, '');
    const m = /^(\d{1,9})\.([.A-Za-z0-9+]+)$/.exec(data);
    if (!m || m[2].length !== Math.ceil((Number(m[1]) * 8) / 6)) throw new OpFail(path, 'expected the plugin’s settings whole, as get_plugin gives them ("<size>.<text>")');
    if (data.length > MAX_PLUGIN_STATE) throw new OpFail(path, `the settings are too big: at most ${MAX_PLUGIN_STATE} characters`);
    return nativeStateOf(pluginUid, data);
  }

  function readParam(value: string, path: string, track: Track): AutomationParam {
    // A plugin's parameter, as get_plugin names it: "plugin:<parameter id>" (the track's own plugin)
    if (/^plugin:[^:]+$/.test(value)) {
      if (!track.plugin) throw new OpFail(path, `${nm(track.name)} doesn't play a plugin`);
      return `plugin:${track.plugin.id}:${value.slice(7)}` as AutomationParam;
    }
    if (!isAutomationParam(value)) throw new OpFail(path, `unknown setting ${quoted(value)} (list_params lists them)`);
    if (value.startsWith('plugin:')) {
      if (track.plugin && value.startsWith(`plugin:${track.plugin.id}:`)) return value;
      throw new OpFail(path, `a plugin parameter is written "plugin:<parameter id>" (get_plugin lists them)`);
    }
    if (value.startsWith('send:')) {
      const to = byAgentId(w.tracks, value.slice(5));
      if (!to || !isReturn(to) || to.id === track.id) throw new OpFail(path, `${quoted(value)}: there's no return track with that id`);
      return `send:${to.id}` as AutomationParam;
    }
    return value;
  }

  function readPitch(value: unknown, path: string, track: Track): string {
    if (typeof value !== 'string') throw new OpFail(path, 'expected a pitch like "C#3" (or a drum row like "kick" on a drum track)');
    if (isDrumKind(track.instrumentKey) && Object.hasOwn(DRUM_NOTES, value)) return DRUM_NOTES[value as keyof typeof DRUM_NOTES];
    const m = midiOf(value);
    if (!Number.isFinite(m) || m < 0 || m > 127) throw new OpFail(path, `${quoted(value)} isn't a pitch: write it as a note name and octave, like "C4" (middle C), "F#2" or "Bb3"`);
    const [lo, hi] = INSTRUMENTS[track.instrumentKey].range;
    if (!isDrumKind(track.instrumentKey) && !isFxKind(track.instrumentKey) && !isDropKind(track.instrumentKey) && (m < lo || m > hi))
      warn(`${nameOf(m)} is outside ${INSTRUMENTS[track.instrumentKey].name}'s range (${nameOf(lo)} to ${nameOf(hi)}) on ${tn(track)}: it may not sound.`);
    return nameOf(m);
  }

  function readStart(value: unknown, path: string, clip: Pick<Clip, 'lengthBars' | 'name'>): number {
    if (!isNum(value)) throw new OpFail(path, 'expected a number of bars from the start of the clip');
    if (value < -EPS || value >= clip.lengthBars - EPS) throw new OpFail(path, `${value} is outside the clip: a note starts from 0 to under ${round(clip.lengthBars, 4)} bars into ${nm(clip.name)}`);
    return round(Math.max(0, value), 9);
  }

  function readLength(value: unknown, path: string): number {
    if (!isNum(value) || value <= 0) throw new OpFail(path, 'expected a length in bars, more than 0 (0.25 is a quarter note in 4/4)');
    if (value < MIN_LENGTH - EPS) {
      // (never its length in numbers: under a sixteenth it could round to 0)
      warn(`A note shorter than ${shortest} was made ${shortest} long, the shortest a note can be.`);
      return MIN_LENGTH;
    }
    if (value > TOTAL_BARS) throw new OpFail(path, `at most ${TOTAL_BARS} bars`);
    return value;
  }

  function readVelocity(value: unknown, path: string): number {
    if (!isNum(value) || value < 0 || value > 1) throw new OpFail(path, 'expected a velocity from 0 (silent) to 1 (hardest)');
    return value;
  }

  function readNotes(list: unknown[], path: string, clip: Pick<Clip, 'lengthBars' | 'name'>, track: Track): NoteEvent[] {
    if (isDropKind(track.instrumentKey) || isAudioKind(track.instrumentKey) || isMixTrack(track)) throw new OpFail(path, `${nm(track.name)} doesn't play notes a suggestion can add`);
    countNotes(list.length, path);
    return list.map((raw, i) => {
      const at = `${path}[${i}]`;
      if (!isObj(raw)) throw new OpFail(at, 'expected { "pitch": "C4", "start": 0, "length": 0.25, "velocity": 0.8 }');
      for (const k of Object.keys(raw)) if (!['pitch', 'start', 'length', 'velocity'].includes(k)) throw new OpFail(`${at}.${givenKey(k)}`, `a note has pitch, start, length and velocity, not ${quoted(k)}`);
      if (raw.length === undefined) throw new OpFail(`${at}.length`, 'a note needs a length in bars');
      return {
        id: uid('note'),
        note: readPitch(raw.pitch, `${at}.pitch`, track),
        startOffset: readStart(raw.start, `${at}.start`, clip),
        duration: lengthText(readLength(raw.length, `${at}.length`)),
        velocity: raw.velocity === undefined ? 0.8 : readVelocity(raw.velocity, `${at}.velocity`),
      };
    });
  }

  function countNotes(n: number, path: string) {
    addedNotes += n;
    if (addedNotes > MAX_ADDED_NOTES) throw new OpFail(path, `too many notes: at most ${MAX_ADDED_NOTES} added by one suggestion (copies of clips count)`);
  }

  function readClipLength(value: number, path: string, max = TOTAL_BARS): number {
    if (value <= 0) throw new OpFail(path, 'expected a length in bars, more than 0');
    if (value < MIN_LENGTH - EPS) {
      warn(`A clip shorter than ${shortest} was made ${shortest} long, the shortest a clip can be.`);
      return MIN_LENGTH;
    }
    if (value > max + EPS) {
      if (len4(value) !== len4(max)) warn(`${plainGiven(value) === null ? `A clip given ${sizeWords(value).replace('number', 'length')}` : `A clip ${len4(value)} long`} would run past the end of the timeline (${at4(TOTAL_BARS + 1)}): made ${len4(max)}.`);
      return max;
    }
    return value;
  }

  /**
   * Where a clip `lengthBars` long can start at the latest: where it fits before the end of the
   * timeline, and never after its last bar (as a saved song keeps a clip's start: project.ts).
   */
  function lastStart(lengthBars: number): number {
    return Math.min(TOTAL_BARS, TOTAL_BARS + 1 - lengthBars);
  }

  /**
   * A clip's length where it starts, held to the end of the timeline as a saved song holds it (project.ts):
   * a clip put at its last start (lastStart) ends exactly at the end, not a hair past it from rounding.
   */
  function fitLength(startBar: number, lengthBars: number): number {
    return Math.min(lengthBars, TOTAL_BARS + 1 - startBar);
  }

  /** A position up to `max` (a clip's start: the last place it can start, lastStart). */
  function readBar(value: number, path: string, max: number): number {
    if (value < 1 - EPS) throw new OpFail(path, 'song positions start at bar 1');
    if (value > max + EPS) {
      const to = at4(max);
      // (no caution when the place given reads as where it went: bar 399.00000001 is "bar 399")
      if (atGiven(value) === to) return max;
      // (inside the timeline, but a clip can't start there: past its last bar, or too late to fit before its end;
      // "the timeline's last bar" only in 4/4, as in another meter that place isn't the start of a measure)
      if (value <= TOTAL_BARS + 1 + EPS)
        warn(
          value > TOTAL_BARS + EPS && max > TOTAL_BARS - EPS
            ? meter
              ? `A clip can't start after ${at4(TOTAL_BARS)}, the latest a clip can start: moved there.`
              : `A clip can't start after ${at4(TOTAL_BARS)}, the timeline's last bar: moved to ${to}.`
            : `A clip starting at ${at4(value)} wouldn't fit before the end of the timeline: moved to ${to}.`
        );
      else warn(`${upper(atGiven(value))} is past the end of the timeline: put at ${to}.`);
      return max;
    }
    return value;
  }

  /** A name the agent gives, as the song keeps it: agentLabel's (nothing hidden, one line), at most `max` characters. */
  function cleanName(value: string | undefined, path: string, empty = 'a name needs at least one letter', max = 40): string | null {
    if (value === undefined) return null;
    const name = agentLabel(value, max);
    if (!name) throw new OpFail(path, empty);
    return name;
  }

  function clamped(value: number, lo: number, hi: number, what: string, unit = ''): number {
    const v = clamp(value, lo, hi);
    // (no caution when the value given reads as the value set: 6.00001 dB is "6 dB")
    if (v !== value && !readsSame(value, v)) warn(`${givenWords(what, value, unit)} is out of range: set to ${v}${unit ? ` ${unit}` : ''} (${lo} to ${hi}).`);
    return v;
  }

  function replaceClip(clip: Clip, next: Clip) {
    w.clips = w.clips.map((c) => (c === clip ? next : c));
  }

  function replaceTrack(track: Track, next: Track) {
    w.tracks = w.tracks.map((t) => (t === track ? next : t));
  }

  /** A new tempo map: markers held to their time and audio clips at their own speed keep their seconds (as the store's setBpm and retempo). */
  function retempo(bpm: number, tempoPoints: TempoPoint[]) {
    const from = tempoOf(w);
    const to: TempoMap = { bpm, points: tempoPoints };
    w.clips = retimeAudioClips(w.clips, from, to);
    w.markers = retimeMarkers(w.markers, to);
    w.bpm = bpm;
    w.tempoPoints = tempoPoints;
  }

  // Designed Kits that follow the song's key or tempo follow it here too, as the store does after
  // every change (drumFollow.ts): what's heard is what the song will play once accepted
  const followed = followTracks(w.tracks, w.clips, w.bpm, w.tempoPoints);
  if (followed) w.tracks = followed;

  // ---------- The file check ----------

  let song: ProjectSnapshot = {
    ...base,
    tracks: w.tracks,
    // (every note of a clip the ops made or changed with its curves cut to its length, as the
    // studio's edits and a saved file keep them: noteExpression.ts fitClipCurves)
    clips: fitClipsCurves(w.clips, base.clips),
    markers: w.markers,
    bpm: w.bpm,
    master: w.master,
    // (a new list after any tempo op: the studio's undo restores the tempo along with a changed list)
    tempoPoints: w.tempoPoints,
  };
  let gated: ProjectSnapshot;
  try {
    gated = parseProject(JSON.parse(JSON.stringify(serializeProject({ ...song, sounds: undefined }))));
  } catch (err) {
    return { ok: false, errors: [{ op: -1, path: '', message: `the result isn't a song that could be saved: ${(err as Error).message}` }] };
  }
  if (gated.unread) {
    const { parts, over } = unreadWords(gated.unread);
    return { ok: false, errors: [{ op: -1, path: '', message: `the result has ${[parts, over].filter(Boolean).join(', and ')} a saved file couldn't keep` }] };
  }
  // A saved file keeps the first of repeated ids and drops the rest quietly: nothing may be lost that way
  const lost = idTrouble(base, song);
  if (lost) return { ok: false, errors: [{ op: -1, path: '', message: `the result can't be saved as it is: ${lost}` }] };
  const notesAfter = song.clips.reduce((n, c) => n + c.notes.length, 0);
  if (notesAfter - notesBefore > MAX_ADDED_NOTES) return { ok: false, errors: [{ op: -1, path: '', message: `the result has ${notesAfter - notesBefore} more notes: at most ${MAX_ADDED_NOTES} more in one suggestion` }] };
  song = withFileValues(base, song, gated, warn, tn);

  const notes: string[] = [];
  const cautions = safetyCautions(base, song, notes);
  for (const c of cautions) warn(c.text);
  const said = louderSaid(cautions);
  const diff = diffSongs(base, song);
  // (the tracks the warnings name, worded now the song is made; two that come out the same are one)
  const label = trackLabeler(base, song);
  const worded = [...new Set(warnings.map((text) => text.replace(TRACK_REF, (_m, i: string) => label(namedTracks[Number(i)]))))];
  return {
    ok: true,
    song,
    warnings: worded,
    notes,
    marked: { warnings: worded, notes },
    cautioned: said !== null,
    louderSaid: said,
    diff,
    refs: Object.fromEntries([...refs].map(([k, v]) => [k, v.id])),
    idBase,
    stats: { ops: ops.length, addedNotes },
  };
}

/** A note's parts in words, for a caution. */
const NOTE_PART_WORDS: Readonly<Record<string, string>> = { duration: 'length', startOffset: 'start', velocity: 'velocity', note: 'pitch', chance: 'chance', cond: 'passes' };

/**
 * Where two versions of a thing first differ, for a caution, in plain words: " (a note's
 * length)", " (its cutoff)", naming the part only, never the values (one could be text an agent
 * wrote), and never the file's own field names; nothing if the part has no plain name.
 */
function differsAt(a: unknown, b: unknown): string {
  const path = firstDifferencePath(a, b);
  if (!path || !/^[A-Za-z0-9_.[\]]{1,200}$/.test(path)) return '';
  const keys = path.split(/[.[\]]+/).filter((k) => k && !/^\d+$/.test(k));
  if (keys[0] === 'notes' || keys[0] === 'takes') {
    const of = keys[0] === 'notes' ? 'a note' : 'a take';
    if (keys[0] === 'takes' && keys[1] !== 'notes') return ` (${of})`;
    const part = keys[0] === 'notes' ? keys[1] : keys[2];
    const lane = keys[keys.indexOf('expr') + 1];
    if (part === 'expr') return lane === 'bend' || lane === 'pressure' ? ` (${of}'s ${lane} curve)` : ` (${of}'s curves)`;
    const word = part !== undefined && Object.hasOwn(NOTE_PART_WORDS, part) ? NOTE_PART_WORDS[part] : undefined;
    return word ? ` (${of}'s ${word})` : ` (${of})`;
  }
  if (keys[0] === 'expression') return ' (its controller lanes)';
  if (keys[0] === 'stepLanes') return ' (its step lanes)';
  const last = keys[keys.length - 1];
  const word = last === undefined ? null : last === 'lengthBars' ? 'length' : last === 'startBar' ? 'start' : settingWord(last);
  return word ? ` (its ${word})` : '';
}

/** What a setting kept when the value given wasn't one of its choices: "left as it was", or the app's own value it took. */
function keptWords(before: unknown, after: unknown, key: string): string {
  if (stableJson(before) === stableJson(after) || after === undefined) return 'left as it was';
  const shown = valueWord(key, after);
  return shown ? `set to ${shown}` : 'set to its usual value';
}

/** A clip as a saved file has it (selection isn't saved). */
const fileClip = ({ isSelected: _s, ...rest }: Clip) => rest;

/**
 * Objects the ops changed, where the file check holds them differently (a value it brought into
 * range): the checked version, with a warning naming what changed. Untouched objects stay the
 * very objects of `base`.
 */
function withFileValues(base: ProjectSnapshot, song: ProjectSnapshot, gated: ProjectSnapshot, warn: (text: string) => void, tn: (t: Track) => string): ProjectSnapshot {
  const baseTracks = new Set(base.tracks);
  const baseClips = new Set(base.clips);
  const gatedTracks = new Map(gated.tracks.map((t) => [t.id, t]));
  const gatedClips = new Map(gated.clips.map((c) => [c.id, c]));
  const tracks = song.tracks.map((t) => {
    if (baseTracks.has(t)) return t;
    const g = gatedTracks.get(t.id);
    if (!g || stableJson(g) === stableJson(t)) return t;
    warn(`Something in ${tn(t)} was out of what a saved song can hold and was brought into range${differsAt(t, g)}.`);
    return g;
  });
  const clips = song.clips.map((c) => {
    if (baseClips.has(c)) return c;
    const g = gatedClips.get(c.id);
    if (!g || stableJson(fileClip(g)) === stableJson(fileClip(c))) return c;
    warn(`Something in clip ${nm(c.name)} was out of what a saved song can hold and was brought into range${differsAt(fileClip(c), fileClip(g))}.`);
    return { ...g, isSelected: c.isSelected };
  });
  const markers = song.markers === base.markers || stableJson(gated.markers) === stableJson(song.markers) ? song.markers : gated.markers;
  return { ...song, tracks, clips, markers };
}

/** Every id in a song: tracks, clips, notes, markers, tempo and meter changes, patterns. */
function songIds(p: ProjectSnapshot): string[] {
  const out: string[] = [];
  for (const t of p.tracks) out.push(t.id);
  for (const c of p.clips) {
    out.push(c.id);
    if (c.pattern) out.push(c.pattern);
    for (const n of c.notes) out.push(n.id);
  }
  for (const m of p.markers ?? []) out.push(m.id);
  for (const t of p.tempoPoints ?? []) out.push(t.id);
  for (const m of p.meterPoints ?? []) out.push(m.id);
  return out;
}

/**
 * `wanted`, or the first of "<wanted>~2", "~3"... that no id in the song was made from. Applying a
 * suggestion to a song it was applied to before would otherwise make the same ids again.
 */
export function freeIdBase(song: ProjectSnapshot, wanted: string): string {
  const ids = songIds(song);
  const taken = (b: string) => ids.some((id) => id.includes(`-${b}-`));
  if (!taken(wanted)) return wanted;
  for (let i = 2; ; i++) if (!taken(`${wanted}~${i}`)) return `${wanted}~${i}`;
}

/**
 * Why a song would lose something to ids the suggestion repeated (null: it wouldn't). Repeats the
 * song already had (a saved file keeps repeated notes, markers and tempo changes) don't count:
 * only more of them than `base` had.
 */
function idTrouble(base: ProjectSnapshot, song: ProjectSnapshot): string | null {
  const repeats = (ids: string[]) => ids.length - new Set(ids).size;
  const more = (a: Array<{ id: string }> | undefined, b: Array<{ id: string }> | undefined) => repeats((b ?? []).map((x) => x.id)) - repeats((a ?? []).map((x) => x.id));
  if (more(base.tracks, song.tracks) > 0) return 'two tracks share an id';
  if (more(base.clips, song.clips) > 0) return 'two clips share an id';
  if (more(base.markers, song.markers) > 0) return 'two markers share an id';
  if (more(base.tempoPoints, song.tempoPoints) > 0) return 'two tempo changes share an id';
  const before = new Map(base.clips.map((c) => [c.id, c]));
  const clip = song.clips.find((c) => more(before.get(c.id)?.notes, c.notes) > 0);
  if (clip) return `two notes in ${nm(clip.name)} share an id`;
  return null;
}
