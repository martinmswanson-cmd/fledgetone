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

/** Why a render (an export, a freeze, a resample) can't play an installed plugin yet. */
export const NATIVE_RENDER_WORDS = (name: string): string =>
  `${name} is a plugin installed on this computer, and exports can't play those yet. To export the rest of the song now, mute that track.`;
