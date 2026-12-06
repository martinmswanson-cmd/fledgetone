import * as Tone from 'tone';
import { connectOut, createBus, createVoiceSet, onceStruck, strikeLive } from './native';
import type { NativeVoice } from './native';
import type { PlayableNote } from '../instruments';
import { safely } from '../instruments';
import { combNote, renderDamperBuzz, renderTine, stillRinging } from '../musicBoxSynth';
import { noiseKey, seededRandom } from '../seededNoise';
import { noteJitter } from '../songPlace';
import type { TrackPlan } from '../samplers/songSamples';

/**
 * The Music Box: a cylinder music box's steel comb, synthesized (musicBoxSynth.ts). Each tine is
 * rendered once per sample rate, the first time it's played (or ahead, for an export: prepare),
 * and kept; a note is one buffer source and one gain, so it plays the same live and in an export,
 * and nothing runs between notes.
 *
 * Like the real thing: notes off the comb (F3 to C7) move by octaves onto it; a note rings out
 * however long it's written (a music box can't hold or stop a tine); each tine of a track's comb is
 * tuned a little off, the track's seed picking how, and each pluck a hair differently again (its
 * place in the song: noteJitter); and a tine plucked again while it still rings is stopped by its
 * damper first, which buzzes against it as loud as the tine still was.
 *
 * The rendered tines are shared by every music box at a rate (their noise is seeded by the note,
 * not the track: a track's own comb differs by its tuning, applied as the note plays), so ten
 * tracks of music box cost the memory of one.
 */

/** How far each tine of a comb is tuned off true at most, cents (the track's seed picks it). */
const TUNING_CENTS = 2.5;
/** How far each pluck differs from the next at most, cents. */
const PLUCK_CENTS = 1.2;
/** How quickly the damper stops a ringing tine, seconds. */
const DAMP = 0.012;
/** The damper's buzz against the level the tine still rang at. */
const BUZZ_LEVEL = 0.5;
/** A tine ringing quieter than this (of its pluck) is stopped without a buzz the ear would hear. */
const BUZZ_FLOOR = 0.03;

/** Rendered tines and buzzes, by rate, what and note: shared by every Music Box (and an export at the same rate reuses the live ones). */
const rendered = new Map<string, Float32Array>();
/** Rendered sounds kept at most (the oldest go first): a whole comb's tines and buzzes, twice. */
const MAX_RENDERED = 180;

function samplesFor(what: 'tine' | 'buzz', midi: number, sampleRate: number): Float32Array {
  const key = `${sampleRate}|${what}|${midi}`;
  let x = rendered.get(key);
  if (!x) {
    const seed = noiseKey(0, `music-box-${what}-${midi}`);
    x = what === 'tine' ? renderTine(midi, sampleRate, seed) : renderDamperBuzz(midi, sampleRate, seed);
    if (rendered.size >= MAX_RENDERED) rendered.delete(rendered.keys().next().value!);
    rendered.set(key, x);
  }
  return x;
}

/** A tine still ringing: its voice, when it was plucked and how loud. */
interface Ringing {
  voice: NativeVoice;
  start: number;
  level: number;
}

/** `seed`: the track's (see trackSeed), which tunes its comb. */
export function createMusicBox(output: Tone.InputNode, seed = 0) {
  const { bus, raw, input } = createBus(output);
  const voices = createVoiceSet(raw);
  /** This box's buffers of the shared renders (dropped when a render is let go) */
  const buffers = new Map<string, { samples: Float32Array; buffer: AudioBuffer }>();
  /** The last pluck of each tine, for the damper */
  const ringing = new Map<number, Ringing>();
  /** Each tine's tuning on this comb, cents */
  const tuning = new Map<number, number>();

  const bufferFor = (what: 'tine' | 'buzz', midi: number): AudioBuffer => {
    const samples = samplesFor(what, midi, raw.sampleRate);
    const key = `${what}${midi}`;
    const had = buffers.get(key);
    if (had?.samples === samples) return had.buffer;
    const buffer = raw.createBuffer(1, samples.length, raw.sampleRate);
    buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
    buffers.set(key, { samples, buffer });
    return buffer;
  };
  const tuningOf = (midi: number): number => {
    let cents = tuning.get(midi);
    if (cents === undefined) {
      cents = TUNING_CENTS * (seededRandom(noiseKey(seed, `music-box-tuning-${midi}`))() * 2 - 1);
      tuning.set(midi, cents);
    }
    return cents;
  };

  /** One source of `buffer` at `t` (on a whole sample), `gain` loud, `rate` as its playback rate. */
  const sound = (buffer: AudioBuffer, t: number, gain: number, rate: number): NativeVoice => {
    const src = raw.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = rate;
    const amp = raw.createGain();
    amp.gain.value = gain;
    src.connect(amp);
    connectOut(amp, input);
    src.start(t);
    const voice: NativeVoice = { start: t, stopAt: t + buffer.duration / rate + 0.005, sources: [src], nodes: [src, amp], amp };
    voices.add(voice);
    return voice;
  };

  const pluck = (n: PlayableNote, start: number) => {
    const midi = combNote(Tone.Frequency(n.note).toMidi());
    if (!Number.isFinite(midi)) return;
    // On a whole sample: Chrome starts a buffer between samples by interpolating it, which would
    // differ with where the note fell
    const t = Math.round(start * raw.sampleRate) / raw.sampleRate;
    const level = Math.max(0, Math.min(1, n.velocity)) ** 1.5;
    if (!(level > 0)) return;
    const cents = tuningOf(midi) + PLUCK_CENTS * noteJitter(n.note, t, 53);
    const rate = 2 ** (cents / 1200);
    // The damper meets the tine still ringing (as it was before this strike: see onceStruck)
    const was = ringing.get(midi);
    const left = was && was.start < t && was.voice.stopAt > t ? was.level * stillRinging(midi, t - was.start) : 0;
    if (left > BUZZ_FLOOR) sound(bufferFor('buzz', midi), t, left * BUZZ_LEVEL, 1);
    const voice = sound(bufferFor('tine', midi), t, level, rate);
    onceStruck(() => {
      const before = ringing.get(midi);
      if (before && before.voice !== voice && before.start <= t) voices.release(before.voice, t, DAMP);
      ringing.set(midi, { voice, start: t, level });
    });
  };

  /** Notes plucked together: one each tine (two notes folded onto one tine are one pluck, the louder). */
  const play = (notes: PlayableNote[], time: number) => {
    strikeLive(bus.context, time, (start) => {
      const byTine = new Map<number, PlayableNote>();
      for (const n of notes) {
        const midi = combNote(Tone.Frequency(n.note).toMidi());
        const had = byTine.get(midi);
        if (!had || n.velocity > had.velocity) byTine.set(midi, n);
      }
      for (const n of byTine.values()) safely(() => pluck(n, start));
    });
  };

  return {
    play,
    /** A key held: plucked, and it rings out on its own (a tine can't be held or stopped). */
    hold: (note: PlayableNote, time: number) => {
      play([note], time);
      return () => {};
    },
    /** Render ahead the tines these notes pluck (an export waits for it). */
    prepare: (plan: TrackPlan) => {
      for (const n of plan.notes) {
        const midi = combNote(Tone.Frequency(n.note).toMidi());
        if (Number.isFinite(midi)) bufferFor('tine', midi);
      }
      return Promise.resolve();
    },
    releaseAll: () => {
      voices.releaseAll(raw.currentTime);
      ringing.clear();
    },
    dispose: () => {
      voices.stopAll();
      ringing.clear();
      bus.dispose();
    },
  };
}
export type MusicBox = ReturnType<typeof createMusicBox>;
