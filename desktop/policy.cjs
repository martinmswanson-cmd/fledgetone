/**
 * What the desktop app's page may do: which browser permissions it is given, and where a link or
 * a new window goes. Pure (no Electron), so Node tests it (scripts/desktopServe.test.mjs);
 * main.cjs applies it.
 *
 * Only the app's own page (app://fledgetone) gets permissions, and only the ones the studio uses:
 * MIDI keyboards and controllers, the microphone (vocals, the tuner), the clipboard, saving and
 * opening files in place, and full screen. Everything else (the camera, location, notifications)
 * and every other origin is refused. A web link opens in the person's own browser, never inside the app.
 */
'use strict';

const { ORIGIN } = require('./serve.cjs');

/** The permissions the studio asks for (Electron's names). */
const ALLOWED = new Set([
  'midi', // MIDI keyboards and controllers (liveInput.ts)
  // Chromium now asks for MIDI under this one name even when the page asks for no sysex (as the
  // studio does): without it, no MIDI at all
  'midiSysex',
  'media', // the microphone: recording, the tuner (an audio-only request is checked below)
  'clipboard-read',
  'clipboard-sanitized-write',
  'fileSystem', // saving a project or a render to a file the person picked, and saving it again
  'fullscreen',
  'persistent-storage', // the songs and settings kept for good (pwa.ts, checkPersistence)
  'window-management',
]);

/**
 * Whether a page at `origin` gets `permission`. For 'media', a request (`details.mediaTypes`)
 * must be for audio alone; a check (`details.mediaType`: the browser asking whether the page
 * may, say, list microphones) passes for audio, never for video.
 */
function allowPermission(origin, permission, details = {}) {
  if (origin !== ORIGIN) return false;
  if (!ALLOWED.has(permission)) return false;
  // The microphone only: the studio never asks for the camera or the screen
  if (permission === 'media') {
    if (Array.isArray(details.mediaTypes)) return details.mediaTypes.length > 0 && details.mediaTypes.every((t) => t === 'audio');
    return details.mediaType === 'audio';
  }
  return true;
}

/** The origin of a URL, or '' when it has none. */
function originOf(url) {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return '';
  }
}

/**
 * Where a link or window.open goes: 'external' (the person's browser), 'popup' (a blank window
 * the page writes into itself: the score's print window, NotationView.tsx) or 'deny'.
 */
function routeForNewWindow(url) {
  if (url === 'about:blank' || url === '') return 'popup';
  let u;
  try {
    u = new URL(url);
  } catch {
    return 'deny';
  }
  if (u.protocol === 'https:' || u.protocol === 'http:' || u.protocol === 'mailto:') return 'external';
  return 'deny';
}

/** Whether the main window may move to `url` (only within the app; links go out through routeForNewWindow). */
function allowNavigation(url) {
  return originOf(url) === ORIGIN;
}

module.exports = { ALLOWED, allowPermission, routeForNewWindow, allowNavigation, originOf };
