/**
 * A new track made a second player of another (Split hands' left hand): the same sound, level,
 * pan, folder, bus, sends, automation and MIDI knobs, and Glue's record of what it changed on the
 * first copied for it, so switching Glue off later puts both back alike. Also which tracks listen
 * to a track (a Pump following its notes, a plugin's sidechain), as those hear only the first.
 * Pure, so Node tests it (scripts/secondPlayer.test.mjs).
 */
import { soundOf, withSound } from './mySounds';
import type { AutomationParam, GlueRecord, Track } from './timelineTypes';

/** Each of `from`'s plugin ids to the one in the same place on `to` (a copy whose plugins got new ids). */
function pluginIds(from: Track, to: Track): Map<string, string> {
  const ids = new Map<string, string>();
  if (from.plugin && to.plugin) ids.set(from.plugin.id, to.plugin.id);
  (from.pluginFx ?? []).forEach((p, i) => {
    const now = to.pluginFx?.[i];
    if (now) ids.set(p.id, now.id);
  });
  return ids;
}

/** A lane's or a knob's setting with its plugin (if it's one's) swapped for the copy's. */
function followPlugin(param: AutomationParam, ids: ReadonlyMap<string, string>): AutomationParam {
  const m = /^plugin:(.+?):(.*)$/.exec(param);
  const id = m && ids.get(m[1]);
  return id ? `plugin:${id}:${m[2]}` : param;
}

/**
 * `made` (a new track) as a second player of `from`: the same sound (instrument, patch, inserts,
 * plugins, sends), at the same level and pan, in the same folder and into the same bus, with the
 * same automation and MIDI knobs, muted or soloed as it is. So the two together sound as the one
 * did (but see listenersOf).
 */
export function secondPlayer(made: Track, from: Track): Track {
  const track = withSound(made, soundOf(from));
  const ids = pluginIds(from, track);
  const automation = from.automation && structuredClone(from.automation).map((lane) => ({ ...lane, param: followPlugin(lane.param, ids) }));
  const midiMap = from.midiMap?.map((m) => ({ ...m, param: followPlugin(m.param, ids) }));
  return {
    ...track,
    volume: from.volume,
    pan: from.pan,
    isMuted: from.isMuted,
    isSoloed: from.isSoloed,
    ...(from.output ? { output: from.output } : {}),
    ...(from.sends ? { sends: structuredClone(from.sends) } : {}),
    ...(from.folder ? { folder: from.folder } : {}),
    ...(from.stemGroup ? { stemGroup: from.stemGroup } : {}),
    ...(automation ? { automation } : {}),
    ...(midiMap?.length ? { midiMap } : {}),
  };
}

/**
 * Glue's record (while it's on) with what it changed on track `fromId` changed on `toId` too, so
 * switching it off puts the second player back as it does the first. The record itself if it
 * changed nothing there.
 */
export function glueWithSecond(record: GlueRecord, fromId: string, toId: string): GlueRecord {
  const copies = record.changes.filter((c) => c.trackId === fromId).map((c) => ({ ...structuredClone(c), trackId: toId }));
  return copies.length ? { ...record, changes: [...record.changes, ...copies] } : record;
}

/**
 * The names of the tracks listening to track `id`: a Pump ducking to its notes, or a plugin
 * effect's sidechain. They hear only that track, so not a second player of it.
 */
export function listenersOf(tracks: readonly Track[], id: string): string[] {
  return tracks
    .filter((t) => (t.fx.pump.on && t.fx.pump.trigger === 'track' && t.fx.pump.source === id) || [t.plugin, ...(t.pluginFx ?? [])].some((p) => p && !p.bypass && p.sidechain === id))
    .map((t) => t.name);
}
