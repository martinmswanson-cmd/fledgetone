/**
 * Plugins installed on the computer (VST3, desktop app only), as a song names them: the address
 * `native:vst3/<id>` on a Plugin track, next to the app's own `builtin:` plugins and web plugins'
 * URLs. The id is the plugin's VST3 class id hashed to 8 hex digits (fledge-host's Scan.h), the
 * same on every computer, so a song finds its plugin wherever that plugin is installed.
 *
 * Also the pure parts of playing one (no Web Audio, tested in scripts/nativePlugins.test.mjs):
 * turning the studio's plugin events (WAM's, as the rest of the engine sends them) into the
 * host's messages stamped with their audio frame, and the settings a song keeps.
 */

export const NATIVE_PREFIX = 'native:';

/** The address of the installed VST3 plugin `uid`. */
export const nativeUrl = (uid: string): string => `${NATIVE_PREFIX}vst3/${uid.toLowerCase()}`;

/** Whether `url` names a plugin installed on the computer. */
export const isNativeUrl = (url: string): boolean => url.startsWith(NATIVE_PREFIX);

/** The plugin id in a `native:` address, or null if it isn't one this version can play. */
export function nativeUidOf(url: string): string | null {
  const m = /^native:vst3\/([0-9a-f]{8})$/i.exec(url.trim());
  return m ? m[1].toLowerCase() : null;
}

/** A time on the audio clock (seconds) as the frame it falls on. */
export const frameAt = (time: number, sampleRate: number): number => Math.max(0, Math.round(time * sampleRate));

/** A message for the plugin host (desktop/hostFrames.cjs checks them again). */
export type HostEvent =
  | { t: 'midi'; f: number; b: number[] }
  | { t: 'param'; f: number; id: string; v: number }
  | { t: 'tempo'; f: number; bpm: number; playing: boolean; beat?: number };

/**
 * One of the events the engine sends a plugin (`wam-midi`, `wam-automation`, `wam-transport`,
 * with `time` in audio seconds) as the host's message, or null for one it doesn't take.
 */
export function hostEventOf(event: unknown, sampleRate: number): HostEvent | null {
  if (!event || typeof event !== 'object') return null;
  const e = event as { type?: unknown; time?: unknown; data?: Record<string, unknown> };
  const time = typeof e.time === 'number' && Number.isFinite(e.time) ? e.time : null;
  if (time === null || !e.data) return null;
  const f = frameAt(time, sampleRate);
  switch (e.type) {
    case 'wam-midi': {
      const bytes = e.data.bytes;
      if (!Array.isArray(bytes) || bytes.length < 1 || bytes.length > 3) return null;
      const b = bytes.map((x) => (typeof x === 'number' && Number.isFinite(x) ? Math.max(0, Math.min(255, Math.round(x))) : 0));
      return { t: 'midi', f, b };
    }
    case 'wam-automation': {
      const { id, value } = e.data;
      if (typeof id !== 'string' || typeof value !== 'number' || !Number.isFinite(value)) return null;
      return { t: 'param', f, id, v: Math.max(0, Math.min(1, value)) };
    }
    case 'wam-transport': {
      const { tempo, playing, beat } = e.data;
      if (typeof tempo !== 'number' || !Number.isFinite(tempo) || tempo <= 0) return null;
      return { t: 'tempo', f, bpm: tempo, playing: !!playing, ...(typeof beat === 'number' && Number.isFinite(beat) ? { beat } : {}) };
    }
    default:
      return null;
  }
}

/** What a song keeps of an installed plugin's settings: the plugin's own saved state, as the host gives it. */
export interface NativeState {
  format: 'vst3';
  uid: string;
  /** The plugin's settings (JUCE's base64 of the VST3 state) */
  data: string;
}

export const nativeStateOf = (uid: string, data: string): NativeState => ({ format: 'vst3', uid, data });

/** The settings to give plugin `uid` from a saved song's state, or null (none saved, or another plugin's). */
export function savedDataFor(uid: string, state: unknown): string | null {
  if (!state || typeof state !== 'object') return null;
  const s = state as Partial<NativeState>;
  return s.format === 'vst3' && s.uid === uid && typeof s.data === 'string' && s.data ? s.data : null;
}

/** Why a render (an export, a freeze, a resample) couldn't play an installed plugin, and what to do. */
export const NATIVE_RENDER_WORDS = (name: string, why = 'it plays only in the Fledgetone desktop app, on a computer it is installed on'): string =>
  `${name} couldn't play in this export: ${why}. To export the rest of the song now, mute that track.`;

/**
 * The most of a plugin's own delay (its latency, in frames) a render takes off: an export
 * schedules notes a quarter of a second ahead of where it renders (exportWav's SCHEDULE_LEAD), so
 * it can only ask the host for sound that far ahead of the song. Plugins' delays are a few ms.
 */
export const MAX_LATENCY_SECONDS = 0.2;

/**
 * An installed plugin's sound in a render: what the host sends back, in order from its frame 0,
 * handed out by the song's frame. The plugin's delay comes off: song frame `s` is the host's frame
 * `s + latency`, so a note scheduled for a beat sounds on it, as the rest of the mix does.
 */
export class HostTake {
  private left = new Float32Array(0);
  private right = new Float32Array(0);
  /** The host frame `left[0]` holds */
  private base = 0;
  /** Host frames received: everything before this has come */
  private end = 0;
  readonly latency: number;
  constructor(latency: number) {
    this.latency = latency;
  }

  /** Host frames received so far. */
  get received(): number {
    return this.end;
  }

  /** Host frames the song's frames up to `songFrame` need. */
  needs(songFrame: number): number {
    return songFrame + this.latency;
  }

  /**
   * Keep the host's sound for its frames `start` on (`data`: `frames` per channel, channel by
   * channel). False if it doesn't follow on from what came before (the host skipped: never in a
   * render, which asks for every frame in turn).
   */
  add(start: number, frames: number, channels: number, data: Float32Array): boolean {
    if (start !== this.end || !(frames > 0) || data.length < frames * Math.max(1, channels)) return false;
    const kept = this.end - this.base;
    if (kept + frames > this.left.length) {
      const size = Math.max(kept + frames, this.left.length * 2);
      const grow = (old: Float32Array) => {
        const a = new Float32Array(size);
        a.set(old.subarray(0, kept));
        return a;
      };
      this.left = grow(this.left);
      this.right = grow(this.right);
    }
    this.left.set(data.subarray(0, frames), kept);
    this.right.set(channels > 1 ? data.subarray(frames, 2 * frames) : data.subarray(0, frames), kept);
    this.end += frames;
    return true;
  }

  /**
   * The song's frames `from` to `to` (both channels), and what came before them let go. Needs the
   * host's frames up to needs(to); `from` never goes back.
   */
  take(from: number, to: number): [Float32Array, Float32Array] {
    const a = from + this.latency;
    const b = to + this.latency;
    if (a < this.base || b > this.end || b < a) throw new Error('the plugin’s sound came out of order');
    const left = this.left.slice(a - this.base, b - this.base);
    const right = this.right.slice(a - this.base, b - this.base);
    // (What's left moves to the front: a render keeps about a second at a time)
    this.left.copyWithin(0, b - this.base, this.end - this.base);
    this.right.copyWithin(0, b - this.base, this.end - this.base);
    this.base = b;
    return [left, right];
  }
}
