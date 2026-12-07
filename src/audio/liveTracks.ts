import * as Tone from 'tone';
import { liveMix } from './engine';
import type { InstrumentKey } from './engine';
import { createPumpClock, createTrackStrip } from './effects/trackStrip';
import type { PumpClock, TrackStrip } from './effects/trackStrip';
import { createAutomationSchedule } from './automationSchedule';
import type { AutomationSchedule } from './automationSchedule';
import { createInstrument, safely, trackInstrumentOptions } from './instruments';
import { onParamMoved, onWamStates, pluginEpoch, readWamParams } from './wamHost';
import { pluginParamInfo } from './automation';
import { INSTRUMENTS, isDrumKind } from './instrumentCatalog';
import { barToTicks, getLiveTempo } from './transport';
import type { PlayableNote, TrackInstrument } from './instruments';
import type { NativeBus } from './presets/native';
import type { AutomationPoint, DrumHit, PeqBand, Track, WamPlugin } from '../store/timelineTypes';
import { trackIntensityLevel, type IntensityCurve } from '../store/intensity';
import { bounceStandIns, type LiveTrackView } from '../store/freeze';
import { withSidechains } from '../store/sidechain';
import { isSamplerKey, loadQuick, loadSamples } from './samplers/samplerManager';
import { useAudioStore } from '../store/audioStore';
import { TOTAL_BARS } from '../store/timelineTypes';
import { audibleIds, busChain, busOf, liveSends, soloLit } from '../store/buses';
import { compensateTracks } from './delayCompensation';
import { roomsMaking } from './effects/roomIR';
import { insertTailSeconds, movingFx } from './effectTails';
import { compressorLatencyNow, measureCompressorLatency } from './compressorLatency';
import { setMixDelay } from './latency';
import { bendStamp } from './bendWindow';
import { DELETE_FADE, mayBeHeard, retirePlan } from './letGoQuietly';
import { pianoFeelOf } from './samplers/pianoFeel';

/**
 * Live playback graph: one effects strip + one instrument per timeline track, kept in step
 * with the store by syncLiveTracks(). The scheduler looks instruments up by track id at the
 * moment a note plays, so swapping an instrument never needs a reschedule.
 */
interface LiveTrack {
  instrumentKey: InstrumentKey;
  /** The Sampler's sound + root note, so changing either rebuilds the instrument */
  sampleUrl: string | undefined;
  strip: TrackStrip;
  instrument: TrackInstrument;
  /** The instrument plays into this, and it into the strip: an instrument let go of fades out here (see retireInstrument) */
  feed: Tone.Gain;
  /** Until when (audio clock) something played into the strip may still ring (see mayBeHeard) */
  ringsUntil: number;
  /** The settings last applied to the strip (the store replaces a track object when it changes) */
  applied: Track | null;
  /** It had sends to returns at the last sync (so removing the last one is heard) */
  hadSends?: boolean;
  /** False while muted, or while another track is soloed: its notes aren't played at all */
  audible: boolean;
  /** The instrument's sample download failed: it stays silent until rebuilt (see recoverFailedDownloads) */
  failed: boolean;
  /** The bus track whose strip it plays into (null: the master) */
  outputId: string | null;
  /** Its instrument has its sounds (downloaded and decoded, plugins started) */
  loaded?: boolean;
  /** Play waited the longest it waits for those once already: it doesn't wait again */
  waited?: boolean;
}

/** The song's base tempo, which the strips' Delay inserts follow. */
let stripTempo = 120;
export function setLiveStripTempo(bpm: number): void {
  stripTempo = bpm;
  for (const lt of live.values()) lt.strip.setTempo(bpm);
}

const live = new Map<string, LiveTrack>();
/** Tracks muted behind a bounce that's heard (at the last sync): their kicks still count. */
let bouncedHeard = new Set<string>();

/** Every beat / every 8th for the Pumps that follow those (on the live Transport, made on first sync). */
let pumpClock: PumpClock | null = null;
const liveStrips = () => [...live.values()].map((lt) => lt.strip);

/** The tracks' automation lanes on the live Transport (made on first use). */
let automation: AutomationSchedule | null = null;
const liveAutomation = () =>
  (automation ??= createAutomationSchedule(liveMix.bus.context.transport, (trackId) => live.get(trackId)?.strip, { tempo: getLiveTempo }));

/**
 * What the instrument is built from that a change of means building it again: the Sampler's
 * sound, and the plugins (which, not their settings: those change inside them), as allowed now.
 */
// (A sidechain too: the other track's sound is connected as the plugins are made; only the ones in
// effect are left on the tracks by then, see withSidechains)
const pluginKey = (p: WamPlugin) => `${p.id}@${p.url}${p.bypass ? '~' : ''}${p.sidechain ? `>${p.sidechain}` : ''}`;
const sampleKey = (track: Track) => {
  const sample = track.sample ? `${track.sample.root}|${track.sample.soundId ?? track.sample.dataUrl}` : '';
  const plugins = [track.plugin, ...(track.pluginFx ?? [])].filter((p): p is WamPlugin => !!p);
  const built = sample || plugins.length ? `${sample}#${plugins.map(pluginKey).join(',')}#${plugins.length ? pluginEpoch() : ''}` : undefined;
  // Expressive playing is built into the instrument
  return track.expressive ? `${built ?? ''}!expressive` : built;
};

/** Note when a track's current instrument fails to download its samples, so it can be rebuilt later. */
function watchDownload(lt: LiveTrack): void {
  const instrument = lt.instrument;
  lt.failed = false;
  lt.loaded = false;
  lt.waited = false;
  // Lanes of its plugins' parameters go to its plugins
  lt.strip.setPluginParams(instrument.setPluginParam ?? null);
  instrument.ready.then(
    () => {
      if (lt.instrument === instrument) lt.loaded = true;
      // (A plugin that loads while the song plays missed the controller values sent before)
      if (lt.instrument === instrument) heardTrack(lt);
      // Its plugins' parameters, for the lane picker
      const plugins = [lt.applied?.plugin, ...(lt.applied?.pluginFx ?? [])].filter((p) => !!p);
      if (lt.instrument === instrument && plugins.length) void Promise.all(plugins.map((p) => readWamParams(p!.id, pluginParamInfo))).then(() => paramListeners.forEach((l) => l()));
    },
    () => {
      if (lt.instrument === instrument) lt.failed = true;
    }
  );
}

const paramListeners = new Set<() => void>();
/** Read these plugins' parameters again, then tell the listeners (the lanes' readouts). */
const rereadParams = (ids: string[]) => void Promise.all(ids.map((id) => readWamParams(id, pluginParamInfo))).then(() => paramListeners.forEach((l) => l()));
// A plugin's settings changed (its window, or MIDI learn): the readouts follow
onWamStates((changed) => rereadParams([...changed.keys()]));
onParamMoved((id) => rereadParams([id]));
/** Told when plugins' parameters have been read (see pluginParamInfo). */
export function onPluginParams(listener: () => void): () => void {
  paramListeners.add(listener);
  return () => paramListeners.delete(listener);
}

/** The gain curve the tracks duck along (see duck.ts), and the tracks it was last applied with. */
let liveDuck: AutomationPoint[] | null = null;
let lastTracks: Track[] = [];

/** Duck the live tracks along `points` (null: no ducking). The same points (by identity) cost nothing. */
export function setLiveDuck(points: AutomationPoint[] | null): void {
  if (points === liveDuck) return;
  liveDuck = points;
  liveAutomation().update(lastTracks, liveDuck);
}

/** Each live track's Intensity level as last set, so unchanged ones aren't touched. */
const intensityLevels = new Map<string, number>();

/**
 * Set every live track's Intensity level from its stem group's curve at `intensity` (see
 * intensity.ts), gliding over `ramp` seconds so scrubbing the slider crossfades smoothly.
 */
export function applyLiveIntensity(tracks: Track[], curves: Record<string, IntensityCurve>, intensity: number, ramp = 0.08): void {
  for (const track of tracks) {
    const lt = live.get(track.id);
    if (!lt) continue;
    const level = trackIntensityLevel(track, curves, intensity);
    if (intensityLevels.get(track.id) === level && intensityLevels.has(track.id)) continue;
    intensityLevels.set(track.id, level);
    lt.strip.setIntensityLevel(level, ramp);
  }
}

/**
 * The track as its strip should take it: soloed when a solo lets it through (a soloed bus lets its
 * tracks through, a soloed track its buses), since each strip's solo silences the strips not soloed.
 * The same object while that doesn't change, so its strip isn't re-applied.
 */
const soloViews = new WeakMap<Track, Map<string, Track>>();
function stripView(track: Track, lit: Set<string> | null, inMutedBus: boolean): Track {
  const soloed = lit ? lit.has(track.id) : false;
  // A track in a muted bus is muted at its own strip too, so its reverb and delay sends go quiet
  // with it (as in the export, which leaves it out)
  const muted = track.isMuted || inMutedBus;
  if (soloed === track.isSoloed && muted === track.isMuted) return track;
  const key = `${soloed}|${muted}`;
  let views = soloViews.get(track);
  if (!views) soloViews.set(track, (views = new Map()));
  let view = views.get(key);
  if (!view) views.set(key, (view = { ...track, isSoloed: soloed, isMuted: muted }));
  return view;
}

/** Tracks to bring in once the live context is the global one again (see syncLiveTracks). */
let pendingSync: Track[] | null = null;

export function syncLiveTracks(tracks: Track[]): void {
  // While an export builds its graph the global context is the export's: anything made now would
  // be made there. Wait for the live one to come back (a moment), then sync with the latest tracks.
  if (Tone.getContext() !== liveMix.bus.context) {
    const waiting = pendingSync !== null;
    pendingSync = tracks;
    if (!waiting) {
      void (async () => {
        while (Tone.getContext() !== liveMix.bus.context) await new Promise((resolve) => setTimeout(resolve, 50));
        const latest = pendingSync;
        pendingSync = null;
        if (latest) syncLiveTracks(latest);
      })();
    }
    return;
  }
  pendingSync = null;
  // Only the sidechains in effect (the other track there, no loop) are built
  tracks = withSidechains(tracks);
  const keep = new Set(tracks.map((t) => t.id));
  // Tracks playing into a bus that's going go back to the master first
  for (const lt of live.values()) {
    if (lt.outputId && !keep.has(lt.outputId)) {
      lt.strip.setOutput(liveMix.bus);
      lt.outputId = null;
    }
  }
  for (const [id, lt] of live) {
    if (!keep.has(id)) {
      // Faded out (its sends with it), then let go: disposed at once, what it was playing stopped dead (a click)
      const { instrument, feed, strip } = lt;
      letGoOf(instrument);
      safely(() => instrument.releaseAll());
      whenPlayed(strip.fadeOut(DELETE_FADE), () => {
        instrument.dispose();
        feed.dispose();
        strip.dispose();
      });
      live.delete(id);
      intensityLevels.delete(id);
      awakeUntil.delete(id);
      if (peqListen?.trackId === id) setPeqListen(null);
    }
  }

  const lit = soloLit(tracks);
  const heard = audibleIds(tracks);
  bouncedHeard = bounceStandIns(tracks, heard);
  for (const track of tracks) {
    let lt = live.get(track.id);
    if (!lt) {
      const strip = createTrackStrip(liveMix.bus, liveMix.busFx);
      strip.setTempo(stripTempo);
      const feed = feedInto(strip);
      lt = {
        instrumentKey: track.instrumentKey,
        sampleUrl: sampleKey(track),
        strip,
        feed,
        ringsUntil: -Infinity,
        instrument: liveInstrument(track.instrumentKey, feed, trackInstrumentOptions(track)),
        applied: null,
        audible: true,
        failed: false,
        outputId: null,
      };
      watchDownload(lt);
      live.set(track.id, lt);
    } else if (lt.instrumentKey !== track.instrumentKey || lt.sampleUrl !== sampleKey(track)) {
      const hadBus = !!lt.instrument.clipBus;
      // A band listened to was for the sound before: everything heard again
      if (peqListen?.trackId === track.id) stopPeqListen();
      retireInstrument(track.id, lt);
      lt.instrument = liveInstrument(track.instrumentKey, lt.feed, trackInstrumentOptions(track));
      lt.instrumentKey = track.instrumentKey;
      lt.sampleUrl = sampleKey(track);
      watchDownload(lt);
      if (hadBus && lt.instrument.clipBus) busRebuilt.forEach((l) => l(track.id));
    }
    // Only touch strips whose settings changed, so dragging one fader doesn't re-ramp every track
    const view = stripView(track, lit, busChain(track, tracks).some((b) => b.isMuted));
    if (lt.applied !== view) {
      lt.strip.apply(view);
      // The Slicer follows its slices and modes without a rebuild
      lt.instrument.setSlicer?.(track.slicer);
      lt.instrument.setSynth?.(track.synth);
      lt.instrument.setBass808?.(track.bass808);
      lt.instrument.setGlide?.(track.glide);
      lt.instrument.setSubLayer?.(track.subLayer);
      lt.instrument.setFeel?.(track.ring, track.breathe, pianoFeelOf(track));
      lt.instrument.setRack?.(track.rack);
      lt.instrument.setMulti?.(track.multi);
      lt.instrument.setDrumDesign?.(track.drumDesign);
    }
    lt.applied = view;
    // A silent track's notes are skipped rather than played into a muted channel (or bus), saving CPU
    const was = lt.audible;
    lt.audible = heard.has(track.id);
    // Heard again (unmuted, a solo changed) while playing: its controllers sent meanwhile were skipped too
    if (lt.audible && !was) heardTrack(lt);
  }
  // Each track plays into its bus's strip, or the master
  for (const track of tracks) {
    const lt = live.get(track.id)!;
    const bus = busOf(track, tracks);
    const target = bus && !busChain(bus, tracks).some((b) => b.id === track.id) ? live.get(bus.id) : undefined;
    const outputId = target ? bus!.id : null;
    if (outputId === lt.outputId) continue;
    lt.strip.setOutput(target ? target.strip.input : liveMix.bus);
    lt.outputId = outputId;
  }
  // Each track's sends into its returns (into a return's plugin effects first, when it has some)
  for (const track of tracks) {
    const lt = live.get(track.id)!;
    const sends = liveSends(track, tracks).flatMap((send) => {
      const ret = live.get(send.to);
      return ret ? [{ id: send.to, target: ret.instrument.sendInput ?? ret.strip.input, level: send.level, pre: !!send.pre }] : [];
    });
    if (sends.length || lt.hadSends) lt.strip.setSends(sends, !!(lt.applied?.isMuted));
    lt.hadSends = sends.length > 0;
  }
  alignLive(tracks);
  // The live mix's own Transport, even while a WAV export has made its offline context the global
  // one, over the whole timeline
  pumpClock ??= createPumpClock(liveMix.bus.context.transport, liveStrips, 0, barToTicks(TOTAL_BARS + 1));
  if (!sleepTimer) watchSleep();
  pumpClock.update();
  // After the strips, which decide what each lane drives
  lastTracks = tracks;
  liveAutomation().update(tracks, liveDuck);
}

/**
 * Delay compensation (see delayCompensation.ts): every track held back to the slowest path through
 * the mix, worked out again whenever the tracks change (an effect switched on or off, a re-routing);
 * a strip whose delays change crossfades to them. Until the compressor's delay has been measured
 * (a moment after the page opens) nothing is held back, and then the tracks are lined up.
 */
let alignedTracks: Track[] = [];
function alignLive(tracks: Track[]): void {
  alignedTracks = tracks;
  const rate = liveMix.bus.context.sampleRate;
  const frames = compressorLatencyNow(rate);
  if (frames === undefined) {
    void measureCompressorLatency(rate).then(() => {
      if (alignedTracks === tracks && Tone.getContext() === liveMix.bus.context) alignLive(tracks);
    });
    return;
  }
  const { total, delays } = compensateTracks(tracks, frames);
  for (const [id, lt] of live) lt.strip.setAlignment(delays.get(id) ?? null, heardNow(lt));
  setMixDelay(total / rate);
}

/** Stopped with the playhead at `bar`: automated settings sit at their lanes' values there. */
export function holdAutomationAt(bar: number): void {
  liveAutomation().hold(bar);
}

/** The tempo or loop changed: automation that's playing follows. */
export function retimeAutomation(): void {
  automation?.retime();
}

/**
 * A kick drum note (or a snare / clap, `hit` 'snare') at `time` on `trackId` (from the scheduler):
 * every Pump that follows it ducks, if that track is a drum kit that sounds (not muted, not silenced by another's solo),
 * or one bounced in place whose bounce sounds.
 */
export function pumpOnKick(trackId: string, time: number, hit: DrumHit = 'kick'): void {
  const lt = live.get(trackId);
  // A frozen drum track plays as audio, but its kicks still count
  const kind = (lt?.applied as LiveTrackView | null)?.frozenFrom ?? lt?.instrumentKey;
  if (!lt || !(lt.audible || bouncedHeard.has(trackId)) || !kind || !isDrumKind(kind)) return;
  for (const { strip } of live.values()) strip.pump(time, hit);
}

/** A track's instrument, or undefined while the track is muted / not the soloed one. */
/** Each live track's level after its fader (peak, 0..1), for the mixer's meters. */
export function liveTrackPeaks(): Map<string, number> {
  const out = new Map<string, number>();
  for (const [id, lt] of live) out.set(id, lt.strip.peak());
  return out;
}

/** One track's level after its fader (peak, 0..1), reading only its own analyser: 0 if it isn't live. */
export function liveTrackPeak(trackId: string): number {
  return live.get(trackId)?.strip.peak() ?? 0;
}

/** A track's spectrum now (dB per bin) into `out`; the bin count, or 0 if the track isn't live. */
export function liveTrackSpectrum(trackId: string, out: Float32Array): number {
  return live.get(trackId)?.strip.spectrum(out) ?? 0;
}

/** A track's spectrum as its sound comes in, before its effects (the Pro EQ's Pre view); like liveTrackSpectrum. */
export function liveTrackInputSpectrum(trackId: string, out: Float32Array): number {
  return live.get(trackId)?.strip.inputSpectrum(out) ?? 0;
}

/**
 * The Pro EQ's band listen (see the strip's listenPeq): which track's band is heard alone now,
 * live only and never saved. It stops on Stop or Pause, when the band is let go in the editor or
 * the editor closes, and when the track goes or changes instrument.
 */
let peqListen: { trackId: string; index: number } | null = null;
const peqListenWatchers = new Set<() => void>();
const setPeqListen = (next: { trackId: string; index: number } | null) => {
  if (peqListen?.trackId === next?.trackId && peqListen?.index === next?.index) return;
  peqListen = next;
  peqListenWatchers.forEach((w) => w());
};

/** Hear only band `index` (`band`, as it's set now) of a track's Pro EQ; `band` null: the whole track again. */
export function listenPeqBand(trackId: string, band: PeqBand | null, index = -1): void {
  if (peqListen && peqListen.trackId !== trackId) live.get(peqListen.trackId)?.strip.listenPeq(null);
  live.get(trackId)?.strip.listenPeq(band);
  setPeqListen(band ? { trackId, index } : peqListen?.trackId === trackId ? null : peqListen);
}

/** Stop any band listen. */
export function stopPeqListen(): void {
  if (!peqListen) return;
  live.get(peqListen.trackId)?.strip.listenPeq(null);
  setPeqListen(null);
}

/** The band heard alone now (track and band index), or null. */
export const peqListening = (): { trackId: string; index: number } | null => peqListen;

/** Hear of band listen starting, moving or stopping; returns a function that stops listening. */
export function onPeqListen(watcher: () => void): () => void {
  peqListenWatchers.add(watcher);
  return () => peqListenWatchers.delete(watcher);
}

/** A track's sound now (its last samples, after its fader) into `out`; how many, or 0 if the track isn't live or is resting. */
export function liveTrackWaveform(trackId: string, out: Float32Array): number {
  return live.get(trackId)?.strip.waveform(out) ?? 0;
}

/** A track's multiband compressor gain reduction per band (dB), or null. */
export function liveMbcReduction(trackId: string): [number, number, number] | null {
  return live.get(trackId)?.strip.mbcReduction() ?? null;
}

/** A note of `trackId` at `time`: every Pump that follows that track ducks. */
export function pumpOnTrack(trackId: string, time: number): void {
  for (const { strip } of live.values()) if (strip.pumpSource() === trackId) strip.pump(time, 'track', trackId);
}

export function getLiveInstrument(trackId: string): TrackInstrument | undefined {
  const lt = live.get(trackId);
  if (!lt?.audible) return undefined;
  // Played from a keyboard (or anything else outside the song): awake for a good while, as a key
  // may be held
  wake(trackId, lt, liveMix.bus.context.currentTime + HELD_SECONDS);
  return lt.instrument;
}

/** A track's instrument for the song's own notes (the scheduler): trackActivity says how long it's needed. */
export function scheduledInstrument(trackId: string): TrackInstrument | undefined {
  const lt = live.get(trackId);
  if (!lt?.audible) return undefined;
  wake(trackId, lt, liveMix.bus.context.currentTime + 1);
  return lt.instrument;
}

/**
 * Sleeping channels. In a big song most tracks are silent most of the time (an orchestra's
 * trumpets wait for their bars), but every channel and the instrument feeding it ran on the
 * audio thread all the same: thirty silent channels took more of it than the few playing. So
 * while the song plays, a track that has played nothing for a while (its last note's length and
 * a tail for its release and its echoes) is cut off from the mix (see the strip's sleep), and it
 * wakes when the scheduler gets to its next note, well before that note sounds. Stopped, every
 * track is awake. Buses, returns and audio tracks never sleep; nor does a track with a Pump.
 */
const awakeUntil = new Map<string, number>();
/** How long a track played from outside the song (a keyboard) stays awake */
const HELD_SECONDS = 30;
/**
 * Seconds a track is kept awake after its last note ends: for its release, and longer for its
 * echoes, or a plugin's own (a bell model rings on, a synth may have its own delay). A Reverb's
 * room longer than that (a hall or a church at a long decay, a pre-delay in time with a slow
 * song) is waited out as the export waits for it (effectTails.ts), with a little more for the release.
 */
const tailOf = (lt: LiveTrack) => {
  const t = lt.applied;
  const fx = t?.fx;
  const tail = fx?.reverb.on || fx?.echo.on || fx?.chorus.on || t?.plugin || t?.pluginFx?.length ? 14 : 6;
  return t && fx?.reverb.on ? Math.max(tail, insertTailSeconds({ reverb: fx.reverb }, stripTempo, 60, movingFx(t)) + 2) : tail;
};
let sleepTimer = 0;

function wake(trackId: string, lt: LiveTrack, until: number) {
  if ((awakeUntil.get(trackId) ?? 0) < until) awakeUntil.set(trackId, until);
  lt.ringsUntil = Math.max(lt.ringsUntil, until);
  ringingUntil = Math.max(ringingUntil, until);
  lt.strip.sleep(false);
}

/**
 * Until when (audio clock) anything played into any strip may still ring: a bus or a return
 * sounds with what plays into it, an audio track with its clips (stopped: for the longest tail).
 */
let ringingUntil = -Infinity;
const RING_AFTER_STOP = 14;

/** Whether a change to this track's strip now could be heard (see mayBeHeard). */
function heardNow(lt: LiveTrack): boolean {
  const ctx = liveMix.bus.context;
  // (An armed track plays its input through the strip whenever the input sounds)
  const kind = INSTRUMENTS[lt.instrumentKey]?.kind;
  const mix = !!lt.instrument.clipBus || kind === 'bus' || kind === 'return' || !!lt.applied?.isArmed;
  return mayBeHeard({
    running: ctx.rawContext.state === 'running',
    playing: ctx.transport.state === 'started',
    now: ctx.currentTime,
    ringsUntil: lt.applied?.isArmed ? Infinity : mix ? ringingUntil : lt.ringsUntil,
  });
}

/** Run `then` once the audio has played up to `at` (at once if it isn't running: nothing can be heard). */
function whenPlayed(at: number, then: () => void): void {
  const raw = liveMix.bus.context.rawContext;
  const check = () => {
    if (raw.state === 'running' && raw.currentTime < at) window.setTimeout(check, Math.max(20, (at - raw.currentTime) * 1000 + 30));
    else safely(then);
  };
  window.setTimeout(check, Math.max(0, (at - raw.currentTime) * 1000) + 30);
}

/** A feed for an instrument, into `strip` (see LiveTrack.feed). */
function feedInto(strip: TrackStrip): Tone.Gain {
  const feed = new Tone.Gain({ context: liveMix.bus.context, gain: 1 });
  feed.connect(strip.input);
  return feed;
}

/**
 * Let go of a track's instrument while it may be sounding, for another on the same strip (a new
 * feed): nothing more goes to it from now, its voices are released, and it rings out through its
 * feed, which fades to silence; both are disposed once that has played (see letGoQuietly.ts).
 * The strip stays awake meanwhile.
 */
function retireInstrument(trackId: string, lt: LiveTrack): void {
  const { instrument, feed } = lt;
  letGoOf(instrument);
  safely(() => instrument.releaseAll());
  const plan = retirePlan(liveMix.bus.context.rawContext.currentTime);
  safely(() => {
    feed.gain.setValueAtTime(1, plan.hold);
    feed.gain.linearRampToValueAtTime(0, plan.silent);
  });
  lt.feed = feedInto(lt.strip);
  if (live.get(trackId) === lt) wake(trackId, lt, plan.dispose);
  whenPlayed(plan.dispose, () => {
    instrument.dispose();
    feed.dispose();
  });
}

/** A plugin on it listens to another track: it goes on following that track while this one is silent, as it does in an export */
const keyed = (lt: LiveTrack) => !!lt.applied?.pluginFx?.some((p) => p.sidechain && !p.bypass);
const canSleep = (lt: LiveTrack) => {
  const kind = INSTRUMENTS[lt.instrumentKey]?.kind;
  return !lt.instrument.clipBus && kind !== 'bus' && kind !== 'return' && !lt.applied?.fx.pump.on && !lt.applied?.isArmed && !keyed(lt);
};

/** What the scheduler plays on a track, at `time` for `seconds`: it stays awake until that's over and has rung out. */
export function trackActivity(trackId: string, time: number, seconds: number): void {
  const lt = live.get(trackId);
  if (lt) wake(trackId, lt, time + seconds + tailOf(lt));
}

/** Check for tracks to put to sleep while the song plays; wake them all when it stops. */
function watchSleep() {
  const transport = liveMix.bus.context.transport;
  const check = () => {
    const playing = transport.state === 'started';
    const now = liveMix.bus.context.currentTime;
    for (const [id, lt] of live) {
      if (!playing || !canSleep(lt)) {
        lt.strip.sleep(false);
        continue;
      }
      if (now > (awakeUntil.get(id) ?? 0)) lt.strip.sleep(true);
    }
    if (!playing) awakeUntil.clear();
  };
  // A track just started with nothing to play for a while goes to sleep after a moment
  transport.on('start', () => {
    const now = liveMix.bus.context.currentTime;
    for (const id of live.keys()) awakeUntil.set(id, Math.max(awakeUntil.get(id) ?? 0, now + 2));
  });
  transport.on('stop', () => {
    ringingUntil = Math.max(ringingUntil, liveMix.bus.context.currentTime + RING_AFTER_STOP);
    check();
  });
  sleepTimer = window.setInterval(check, 500);
}

/** Whether an instrument the song plays is still getting its sounds (downloading recordings, starting a plugin). */
const stillLoading = (lt: LiveTrack) => lt.audible && !lt.loaded && !lt.failed && !lt.waited;
/** ...or a room (a reverb's, a guitar's studio) is still being made (see roomIR.ts roomsMaking). */
export const liveSoundsLoading = (): boolean => [...live.values()].some(stillLoading) || roomsMaking().length > 0;

/**
 * Resolves once every instrument the song plays has its sounds, and every room being made is
 * there, or after `ms`. Play waits for it: notes played before their recordings arrived were lost,
 * so a song opened and played at once started with its piano missing (and, its reverb made a few
 * milliseconds at a time, without its reverb).
 */
export function liveSoundsReady(ms: number): Promise<void> {
  const pending = [...live.values()].filter(stillLoading);
  const rooms = roomsMaking();
  if (!pending.length && !rooms.length) return Promise.resolve();
  const all = Promise.all([...pending.map((lt) => lt.instrument.ready.catch(() => undefined)), ...rooms.map((r) => r.catch(() => undefined))]).then(() => undefined);
  const timeout = new Promise<void>((resolve) => setTimeout(resolve, ms));
  // One that took too long (a plugin that never says it's ready) isn't waited for again
  return Promise.race([all, timeout]).then(() => pending.forEach((lt) => (lt.waited = true)));
}

/** Where an Audio track's clips play, muted or not (its strip silences it, and un-muting mid-clip is then heard at once). */
const busRebuilt = new Set<(trackId: string) => void>();
/** Called when a track's clip bus is replaced (its instrument rebuilt), so its audio clips move to the new one. */
export function onClipBusRebuilt(listener: (trackId: string) => void): void {
  busRebuilt.add(listener);
}

const gone = new Set<(inst: TrackInstrument) => void>();
/** Told when a track's live instrument is let go of (its track deleted, or given another instrument): nothing more is to go to it. */
export function onInstrumentGone(listener: (inst: TrackInstrument) => void): void {
  gone.add(listener);
}
const wentAlready = new WeakSet<TrackInstrument>();
/** Tell the listeners `inst` is gone (once): when it's let go of, or disposed. */
function letGoOf(inst: TrackInstrument): void {
  if (wentAlready.has(inst)) return;
  wentAlready.add(inst);
  gone.forEach((l) => safely(() => l(inst)));
}

/**
 * A track's live instrument. The player's wheel (a bend sent `live`) stays where it's held while
 * the song's bend is at rest: a song's bend of centre (where playback starts, the loop goes round,
 * a bent note ends) sends the wheel's instead, and a bend of the song's own sent after the wheel
 * moved takes the wheel over (not a sounding note's later steps, given as they come due: the
 * wheel is back once that note ends), as a plugin does it itself (wamPlugin.ts).
 */
function liveInstrument(...args: Parameters<typeof createInstrument>): TrackInstrument {
  // (A plugin's sidechain hears the other track's strip: strips are made before any plugin is in)
  const inst = createInstrument(args[0], args[1], { ...args[2], keyOf: (trackId) => live.get(trackId)?.strip.keyTap() });
  const dispose = inst.dispose;
  inst.dispose = () => {
    letGoOf(inst);
    dispose.call(inst);
  };
  if (!inst.bend) return inst;
  watchBendBack(inst);
  const bend = inst.bend!;
  if (args[0] === 'plugin') return inst;
  let wheel: number | undefined;
  /** When the wheel moved last (see bendStamp) */
  let wheelAt = -Infinity;
  /**
   * The song's centres sent ahead of their time (a bent note's end, sent with the note): a wheel
   * moved before one comes is sent again there, so the song at rest leaves it where it's held.
   */
  let centres: number[] = [];
  const now = () => liveMix.bus.context.currentTime;
  inst.bend = (cents, time, live, cut, sent) => {
    if (cut) centres = centres.filter((t) => t < time);
    if (live) {
      wheel = cents === 0 ? undefined : cents;
      wheelAt = bendStamp();
    } else if (cents !== 0) {
      if (sent === undefined || sent > wheelAt) wheel = undefined;
      centres = centres.filter((t) => t < time);
    } else if (time > now()) {
      if (centres.length > 64) centres = centres.filter((t) => t > now());
      centres.push(time);
    }
    bend(live || cents !== 0 ? cents : (wheel ?? 0), time, live, cut);
    if (live) {
      const at = now();
      centres = centres.filter((t) => t > at);
      for (const t of centres) bend(cents, t, live);
    }
  };
  return inst;
}

/**
 * Bends played live that outlast what they belonged to: an MPE note let go while bent on an
 * instrument that bends as a whole keeps its bend through its release (and the pedal's hold), so
 * its tail doesn't jump back. `back` sets the instrument where it goes next, just before its next
 * note starts (a key or the song's), or once the tail has had `seconds` to end. Forgotten when
 * another bend takes over (a wheel, a note's own bend, the song's) or every voice is let go.
 */
interface BendBack {
  back: (time: number) => void;
  timer?: ReturnType<typeof setTimeout>;
}
const bendsBack = new Map<TrackInstrument, BendBack>();
/** Hold the bend in force on `inst` until its next note, or `seconds` from now (none: the next note only). */
export function holdBendTillNextNote(inst: TrackInstrument, back: (time: number) => void, seconds?: number): void {
  forgetBendBack(inst);
  const held: BendBack = { back };
  if (seconds !== undefined) held.timer = setTimeout(() => bendsBack.get(inst) === held && bendBack(inst, liveMix.bus.context.currentTime), seconds * 1000);
  bendsBack.set(inst, held);
}
/** Whether `inst` still holds a bend from holdBendTillNextNote. */
export const holdsBend = (inst: TrackInstrument): boolean => bendsBack.has(inst);
function forgetBendBack(inst: TrackInstrument): void {
  const held = bendsBack.get(inst);
  if (!held) return;
  bendsBack.delete(inst);
  if (held.timer !== undefined) clearTimeout(held.timer);
}
function bendBack(inst: TrackInstrument, time: number): void {
  const held = bendsBack.get(inst);
  if (!held) return;
  forgetBendBack(inst);
  safely(() => held.back(time));
}
/** Seconds before a note's start its instrument's held bend goes back (so the note starts on it, and its own bend at its start still wins). */
const BACK_BEFORE_NOTE = 0.001;
/** While the song's own notes are played (see songNotes): not a note from outside the song. */
let inSong = 0;
/** Play the song's own notes (the scheduler): a note played meanwhile isn't one from outside it (see onLiveNote). */
export function songNotes(play: () => void): void {
  inSong++;
  try {
    play();
  } finally {
    inSong--;
  }
}
const liveNotes = new Set<(inst: TrackInstrument, time: number) => void>();
/**
 * Told of every note played on a live instrument from outside the song (a key, a pad, note repeat,
 * a preview), at its time: a song note ringing on with its bend lets go of it (the scheduler).
 */
export function onLiveNote(listener: (inst: TrackInstrument, time: number) => void): void {
  liveNotes.add(listener);
}
function watchBendBack(inst: TrackInstrument): void {
  const before = (time: number) => {
    if (!inSong) liveNotes.forEach((l) => safely(() => l(inst, time)));
    if (!bendsBack.size) return;
    bendBack(inst, Math.max(liveMix.bus.context.currentTime, time - BACK_BEFORE_NOTE));
  };
  const { play, noteOn, noteVoice, glideVoice, bend } = inst;
  inst.play = (notes, time) => {
    if (notes.length) before(time);
    play(notes, time);
  };
  if (noteOn)
    inst.noteOn = (note, time) => {
      before(time);
      return noteOn(note, time);
    };
  if (noteVoice)
    inst.noteVoice = (note, time) => {
      before(time);
      return noteVoice(note, time);
    };
  if (glideVoice)
    inst.glideVoice = (note, time) => {
      before(time);
      return glideVoice(note, time);
    };
  // Any bend but the song's back at rest (a jump's too: it leaves a live bend where it is) takes over
  inst.bend = (cents, time, live, cut, sent) => {
    if (live || cents !== 0) forgetBendBack(inst);
    bend!(cents, time, live, cut, sent);
  };
}

const heardAgain = new Set<(trackId: string) => void>();
/**
 * Told when a track's instrument may have missed what the song sent it (its controller values): it
 * was silent and is heard again, its plugin has just loaded, or its voices were all let go.
 */
export function onTrackHeardAgain(listener: (trackId: string) => void): void {
  heardAgain.add(listener);
}
const letGo = new Set<() => void>();
/** Told when every track's voices have been let go (Stop, Pause, Free memory): nothing played before sounds on. */
export function onVoicesLetGo(listener: () => void): void {
  letGo.add(listener);
}
function heardTrack(lt: LiveTrack): void {
  for (const [id, t] of live) if (t === lt) heardAgain.forEach((l) => safely(() => l(id)));
}

export function getLiveClipBus(trackId: string): NativeBus | undefined {
  return live.get(trackId)?.instrument.clipBus;
}

/**
 * Release sustained voices so nothing hangs after Stop. `heard`: on Pause, the time on the audio
 * clock being heard now, which the pause keeps (see TrackInstrument.releaseAll).
 */
export function releaseAllLiveVoices(heard?: number): void {
  for (const lt of live.values()) {
    safely(() => lt.instrument.releaseAll(heard));
    lt.strip.resendPluginControls();
    // A bend left by a clip's expression ends with playback (with any sent for later: a note's
    // slide), and so does the wheel played live: centred and forgotten (sent as the wheel's, so
    // it isn't kept as the player's)
    if (lt.instrument.bend) safely(() => lt.instrument.bend!(0, liveMix.bus.context.currentTime, true, true));
  }
  for (const inst of [...bendsBack.keys()]) forgetBendBack(inst);
  letGo.forEach((l) => safely(l));
  // (Let go while playing, as Free memory does: its controllers are set again where the song is)
  for (const lt of live.values()) heardTrack(lt);
}

/** Play notes right now through a track's instrument and effects (piano-roll previews). */
export function previewTrackNotes(trackId: string, notes: PlayableNote[]): void {
  const lt = live.get(trackId);
  if (!lt || !notes.length) return;
  wake(trackId, lt, liveMix.bus.context.currentTime + HELD_SECONDS);
  // On the audio clock as it is now: Tone.now() would add the look-ahead (a tenth of a second or more)
  safely(() => lt.instrument.play(notes, liveMix.bus.context.currentTime));
}

/**
 * Rebuild the live instruments playing `key` whose sample download failed, on the same strip.
 * Instruments built while the download was failing have no sounds attached, and never get any.
 */
export function reloadInstrument(key: InstrumentKey): void {
  for (const [id, lt] of live) {
    if (lt.instrumentKey !== key || !lt.failed) continue;
    retireInstrument(id, lt);
    lt.instrument = liveInstrument(key, lt.feed, trackInstrumentOptions(lt.applied));
    watchDownload(lt);
  }
}

/**
 * Try a recorded instrument's download again (the track header's "!", the inspector's and the
 * instrument browser's Retry). On success the status turns Ready and recoverFailedDownloads
 * rebuilds the tracks that failed. Rejects if it failed again (the status shows the error).
 */
export async function retryInstrumentDownload(key: InstrumentKey): Promise<void> {
  // (a sampled instrument's first recordings, as when it first loaded: a big set never loads whole)
  await (isSamplerKey(key) ? loadQuick(key) : loadSamples(key));
}

/**
 * Keep failed recorded instruments recoverable, for as long as the timeline is mounted:
 * - Whenever an instrument's samples finish downloading, rebuild the tracks whose download had
 *   failed, so they play. That covers every way a download can be retried: Retry, the "!", an
 *   instrument browser key or deck pad, another track with that instrument, a WAV export.
 * - When the browser comes back online, retry every failed download.
 * Returns an uninstall function.
 */
export function recoverFailedDownloads(): () => void {
  const unsubscribe = useAudioStore.subscribe((state, prev) => {
    if (state.instrumentStatus === prev.instrumentStatus) return;
    for (const [key, status] of Object.entries(state.instrumentStatus)) {
      if (status === 'ready' && prev.instrumentStatus[key] !== 'ready') void rebuildInLiveContext(key as InstrumentKey);
    }
  });
  const onOnline = () => {
    const status = useAudioStore.getState().instrumentStatus;
    for (const [key, s] of Object.entries(status)) {
      if (s === 'error') void retryInstrumentDownload(key as InstrumentKey).catch(() => {});
    }
  };
  window.addEventListener('online', onOnline);
  return () => {
    unsubscribe();
    window.removeEventListener('online', onOnline);
  };
}

/** reloadInstrument, once the live context is current: a WAV export makes its offline context the global one while it sets up. */
async function rebuildInLiveContext(key: InstrumentKey): Promise<void> {
  while (Tone.getContext() !== liveMix.bus.context) await new Promise((resolve) => setTimeout(resolve, 50));
  reloadInstrument(key);
}
