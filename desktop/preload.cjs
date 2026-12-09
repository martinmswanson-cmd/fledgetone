/**
 * The desktop app's preload: tells the page it runs in the desktop app, and which version, as
 * `window.fledgetoneDesktop` (read by src/native/desktopApp.ts). Nothing else crosses: the page
 * has no Node and no way to reach the computer beyond what the browser itself allows it.
 */
'use strict';

const { contextBridge } = require('electron');

const flag = process.argv.find((a) => a.startsWith('--fledgetone-desktop='));
const version = flag ? flag.slice('--fledgetone-desktop='.length) : '';

contextBridge.exposeInMainWorld('fledgetoneDesktop', Object.freeze({ version, platform: process.platform }));
