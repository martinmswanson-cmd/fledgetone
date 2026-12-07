/**
 * The parametric EQ, drawn: the curve the bands make (exactly what the filters do), the sound
 * behind it while the song plays (laid out as hearing spaces pitches, with its peaks held a
 * moment), and a dot per band to drag. Drag a dot sideways for its frequency and up or down for
 * its gain; the mouse wheel over it changes its width (Q). Double-click empty space to add a band
 * there, right-click a dot to remove it. Cuts can be made steeper, and a tilt band leans the whole
 * sound darker or brighter. The same editor is a track's Pro EQ (with a Pre / Post spectrum and a
 * band listen) and the master EQ.
 */
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AudioLines, Headphones, Maximize2, Plus, Trash2 } from 'lucide-react';
import { useTimelineStore } from '../../store/timelineStore';
import { useUiStore } from '../../store/uiStore';
import type { PeqBand, PeqSettings, PeqSlope, PeqType, Track } from '../../store/timelineTypes';
import { defaultPeqBands, defaultTrackFx, PEQ_GAIN_MAX, PEQ_MAX_BANDS, PEQ_Q_MAX, PEQ_Q_MIN, PEQ_SLOPES, PEQ_TYPES } from '../../store/timelineTypes';
import { bandDb, hasGain, hasQ, hasSlope, logFrequencies, peqDb } from '../../audio/peq';
import { listenPeqBand, liveTrackInputSpectrum, liveTrackSpectrum, onPeqListen, peqListening } from '../../audio/liveTracks';
import { readMasterBins, watchMasterSpectrum } from '../../audio/masterSpectrum';
import { spectrumColumns } from '../../audio/analyserMath';
import { liveMix } from '../../audio/engine';
import { InsertPanel } from './InsertFx';
import { UndoableRange } from '../UndoableRange';
import { roundedKeyStep } from '../keyboard';

/** A band's frequency from the slider: whole hertz up high, tenths down low, where a step of the slider is under 1 Hz (so the arrow keys move it). */
const fineHz = (hz: number): number => (hz < 1000 ? Math.round(hz * 10) / 10 : Math.round(hz));
/** The Q slider: the natural log of Q, kept in hundredths */
const qOf = (v: number) => Math.round(Math.exp(v) * 100) / 100;
/** (Under a Q of about 0.7 the slider's step is less than a hundredth: an arrow key goes to the next one) */
const qKeyStep = (v: number, dir: 1 | -1) => roundedKeyStep(v, dir, 0.01, qOf, Math.log, 0.01);

const F_LO = 20;
const F_HI = 20000;
const DB_RANGE = 24;
const TYPE_LABEL: Record<PeqType, string> = { lowcut: 'Low cut', lowshelf: 'Low shelf', bell: 'Bell', notch: 'Notch', highshelf: 'High shelf', highcut: 'High cut', tilt: 'Tilt' };
const BAND_COLORS = ['#f43f5e', '#f59e0b', '#22c55e', '#06b6d4', '#8b5cf6', '#ec4899', '#84cc16', '#38bdf8'];
/** The spectrum's range: -100 dBFS at the bottom to -20 at the top */
const SPEC_FLOOR = -100;
const SPEC_SPAN = 80;
/** How fast a held peak falls, dB a frame (about 15 dB a second) */
const PEAK_FALL = 0.25;

const fmtHz = (hz: number) => (hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 1 : 2)} kHz` : `${Math.round(hz)} Hz`);
const fmtDb = (db: number) => `${db > 0 ? '+' : ''}${db.toFixed(1)} dB`;

/** Pixels to frequency and gain, and back, for a graph `width` by `height`. */
function scales(width: number, height: number) {
  return {
    xOf: (hz: number) => (Math.log(hz / F_LO) / Math.log(F_HI / F_LO)) * width,
    hzOf: (x: number) => Math.max(F_LO, Math.min(F_HI, F_LO * (F_HI / F_LO) ** (x / width))),
    yOf: (db: number) => height / 2 - (Math.max(-DB_RANGE, Math.min(DB_RANGE, db)) / DB_RANGE) * (height / 2 - 6),
    dbOf: (y: number) => Math.max(-DB_RANGE, Math.min(DB_RANGE, ((height / 2 - y) / (height / 2 - 6)) * DB_RANGE)),
  };
}

/** Device pixels per CSS pixel (2 or more on a high-DPI screen). */
const pixelRatio = () => Math.min(3, window.devicePixelRatio || 1);

/** Where the spectrum behind the curve comes from: `post` always, `pre` (the sound before the effects) for a track. */
interface SpectrumSource {
  post: (out: Float32Array) => number;
  pre?: (out: Float32Array) => number;
  /** What the Post view shows, for its tooltip */
  postAbout: string;
  /** Called while the spectrum is shown; returns a function to call when it stops (the master's analyser is made only then) */
  watch?: () => () => void;
}

interface PeqEditorProps {
  peq: PeqSettings;
  /** The curve's colour (the track's) */
  color: string;
  /** The bands as the song has them now (a drag reads them afresh on every move) */
  latest: () => PeqBand[];
  /** Change the bands (the caller's undo steps are taken here: see recorded) */
  setBands: (bands: PeqBand[]) => void;
  spectrum: SpectrumSource;
  /** A track's EQ: its id, for the band listen. None for the master. */
  trackId?: string;
  height?: number;
  big?: boolean;
}

/** The band heard alone now (see listenPeqBand), as a React value. */
const useListening = () => useSyncExternalStore(onPeqListen, peqListening);

export const PeqEditor: React.FC<PeqEditorProps> = ({ peq, color, latest, setBands, spectrum, trackId, height = 150, big = false }) => {
  const bands = peq.bands;
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(300);
  const [selected, setSelected] = useState(2);
  const [view, setView] = useState<'post' | 'pre'>('post');
  const isPlaying = useTimelineStore((s) => s.isPlaying);
  const sel = bands[selected] ? selected : bands.length - 1;
  const listening = useListening();
  const listenHere = !!trackId && listening?.trackId === trackId;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.max(200, el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const { xOf, hzOf, yOf, dbOf } = useMemo(() => scales(width, height), [width, height]);

  const update = (i: number, patch: Partial<PeqBand>) => setBands(bands.map((b, k) => (k === i ? { ...b, ...patch } : b)));
  /** A change of its own undo step (the band's switch and shape: the sliders are UndoableRanges) */
  const recorded = (change: () => void) => {
    useTimelineStore.getState().checkpoint();
    change();
  };
  const wheelAt = useRef(0);

  // The band listen follows the band as it's moved, and stops when another band is picked, the
  // editor shows another track or closes (Stop, a deleted track and a new instrument stop it too:
  // see liveTracks.ts)
  // (Only the editor the listen was started in stops it: the same track's EQ can be open in the
  // Inspector and in the bottom panel at once, each with a band of its own picked)
  const listenBand = listenHere ? bands[listening!.index] : undefined;
  const startedHere = useRef(false);
  useEffect(() => {
    if (!listenHere) startedHere.current = false;
  }, [listenHere]);
  useEffect(() => {
    if (trackId && listenHere && listenBand) listenPeqBand(trackId, listenBand, listening!.index);
  }, [trackId, listenHere, listenBand, listening]);
  useEffect(() => {
    if (trackId && listenHere && startedHere.current && listening!.index !== sel) listenPeqBand(trackId, null);
  }, [trackId, listenHere, listening, sel]);
  useEffect(
    () => () => {
      if (trackId && startedHere.current && peqListening()?.trackId === trackId) listenPeqBand(trackId, null);
      startedHere.current = false;
    },
    [trackId]
  );

  // The total curve and the selected band's own shape
  const freqs = useMemo(() => logFrequencies(Math.max(60, Math.round(width / 3))), [width]);
  const curve = useMemo(() => freqs.map((f, i) => `${i ? 'L' : 'M'}${xOf(f).toFixed(1)},${yOf(peqDb(bands, f)).toFixed(1)}`).join(''), [freqs, bands, xOf, yOf]);
  const own = useMemo(() => {
    const b = bands[sel];
    if (!b?.on) return '';
    return `${freqs.map((f, i) => `${i ? 'L' : 'M'}${xOf(f).toFixed(1)},${yOf(bandDb(b, f)).toFixed(1)}`).join('')}L${width},${height / 2}L0,${height / 2}Z`;
  }, [freqs, bands, sel, width, height, xOf, yOf]);

  // The live spectrum behind the curve (only while playing): the loudest bin under each pixel
  // (analyserMath.ts), filled, and the peaks held a moment above it as a line
  const read = view === 'pre' && spectrum.pre ? spectrum.pre : spectrum.post;
  const watch = spectrum.watch;
  useEffect(() => {
    const c = canvas.current;
    if (!c || !isPlaying) {
      const ctx = c?.getContext('2d');
      ctx?.setTransform(1, 0, 0, 1, 0, 0);
      ctx?.clearRect(0, 0, c!.width, c!.height);
      return;
    }
    const stop = watch?.();
    const data = new Float32Array(4096);
    const columns = new Float32Array(Math.max(1, Math.round(width / 2)));
    const held = new Float32Array(columns.length).fill(SPEC_FLOOR);
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const ctx = c.getContext('2d');
      const bins = read(data);
      if (!ctx || !bins) return;
      const rate = liveMix.bus.context.sampleRate;
      spectrumColumns(data, bins, rate, columns);
      const level = (db: number) => Math.max(0, Math.min(1, (db - SPEC_FLOOR) / SPEC_SPAN));
      const step = width / columns.length;
      // (Drawn in CSS pixels on a backing store the screen's pixel ratio times bigger: sharp on high-DPI screens)
      ctx.setTransform(c.width / width, 0, 0, c.height / height, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.beginPath();
      ctx.moveTo(0, height);
      for (let i = 0; i < columns.length; i++) {
        held[i] = Math.max(columns[i], held[i] - PEAK_FALL);
        ctx.lineTo((i + 0.5) * step, height * (1 - level(columns[i])));
      }
      ctx.lineTo(width, height);
      ctx.closePath();
      ctx.fillStyle = `${color}38`;
      ctx.fill();
      ctx.beginPath();
      for (let i = 0; i < held.length; i++) ctx[i ? 'lineTo' : 'moveTo']((i + 0.5) * step, height * (1 - level(held[i])));
      ctx.strokeStyle = `${color}80`;
      ctx.lineWidth = 1;
      ctx.stroke();
    };
    draw();
    return () => {
      cancelAnimationFrame(raf);
      stop?.();
    };
  }, [isPlaying, read, watch, color, width, height]);

  const local = (e: { clientX: number; clientY: number }) => {
    const r = wrap.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const nodeY = (b: PeqBand) => (hasGain(b.type) ? yOf(b.type === 'tilt' ? b.gain / 2 : b.gain) : yOf(peqDb(bands, b.freq)));

  const drag = (e: React.PointerEvent, i: number) => {
    e.preventDefault();
    e.stopPropagation();
    setSelected(i);
    const b0 = bands[i];
    const start = local(e);
    const x0 = xOf(b0.freq);
    const y0 = hasGain(b0.type) ? nodeY(b0) : 0;
    let committed = false;
    let moved = false;
    const move = (ev: PointerEvent) => {
      const p = local(ev);
      const dx = p.x - start.x;
      const dy = p.y - start.y;
      // A click (a wobble under 3 px) only selects the band: its frequency, gain and on stay as they are
      if (!moved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      moved = true;
      const fine = ev.shiftKey ? 0.2 : 1;
      // (An axis the pointer is back at its start on keeps its value, unrounded)
      const freq = dx === 0 ? b0.freq : Math.round(hzOf(x0 + dx * fine));
      const patch: Partial<PeqBand> = { freq, on: true };
      // (A tilt's dot sits at half its gain, the level of its highs: up makes it brighter)
      if (hasGain(b0.type)) patch.gain = dy === 0 ? b0.gain : Math.max(-PEQ_GAIN_MAX, Math.min(PEQ_GAIN_MAX, Math.round(dbOf(y0 + dy * fine) * (b0.type === 'tilt' ? 2 : 1) * 10) / 10));
      const now = latest();
      const was = now[i];
      if (!was || (was.freq === patch.freq && was.on && (patch.gain === undefined || was.gain === patch.gain))) return;
      // The undo step comes with the first change, so a click on a band leaves the history alone
      if (!committed) {
        committed = true;
        useTimelineStore.getState().checkpoint();
      }
      setBands(now.map((b, k) => (k === i ? { ...b, ...patch } : b)));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const addAt = (e: React.MouseEvent) => {
    if (bands.length >= PEQ_MAX_BANDS) {
      // Full: reuse a band that's off
      const free = bands.findIndex((b) => !b.on);
      if (free < 0) return;
      const p = local(e);
      useTimelineStore.getState().checkpoint();
      setBands(bands.map((b, k) => (k === free ? { on: true, type: 'bell', freq: Math.round(hzOf(p.x)), gain: Math.round(dbOf(p.y) * 10) / 10, q: 1 } : b)));
      setSelected(free);
      return;
    }
    const p = local(e);
    useTimelineStore.getState().checkpoint();
    setBands([...bands, { on: true, type: 'bell', freq: Math.round(hzOf(p.x)), gain: Math.round(dbOf(p.y) * 10) / 10, q: 1 }]);
    setSelected(bands.length);
  };

  const remove = (i: number) => {
    useTimelineStore.getState().checkpoint();
    setBands(bands.filter((_, k) => k !== i));
    setSelected(Math.max(0, i - 1));
  };

  const b = bands[sel];
  const grid = [50, 100, 200, 500, 1000, 2000, 5000, 10000];
  const viewButton = (v: 'post' | 'pre', label: string, title: string) => (
    <button
      type="button"
      role="radio"
      aria-checked={view === v}
      onClick={() => setView(v)}
      title={title}
      className={`px-1.5 py-0.5 rounded text-[9px] font-mono ${view === v ? 'bg-white/15 text-forge-text' : 'text-forge-muted hover:text-forge-text'}`}
    >
      {label}
    </button>
  );

  return (
    <div className={`flex flex-col gap-2 ${peq.on ? '' : 'opacity-60'}`}>
      <div
        ref={wrap}
        className="relative rounded-md overflow-hidden bg-black/60 border border-forge-border cursor-crosshair select-none"
        style={{ height }}
        onDoubleClick={addAt}
        onWheel={(e) => {
          if (!b || !hasQ(b.type)) return;
          e.preventDefault();
          // A turn of the wheel (notches less than a second apart) is one undo step
          if (performance.now() - wheelAt.current > 800) useTimelineStore.getState().checkpoint();
          wheelAt.current = performance.now();
          update(sel, { q: Math.max(PEQ_Q_MIN, Math.min(PEQ_Q_MAX, Math.round(b.q * (e.deltaY < 0 ? 1.12 : 1 / 1.12) * 100) / 100)) });
        }}
        title="Drag a dot: frequency and gain (Shift: fine). Wheel: width. Double-click: add a band. Right-click a dot: remove it."
        aria-label="Parametric EQ curve"
      >
        <canvas ref={canvas} width={Math.round(width * pixelRatio())} height={Math.round(height * pixelRatio())} style={{ width, height }} className="absolute inset-0" />
        <svg width={width} height={height} className="absolute inset-0">
          {grid.map((f) => (
            <g key={f}>
              <line x1={xOf(f)} x2={xOf(f)} y1={0} y2={height} stroke="white" strokeOpacity={0.07} />
              <text x={xOf(f) + 2} y={height - 3} fontSize={9} fill="white" fillOpacity={0.35}>
                {f >= 1000 ? `${f / 1000}k` : f}
              </text>
            </g>
          ))}
          {[-18, -12, -6, 6, 12, 18].map((d) => (
            <line key={d} x1={0} x2={width} y1={yOf(d)} y2={yOf(d)} stroke="white" strokeOpacity={0.05} />
          ))}
          <line x1={0} x2={width} y1={height / 2} y2={height / 2} stroke="white" strokeOpacity={0.18} />
          {own && <path d={own} fill={BAND_COLORS[sel % BAND_COLORS.length]} fillOpacity={0.18} />}
          <path d={curve} fill="none" stroke={color} strokeWidth={2} />
          {bands.map((band, i) => (
            <g key={i}>
              <circle
                cx={xOf(band.freq)}
                cy={nodeY(band)}
                r={i === sel ? 7 : 5.5}
                fill={band.on ? BAND_COLORS[i % BAND_COLORS.length] : '#3f3f46'}
                stroke={i === sel ? 'white' : '#0b0f14'}
                strokeWidth={1.5}
                className="cursor-grab"
                onPointerDown={(e) => drag(e, i)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  update(i, { on: !band.on });
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  remove(i);
                }}
              >
                <title>{`${TYPE_LABEL[band.type]} ${fmtHz(band.freq)}${hasGain(band.type) ? ` ${fmtDb(band.gain)}` : ''}${hasSlope(band.type) ? ` ${band.slope ?? 12} dB/oct` : ''}${band.on ? '' : ' (off)'}`}</title>
              </circle>
              <text x={xOf(band.freq)} y={nodeY(band) + 3} fontSize={8} textAnchor="middle" fill="black" pointerEvents="none">
                {i + 1}
              </text>
            </g>
          ))}
        </svg>
        <div className="absolute top-1 right-1 flex items-center gap-0.5 rounded bg-black/50 px-0.5" role="radiogroup" aria-label="Spectrum">
          {spectrum.pre ? (
            <>
              {viewButton('pre', 'PRE', 'The spectrum of the sound coming in, before its effects (while the song plays)')}
              {viewButton('post', 'POST', spectrum.postAbout)}
            </>
          ) : (
            <span className="px-1.5 py-0.5 text-[9px] font-mono text-forge-muted" title={spectrum.postAbout}>
              OUTPUT
            </span>
          )}
        </div>
      </div>

      {b && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[10px] font-mono text-forge-muted" aria-label="Selected EQ band">
          <span className="w-4 h-4 rounded-full flex items-center justify-center text-[9px] text-black font-bold" style={{ background: BAND_COLORS[sel % BAND_COLORS.length] }}>
            {sel + 1}
          </span>
          <label className="flex items-center gap-1">
            <input type="checkbox" checked={b.on} onChange={(e) => recorded(() => update(sel, { on: e.target.checked }))} aria-label={`Band ${sel + 1} on`} />
          </label>
          <select value={b.type} onChange={(e) => recorded(() => update(sel, { type: e.target.value as PeqType }))} className="h-6 bg-forge-bg border border-forge-border rounded px-1 text-forge-text" aria-label="Band shape">
            {PEQ_TYPES.map((t) => (
              <option key={t} value={t}>
                {TYPE_LABEL[t]}
              </option>
            ))}
          </select>
          {hasSlope(b.type) && (
            <select
              value={b.slope ?? 12}
              onChange={(e) => recorded(() => update(sel, { slope: Number(e.target.value) as PeqSlope }))}
              className="h-6 bg-forge-bg border border-forge-border rounded px-1 text-forge-text"
              aria-label="Cut slope"
              title="How steep the cut is: dB per octave"
            >
              {PEQ_SLOPES.map((s) => (
                <option key={s} value={s}>
                  {s} dB/oct
                </option>
              ))}
            </select>
          )}
          <label className="flex items-center gap-1">
            {b.type === 'tilt' ? 'PIVOT' : 'FREQ'}
            <UndoableRange min={0} max={1000} value={Math.round((xOf(b.freq) / width) * 1000)} onValue={(v) => update(sel, { freq: fineHz(hzOf((v / 1000) * width)) })} className={big ? 'w-40' : 'w-20'} aria-label="Band frequency" />
            <span className="w-14 text-forge-text tabular-nums">{fmtHz(b.freq)}</span>
          </label>
          {hasGain(b.type) && (
            <label className="flex items-center gap-1" title={b.type === 'tilt' ? 'From the lowest lows to the highest highs: plus makes it brighter, minus darker' : undefined}>
              {b.type === 'tilt' ? 'TILT' : 'GAIN'}
              <UndoableRange min={-PEQ_GAIN_MAX} max={PEQ_GAIN_MAX} step={0.1} value={b.gain} onValue={(v) => update(sel, { gain: v })} resetValue={0} className={big ? 'w-32' : 'w-16'} aria-label="Band gain" />
              <span className="w-14 text-forge-text tabular-nums">{fmtDb(b.gain)}</span>
            </label>
          )}
          {hasQ(b.type) && (
            <label className="flex items-center gap-1">
              Q
              <UndoableRange min={Math.log(PEQ_Q_MIN)} max={Math.log(PEQ_Q_MAX)} step={0.01} value={Math.log(b.q)} onValue={(v) => qOf(v) !== b.q && update(sel, { q: qOf(v) })} keyStep={qKeyStep} className={big ? 'w-28' : 'w-14'} aria-label="Band width (Q)" />
              <span className="w-8 text-forge-text tabular-nums">{b.q.toFixed(2)}</span>
            </label>
          )}
          {trackId && (
            <button
              type="button"
              aria-pressed={listenHere}
              disabled={!isPlaying}
              onClick={() => {
                startedHere.current = !listenHere;
                listenPeqBand(trackId, listenHere ? null : b, sel);
              }}
              className={`flex items-center gap-0.5 rounded px-1 ${listenHere ? 'bg-cyan-400 text-black' : 'text-forge-muted hover:text-forge-text disabled:opacity-40'}`}
              title={isPlaying ? 'Listen: hear only the part of the sound this band works on (not saved or exported)' : 'Listen: play the song to hear only the part of the sound this band works on'}
              aria-label={`Listen to band ${sel + 1}`}
            >
              <Headphones className="w-3 h-3" />
            </button>
          )}
          <button type="button" onClick={() => remove(sel)} className="text-forge-muted hover:text-red-300" title="Remove this band" aria-label="Remove band">
            <Trash2 className="w-3 h-3" />
          </button>
          {bands.length < PEQ_MAX_BANDS && (
            <button
              type="button"
              onClick={() => {
                useTimelineStore.getState().checkpoint();
                setBands([...bands, { on: true, type: 'bell', freq: 1000, gain: 0, q: 1 }]);
                setSelected(bands.length);
              }}
              className="flex items-center gap-0.5 text-forge-muted hover:text-forge-text"
              title="Add a band"
            >
              <Plus className="w-3 h-3" /> Band
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              useTimelineStore.getState().checkpoint();
              setBands(defaultPeqBands());
            }}
            className="ml-auto text-forge-muted hover:text-forge-text"
            title="Back to the starting bands, all flat"
          >
            Reset
          </button>
        </div>
      )}
    </div>
  );
};

/** A track's Pro EQ, drawn (see PeqEditor): its spectrum Pre or Post, and its bands to listen to. */
export const TrackPeqEditor: React.FC<{ track: Track; height?: number; big?: boolean }> = ({ track, height, big }) => {
  const id = track.id;
  const spectrum = useMemo<SpectrumSource>(
    () => ({
      post: (out) => liveTrackSpectrum(id, out),
      pre: (out) => liveTrackInputSpectrum(id, out),
      postAbout: "The spectrum of the track's sound after its effects and fader (while the song plays)",
    }),
    [id]
  );
  return (
    <PeqEditor
      peq={track.fx.peq ?? defaultTrackFx().peq}
      color={track.color}
      latest={() => useTimelineStore.getState().tracks.find((t) => t.id === id)?.fx.peq.bands ?? track.fx.peq.bands}
      setBands={(bands) => useTimelineStore.getState().setTrackFx(id, 'peq', { bands })}
      spectrum={spectrum}
      trackId={id}
      height={height}
      big={big}
    />
  );
};

/** The master EQ's colour */
const MASTER_COLOR = '#38bdf8';
const MASTER_SPECTRUM: SpectrumSource = {
  post: readMasterBins,
  watch: watchMasterSpectrum,
  postAbout: 'The spectrum of the final output, after the whole master section (while the song plays)',
};

/** The master EQ, drawn (see PeqEditor): the whole mix, before the glue compressor. */
export const MasterPeqEditor: React.FC<{ height?: number; big?: boolean }> = ({ height, big }) => {
  const eq = useTimelineStore((s) => s.master.eq);
  const peq = useMemo<PeqSettings>(() => eq ?? { on: false, bands: defaultPeqBands() }, [eq]);
  return (
    <PeqEditor
      peq={peq}
      color={MASTER_COLOR}
      latest={() => useTimelineStore.getState().master.eq?.bands ?? peq.bands}
      setBands={(bands) => useTimelineStore.getState().setMasterEq({ bands })}
      spectrum={MASTER_SPECTRUM}
      height={height}
      big={big}
    />
  );
};

/** The Pro EQ in the Inspector: a small graph, and a button to work on it big in the bottom panel. */
export const PeqPanel: React.FC<{ track: Track }> = ({ track }) => {
  const on = !!track.fx.peq?.on;
  const accent = '#22d3ee';
  return (
    <InsertPanel
      title="Pro EQ"
      icon={<AudioLines className="w-3.5 h-3.5" style={{ color: accent }} />}
      on={on}
      onToggle={() => useTimelineStore.getState().setTrackFx(track.id, 'peq', { on: !on })}
      accent={accent}
    >
      <TrackPeqEditor track={track} height={120} />
      <button
        type="button"
        onClick={() => {
          useTimelineStore.getState().selectTrack(track.id);
          useUiStore.getState().setEqTarget('track');
          useUiStore.getState().openDock('eq');
        }}
        className="self-start flex items-center gap-1 text-[10px] font-mono text-forge-muted hover:text-forge-text"
        title="Open the EQ big, in the bottom panel"
      >
        <Maximize2 className="w-3 h-3" /> Open big
      </button>
    </InsertPanel>
  );
};

/** The master EQ in the Master tab: the Pro EQ on the whole mix, before the glue compressor. */
export const MasterEqPanel: React.FC = () => {
  const on = useTimelineStore((s) => !!s.master.eq?.on);
  const accent = MASTER_COLOR;
  return (
    <InsertPanel
      title="Master EQ"
      icon={<AudioLines className="w-3.5 h-3.5" style={{ color: accent }} />}
      on={on}
      onToggle={() => useTimelineStore.getState().setMasterEq({ on: !on }, true)}
      accent={accent}
    >
      <p className="text-[10px] text-forge-muted">The whole mix, before the glue: roll off rumble, tame harshness, tilt it darker or brighter. The spectrum is the final output.</p>
      <MasterPeqEditor height={120} />
      <button
        type="button"
        onClick={() => {
          useUiStore.getState().setEqTarget('master');
          useUiStore.getState().openDock('eq');
        }}
        className="self-start flex items-center gap-1 text-[10px] font-mono text-forge-muted hover:text-forge-text"
        title="Open the master EQ big, in the bottom panel"
      >
        <Maximize2 className="w-3 h-3" /> Open big
      </button>
    </InsertPanel>
  );
};
