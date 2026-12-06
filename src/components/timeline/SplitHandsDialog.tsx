/**
 * The Split hands dialog: a piano or keys clip's left hand onto a new track under it, with the
 * same sound, at a split note or by following the hands, with how many notes go to each hand shown
 * before it's done (see splitHands.ts and splitHandsActions.ts).
 */
import React, { useMemo, useState } from 'react';
import { Hand } from 'lucide-react';
import { Modal } from './Modal';
import { useTimelineStore } from '../../store/timelineStore';
import { splitHandsBlocked, splitHandsListeners, splitHandsToTrack } from '../../store/splitHandsActions';
import { captureWamStates } from '../../audio/wamHost';
import { splitHands, suggestSplitPoint, type SplitMode } from '../../store/splitHands';
import { nameOf } from '../../store/noteTools';
import { showToast } from './toastStore';
import { useSplitHandsDialog } from './splitHandsDialogStore';

/** The split notes offered: C2 to C6. */
const SPLIT_NOTES = Array.from({ length: 49 }, (_, i) => 36 + i);

const MODES: ReadonlyArray<{ id: SplitMode; label: string; hint: string }> = [
  { id: 'hands', label: 'Follow the hands', hint: 'Each hand stays within its reach, so a melody that dips low stays in the right hand.' },
  { id: 'at', label: 'At a split note', hint: 'Every note below it goes to the left hand.' },
];

const notesWord = (n: number) => `${n} note${n === 1 ? '' : 's'}`;

/** The dialog, while it's open on a clip. */
export const SplitHandsDialog: React.FC = () => {
  const clipId = useSplitHandsDialog((s) => s.clipId);
  return clipId ? <SplitHandsForm key={clipId} clipId={clipId} onClose={() => useSplitHandsDialog.setState({ clipId: null })} /> : null;
};

const SplitHandsForm: React.FC<{ clipId: string; onClose: () => void }> = ({ clipId, onClose }) => {
  const clip = useTimelineStore((s) => s.clips.find((c) => c.id === clipId));
  const track = useTimelineStore((s) => s.tracks.find((t) => t.id === clip?.trackId));
  const notes = clip?.notes;
  const suggested = useMemo(() => (notes ? suggestSplitPoint(notes) : 60), [notes]);
  const [mode, setMode] = useState<SplitMode>('hands');
  const [at, setAt] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const splitAt = at ?? suggested;
  const hands = useMemo(() => (notes ? splitHands(notes, mode, splitAt) : null), [notes, mode, splitAt]);
  if (!clip || !track || !hands) return null;
  const blocked = splitHandsBlocked(clipId);
  const listeners = splitHandsListeners(clipId);

  const apply = async () => {
    // A plugin's knobs are read now (at most a second), so both hands play what was just turned
    if (track.plugin || track.pluginFx?.length) {
      setBusy(true);
      await captureWamStates();
      setBusy(false);
    }
    const made = splitHandsToTrack(clipId, mode, splitAt);
    // (false: past the caps, already said)
    if (made === false) return;
    if (typeof made === 'string') return setError(made);
    showToast(`Left hand on a new track: ${notesWord(made.left)}, right hand ${notesWord(made.right)}`);
    onClose();
  };

  return (
    <Modal title="Split hands" onClose={onClose}>
      <p>
        The right hand stays on "{track.name}". The left hand moves to a new track under it with the same sound, so each hand can have its own level,
        Human, EQ and reverb.
      </p>
      {blocked ? (
        <p className="text-red-400">{blocked}</p>
      ) : (
        <>
          <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="How to split">
            {MODES.map((m) => (
              <label key={m.id} className="flex items-start gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="split-hands-mode"
                  className="mt-0.5"
                  checked={mode === m.id}
                  onChange={() => {
                    setMode(m.id);
                    setError('');
                  }}
                />
                <span>
                  <span className="text-forge-text">{m.label}</span>
                  <span className="block text-[11px]">{m.hint}</span>
                </span>
              </label>
            ))}
          </div>
          {mode === 'at' && (
            <label className="flex items-center gap-2">
              Split at
              <select
                className="bg-forge-bg border border-forge-border rounded px-2 py-1 text-xs text-forge-text font-mono"
                value={splitAt}
                onChange={(e) => {
                  setAt(Number(e.target.value));
                  setError('');
                }}
              >
                {SPLIT_NOTES.map((m) => (
                  <option key={m} value={m}>
                    {nameOf(m)}
                    {m === suggested ? ' (suggested)' : ''}
                  </option>
                ))}
              </select>
              <span className="text-[11px]">and up: right hand</span>
            </label>
          )}
          <p aria-live="polite">
            Left hand: <span className="font-mono text-forge-text">{notesWord(hands.left.length)}</span> · Right hand:{' '}
            <span className="font-mono text-forge-text">{notesWord(hands.right.length)}</span>
          </p>
        </>
      )}
      {!blocked && listeners.length > 0 && (
        <p className="text-[11px]">
          {listeners.join(', ')} {listeners.length === 1 ? 'listens' : 'listen'} to this track (a Pump or a plugin's sidechain): after the split, only to the right hand.
        </p>
      )}
      {error && <p className="text-red-400">{error}</p>}
      <p className="text-[11px]">One undo puts it back as it was.</p>
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className="h-8 px-3 rounded-md border border-forge-border hover:text-forge-text">
          Cancel
        </button>
        <button
          type="button"
          onClick={() => void apply()}
          disabled={busy || !!blocked || !hands.left.length || !hands.right.length}
          className="h-8 px-3 flex items-center gap-1.5 rounded-md border border-cyan-400/60 bg-cyan-500/15 text-cyan-100 font-semibold hover:bg-cyan-500/25 disabled:opacity-40"
        >
          <Hand className="w-3.5 h-3.5" /> Split hands
        </button>
      </div>
    </Modal>
  );
};
