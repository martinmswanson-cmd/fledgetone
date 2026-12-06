import * as Tone from 'tone';
import type { TrackFx } from '../../store/timelineTypes';
import { ECHO_BEATS, REVERB_DECAY_MAX } from '../../store/timelineTypes';
import { writeTime } from './lightFx';
import { paramSetter as smoothParamSetter } from './smoothParam';
import { INSERT_ROOM, insertRoomChannels, insertRoomChannelsSoon, ROOM_STYLES, type InsertStyle } from './roomIR';
import { keepOn } from '../keepOn';
import { decodeSound, useSoundLibrary } from '../soundLibrary';
import { roomImpulse } from './busEffects';
import { knowRecordedRooms, REVERB_SYNC_MAX_SECONDS, reverbPreSeconds } from '../effectTails';

/**
 * The Delay and Reverb inserts: a track's own echoes and room, as against the shared master
 * reverb and delay its sends feed. On a return track at full mix they are a return's effect,
 * fed by any track's send. Both are built from plain Web Audio nodes, like lightFx.ts.
 */

export interface SpaceUnit {
  input: Tone.Gain;
  output: Tone.Gain;
  dispose: () => void;
}

/** Set native params, gliding over about `ramp` seconds (0 = at once), at writeTime (see smoothParam.ts). */
const paramSetter = (raw: BaseAudioContext) => smoothParamSetter(() => writeTime(raw));

/** An equal-power wet/dry pair for a mix of 0 to 1. */
const mixGains = (mix: number): [wet: number, dry: number] => {
  const m = Math.max(0, Math.min(1, mix));
  return [Math.sin((m * Math.PI) / 2), Math.cos((m * Math.PI) / 2)];
};

/** The longest echo: a half note at 30 BPM. */
const ECHO_MAX_SECONDS = 4;

export interface EchoUnit extends SpaceUnit {
  set: (s: TrackFx['echo'], bpm: number, ramp: number) => void;
}

/**
 * Echoes at a note value of the tempo. Each side has a delay whose output goes through a tone
 * low-pass and back in: to its own side (stereo echoes) or across to the other side (ping-pong,
 * fed the two sides summed into the left so the repeats bounce left, right, left...). Switching
 * between the two only moves gains, so it can change while playing.
 */
export function createEcho(settings: TrackFx['echo'], bpm: number): EchoUnit {
  const input = new Tone.Gain(1);
  input.channelCount = 2;
  input.channelCountMode = 'explicit';
  const output = new Tone.Gain(1);
  const raw = input.context.rawContext as unknown as BaseAudioContext;
  const setParam = paramSetter(raw);
  const into = input.input as unknown as AudioNode;
  const out = output.input as unknown as AudioNode;

  const dry = raw.createGain();
  into.connect(dry);
  dry.connect(out);

  const split = raw.createChannelSplitter(2);
  const merge = raw.createChannelMerger(2);
  into.connect(split);
  const delays = [raw.createDelay(ECHO_MAX_SECONDS), raw.createDelay(ECHO_MAX_SECONDS)];
  const tones = [raw.createBiquadFilter(), raw.createBiquadFilter()];
  // Into each side's delay: its own side (stereo), or both sides into the left (ping-pong)
  const feedIn = [raw.createGain(), raw.createGain()];
  const crossIn = raw.createGain();
  // Back into a delay: the same side's echo (stereo), or the other side's (ping-pong)
  const straight = [raw.createGain(), raw.createGain()];
  const cross = [raw.createGain(), raw.createGain()];
  const wet = raw.createGain();
  for (let side = 0; side < 2; side++) {
    tones[side].type = 'lowpass';
    tones[side].Q.value = 0.5;
    split.connect(feedIn[side], side);
    feedIn[side].connect(delays[side]);
    delays[side].connect(tones[side]);
    tones[side].connect(merge, 0, side);
    tones[side].connect(straight[side]);
    straight[side].connect(delays[side]);
    tones[side].connect(cross[side]);
    cross[side].connect(delays[1 - side]);
  }
  split.connect(crossIn, 1);
  crossIn.connect(delays[0]);
  merge.connect(wet);
  wet.connect(out);

  const set: EchoUnit['set'] = (s, tempo, ramp) => {
    const seconds = Math.min(ECHO_MAX_SECONDS, (ECHO_BEATS[s.time] ?? 0.5) * (60 / Math.max(1, tempo)));
    delays.forEach((d) => setParam(d.delayTime, seconds, ramp));
    tones.forEach((t) => setParam(t.frequency, s.tone, ramp));
    const fb = Math.max(0, Math.min(0.9, s.feedback));
    const pp = s.pingPong;
    setParam(feedIn[0].gain, pp ? 0.5 : 1, ramp);
    setParam(crossIn.gain, pp ? 0.5 : 0, ramp);
    setParam(feedIn[1].gain, pp ? 0 : 1, ramp);
    straight.forEach((g) => setParam(g.gain, pp ? 0 : fb, ramp));
    cross.forEach((g) => setParam(g.gain, pp ? fb : 0, ramp));
    const [w, d] = mixGains(s.mix);
    setParam(wet.gain, w, ramp);
    setParam(dry.gain, d, ramp);
  };
  set(settings, bpm, 0);
  return {
    input,
    output,
    set,
    dispose: () => {
      [dry, split, merge, ...delays, ...tones, ...feedIn, crossIn, ...straight, ...cross, wet].forEach((n) => n.disconnect());
      input.dispose();
      output.dispose();
    },
  };
}

/**
 * A reverb insert's impulse response at a middle decay of `decay` seconds: a designed room
 * (`room`, roomIR.ts's INSERT_ROOM unless another is chosen: early reflections, then a tail whose
 * highs die sooner than its lows, different on each side), as loud on music as the plain noise
 * tail it took over from.
 */
export function reverbImpulse(raw: BaseAudioContext, decay: number, room: InsertStyle = INSERT_ROOM as InsertStyle): AudioBuffer {
  return impulseOf(raw, insertRoomChannels(insertDecay(decay), raw.sampleRate, room));
}

/** reverbImpulse made while the page plays, a few milliseconds at a time (see roomIR.ts madeSoon). */
export async function reverbImpulseSoon(raw: BaseAudioContext, decay: number, room: InsertStyle = INSERT_ROOM as InsertStyle): Promise<AudioBuffer> {
  return impulseOf(raw, await insertRoomChannelsSoon(insertDecay(decay), raw.sampleRate, room));
}

const insertDecay = (decay: number) => Math.max(0.05, Math.min(REVERB_DECAY_MAX, decay));

/** The decay (seconds) a Reverb insert set to `decay` makes its room at: to the nearest 50 ms (see createReverb), within the insert's range. */
export const insertRoomDecay = (decay: number): number => insertDecay(Math.round(decay * 20) / 20);

function impulseOf(raw: BaseAudioContext, [l, r]: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>]): AudioBuffer {
  const buffer = raw.createBuffer(2, l.length, raw.sampleRate);
  buffer.copyToChannel(l, 0);
  buffer.copyToChannel(r, 1);
  return buffer;
}

export interface ReverbUnit extends SpaceUnit {
  /** `bpm`: the song's tempo, which a pre-delay set to a note value follows. */
  set: (s: TrackFx['reverb'], bpm: number, ramp: number) => void;
}

/** Seconds a live Reverb insert's tail takes to come in once its first room is made (see createReverb). */
const FIRST_TAIL_FADE = 0.03;
/**
 * Seconds a live Reverb insert takes to move over to a new room (another style, decay or
 * recording): the sound goes into the new room over this while the old one rings out what it
 * already heard, as the master reverb does (busEffects.ts), so nothing drops out or clicks.
 */
const ROOM_SWAP_FADE = 0.05;

// A recorded room's length, for how long a Reverb insert rings (effectTails.ts has no audio in it)
knowRecordedRooms((soundId) => useSoundLibrary.getState().metas[soundId]?.seconds);

/** Recorded rooms decoded ahead of an export, by sound and rate: an export's reverbs take theirs at once */
const recordedReady = new Map<string, AudioBuffer>();

/**
 * Decode the recorded rooms an export's Reverb inserts play through, before its graph is built
 * (which takes each at once). One that can't be read is left out: its reverb plays its designed
 * room. Call the returned function once the render is over.
 */
export async function prepareRecordedRooms(soundIds: readonly string[], rate: number): Promise<() => void> {
  const keys: string[] = [];
  await Promise.all(
    [...new Set(soundIds)].map(async (id) => {
      try {
        const key = `${id}@${rate}`;
        recordedReady.set(key, await decodeSound(id, rate));
        keys.push(key);
      } catch {
        // Not in this browser: the designed room stands in
      }
    })
  );
  return () => keys.forEach((k) => recordedReady.delete(k));
}

/**
 * input -> dry, plus input -> pre-delay -> convolver (the tail) -> tone low-pass -> wet. The tail
 * is a designed room `decay` long (`roomStyle`: the chamber unless another is chosen), or a
 * recorded one (`room`: an impulse response in the sound library, played at the level the
 * browser's convolver sets for it). The pre-delay is in ms, or a note value at `bpm` (`preSync`).
 * Live, a new room while it plays gets a convolver of its own that the sound moves over to, the
 * old one ringing out what it heard and then let go (ROOM_SWAP_FADE).
 */
export function createReverb(settings: TrackFx['reverb'], bpm: number): ReverbUnit {
  const input = new Tone.Gain(1);
  input.channelCount = 2;
  input.channelCountMode = 'explicit';
  const output = new Tone.Gain(1);
  const raw = input.context.rawContext as unknown as BaseAudioContext;
  const setParam = paramSetter(raw);
  const into = input.input as unknown as AudioNode;
  const out = output.input as unknown as AudioNode;
  const dry = raw.createGain();
  // (Long enough for a pre-delay in time with a slow song: a 1/8 note at 40 BPM)
  const pre = raw.createDelay(REVERB_SYNC_MAX_SECONDS);
  const tone = raw.createBiquadFilter();
  tone.type = 'lowpass';
  tone.Q.value = 0.5;
  const wet = raw.createGain();
  const offline = input.context.isOffline;
  // Live, the tail comes in through a gate, shut until its first room is made (a few milliseconds
  // at a time, see below) and then opened over FIRST_TAIL_FADE: a room handed to the convolver
  // while a part plays starts on whatever it hears then, which could come in with a click
  const gate = offline ? null : raw.createGain();
  if (gate) gate.gain.value = 0;
  const tailOut: AudioNode = gate ?? tone;
  /** A convolver with its own feed (the sound moves between two when the room changes) and its own level (to fade one still ringing when a third comes). */
  interface Tail {
    feed: GainNode;
    convolver: ConvolverNode;
    level: GainNode;
  }
  const makeTail = (feedGain: number): Tail => {
    const feed = raw.createGain();
    feed.gain.value = feedGain;
    const convolver = raw.createConvolver();
    convolver.normalize = false;
    const level = raw.createGain();
    pre.connect(feed);
    feed.connect(convolver);
    convolver.connect(level);
    level.connect(tailOut);
    return { feed, convolver, level };
  };
  const dropTail = (t: Tail) => {
    // (Its way in from the pre-delay too, or each change of room left a dead end hanging off it)
    try {
      pre.disconnect(t.feed);
    } catch {
      // Already let go (dispose disconnects the pre-delay from everything)
    }
    [t.feed, t.convolver, t.level].forEach((n) => n.disconnect());
  };
  // In an export the tail is never switched off part way between notes (see keepOn.ts)
  const letGo = keepOn(into);
  into.connect(dry);
  dry.connect(out);
  into.connect(pre);
  let tail = makeTail(1);
  if (gate) gate.connect(tone);
  tone.connect(wet);
  wet.connect(out);
  /** The tail ringing out after the last change of room, and its timer to be let go */
  let ringing: { tail: Tail; timer: ReturnType<typeof setTimeout> } | null = null;
  let decay = -1;
  let style: InsertStyle | undefined;
  let recorded: string | undefined;
  let made = 0;
  let gone = false;
  const play = (buffer: AudioBuffer, normalize: boolean) => {
    const first = !tail.convolver.buffer;
    if (first || offline) {
      // (The level is the convolver's to set for a recording, ours for a designed room)
      tail.convolver.normalize = normalize;
      tail.convolver.buffer = buffer;
      if (first && gate) {
        const at = raw.currentTime;
        gate.gain.setValueAtTime(0, at);
        gate.gain.linearRampToValueAtTime(1, at + FIRST_TAIL_FADE);
      }
      return;
    }
    // Live, into a new convolver: the sound moves over to it while the old one rings out (handed
    // a new room, a convolver drops what it was ringing at once: the tail stopped dead)
    const at = raw.currentTime + 0.005;
    if (ringing) {
      // The one still ringing from the change before is faded out quickly and let go
      const old = ringing.tail;
      clearTimeout(ringing.timer);
      old.level.gain.setValueAtTime(1, at);
      old.level.gain.linearRampToValueAtTime(0, at + ROOM_SWAP_FADE);
      setTimeout(() => dropTail(old), (ROOM_SWAP_FADE + 0.1) * 1000);
      ringing = null;
    }
    const before = tail;
    tail = makeTail(0);
    tail.convolver.normalize = normalize;
    tail.convolver.buffer = buffer;
    before.feed.gain.setValueAtTime(1, at);
    before.feed.gain.linearRampToValueAtTime(0, at + ROOM_SWAP_FADE);
    tail.feed.gain.setValueAtTime(0, at);
    tail.feed.gain.linearRampToValueAtTime(1, at + ROOM_SWAP_FADE);
    // Let go once it has rung out all it heard
    const seconds = (before.convolver.buffer?.duration ?? 0) + ROOM_SWAP_FADE + 0.2;
    const entry = {
      tail: before,
      timer: setTimeout(() => {
        if (ringing === entry) ringing = null;
        dropTail(before);
      }, seconds * 1000),
    };
    ringing = entry;
  };
  const set: ReverbUnit['set'] = (s, tempo, ramp) => {
    // A new tail only when its room changes: another recording, or a designed room of another
    // style or length (to the nearest 50 ms)
    const d = Math.round(s.decay * 20) / 20;
    const st: InsertStyle = s.roomStyle && ROOM_STYLES[s.roomStyle] ? s.roomStyle : (INSERT_ROOM as InsertStyle);
    if (s.room !== recorded || (!s.room && (d !== decay || st !== style))) {
      recorded = s.room;
      decay = s.room ? -1 : d;
      style = s.room ? undefined : st;
      const mine = ++made;
      // At once for an export (its rooms made beforehand, a little at a time: prepareRooms and
      // prepareRecordedRooms in exportWav.ts); live, a few milliseconds at a time (a long room
      // takes a few tenths of a second, more away from 44.1 kHz, where it's resampled), the tail
      // before playing on until it's ready (Play waits for a first one, see liveTracks.ts liveSoundsReady)
      const designed = () => {
        if (offline) play(reverbImpulse(raw, d, st), false);
        else
          void reverbImpulseSoon(raw, d, st).then((buffer) => {
            if (mine === made && !gone) play(buffer, false);
          });
      };
      if (!s.room) designed();
      else if (offline) {
        const source = recordedReady.get(`${s.room}@${raw.sampleRate}`);
        if (source) play(roomImpulse(source, input.context), true);
        else designed();
      } else
        void decodeSound(s.room, raw.sampleRate).then(
          (source) => {
            if (mine === made && !gone) play(roomImpulse(source, input.context), true);
          },
          // Not in this browser any more: the designed room stands in
          () => {
            if (mine === made && !gone) designed();
          }
        );
    }
    // (The room answers after its own short pre-delay: the setting's is the whole of it, where it can be)
    setParam(pre.delayTime, Math.max(0, reverbPreSeconds(s, tempo) - (s.room ? 0 : ROOM_STYLES[st].preDelay)), ramp);
    setParam(tone.frequency, s.tone, ramp);
    const [w, dr] = mixGains(s.mix);
    setParam(wet.gain, w, ramp);
    setParam(dry.gain, dr, ramp);
  };
  set(settings, bpm, 0);
  return {
    input,
    output,
    set,
    dispose: () => {
      gone = true;
      if (ringing) {
        clearTimeout(ringing.timer);
        dropTail(ringing.tail);
      }
      dropTail(tail);
      [dry, pre, gate, tone, wet].forEach((n) => n?.disconnect());
      letGo();
      input.dispose();
      output.dispose();
    },
  };
}

/** How long a track's own Delay and Reverb keep sounding after its last note (seconds): see effectTails.ts. */
export { insertTailSeconds } from '../effectTails';
