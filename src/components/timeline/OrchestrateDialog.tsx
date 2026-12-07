/**
 * The Orchestrate dialog: a piano or keys clip spread across orchestral sections on new tracks under
 * it, in a folder: which sections, whether the rhythm is kept, swells and muting the piano, with the
 * sections and how many notes each plays shown before it's done (see orchestrate.ts and
 * orchestrateActions.ts).
 */
import React, { useMemo, useState } from 'react';
import { Music4 } from 'lucide-react';
import { Modal } from './Modal';
import { useTimelineStore } from '../../store/timelineStore';
import { orchestrateBlocked, orchestrateClip, previewOrchestra } from '../../store/orchestrateActions';
import { ENSEMBLES, type Ensemble } from '../../store/orchestrate';
import { showToast } from './toastStore';
import { useOrchestrateDialog } from './orchestrateDialogStore';

const notesWord = (n: number) => `${n} note${n === 1 ? '' : 's'}`;

/** The dialog, while it's open on a clip. */
export const OrchestrateDialog: React.FC = () => {
  const clipId = useOrchestrateDialog((s) => s.clipId);
  return clipId ? <OrchestrateForm key={clipId} clipId={clipId} onClose={() => useOrchestrateDialog.setState({ clipId: null })} /> : null;
};

const OrchestrateForm: React.FC<{ clipId: string; onClose: () => void }> = ({ clipId, onClose }) => {
  const clip = useTimelineStore((s) => s.clips.find((c) => c.id === clipId));
  const track = useTimelineStore((s) => s.tracks.find((t) => t.id === clip?.trackId));
  const [ensemble, setEnsemble] = useState<Ensemble>('strings');
  const [keepRhythm, setKeepRhythm] = useState(false);
  const [swell, setSwell] = useState(true);
  const [mutePiano, setMutePiano] = useState(false);
  const [error, setError] = useState('');
  // (`clip` is in the list: the counts follow the clip if it changes while the dialog is open)
  const parts = useMemo(() => (clip ? previewOrchestra(clip.id, { ensemble, keepRhythm }) : null), [clip, ensemble, keepRhythm]);
  if (!clip || !track) return null;
  const blocked = orchestrateBlocked(clipId);

  const apply = () => {
    const made = orchestrateClip(clipId, { ensemble, keepRhythm, swell, mutePiano });
    // (false: past the caps, already said)
    if (made === false) return;
    if (typeof made === 'string') return setError(made);
    showToast(`${made.trackIds.length} sections on new tracks under "${track.name}"`);
    onClose();
  };

  const check = (label: string, hint: string, on: boolean, set: (on: boolean) => void) => (
    <label className="flex items-start gap-2 cursor-pointer">
      <input type="checkbox" className="mt-0.5" checked={on} onChange={(e) => set(e.target.checked)} />
      <span>
        <span className="text-forge-text">{label}</span>
        <span className="block text-[11px]">{hint}</span>
      </span>
    </label>
  );

  return (
    <Modal title="Orchestrate" onClose={onClose}>
      <p>
        The notes of "{clip.name}" are shared out into a bass line and three voices over it, each played by a section on a new track under "{track.name}", in a
        folder. The piano's clip stays as it is.
      </p>
      {blocked ? (
        <p className="text-red-400">{blocked}</p>
      ) : (
        <>
          <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="Sections">
            {ENSEMBLES.map((e) => (
              <label key={e.id} className="flex items-start gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="orchestrate-ensemble"
                  className="mt-0.5"
                  checked={ensemble === e.id}
                  onChange={() => {
                    setEnsemble(e.id);
                    setError('');
                  }}
                />
                <span>
                  <span className="text-forge-text">{e.label}</span>
                  <span className="block text-[11px]">{e.hint}</span>
                </span>
              </label>
            ))}
          </div>
          <div className="flex flex-col gap-1.5">
            {check('Keep the rhythm', 'Play every note as the piano does. Off: repeated chords become held notes, as strings play them.', keepRhythm, setKeepRhythm)}
            {check('Swell into phrases', 'Each phrase grows and fades on the mod wheel.', swell, setSwell)}
            {check('Mute the piano', 'Only the orchestra plays (unmute the piano to hear both).', mutePiano, setMutePiano)}
          </div>
          {parts && (
            <p aria-live="polite" className="text-[11px]">
              {parts.map((p, i) => (
                <React.Fragment key={p.name}>
                  {i > 0 && ' · '}
                  {p.name}: <span className="font-mono text-forge-text">{notesWord(p.notes.length)}</span>
                </React.Fragment>
              ))}
            </p>
          )}
        </>
      )}
      {error && <p className="text-red-400">{error}</p>}
      <p className="text-[11px]">One undo puts it back as it was.</p>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="h-8 px-3 rounded-md border border-forge-border hover:text-forge-text">
          Cancel
        </button>
        <button
          type="button"
          onClick={apply}
          disabled={!!blocked || !parts?.length}
          className="h-8 px-3 flex items-center gap-1.5 rounded-md border border-cyan-400/60 bg-cyan-500/15 text-cyan-100 font-semibold hover:bg-cyan-500/25 disabled:opacity-40"
        >
          <Music4 className="w-3.5 h-3.5" /> Orchestrate
        </button>
      </div>
    </Modal>
  );
};
