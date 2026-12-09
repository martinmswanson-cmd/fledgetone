# Fledgetone as a desktop app

The studio as a program you install on Windows, with its own window, Start menu entry and
updates. It is the first step toward Fledgetone Pro: later steps add a native engine that loads
VST3 and CLAP plugins (see [What comes next](#what-comes-next)).

The wrapper is [Electron](https://www.electronjs.org) (MIT), so the window runs Chromium, the
same engine as Chrome and Edge. Everything the studio uses in a browser works the same way:
AudioWorklet, Web MIDI, the microphone, WebCodecs video export and saving files in place. There
is one engine and one project format, so a song made in the desktop app opens on the web and on a
phone, and fixes reach all three.

## Building

Needs Node 22 and, for the installer, Windows (or Linux with Wine; see electron-builder's docs).

```sh
npm ci
npm run build:desktop                 # the web build in desktop/web/ only
npm run build:desktop -- --package    # and the Windows installer in desktop/dist/
```

`scripts/build-desktop.mjs` does it all:

1. The full web build (`VITE_GPL_PLUGINS=1`, as fledgetone.com has it: Surge XT, Dragonfly,
   Plateau and setBfree included) into `desktop/web/`.
2. The recordings (about 600 MB) are left out, and each loads from fledgetone.com the first time
   it's played, then is kept, as on the web. `FLEDGETONE_DESKTOP_SAMPLES=1` puts them in the
   installer instead, so every instrument plays offline from the first run.
3. `SOURCE.txt`: where the source of this exact build is (see [Licences](#licences)).
4. With `--package`: `npm ci` in `desktop/`, the desktop shell's own library notices added to
   `third-party-licenses.txt`, then electron-builder makes `desktop/dist/Fledgetone-Setup-<version>.exe`.
   `FLEDGETONE_DESKTOP_TARGET=dir` makes a plain folder for the system you're on instead (how it's
   tried on Linux while developing).

To run it while developing, after `npm run build:desktop`:

```sh
cd desktop && npm ci && npm start     # F12 opens the developer tools
```

If `npm ci` in `desktop/` didn't download Electron itself (some setups skip install scripts), run
`node node_modules/electron/install.js` there once.

## How it's put together

| What | Where | Why |
|---|---|---|
| The window, the app's own address, permissions, links | [desktop/main.cjs](../desktop/main.cjs) | The page is served at `app://fledgetone/`, a scheme marked secure, so it is a secure context (AudioWorklet, MIDI, the microphone and storage need one). One copy runs at a time, since two would share one storage. The page keeps time when the window is behind others or minimized (`backgroundThrottling: false`) |
| Serving the files | [desktop/serve.cjs](../desktop/serve.cjs) | Pure, tested (`scripts/desktopServe.test.mjs`): no address can reach outside `desktop/web/`; byte ranges for media; a missing recording answers 404, which sends the engine to its fledgetone.com fallback (`addressesOf` in `src/audio/recordingStore.ts`) |
| What the page may do | [desktop/policy.cjs](../desktop/policy.cjs) | Pure, tested. Only the app's own page gets permissions, and only the studio's: MIDI, the microphone (audio only, never the camera), the clipboard, saving files in place, full screen, keeping storage. A web link opens in the person's browser; the score's print window opens as a plain popup; anything else is refused |
| Telling the page it's the desktop app | [desktop/preload.cjs](../desktop/preload.cjs), [src/native/desktopApp.ts](../src/native/desktopApp.ts) | `window.fledgetoneDesktop` (version, system). The page is sandboxed with no Node, so nothing else crosses |
| What changes in the page | [src/pwa/pwa.ts](../src/pwa/pwa.ts), `ShareDialog.tsx`, `PocketShare.tsx` | No service worker and no "Install Fledgetone" (it is installed); What's new opens once after an update; a shared song links to fledgetone.com, as the phone app's do |
| Updates | [desktop/updater.cjs](../desktop/updater.cjs) | electron-updater, from this repository's GitHub releases: looks at start and every six hours, downloads in the background, installs when the app closes. Not in a development copy, and never with `FLEDGETONE_NO_UPDATES=1` |
| Packaging | [desktop/electron-builder.yml](../desktop/electron-builder.yml) | An NSIS installer for 64-bit Windows, per user (no administrator needed), with a choice of folder; uninstalling keeps the person's songs |
| The version | [scripts/desktopVersion.mjs](../scripts/desktopVersion.mjs) | The updater compares versions as semver, where `2026.10.21-3` would be a pre-release that sorts before `2026.10.21`. So the desktop version is `2026.10.2103` (the day × 100 + that day's release), which rises with every release (`scripts/desktopVersion.test.mjs`) |

`desktop/` is its own small npm package (Electron, electron-builder and electron-updater), so the
web build and the checks don't download Electron, and only the updater ends up inside the app.

**Storage.** The desktop app keeps its songs, sounds, settings and kept recordings in its own
folder (`%APPDATA%\Fledgetone`), not in a browser's. Songs made on fledgetone.com move across
with **File › Save** there and **File › Open** here.

## Releasing

1. Release as usual (CHANGELOG.md and `version` in package.json; CONTRIBUTING.md, Pull requests).
2. On Windows, with a token that can write releases:
   `set GH_TOKEN=... && set FLEDGETONE_DESKTOP_PUBLISH=always && npm run build:desktop -- --package`.
   electron-builder uploads the installer and `latest.yml` (what installed copies read to find
   updates) to a **draft** release named after the version.
3. Check the draft, then publish it. Installed copies update within six hours.

The **Desktop app** workflow (`.github/workflows/desktop.yml`) builds the installer on GitHub's
Windows machines for every pull request that changes the desktop app, and when run by hand
(Actions › Desktop app › Run workflow, which GitHub offers only once the file is on the default
branch). The installer is the run's download (Summary › Artifacts) for 14 days. It never
publishes a release by itself.

## Signing

Until the app is signed, Windows SmartScreen warns before the first run ("Windows protected your
PC" › More info › Run anyway). Signing removes that. Two ways (prices and terms as remembered, to
check before signing up):

- **SignPath Foundation**: free code signing for open-source projects; the signing happens in
  their service from a GitHub Actions build.
- **Azure Trusted Signing**: about $10 a month; electron-builder signs with it directly
  (`win.azureSignOptions` in electron-builder.yml).

A certificate file also works: set `CSC_LINK` and `CSC_KEY_PASSWORD` before packaging. No
signing secret is ever kept in this repository.

## Licences

The desktop app is Fledgetone under the GPL, version 3 or later, like the web app. The installer
includes, next to the program:

- `LICENSE.txt` (the GPL) and `TRADEMARKS.md` (the name and logo aren't covered by the GPL);
- `SOURCE.txt`: the repository at the exact commit it was built from (GPL-3 section 6). Publish
  releases only from a commit that is pushed, so the link works;
- `third-party-licenses.txt`: every bundled library's notice, the built-in and GPL plugins'
  notices, and the desktop shell's own libraries';
- `LICENSE.electron.txt` and `LICENSES.chromium.html` (Electron's and Chromium's, added by
  electron-builder);
- inside the app, the recordings' credits (`fledgetone-samples/README.txt`) and the plugins'
  licences (`fledgetone-plugins/LICENSES.txt`, `fledgetone-plugins/gpl/LICENSES.txt`).

The desktop build has the GPL plugins, so anywhere it is published, its source must be too: a
release on this repository, built from a pushed commit, does that.

## Testing

`npm test` covers the pure parts (serving, the page's permissions, the version). The app itself
was tried on Linux (`FLEDGETONE_DESKTOP_TARGET=dir`) with Playwright's Electron support: the
studio opens at `app://fledgetone/` as a secure context with the desktop flag, AudioWorklet
runs, MIDI access is granted (the test machine has no MIDI system to open), recordings that aren't
installed load from fledgetone.com, and a starter plays.

Still to try on Windows, by hand: installing and uninstalling, a MIDI keyboard, the microphone,
File › Save to a file and saving it again, exports, and an update from one release to the next.

## What comes next

Milestone 2 adds a native helper (C++, JUCE) that loads VST3 plugins and sends their sound back
into the studio. Milestone 3 makes them ordinary plugins on any track, with tools for an agent to
add them and set them. Then exports with plugins, plugin latency in the delay compensation, a
plugin browser, CLAP plugins, and freezing plugin tracks to audio so songs that use them still
play on the web and on phones.
