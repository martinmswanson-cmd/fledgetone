/**
 * Updates for the installed desktop app: on start, and every six hours, it looks for a newer
 * release in the repository's GitHub releases (electron-builder.yml, `publish`), downloads it in
 * the background and installs it the next time the app is closed, with a Windows notification
 * when one is ready. Only in an installed copy (not `npm start`), and never when
 * FLEDGETONE_NO_UPDATES=1 (for a copy someone builds and runs as they like).
 */
'use strict';

const { app } = require('electron');

const SIX_HOURS = 6 * 60 * 60 * 1000;

function startUpdates() {
  if (!app.isPackaged || process.env.FLEDGETONE_NO_UPDATES === '1') return;
  let autoUpdater;
  try {
    ({ autoUpdater } = require('electron-updater'));
  } catch {
    return; // (a build without the updater: nothing to do)
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  // A failed look (offline, GitHub down) is retried at the next one; it never interrupts the studio
  autoUpdater.on('error', () => {});
  const check = () => autoUpdater.checkForUpdatesAndNotify().catch(() => {});
  void check();
  setInterval(check, SIX_HOURS).unref?.();
}

module.exports = { startUpdates };
