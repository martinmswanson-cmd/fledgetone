/**
 * Fledgetone's desktop app (Electron): the studio's own window, running the same web build as
 * fledgetone.com from files installed with the app (desktop/web/, made by
 * scripts/build-desktop.mjs). See docs/DESKTOP.md.
 *
 * The page is served at app://fledgetone/, a scheme of the app's own marked secure, so it is a
 * secure context: AudioWorklet, Web MIDI, the microphone, saving files in place and storage all
 * work as on the site, and its songs and settings are kept by the app (not shared with a browser).
 * The page runs sandboxed with no Node: the preload (preload.cjs) tells it that it is the desktop
 * app and which version, and offers it the plugins installed on the computer (VST3, each played by
 * a fledge-host program: pluginHost.cjs). What it may do is in policy.cjs, how files are served
 * in serve.cjs. Updates come from the repository's GitHub releases (updater.cjs).
 */
'use strict';

const { app, BrowserWindow, Menu, protocol, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Readable } = require('node:stream');
const { SCHEME, ORIGIN, fileFor, headersFor, rangeOf } = require('./serve.cjs');
const { allowPermission, routeForNewWindow, allowNavigation, originOf } = require('./policy.cjs');
const { startUpdates } = require('./updater.cjs');
const { startPluginHost } = require('./pluginHost.cjs');

/** The installed web build. */
const WEB_ROOT = path.join(__dirname, 'web');

// Before the app is ready: the scheme is a real origin (standard), secure, and can be fetched and
// streamed like https (the engine fetches recordings, plugins and worklets from it)
protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true, codeCache: true } },
]);

// One studio at a time: a second launch brings the first window forward (two would share one storage)
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.whenReady().then(start);
}

/** Answer a request for one of the app's files (with byte ranges, for media elements). */
async function serve(request) {
  const file = fileFor(WEB_ROOT, request.url);
  if (!file) return new Response('Not found', { status: 404 });
  let stat;
  try {
    stat = await fs.promises.stat(file);
  } catch {
    return new Response('Not found', { status: 404 });
  }
  if (!stat.isFile()) return new Response('Not found', { status: 404 });
  const headers = { ...headersFor(file), 'Accept-Ranges': 'bytes' };
  const range = rangeOf(request.headers.get('Range'), stat.size);
  if (range === 'unsatisfiable') return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${stat.size}` } });
  const [start, end] = range ?? [0, stat.size - 1];
  const length = stat.size === 0 ? 0 : end - start + 1;
  const body = length === 0 ? null : Readable.toWeb(fs.createReadStream(file, { start, end }));
  return new Response(body, {
    status: range ? 206 : 200,
    headers: { ...headers, 'Content-Length': String(length), ...(range ? { 'Content-Range': `bytes ${start}-${end}/${stat.size}` } : {}) },
  });
}

/** Give the page only the permissions policy.cjs allows. */
function applyPermissions(ses) {
  const debug = process.env.FLEDGETONE_DEBUG_PERMISSIONS === '1';
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const ok = allowPermission(originOf(details.requestingUrl ?? wc.getURL()), permission, details);
    if (debug) console.log('permission request', permission, details.requestingUrl, ok);
    callback(ok);
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    const ok = allowPermission(originOf(requestingOrigin || details?.requestingUrl || ''), permission, details);
    if (debug) console.log('permission check', permission, requestingOrigin, ok);
    return ok;
  });
  // MIDI ports are listed for the app's page only (Web MIDI asks this before any port is opened)
  if (typeof ses.setDevicePermissionHandler === 'function') ses.setDevicePermissionHandler((details) => originOf(details.origin) === ORIGIN && details.deviceType === 'midi');
}

/** Links leave the app for the person's browser; the score's print window opens as a plain popup. */
function applyNavigation(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    const route = routeForNewWindow(url);
    if (route === 'external') void shell.openExternal(url);
    if (route !== 'popup') return { action: 'deny' };
    return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } } };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (allowNavigation(url)) return;
    event.preventDefault();
    if (routeForNewWindow(url) === 'external') void shell.openExternal(url);
  });
  // The developer tools only for development (FLEDGETONE_DEVTOOLS=1), with F12
  if (!app.isPackaged || process.env.FLEDGETONE_DEVTOOLS === '1') {
    win.webContents.on('before-input-event', (_e, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') win.webContents.toggleDevTools();
    });
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: 'Fledgetone',
    backgroundColor: '#0b0b10',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // A song keeps time when the window is behind another or minimized
      backgroundThrottling: false,
      spellcheck: false,
      additionalArguments: [`--fledgetone-desktop=${app.getVersion()}`],
    },
  });
  applyNavigation(win);
  win.once('ready-to-show', () => win.show());
  void win.loadURL(`${ORIGIN}/index.html`);
  return win;
}

async function start() {
  // The studio has its own menu bar in the page
  Menu.setApplicationMenu(null);
  protocol.handle(SCHEME, serve);
  applyPermissions(session.defaultSession);
  // Only the app's own page may ask for the computer's plugins
  startPluginHost((event) => originOf(event.senderFrame?.url ?? '') === ORIGIN);
  createWindow();
  startUpdates();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

app.on('window-all-closed', () => app.quit());

