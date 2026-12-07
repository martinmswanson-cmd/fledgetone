/**
 * The piano roll's second toolbar for pitched clips: chords by scale degree (click I, V, vi, IV
 * and the progression builds from the playhead, voiced smoothly), the arpeggiator (pattern,
 * octaves, speed, note length or ringing, swing, unevenness; it stays editable, so changing a
 * setting later works the notes out again from the chords: store/clipArp.ts) and the riff generator (a riff, lead line or bass line in the key
 * that follows the chords on the other tracks; New riff gives another) and the frisson tool's chills progressions
 * (chord moves for an emotional peak, over the whole clip, which takes the progression's name if
 * its own was the app's). The maths is in store/chordTools.ts and store/chills.ts; linked clips
 * follow every change (see store/patterns.ts).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Dices, Link2, Unlink } from 'lucide-react';
import { allOrNothing, songMeterOf, useTimelineStore } from '../../store/timelineStore';
import { clipMeasures } from '../../audio/tempoMap';
import type { ArpSettings, Clip, InstrumentKey, NoteEvent } from '../../store/timelineTypes';
import { uid } from '../../store/timelineTypes';
import { SCALES, type Scale } from '../../store/noteTools';
import { detectKey, keyHomeName, keyOf, MAJOR_STEPS, MINOR_STEPS, type SongKey } from '../../store/songKey';
import { chordChanges } from '../../store/smartTools';
import { arpSettingsOf, liveArp } from '../../store/clipArp';
import { ARP_STYLES, degreeChordName, degreeLabels, riff, RIFF_STYLES, stampDegree, type ArpStyle, type RiffStyle } from '../../store/chordTools';
import { INSTRUMENTS, isDrumKind, isDropKind, isFxKind, isMixKind, isRackKind, isSlicerKind } from '../../audio/instrumentCatalog';
import { patternLabelOf, patternSize } from '../../store/patterns';
import { showToast } from './toastStore';
import { CHILLS, CHILLS_VOICINGS, chillsById, chillsFill, chillsKeyName, chillsNames, voicingOf, type ChillsVoicingStyle } from '../../store/chills';

const select = 'bg-forge-bg border border-forge-border rounded px-1.5 py-0.5 text-forge-text';
const button = 'h-6 px-2 rounded border border-forge-border text-forge-text hover:border-cyan-400 hover:text-cyan-200 disabled:opacity-40';

/** The clip's key: the piano roll's scale when it has seven notes (major or minor by its third), else the song's. */
export function keyFor(scale: Scale | null, clips: readonly Clip[], tracks: Parameters<typeof detectKey>[1]): SongKey {
  const steps = scale ? (SCALES[scale.id].steps as readonly number[]) : null;
  if (scale && steps && steps.length === 7) return { ...keyOf(scale.root, steps[2] === 3 ? 'minor' : 'major'), steps, name: `${keyHomeName(scale.root, steps[2] === 3 ? 'minor' : 'major')} ${SCALES[scale.id].name.toLowerCase()}` };
  return detectKey(clips, tracks) ?? keyOf(0, 'major');
}

/**
 * The chords under `clip` on another track: of the pitched tracks with notes over its bars, the
 * one that plays the most chords (three notes or more at once), as chord changes from the clip's start.
 */
function chordsUnder(clip: Clip): Array<{ at: number; end: number; pcs: number[] }> {
  const s = useTimelineStore.getState();
  const from = clip.startBar;
  const to = clip.startBar + clip.lengthBars;
  let best: NoteEvent[] = [];
  let bestChords = 0;
  for (const t of s.tracks) {
    const k = t.instrumentKey;
    if (t.id === clip.trackId || isDrumKind(k) || isFxKind(k) || isDropKind(k) || isRackKind(k) || isSlicerKind(k) || isMixKind(k)) continue;
    const notes = s.clips
      .filter((c) => c.trackId === t.id && !c.audio && c.startBar < to && c.startBar + c.lengthBars > from)
      .flatMap((c) => c.notes.map((n) => ({ ...n, startOffset: c.startBar + n.startOffset - from })));
    const starts = new Map<number, number>();
    for (const n of notes) starts.set(Math.round(n.startOffset * 192), (starts.get(Math.round(n.startOffset * 192)) ?? 0) + 1);
    const chords = [...starts.values()].filter((v) => v >= 3).length;
    if (chords > bestChords) {
      best = notes;
      bestChords = chords;
    }
  }
  return bestChords ? chordChanges(best, clip.lengthBars) : [];
}

interface Props {
  clip: Clip;
  instrument: InstrumentKey;
  scale: Scale | null;
  /** The grid and the note length, in bars */
  gridBars: number;
  noteBars: number;
  velocity: number;
  selected: ReadonlySet<string>;
  /** A pitched clip: the chord, arpeggio and riff tools (a drum clip only shows its links) */
  pitched: boolean;
  /**
   * Write the clip's notes (one undo step), selecting `select` if given; with `name`, in the same
   * step, the clip (and those linked to it) named so where its name is one the app gave it
   * (chills.ts namedForChills)
   */
  apply: (notes: NoteEvent[], select?: string[], name?: string) => void;
  /** Select these notes (the ones an arpeggio just wrote) */
  selectNotes: (ids: string[]) => void;
}

/** The New riff button's next seed, per clip, so each press gives another and they come back the same */
const riffSeeds = new Map<string, number>();

/** The arpeggio's speeds, in bars (the GRID's is offered too before it's applied) */
const ARP_RATES: ReadonlyArray<{ bars: number; name: string }> = [
  { bars: 1 / 4, name: '1/4' },
  { bars: 1 / 8, name: '1/8' },
  { bars: 1 / 12, name: '1/8T' },
  { bars: 1 / 16, name: '1/16' },
  { bars: 1 / 24, name: '1/16T' },
  { bars: 1 / 32, name: '1/32' },
];
/** Note lengths: a share of the speed, or ringing on ('ring') */
const ARP_LENGTHS: ReadonlyArray<{ value: string; name: string }> = [
  { value: '0.3', name: 'staccato' },
  { value: '0.5', name: 'short' },
  { value: '0.8', name: 'normal' },
  { value: '1', name: 'legato' },
  { value: '2', name: 'overlap x2' },
  { value: '4', name: 'overlap x4' },
  { value: 'ring', name: 'ring' },
];
const ARP_SWINGS = [0, 0.25, 0.5, 0.75];
const ARP_HUMAN: ReadonlyArray<{ value: number; name: string }> = [
  { value: 0, name: 'exact' },
  { value: 0.5, name: 'loose' },
  { value: 1, name: 'looser' },
];
/** The ARP controls' settings before an arpeggio is applied (rateBars 0: the GRID's) */
type ArpDraft = Omit<ArpSettings, 'seed'>;

export const ChordRiffBar: React.FC<Props> = ({ clip, instrument, scale, gridBars, noteBars, velocity, selected, pitched, apply, selectNotes }) => {
  const clips = useTimelineStore((s) => s.clips);
  const tracks = useTimelineStore((s) => s.tracks);
  // (Worked out when the notes or the scale change, not on every render)
  const key = useMemo(() => keyFor(scale, clips, tracks), [scale, clips, tracks]);
  const labels = degreeLabels(key);
  const [sevenths, setSevenths] = useState(false);
  const [draft, setDraft] = useState<ArpDraft>({ style: 'up', octaves: 1, rateBars: 0, gate: 0.8 });
  // The clip's arpeggio while its notes are still the ones it wrote: the controls then change it
  const live = useMemo(() => liveArp(clip), [clip]);
  // (the draft follows every change made to it, so once it's let go the controls show what it was)
  const arp: ArpDraft = live ? arpSettingsOf(live) : draft;
  // (A bass instrument starts on bass lines)
  const [chills, setChills] = useState<string>(CHILLS[0].id);
  // Plain or rich chords: the progression's own until another is picked
  const [chillsVoicing, setChillsVoicing] = useState<ChillsVoicingStyle | null>(null);
  const [riffStyle, setRiffStyle] = useState<RiffStyle>(INSTRUMENTS[instrument].range[1] <= 64 ? 'bass' : 'pluck');
  // The last chord stamped (for smooth voicing), per clip
  const last = useRef<{ clipId: string; voiced: number[] } | null>(null);
  useEffect(() => {
    if (last.current?.clipId !== clip.id) last.current = null;
  }, [clip.id]);
  const [lo, hi] = INSTRUMENTS[instrument].range;
  const center = Math.max(lo + 7, Math.min(hi - 7, 62));
  const notes = () => useTimelineStore.getState().clips.find((c) => c.id === clip.id)?.notes ?? [];
  const links = patternSize(clips, clip.pattern);
  const linkLabel = patternLabelOf(clips, clip.pattern);

  /** A chord of the key at the playhead (in the clip) or the clip's start; then the playhead moves on by its length. */
  const stamp = (degree: number) => {
    // (Read now, not subscribed to: the playhead moves every frame while the song plays)
    const playhead = useTimelineStore.getState().playheadPosition;
    const inClip = playhead >= clip.startBar - 1e-6 && playhead < clip.startBar + clip.lengthBars - 1e-6;
    // (On the grid line at or before it, within the clip: one rounded up to the clip's end wouldn't play)
    const at = inClip ? Math.min(Math.round((playhead - clip.startBar) / gridBars), Math.ceil(clip.lengthBars / gridBars - 1 - 1e-9)) * gridBars : 0;
    const length = Math.max(gridBars, Math.min(noteBars, clip.lengthBars - at));
    const { notes: added, voiced } = stampDegree(key, degree, { seventh: sevenths, at, lengthBars: length, prev: last.current?.clipId === clip.id ? last.current.voiced : null, center, velocity }, () => uid('note'));
    last.current = { clipId: clip.id, voiced };
    apply([...notes(), ...added]);
    const next = clip.startBar + at + length;
    if (next < clip.startBar + clip.lengthBars - 1e-6) useTimelineStore.getState().seek(next);
  };

  /** One ARP control changed: a live arpeggio is worked out again at once (one undo step). */
  const setArp = (patch: Partial<ArpDraft>) => {
    const next: ArpDraft = { ...arp, ...patch };
    if (!next.ring) delete next.ring;
    if (!next.swing) delete next.swing;
    if (!next.human) delete next.human;
    setDraft(next);
    if (live) allOrNothing(() => useTimelineStore.getState().updateArp(clip.id, { ...next, seed: live.seed }));
  };

  /** Arpeggiate the selected chords, or every chord: the settings stay with the clip. */
  const arpeggiate = () => {
    const all = notes();
    const only = selected.size ? all.filter((n) => selected.has(n.id)).map((n) => n.id) : undefined;
    const before = new Set(all.map((n) => n.id));
    const made = allOrNothing(() => useTimelineStore.getState().applyArp(clip.id, { ...arp, rateBars: arp.rateBars || gridBars, seed: all.length + 1 }, only));
    if (!made.done) return;
    if (!made.value) {
      showToast('No chords to arpeggiate: notes that start together make a chord.');
      return;
    }
    if (only) selectNotes(notes().filter((n) => !before.has(n.id)).map((n) => n.id));
  };

  /** Let the arpeggio go: its notes stay, the controls no longer change them. */
  const letGo = () => {
    if (live) {
      const { seed: _seed, ...shown } = arpSettingsOf(live);
      setDraft(shown);
    }
    allOrNothing(() => useTimelineStore.getState().releaseArp(clip.id));
  };

  const newRiff = () => {
    const seed = riffSeeds.get(clip.id) ?? 1;
    riffSeeds.set(clip.id, seed + 1);
    const chords = chordsUnder(clip);
    // A riff bar is a measure of the song's (three beats in 3/4)
    const measures = clipMeasures(clip.startBar, clip.lengthBars, songMeterOf(useTimelineStore.getState()));
    const out = riff(key, { style: riffStyle, lengthBars: clip.lengthBars, seed, chords, range: [lo, hi], measures }, () => uid('note'));
    if (!out.length) {
      showToast("This instrument's range has no room for a riff in the key.");
      return;
    }
    apply(out.map((n) => ({ ...n, velocity: Math.min(1, n.velocity * (velocity / 0.8)) })));
    showToast(`Riff ${seed} in ${key.name}${chords.length ? ', over the chords on the other tracks' : ''}. New riff again for another; Undo for the last.`);
  };

  /** A chills progression over the whole clip, in place of its notes (one undo step). */
  const writeChills = () => {
    const prog = chillsById(chills) ?? CHILLS[0];
    const voicing = voicingOf(prog, chillsVoicing);
    const out = chillsFill(key, prog, clip.startBar, clip.startBar + clip.lengthBars, songMeterOf(useTimelineStore.getState()), () => uid('note'), { range: [lo, hi], velocity, voicing });
    if (!out.length) return;
    // (named after the progression, as the Frisson tool dialog names its clip, unless the name was typed)
    apply(out, undefined, prog.name);
    // They're written in major or minor (their surprises are against those): a clip in another
    // seven-note scale is told which, as its own notes aren't all followed
    const plainKey = chillsKeyName(key);
    const plain = (key.mode === 'minor' ? MINOR_STEPS : MAJOR_STEPS) as readonly number[];
    const other = key.steps.length !== 7 || key.steps.some((st, i) => st !== plain[i]);
    showToast(`${prog.name} in ${plainKey}: ${chillsNames(key, prog, voicing, [lo, hi]).join(' – ')}.${other ? ` These are written for major and minor keys, so with this clip's ${key.name} scale some of their notes fall outside it.` : ''} Undo for the last.`);
  };

  if (!pitched && links < 2) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-1.5 border-b border-forge-border text-xs font-mono text-forge-muted">
      {links > 1 && (
        <span className="flex items-center gap-1.5 text-cyan-200" title="Linked clips play the same notes: this edit changes all of them">
          <Link2 className="w-3.5 h-3.5" />
          {linkLabel}: {links} linked clips
          <button type="button" className={button} onClick={() => useTimelineStore.getState().makeClipsUnique([clip.id])} title="Make this clip its own: it keeps its notes, and edits stop reaching the others">
            <Unlink className="w-3 h-3 inline mr-1" />
            Make unique
          </button>
        </span>
      )}
      {pitched && (
      <>
      <span data-search="chords by degree progression roman" className="flex items-center gap-1" title={`Chords of ${key.name} (the SCALE, else the song's key). Click one to add it at the playhead, the note length long; the playhead moves on, so clicking I V vi IV builds a progression.`}>
        IN {key.name.toUpperCase()}
        {labels.map((l, d) => (
          <button key={l} type="button" className={`${button} min-w-[2.2rem]`} onClick={() => stamp(d)} title={degreeChordName(key, d, sevenths)}>
            {l}
            {sevenths ? '7' : ''}
          </button>
        ))}
        <label className="flex items-center gap-1 ml-1 cursor-pointer" title="Four-note 7th chords instead of triads">
          <input type="checkbox" checked={sevenths} onChange={(e) => setSevenths(e.target.checked)} className="accent-cyan-500" />
          7THS
        </label>
      </span>
      <span data-search="arpeggiator arp arpeggio harp ring swing" className="flex items-center gap-1.5" title={live ? 'This arpeggio stays editable: change any setting and its notes are worked out again from its chords. Edit a note and the notes are yours to change (Undo brings the arpeggio back).' : selected.size ? 'Arpeggiate the selected chords' : 'Arpeggiate every chord in the clip (select some to change only those)'}>
        {live ? <span className="text-cyan-200" title="This arpeggio stays editable: change any setting and its notes are worked out again from its chords. Edit a note and the notes are yours to change (Undo brings the arpeggio back).">ARP ●</span> : 'ARP'}
        <select className={select} value={arp.style} onChange={(e) => setArp({ style: e.target.value as ArpStyle })} aria-label="Arpeggio pattern">
          {ARP_STYLES.map((a) => (
            <option key={a.id} value={a.id}>{a.name}</option>
          ))}
        </select>
        <select className={select} value={arp.octaves} onChange={(e) => setArp({ octaves: Number(e.target.value) })} aria-label="Octaves">
          {[1, 2, 3].map((o) => (
            <option key={o} value={o}>{o} oct</option>
          ))}
        </select>
        <select className={select} value={arp.rateBars} onChange={(e) => setArp({ rateBars: Number(e.target.value) })} aria-label="Speed">
          {!live && <option value={0}>grid</option>}
          {live && !ARP_RATES.some((r) => Math.abs(r.bars - arp.rateBars) < 1e-9) && <option value={arp.rateBars}>{`1/${Math.round(1 / arp.rateBars)}`}</option>}
          {ARP_RATES.map((r) => (
            <option key={r.name} value={r.bars}>{r.name}</option>
          ))}
        </select>
        <select className={select} value={arp.ring ? 'ring' : (ARP_LENGTHS.find((l) => Math.abs(Number(l.value) - arp.gate) < 1e-9)?.value ?? '0.8')} onChange={(e) => setArp(e.target.value === 'ring' ? { ring: true } : { ring: undefined, gate: Number(e.target.value) })} aria-label="Note length" title="How long each note lasts: staccato to legato, overlapping the next ones, or ringing on until its note comes round again (a harp's way), the roll swelling to its top">
          {ARP_LENGTHS.map((l) => (
            <option key={l.value} value={l.value}>{l.name}</option>
          ))}
        </select>
        <select className={select} value={arp.swing ?? 0} onChange={(e) => setArp({ swing: Number(e.target.value) })} aria-label="Swing" title="Swing: the second note of each pair plays late (50% is a triplet shuffle)">
          {ARP_SWINGS.map((v) => (
            <option key={v} value={v}>{v ? `swing ${Math.round(v * 100)}%` : 'straight'}</option>
          ))}
        </select>
        <select className={select} value={arp.human ?? 0} onChange={(e) => setArp({ human: Number(e.target.value) })} aria-label="Timing" title="Exact, or played a little unevenly: notes a hair late and a little louder or softer, the same every time">
          {ARP_HUMAN.map((h) => (
            <option key={h.value} value={h.value}>{h.name}</option>
          ))}
        </select>
        {live ? (
          <button type="button" className={button} onClick={letGo} title="Keep these notes as they are: the ARP settings stop changing them">
            Let go
          </button>
        ) : (
          <button type="button" className={button} onClick={arpeggiate}>
            Apply
          </button>
        )}
      </span>
      <span data-search="frisson chills progression peak shiver" className="flex items-center gap-1.5" title="The frisson tool (frisson is the shiver you get from music): chord moves that give listeners that shiver at an emotional peak, held over the whole clip (in place of its notes), voiced for synths and pads. Written in major or minor: the SCALE's root and whether its third is major or minor.">
        FRISSON
        <select className={select} value={chills} onChange={(e) => {
            setChills(e.target.value);
            setChillsVoicing(null);
          }} aria-label="Frisson progression">
          {CHILLS.map((p) => (
            <option key={p.id} value={p.id} title={p.detail}>{p.name}</option>
          ))}
        </select>
        <select className={select} value={voicingOf(chillsById(chills) ?? CHILLS[0], chillsVoicing)} onChange={(e) => setChillsVoicing(e.target.value as ChillsVoicingStyle)} aria-label="Plain or rich chords" title={CHILLS_VOICINGS.map((v) => `${v.name}: ${v.detail}`).join(' ')}>
          {CHILLS_VOICINGS.map((v) => (
            <option key={v.id} value={v.id} title={v.detail}>{v.id === 'plain' ? 'plain' : 'rich'}</option>
          ))}
        </select>
        <button type="button" className={button} onClick={writeChills}>
          Write
        </button>
      </span>
      <span data-search="riff generator melody hook bassline" className="flex items-center gap-1.5" title="A new riff in the key over the whole clip (replacing its notes), following the chords on your other tracks">
        RIFF
        <select className={select} value={riffStyle} onChange={(e) => setRiffStyle(e.target.value as RiffStyle)} aria-label="Riff style">
          {RIFF_STYLES.map((r) => (
            <option key={r.id} value={r.id} title={r.detail}>{r.name}</option>
          ))}
        </select>
        <button type="button" className={button} onClick={newRiff}>
          <Dices className="w-3 h-3 inline mr-1" />
          New riff
        </button>
      </span>
      </>
      )}
    </div>
  );
};
