/**
 * The piano roll: the note editor for one note clip, docked under the timeline. Adding, moving,
 * resizing and deleting notes, velocity, scales and chord stamps, the composing tools
 * (noteTools.ts), drum and Slicer rows, the expression lane and the notation view switch, and how
 * often the selected notes play (chance and step conditions: noteChance.ts).
 * Positions are worked out in 96ths of a bar so notes never drift.
 */
import { SWELL_SHAPES, swellLane, type SwellShape } from '../../store/swell';
import { scoop, springBounce, stutterBuild, tritoneSlide } from '../../store/mathPatterns';
import { shapeDynamics } from '../../store/phraseDynamics';
import { retrograde, sameNotes } from '../../store/noteTools';
import { ExpressionLane, EXPRESSION_LANE_H } from './ExpressionLane';
import { StepLanes } from './StepLanes';
import { stepLanesHeight } from './stepTargets';
import { bendSupport, diveNotes, withSlide, slideOf, MAX_SLIDE } from '../../store/slides';
import { chordGlideSupport, clipGlidePairs } from '../../store/chordGlide';
import { ChordGlidePicker } from './ChordGlidePicker';
import { noteValueAt, withNoteLength } from '../../store/noteExpression';
import { NotationView } from './NotationView';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as Tone from 'tone';
import { Dices, Keyboard, Piano, X, ZoomIn, ZoomOut } from 'lucide-react';
import { NOTE_CHANCES, chanceIdOf, chanceMark, isConditional, withChance } from '../../store/noteChance';
import { rollClipDrums } from '../../store/smartActions';
import { initAudio, rawAudioState } from '../../audio/engine';
import { noteNameOn, onLiveNote } from '../../audio/liveInput';
import { setNoteEditActions, usePianoPanel, type NoteEditActions } from '../../store/pianoPanel';
import { useMidiStore } from '../../store/midiStore';
import { showToast } from './toastStore';
import { TOTAL_BARS } from '../../store/timelineTypes';
import { DRUM_NOTES } from '../../audio/scheduler';
import { previewTrackNotes } from '../../audio/liveTracks';
import { DROP_ROWS, FX_ROWS, INSTRUMENTS, isDrumKind, isDropKind, isFxKind, isRackKind, isSlicerKind } from '../../audio/instrumentCatalog';
import { padNote } from '../../store/sampleKits';
import { RACK_PADS } from '../../store/timelineTypes';
import type { DrumRack } from '../../store/timelineTypes';
import { useLivePlayhead } from '../../store/playheadClock';
import { allOrNothing, editStep, songMeterOf, songTempo, useSongMeter, useTimelineStore } from '../../store/timelineStore';
import { addMeasures, gridFitsMeasures, isPlainMeter, measureAt, meterGridLine, meterGridLines, spanMeterLines, tempoAt } from '../../audio/tempoMap';
import type { Clip, ClipGroove, InstrumentKey, NoteEvent, SlicerSettings } from '../../store/timelineTypes';
import { barsToDuration, durationToBars, SLICE_KEY_BASE, uid } from '../../store/timelineTypes';
import { namedForChills } from '../../store/chills';
import { nameAfterChills } from '../../store/chillsActions';
import { arpeggiate, chordNotes, CHORDS, fitToScale, humanize, inScale, legato, midiOf, nameOf, quantize, ratchet, roll, ROOT_NAMES, SCALES, strum, transpose } from '../../store/noteTools';
import type { ChordId, Scale, ScaleId } from '../../store/noteTools';
import { DEFAULT_WOBBLE, WOBBLE_RATES, type WobbleRate } from '../../store/timelineTypes';
import { shouldIgnoreShortcut } from '../keyboard';
import { UndoableRange } from '../UndoableRange';
import { useFieldUndo } from '../sliderUndo';
import { AudioClipEditor } from './AudioClipEditor';
import { RollPainter } from './RollPainter';
import { GrooveFeelPicker } from './GrooveFeelPicker';
import { DrumGroovePanel } from './DrumGroovePanel';
import { ChordRiffBar } from './ChordRiffBar';
import { penBars, penLengths, rememberPen } from '../../store/penLength';
import { duplicateAt, heldNotes, holdNotes, liveSelection, noteClip, placeNotes, type NoteClip } from '../../store/noteClipboard';
import { ActionSelect } from '../actionSelect';
import { openGlissando } from './glissandoDialogStore';
import { maxOf, minOf } from '../../support/minMax';

const KEY_W = 72;
const RULER_H = 20;
const EDGE_PX = 6;

interface Row {
  note: string;
  label: string;
  black: boolean;
  /** MIDI number, or -1 for drum rows */
  midi: number;
}

const DRUM_ROWS: Row[] = [
  { note: DRUM_NOTES.crash, label: 'Crash', black: true, midi: -1 },
  { note: DRUM_NOTES.ride, label: 'Ride', black: false, midi: -1 },
  { note: DRUM_NOTES.cowbell, label: 'Cowbell', black: true, midi: -1 },
  { note: DRUM_NOTES.tomHigh, label: 'Tom High', black: false, midi: -1 },
  { note: DRUM_NOTES.tomMid, label: 'Tom Mid', black: true, midi: -1 },
  { note: DRUM_NOTES.tomLow, label: 'Tom Low', black: false, midi: -1 },
  { note: DRUM_NOTES.openHat, label: 'Open Hat', black: true, midi: -1 },
  { note: DRUM_NOTES.closedHat, label: 'Closed Hat', black: false, midi: -1 },
  { note: DRUM_NOTES.clap, label: 'Clap', black: true, midi: -1 },
  { note: DRUM_NOTES.snare, label: 'Snare', black: false, midi: -1 },
  { note: DRUM_NOTES.kick, label: 'Kick', black: true, midi: -1 },
];

const FX_ROW_LIST: Row[] = FX_ROWS.map((r, i) => ({ ...r, black: i % 2 === 1, midi: -1 }));
/** The Drop pad's effects, Stutter at the top */
const DROP_ROW_LIST: Row[] = DROP_ROWS.map((r, i) => ({ note: r.note, label: r.label, black: i % 2 === 1, midi: -1 }));


const toMidi = (note: string) => Tone.Frequency(note).toMidi();
const isBlack = (midi: number) => [1, 3, 6, 8, 10].includes(midi % 12);

/** Rows a semitone apart from `hi` down to `lo`, labelled by note name (or as `label` says). */
function keyRows(lo: number, hi: number, label: (midi: number, note: string) => string = (_, note) => note): Row[] {
  const rows: Row[] = [];
  for (let m = hi; m >= lo; m--) {
    const note = Tone.Frequency(m, 'midi').toNote();
    rows.push({ note, label: label(m, note), black: isBlack(m), midi: m });
  }
  return rows;
}

/** The lowest and highest MIDI numbers in `notes`, widening [lo, hi]. */
function widenTo(notes: NoteEvent[], lo: number, hi: number): [number, number] {
  for (const n of notes) {
    const m = toMidi(n.note);
    lo = Math.min(lo, m);
    hi = Math.max(hi, m);
  }
  return [lo, hi];
}

/** Rows Slice N… use, in pitch mode a keyboard around the focused slice's own key. */
function slicerRows(slicer: SlicerSettings | undefined, notes: NoteEvent[]): Row[] {
  const count = Math.max(1, slicer?.slices.length ?? 0);
  if (slicer?.pitch) {
    const focus = Math.min(slicer.focus, count - 1);
    const own = SLICE_KEY_BASE + focus;
    const [lo, hi] = widenTo(notes, own - 12, own + 24);
    return keyRows(lo, hi, (m, note) => (m === own ? `Slice ${focus + 1} (${note})` : note));
  }
  // One row per slice, the keys above C3 (8 to draw into before a sound is loaded)
  const [, hi] = widenTo(notes, SLICE_KEY_BASE, SLICE_KEY_BASE + (slicer ? count : 8) - 1);
  return keyRows(SLICE_KEY_BASE, hi, (m) => `Slice ${m - SLICE_KEY_BASE + 1}`).map((r, i) => ({ ...r, black: i % 2 === 1 }));
}

/** A Drum Rack's rows: one per pad, named as its pads are, pad 1 at the bottom. */
function rackRows(rack: DrumRack | undefined): Row[] {
  // Pad 1 at the top, where the pads loaded first are
  return Array.from({ length: RACK_PADS }, (_, i) => {
    const pad = rack?.pads[i];
    return { note: padNote(i), label: `${pad?.name ?? `Pad ${i + 1}`}${pad?.soundId ? '' : ' (empty)'}`, black: i % 2 === 1, midi: -1 };
  });
}

/** A kit's rows, named as the kit names what it plays on them (a percussion kit's congas on the kick and snare rows) */
function drumRowsOf(instrument: InstrumentKey): Row[] {
  const names = INSTRUMENTS[instrument].rowLabels;
  return names ? DRUM_ROWS.map((r) => (names[r.note] ? { ...r, label: names[r.note] } : r)) : DRUM_ROWS;
}

function rowsFor(instrument: InstrumentKey, notes: NoteEvent[], slicer?: SlicerSettings, rack?: DrumRack): Row[] {
  if (isDrumKind(instrument)) return drumRowsOf(instrument);
  if (isRackKind(instrument)) return rackRows(rack);
  if (isFxKind(instrument)) return FX_ROW_LIST;
  if (isDropKind(instrument)) return DROP_ROW_LIST;
  if (isSlicerKind(instrument)) return slicerRows(slicer, notes);
  // Instrument's playable range, widened to fit any notes already in the clip
  const [lo, hi] = widenTo(notes, ...INSTRUMENTS[instrument].range);
  return keyRows(lo, hi);
}

function rowIndexOf(rows: Row[], note: string): number {
  if (rows[0]?.midi === -1) return rows.findIndex((r) => r.note === note);
  // Pitched rows run down one semitone at a time from rows[0]
  const index = rows[0].midi - toMidi(note);
  return index >= 0 && index < rows.length ? index : -1;
}

/**
 * Note positions and lengths are worked out in 96ths of a bar ("units"): a 1/32 is 3, a 1/16
 * triplet 4 (three in the space of two 16ths), a 1/16 6 and a 1/8 triplet 8. A unit is 8
 * Transport ticks, so a note placed on any grid lands exactly on its tick and never drifts.
 */
const UNITS_PER_BAR = 96;
/** The zoom (`stepW`) is in pixels per 16th. */
const UNITS_PER_16TH = 6;
const UNITS_PER_BEAT = 24;

const GRID_OPTIONS = [
  { label: '1/32', units: 3 },
  { label: '1/16T', units: 4 },
  { label: '1/16', units: 6 },
  { label: '1/8T', units: 8 },
  { label: '1/8', units: 12 },
  { label: '1/4', units: 24 },
];

/** New note lengths up to a half note; 1, 2 and 4 of the song's bars join them (penLengths) */
const LENGTH_OPTIONS = [
  { label: '1/32', units: 3 },
  { label: '1/16T', units: 4 },
  { label: '1/16', units: 6 },
  { label: '1/8T', units: 8 },
  { label: '1/8', units: 12 },
  { label: '1/8 dotted', units: 18 },
  { label: '1/4', units: 24 },
  { label: '1/4 dotted', units: 36 },
  { label: '1/2', units: 48 },
];

/** A note length not in the choices (one drawn or stretched to it), by 16ths, or 96ths of a bar. */
const lengthLabel = (units: number) => (units % UNITS_PER_16TH === 0 ? `${units / UNITS_PER_16TH}/16` : `${units}/96`);

/**
 * Bars as units: a whole number for anything on the 96th grid (every note the piano roll places),
 * so moving it adds whole units with no rounding error; anything else (notes moved by a trim to
 * a frame position) keeps its exact place.
 */
function unitsOf(bars: number): number {
  const units = bars * UNITS_PER_BAR;
  const whole = Math.round(units);
  return Math.abs(units - whole) < 1e-6 ? whole : units;
}

/**
 * The song's measure and beat lines across the piano roll's grid, in other time signatures than
 * 4/4 (where a repeating background draws them).
 */
const MeterGridLines = React.memo(function MeterGridLines({ lines, pxPerBar, width, height }: { lines: Array<{ at: number; beat: number }>; pxPerBar: number; width: number; height: number }) {
  let strong = '';
  let weak = '';
  for (const l of lines) {
    const d = `M${Math.floor(l.at * pxPerBar) + 0.5} 0V${height}`;
    if (l.beat === 1) strong += d;
    else weak += d;
  }
  return (
    <svg data-meter-grid="" className="absolute top-0 left-0 pointer-events-none" width={width} height={height} shapeRendering="crispEdges" aria-hidden="true">
      <path d={weak} stroke="rgba(255,255,255,0.12)" />
      <path d={strong} stroke="rgba(255,255,255,0.28)" />
    </svg>
  );
});

/**
 * Thin grid lines drawn one by one (`at`, bars from the clip start), where the grid counts from
 * each measure's start rather than evenly from bar 1 (a triplet grid in 7/8). `from`..`height` is
 * how far down they reach.
 */
const GridTicks = React.memo(function GridTicks({ at, pxPerBar, width, height, from = 0, color }: { at: number[]; pxPerBar: number; width: number; height: number; from?: number; color: string }) {
  let d = '';
  for (const a of at) d += `M${Math.floor(a * pxPerBar) + 0.5} ${from}V${height}`;
  return (
    <svg data-grid-ticks="" className="absolute top-0 left-0 pointer-events-none" width={width} height={height} shapeRendering="crispEdges" aria-hidden="true">
      <path d={d} stroke={color} />
    </svg>
  );
});

const noteUnits = (n: NoteEvent) => unitsOf(durationToBars(n.duration));

/** The width of a note's resize handle: narrower on short notes, so there's still room to grab the note itself. */
const edgeOf = (noteWidth: number) => Math.min(EDGE_PX, noteWidth / 3);

/** The scale and chord chosen last, kept while the app is open so the next clip opens with them. */
let rememberedScale: Scale | null = null;
/** Per track: a chord stamp suits the chords part, not the melody you open next */
const rememberedChords = new Map<string, ChordId>();
let rememberedGhosts = true;
let rememberedStepMode = true;
let rememberedNotation = false;

const TOOLS = [
  { id: 'quantize', label: 'Quantize to grid', drums: true },
  { id: 'quantizeEnds', label: 'Quantize starts and lengths', drums: false },
  { id: 'humanize', label: 'Humanize (timing and velocity)', drums: true },
  { id: 'strumDown', label: 'Strum chords (low to high)', drums: false },
  { id: 'strumUp', label: 'Strum chords (high to low)', drums: false },
  { id: 'arpUp', label: 'Arpeggiate up (grid speed)', drums: false },
  { id: 'arpDown', label: 'Arpeggiate down', drums: false },
  { id: 'arpUpDown', label: 'Arpeggiate up and down', drums: false },
  { id: 'arpRandom', label: 'Arpeggiate random', drums: false },
  { id: 'legato', label: 'Legato (fill the gaps)', drums: false },
  { id: 'ratchet2', label: 'Ratchet x2 (split each note)', drums: true },
  { id: 'ratchet3', label: 'Ratchet x3', drums: true },
  { id: 'ratchet4', label: 'Ratchet x4', drums: true },
  { id: 'roll', label: 'Roll (repeat at grid speed, rising)', drums: true },
  { id: 'glissando', label: 'Glissando… (a harp or piano sweep)', drums: false },
  { id: 'semiUp', label: 'Semitone up', drums: false },
  { id: 'semiDown', label: 'Semitone down', drums: false },
  { id: 'octaveUp', label: 'Octave up', drums: false },
  { id: 'octaveDown', label: 'Octave down', drums: false },
  { id: 'fitScale', label: 'Fit to scale', drums: false },
  { id: 'retrograde', label: 'Reverse notes (last note first)', drums: true },
  { id: 'stutterBuild', label: 'Stutter build (last beat ×2, ×4, ×8, ×16)', drums: true },
  { id: 'springBounce', label: 'Spring bounce (pitch boings and settles)', drums: false },
  { id: 'tritoneSlide', label: 'Tritone slide (up half an octave)', drums: false },
  { id: 'scoop', label: 'Scoop (swoop up into each note)', drums: false },
  { id: 'dive', label: 'Dive (start an octave up, fall to the note over a 16th)', drums: false },
  { id: 'unbend', label: 'Remove slides and dives', drums: false },
  { id: 'shapeDynamics', label: 'Shape dynamics (phrases rise and fall)', drums: false },
  ...SWELL_SHAPES.map((s) => ({ id: s.id, label: s.label, drums: false })),
] as const;
type ToolId = (typeof TOOLS)[number]['id'];

/** Play notes through the clip's track (its instrument and effects), starting audio if it isn't running. */
async function preview(trackId: string, notes: Pick<NoteEvent, 'note' | 'duration' | 'velocity'>[]) {
  if (rawAudioState() !== 'running') await initAudio();
  // At the clip's wobble rate, as it will play
  const { clips, editingClipId } = useTimelineStore.getState();
  const wobble = clips.find((c) => c.id === editingClipId)?.wobble;
  previewTrackNotes(trackId, wobble ? notes.map((n) => ({ ...n, wobble })) : notes);
}

/** Follow the pointer until release. */
function trackPointer(cursor: string, onMove: (ev: PointerEvent) => void, onEnd?: () => void): void {
  const onUp = () => {
    document.body.style.cursor = '';
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    onEnd?.();
  };
  document.body.style.cursor = cursor;
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

/**
 * Note editor for one clip, docked under the timeline. Click empty grid to add a note (then
 * drag right to stretch it), drag notes to move them, drag a note's right edge to change its length,
 * right-click (or Delete) to delete. Arrow keys nudge / transpose the selection.
 */
/** The clip feels the piano roll offers (a clip's groove is one of these unless a file set another). */
const FEELS: ReadonlyArray<{ id: string; name: string; groove: ClipGroove | null }> = [
  { id: 'song', name: "Song's swing", groove: null },
  { id: 'straight', name: 'Straight', groove: { swing: 0, grid: 16 } },
  { id: '8-light', name: 'Swing 8ths: light', groove: { swing: 0.25, grid: 8 } },
  { id: '8-shuffle', name: 'Swing 8ths: shuffle', groove: { swing: 0.5, grid: 8 } },
  { id: '8-hard', name: 'Swing 8ths: hard (dotted)', groove: { swing: 0.75, grid: 8 } },
  { id: '16-light', name: 'Swing 16ths: light', groove: { swing: 0.25, grid: 16 } },
  { id: '16-shuffle', name: 'Swing 16ths: shuffle', groove: { swing: 0.5, grid: 16 } },
];
const grooveValue = (g: ClipGroove | undefined) => {
  if (!g) return 'song';
  // A per-row groove (GROOVE…) is its own thing, not one of these
  if (g.rows || g.feel || (g.template && g.template !== 'straight')) return 'rows';
  if (g.swing === 0) return 'straight';
  return FEELS.reduce((best, f) => (f.groove && f.groove.grid === g.grid && Math.abs(f.groove.swing - g.swing) < Math.abs((best.groove?.swing ?? 9) - g.swing) ? f : best), FEELS[1]).id;
};

export const PianoRoll: React.FC = () => {
  const clipId = useTimelineStore((s) => s.editingClipId);
  const clip = useTimelineStore((s) => s.clips.find((c) => c.id === s.editingClipId) ?? null);
  const track = useTimelineStore((s) => (clip ? s.tracks.find((t) => t.id === clip.trackId) ?? null : null));
  // Its clip deleted (or undone away) while open, with the keyboard in the editor that goes with it:
  // the keyboard carries on from the clip's lane
  const openId = clip?.id;
  const openTrack = clip?.trackId;
  useEffect(() => {
    if (!openId || !openTrack) return;
    return () => {
      if (useTimelineStore.getState().clips.some((c) => c.id === openId)) return;
      requestAnimationFrame(() => {
        const at = document.activeElement;
        if (at && at !== document.body && at.isConnected) return;
        document.querySelector<HTMLElement>(`[data-lane="${CSS.escape(openTrack)}"]`)?.focus({ preventScroll: true });
      });
    };
  }, [openId, openTrack]);

  if (!clipId || !clip || !track) return null;
  // An audio clip has no notes: its editor is for its gain and fades
  if (clip.audio) return <AudioClipEditor key={clip.id} clip={clip} track={track} />;
  return <PianoRollEditor key={clip.id} clip={clip} instrument={track.instrumentKey} color={track.color} trackName={track.name} slicer={track.slicer} rack={track.rack} />;
};

/**
 * The playhead line over the grid. It follows the store's playhead (updated every frame
 * while playing) on its own, so the editor and its notes don't re-render 60 times a second.
 */
const GridPlayhead: React.FC<{ startBar: number; stepW: number; gridW: number }> = ({ startBar, stepW, gridW }) => {
  const playhead = useLivePlayhead();
  const x = (playhead - startBar) * 16 * stepW;
  if (x < 0 || x > gridW) return null;
  return <div className="absolute top-0 bottom-0 w-[2px] bg-red-500 pointer-events-none z-20" style={{ left: x }} />;
};

interface EditorProps {
  clip: Clip;
  instrument: InstrumentKey;
  color: string;
  trackName: string;
  /** A Slicer track's slices (its rows) */
  slicer?: SlicerSettings;
  /** A Drum Rack's pads (its rows) */
  rack?: DrumRack;
}

const PianoRollEditor: React.FC<EditorProps> = ({ clip, instrument, color, trackName, slicer, rack }) => {
  // Drum kits and the FX instrument both have fixed, named rows instead of a keyboard
  const isDrums = isDrumKind(instrument) || isFxKind(instrument) || isDropKind(instrument) || isRackKind(instrument);
  // So does the Slicer (one row per slice), unless it's in Pitch mode
  const sliceRows = isSlicerKind(instrument) && !slicer?.pitch;
  const namedRows = isDrums || sliceRows;
  // One undo step for the whole rename
  const nameUndo = useFieldUndo();
  const rowH = isDrums ? 30 : sliceRows ? 22 : 16;
  const [stepW, setStepW] = useState(24);
  const unitW = stepW / UNITS_PER_16TH;
  const [gridUnits, setGridUnits] = useState(UNITS_PER_16TH);
  // New notes start at the length last drawn for this kind of part (penLength.ts): FX notes one of
  // the song's bars where the clip starts (a useful riser to start from), drums a 16th, pads and
  // chords a quarter, other notes an eighth
  const meterMap = useSongMeter();
  const penUnits = () => Math.max(1, Math.round(penBars(instrument, clip.startBar, meterMap) * UNITS_PER_BAR));
  const [lengthUnits, setLengthUnits] = useState(penUnits);
  // A new song's time signatures (another song opened with the roll open): the pen it would open with
  const [penMeter, setPenMeter] = useState(meterMap);
  if (penMeter !== meterMap) {
    setPenMeter(meterMap);
    setLengthUnits(penUnits());
  }
  const choosePen = (units: number) => {
    setLengthUnits(units);
    rememberPen(instrument, units / UNITS_PER_BAR);
  };
  const [velocity, setVelocity] = useState(0.8);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** The expression lane a tool just drew in, to show it */
  const [laneFocus, setLaneFocus] = useState<{ lane: 'mod'; n: number } | undefined>(undefined);
  const [scale, setScaleState] = useState<Scale | null>(rememberedScale);
  const [chord, setChordState] = useState<ChordId>(() => rememberedChords.get(clip.trackId) ?? 'off');
  const [ghosts, setGhostsState] = useState(rememberedGhosts);
  // Drum clips: a click toggles a hit on the grid, like a step sequencer
  const [stepMode, setStepModeState] = useState(rememberedStepMode);
  // Sheet music instead of the grid (pitched and drum clips)
  const [notationOn, setNotationState] = useState(rememberedNotation);
  const canNotate = !isFxKind(instrument) && !isDropKind(instrument) && !isSlicerKind(instrument);
  const notation = notationOn && canNotate;
  const setNotation = (next: boolean) => setNotationState((rememberedNotation = next));
  const fullTrack = useTimelineStore((s) => s.tracks.find((t) => t.id === clip.trackId));
  // Step lanes under the notes: shown once the clip has one, or asked for (STEP LANES)
  const [stepsOpen, setStepsOpen] = useState(false);
  const stepsH = stepLanesHeight(clip, stepsOpen);
  /** Whether this track's instrument plays slides and dives (see slides.ts) */
  const bends = fullTrack ? bendSupport(fullTrack, INSTRUMENTS[instrument]?.kind) : 'no';
  /** Whether this track's instrument glides between chords (see chordGlide.ts), and which notes glide into which */
  const glides = !!fullTrack && chordGlideSupport(fullTrack);
  const glidePairList = useMemo(() => (clip.glide ? clipGlidePairs(clip) : []), [clip]);
  const bendNotice = () => {
    if (bends === 'no') showToast(`${INSTRUMENTS[instrument]?.name ?? 'This instrument'} doesn't bend: slides and dives play at the note's own pitch. Fledge Synth, the basses, Analog Lead and the recorded instruments play them.`);
    else if (bends === 'maybe') showToast('A plugin gets slides and dives as MIDI pitch bend over ±2 semitones, which it may or may not follow.');
  };
  const setStepMode = (next: boolean) => setStepModeState((rememberedStepMode = next));
  const stepping = stepMode && (isDrumKind(instrument) || isRackKind(instrument));
  const setScale = (next: Scale | null) => setScaleState((rememberedScale = next));
  const setChord = (next: ChordId) => {
    rememberedChords.set(clip.trackId, next);
    setChordState(next);
  };
  const setGhosts = (next: boolean) => setGhostsState((rememberedGhosts = next));
  const gridRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Opened: zoomed out so the whole clip fits (up to 4 bars or so), and scrolled into view
  useLayoutEffect(() => {
    const width = scrollRef.current?.clientWidth ?? 0;
    const steps = Math.max(1, clip.lengthBars * 16);
    if (width > 0) setStepW((w) => Math.max(10, Math.min(w, Math.floor((width - 72) / steps))));
    scrollRef.current?.closest('[data-piano-roll]')?.scrollIntoView({ block: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as the clip opens
  }, [clip.id]);

  // Rows only grow while the editor is open, so notes never jump rows mid-edit; a Slicer's follow its slices and mode
  const [rows, setRows] = useState(() => rowsFor(instrument, clip.notes, slicer, rack));
  // A Drum Rack's rows follow its pads' names
  useEffect(() => {
    if (!isRackKind(instrument)) return;
    const needed = rackRows(rack);
    setRows((current) => (current.length === needed.length && current.every((r, i) => r.label === needed[i].label) ? current : needed));
  }, [instrument, rack]);
  useEffect(() => {
    if (isDrums) return;
    const needed = rowsFor(instrument, clip.notes, slicer);
    if (isSlicerKind(instrument)) setRows((current) => (current.length === needed.length && current[0]?.note === needed[0]?.note && current[0]?.label === needed[0]?.label ? current : needed));
    else if (needed.length > rows.length) setRows(needed);
  }, [clip.notes, instrument, isDrums, rows.length, slicer]);

  const totalUnits = Math.round(clip.lengthBars * UNITS_PER_BAR);
  /** Where the clip starts, in units from bar 1 (clips may start mid-bar): the grid lines up with the song. */
  const clipUnits = unitsOf(clip.startBar - 1);
  const plainMeter = isPlainMeter(meterMap);
  // New note lengths: "1 bar" is the song's bar where the clip starts (three quarters in 3/4)
  const lengthOptions = useMemo(
    () => penLengths(LENGTH_OPTIONS.map((o) => ({ label: o.label, bars: o.units / UNITS_PER_BAR })), [1, 2, 4], clip.startBar, meterMap).map((o) => ({ label: o.label, units: Math.round(o.bars * UNITS_PER_BAR) })),
    [clip.startBar, meterMap]
  );
  /** In other time signatures than 4/4: the song's measure and beat lines inside the clip (bars from its start). */
  const meterLines = useMemo(() => (plainMeter ? null : spanMeterLines(clip.startBar, clip.lengthBars, meterMap)), [plainMeter, meterMap, clip.startBar, clip.lengthBars]);
  const beatMarks = useMemo(() => {
    const marks: { at: number; bar: number; beat: number }[] = [];
    if (meterLines) {
      // Measures as the song counts them; a beat's number only where there's room for it
      meterLines.forEach((l, i) => {
        const next = meterLines[i + 1]?.at ?? clip.lengthBars;
        if (l.beat === 1 || (next - l.at) * UNITS_PER_BAR * unitW >= 28) marks.push({ at: l.at * UNITS_PER_BAR, bar: l.measure, beat: l.beat });
      });
      return marks;
    }
    for (let abs = Math.ceil(clipUnits / UNITS_PER_BEAT - 1e-9) * UNITS_PER_BEAT; abs - clipUnits < totalUnits; abs += UNITS_PER_BEAT) {
      marks.push({ at: abs - clipUnits, bar: Math.floor(abs / UNITS_PER_BAR) + 1, beat: Math.floor((abs % UNITS_PER_BAR) / UNITS_PER_BEAT) + 1 });
    }
    return marks;
  }, [clipUnits, totalUnits, meterLines, clip.lengthBars, unitW]);
  const gridW = totalUnits * unitW;
  /**
   * The grid line nearest `u` (units from the clip start), or at or before it ('floor'), or at or
   * after it ('ceil'). It counts from bar 1, or, where the song's measures don't all start on the
   * grid (a quarter grid in 7/8), from the start of the measure holding `u` (tempoMap meterGridLine).
   */
  const gridFits = gridFitsMeasures(gridUnits / UNITS_PER_BAR, meterMap);
  const gridLine = (u: number, mode: 'round' | 'floor' | 'ceil' = 'round') => {
    if (!gridFits) return Math.round((meterGridLine(clip.startBar + u / UNITS_PER_BAR, gridUnits / UNITS_PER_BAR, meterMap, mode) - clip.startBar) * UNITS_PER_BAR);
    const k = (u + clipUnits) / gridUnits;
    return (mode === 'round' ? Math.round(k) : mode === 'floor' ? Math.floor(k) : Math.ceil(k - 1e-9)) * gridUnits - clipUnits;
  };
  const snapUnits = (u: number) => gridLine(u);
  /** Where the GRID step starting at the line `cell` ends: in 7/8 a quarter grid's last step in a measure is an eighth, up to the downbeat. */
  const cellEnd = (cell: number) => (gridFits ? cell + gridUnits : Math.min(cell + gridUnits, gridLine(cell + 1e-3, 'ceil')));
  /**
   * Thin lines every `period` units, counted from bar 1, as a CSS background. A repeating
   * gradient rather than tiles, which would drift where a period isn't a whole number of pixels.
   */
  const lines = (period: number, color: string) => {
    const at = (((-clipUnits % period) + period) % period) * unitW;
    return `repeating-linear-gradient(to right, ${color} ${at}px, ${color} ${at + 1}px, transparent ${at + 1}px, transparent ${at + period * unitW}px)`;
  };
  /** Triplet and 1/32 grids get their own lines; coarser ones keep the 16th lines. */
  const lineUnits = gridUnits % UNITS_PER_16TH === 0 ? UNITS_PER_16TH : gridUnits;
  /** Those lines one by one, from each measure's start, where they don't fit the song's measures evenly from bar 1 */
  const fineLines = useMemo(
    () => (gridFitsMeasures(lineUnits / UNITS_PER_BAR, meterMap) ? null : meterGridLines(clip.startBar, clip.startBar + clip.lengthBars, lineUnits / UNITS_PER_BAR, meterMap).map((b) => b - clip.startBar)),
    [lineUnits, meterMap, clip.startBar, clip.lengthBars]
  );
  const gridH = rows.length * rowH;

  const visibleNotes = useMemo(
    () => clip.notes.filter((n) => n.startOffset >= -1e-6 && n.startOffset < clip.lengthBars - 1e-6),
    [clip.notes, clip.lengthBars]
  );
  // Notes gone from the clip (an undo, a delete elsewhere) leave the selection
  useEffect(() => setSelected((s) => liveSelection(s, clip.notes)), [clip.notes]);

  // Other tracks' notes over the same bars, drawn faintly behind this clip's so parts fit together
  const allClips = useTimelineStore((st) => st.clips);
  const allTracks = useTimelineStore((st) => st.tracks);
  const ghostNotes = useMemo(() => {
    if (!ghosts || namedRows) return [];
    const pitched = new Set(allTracks.filter((t) => !isDrumKind(t.instrumentKey) && !isFxKind(t.instrumentKey) && !isDropKind(t.instrumentKey) && !isSlicerKind(t.instrumentKey) && !isRackKind(t.instrumentKey)).map((t) => t.id));
    const from = clip.startBar;
    const to = clip.startBar + clip.lengthBars;
    const out: { key: string; note: string; start: number; length: number; color: string }[] = [];
    for (const c of allClips) {
      if (c.id === clip.id || c.audio || !pitched.has(c.trackId) || c.startBar >= to || c.startBar + c.lengthBars <= from) continue;
      const color = allTracks.find((t) => t.id === c.trackId)?.color ?? '#888';
      for (const n of c.notes) {
        if (n.startOffset >= c.lengthBars) continue;
        const at = c.startBar + n.startOffset;
        const len = Math.min(durationToBars(n.duration), c.lengthBars - n.startOffset);
        if (at >= to || at + len <= from) continue;
        out.push({ key: `${c.id}:${n.id}`, note: n.note, start: at - from, length: len, color });
      }
    }
    return out;
  }, [ghosts, namedRows, allClips, allTracks, clip.id, clip.startBar, clip.lengthBars]);

  // Open scrolled to the notes (or middle of the range)
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || namedRows) return;
    const idxs = clip.notes.map((n) => rowIndexOf(rows, n.note)).filter((i) => i >= 0);
    const target = idxs.length ? idxs.reduce((a, b) => a + b, 0) / idxs.length : rows.length / 2;
    el.scrollTop = Math.max(0, target * rowH - el.clientHeight / 2 + RULER_H);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const local = (clientX: number, clientY: number) => {
    const r = gridRef.current!.getBoundingClientRect();
    return { units: (clientX - r.left) / unitW, row: Math.floor((clientY - r.top) / rowH), x: clientX - r.left, y: clientY - r.top };
  };

  const currentNotes = () => useTimelineStore.getState().clips.find((c) => c.id === clip.id)?.notes ?? [];

  // Note entry (with the on-screen piano, pianoPanel.ts): each key played goes in at a cursor, which
  // then moves on by the New note length (or the grid, if that's longer); keys held together are a chord
  const noteEntry = usePianoPanel((s) => s.noteEntry && s.open);
  // The on-screen piano key under the pointer: where it would go is outlined at the cursor
  const pianoHover = usePianoPanel((s) => (s.noteEntry && s.open ? s.hoverMidi : null));
  /** The cursor, in units from the clip's start: it starts after the clip's last note */
  const [entryAt, setEntryAt] = useState(() => Math.min(totalUnits, clip.notes.reduce((end, n) => Math.max(end, unitsOf(n.startOffset) + noteUnits(n)), 0)));
  const entryRef = useRef({ at: entryAt, step: Math.max(lengthUnits, gridUnits), length: lengthUnits, totalUnits, gridFits, gridLine });
  entryRef.current = { at: entryAt, step: Math.max(lengthUnits, gridUnits), length: lengthUnits, totalUnits, gridFits, gridLine };
  /** Where the cursor goes from `at`, a step on (`dir` 1) or back (-1): by the note length when that's the
   *  longer step, else to the next grid line (in a meter the grid doesn't fit, the measure's downbeat counts) */
  const entryStep = (at: number, dir: 1 | -1) => {
    const { step, length, gridFits: fits, gridLine: line } = entryRef.current;
    if (step === length || fits) return at + dir * step;
    return dir > 0 ? line(at + 1e-3, 'ceil') : line(at - 1e-3, 'floor');
  };
  /** The steps entered, newest last, for Backspace to take out again */
  const entered = useRef<Array<{ at: number; ids: string[] }>>([]);
  /** Scroll the grid (not the page) so `selector`'s element shows, clear of the keys and the ruler (`across`: sideways only) */
  const keepInView = (selector: string, across = false) =>
    requestAnimationFrame(() => {
      const box = scrollRef.current;
      const el = box?.querySelector<HTMLElement>(selector);
      if (!box || !el) return;
      const r = el.getBoundingClientRect();
      const c = box.getBoundingClientRect();
      const pad = 24;
      // (the part of the grid on screen: the roll can reach past the window's bottom)
      const top = Math.max(c.top, 0) + RULER_H + pad;
      // (and above the expression lane pinned to its bottom)
      const bottom = Math.min(c.bottom, window.innerHeight) - pad - (isDrums ? 0 : EXPRESSION_LANE_H) - stepsHeightRef.current;
      if (!across && r.top < top) box.scrollTop -= top - r.top;
      else if (!across && r.bottom > bottom) box.scrollTop += r.bottom - bottom;
      if (r.left < c.left + KEY_W + pad) box.scrollLeft -= c.left + KEY_W + pad - r.left;
      else if (r.right > c.right - pad) box.scrollLeft += r.right - (c.right - pad);
    });
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const stepsHeightRef = useRef(stepsH);
  stepsHeightRef.current = stepsH;
  useEffect(() => {
    if (!noteEntry) return;
    // What's played sounds on this clip's track (unless another one is armed)
    useTimelineStore.getState().selectTrack(clip.trackId);
    // A drum kit's rows sit around C1 (kick C1, snare D1, hats F#1 and A#1): the keys start there
    if (isDrumKind(instrument)) useMidiStore.getState().setOctave(1);
    const held = new Set<number>();
    let chord: { at: number; ids: string[]; names: Set<string> } | null = null;
    return onLiveNote((n) => {
      const store = useTimelineStore.getState();
      const live = store.clips.find((c) => c.id === clip.id);
      if (!live) return;
      if (n.on) {
        if (held.has(n.midi)) return;
        const track = store.tracks.find((t) => t.id === clip.trackId);
        const name = noteNameOn(n.midi, track);
        // A key with no row here (a drum kit's) writes nothing
        if (namedRows && !rowsRef.current.some((r) => r.note === name)) return;
        // On the Drop pad several keys play the same move: once in a chord is enough
        if (isDropKind(instrument) && chord?.names.has(name)) return;
        const at = chord?.at ?? entryRef.current.at;
        const length = entryRef.current.length;
        // Room to grow: up to the next clip on the track, or the song's end
        const room = minOf(
          TOTAL_BARS + 1 - live.startBar,
          store.clips.filter((c) => c.trackId === clip.trackId && c.id !== clip.id && c.startBar >= live.startBar + live.lengthBars - 1e-9).map((c) => c.startBar - live.startBar)
        );
        if ((at + length) / UNITS_PER_BAR > room + 1e-9) {
          showToast(room >= TOTAL_BARS + 1 - live.startBar ? 'That would go past the end of the song.' : 'No room: the next clip on this track starts there.');
          return;
        }
        const begun = chord ?? { at: entryRef.current.at, ids: [], names: new Set<string>() };
        const id = uid('note');
        // (all or nothing: a note past the most a song can have isn't entered, a toast says so)
        const done = allOrNothing(() => {
          // One undo step for the whole chord (and the clip growing for it)
          if (!chord) store.checkpoint();
          // Past the clip's end: it grows to the bar the note ends in (no further than the room)
          const endBars = (begun.at + length) / UNITS_PER_BAR;
          if (endBars > live.lengthBars + 1e-9) {
            const meter = songMeterOf(store);
            // (in other time signatures, to the end of the song's measure the note ends in)
            const ends = isPlainMeter(meter) ? null : measureAt(live.startBar + endBars - 1e-9, meter);
            const grown = ends ? ends.start + ends.length - live.startBar : Math.ceil(endBars - 1e-9);
            store.trimClipEnd(clip.id, Math.min(room, grown));
          }
          const note = { note: name, startOffset: begun.at / UNITS_PER_BAR, duration: barsToDuration(length / UNITS_PER_BAR), velocity: n.velocity };
          store.setClipNotes(clip.id, [...(useTimelineStore.getState().clips.find((c) => c.id === clip.id)?.notes ?? []), { ...note, id }]);
        });
        if (!done.done) return;
        held.add(n.midi);
        if (!chord) {
          chord = begun;
          entered.current.push(chord);
        }
        const ids = [id];
        chord.ids.push(...ids);
        chord.names.add(name);
        // (a frame later, once its row is drawn)
        if (ids[0]) requestAnimationFrame(() => keepInView(`[data-note-id="${ids[0]}"]`));
      } else {
        if (!held.delete(n.midi) || held.size > 0 || !chord) return;
        setEntryAt(entryStep(chord.at, 1));
        chord = null;
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- rows through rowsRef
  }, [noteEntry, clip.id, clip.trackId, instrument, namedRows]);
  useEffect(() => {
    // (the cursor runs the grid's whole height: only sideways)
    if (noteEntry) keepInView('[data-entry-cursor]', true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when the cursor moves
  }, [noteEntry, entryAt]);
  // Closing the piano roll ends note entry, and puts away the piano it opened
  useEffect(
    () => () => {
      const panel = usePianoPanel.getState();
      if (panel.noteEntry) panel.setOpen(false);
    },
    []
  );
  const noteEntryRef = useRef(noteEntry);
  noteEntryRef.current = noteEntry;
  /**
   * The cell under the pointer, outlined so it's clear what a click does: in STEPS the step it
   * toggles; otherwise where a click would draw its note (or chord), at the pen's length
   */
  const [hoverCell, setHoverCell] = useState<{ row: number; unit: number; len: number; rows: number[] } | null>(null);
  const trackHover = (e: React.PointerEvent) => {
    if (e.buttons) return setHoverCell(null);
    // (Over a note a click picks it up rather than drawing)
    if (!stepping && (e.target as HTMLElement).closest('[data-note-id]')) return setHoverCell(null);
    const p = local(e.clientX, e.clientY);
    const row = rows[p.row];
    if (!row) return setHoverCell(null);
    const unit = Math.max(0, gridLine(p.units, 'floor'));
    if (unit >= totalUnits) return setHoverCell(null);
    const len = stepping ? Math.min(cellEnd(unit) - unit, totalUnits - unit) : Math.min(lengthUnits, totalUnits - unit);
    const at = stepping ? [p.row] : drawPitches(row.note).map((n) => rowIndexOf(rows, n)).filter((i) => i >= 0);
    setHoverCell((h) => (h && h.row === p.row && h.unit === unit && h.len === len && h.rows.join() === at.join() ? h : { row: p.row, unit, len, rows: at }));
  };

  /**
   * Drag the given notes; mode move = time + pitch, resize = length, draw = a note just drawn,
   * stretched to the grid line past the pointer (as Pocket's roll does). A length a resize or a
   * draw leaves is the next new note's (penLength.ts).
   */
  const startDrag = (e: React.PointerEvent, ids: Set<string>, mode: 'move' | 'resize' | 'draw', alreadyRecorded: boolean, primaryId: string) => {
    const store = useTimelineStore.getState();
    const origin = local(e.clientX, e.clientY);
    const originals = new Map(currentNotes().filter((n) => ids.has(n.id)).map((n) => [n.id, n]));
    const primary = originals.get(primaryId);
    const starts = [...originals.values()].map((n) => unitsOf(n.startOffset));
    // A move keeps every dragged note inside the clip: start >= 0 and before the clip's end
    const minShift = -minOf(starts);
    const maxShift = totalUnits - maxOf(starts);
    let recorded = alreadyRecorded;
    let lastRowShift = 0;

    let stretched: number | null = null;
    trackPointer(mode === 'move' ? 'grabbing' : 'ew-resize', (ev) => {
      const p = local(ev.clientX, ev.clientY);
      const pulled = (p.x - origin.x) / unitW;
      if (mode === 'draw') {
        // Nothing changes until the pointer has gone half a grid step; then the note ends at the
        // grid line past it (never shorter than a grid step)
        if (!primary || Math.abs(pulled) < gridUnits / 2) return;
        const start = unitsOf(primary.startOffset);
        const end = gridLine(p.units, 'ceil');
        const len = Math.max(gridUnits, Math.min(totalUnits - start, end - start));
        if (len === stretched) return;
        stretched = len;
        store.setClipNotes(clip.id, currentNotes().map((n) => (originals.has(n.id) ? withNoteLength(n, barsToDuration(len / UNITS_PER_BAR), originals.get(n.id)) : n)));
        return;
      }
      // Nothing moves until the pointer has gone half a grid step. Then the grabbed note's start
      // (its end, for a resize) snaps to the grid, like a clip on the timeline, and the other
      // notes move by as much. Notes already on the grid move by whole grid steps.
      let dUnits = 0;
      if (primary && Math.abs(pulled) >= gridUnits / 2) {
        const anchor = unitsOf(primary.startOffset) + (mode === 'resize' ? noteUnits(primary) : 0);
        dUnits = snapUnits(anchor + pulled) - anchor;
        if (mode === 'move') {
          // Held back by whole grid steps at either end of the clip, so the notes stay on the grid
          if (dUnits < minShift) dUnits += Math.ceil((minShift - dUnits) / gridUnits - 1e-9) * gridUnits;
          if (dUnits > maxShift - 1e-6) dUnits -= (Math.floor((dUnits - maxShift) / gridUnits + 1e-9) + 1) * gridUnits;
          if (dUnits < minShift) dUnits = 0;
        }
      }
      const dRows = mode === 'move' ? Math.round((p.y - origin.y) / rowH) : 0;
      if (!recorded && (dUnits !== 0 || dRows !== 0)) {
        store.checkpoint();
        recorded = true;
      }
      const next = currentNotes().map((n) => {
        const o = originals.get(n.id);
        if (!o) return n;
        if (mode === 'resize') {
          const start = unitsOf(o.startOffset);
          const len = Math.max(gridUnits, Math.min(totalUnits - start, noteUnits(o) + dUnits));
          if (n.id === primaryId) stretched = len;
          // (its curves cut to the new length, from the note as the drag found it: made shorter
          // and longer again in one drag, it keeps them)
          return withNoteLength(n, barsToDuration(len / UNITS_PER_BAR), o);
        }
        const rowIdx = Math.max(0, Math.min(rows.length - 1, rowIndexOf(rows, o.note) + dRows));
        return { ...n, startOffset: (unitsOf(o.startOffset) + dUnits) / UNITS_PER_BAR, note: rows[rowIdx].note };
      });
      store.setClipNotes(clip.id, next);

      if (dRows !== lastRowShift) {
        lastRowShift = dRows;
        const moved = next.find((n) => n.id === primaryId);
        if (moved) void preview(clip.trackId, [{ ...moved, duration: '16n' }]);
      }
    }, () => {
      if (stretched !== null && (mode === 'draw' || (primary && stretched !== noteUnits(primary)))) choosePen(stretched);
    });
  };

  /**
   * Drag a note's slide: up or down a row per semitone from where it was (it glides there by the
   * note's end), from the note's start or, with Shift, from where the pointer is along it. One undo step.
   */
  const startSlide = (e: React.PointerEvent, id: string) => {
    const store = useTimelineStore.getState();
    const original = currentNotes().find((n) => n.id === id);
    if (!original) return;
    setSelected(new Set([id]));
    bendNotice();
    const origin = local(e.clientX, e.clientY);
    const was = slideOf(original);
    const baseSemis = was?.kind === 'slide' ? was.semis : 0;
    const baseFrom = was?.kind === 'slide' ? was.from : 0;
    const start = unitsOf(original.startOffset);
    const len = Math.max(1, noteUnits(original));
    let recorded = false;
    let last = `${baseSemis}|${baseFrom}`;
    trackPointer('ns-resize', (ev) => {
      const p = local(ev.clientX, ev.clientY);
      const semis = Math.max(-MAX_SLIDE, Math.min(MAX_SLIDE, baseSemis + Math.round((origin.y - p.y) / rowH)));
      const from = ev.shiftKey ? Math.max(0, Math.min(0.95, Math.round(((p.units - start) / len) * 16) / 16)) : baseFrom;
      const key = `${semis}|${from}`;
      if (key === last) return;
      last = key;
      if (!recorded) {
        store.checkpoint();
        recorded = true;
      }
      store.setClipNotes(clip.id, currentNotes().map((n) => (n.id === id ? withSlide(n, semis, from) : n)));
    });
  };

  /** The nearest in-scale note to `midi` that has a row. */
  const snapRow = (midi: number) => {
    if (!scale) return midi;
    for (let d = 0; d <= 6; d++) {
      for (const m of [midi + d, midi - d]) if (inScale(m, scale) && rowIndexOf(rows, nameOf(m)) >= 0) return m;
    }
    return midi;
  };
  /** The pitches a click on this row draws: in a scale, the nearest note of it; a chord stamps every note of the chord */
  const drawPitches = (rowNote: string): string[] => {
    if (namedRows) return [rowNote];
    const clicked = midiOf(rowNote);
    const root = scale ? snapRow(clicked) : clicked;
    const pitches = chordNotes(root, chord, scale).map(nameOf).filter((n) => rowIndexOf(rows, n) >= 0);
    return pitches.length ? pitches : [rowNote];
  };

  /**
   * Run a tool over the selected notes (all of the clip's shown ones, with none selected): one undo
   * step. A function is a tool of its own (the roll painter's roll), given the notes and a new-id maker.
   */
  const applyTool = (tool: ToolId | ((target: NoteEvent[], newId: () => string) => NoteEvent[])) => {
    const store = useTimelineStore.getState();
    const notes = currentNotes();
    // Notes trimmed out of the clip stay where they are, silent, so a trim can be undone by dragging back
    const target = selected.size
      ? notes.filter((n) => selected.has(n.id))
      : notes.filter((n) => n.startOffset >= -1e-6 && n.startOffset < clip.lengthBars - 1e-6);
    if (tool === 'glissando') {
      // A dialog of its own: from these notes (none selected: the whole clip), in the scale set here
      openGlissando(clip.id, selected.size ? target.map((n) => n.id) : [], scale);
      return;
    }
    if (!target.length) return;
    if (typeof tool === 'string' && SWELL_SHAPES.some((s) => s.id === tool)) {
      // A swell is drawn in the mod wheel lane (dynamics), not made of notes: one undo step
      store.setClipExpression(clip.id, 'mod', swellLane(clip.expression?.mod, target, tool as SwellShape));
      setLaneFocus((f) => ({ lane: 'mod', n: (f?.n ?? 0) + 1 }));
      return;
    }
    const rest = notes.filter((n) => !target.includes(n));
    const bars = clip.lengthBars;
    const grid = gridUnits / UNITS_PER_BAR;
    const [lo, hi] = INSTRUMENTS[instrument].range;
    const newId = () => uid('note');
    // Seconds in a bar where the clip starts, for the bend curves drawn in time
    const barSeconds = 240 / tempoAt(clip.startBar, songTempo(store));
    const out = (() => {
      if (typeof tool === 'function') return tool(target, newId);
      switch (tool) {
        case 'quantize': return quantize(target, grid, clip.startBar - 1, 1, false, bars, songMeterOf(store));
        case 'quantizeEnds': return quantize(target, grid, clip.startBar - 1, 1, true, bars, songMeterOf(store));
        case 'humanize': return humanize(target, bars);
        case 'strumDown': return strum(target, bars, 1 / 96, true);
        case 'strumUp': return strum(target, bars, 1 / 96, false);
        case 'arpUp': return arpeggiate(target, grid, 'up', newId);
        case 'arpDown': return arpeggiate(target, grid, 'down', newId);
        case 'arpUpDown': return arpeggiate(target, grid, 'upDown', newId);
        case 'arpRandom': return arpeggiate(target, grid, 'random', newId);
        case 'legato': return legato(target, bars);
        case 'ratchet2': return ratchet(target, 2, newId);
        case 'ratchet3': return ratchet(target, 3, newId);
        case 'ratchet4': return ratchet(target, 4, newId);
        case 'roll': return roll(target, grid, newId);
        case 'semiUp': return transpose(target, 1, lo, hi);
        case 'semiDown': return transpose(target, -1, lo, hi);
        case 'octaveUp': return transpose(target, 12, lo, hi);
        case 'octaveDown': return transpose(target, -12, lo, hi);
        case 'fitScale': return scale ? fitToScale(target, scale) : target;
        case 'retrograde': return retrograde(target, bars);
        case 'stutterBuild': return stutterBuild(target, newId, { start: clip.startBar, map: songMeterOf(store) });
        case 'springBounce': return springBounce(target, barSeconds);
        case 'tritoneSlide': return tritoneSlide(target, barSeconds);
        case 'scoop': return scoop(target, barSeconds);
        case 'dive': return diveNotes(target);
        case 'unbend': return target.map((n) => withSlide(n, 0));
        case 'shapeDynamics': {
          // A phrase of non-stop notes is two of the song's measures (six beats in 3/4)
          const map = songMeterOf(store);
          return isPlainMeter(map) ? shapeDynamics(target) : shapeDynamics(target, (from) => addMeasures(clip.startBar + from, 2, map) - clip.startBar);
        }
        default: return target;
      }
    })();
    // (Notes already on the grid quantized, unbent notes unbent: nothing changes, so no undo step and Redo stays)
    if (sameNotes(target, out)) return;
    const done = editStep(() => {
      store.setClipNotes(clip.id, [...rest, ...out]);
      return true;
    }, false);
    if (!done) return;
    if (selected.size) setSelected(new Set(out.map((n) => n.id)));
    // Rows grow to fit notes moved past them (an octave up)
    const needed = rowsFor(instrument, [...rest, ...out], slicer);
    if (!namedRows && needed.length > rows.length) setRows(needed);
  };

  const onGridPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const noteEl = (e.target as HTMLElement).closest<HTMLElement>('[data-note-id]');

    if (stepping && !e.altKey) {
      // Step sequencer: the cell under the click (one GRID step on its row) gets a hit, or loses its hits
      const p = local(e.clientX, e.clientY);
      const row = rows[p.row];
      if (!row) return;
      const cell = Math.max(0, gridLine(p.units, 'floor'));
      const end = cellEnd(cell);
      const inCell = currentNotes().filter((n) => n.note === row.note && unitsOf(n.startOffset) >= cell - 1e-6 && unitsOf(n.startOffset) < end - 1e-6);
      const store = useTimelineStore.getState();
      if (inCell.length) {
        store.deleteNotes(clip.id, new Set(inCell.map((n) => n.id)));
        setSelected(new Set());
        return;
      }
      if (cell >= totalUnits) return;
      // Shift: an accent
      const note = { note: row.note, startOffset: cell / UNITS_PER_BAR, duration: barsToDuration((end - cell) / UNITS_PER_BAR), velocity: e.shiftKey ? 1 : velocity };
      store.addNotes(clip.id, [note]);
      void preview(clip.trackId, [{ ...note, duration: '16n' }]);
      return;
    }

    // Alt-drag a pitched note: a slide to the pitch dragged to, by the note's end (Shift too: from where the pointer is)
    if (noteEl && e.altKey && !namedRows) {
      startSlide(e, noteEl.dataset.noteId!);
      return;
    }

    if (noteEl) {
      const id = noteEl.dataset.noteId!;
      const additive = e.shiftKey || e.ctrlKey || e.metaKey;
      let sel = selected;
      if (additive) {
        sel = new Set(selected);
        if (sel.has(id)) sel.delete(id);
        else sel.add(id);
      } else if (!selected.has(id)) {
        sel = new Set([id]);
      }
      setSelected(sel);
      if (!sel.has(id)) return;
      const note = currentNotes().find((n) => n.id === id);
      if (note) void preview(clip.trackId, [{ ...note, duration: '16n' }]);
      const rect = noteEl.getBoundingClientRect();
      const resize = e.clientX > rect.right - edgeOf(rect.width);
      startDrag(e, resize ? new Set([id]) : sel, resize ? 'resize' : 'move', false, id);
      return;
    }

    // Empty grid: add a note, then let the same drag place it
    const p = local(e.clientX, e.clientY);
    const row = rows[p.row];
    if (!row) return;
    // The grid line at or before the click
    const start = Math.max(0, gridLine(p.units, 'floor'));
    const len = Math.min(lengthUnits, totalUnits - start);
    const at = { startOffset: start / UNITS_PER_BAR, duration: barsToDuration(len / UNITS_PER_BAR), velocity };
    const pitches = drawPitches(row.note);
    setHoverCell(null);
    const added = pitches.map((note) => ({ note, ...at }));
    const ids = useTimelineStore.getState().addNotes(clip.id, added);
    // A drawn note isn't left selected: TOOLS and VEL go on working on the whole clip
    setSelected(new Set());
    void preview(clip.trackId, added.map((n) => ({ ...n, duration: '8n' })));
    startDrag(e, new Set(ids), 'draw', true, ids[0]);
  };

  const deleteNote = (id: string) => {
    useTimelineStore.getState().deleteNotes(clip.id, new Set([id]));
    setSelected((s) => {
      const n = new Set(s);
      n.delete(id);
      return n;
    });
  };

  // Copy, cut, paste, duplicate, delete and select on notes: the keys below and the Edit menu
  // (through pianoPanel.ts) both do these, never anything to the timeline's clips
  /** Put copied notes in the clip from `at` (bars from its start) and select them: one undo step */
  const putNotes = (copied: NoteClip, at: number) => {
    let added = placeNotes(copied, at, clip.lengthBars);
    if (added.length === 0) return showToast("There's no room for the notes there: they would start past the end of the clip.");
    // A drum kit or a Slicer has a row per sound: a note with no row would be hidden and silent
    if (namedRows) added = added.filter((n) => rows.some((r) => r.note === n.note));
    if (added.length === 0) return showToast('None of those notes has a row here, so nothing was pasted.');
    setSelected(new Set(useTimelineStore.getState().addNotes(clip.id, added)));
  };
  const chosenNotes = () => noteClip(currentNotes().filter((n) => selected.has(n.id)));
  const noteActions: NoteEditActions = {
    selected: () => selected.size,
    copy: () => {
      const chosen = chosenNotes();
      if (!chosen) return showToast('Select some notes first.');
      holdNotes(chosen);
    },
    cut: () => {
      const chosen = chosenNotes();
      if (!chosen) return showToast('Select some notes first.');
      holdNotes(chosen);
      useTimelineStore.getState().deleteNotes(clip.id, selected);
      setSelected(new Set());
    },
    paste: () => {
      const copied = heldNotes();
      if (!copied) return showToast('Copy some notes first.');
      // At the playhead when it's inside the clip, else where the notes were copied from
      const ph = useTimelineStore.getState().playheadPosition - clip.startBar;
      putNotes(copied, ph >= 0 && ph < clip.lengthBars ? snapUnits(unitsOf(ph)) / UNITS_PER_BAR : copied.from);
    },
    duplicate: () => {
      const chosen = chosenNotes();
      if (!chosen) return showToast('Select some notes first.');
      putNotes(chosen, duplicateAt(chosen, gridUnits / UNITS_PER_BAR));
    },
    remove: () => {
      if (!selected.size) return;
      useTimelineStore.getState().deleteNotes(clip.id, selected);
      setSelected(new Set());
    },
    selectAll: () => setSelected(new Set(visibleNotes.map((n) => n.id))),
    selectNone: () => setSelected(new Set()),
  };
  const noteActionsRef = useRef(noteActions);
  noteActionsRef.current = noteActions;
  useEffect(() => {
    const live = noteActionsRef;
    return setNoteEditActions({
      selected: () => live.current.selected(),
      copy: () => live.current.copy(),
      cut: () => live.current.cut(),
      paste: () => live.current.paste(),
      duplicate: () => live.current.duplicate(),
      remove: () => live.current.remove(),
      selectAll: () => live.current.selectAll(),
      selectNone: () => live.current.selectNone(),
    });
  }, []);

  // Keys: capture phase so Delete / Ctrl+A act on notes instead of timeline clips
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (shouldIgnoreShortcut(e)) return;
      // A clip on the timeline has the keyboard: its keys are for it (see ClipView)
      if (e.target instanceof Element && e.target.closest('[data-clip-id]')) return;
      const store = useTimelineStore.getState();
      const mod = e.ctrlKey || e.metaKey;
      const handled = () => {
        e.preventDefault();
        e.stopImmediatePropagation();
      };

      if (mod && e.key.toLowerCase() === 'a') {
        handled();
        noteActions.selectAll();
        return;
      }
      // Copy, cut, paste and duplicate work on notes here, never on the timeline's clips
      const clipKey = mod && !e.altKey ? e.key.toLowerCase() : '';
      if (clipKey === 'c' || clipKey === 'x' || clipKey === 'v' || clipKey === 'd') {
        handled();
        if (e.repeat && clipKey !== 'v') return;
        if (clipKey === 'v') noteActions.paste();
        else if (clipKey === 'd') noteActions.duplicate();
        else if (clipKey === 'x') noteActions.cut();
        else noteActions.copy();
        return;
      }
      if (e.key === 'Escape') {
        handled();
        if (selected.size) setSelected(new Set());
        else store.closeEditor();
        return;
      }
      // Note entry, with nothing selected: the arrows move the cursor (→ leaves a gap), Backspace takes the last step out
      if (noteEntryRef.current && !mod && selected.size === 0) {
        const { totalUnits: end } = entryRef.current;
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          handled();
          setEntryAt((at) => Math.max(0, Math.min(end, entryStep(at, e.key === 'ArrowRight' ? 1 : -1))));
          return;
        }
        if (e.key === 'Backspace') {
          handled();
          // The last step that still has notes (Undo may have taken some away already)
          const there = new Set(currentNotes().map((n) => n.id));
          let last = entered.current.pop();
          while (last && !last.ids.some((id) => there.has(id))) last = entered.current.pop();
          if (!last) return;
          store.deleteNotes(clip.id, new Set(last.ids.filter((id) => there.has(id))));
          setEntryAt(last.at);
          return;
        }
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        // Taken even with no notes selected: let through, the timeline would delete the clip itself
        handled();
        noteActions.remove();
        return;
      }
      if (selected.size === 0) return;

      const arrows: Record<string, [number, number]> = {
        ArrowLeft: [-gridUnits, 0],
        ArrowRight: [gridUnits, 0],
        ArrowUp: [0, e.shiftKey && !namedRows ? -12 : -1],
        ArrowDown: [0, e.shiftKey && !namedRows ? 12 : 1],
      };
      const delta = arrows[e.key];
      if (!delta) return;
      handled();
      const notes = currentNotes();
      // (Notes an undo took away can still be in the selection: with none of it left, there's nothing to move, and no undo step)
      if (!notes.some((n) => selected.has(n.id))) return;
      let [dUnits] = delta;
      const dRows = delta[1];
      if (dUnits && !gridFits) {
        // A grid the measures don't all start on (a quarter in 7/8): the earliest selected note goes to
        // the next line along, downbeats included, and the rest move with it
        const first = minOf(notes.filter((n) => selected.has(n.id)).map((n) => unitsOf(n.startOffset)));
        dUnits = gridLine(first + (dUnits > 0 ? 1e-3 : -1e-3), dUnits > 0 ? 'ceil' : 'floor') - first;
      }
      // The selection moves one grid step as a block: at the clip's edge it stays put rather than bunching up
      const outside = (n: NoteEvent) => {
        const u = unitsOf(n.startOffset) + dUnits;
        return u < 0 || u > totalUnits - 1e-6;
      };
      if (notes.some((n) => selected.has(n.id) && outside(n))) return;
      const moved = notes.map((n) => {
        if (!selected.has(n.id)) return n;
        const rowIdx = Math.max(0, Math.min(rows.length - 1, rowIndexOf(rows, n.note) + dRows));
        return { ...n, startOffset: (unitsOf(n.startOffset) + dUnits) / UNITS_PER_BAR, note: rows[rowIdx].note };
      });
      // (Up from the top row, down from the bottom one: nothing moves, so no undo step)
      if (sameNotes(notes, moved)) return;
      store.checkpoint();
      store.setClipNotes(clip.id, moved);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, visibleNotes, gridUnits, gridFits, meterMap, rows, totalUnits, clip.id, clip.startBar, clip.lengthBars, namedRows]);

  // Velocity slider edits the selection when there is one, else sets the velocity for new notes
  const selectedVelocity = (() => {
    const sel = visibleNotes.filter((n) => selected.has(n.id));
    return sel.length ? sel.reduce((a, n) => a + n.velocity, 0) / sel.length : null;
  })();
  const onVelocity = (v: number) => {
    setVelocity(v);
    if (!selected.size) return;
    useTimelineStore.getState().setClipNotes(
      clip.id,
      currentNotes().map((n) => (selected.has(n.id) ? { ...n, velocity: v } : n))
    );
  };

  // How often the selected notes play: their shared choice, '' when they differ
  const selectedChance = (() => {
    const ids = [...new Set(visibleNotes.filter((n) => selected.has(n.id)).map(chanceIdOf))];
    return ids.length === 1 ? ids[0] : '';
  })();
  const onChance = (id: string) => {
    if (!selected.size || !NOTE_CHANCES.some((c) => c.id === id)) return;
    const s = useTimelineStore.getState();
    const notes = currentNotes();
    const next = notes.map((n) => (selected.has(n.id) ? withChance(n, id) : n));
    if (sameNotes(notes, next)) return;
    s.checkpoint();
    s.setClipNotes(clip.id, next);
  };

  const select = 'h-7 bg-forge-bg border border-forge-border rounded-md px-1.5 text-forge-text focus:outline-none focus:border-cyan-500';

  return (
    <div data-piano-roll className="border-t-2 bg-forge-panel flex flex-col" style={{ borderTopColor: color }} aria-label="Piano roll">
      {/* Header */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 border-b border-forge-border text-xs font-mono text-forge-muted">
        <div className="flex items-center gap-2">
          <Piano className="w-4 h-4" style={{ color }} />
          <input
            value={clip.name}
            onFocus={nameUndo.focus}
            onBlur={nameUndo.blur}
            onChange={(e) => {
              const name = e.target.value;
              nameUndo.change(() => useTimelineStore.getState().renameClip(clip.id, name));
            }}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
            className="h-7 w-40 bg-transparent border border-transparent hover:border-forge-border focus:border-cyan-500 rounded-md px-2 text-sm font-semibold text-forge-text focus:outline-none"
            aria-label="Clip name"
          />
          <span className="text-[11px]">{trackName}</span>
          <button
            type="button"
            onClick={() => usePianoPanel.getState().setNoteEntry(!noteEntry)}
            aria-pressed={noteEntry}
            title="Type notes in with the computer keyboard (or a MIDI keyboard): each key you play goes in at the cursor, one after another"
            className={`h-7 px-2 flex items-center gap-1.5 rounded-md border text-[11px] ${noteEntry ? 'border-cyan-400/70 bg-cyan-500/15 text-cyan-100' : 'border-forge-border text-forge-text hover:border-forge-borderLight'}`}
          >
            <Keyboard className="w-3.5 h-3.5" /> Type notes
          </button>
        </div>
        <label className="flex items-center gap-1.5">
          GRID
          <select className={select} value={gridUnits} onChange={(e) => setGridUnits(Number(e.target.value))}>
            {GRID_OPTIONS.map((o) => (
              <option key={o.units} value={o.units}>{o.label}</option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1.5">
          NEW NOTE
          <select className={select} value={lengthUnits} onChange={(e) => choosePen(Number(e.target.value))}>
            {(lengthOptions.some((o) => o.units === lengthUnits) ? lengthOptions : [...lengthOptions, { label: lengthLabel(lengthUnits), units: lengthUnits }].sort((a, b) => a.units - b.units)).map((o) => (
              <option key={o.units} value={o.units}>{o.label}</option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1.5" title={selected.size ? 'Velocity of the selected notes' : 'Velocity for new notes'}>
          {selected.size ? `VEL (${selected.size})` : 'VEL'}
          <UndoableRange
            min={0.1}
            max={1}
            step={0.05}
            value={selectedVelocity ?? velocity}
            onValue={onVelocity}
            undoable={selected.size > 0}
            className="w-24 cursor-pointer"
            style={{ accentColor: color }}
          />
          <span className="w-8 tabular-nums text-forge-text">{Math.round((selectedVelocity ?? velocity) * 100)}</span>
        </label>
        {/* (Not on the Drop pad: its moves play every time, as the export writes them) */}
        {!isDropKind(instrument) && (
          <label data-search="chance probability condition every other step" className="flex items-center gap-1.5" title="How often the selected notes play: a chance each time round, or only on some passes of a repeated clip (1st of 2 plays the first time, not the second). Select notes first">
            PLAYS
            <select className={select} value={selectedChance} disabled={!selected.size} onChange={(e) => onChance(e.target.value)}>
              {selectedChance === '' && <option value="">{selected.size ? 'Mixed' : 'Select notes'}</option>}
              {selectedChance === 'custom' && <option value="custom">Custom</option>}
              {NOTE_CHANCES.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
          </label>
        )}
        {INSTRUMENTS[instrument].wobble && (
          <label data-search="wobble" className="flex items-center gap-1.5" title="How fast this clip's notes wobble: one filter sweep per note value (T = triplet), starting again with every note">
            WOBBLE
            <select
              className={select}
              value={clip.wobble ?? DEFAULT_WOBBLE}
              onChange={(e) => useTimelineStore.getState().setClipWobble(clip.id, e.target.value as WobbleRate)}
            >
              {WOBBLE_RATES.map((rate) => (
                <option key={rate} value={rate}>{rate}</option>
              ))}
            </select>
          </label>
        )}
        {!clip.audio && (
          <label data-search="swing feel groove shuffle" className="flex items-center gap-1.5" title="This clip's own swing, in place of the song's: off-beat 8ths or 16ths play late (shuffle = a triplet lilt, hard = dotted)">
            FEEL
            <select
              className={select}
              value={grooveValue(clip.groove)}
              onChange={(e) => e.target.value !== 'rows' && useTimelineStore.getState().setClipGroove(clip.id, FEELS.find((f) => f.id === e.target.value)?.groove ?? null)}
            >
              {FEELS.map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
              {grooveValue(clip.groove) === 'rows' && <option value="rows">{clip.groove?.feel ? 'The groove feel\u2019s' : 'Per-row groove (GROOVE…)'}</option>}
            </select>
          </label>
        )}
        {!clip.audio && <GrooveFeelPicker clip={clip} className={select} />}
        {!clip.audio && !namedRows && <ChordGlidePicker clip={clip} glides={glides} instrumentName={INSTRUMENTS[instrument]?.name ?? 'This instrument'} />}
        {!clip.audio && isDrumKind(instrument) && <DrumGroovePanel clip={clip} rows={drumRowsOf(instrument)} />}
        {!clip.audio && isDrumKind(instrument) && (
          <button
            type="button"
            data-search="dice roll beat again variation"
            onClick={() => rollClipDrums(clip.id)}
            title="Roll the beat again in its style: new hats and percussion (some of them playing only half the time), the same kick and snare. Undo brings the old one back"
            className="h-7 px-2 flex items-center gap-1.5 rounded-md border border-forge-border text-[11px] text-forge-text hover:border-forge-borderLight"
          >
            <Dices className="w-3.5 h-3.5" /> Roll beat
          </button>
        )}
        {!namedRows && (
          <label data-search="scale" className="flex items-center gap-1.5" title="Shade the notes outside a key; clicks land on the key's notes">
            SCALE
            <select
              className={select}
              aria-label="Scale root"
              value={scale?.root ?? 0}
              onChange={(e) => setScale({ id: scale?.id ?? 'major', root: Number(e.target.value) })}
              title={scale ? undefined : 'Pick a key: it turns the scale on (major; pick minor or another beside it)'}
            >
              {ROOT_NAMES.map((n, i) => (
                <option key={n} value={i}>{n}</option>
              ))}
            </select>
            <select
              className={select}
              aria-label="Scale"
              value={scale?.id ?? 'off'}
              onChange={(e) => setScale(e.target.value === 'off' ? null : { root: scale?.root ?? 0, id: e.target.value as ScaleId })}
            >
              <option value="off">Off</option>
              {(Object.keys(SCALES) as ScaleId[]).map((id) => (
                <option key={id} value={id}>{SCALES[id].name}</option>
              ))}
            </select>
          </label>
        )}
        {!namedRows && (
          <label data-search="chord" className="flex items-center gap-1.5" title="A click adds a whole chord from the note you click">
            CHORD
            <select className={select} value={chord} onChange={(e) => setChord(e.target.value as ChordId)}>
              {(Object.keys(CHORDS) as ChordId[]).map((id) => (
                <option key={id} value={id}>{CHORDS[id].name}</option>
              ))}
            </select>
          </label>
        )}
        {canNotate && (
          <label data-search="notation" className="flex items-center gap-1.5 cursor-pointer" title="Show the clip as sheet music (notes on staves), to read, print or save as MusicXML">
            <input type="checkbox" checked={notation} onChange={(e) => setNotation(e.target.checked)} className="accent-cyan-500" />
            NOTATION
          </label>
        )}
        {(isDrumKind(instrument) || isRackKind(instrument)) && (
          <label data-search="steps" className="flex items-center gap-1.5 cursor-pointer" title="Step sequencer: a click turns a hit on or off in that GRID step (Shift-click: an accent). Alt-click: add and drag notes as usual. Off: always add and drag.">
            <input type="checkbox" checked={stepMode} onChange={(e) => setStepMode(e.target.checked)} className="accent-cyan-500" />
            STEPS
          </label>
        )}
        <label data-search="tools" className="flex items-center gap-1.5" title={selected.size ? 'Change the selected notes' : 'Change all the notes in this clip (select some to change only those)'}>
          TOOLS
          <ActionSelect className={select} onAction={(id) => applyTool(id as ToolId)}>
            <option value="">{selected.size ? `${selected.size} selected…` : 'All notes…'}</option>
            {TOOLS.filter((t) => (namedRows ? t.drums : t.id !== 'fitScale' || scale)).map((t) => (
              <option key={t.id} value={t.id}>{t.label}</option>
            ))}
          </ActionSelect>
        </label>
        {!namedRows && (
          <button
            type="button"
            data-search="dive pitch drop slide"
            disabled={!selected.size}
            onClick={() => {
              bendNotice();
              applyTool('dive');
            }}
            title={`Dive: the selected notes start an octave up and fall to their pitch over a 16th${bends === 'no' ? ` (this instrument doesn't bend: they'd play at their own pitch)` : ''}. Alt-drag a note to slide it to another pitch by its end`}
            className="h-7 px-2 flex items-center gap-1.5 rounded-md border border-forge-border text-[11px] text-forge-text hover:border-forge-borderLight disabled:opacity-40"
          >
            Dive
          </button>
        )}
        <button
          type="button"
          data-search="step lanes macro steps timbre per step sequence"
          onClick={() => setStepsOpen((o) => !o || !!clip.stepLanes?.length)}
          aria-pressed={stepsH > 0}
          title="Step lanes: a row of steps under the notes, each holding a value for one of the track's settings (a Fledge Synth macro, the Filter cutoff...), so the sound changes on every 16th"
          className={`h-7 px-2 flex items-center gap-1.5 rounded-md border text-[11px] ${stepsH > 0 ? 'border-cyan-400/70 bg-cyan-500/15 text-cyan-100' : 'border-forge-border text-forge-text hover:border-forge-borderLight'}`}
        >
          Step lanes
        </button>
        <RollPainter drums={namedRows} range={INSTRUMENTS[instrument].range} selected={selected.size} onApply={applyTool} />
        {!namedRows && (
          <label data-search="ghosts" className="flex items-center gap-1.5 cursor-pointer" title="Show the other tracks' notes at these bars, faintly, behind this clip's">
            <input type="checkbox" checked={ghosts} onChange={(e) => setGhosts(e.target.checked)} className="accent-cyan-500" />
            GHOSTS
          </label>
        )}
        <div className="flex items-center gap-1.5">
          <button type="button" title="Zoom out" onClick={() => setStepW((w) => Math.max(10, w - 6))} className="hover:text-forge-text">
            <ZoomOut className="w-4 h-4" />
          </button>
          <button type="button" title="Zoom in" onClick={() => setStepW((w) => Math.min(60, w + 6))} className="hover:text-forge-text">
            <ZoomIn className="w-4 h-4" />
          </button>
        </div>
        <span className="hidden xl:inline text-[11px]">
          {stepping ? 'Click a step to turn a hit on or off • Shift-click: an accent • Alt-drag: move notes as usual' : 'Click to add (drag right to stretch it) • drag a note to move • drag right edge to resize • Alt-drag a note up or down: slide • right-click to delete • arrows nudge • Ctrl+C / X / V / D: copy, cut, paste, duplicate notes'}
        </span>
        <button
          type="button"
          onClick={() => useTimelineStore.getState().closeEditor()}
          className="ml-auto flex items-center gap-1 text-forge-muted hover:text-forge-text"
          title="Close editor (Esc)"
        >
          <X className="w-4 h-4" /> Close
        </button>
      </div>

      {!clip.audio && (
        <ChordRiffBar
          clip={clip}
          instrument={instrument}
          scale={scale}
          gridBars={gridUnits / UNITS_PER_BAR}
          noteBars={lengthUnits / UNITS_PER_BAR}
          velocity={velocity}
          selected={selected}
          pitched={!namedRows}
          selectNotes={(ids) => setSelected(new Set(ids))}
          apply={(next, select, name) => {
            const store = useTimelineStore.getState();
            const named = (clips: readonly Clip[]) => (name ? namedForChills(clips, useTimelineStore.getState().tracks, clip.id, name) : clips);
            // (Nothing changed: no undo step)
            if (sameNotes(currentNotes(), next) && named(store.clips) === store.clips) return;
            const done = editStep(() => {
              store.setClipNotes(clip.id, next);
              // (the name in the same step, linked clips' too)
              if (name) nameAfterChills(clip.id, name);
              return true;
            }, false);
            if (!done) return;
            setSelected(new Set(select ?? []));
            // Rows grow to fit notes past them
            const needed = rowsFor(instrument, next, slicer);
            if (!namedRows && needed.length > rows.length) setRows(needed);
          }}
        />
      )}
      {notation && fullTrack && <NotationView clip={clip} track={fullTrack} scale={scale} />}
      {/* Body */}
      <div ref={scrollRef} className={`relative overflow-auto select-none ${notation ? 'hidden' : ''}`} style={{ maxHeight: 340 + stepsH }}>
        <div className="relative" style={{ width: KEY_W + gridW, height: RULER_H + gridH + (isDrums ? 0 : EXPRESSION_LANE_H) + stepsH }}>
          {/* Ruler */}
          <div
            className="sticky top-0 z-20 flex bg-forge-panel border-b border-forge-border cursor-pointer"
            style={{ height: RULER_H, width: KEY_W + gridW }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              const r = gridRef.current!.getBoundingClientRect();
              const units = Math.max(0, (e.clientX - r.left) / unitW);
              useTimelineStore.getState().seek(clip.startBar + units / UNITS_PER_BAR);
            }}
            title="Click to move the playhead"
          >
            <div className="sticky left-0 z-10 shrink-0 bg-forge-panel border-r border-forge-border" style={{ width: KEY_W }} />
            <div
              className="relative"
              style={{
                width: gridW,
                // Ticks along the bottom at the grid's spacing
                backgroundImage: fineLines ? 'none' : lines(lineUnits, 'rgba(255,255,255,0.18)'),
                backgroundSize: '100% 4px',
                backgroundPosition: 'left bottom',
                backgroundRepeat: 'no-repeat',
              }}
            >
              {fineLines && <GridTicks at={fineLines} pxPerBar={UNITS_PER_BAR * unitW} width={gridW} height={RULER_H} from={RULER_H - 4} color="rgba(255,255,255,0.18)" />}
              {beatMarks.map(({ at, bar, beat }) => (
                <span
                  key={at}
                  className={`absolute top-[3px] text-[10px] font-mono tabular-nums ${beat === 1 ? 'text-forge-text' : 'text-forge-muted/70'}`}
                  style={{ left: at * unitW + 3 }}
                >
                  {bar}.{beat}
                </span>
              ))}
            </div>
          </div>

          <div className="flex">
            {/* Keyboard / drum names */}
            <div className="sticky left-0 z-10 shrink-0 border-r border-forge-border" style={{ width: KEY_W }}>
              {rows.map((r) => (
                <button
                  key={r.note}
                  type="button"
                  // An FX row plays a bar of its effect: a riser an 8th long is just a blip; a slice plays a half note of itself
                  onPointerDown={() => void preview(clip.trackId, [{ note: r.note, duration: isFxKind(instrument) ? '1m' : isSlicerKind(instrument) ? '2n' : '8n', velocity }])}
                  className={`w-full flex items-center justify-end pr-1.5 border-b border-black/40 text-[9px] font-mono ${
                    namedRows
                      ? 'bg-forge-panelLight text-forge-text text-[10px] hover:bg-forge-border'
                      : r.black
                        ? 'bg-zinc-800 text-zinc-400 hover:bg-zinc-700'
                        : 'bg-zinc-200 text-zinc-600 hover:bg-white'
                  }`}
                  style={{ height: rowH }}
                  title={stepping ? `Hear ${r.label} (this is its name: click the steps to the right to add hits)` : `Preview ${r.label}`}
                >
                  {stepping && <span className="mr-auto pl-1 text-[9px] opacity-60" aria-hidden>▶</span>}
                  {namedRows || r.label !== r.note || (r.note.startsWith('C') && !r.note.startsWith('C#')) ? r.label : ''}
                </button>
              ))}
            </div>

            {/* Grid */}
            <div
              ref={gridRef}
              className="relative cursor-crosshair touch-none"
              style={{ width: gridW, height: gridH }}
              onPointerDown={onGridPointerDown}
              onPointerMove={trackHover}
              onPointerLeave={() => setHoverCell(null)}
            >
              {hoverCell &&
                hoverCell.rows.map((r) => (
                  <div
                    key={r}
                    data-draw-ghost
                    className={`absolute pointer-events-none rounded-[3px] border z-[5] ${stepping ? 'border-cyan-300/80 bg-cyan-300/15' : 'border-dashed border-cyan-300/70 bg-cyan-300/10'}`}
                    style={{ left: hoverCell.unit * unitW, width: hoverCell.len * unitW, top: r * rowH, height: rowH }}
                  />
                ))}
              {rows.map((r, i) => {
                // With a scale: notes outside it darker, its root lit
                const m = scale && !namedRows ? midiOf(r.note) : NaN;
                const outside = Number.isFinite(m) && !inScale(m, scale!);
                const root = Number.isFinite(m) && (((m - scale!.root) % 12) + 12) % 12 === 0;
                return (
                  <div
                    key={r.note}
                    className={`absolute left-0 right-0 border-b border-black/30 ${outside ? 'bg-black/55' : root ? 'bg-cyan-400/[0.09]' : r.black ? 'bg-black/25' : 'bg-white/[0.03]'}`}
                    style={{ top: i * rowH, height: rowH }}
                  />
                );
              })}
              {ghostNotes.map((g) => {
                const idx = rowIndexOf(rows, g.note);
                if (idx < 0) return null;
                return (
                  <div
                    key={g.key}
                    className="absolute rounded-[3px] border pointer-events-none"
                    style={{ left: unitsOf(g.start) * unitW + 1, width: Math.max(3, unitsOf(g.length) * unitW - 2), top: idx * rowH + 3, height: rowH - 6, borderColor: g.color, opacity: 0.35 }}
                  />
                );
              })}
              <div
                className="absolute inset-0 pointer-events-none"
                style={{
                  // Bar, beat and grid lines, lined up with the song, not the clip start
                  backgroundImage: meterLines
                    ? fineLines
                      ? 'none'
                      : lines(lineUnits, 'rgba(255,255,255,0.05)')
                    : [
                        lines(UNITS_PER_BAR, 'rgba(255,255,255,0.28)'),
                        lines(UNITS_PER_BEAT, 'rgba(255,255,255,0.12)'),
                        lines(lineUnits, 'rgba(255,255,255,0.05)'),
                      ].join(', '),
                }}
              />
              {fineLines && <GridTicks at={fineLines} pxPerBar={UNITS_PER_BAR * unitW} width={gridW} height={gridH} color="rgba(255,255,255,0.05)" />}
              {meterLines && <MeterGridLines lines={meterLines} pxPerBar={UNITS_PER_BAR * unitW} width={gridW} height={gridH} />}

              {visibleNotes.map((n) => {
                const idx = rowIndexOf(rows, n.note);
                if (idx < 0) return null;
                const start = unitsOf(n.startOffset);
                const len = Math.min(totalUnits - start, noteUnits(n));
                const width = Math.max(4, len * unitW - 2);
                const isSel = selected.has(n.id);
                // A note that plays only some of the time: hollower, dashed, with its mark
                const mark = isConditional(n) ? chanceMark(n) : '';
                return (
                  <div
                    key={n.id}
                    data-note-id={n.id}
                    className={`absolute rounded-[3px] border cursor-grab ${isSel ? 'border-white ring-1 ring-white/80 z-10' : mark ? 'border-white/70 border-dashed' : 'border-black/50'}`}
                    style={{
                      left: start * unitW + 1,
                      width,
                      top: idx * rowH + 1,
                      height: rowH - 2,
                      backgroundColor: color,
                      opacity: (0.4 + n.velocity * 0.6) * (mark ? 0.6 : 1),
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      deleteNote(n.id);
                    }}
                    title={`${namedRows ? rows[idx].label : n.note} • velocity ${Math.round(n.velocity * 100)}${mark ? ` • plays ${mark}` : ''}`}
                  >
                    {mark && width > 30 && rowH >= 10 && <span className="absolute left-1 top-1/2 -translate-y-1/2 text-[9px] leading-none font-mono text-white pointer-events-none">{mark}</span>}
                    <div className="absolute right-0 top-0 bottom-0 cursor-ew-resize" style={{ width: edgeOf(width) }} />
                  </div>
                );
              })}

              {/* Each note's own bend (a slide, a dive) as a line from its pitch to where it bends */}
              {!namedRows && (
                <svg className="absolute inset-0 pointer-events-none z-[11]" width={gridW} height={gridH} aria-hidden>
                  {visibleNotes.map((n) => {
                    if (!n.expr?.bend?.some((p) => p.value !== 0)) return null;
                    const idx = rowIndexOf(rows, n.note);
                    if (idx < 0) return null;
                    const start = unitsOf(n.startOffset);
                    const len = Math.min(totalUnits - start, noteUnits(n));
                    const bars = durationToBars(n.duration);
                    const pts = Array.from({ length: 33 }, (_, k) => {
                      const at = (bars * Math.min(len, noteUnits(n)) * k) / (32 * noteUnits(n));
                      return `${((start + (len * k) / 32) * unitW).toFixed(1)},${((idx - noteValueAt(n.expr!.bend, at, 'bend')) * rowH + rowH / 2).toFixed(1)}`;
                    });
                    return <polyline key={n.id} points={pts.join(' ')} fill="none" stroke={bends === 'no' ? 'rgba(255,255,255,0.35)' : 'rgb(250,204,21)'} strokeWidth={2} strokeDasharray={bends === 'no' ? '3 3' : undefined} strokeLinecap="round" />;
                  })}
                </svg>
              )}
              {/* Glide between chords: a line from each note into the note it glides to (yellow where the instrument glides) */}
              {!namedRows && glidePairList.length > 0 && (
                <svg data-glide-lines="" className="absolute inset-0 pointer-events-none z-[11]" width={gridW} height={gridH} aria-hidden>
                  {glidePairList.map((p) => {
                    const a = rowIndexOf(rows, p.from.note);
                    const b = rowIndexOf(rows, p.to.note);
                    if (a < 0 || b < 0) return null;
                    const x = unitsOf(p.at) * unitW;
                    // (as long as the glide, at the song's tempo there; never shorter than a few pixels)
                    const ms = p.bass ? (clip.glide!.bassMs ?? clip.glide!.ms) : clip.glide!.ms;
                    const bars = ms / 1000 / (240 / tempoAt(clip.startBar + p.at, songTempo(useTimelineStore.getState())));
                    const w = Math.max(8, unitsOf(bars) * unitW);
                    const y0 = a * rowH + rowH / 2;
                    const y1 = b * rowH + rowH / 2;
                    const x0 = Math.max(0, x - 4);
                    return <path key={`${p.from.id}>${p.to.id}`} data-glide={`${p.from.note}>${p.to.note}`} d={`M${x0.toFixed(1)},${y0.toFixed(1)} C${(x0 + w / 2).toFixed(1)},${y0.toFixed(1)} ${(x0 + w / 2).toFixed(1)},${y1.toFixed(1)} ${(x0 + w).toFixed(1)},${y1.toFixed(1)}`} fill="none" stroke={glides ? 'rgb(250,204,21)' : 'rgba(255,255,255,0.35)'} strokeWidth={2} strokeDasharray={glides ? undefined : '3 3'} strokeLinecap="round" />;
                  })}
                </svg>
              )}
              <GridPlayhead startBar={clip.startBar} stepW={stepW} gridW={gridW} />
              {noteEntry && (
                <>
                  {/* Where the next note goes: a faint slot the note's length from the cursor, the hovered key's row outlined */}
                  <div className="absolute top-0 bottom-0 pointer-events-none bg-cyan-300/[0.06] z-[4]" style={{ left: entryAt * unitW, width: Math.max(0, Math.min(lengthUnits, totalUnits - entryAt)) * unitW }} />
                  {(() => {
                    if (pianoHover === null) return null;
                    const track = useTimelineStore.getState().tracks.find((t) => t.id === clip.trackId);
                    const idx = rowIndexOf(rows, noteNameOn(pianoHover, track));
                    return idx < 0 ? null : (
                      <div
                        data-entry-ghost
                        className="absolute pointer-events-none rounded-[3px] border border-dashed border-cyan-300/80 bg-cyan-300/15 z-[5]"
                        style={{ left: entryAt * unitW, width: Math.max(1, Math.min(lengthUnits, totalUnits - entryAt)) * unitW, top: idx * rowH, height: rowH }}
                      />
                    );
                  })()}
                </>
              )}
              {noteEntry && (
                <div
                  data-entry-cursor
                  className="absolute top-0 bottom-0 w-[2px] bg-cyan-300 pointer-events-none z-20 shadow-[0_0_6px_rgba(103,232,249,0.8)]"
                  style={{ left: entryAt * unitW }}
                />
              )}
            </div>
          </div>
          {/* Step lanes, then pitch bend, mod wheel and sustain pedal (not for drums and FX), pinned under the notes */}
          <div className="sticky bottom-0 z-20">
            <StepLanes clip={clip} track={fullTrack} keyWidth={KEY_W} barW={UNITS_PER_BAR * unitW} color={color} open={stepsOpen} onClose={() => setStepsOpen(false)} />
            {!isDrums && <ExpressionLane clip={clip} keyWidth={KEY_W} barW={UNITS_PER_BAR * unitW} snap={(at) => snapUnits(at * UNITS_PER_BAR) / UNITS_PER_BAR} note={selected.size === 1 ? clip.notes.find((n) => selected.has(n.id)) : undefined} focus={laneFocus} />}
          </div>
        </div>
      </div>
    </div>
  );
};
