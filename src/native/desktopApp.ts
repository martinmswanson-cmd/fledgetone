/**
 * Fledgetone as the desktop app (Electron, desktop/; see docs/DESKTOP.md): whether the page runs
 * in it, which version, and what it offers beyond a browser. The app's preload
 * (desktop/preload.cjs) sets `window.fledgetoneDesktop`; in a browser or the phone app it isn't
 * there, so everything here answers as the web.
 *
 * The desktop app is Chromium, so the studio mostly runs as it does in a browser. The differences
 * callers handle: it is installed already and updates itself (no "Install Fledgetone", no service
 * worker), its page address (app://fledgetone/) means nothing to anyone else, so a shared song
 * links to fledgetone.com as the phone app's do, and it can play the plugins installed on the
 * computer (VST3: audio/plugins/nativeHost.ts).
 */

/** A plugin installed on the computer, as the desktop app lists it. */
export interface InstalledPlugin {
  /** Its id in a song (8 hex digits, the same on every computer: see fledge-host's Scan.h) */
  uid: string;
  name: string;
  vendor: string;
  version: string;
  /** The plugin's own words ("Instrument|Synth", "Fx") */
  category: string;
  instrument: boolean;
  /** 'VST3' for now */
  format: string;
}

/** What a plugin says about itself once it's loaded. */
export interface OpenedPlugin {
  id: string;
  info: { name: string; vendor: string; instrument: boolean; latency: number; hasEditor: boolean };
}

/** Requests a playing plugin answers (desktop/hostFrames.cjs, checkControl). */
export type NativeRequest = { t: 'getState' } | { t: 'setState'; data: string } | { t: 'params' } | { t: 'showEditor' } | { t: 'closeEditor' } | { t: 'programs' } | { t: 'setProgram'; index: number };

/** The presets a plugin lists for hosts (VST3 "programs"): often none, kept in its own window instead. */
export interface NativePrograms {
  count: number;
  current: number;
  names: string[];
}

/** A parameter of a playing plugin, as it lists them (values 0 to 1). */
export interface NativeParam {
  id: string;
  label: string;
  value: number;
  default: number;
  steps: number;
  automatable: boolean;
}

/** The desktop app's plugins (desktop/preload.cjs). */
export interface NativePluginsApi {
  list: (again?: boolean) => Promise<InstalledPlugin[]>;
  /** `offline`: for a render (an export), asked for its sound as fast as it can make it */
  open: (uid: string, sampleRate: number, offline?: boolean) => Promise<OpenedPlugin>;
  control: (id: string, request: NativeRequest) => Promise<{ ok?: boolean; data?: string; params?: NativeParam[]; programs?: NativePrograms }>;
  close: (id: string) => Promise<void>;
}

/** What the desktop app's preload tells the page. */
export interface DesktopInfo {
  /** The installed app's version ("2026.11.2200": see scripts/desktopVersion.mjs) */
  version: string;
  /** Node's name for the system: 'win32', 'darwin', 'linux' */
  platform: string;
  /** The plugins installed on the computer (versions from before plugins don't have it) */
  nativePlugins?: NativePluginsApi;
}

/** The desktop app's details, or null in a browser or the phone app. */
export function desktopInfo(): DesktopInfo | null {
  if (typeof window === 'undefined') return null;
  const info = (window as Window & { fledgetoneDesktop?: DesktopInfo }).fledgetoneDesktop;
  return info && typeof info.version === 'string' ? info : null;
}

/** Running as the desktop app (not in a browser or the phone app). */
export const isDesktopApp = (): boolean => desktopInfo() !== null;

/** The desktop app's plugins, or null where there are none to play (the web, the phone app). */
export const nativePluginsApi = (): NativePluginsApi | null => desktopInfo()?.nativePlugins ?? null;
