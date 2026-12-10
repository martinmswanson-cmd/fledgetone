# fledge-host

The Fledgetone desktop app's plugin host: a small program that loads **one** VST3 plugin installed
on the computer, opens its window, and renders its sound for the studio. The app starts one per
plugin, so a plugin that crashes takes only its own track with it. How it fits into the app, the
clock and what was measured: [docs/DESKTOP.md](../../../docs/DESKTOP.md), "Plugins installed on
this computer".

## Building

CMake 3.22 or later and a C++20 compiler (on Windows, Visual Studio 2022's "Desktop development
with C++" workload). CMake fetches JUCE at a fixed tag the first time.

```
cmake -S . -B build
cmake --build build --config Release
```

The program is `build/fledge-host_artefacts/Release/fledge-host.exe`. `build/` is never committed.

## Running it by hand

- `fledge-host --scan <file>` writes the VST3 plugins in the usual folders to `<file>` as JSON:
  id (8 hex digits), name, vendor, version, category, whether it's an instrument, and its file.
- `fledge-host --play --file <plugin.vst3> --uid <id> --rate <Hz> --block <frames> --in <pipe> --out <pipe>`
  loads that plugin and talks to the app over two named pipes (`\\.\pipe\<name>` on Windows, a
  Unix socket in `$TMPDIR` elsewhere). The app makes the pipes; see `desktop/pluginHost.cjs`.
  Add `--offline` for an export: the plugin is told it's rendering, not playing live (JUCE's
  `setNonRealtime`), and the app asks for its sound as fast as it can make it.

## Files

| File | What |
|---|---|
| `src/Main.cpp` | The program: scanning, or playing one plugin (a reader thread renders; requests that need the plugin's window or state are answered on the message thread) |
| `src/PluginRunner.*` | One loaded plugin: its events by frame, rendering in blocks, the play head, state, parameters, its presets as VST3 lists them, its window, and the figures it reports |
| `src/Scan.*` | Finding the installed VST3 plugins and their ids |
| `src/Pipe.*` | The framed channel to the app |

## Licences

Fledgetone's own code here is under the GPL, version 3 or later, like the rest of Fledgetone.

It is built with the [JUCE](https://juce.com) framework, which is offered under the AGPLv3 or a
commercial licence; Fledgetone uses it under the **AGPLv3** ([LICENSE-AGPL-3.0.txt](LICENSE-AGPL-3.0.txt)).
GPL-3 section 13 allows GPL-3 code to be combined with AGPLv3 code, and the program built from both
carries the AGPLv3's terms too: its complete source is this repository, which every copy of the app
points to (`SOURCE.txt`, next to the program).

JUCE includes the VST3 SDK (MIT, Copyright 2025 Steinberg Media Technologies GmbH) and a few other
libraries (zlib, libpng, the Independent JPEG Group's jpeglib, HarfBuzz, SheenBidi). The desktop
build copies each one's notice, from the JUCE version it built with, into
`third-party-licenses.txt` (`scripts/build-desktop.mjs`).

VST is a registered trademark of Steinberg Media Technologies GmbH.

Plugins a person installs are their own and are never part of this repository or the app.
