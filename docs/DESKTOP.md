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

## Plugins installed on this computer (VST3)

Milestone 2, a working prototype: a Plugin track can play a VST3 instrument installed on the
computer, its own window opens, and its sound comes into the studio's mix. Windows only for now;
the code is written so macOS and Linux can follow (the pipe has a POSIX side).

### Building the plugin host

`desktop/native/fledge-host` is a small C++20 program built with JUCE 8 (fetched by CMake, tag
`8.0.18-security`). It needs CMake 3.22 or later and Visual Studio 2022's "Desktop development with
C++" workload:

```
cd desktop/native/fledge-host
cmake -S . -B build
cmake --build build --config Release
```

A development copy of the app (`npm start` in `desktop/`) finds it at
`build/fledge-host_artefacts/Release/fledge-host.exe`; `FLEDGETONE_HOST_EXE` points it elsewhere.
`npm run build:desktop -- --package` builds it and puts it in the installer
(`resources/fledge-host/`). The first configure downloads JUCE (about 100 MB).

### How it fits together

| What | Where | Why |
|---|---|---|
| The host | [desktop/native/fledge-host](../desktop/native/fledge-host) | One process per plugin, so a plugin that crashes takes only its own track with it. `--scan <file>` lists the VST3 plugins in the usual folders; `--play` loads one and renders it on request |
| The channel | [desktop/hostFrames.cjs](../desktop/hostFrames.cjs) (pure, tested), `Pipe.cpp` | Two named pipes per plugin (one each way: a synchronous handle can't read and write at once). Frames: 4 bytes length, 1 byte kind (JSON or sound), the body. Sound is the first frame (f64), frames, channels, then float32 samples channel after channel |
| Starting and stopping them | [desktop/pluginHost.cjs](../desktop/pluginHost.cjs) | Scans (once, kept), starts a host per plugin, relays sound and requests, and ends them when the page closes, reloads or the app quits. Only the app's own page may ask |
| What the page can do | [desktop/preload.cjs](../desktop/preload.cjs), `nativePlugins` in [src/native/desktopApp.ts](../src/native/desktopApp.ts) | List, open, control and close: nothing else crosses. Every message from the page is rebuilt from known fields before it reaches a host (`checkWorkletMessage`, `checkControl`) |
| Playing it | [src/audio/plugins/nativeHost.ts](../src/audio/plugins/nativeHost.ts), [nativeWorklet.ts](../src/audio/plugins/nativeWorklet.ts) | A WAM-shaped instance on an AudioWorkletNode, so the rest of the engine treats it as any plugin; in a render, one that plays the host's sound from buffers, a step at a time (see Exports below) |
| The address | [src/audio/plugins/nativeAddress.ts](../src/audio/plugins/nativeAddress.ts) (pure, tested) | `native:vst3/<8 hex digits>`: the plugin's VST3 class id, hashed (JUCE's `uniqueId`), the same on every computer |

**The clock.** The studio's AudioContext is the only clock. Once per render quantum the worklet
asks the host for sound up to `lead` frames ahead (1024 at first: 21 ms at 48 kHz) and keeps what
comes back in a ring, by frame. The host renders 128-frame blocks and plays each event (MIDI,
parameter, tempo) on the frame it's stamped with; one that arrives after its frame plays at the
start of the next block and is counted as late. A song's notes are scheduled 100 ms or more
ahead, so they arrive in time and play on their exact frame; a note played live arrives up to
`lead` frames (plus the trip) late.

**Settings** are the plugin's own saved state (JUCE's base64 of the VST3 state), kept on the track
as `{ format: 'vst3', uid, data }` and read every few seconds like any plugin's. A song reopened
on the web keeps the track and its settings; it's silent and says it needs the desktop app.

**Exports** (mixdowns, stems, freezes, bounces, an agent's listen: everything renderGraph in
[exportWav.ts](../src/audio/exportWav.ts) renders) play these plugins through a second host of
their own, started with `--offline` (the plugin is told it's rendering, `setNonRealtime`, so one
that streams samples from disk loads each in full), so the studio's copy isn't disturbed. The
render's own scheduler sends the notes, controllers, bends, automation and tempo exactly as it
does for every instrument, stamped with the render's frames. A render goes a second at a time
(suspending its OfflineAudioContext between steps, notes scheduled a quarter of a second past the
step); while it's suspended, `syncNativePlugins` asks each host for the step's sound (as fast as
the plugin makes it), and that plays into the track's strip from an AudioBufferSourceNode that
starts on the step's first frame. So the track's volume, pan, effects, sends and stems work as for
any instrument. The plugin's latency (what it reports, up to 200 ms) is taken off: the host is
asked that far ahead and song frame `s` is the host's frame `s + latency` (`HostTake` in
nativeAddress.ts, tested). A plugin that isn't installed, won't take the song's settings, stops
partway or takes over two minutes for a step fails the render with a message naming it (mute the
track to export the rest).

### Measured (Windows 11, 48 kHz, December 2026)

- Rendering a 128-frame block: Surge XT 0.03 to 0.08 ms on average, at most 0.5 ms; Splice
  INSTRUMENT, Dexed and Vital under 0.07 ms on average. The block lasts 2.67 ms.
- A clip of chords and a melody on Surge XT for over a minute: no late notes, no dropouts in steady
  playback, at least 512 frames to spare.
- Dropouts came only while plugins were loading (the app starting, a plugin being added): a few
  thousand frames on the plugins already playing. Loading one is heavy (Splice INSTRUMENT 516 MB,
  Vital 426 MB).
- Live notes (on-screen piano and keyboard): up to 1280 to 1536 frames late (27 to 32 ms).
- Saving and reopening: Surge XT, Dexed, Vital and Splice INSTRUMENT came back with their
  settings; Splice INSTRUMENT came back on the sound chosen in its window (Flutes a3 - Long, after
  Violins 1 - Long).
- Exports: the notes reach the host on their exact frame (each within the rounding of a frame of
  the beat; checked by recording what the render sends). Each plugin's sound in the export,
  before its track's strip, against the same song played live (a tap on its AudioWorklet): Dexed
  and two Splice INSTRUMENTs (Flutes a3 - Long and Violins 1 - Long) identical sample for sample
  over 6 s; Surge XT the same level (within 0.002 dB) but never identical, as two exports of it
  differ too (its oscillators' drift). No clicks where the render's steps meet (looked for over a
  held Dexed note at every offset of the 1 s steps). Dexed itself starts notes on its own 64-frame
  grid (1.3 ms), live and in exports alike. A 4-bar song with two Splice INSTRUMENTs exported in
  2.8 s (both hosts loading included), a 4-bar Surge XT song in about 3 s.

**Measuring.** `localStorage['fledgetone.nativeStats'] = '1'` logs each plugin's figures every
second and keeps them in `window.__fledgetoneNativeStats` (dropout frames, the least time to
spare, late events, the host's render times). `localStorage['fledgetone.nativeLead']` sets the
lead in frames. `FLEDGETONE_DEBUG_HOST=1` shows the hosts' own output and their figures in the
app's console.

### Splice INSTRUMENT

Tested with the BBC Symphony Orchestra packs. It needs the Splice app running and signed in (it
asks the host for nothing itself). It lists no presets to hosts (VST3 programs: 0) and 2657
parameters, nearly all MIDI CC slots; the named ones are Global Gain, Pan and Tune. So a sound is
chosen in its own window, not by Fledgetone, and the state it saves names it (an XML `META` with
the pack and the sound) and brings it back. Its preset files are encrypted. Splice's files are
never part of this repository.

### Licences

fledge-host is part of Fledgetone (GPL-3.0-or-later). It uses JUCE under the **AGPLv3**, which
GPL-3 section 13 allows to be combined with it; the AGPL's full text travels with the app
(`LICENSE-AGPL-3.0.txt`). The VST3 SDK inside JUCE is MIT-licensed (Steinberg, 2025). The build
adds JUCE's licence, the VST3 SDK's notice, Steinberg's trademark ("VST is a registered trademark
of Steinberg Media Technologies GmbH") and the notices of the libraries inside JUCE's modules
(zlib, libpng, the IJG's jpeglib, HarfBuzz, SheenBidi) to `third-party-licenses.txt`. Plugins
themselves are the person's own installs and are never bundled.

## What comes next

Milestone 3 makes them ordinary plugins on any track, with tools for an agent to
add them and set them. Then plugin latency in the live delay compensation (exports already take
it off), a plugin browser, CLAP plugins, and freezing plugin tracks to audio so songs that use them still
play on the web and on phones.
