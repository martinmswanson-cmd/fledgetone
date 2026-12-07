/**
 * Hearing a suggestion before and after: the same bars rendered twice, A (the song now) and B (the
 * song as the suggestion would make it), each looped through its own gain after the master. The
 * bars are one stretch or several played one after another (a suggestion whose changes sit in
 * several places), each crossfaded into what leads into the next (renderSequence, so going from
 * one to the next, and round, doesn't click). A switch between A and B is a 20 ms crossfade at the
 * same place in the music: the one switched to starts again in the same stretch, at the bar (and
 * part of a bar) the other had reached, so a suggestion that changes the tempo (A and B of
 * different lengths) still switches in step. Both are rendered as the export would (recordings as live playback has
 * them) and the song itself is never touched: no store change, no undo step, no autosave.
 *
 * Ears first: playback fades in, every switch and the stop fade, and a B more than LOUDER_LIMIT_LU
 * louder than A, over the whole of what it plays or in any one bar (the caller's `measureBars`:
 * both renders measured bar by bar), is played turned down by as much as it's over, from its very
 * first sample (the note says so). The caller pauses
 * the song's own playback first, and it's one preview among the app's others: starting, it stops
 * any other (Try it in a game, the audition pads...), and another starting stops it
 * (exclusivePreview.ts). A small store says what's happening, for the suggestion card, and what of
 * B has really been played (`heardB`: the bars its playhead went through while B was heard, at
 * least once, for what's rendered now), so a suggestion counts as heard only once its Suggested
 * side has played through every place it changes (noteHeard in songWatch.ts), never on a press.
 */
import { create } from 'zustand';
import { liveContext, afterMaster } from './liveContext';
import { initAudio } from './engine';
import { measureRender, renderSequence, withSharedRecordings, type ListenSnapshot } from './listen';
import { pairedLoudnessDiff } from './loudness';
import type { Tempo } from './tempoMap';
import { playedBars, sequenceOffset, sharedRunIn } from './auditionMath';
import { claimPreview, registerPreview } from './exclusivePreview';

/** How long a switch between A and B takes, seconds. */
export const SWITCH_SECONDS = 0.02;
/** How long playback takes to come in, and to go when stopped, seconds. */
export const FADE_SECONDS = 0.08;
/** B is never played more than this many LU louder than A. */
export const LOUDER_LIMIT_LU = 6;

/**
 * How much louder B comes out than A, measured bar by bar (the caller's measure: measuredRise in
 * agent/safety.ts): `db`, at its most, against the line a bar is tested against; `own`, against A's
 * same bar; `bar`, the first song bar over the line.
 */
export interface BarRise {
  db: number;
  bar: number;
  own: number;
}

export interface AuditionState {
  /** The suggestion being heard (null: none). */
  key: string | null;
  /** Exactly what's rendered for it (the caller's renderKey: the suggestion's version), or null. */
  renderKey: string | null;
  phase: 'idle' | 'rendering' | 'playing';
  /** Rendering: how far, 0 to 1. */
  progress: number;
  hearing: 'a' | 'b';
  /** B's loudness against A's, LU (as rendered, before any turning down). */
  levelDiff: number | null;
  /** B's true peak against A's, dB (as rendered), or null where either is silent. */
  peakDiff: number | null;
  /** How much louder B came out bar by bar (BarRise; null: nowhere much louder), for the render `measuredKey` (null: not measured yet). */
  rise: BarRise | null;
  measuredKey: string | null;
  /** Plain words: B was turned down, or why it can't play. */
  note: string | null;
  error: string | null;
  /** The bars heard, [from, to): from the first stretch's start to the last one's end. */
  bars: [number, number] | null;
  /** The stretches heard, one after another, [from, to) each. */
  plays: Array<{ fromBar: number; toBar: number }> | null;
  /**
   * The song bars B's playhead has played through while B was heard (at least once, in order,
   * joined; parts of bars too), for `renderKey`: kept while the same render plays again, empty
   * when another is rendered.
   */
  heardB: Array<{ fromBar: number; toBar: number }>;
}

export const useAudition = create<AuditionState>(() => ({ key: null, renderKey: null, phase: 'idle', progress: 0, hearing: 'b', levelDiff: null, peakDiff: null, rise: null, measuredKey: null, note: null, error: null, bars: null, plays: null, heardB: [] }));

type Side = 'a' | 'b';

interface Playing {
  /** Each side's source now, through a fade of its own (a restart fades the old one out). */
  voices: Record<Side, Voice>;
  /** When each source's loop began (context time). */
  began: Record<Side, number>;
  tempo: Record<Side, Tempo>;
  plays: Array<{ fromBar: number; toBar: number }>;
  /** Where each stretch begins in each side's buffer, seconds. */
  starts: Record<Side, number[]>;
  buffers: Record<Side, AudioBuffer>;
  gains: Record<Side, GainNode>;
  heard: Side;
  /** The gain B plays at when heard (1, or less when it was turned down). */
  bLevel: number;
  master: GainNode;
  /** While B is heard: the context time up to which what it played is counted in `played` (null while A is heard). */
  bMark: number | null;
  /** What's rendered (the caller's renderKey). */
  renderKey: string;
  /** Counts what B played, now and then, while it plays. */
  ticker: number;
}

let playing: Playing | null = null;
/** What of B has been played (seconds into its buffer, joined), for renderKey `key`. */
let played: { key: string; spans: Array<[number, number]> } = { key: '', spans: [] };
/** How often what B played is counted while it plays, ms. */
const COUNT_EVERY_MS = 200;

/** Spans of seconds joined (overlapping and touching ones), in order. */
function joinSpans(list: ReadonlyArray<[number, number]>): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const [a, b] of [...list].sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a <= last[1] + 1e-6) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** What B played from its mark to `now` (context time), counted (it loops: a lap or more is all of it). */
function countB(p: Playing, now: number) {
  if (p.heard !== 'b' || p.bMark === null || now <= p.bMark) return;
  const seconds = p.buffers.b.duration;
  const from = p.bMark - p.began.b;
  const to = now - p.began.b;
  p.bMark = now;
  if (seconds <= 0 || to <= from) return;
  const spans = played.key === p.renderKey ? [...played.spans] : [];
  if (to - from >= seconds) spans.push([0, seconds]);
  else {
    const a = ((from % seconds) + seconds) % seconds;
    const b = a + (to - from);
    if (b <= seconds) spans.push([a, b]);
    else spans.push([a, seconds], [0, b - seconds]);
  }
  played = { key: p.renderKey, spans: joinSpans(spans) };
}

/** Count what B played up to now, and say it (heardB). */
function publishB(p: Playing) {
  countB(p, raw().currentTime);
  if (played.key !== p.renderKey) return;
  const heardB = playedBars(played.spans, p.plays, p.starts.b, p.buffers.b.duration, p.tempo.b);
  const was = useAudition.getState().heardB;
  if (heardB.length !== was.length || heardB.some((r, i) => Math.abs(r.fromBar - was[i].fromBar) > 1e-6 || Math.abs(r.toBar - was[i].toBar) > 1e-6)) useAudition.setState({ heardB });
}
let rendering: AbortController | null = null;
/**
 * The last pair rendered, kept so a second Hear doesn't render again: for suggestion `key`, the
 * renders of `renderKey` (the caller's name for exactly what was rendered: the suggestion's version).
 */
let cache: { key: string; renderKey: string; a: AudioBuffer; b: AudioBuffer; starts: Record<Side, number[]>; bLevel: number; diff: number; peakDiff: number | null; rise: BarRise | null; byBars: boolean } | null = null;

// (the context the output after the master lives in, as the other previews play into it)
const raw = () => liveContext.rawContext as AudioContext;

function ramp(param: AudioParam, to: number, seconds: number) {
  const now = raw().currentTime;
  param.cancelAndHoldAtTime(now);
  param.setValueAtTime(param.value, now);
  param.linearRampToValueAtTime(to, now + seconds);
}

/** This player's name among the previews (exclusivePreview.ts). */
const AUDITION_PREVIEW = 'suggestion';

/** Stop hearing (fading out). The renders are kept for next time. */
export function stopAudition(): void {
  rendering?.abort();
  rendering = null;
  const p = playing;
  if (p) {
    // (what B played until now counts, said while it's still playing)
    window.clearInterval(p.ticker);
    publishB(p);
  }
  playing = null;
  if (p) {
    ramp(p.master.gain, 0, FADE_SECONDS);
    const end = raw().currentTime + FADE_SECONDS + 0.02;
    for (const v of Object.values(p.voices)) {
      try {
        v.src.stop(end);
      } catch {
        // Already stopped
      }
    }
    window.setTimeout(() => p.master.disconnect(), (FADE_SECONDS + 0.1) * 1000);
  }
  useAudition.setState({ phase: 'idle', progress: 0 });
}

interface Voice {
  src: AudioBufferSourceNode;
  fade: GainNode;
}

/** A side's looped source from `offset` at `at`, through its own fade (from silence over SWITCH_SECONDS if `fadeIn`). */
function loopVoice(ctx: AudioContext, buffer: AudioBuffer, out: GainNode, at: number, offset: number, fadeIn: boolean): Voice {
  const fade = ctx.createGain();
  fade.gain.setValueAtTime(fadeIn ? 0 : 1, at);
  if (fadeIn) fade.gain.linearRampToValueAtTime(1, at + SWITCH_SECONDS);
  fade.connect(out);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.loop = true;
  src.connect(fade);
  src.start(at, offset);
  return { src, fade };
}

/** Fade a voice out over SWITCH_SECONDS from `at`, then stop it: never cut while it may still be heard. */
function retire(v: Voice, at: number) {
  v.fade.gain.cancelScheduledValues(at);
  v.fade.gain.setValueAtTime(v.fade.gain.value, at);
  v.fade.gain.linearRampToValueAtTime(0, at + SWITCH_SECONDS);
  try {
    v.src.stop(at + SWITCH_SECONDS + 0.01);
  } catch {
    // Already stopped
  }
  v.src.onended = () => {
    v.src.disconnect();
    v.fade.disconnect();
  };
}

/** Switch between A (now) and B (suggested), crossfading in SWITCH_SECONDS at the same place in the music. */
export function hearAudition(which: Side): void {
  useAudition.setState({ hearing: which });
  const p = playing;
  if (!p || p.heard === which) return;
  const ctx = raw();
  const from = p.heard;
  const at = ctx.currentTime + 0.01;
  // (B heard until the switch counts; from it, A's)
  if (from === 'b') {
    countB(p, at);
    p.bMark = null;
  }
  // The side switched to starts again where the other is now
  const offset = sequenceOffset(Math.max(0, at - p.began[from]), p.plays, { tempo: p.tempo[from], starts: p.starts[from], seconds: p.buffers[from].duration }, { tempo: p.tempo[which], starts: p.starts[which], seconds: p.buffers[which].duration });
  // (the old source of that side may still be fading from a switch a moment ago: it fades out as the new one fades in)
  retire(p.voices[which], at);
  p.voices[which] = loopVoice(ctx, p.buffers[which], p.gains[which], at, offset, true);
  p.began[which] = at - offset;
  p.heard = which;
  if (which === 'b') p.bMark = at;
  publishB(p);
  ramp(p.gains.a.gain, which === 'a' ? 1 : 0, SWITCH_SECONDS);
  ramp(p.gains.b.gain, which === 'b' ? p.bLevel : 0, SWITCH_SECONDS);
}

/** Forget the kept renders of suggestion `key` (or all) and stop hearing it. */
export function forgetAudition(key?: string): void {
  if (!key || cache?.key === key) cache = null;
  if (key && useAudition.getState().key === key) stopAudition();
}

/** The renders of the last audition, for checking (A and B, as heard). */
export const auditionBuffers = (): { a: AudioBuffer; b: AudioBuffer } | null => (cache ? { a: cache.a, b: cache.b } : null);

const tempoOf = (s: ListenSnapshot): Tempo => ({ bpm: s.bpm, points: s.tempoPoints ?? [] });

/** The caller's measure of the two renders, bar by bar (BarRise), from where each stretch starts in each. */
export type MeasureBars = (a: AudioBuffer, b: AudioBuffer, starts: Record<Side, number[]>, signal: AbortSignal) => Promise<BarRise | null>;

/** The words for a B turned down (`over`, dB, by the whole of it, or `byBars`: by its loudest bar). */
function turnedDownWords(diff: number, over: number, byBars: boolean, rise: BarRise | null): string {
  if (byBars && rise) return `In places the suggestion is about ${Math.round(rise.own)} dB louder: it plays turned down by about ${Math.max(1, Math.round(over))} dB.`;
  // (a song silent there has no loudness to be louder than: it's only turned down)
  return Number.isFinite(diff) ? `The suggestion is about ${Math.round(diff)} dB louder (in loudness): it plays turned down to about ${LOUDER_LIMIT_LU} dB louder than the song as it is.` : 'The suggestion is much louder (in loudness): it plays turned down (the song is silent there).';
}

/**
 * Render the stretches `plays` ([fromBar, toBar) each, in order) of `now` and `suggested` (unless
 * `renderKey` was rendered last) and play them looped, one after another, hearing `hearing` first.
 * `key` is the suggestion. `measureBars`: how much louder B is bar by bar (said as `rise` once
 * measured, before it plays; it's turned down by that too). Resolves once playing (or stopped or failed).
 */
export async function startAudition(opts: { key: string; renderKey: string; now: ListenSnapshot; suggested: ListenSnapshot; plays: ReadonlyArray<{ fromBar: number; toBar: number }>; hearing?: Side; measureBars?: MeasureBars }): Promise<void> {
  stopAudition();
  const hearing = opts.hearing ?? 'b';
  const plays = opts.plays.map((p) => ({ fromBar: p.fromBar, toBar: p.toBar }));
  // (what B played counts for this render only: another starts again from nothing)
  if (played.key !== opts.renderKey) played = { key: opts.renderKey, spans: [] };
  const heardB = useAudition.getState().renderKey === opts.renderKey ? useAudition.getState().heardB : [];
  useAudition.setState({ key: opts.key, renderKey: opts.renderKey, phase: 'rendering', progress: 0, hearing, note: null, error: null, rise: null, measuredKey: null, bars: plays.length ? [plays[0].fromBar, plays[plays.length - 1].toBar] : null, plays, heardB });
  const controller = new AbortController();
  rendering = controller;
  try {
    let pair = cache?.renderKey === opts.renderKey ? cache : null;
    if (!pair) {
      const signal = controller.signal;
      // (each stretch of both from one run-in, so they line up and a switch hears only what changed: sharedRunIn)
      const runIns = plays.map((p) => sharedRunIn([opts.now, opts.suggested], p.fromBar));
      // (and on one set of recordings, so what didn't change sounds the same in both: shareRecordings)
      const [ra, rb] = await withSharedRecordings(async (recordingsSong) => [
        await renderSequence(opts.now, plays, { signal, runIns, recordingsSong, progress: (f) => useAudition.setState({ progress: f * 0.45 }) }),
        await renderSequence(opts.suggested, plays, { signal, runIns, recordingsSong, progress: (f) => useAudition.setState({ progress: 0.45 + f * 0.45 }) }),
      ]);
      const [a, b] = [ra.buffer, rb.buffer];
      const [ma, mb] = [await measureRender(a, signal), await measureRender(b, signal)];
      // (the same moments of each compared: their integrated loudness alone reads B louder when a
      // change drops its quiet parts under the gate: pairedLoudnessDiff)
      const paired = pairedLoudnessDiff(ma.blocks, mb.blocks);
      const diff = paired ?? (Number.isFinite(ma.lufs) && Number.isFinite(mb.lufs) ? mb.lufs - ma.lufs : Number.isFinite(mb.lufs) ? Infinity : 0);
      // A B much louder than A is turned down to A + the limit (a B from silence: to -23 LUFS-ish, by its own level)
      const whole = Number.isFinite(diff) ? diff - LOUDER_LIMIT_LU : Number.isFinite(mb.lufs) ? Math.max(0, mb.lufs + 23) : 0;
      // ...and by as much as its loudest bar is over the limit (a short loud jump hardly moves the whole)
      const starts = { a: ra.starts, b: rb.starts };
      let rise: BarRise | null = null;
      try {
        rise = opts.measureBars ? await opts.measureBars(a, b, starts, signal) : null;
      } catch (err) {
        if (signal.aborted) throw err;
        console.warn('Measuring a before-and-after bar by bar failed:', err);
      }
      const bars = rise ? rise.db - LOUDER_LIMIT_LU : 0;
      const over = Math.max(whole, bars);
      const peakDiff = Number.isFinite(ma.truePeakDbtp) && Number.isFinite(mb.truePeakDbtp) ? mb.truePeakDbtp - ma.truePeakDbtp : null;
      pair = { key: opts.key, renderKey: opts.renderKey, a, b, starts, diff, peakDiff, rise, byBars: bars > whole, bLevel: over > 0 ? 10 ** (-over / 20) : 1 };
      cache = pair;
    }
    if (rendering !== controller) return;
    // (what it measured, said at once: the card shows a caution before it plays)
    useAudition.setState({ rise: pair.rise, measuredKey: opts.renderKey });
    rendering = null;
    await initAudio();
    const ctx = raw();
    const master = ctx.createGain();
    master.gain.value = 0;
    master.connect(afterMaster());
    const gains = { a: ctx.createGain(), b: ctx.createGain() };
    // (B turned down from its very first sample: both gains set before either source starts, the master fading in)
    gains.a.gain.setValueAtTime(hearing === 'a' ? 1 : 0, 0);
    gains.b.gain.setValueAtTime(hearing === 'b' ? pair.bLevel : 0, 0);
    gains.a.connect(master);
    gains.b.connect(master);
    // Both start at the top of the range (a switch puts the other at the same bar again)
    const at = ctx.currentTime + 0.05;
    const voices = { a: loopVoice(ctx, pair.a, gains.a, at, 0, false), b: loopVoice(ctx, pair.b, gains.b, at, 0, false) };
    master.gain.setValueAtTime(0, at);
    master.gain.linearRampToValueAtTime(1, at + FADE_SECONDS);
    // The one preview playing: Try it in a game, the audition pads, the SFX maker... stop
    claimPreview(AUDITION_PREVIEW);
    const p: Playing = { voices, began: { a: at, b: at }, tempo: { a: tempoOf(opts.now), b: tempoOf(opts.suggested) }, plays, starts: pair.starts, buffers: { a: pair.a, b: pair.b }, gains, heard: hearing, bLevel: pair.bLevel, master, bMark: hearing === 'b' ? at : null, renderKey: opts.renderKey, ticker: 0 };
    p.ticker = window.setInterval(() => {
      if (playing === p) publishB(p);
    }, COUNT_EVERY_MS);
    playing = p;
    const diff = pair.diff;
    useAudition.setState({
      phase: 'playing',
      progress: 1,
      levelDiff: Number.isFinite(diff) ? Math.round(diff * 10) / 10 : null,
      peakDiff: pair.peakDiff === null ? null : Math.round(pair.peakDiff * 10) / 10,
      note: pair.bLevel < 1 ? turnedDownWords(diff, -20 * Math.log10(pair.bLevel), pair.byBars, pair.rise) : null,
    });
  } catch (err) {
    if (rendering === controller) rendering = null;
    if (controller.signal.aborted) return;
    useAudition.setState({ phase: 'idle', error: err instanceof Error ? err.message : String(err) });
  }
}

// Another preview starting stops this one (one at a time, see exclusivePreview.ts)
registerPreview(AUDITION_PREVIEW, stopAudition);
