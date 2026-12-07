import type { AutomationParam, Clip, FrozenTrack, Track } from './timelineTypes';
import { defaultTrackFx, pumpFollowsDrums, pumpHears } from './timelineTypes';
import { isMixTrack } from './buses';
import { sidechainSources } from './sidechain';
import { INSTRUMENTS, isDrumKind, pumpHitOf, type InstrumentKey, type SampleSource } from '../audio/instrumentCatalog';
import { DRUM_RENDER_VERSION } from '../audio/drumSynth';
import { clipHasConditions, contentKey, isConditional } from './noteChance';
import { isSynthKit, SYNTH_KIT_DESIGNS } from './synthKits';
import { STRETCH_VERSION } from '../audio/timeStretch';
import { barToSeconds, FOUR_FOUR, isPlainMeter, secondsToBar, type Meter, type MeterPoint, type TempoMap, type TempoPoint } from '../audio/tempoMap';

/**
 * Freezing a track: its instrument, inserts and EQ are rendered once to a sound, and live
 * playback plays that instead, so a frozen track costs about as much as one audio clip.
 *
 * The live engine never knows: liveView() hands it each frozen track as an Audio track with one
 * audio clip of the frozen sound, inserts off and EQ flat (they're in the sound). Volume, pan,
 * distance and the sends, and their automation, stay live, so a frozen track can still be mixed.
 * So does its dip under a proxy track (duck.ts): the render leaves it out (as a bounce's does), so
 * it isn't in the sound and played again on top, and moving the proxy's notes leaves the freeze current.
 *
 * Anything else that went into the render (notes, instrument, inserts, EQ and their automation,
 * tempo, swing, and the kicks a kick-triggered Pump follows; a synthesized kit's sounds, as its
 * key alone once named a recording; the version of the time-stretch, for audio that follows the
 * tempo) is summed up in a fingerprint. Once
 * it no longer matches, the freeze is out of date: the track plays live again until it's frozen
 * anew. Nothing ever plays stale audio.
 */

/** A track as the live engine gets it: a frozen one says what it was, so its kicks still drive Pumps. */
export type LiveTrackView = Track & { frozenFrom?: Track['instrumentKey'] };

/** The drum kit each track plays, for the Pumps' kick and snare triggers: a frozen drum track (an audio track in the live view) by the kit it was. */
export function pumpKitsOf(tracks: readonly LiveTrackView[]): Map<string, Track['instrumentKey']> {
  return new Map(tracks.map((t) => [t.id, t.frozenFrom ?? t.instrumentKey] as const).filter(([, key]) => isDrumKind(key)));
}

/** The tracks heard through their Bounce in place: the source of each bounce in `heard`, muted but standing behind it, so its kicks still drive Pumps (as a frozen track's do) and its proxy ducking still counts. */
export function bounceStandIns(tracks: readonly Track[], heard: ReadonlySet<string>): Set<string> {
  return new Set(tracks.flatMap((t) => (t.bounceOf && heard.has(t.id) ? [t.bounceOf] : [])));
}

/**
 * What stops when track `id` is deleted while a bounce of it is heard standing in for it: the
 * Pumps its kicks or snares drive on other heard tracks, and the dip its proxy gives the others.
 * Its own sound is gone already (it's muted), so this is all the delete changes; null when nothing.
 */
export function bounceDeleteLoss(tracks: readonly Track[], clips: readonly Clip[], id: string): { pumped: Track[]; ducks: boolean } | null {
  const source = tracks.find((t) => t.id === id);
  const anySolo = tracks.some((t) => t.isSoloed);
  const sounds = new Set(tracks.filter((t) => !t.isMuted && (!anySolo || t.isSoloed)).map((t) => t.id));
  if (!source || !bounceStandIns(tracks, sounds).has(id)) return null;
  // (The hits it plays, as the scheduler reports them to the Pumps)
  const hits = new Set(
    clips.flatMap((c) => (c.trackId === id ? c.notes.filter((n) => n.startOffset >= 0 && n.startOffset < c.lengthBars).map((n) => pumpHitOf(source.instrumentKey, n.note)) : [])).filter((h): h is 'kick' | 'snare' => !!h)
  );
  const pumped = isDrumKind(source.instrumentKey)
    ? tracks.filter((t) => t.id !== id && sounds.has(t.id) && t.fx.pump.on && pumpFollowsDrums(t.fx.pump.trigger) && [...hits].some((h) => pumpHears(t.fx.pump.trigger, h)))
    : [];
  const ducks = !!source.duckProxy && tracks.some((t) => t.id !== id && t.bounceOf !== id && sounds.has(t.id));
  return pumped.length || ducks ? { pumped, ducks } : null;
}

/** The delete toast for `name` when `loss` stops (see bounceDeleteLoss), in plain words. */
export function bounceDeleteWords(name: string, loss: { pumped: readonly Track[]; ducks: boolean }): string {
  const names = loss.pumped.map((t) => t.name);
  const who = names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} other tracks` : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
  const parts = [...(names.length ? [`the pumping it gave ${who}`] : []), ...(loss.ducks ? ['the dip it gave the other tracks'] : [])];
  return `Deleted ${name}: ${parts.join(', and ')} through its bounce ${parts.length > 1 ? 'stop' : 'stops'} too. Undo to bring it back.`;
}

/**
 * The tracks after a Bounce in place of `source` onto `made` (a new Audio track, not yet among
 * `tracks`), which goes just under it and takes over its volume, pan, sends, output, distance,
 * folder, their automation and its solo (soloed, the muted source would leave the song silent).
 * The source is muted, and the bounce says where it came from (bounceOf).
 */
export function bounceInPlace(tracks: readonly Track[], source: Track, made: Track): Track[] {
  // (None at all left out, as a saved song has it)
  const lanes = (source.automation ?? []).filter((l) => isLiveParam(l.param));
  const bounced: Track = {
    ...made,
    volume: source.volume,
    pan: source.pan,
    reverbSend: source.reverbSend,
    delaySend: source.delaySend,
    ...(source.distance ? { distance: source.distance } : {}),
    ...(source.sends ? { sends: source.sends } : {}),
    ...(source.output ? { output: source.output } : {}),
    ...(source.folder ? { folder: source.folder } : {}),
    automation: lanes.length ? lanes : undefined,
    isSoloed: source.isSoloed,
    bounceOf: source.id,
  };
  const others = tracks.map((t) => (t.id === source.id ? { ...t, isMuted: true, isSoloed: false } : t));
  const at = others.findIndex((t) => t.id === source.id) + 1;
  return [...others.slice(0, at), bounced, ...others.slice(at)];
}

/** Settings that stay live on a frozen track (not rendered into it). */
export const LIVE_PARAMS: ReadonlySet<AutomationParam> = new Set(['volume', 'pan', 'reverbSend', 'delaySend']);
/** A lane that stays live on a frozen track: those settings, and its sends to returns. */
export const isLiveParam = (param: AutomationParam): boolean => LIVE_PARAMS.has(param) || param.startsWith('send:');

/** FNV-1a over a string, as 8 hex digits. */
function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * What a sampled instrument's recordings are and how they load (its SampleSource: the files, their
 * set's version, which is the hosted set's hash, and the looping, ring-on, tuning and levels
 * applied as they load), as a short hash, so a track frozen before any of that changed plays live
 * again and freezes afresh. Only where they're fetched from as a fallback is left out. Worked out
 * once for each source (the catalog is fixed once loaded).
 */
const sourcePrints = new WeakMap<SampleSource, string>();
function samplesPrint(key: string): string | undefined {
  const source = INSTRUMENTS[key as InstrumentKey]?.samples;
  if (!source) return undefined;
  let print = sourcePrints.get(source);
  if (!print) {
    print = hash(JSON.stringify({ ...source, fallbackUrl: undefined, releases: source.releases && { ...source.releases, fallbackUrl: undefined } }));
    sourcePrints.set(source, print);
  }
  return print;
}

const clipContent = (c: Clip) => ({
  startBar: c.startBar,
  lengthBars: c.lengthBars,
  wobble: c.wobble,
  audio: c.audio,
  // (Glide between chords only when on, so freezes made before it existed stay current)
  ...(c.glide ? { glide: c.glide } : {}),
  // (A note's own expression and the clip's groove only when present, so freezes made before they counted stay current)
  notes: c.notes.map((n) => {
    const base = n.expr ? [n.note, n.startOffset, n.duration, n.velocity, n.expr] : [n.note, n.startOffset, n.duration, n.velocity];
    // (How often it plays, only when set)
    return isConditional(n) ? [...base, { chance: n.chance, cond: n.cond }] : base;
  }),
  // A note that plays only sometimes is drawn from the clip's id, and its pass from the run of
  // copies it's in (their patterns): both are part of the sound then
  ...(clipHasConditions(c) ? { id: c.id, pattern: c.pattern ?? null } : {}),
  ...(c.groove ? { groove: c.groove } : {}),
  // (Only when present, so freezes made before these existed stay current)
  ...(c.expression ? { expression: c.expression } : {}),
  ...(c.stepLanes ? { stepLanes: c.stepLanes } : {}),
  ...(c.takes?.length ? { comp: c.comp, takes: c.takes.map((t) => t.audio ?? null) } : {}),
  // A clip that follows the tempo is time-stretched: a new stretch (timeStretch.ts) sounds different
  ...(c.audio?.stretchBpm || c.takes?.some((t) => t.audio?.stretchBpm) ? { stretch: STRETCH_VERSION } : {}),
});

/** What a freeze is rendered from besides the track itself: the song's tracks, clips, tempo, swing and meter. */
export interface Arrangement {
  tracks: Track[];
  clips: Clip[];
  bpm: number;
  swing: number;
  tempoPoints?: TempoPoint[];
  /** The meter, which places a clip's measured feel (see grooveFeels.ts); absent: 4/4 */
  meter?: Meter;
  meterPoints?: readonly MeterPoint[];
}

/** The last fingerprint of each track object, with the arrangement it was taken from (see freezeFingerprint). */
const fingerprints = new WeakMap<Track, Arrangement & { value: string }>();

/** What a freeze of `track` depends on, as a short hash. Cached until the track or arrangement changes. */
export function freezeFingerprint(track: Track, all: Arrangement): string {
  const hit = fingerprints.get(track);
  if (hit && hit.clips === all.clips && hit.tracks === all.tracks && hit.bpm === all.bpm && hit.swing === all.swing && hit.tempoPoints === all.tempoPoints && hit.meter === all.meter && hit.meterPoints === all.meterPoints) return hit.value;
  const value = computeFingerprint(track, all);
  fingerprints.set(track, { tracks: all.tracks, clips: all.clips, bpm: all.bpm, swing: all.swing, tempoPoints: all.tempoPoints, meter: all.meter, meterPoints: all.meterPoints, value });
  return value;
}

function fxPrint(fx: Track['fx']): Partial<Track['fx']> {
  const { peq, mbc, bassDrive, ...rest } = fx;
  return { ...rest, ...(peq?.on ? { peq } : {}), ...(mbc?.on ? { mbc } : {}), ...(bassDrive?.on ? { bassDrive } : {}) };
}

/** A track's clips as runs of copies (where each is, what it plays), when any has notes that play only sometimes; else nothing. */
function runsOf(clips: Clip[]): { runs?: Array<[number, number, string]> } {
  if (!clips.some(clipHasConditions)) return {};
  return { runs: [...clips].sort((a, b) => a.startBar - b.startBar || a.id.localeCompare(b.id)).map((c) => [c.startBar, c.lengthBars, contentKey(c)]) };
}

function computeFingerprint(track: Track, all: Arrangement, depth = 0): string {
  const own = all.clips.filter((c) => c.trackId === track.id).sort((a, b) => a.startBar - b.startBar || a.id.localeCompare(b.id));
  const followsKick = track.fx.pump.on && pumpFollowsDrums(track.fx.pump.trigger);
  // A kick-triggered Pump ducks on the kicks of the drum tracks that sound (as live playback
  // does), so those are part of the sound too: muting or soloing them changes it. One bounced in
  // place is muted, but counts while its bounce sounds
  const anySolo = all.tracks.some((t) => t.isSoloed);
  const sounds = new Set(all.tracks.filter((t) => !t.isMuted && (!anySolo || t.isSoloed)).map((t) => t.id));
  const bounced = bounceStandIns(all.tracks, sounds);
  const kickers = new Set(all.tracks.filter((t) => isDrumKind(t.instrumentKey) && (sounds.has(t.id) || bounced.has(t.id))).map((t) => t.id));
  const kickClips = followsKick ? all.clips.filter((c) => kickers.has(c.trackId)) : [];
  // (Only the rows that really are a kick, snare or clap: pumpHitOf)
  const kitOf = new Map(all.tracks.map((t) => [t.id, t.instrumentKey]));
  const kicks = followsKick
    ? kickClips
        // (A kick that plays only sometimes, with what decides it: its clip and how often)
        .flatMap((c) => c.notes.filter((n) => { const hit = pumpHitOf(kitOf.get(c.trackId), n.note); return !!hit && pumpHears(track.fx.pump.trigger, hit); }).map((n) => [+(c.startBar + n.startOffset).toFixed(6), ...(isConditional(n) ? [c.id, c.pattern ?? null, n.chance ?? null, n.cond ?? null] : [])] as const))
        .sort((a, b) => a[0] - b[0] || String(a[1]).localeCompare(String(b[1])))
        .map((k) => (k.length === 1 ? k[0] : k))
    : [];
  // A Pump that follows a track ducks on that track's notes, muted or not
  const source = track.fx.pump.on && track.fx.pump.trigger === 'track' ? track.fx.pump.source : undefined;
  const sourceClips = source ? all.clips.filter((c) => c.trackId === source) : [];
  const sourceNotes = sourceClips
    // (A note that plays only sometimes, with what decides it, as for the kicks)
    .flatMap((c) => c.notes.filter((n) => n.startOffset < c.lengthBars).map((n) => [+(c.startBar + n.startOffset).toFixed(6), ...(isConditional(n) ? [c.id, c.pattern ?? null, n.chance ?? null, n.cond ?? null] : [])] as const))
    .sort((a, b) => a[0] - b[0] || String(a[1]).localeCompare(String(b[1])))
    .map((k) => (k.length === 1 ? k[0] : k));
  // Where those may sit out, the runs of copies they're in decide when
  const heard = [...kickClips, ...sourceClips];
  const heardRuns = heard.some(clipHasConditions) ? [...new Set(heard.map((c) => c.trackId))].sort().map((id) => runsOf(all.clips.filter((c) => c.trackId === id)).runs ?? []) : null;
  // A measured feel steps through each measure, so outside plain 4/4 the meter places its notes
  const meter = { base: all.meter ?? FOUR_FOUR, points: all.meterPoints ?? [] };
  const feelMeter = own.some((c) => c.groove?.feel) && !isPlainMeter(meter);
  const recordings = samplesPrint(track.instrumentKey);
  // A plugin that listens to another track (a sidechain: sidechain.ts) is moved by that track's
  // sound, so what makes that sound is part of this one's: whether it sounds, its pan (it's heard
  // after it) and everything its own freeze would hold. (A bus or a return listened to isn't
  // built for a freeze, so nothing of it counts.)
  const keys =
    depth < 4
      ? sidechainSources(track, all.tracks).map((id) => {
          const from = all.tracks.find((t) => t.id === id)!;
          return isMixTrack(from) ? [id] : [id, sounds.has(id), from.pan, computeFingerprint(from, all, depth + 1)];
        })
      : [];
  return hash(
    JSON.stringify({
      key: track.instrumentKey,
      // (The Techno, Retro Drum Machine, Rhythm Box and Break kits kept their keys when their
      // recordings were replaced by synthesized sounds: their sounds go in, so a track frozen on a
      // recording plays live again, and so does one frozen before a kit's sounds change)
      ...(isSynthKit(track.instrumentKey) ? { kit: SYNTH_KIT_DESIGNS[track.instrumentKey] } : {}),
      // (How a designed drum renders, and what a sampled instrument's recordings are: see above)
      ...(isSynthKit(track.instrumentKey) || track.instrumentKey === 'designedKit' ? { drums: DRUM_RENDER_VERSION } : {}),
      ...(recordings ? { recordings } : {}),
      sample: track.sample,
      slicer: track.slicer,
      synth: track.synth,
      ...(track.rack ? { rack: track.rack } : {}),
      ...(track.multi ? { multi: track.multi } : {}),
      ...(track.drumDesign ? { drumDesign: track.drumDesign } : {}),
      ...(track.plugin ? { plugin: track.plugin } : {}),
      ...(track.pluginFx?.length ? { pluginFx: track.pluginFx } : {}),
      ...(track.expressive ? { expressive: true } : {}),
      ...(track.bass808 ? { bass808: track.bass808 } : {}),
      ...(track.glide !== undefined ? { glide: track.glide } : {}),
      ...(track.subLayer ? { subLayer: track.subLayer } : {}),
      ...(track.ring !== undefined ? { ring: track.ring } : {}),
      ...(track.breathe === false ? { breathe: false } : {}),
      ...(track.pianoMic ? { pianoMic: track.pianoMic } : {}),
      ...(track.mechanics !== undefined ? { mechanics: track.mechanics } : {}),
      ...(track.softPedal ? { softPedal: true } : {}),
      // (The newer inserts only while on, so tracks frozen before they existed stay frozen)
      fx: fxPrint(track.fx),
      eq: track.eq,
      automation: (track.automation ?? []).filter((l) => !isLiveParam(l.param)),
      clips: own.map(clipContent),
      // (Which copies run together decides a conditional note's pass: what the track's clips play, and where)
      ...runsOf(own),
      bpm: all.bpm,
      ...(all.tempoPoints?.length ? { tempoPoints: all.tempoPoints.map((p) => [p.bar, p.bpm, p.ramp]) } : {}),
      swing: all.swing,
      kicks,
      sourceNotes,
      ...(keys.length ? { keys } : {}),
      ...(heardRuns ? { heardRuns } : {}),
      ...(feelMeter ? { meter: [meter.base.num, meter.base.den, ...meter.points.map((p) => [p.bar, p.num, p.den])] } : {}),
    })
  );
}

/**
 * The track as the freeze renders it: centred, at 0 dB, up front, no sends (those stay live: the
 * frozen sound plays through the track's strip, which sets it back on the stage again).
 */
export function trackForFreezing(track: Track): Track {
  return {
    ...track,
    freezing: true,
    volume: 0,
    pan: 0,
    reverbSend: 0,
    delaySend: 0,
    distance: undefined,
    isMuted: false,
    isSoloed: false,
    automation: (track.automation ?? []).filter((l) => !isLiveParam(l.param)),
    frozen: undefined,
    // Rendered to the master, not through its bus: live, the frozen sound still plays into the bus
    output: undefined,
    // Its sends stay live (as the reverb and delay sends do): the frozen sound feeds its returns
    sends: undefined,
  };
}

/** Whether a track's freeze still matches what it was rendered from (and its sound is there). */
export function freezeIsCurrent(
  track: Track,
  all: Arrangement,
  soundMissing: (id: string) => boolean
): track is Track & { frozen: FrozenTrack } {
  // An armed track plays live, so a MIDI keyboard played into it is heard
  return !!track.frozen && !track.isArmed && !soundMissing(track.frozen.soundId) && track.frozen.fingerprint === freezeFingerprint(track, all);
}

export const frozenClipId = (trackId: string) => `frozen:${trackId}`;

/** How many bars `seconds` of frozen sound from `startBar` lasts, through the song's tempo changes. */
const frozenLengthBars = (startBar: number, seconds: number, tempo: TempoMap) => secondsToBar(barToSeconds(startBar, tempo) + seconds, tempo) - startBar;


export interface LiveView {
  tracks: Track[];
  clips: Clip[];
  /** Per track id: the store's track and what the engine was given for it (for reuse next time). */
  source: Map<string, Track>;
  view: Map<string, Track>;
  baseClips: Clip[];
  frozenKey: string;
}

/**
 * What the live engine plays: each frozen track with a current freeze (its own, or auto-freeze's)
 * becomes an Audio track
 * playing its frozen sound (its note clips stay, so its kicks still drive other tracks' Pumps,
 * but an Audio track plays no notes). Everything else is passed through as it is.
 */
export function liveView(
  all: Arrangement,
  soundMissing: (id: string) => boolean,
  previous?: LiveView,
  autoFrozen?: (trackId: string) => FrozenTrack | undefined
): LiveView {
  // A freeze the person made, or else one auto-freeze made (autoFreeze.ts), if it's current
  const frozenOf = (t: Track): FrozenTrack | undefined => {
    if (freezeIsCurrent(t, all, soundMissing)) return t.frozen;
    const auto = autoFrozen?.(t.id);
    return auto && !t.isArmed && !soundMissing(auto.soundId) && auto.fingerprint === freezeFingerprint(t, all) ? auto : undefined;
  };
  const source = new Map<string, Track>();
  const view = new Map<string, Track>();
  const frozenClips: Clip[] = [];
  let changed = !previous || previous.tracks.length !== all.tracks.length;
  const tracks = all.tracks.map((t, i) => {
    let out: LiveTrackView = t;
    const f = frozenOf(t);
    if (f) {
      // Reuse the last view of an unchanged track, so the engine leaves its strip alone
      const before = previous?.source.get(t.id) === t && previous.view.get(t.id) !== t ? previous.view.get(t.id) : undefined;
      out = before ?? {
        ...t,
        instrumentKey: 'audio',
        frozenFrom: t.instrumentKey,
        sample: undefined,
        slicer: undefined,
        rack: undefined,
        multi: undefined,
        // Its plugins are in the sound, and it plays straight into its bus (whose sound isn't)
        plugin: undefined,
        pluginFx: undefined,
        fx: defaultTrackFx(),
        eq: { low: 0, mid: 0, high: 0 },
        automation: (t.automation ?? []).filter((l) => isLiveParam(l.param)),
      };
      frozenClips.push({
        id: frozenClipId(t.id),
        trackId: t.id,
        name: 'Frozen',
        startBar: f.startBar,
        lengthBars: frozenLengthBars(f.startBar, f.seconds, { bpm: all.bpm, points: all.tempoPoints ?? [] }),
        isSelected: false,
        notes: [],
        audio: { soundId: f.soundId, offset: 0, gain: f.gainDb, fadeIn: 0, fadeOut: 0 },
      });
    }
    source.set(t.id, t);
    view.set(t.id, out);
    if (!changed && previous!.tracks[i] !== out) changed = true;
    return out;
  });
  // Same clips and same frozen sounds: the same array, so the engine doesn't reschedule
  const frozenKey = JSON.stringify(frozenClips.map((c) => [c.trackId, c.startBar, c.lengthBars, c.audio]));
  const sameClips = previous && previous.baseClips === all.clips && previous.frozenKey === frozenKey;
  const clips = sameClips ? previous.clips : frozenClips.length ? [...all.clips, ...frozenClips] : all.clips;
  return { tracks: changed ? tracks : previous!.tracks, clips, source, view, baseClips: all.clips, frozenKey };
}
