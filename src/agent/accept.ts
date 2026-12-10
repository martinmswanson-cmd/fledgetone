/**
 * Accept and Dismiss, the musician's answers to a suggestion. Accept puts the song as it was heard
 * into the store as one undo step (a checkpoint, then one change of the tracks, clips, markers,
 * tempo and master), after checking it still fits (see acceptDecision: for another song, out of
 * date, or applied again to the song as it is now and to be heard again first). Then what the store's own actions
 * would have done on the side: the live mix's master and tempo-synced effects, and the recordings
 * of instruments the suggestion chose, and the settings it gave a plugin that's playing. A song that would go in exactly as it is now adds no undo
 * step: the undo and redo histories stay as they are. Only a real click or key press accepts: a
 * click made by a script (an event that isn't trusted) does nothing.
 */
import { allOrNothing, currentProject, masterFxOf, noteStepPlugins, tagLastStep, useTimelineStore } from '../store/timelineStore';
import type { ProjectSnapshot } from '../store/project';
import { stableJson } from './fingerprint';
import type { Track } from '../store/timelineTypes';
import { isInstrumentKey } from '../audio/instrumentCatalog';
import { liveMix } from '../audio/engine';
import { restoreWamState } from '../audio/wamHost';
import { setLiveStripTempo } from '../audio/liveTracks';
import { hasRecordings, loadQuick } from '../audio/samplers/samplerManager';
import { forgetAudition, stopAudition, useAudition } from '../audio/auditionPlayer';
import { acceptDecision, isOpen, updateSuggestion, useSuggestions, type Suggestion } from './suggestionsStore';
import { songContext } from './songWatch';

/** What of a track only the moment holds (see revision.ts): kept as the studio has it at Accept. */
const MOMENT = ['isArmed', 'frozen', 'freezing', 'midiMap'] as const;

/**
 * Put `song`'s edited parts into the store as one undo step. All or nothing: false (and the song
 * and its undo history exactly as they were) if it can't go in, checked first (an instrument this
 * version doesn't have), and undone if putting it in fails part way or would go past the most a
 * song can have (songCaps.ts: the store refuses that change, see allOrNothing). 'same' when it
 * would put the song exactly as it is now: nothing is put, and the undo history (the redo
 * history, the checkpoint waiting) is left as it is.
 */
export function applyAsOneStep(song: ProjectSnapshot): boolean | 'same' {
  if (!song.tracks.every((t) => isInstrumentKey(t.instrumentKey))) return false;
  const tl = useTimelineStore.getState();
  const before = tl.tracks;
  // What only the screen or the moment holds stays as it is now (a suggestion's song kept the
  // selection, the folded folders, the armed track, the freezes and the MIDI knobs of when it was
  // made, and changing those isn't an edit, see revision.ts; a freeze the suggestion's changes
  // make out of date plays live, see freeze.ts)
  const selected = new Set(tl.clips.filter((c) => c.isSelected).map((c) => c.id));
  const folded = new Map(tl.tracks.flatMap((t) => (t.folder ? [[t.folder.id, t.folder.collapsed] as const] : [])));
  const current = new Map(tl.tracks.map((t) => [t.id, t]));
  const clips = song.clips.map((c) => (c.isSelected === selected.has(c.id) ? c : { ...c, isSelected: selected.has(c.id) }));
  const tracks = song.tracks.map((given) => {
    const was = current.get(given.id);
    let t = given;
    const differs = (k: (typeof MOMENT)[number]) => !!was && JSON.stringify(t[k]) !== JSON.stringify(was[k]);
    if (was && MOMENT.some(differs)) {
      const next: Record<string, unknown> = { ...t };
      for (const k of MOMENT) if (was[k] === undefined) delete next[k];
      else next[k] = was[k];
      t = next as unknown as Track;
    }
    if (!t.folder || !folded.has(t.folder.id) || !!t.folder.collapsed === !!folded.get(t.folder.id)) return t;
    const { collapsed: _c, ...open } = t.folder;
    return { ...t, folder: folded.get(t.folder.id) ? { ...open, collapsed: true } : open };
  });
  // (nothing to put: no empty undo step, and Redo kept, as an edit that does nothing, see oneUndoStepOr)
  if (stableJson(partsOf(song, tracks, clips)) === stableJson(partsOf(tl, tl.tracks, tl.clips))) return 'same';
  const was = { tracks: tl.tracks, clips: tl.clips, markers: tl.markers, bpm: tl.bpm, tempoPoints: tl.tempoPoints, master: tl.master, selectedTrackId: tl.selectedTrackId, past: tl.past, future: tl.future };
  try {
    // (quiet: Accept says itself that nothing was changed)
    const done = allOrNothing(() => put(song, tracks, clips, tl.selectedTrackId), true);
    if (!done.done) {
      mixFollows();
      return false;
    }
  } catch {
    // Back as it was, undo history and the live mix included (nothing of it stays half in)
    try {
      useTimelineStore.setState(was);
      mixFollows();
    } catch {
      // (the song is back; the live mix catches up with its next change)
    }
    return false;
  }
  // Instruments the suggestion chose that play recordings: their sounds start loading now
  const had = new Map(before.map((t) => [t.id, t.instrumentKey]));
  for (const t of tracks) if (had.get(t.id) !== t.instrumentKey && hasRecordings(t.instrumentKey)) void loadQuick(t.instrumentKey).catch(() => {});
  // Plugins the suggestion gave other settings: the playing plugin takes them now (it isn't built
  // again, and its settings read live every few seconds would otherwise put the old ones back)
  const plugins = new Map(before.flatMap((t) => (t.plugin ? [[t.plugin.id, t.plugin] as const] : [])));
  const given: string[] = [];
  for (const t of tracks) {
    const was = t.plugin ? plugins.get(t.plugin.id) : undefined;
    if (t.plugin && was && was.url === t.plugin.url && t.plugin.state !== undefined && stableJson(was.state) !== stableJson(t.plugin.state)) {
      restoreWamState(t.plugin.id, t.plugin.state);
      given.push(t.plugin.id);
    }
  }
  // (and Undo and Redo of the step give them back the settings they restore)
  noteStepPlugins(given);
  return true;
}

/** What put() puts, to tell whether it changes anything. */
const partsOf = (s: Pick<ProjectSnapshot, 'markers' | 'bpm' | 'tempoPoints' | 'master'>, tracks: readonly Track[], clips: ProjectSnapshot['clips']) => ({ tracks, clips, markers: s.markers ?? [], bpm: s.bpm, tempoPoints: s.tempoPoints ?? [], master: s.master });

/** The step itself: a checkpoint, then the song's parts in one change, and what the store's setters do besides. */
function put(song: ProjectSnapshot, tracks: Track[], clips: ProjectSnapshot['clips'], selectedTrackId: string | null): void {
  useTimelineStore.getState().checkpoint();
  useTimelineStore.setState({
    tracks,
    clips,
    markers: song.markers ?? [],
    bpm: song.bpm,
    tempoPoints: song.tempoPoints ?? [],
    ...(song.master ? { master: song.master } : {}),
    selectedTrackId: song.tracks.some((t) => t.id === selectedTrackId) ? selectedTrackId : (song.tracks[0]?.id ?? null),
  });
  mixFollows();
}

/** What the store's setters do besides: the master section and the tempo-synced effects in the live mix. */
function mixFollows(): void {
  const s = useTimelineStore.getState();
  liveMix.inserts.apply(s.master);
  liveMix.busFx.apply(masterFxOf(s), s.bpm);
  setLiveStripTempo(s.bpm);
}

const find = (id: string): Suggestion | undefined => useSuggestions.getState().suggestions.find((s) => s.id === id);

/**
 * Accept suggestion `id`. `event` is the click or key press that asked: one a script made isn't
 * an answer. Returns null when accepted, '' when the press is ignored, else what to tell the musician. The suggestion is marked
 * accepted before the song changes, so nothing (and no agent) ever sees it out of date on the way.
 */
export function acceptSuggestion(id: string, event: { isTrusted: boolean } | null): string | null {
  if (!event?.isTrusted) return 'Accept with a click or a key press.';
  const s = find(id);
  if (!s) return 'That suggestion is gone.';
  const before = currentProject();
  const decision = acceptDecision(s, before, songContext(), Date.now());
  if (!decision.apply) {
    // (a second press too soon after the first: not a separate, deliberate press)
    if (decision.ignored) return '';
    updateSuggestion(id, decision.suggestion);
    if (!isOpen(decision.suggestion)) forgetAudition(id);
    return decision.message;
  }
  if (useAudition.getState().key === id) stopAudition();
  // (its undo step is named, so an undo or redo of exactly that step is told apart from the old values coming back)
  const step = `${id}@${Date.now()}`;
  // (its statuses on the way are told to no one: only where it settles, see settledChanges)
  useSuggestions.setState({ settling: true });
  let went: boolean | 'same' = false;
  try {
    updateSuggestion(id, { ...decision.suggestion, status: 'accepted', step });
    went = applyAsOneStep(decision.apply);
    // Nothing went in: the suggestion is as it was, and says so
    if (!went) updateSuggestion(id, { ...decision.suggestion, status: s.status, step: s.step });
    // The song is already as it suggests: accepted, with no undo step of its own to name
    else if (went === 'same') updateSuggestion(id, { ...decision.suggestion, status: 'accepted', step: undefined });
  } finally {
    useSuggestions.setState({ settling: false });
  }
  if (!went) return "This suggestion can't go into your song: nothing was changed.";
  if (went === true) tagLastStep(step);
  forgetAudition(id);
  return null;
}

/** Dismiss suggestion `id` (from a real click or key press only). */
export function dismissSuggestion(id: string, event: { isTrusted: boolean } | null): void {
  if (!event?.isTrusted) return;
  const s = find(id);
  if (!s || (!isOpen(s) && s.status !== 'out_of_date' && s.status !== 'other_song')) return;
  updateSuggestion(id, { status: 'dismissed' });
  forgetAudition(id);
}
