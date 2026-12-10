/**
 * Playing a plugin installed on the computer (VST3) on a Plugin track, in the desktop app. wamHost's
 * loadWam hands it `native:` addresses (nativeAddress.ts); it gives back an instance shaped like a
 * Web Audio Module's, so the Plugin track, its saved settings, its window and automation lanes work
 * as they do for every other plugin.
 *
 * The plugin itself runs in a fledge-host program the desktop app starts (desktop/pluginHost.cjs,
 * desktop/native/fledge-host); its sound comes back into an AudioWorklet (nativeWorklet.ts) that
 * plays it into the track's strip. The engine's events (notes with their times, automation,
 * tempo) go to that worklet as the host's messages stamped with their frame, and on from there in
 * order with its requests for sound.
 *
 * Not in renders yet: an export, a freeze or a resample of a song with one stops and says why
 * (NativeRenderError) rather than leave the track out without a word. On the web or the phone app
 * it can't load, and says it needs the desktop app.
 */
import type { WamInstance } from '../wamHost';
import { nativePluginsApi, type NativeParam } from '../../native/desktopApp';
import { DEFAULT_LEAD_FRAMES, NATIVE_WORKLET, NATIVE_WORKLET_SOURCE } from './nativeWorklet';
import { hostEventOf, NATIVE_RENDER_WORDS, nativeStateOf, nativeUidOf, savedDataFor } from './nativeAddress';

/** A render (export, freeze, resample) met a plugin installed on the computer: its words say so plainly. */
export class NativeRenderError extends Error {}

const LEAD_KEY = 'fledgetone.nativeLead';
const STATS_KEY = 'fledgetone.nativeStats';

/** Frames of sound asked for ahead of the clock (a setting kept for trying others: see docs/DESKTOP.md). */
function leadFrames(): number {
  try {
    const n = Number(localStorage.getItem(LEAD_KEY));
    if (Number.isInteger(n) && n >= 128 && n <= 16384) return n;
  } catch {
    // Storage blocked
  }
  return DEFAULT_LEAD_FRAMES;
}

// --- The worklet's module, once per context ---

const modules = new WeakMap<BaseAudioContext, Promise<void>>();
let moduleUrl = '';
function loadModule(ctx: BaseAudioContext): Promise<void> {
  let loading = modules.get(ctx);
  if (!loading) {
    if (!moduleUrl) moduleUrl = URL.createObjectURL(new Blob([NATIVE_WORKLET_SOURCE], { type: 'text/javascript' }));
    loading = ctx.audioWorklet.addModule(moduleUrl);
    modules.set(ctx, loading);
    loading.catch(() => modules.delete(ctx));
  }
  return loading;
}

// --- Sound ports, as the desktop app's preload posts them ---

const arrived = new Map<string, MessagePort>();
const awaited = new Map<string, (port: MessagePort) => void>();
let listening = false;
function listen(): void {
  if (listening) return;
  listening = true;
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin) return;
    const id = (e.data as { fledgetoneNativePort?: unknown } | null)?.fledgetoneNativePort;
    if (typeof id !== 'string' || !e.ports[0]) return;
    const take = awaited.get(id);
    if (take) {
      awaited.delete(id);
      take(e.ports[0]);
    } else {
      arrived.set(id, e.ports[0]);
    }
  });
}

function portFor(id: string): Promise<MessagePort> {
  const port = arrived.get(id);
  if (port) {
    arrived.delete(id);
    return Promise.resolve(port);
  }
  return new Promise((resolve, reject) => {
    awaited.set(id, resolve);
    setTimeout(() => {
      if (awaited.delete(id)) reject(new Error('its sound never connected'));
    }, 10_000);
  });
}

// --- Measures, for tuning the lead (localStorage fledgetone.nativeStats = 1 logs them) ---

/** The latest measures of each playing plugin, by its host id. */
export interface NativeStats {
  name: string;
  /** Frames asked for ahead of the clock (what a key played live waits, at most, on top of the rest) */
  lead: number;
  sampleRate: number;
  /** In the last second: frames played as silence because their sound hadn't come */
  underrunFrames: number;
  /** In the last second: the loudest sample played (0 to 1 and over), to tell sound from silence */
  peak: number;
  /** In the last second: the least time any sound came before it was due (frames) */
  minMarginFrames: number | null;
  /** From the host, in its last second: events that came after their frame was rendered, and by how much at most */
  lateEvents: number;
  maxLateFrames: number;
  /** Times the host had to skip ahead (it fell behind), and how far */
  skips: number;
  skippedFrames: number;
  renderMaxMs: number;
  renderAvgMs: number;
  /** Dropout frames since the plugin started */
  totalUnderrunFrames: number;
}

const measures = new Map<string, NativeStats>();
export const nativePluginStats = (): NativeStats[] => [...measures.values()].map((m) => ({ ...m }));
const logging = (): boolean => {
  try {
    return localStorage.getItem(STATS_KEY) === '1';
  } catch {
    return false;
  }
};

let stoppedHandler: (message: string) => void = () => {};
/** Where it's said that a plugin stopped by itself (it crashed, or its program was closed): a toast. */
export function onNativePluginStopped(handler: (message: string) => void): void {
  stoppedHandler = handler;
}

/** An installed plugin's instance for the Plugin track whose address is `url`, in `ctx`, with the song's `state`. */
export async function createNativeInstance(ctx: BaseAudioContext, url: string, state: unknown, name = 'This track’s plugin'): Promise<WamInstance> {
  const uid = nativeUidOf(url);
  if (!uid) throw new Error('its address isn’t one this version of Fledgetone can play');
  if (typeof OfflineAudioContext !== 'undefined' && ctx instanceof OfflineAudioContext) throw new NativeRenderError(NATIVE_RENDER_WORDS(name));
  const api = nativePluginsApi();
  if (!api) throw new Error('it is installed on a computer, and plays only in the Fledgetone desktop app there');
  listen();
  await loadModule(ctx);
  const opened = await api.open(uid, ctx.sampleRate);
  const id = opened.id;
  let port: MessagePort;
  try {
    port = await portFor(id);
  } catch (err) {
    void api.close(id).catch(() => {});
    throw err;
  }
  const lead = leadFrames();
  const node = new AudioWorkletNode(ctx, NATIVE_WORKLET, { numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [2], processorOptions: { lead } });
  node.port.postMessage({ t: 'port', port }, [port]);
  const saved = savedDataFor(uid, state);
  if (saved) await api.control(id, { t: 'setState', data: saved }).catch(() => {});

  const sampleRate = ctx.sampleRate;
  const shown = opened.info.name || name;
  let closed = false;
  const m: NativeStats = { name: shown, lead, sampleRate, underrunFrames: 0, peak: 0, minMarginFrames: null, lateEvents: 0, maxLateFrames: 0, skips: 0, skippedFrames: 0, renderMaxMs: 0, renderAvgMs: 0, totalUnderrunFrames: 0 };
  measures.set(id, m);
  node.port.onmessage = (e: MessageEvent) => {
    const msg = e.data as { t?: string; stats?: Record<string, number>; code?: number | null } & Record<string, unknown>;
    if (msg?.t === 'stats') {
      m.underrunFrames = Number(msg.underrunFrames) || 0;
      m.peak = Number(msg.peak) || 0;
      m.minMarginFrames = typeof msg.minMarginFrames === 'number' ? msg.minMarginFrames : null;
      m.totalUnderrunFrames += m.underrunFrames;
      if (logging()) {
        console.log('[native plugin]', JSON.stringify(m));
        // (Where a check driving the app reads them: docs/DESKTOP.md, "Measuring")
        (window as unknown as { __fledgetoneNativeStats?: NativeStats[] }).__fledgetoneNativeStats = nativePluginStats();
      }
    } else if (msg?.t === 'host' && msg.stats) {
      const s = msg.stats;
      Object.assign(m, { lateEvents: s.lateEvents ?? 0, maxLateFrames: s.maxLateFrames ?? 0, skips: s.skips ?? 0, skippedFrames: s.skippedFrames ?? 0, renderMaxMs: s.renderMaxMs ?? 0, renderAvgMs: s.renderAvgMs ?? 0 });
    } else if (msg?.t === 'exit' && !closed) {
      closed = true;
      measures.delete(id);
      stoppedHandler(`${shown} stopped playing (its program closed${msg.code ? ` with code ${msg.code}` : ''}). Open the song again, or remove the track, to bring it back.`);
    }
  };

  const params = async (): Promise<NativeParam[]> => (await api.control(id, { t: 'params' })).params ?? [];
  const audioNode = Object.assign(node, {
    scheduleEvents: (...events: unknown[]) => {
      const list = events.map((ev) => hostEventOf(ev, sampleRate)).filter((ev) => ev !== null);
      if (list.length && !closed) node.port.postMessage({ t: 'ev', list });
    },
    clearEvents: () => {
      if (!closed) node.port.postMessage({ t: 'clear' });
    },
    getState: async () => {
      if (closed) return undefined;
      const answer = await api.control(id, { t: 'getState' });
      return typeof answer.data === 'string' && answer.data ? nativeStateOf(uid, answer.data) : undefined;
    },
    setState: async (s: unknown) => {
      const data = savedDataFor(uid, s);
      if (data && !closed) await api.control(id, { t: 'setState', data });
    },
    getParameterInfo: async (...ids: string[]) => {
      const out: Record<string, { id: string; label: string; type: string; minValue: number; maxValue: number; defaultValue: number }> = {};
      for (const p of await params()) if (p.automatable && (!ids.length || ids.includes(p.id))) out[p.id] = { id: p.id, label: p.label, type: 'float', minValue: 0, maxValue: 1, defaultValue: p.default };
      return out;
    },
    getParameterValues: async (_normalized?: boolean, ...ids: string[]) => {
      const out: Record<string, { id: string; value: number; normalized: boolean }> = {};
      for (const p of await params()) if (!ids.length || ids.includes(p.id)) out[p.id] = { id: p.id, value: p.value, normalized: true };
      return out;
    },
    destroy: () => {
      if (closed) return;
      closed = true;
      measures.delete(id);
      node.port.postMessage({ t: 'close' });
      void api.close(id).catch(() => {});
    },
  });

  return {
    audioNode,
    descriptor: { name: shown, vendor: opened.info.vendor, isInstrument: opened.info.instrument, hasMidiInput: true, hasAudioInput: false },
    // Its own window opens beside the studio's; the studio's plugin window says so and can bring it back
    createGui: async () => {
      await api.control(id, { t: 'showEditor' });
      const el = document.createElement('div');
      el.className = 'p-4 flex flex-col gap-2 text-xs text-forge-muted max-w-sm';
      const words = document.createElement('p');
      words.textContent = `${shown}'s own window is open beside the studio. It stays there when this one closes; close it with its own close button.`;
      const again = document.createElement('button');
      again.type = 'button';
      again.textContent = `Show ${shown}'s window`;
      again.className = 'self-start h-7 px-2.5 rounded-md border border-fuchsia-400/60 text-forge-text hover:bg-fuchsia-500/10';
      again.onclick = () => void api.control(id, { t: 'showEditor' }).catch(() => {});
      el.append(words, again);
      return el;
    },
    destroyGui: () => {},
  };
}
