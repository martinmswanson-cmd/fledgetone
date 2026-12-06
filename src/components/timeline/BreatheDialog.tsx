/**
 * The Breathe dialog (Song › Breathe…): rubato written as tempo glides. Pick where phrases end
 * (every 4 or 8 measures, at the section markers, or where the music rests), how much slower, how
 * long the ease takes, and whether the tempo snaps back on the downbeat or glides back up over the
 * first beat (a V). It shows what it will do before you press Breathe; one Undo step takes it out.
 */
import React, { useMemo, useState } from 'react';
import { Wind } from 'lucide-react';
import { Modal } from './Modal';
import { showToast } from './toastStore';
import { BREATHE_DEFAULTS, useBreatheDialog } from './breatheDialogStore';
import { useSongMeter, useSongTempo, useTimelineStore } from '../../store/timelineStore';
import { breatheDetail, breathesAlready, type BreatheEnds } from '../../store/breathe';
import { breatheOptions, breatheStretch, restTrack, type BreatheChoice } from '../../store/breatheSong';
import { formatBarPosition, formatBarRange } from '../../store/timelineTypes';
import { baseBpm, secondsBetween } from '../../audio/tempoMap';

const field = 'flex flex-col gap-1 text-[11px] text-forge-muted';
const pill = (on: boolean) => `h-7 px-2.5 rounded-md border text-[11px] ${on ? 'bg-cyan-500/20 border-cyan-400/70 text-cyan-200' : 'border-forge-border hover:text-forge-text'}`;

/** The ease lengths offered, in measures. */
const EASES: ReadonlyArray<{ bars: number; label: string }> = [
  { bars: 0.5, label: '½ measure' },
  { bars: 1, label: '1 measure' },
  { bars: 1.5, label: '1½ measures' },
  { bars: 2, label: '2 measures' },
];

/** The ways phrase ends are found. */
const ENDS: ReadonlyArray<{ id: BreatheEnds; phrase?: number; label: string }> = [
  { id: 'measures', phrase: 4, label: 'Every 4 measures' },
  { id: 'measures', phrase: 8, label: 'Every 8 measures' },
  { id: 'markers', label: 'At section markers' },
  { id: 'rests', label: 'Where the music rests' },
];

/** Song › Breathe…, when it's open. */
export const BreatheDialog: React.FC = () => {
  const open = useBreatheDialog((s) => s.open);
  return open ? <BreatheForm onClose={() => useBreatheDialog.setState({ open: false })} /> : null;
};

const BreatheForm: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const clips = useTimelineStore((s) => s.clips);
  const tracks = useTimelineStore((s) => s.tracks);
  const markers = useTimelineStore((s) => s.markers);
  const loopRegion = useTimelineStore((s) => s.loopRegion);
  const selectedTrackId = useTimelineStore((s) => s.selectedTrackId);
  const tempoPoints = useTimelineStore((s) => s.tempoPoints);
  const tempo = useSongTempo();
  const meter = useSongMeter();
  const [choice, setChoice] = useState(() => useBreatheDialog.getState().choice);
  const song = useMemo(() => ({ clips, tracks, markers, loopRegion, selectedTrackId }), [clips, tracks, markers, loopRegion, selectedTrackId]);
  const { from, to } = breatheStretch(song);
  const already = breathesAlready(tempoPoints, from, to);
  const [replace, setReplace] = useState(true);
  const [error, setError] = useState('');
  const set = (patch: Partial<typeof choice>) => {
    setChoice((c) => ({ ...c, ...patch }));
    setError('');
  };
  const full: BreatheChoice = { ...choice, replace: already && replace };
  const follows = restTrack(song);

  // What it will do, worked out as the store will do it (with stand-in ids)
  const preview = (() => {
    const opts = breatheOptions(song, meter, full);
    if (typeof opts === 'string') return opts;
    let n = 0;
    const out = breatheDetail(tempoPoints, tempo, meter, opts, () => `preview-${n++}`);
    if (typeof out === 'string') return out;
    // (Against the song without this breathing: redone, the old breathing doesn't count)
    const without = out.points.filter((p) => !p.id.startsWith('preview-'));
    return { ...out, longer: secondsBetween(from, to, { bpm: baseBpm(tempo), points: out.points }) - secondsBetween(from, to, { bpm: baseBpm(tempo), points: without }) };
  })();

  const apply = () => {
    const message = useTimelineStore.getState().breatheTempo(full);
    if (message) return setError(message);
    useBreatheDialog.setState({ choice });
    showToast('The tempo now breathes into each phrase end. Undo takes it out.');
    onClose();
  };

  const where = loopRegion.enabled ? `the loop (${formatBarRange(from, to, meter)})` : `the whole song (${formatBarRange(from, to, meter)})`;

  return (
    <Modal title="Breathe" onClose={onClose}>
      <div className="flex flex-col gap-3 p-4 text-xs text-forge-muted">
        <p>
          The tempo eases back into the end of each phrase and picks up again after, as a pianist playing rubato does. It works over {where}
          {loopRegion.enabled ? '' : ': set the loop (I and O) to breathe only part of it'}.
        </p>
        <div className={field}>
          Phrases end
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Phrases end">
            {ENDS.map((e) => {
              const on = choice.ends === e.id && (e.phrase === undefined || choice.phrase === e.phrase);
              return (
                <button key={e.label} type="button" aria-pressed={on} className={pill(on)} onClick={() => set({ ends: e.id, ...(e.phrase ? { phrase: e.phrase } : {}) })}>
                  {e.label}
                </button>
              );
            })}
          </div>
          {choice.ends === 'rests' && <span>{follows ? `Follows ${follows.name} (the selected track).` : 'Follows every pitched track together: select the melody track to follow just it.'} A rest is a quarter note or more.</span>}
          {choice.ends === 'markers' && <span>Each section marker ends the phrase before it.</span>}
        </div>
        <label className={field}>
          How much slower: {Math.round(choice.amount * 100)}%
          <input type="range" min={0.02} max={0.2} step={0.01} value={choice.amount} onChange={(e) => set({ amount: Number(e.target.value) })} className="accent-cyan-500" />
        </label>
        <div className={field}>
          Ease in over
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Ease in over">
            {EASES.map((e) => (
              <button key={e.bars} type="button" aria-pressed={choice.easeBars === e.bars} className={pill(choice.easeBars === e.bars)} onClick={() => set({ easeBars: e.bars })}>
                {e.label}
              </button>
            ))}
          </div>
        </div>
        <div className={field}>
          Back to tempo
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Back to tempo">
            <button type="button" aria-pressed={choice.recover === 0} className={pill(choice.recover === 0)} onClick={() => set({ recover: 0 })} title="The tempo jumps back on the next downbeat">
              Snap back on the downbeat
            </button>
            <button type="button" aria-pressed={choice.recover > 0} className={pill(choice.recover > 0)} onClick={() => set({ recover: 1 })} title="Slowest on the downbeat, then gliding back up over the first beat: a V">
              Glide back over the first beat
            </button>
          </div>
        </div>
        <label className="flex items-center gap-2 text-xs text-forge-text">
          <input type="checkbox" className="accent-cyan-500" checked={choice.ritardando} onChange={(e) => set({ ritardando: e.target.checked })} />
          Slow down more into the last phrase (ritardando)
        </label>
        {already && (
          <label className="flex items-center gap-2 text-xs text-forge-text">
            <input type="checkbox" className="accent-cyan-500" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
            Redo breathing: replace the breathing written here before (your own tempo changes stay)
          </label>
        )}
        <p aria-live="polite" className={typeof preview === 'string' ? 'text-amber-300' : ''}>
          {typeof preview === 'string'
            ? preview
            : `Eases into ${preview.ends.length} phrase end${preview.ends.length === 1 ? '' : 's'} (at ${preview.ends.map((b) => formatBarPosition(b, meter)).join(', ')}); ${loopRegion.enabled ? 'the loop' : 'the song'} lasts ${preview.longer.toFixed(1)} s longer than without it.${
                preview.skipped.length ? ` Leaves ${preview.skipped.length} alone: your own tempo change is there.` : ''
              }`}
        </p>
        {error && <p className="text-red-400">{error}</p>}
        <div className="flex justify-between gap-2">
          <button type="button" onClick={() => setChoice(BREATHE_DEFAULTS)} className="h-8 px-3 rounded-md border border-forge-border hover:text-forge-text" title="Every 4 measures, 8% slower, over a measure, gliding back">
            Defaults
          </button>
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="h-8 px-3 rounded-md border border-forge-border hover:text-forge-text">
              Cancel
            </button>
            <button
              type="button"
              onClick={apply}
              disabled={typeof preview === 'string'}
              className="h-8 px-3 flex items-center gap-1.5 rounded-md border border-cyan-400/60 bg-cyan-500/15 text-cyan-100 font-semibold hover:bg-cyan-500/25 disabled:opacity-40"
            >
              <Wind className="w-3.5 h-3.5" /> Breathe
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
};
