/**
 * The desktop app's preload: tells the page it runs in the desktop app, and which version, as
 * `window.fledgetoneDesktop` (read by src/native/desktopApp.ts), and offers it the plugins
 * installed on the computer (`nativePlugins`: pluginHost.cjs). Nothing else crosses: the page has
 * no Node, and can only list those plugins, open one by its id, and talk to the ones it opened.
 *
 * A plugin's sound comes on a MessagePort the main process makes. contextBridge can't carry a
 * port, so it's posted to the page's window here (Electron's way for an isolated page) as a
 * message `{ fledgetoneNativePort: id }` with the port, for the page to hand to its AudioWorklet.
 */
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const flag = process.argv.find((a) => a.startsWith('--fledgetone-desktop='));
const version = flag ? flag.slice('--fledgetone-desktop='.length) : '';

ipcRenderer.on('fledgetone-native-port', (event, data) => {
  window.postMessage({ fledgetoneNativePort: String(data?.id ?? '') }, window.location.origin, event.ports);
});

const nativePlugins = Object.freeze({
  /** The plugins installed on this computer ({ uid, name, vendor, version, category, instrument, format }[]); `again` looks afresh. */
  list: (again) => ipcRenderer.invoke('fledgetone-native:list', again === true),
  /** Start plugin `uid` at `sampleRate` (`offline`: for an export): { id, info }, and its port arrives as a window message. */
  open: (uid, sampleRate, offline) => ipcRenderer.invoke('fledgetone-native:open', String(uid), Number(sampleRate), offline === true),
  /** Ask a playing plugin for its settings, set them, list its parameters, show or close its window. */
  control: (id, request) => ipcRenderer.invoke('fledgetone-native:control', String(id), request),
  /** Let a playing plugin go. */
  close: (id) => ipcRenderer.invoke('fledgetone-native:close', String(id)),
});

contextBridge.exposeInMainWorld('fledgetoneDesktop', Object.freeze({ version, platform: process.platform, nativePlugins }));
