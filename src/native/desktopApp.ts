/**
 * Fledgetone as the desktop app (Electron, desktop/; see docs/DESKTOP.md): whether the page runs
 * in it, and which version. The app's preload (desktop/preload.cjs) sets `window.fledgetoneDesktop`;
 * in a browser or the phone app it isn't there, so everything here answers as the web.
 *
 * The desktop app is Chromium, so the studio mostly runs as it does in a browser. The differences
 * callers handle: it is installed already and updates itself (no "Install Fledgetone", no service
 * worker), and its page address (app://fledgetone/) means nothing to anyone else, so a shared
 * song links to fledgetone.com as the phone app's do.
 */

/** What the desktop app's preload tells the page. */
export interface DesktopInfo {
  /** The installed app's version ("2026.11.2200": see scripts/desktopVersion.mjs) */
  version: string;
  /** Node's name for the system: 'win32', 'darwin', 'linux' */
  platform: string;
}

/** The desktop app's details, or null in a browser or the phone app. */
export function desktopInfo(): DesktopInfo | null {
  if (typeof window === 'undefined') return null;
  const info = (window as Window & { fledgetoneDesktop?: DesktopInfo }).fledgetoneDesktop;
  return info && typeof info.version === 'string' ? info : null;
}

/** Running as the desktop app (not in a browser or the phone app). */
export const isDesktopApp = (): boolean => desktopInfo() !== null;
