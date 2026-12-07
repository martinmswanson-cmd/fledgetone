/**
 * The Glissando dialog: a quick sweep of notes written into a clip, as a hand runs over a harp's
 * strings, a piano's keys or a row of bells. Between the two selected notes, or from the lowest one
 * to a chosen top note (up, down, up and back); through the key's notes, the chord's or the white
 * keys; at so many notes a second or filling a length. Opened from the piano roll's TOOLS, a clip's
 * right-click menu and the search. The maths is in glissando.ts, the writing in glissandoActions.ts.
 */
import React, { useMemo, useState } from 'react';
import { Waves } from 'lucide-react';
import { Modal } from './Modal';
import { useTimelineStore } from '../../store/timelineStore';
import { midiOf, nameOf, ROOT_NAMES, SCALES } from '../../store/noteTools';
import { keyHomeName } from '../../store/songKey';
import { defaultTop, GLISS_DEFAULTS, GLISS_RATES, sweepStart, type GlissDirection, type GlissEnds, type GlissFit, type GlissNoteSet, type GlissSettings } from '../../store/glissando';
import { glissBlocked, glissNotes, glissRange, glissScale, writeGlissando } from '../../store/glissandoActions';
import { showToast } from './toastStore';
import { useGlissandoDialog, type GlissandoTarget } from './glissandoDialogStore';

/** The choices made last, kept while the app is open (the top note is picked again from each start). */
let remembered: Omit<GlissSettings, 'top'> & { above: number } = { ...GLISS_DEFAULTS, above: 12 };

const pill = (on: boolean) => `h-7 px-2.5 rounded-md border font-mono text-[11px] ${on ? 'bg-cyan-500/20 border-cyan-400/70 text-cyan-200' : 'border-forge-border hover:text-forge-text'}`;

function Choices<T extends string | number>({ label, value, options, set }: { label: string; value: T; options: Array<[T, string]>; set: (v: T) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={label}>
      <span className="w-20 shrink-0">{label}</span>
      {options.map(([v, text]) => (
        <button key={String(v)} type="button" aria-pressed={value === v} className={pill(value === v)} onClick={() => set(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

/** A speed choice: a rate in notes a second, or a length to fill ('fill' between two notes: the time between them). */
type SpeedChoice = number | GlissFit | 'fill';

export const GlissandoDialog: React.FC = () => {
  const open = useGlissandoDialog((d) => d.open);
  return open ? <GlissandoForm key={`${open.clipId}-${open.noteIds.join(',')}`} target={open} /> : null;
};

const GlissandoForm: React.FC<{ target: GlissandoTarget }> = ({ target }) => {
  const clip = useTimelineStore((s) => s.clips.find((c) => c.id === target.clipId));
  const instrumentKey = useTimelineStore((s) => s.tracks.find((t) => t.id === clip?.trackId)?.instrumentKey);
  const blocked = instrumentKey ? glissBlocked(instrumentKey) : null;
  const notes = useMemo(() => (clip ? glissNotes(target.clipId, target.noteIds) : []), [clip, target]);
  const range = useMemo(() => glissRange(target.clipId), [target.clipId]);
  const scale = useMemo(() => glissScale(target.scale), [target.scale]);
  const pitched = notes.filter((n) => Number.isFinite(midiOf(n.note)));
  // Two notes one after the other: a sweep between them is offered (and chosen first)
  const canBetween = pitched.length >= 2 && new Set(pitched.map((n) => n.startOffset)).size > 1;
  const low = sweepStart(pitched, 'toNote');
  const lowMidi = low ? midiOf(low.note) : 60;

  const [ends, setEnds] = useState<GlissEnds>(canBetween && pitched.length === 2 ? 'between' : canBetween ? remembered.ends : 'toNote');
  const [top, setTop] = useState(() => defaultTop(lowMidi, range, remembered.above));
  const [noteSet, setNoteSet] = useState<GlissNoteSet>(remembered.noteSet);
  const [direction, setDirection] = useState<GlissDirection>(remembered.direction);
  const [speed, setSpeed] = useState<SpeedChoice>(remembered.speed.kind === 'rate' ? remembered.speed.perSecond : remembered.speed.length);
  const [loose, setLoose] = useState(remembered.loose);
  const close = () => useGlissandoDialog.setState({ open: null });

  const between = ends === 'between';
  // Between two notes there's one length to fill (the time between them); to a top note, a choice of lengths
  const speedNow: SpeedChoice = between && typeof speed === 'string' ? 'fill' : !between && speed === 'fill' ? 'bar' : speed;
  const settings: GlissSettings = {
    ends,
    top,
    noteSet,
    direction,
    speed: typeof speedNow === 'number' ? { kind: 'rate', perSecond: speedNow } : { kind: 'fit', length: speedNow === 'fill' ? 'bar' : speedNow },
    loose,
  };
  const keyName = `${scale.id === 'major' || scale.id === 'minor' ? keyHomeName(scale.root, scale.id) : ROOT_NAMES[scale.root]} ${SCALES[scale.id].name.toLowerCase()}`;
  const topChoices = useMemo(() => {
    const out: number[] = [];
    for (let m = lowMidi + 1; m <= Math.min(range[1], lowMidi + 48); m++) out.push(m);
    return out;
  }, [lowMidi, range]);

  const go = () => {
    const r = writeGlissando(target.clipId, target.noteIds, settings, target.scale);
    if (r.message) showToast(r.message);
    if (!r.done) return;
    remembered = { ...settings, ends: canBetween ? ends : remembered.ends, above: top - lowMidi };
    close();
  };

  const what = target.noteIds.length ? `${pitched.length} selected note${pitched.length === 1 ? '' : 's'}` : `the clip's ${pitched.length} note${pitched.length === 1 ? '' : 's'}`;
  return (
    <Modal title="Glissando" onClose={close}>
      <div className="flex flex-col gap-3 p-4 text-xs text-forge-muted" aria-label="Glissando">
        <p>
          A quick sweep of notes into a note, as a hand runs over a harp's strings, a piano's keys or a row of bells.{' '}
          {between ? 'It runs into the last note where it is, getting louder.' : direction === 'down' ? `It falls from the top note into ${low?.note ?? 'the lowest note'} where it is, getting louder.` : 'It lands on the beat, a little louder.'}
        </p>
        {blocked ? (
          <p className="text-amber-300">{blocked}</p>
        ) : !clip || !pitched.length ? (
          <p className="text-amber-300">Select a note to sweep from first.</p>
        ) : (
          <>
            <p>
              From {what}
              {target.noteIds.length ? '' : ' (select notes in the piano roll to choose)'}.
            </p>
            <Choices<GlissEnds>
              label="Sweep"
              value={ends}
              set={setEnds}
              options={[...(canBetween ? [['between', 'Between the first and last note'] as [GlissEnds, string]] : []), ['toNote', `From ${low?.note} to a top note`]]}
            />
            {!between && (
              <>
                <label className="flex items-center gap-1.5">
                  <span className="w-20 shrink-0">Top note</span>
                  <select aria-label="Top note" value={top} onChange={(e) => setTop(Number(e.target.value))} className="h-7 px-1.5 rounded-md border border-forge-border bg-forge-bg text-forge-text font-mono text-[11px]">
                    {topChoices.map((m) => (
                      <option key={m} value={m}>
                        {nameOf(m)}
                        {(m - lowMidi) % 12 === 0 ? ` (${(m - lowMidi) / 12} octave${m - lowMidi === 12 ? '' : 's'} up)` : ''}
                      </option>
                    ))}
                  </select>
                </label>
                <Choices<GlissDirection>
                  label="Direction"
                  value={direction}
                  set={setDirection}
                  options={[
                    ['up', 'Up'],
                    ['down', 'Down'],
                    ['upDown', 'Up and back'],
                  ]}
                />
              </>
            )}
            <Choices<GlissNoteSet>
              label="Notes"
              value={noteSet}
              set={setNoteSet}
              options={[
                ['scale', `The key (${keyName})`],
                ['chord', "The chord's notes"],
                ['white', 'White keys'],
              ]}
            />
            <Choices<SpeedChoice>
              label="Speed"
              value={speedNow}
              set={setSpeed}
              options={[
                ...GLISS_RATES.map((r) => [r, `${r}/s`] as [SpeedChoice, string]),
                ...(between
                  ? [['fill', 'Fill the gap'] as [SpeedChoice, string]]
                  : ([
                      ['beat', 'A beat'],
                      ['twoBeats', 'Two beats'],
                      ['bar', 'A bar'],
                      ['twoBars', 'Two bars'],
                    ] as Array<[SpeedChoice, string]>)),
              ]}
            />
            <p>Notes a second sound as fast at any tempo; a length spreads the notes to fill it.</p>
            <label className="flex items-center gap-1.5">
              <span className="w-20 shrink-0">Loose</span>
              <input type="range" min={0} max={1} step={0.05} value={loose} onChange={(e) => setLoose(Number(e.target.value))} aria-label="Loose timing" className="flex-1 accent-cyan-500" />
              <span className="w-16 text-right font-mono">{loose === 0 ? 'exact' : `${Math.round(loose * 100)}%`}</span>
            </label>
          </>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={close} className="h-8 px-3 rounded-md border border-forge-border hover:text-forge-text">
            Cancel
          </button>
          <button
            type="button"
            onClick={go}
            disabled={!!blocked || !clip || !pitched.length || (!between && !topChoices.length)}
            className="h-8 px-3 flex items-center gap-1.5 rounded-md border border-cyan-400/60 bg-cyan-500/15 text-cyan-100 font-semibold hover:bg-cyan-500/25 disabled:opacity-40"
          >
            <Waves className="w-3.5 h-3.5" />
            Write the sweep
          </button>
        </div>
      </div>
    </Modal>
  );
};
