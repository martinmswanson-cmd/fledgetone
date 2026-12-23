# Fledgetone: handoff

Read this first when picking the project up in a new session. (Updated for version 2026.10.21: Fledge Synth, Fledgetone's own synthesizer, on top of 224 instruments, eight starters (cut down from 75 plus six demo songs, see below), about 640 built-in plugins, the producer tools, the installable app.) It covers what the app is, how
the code is laid out, how to check changes (including sound), what's finished, and what's next.

## The app and who it's for

Fledgetone is a music maker that runs in the browser. It's laid out like a video editor more
than a classic DAW: an arrangement timeline with tracks and clips, a timecode readout, markers,
a ripple-editing toolbar. It's used mostly for **dubstep and EDM**, so bass sounds, drops and
loudness matter more than orchestral realism.

- Repository: `martinmswanson-cmd/fledgetone` (public, GPL-3.0), default branch `master`.
- Work branch: `ccr-1ba142ee-suz8wp`. It holds everything finished, and `master` follows it.
- **Publishing**: fledgetone.com is built by Netlify from `master` on every push (`netlify.toml`:
  `npm run build:site`, with the GPL plugins): the home page (`site/`) at `/`, the app
  at `/app/` with the recordings and plugins next to it, as an installable app with a service worker. The old addresses on
  twobirdsworkshop.com (`/fledgetone.html`, `/fledgetone`, `/bos-beat-box`, `/bos-beat-box.html`)
  redirect to fledgetone.com with a 301; twobirdsworkshop.com still serves `fledgetone-samples/`
  and `fledgetone-plugins/` as the app's fallback download addresses.
- `npm run build:single` (`dist-single/index.html`) still makes the whole app in one HTML file,
  to run from a file; it isn't published any more.
- Users read `GUIDE.md` (also shown in the app with `?`). Every user-visible change updates it.

## Stack and commands

React 19, TypeScript, zustand, Tone.js 15, Tailwind, Vite. No backend: projects autosave in the
browser and save to `.fledgetone.json` files.

```
npm install
npm run dev            # dev server
npx tsc -b             # type check
npx oxlint src         # lint (20 known warnings: 17 only-export-components, files that export a helper next to their component, 2 purity and 1 set-state-in-effect)
npm test               # node --test scripts/*.test.mjs
npm run build          # production build of the app alone
npm run build:single   # the one-file build (dist-single/index.html)
npm run build:site     # fledgetone.com: home page (site/) at /, the app at /app/, GUIDE.md as pages at /guide/ (Netlify runs this)
npm run guide-tables   # rewrite GUIDE.md's instrument list and credits from the catalog
npm run codemap        # rewrite docs/CODEMAP.md from the files' summary comments
npm run build:cli      # the command line and agent helper: tools/cli/dist/fledgetone.mjs (npm install in tools/cli first)
npm run build:runtime  # dist-runtime/: bos-player.js (games) and fledgetone-render.js (the command line's render and listen)
npm run app:sync       # the phone app: build dist-app/ and copy it into ios/ and android/ (docs/APP.md)
```

Run them all before every commit (CONTRIBUTING.md, The checks), and the sound checks
(`scripts/audio-check/repeat.cjs`, `starters-loudness.cjs`) when a change touches sound.

## Where things live

For how the parts fit together see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md); for every file, [docs/CODEMAP.md](docs/CODEMAP.md) (generated from each file's summary comment: `npm run codemap`). The table below is the quick version.

| Area | Files |
|------|-------|
| Instruments list (names, ranges, sample sets, levels, shaping) | `src/audio/instrumentCatalog.ts` |
| Recorded instruments: loading, onset trim, per-instrument tone shaping, high-note taper | `src/audio/samplers/samplerManager.ts` |
| Synth presets (Wobble, Growl, Reese, Supersaw, 808...) | `src/audio/presets/` |
| Track inserts (Distortion, Filter, Pump, Chorus...) | `src/audio/effects/` |
| Audio graph, master bus, live playback | `src/audio/engine.ts`, `liveTracks.ts`, `scheduler.ts`, `transport.ts` |
| Export (offline render, stems, intro + loop) | `src/audio/exportWav.ts`, `ExportDialog.tsx` |
| MP3 / OGG encoding (wasm-media-encoders), WAV loop chunk | `src/audio/encoders.ts`, `wavCues.ts` |
| MP4 video (WebCodecs + Mediabunny) | `src/audio/videoExport.ts` |
| Lines video picture (a line per instrument; its song map, section, chord, drum pulse, rings and what's coming) | `src/store/lines.ts` (runs, the path each line follows, hits; pure), `src/store/linesChords.ts` (the chord named per half measure; pure), `src/audio/linesDraw.ts` (stateless drawing), `lines` in `videoExport.ts`, `linesLook` in `ExportDialog.tsx`; design and plan in `docs/superpowers/` |
| Spectrum readouts (bars and character styles), master analyser, Mixer view | `src/audio/spectrumSkins.ts`, `masterSpectrum.ts`, `src/components/timeline/SpectrumView.tsx` |
| Share link (`#s=`; older `#song=` still opens), Share dialog, opening a link | `src/store/shareLink.ts`, `ShareDialog.tsx`, `src/components/SharedLinkOpener.tsx` |
| Synth Designer (patch, presets, engine, panel) | `src/store/synthPatch.ts`, `src/audio/presets/designer.ts`, `src/components/inspector/SynthPanel.tsx` |
| Recorded drum kits, extra drum rows (clap, toms, crash, ride) | `src/audio/presets/sampledKit.ts`, `kitExtras.ts`, `DRUM_NOTES` in `instruments.ts` |
| Piano roll helpers (scales, chords, arp, strum, humanize) | `src/store/noteTools.ts` (unit tested) |
| Reference video (lane, preview, export onto it) | `src/store/videoStore.ts`, `src/components/video/`, `footage` in `videoExport.ts` |
| Mixer, Game preview, Mic | `src/components/timeline/MixerPanel.tsx`, `GamePreview.tsx`, `MicButton.tsx`, `src/audio/micRecorder.ts` |
| Lag detection, Clear memory | `src/audio/perfMonitor.ts` (late notes counted in `notLate`), `src/components/PerfBadge.tsx` |
| Search: palette (Ctrl+K), searchable instrument lists | `src/search/` (matching in `searchCore.ts`, unit tested; palette entries in `paletteEntries.ts`), `src/components/SearchPalette.tsx`, `InstrumentMenu.tsx` |
| Open dialogs, Inspector tab, guide section (so search can open them) | `src/store/uiStore.ts` |
| Sample credits, generated guide tables | `src/credits.ts`, `scripts/guide-tables.mjs` (a test fails if the guide is stale or an instrument has no credit) |
| Pitch corrections for recordings | `src/audio/sampleTuning.ts` (generated by `scripts/pitch-survey/`) |
| Tour and tutorials (welcome on first visit, LEARN, spotlight card) | `src/tour/lessons.ts` (steps: target selector, optional `task.begin`/`task.done` checks), `src/tour/tourStore.ts`, `src/components/tour/` |
| Bring your own agent (Stage 1) | Pure core in `src/agent/` (ops vocabulary and `applyOps`, the agent's song summary, plain-words diff, level warnings, the connection protocol and pairing, suggestion files, `bridgeProtocolClient.ts`, `studioReads.ts`); the command line and MCP helper in `tools/cli/` (own package.json and lock; built by `vite.cli.config.ts`); guide for users and agents in `docs/AGENT.md`, the user side in GUIDE.md "Working with an agent". Studio side (a lazy chunk, loaded by `src/components/agent/AgentMount.tsx` only when asked; never in the phone apps or Pocket): `bridgeClient.ts` (WebSocket, revision events), `handlers.ts`, `suggestionsStore.ts` (never saved), `accept.ts` (one undo step, named so Undo/Redo of it tell undone from accepted, marked accepted first; unheard needs a separate second press, "Accept without listening"), `songWatch.ts` (suggestions kept true to the song, throttled: another song, out of date, changed and made again only when heard or accepted, undone; hearing notes the version heard), `revision.ts`; `src/audio/listen.ts` (renders shared with the Mix check, with a run-in for held notes; the agent can't listen while the song plays) and `auditionPlayer.ts` (before-and-after, switched at the same bar: `auditionMath.ts`); UI in `src/components/agent/` (Suggestions panel under dialogs at z-45, cards appended and guarded against presses on a card that just moved, assistive tools' clicks counted (`cardGuard.ts`), Connect dialog, timeline highlight on the lanes only, one live region), the header's Agent connected chip, View menu and palette entries. Tests: `scripts/agent*.test.mjs`, `songDiff`, `cli`, `mcpServer` (the CLI ones skip without `tools/cli/node_modules`); in a browser `scripts/agent-check/e2e.cjs` (dev server on 5960-5969, see its header). Next (Stage 2): suggestions dropped on the studio, Pocket |
| Bring your own agent: replying (Stage 2) | The musician writes back on the Suggestions panel. Protocol (`src/agent/protocol.ts`, additive): studio event `user_message {id, text, at, suggestionId?, context?}` (checked by `readUserMessage`, limits in `CONVERSATION`), helper event `user_message_status {ids, status: received\|seen}`. Studio: `src/agent/conversation.ts` (own messages and their delivery, never saved; kept for the tab), `bridgeClient.ts` `sendToAgent`/`retryMessage` (Not sent after 5 s without `received` or on disconnect; never resent without Retry; Retry only within the pairing it was written in, `newConnection` ends the rest ("Put back in the box"); `outgoing` decides selection and suggestion id at each send and retry; the user's text via `plainUserText`: what the agent gets is what the musician sees (invisible characters stripped except joiners, direction marks, FE0E/FE0F after a visible character and emoji flag tag sequences); "Put back in the box" appends to the draft (`withPutBack`)), `handlers.ts` `say.replyTo`; UI `ConversationList.tsx` and `MessageBox.tsx` (keys stop in the box; Esc still closes; selection only when ticked and `see` allowed), "Ask about this" on cards. Helper: `tools/cli/src/conversation.ts` (filters and keeps `user_message` via `BridgeServer.eventFilter`, acks with `notify`, `get_messages` paging, seen on read or reply, cleared and `forget`-ed from the ring buffer on disconnect; the ring buffer keeps user_message apart from other events and `waitForEvents` says `missed`; etiquette appended to the server instructions); mcpServer changes are a few lines (say.replyTo, wait_for_changes marks seen). Tests: `scripts/agentConversation.test.mjs`, `scripts/mcpConversation.test.mjs`, browser `scripts/agent-check/e2e2.cjs` |
| Agent Stage 2: render and listen to files | `src/runtime/render.ts` (renderSong, listen, compare; no store: `vite.render.config.ts` refuses timelineStore) built by `npm run build:runtime` into `dist-runtime/fledgetone-render.js` beside bos-player.js; the Export dialog's mixdown moved to `src/audio/exportMix.ts` so both make files the same way; `listen.ts` renderRangeStems (per track); `src/agent/listenReport.ts` (the report, bar by bar, and the before-and-after with `differenceDb` per bar). CLI: `tools/cli/src/browserRender.ts` (playwright-core found at run time, browser by channel chrome, Playwright's own, msedge, usual paths; launched as a server so its process can be killed; page served by `staticServer.ts` on 127.0.0.1 at a free port; every request but that server and fledgetone.com's recordings refused; downloads kept in `~/.cache/fledgetone/downloads`, `FLEDGETONE_CACHE`), `renderCommands.ts` (`render`, `listen`, used by the MCP `render_file` and `listen {file}`), `studioServer.ts` (`fledgetone studio`, `mcp --studio` lets its origin in). Tests: `scripts/cliRender.test.mjs` (no browser), `scripts/renderBrowser.test.mjs` (skips without a browser or the built renderer). playwright-core is an optional dependency of tools/cli (pinned); the lookup also tries NODE_PATH, the global packages and FLEDGETONE_PLAYWRIGHT, and any Playwright-downloaded Chromium. Downloads go through HTTPS_PROXY (per context, not the browser's own traffic) and are checked before they're kept; songs with plugins from other sites are refused; leftover `fledgetone-browser-*` folders over an hour old are swept. Next: per-track listening in the live studio (needs handlers.ts), handlers.ts using listenReport.ts's mixFindings |
| Starters (the nine Chill & World songs, Lo-Fi Session being Lo-Fi's notes on the Session Kit; the rest, the Classics and the demo song were removed until a new set is made) | `src/store/starters.ts` (the list, six builders and the finishing steps), `startersWorld.ts` (Plaza, Mbira Morning), helpers in `starterKit.ts`; levels in `startersLoudness.ts`, measured by `scripts/audio-check/starters-loudness.cjs` |
| Key change, ratchet / roll tools | `src/store/keyChange.ts` (ruler menu), `ratchet` / `roll` in `noteTools.ts` |
| Human insert (per-note timing / velocity / pitch drift) | `src/audio/human.ts` (seeded from clip id, note id and tick; unit tested in `scripts/human.test.mjs`), applied in `scheduler.ts` `playGroup`; panel `HumanPanel` in `InsertFx.tsx` |
| Tempo finder (hit points = markers locked to time, Shift+M) | `src/store/tempoFinder.ts`, `HitFinder` in `TempoControls.tsx`, `addHit` in the store |
| Cut to length | `src/store/cutToLength.ts` (sections, plan), store action `cutToLength`, `CutToLengthDialog.tsx` |
| Sound effects maker, song key detection | `src/audio/sfx/sfxSynth.ts` (pure renderer + recipes), `src/components/sfx/SfxMakerDialog.tsx`, `src/store/songKey.ts` |
| Game stingers (saved in the project, fired from the Game preview) | `src/store/stingers.ts` (recipes, parse), `src/audio/stingerPlayer.ts` (fire on next beat, render), `StingerList` in `GamePreview.tsx` |
| Scene cuts in the reference video, markers for editors | `findSceneCuts` in `videoStore.ts` (+ `src/store/sceneCuts.ts`), `addHitsAt`; `src/store/editorMarkers.ts` (EDL / FCP7 XML / FCPXML / CSV), `ExportForEditors` in `MarkerList.tsx` |
| Loop variations (takes A-D for games) | `src/store/loopVariations.ts`, `renderLoopTakes` in `exportWav.ts`, `LoopVariations` in `GamePreview.tsx` |
| Transition matrix and audition pads | `src/store/transitions.ts` (rules keyed `from>to`, `*` for any; older files' `markerId: kind` become `*>id`), `ruleFor`; `TransitionMatrix` and `AuditionPads` in `GameMatrix.tsx` (the audition runs `src/gameKit/adaptive-music.js`, the same player the kit ships, typed by `adaptive-music.d.ts`); `goTo` in `GamePreview.tsx` |
| Game kit export (states, stems by group, stingers, transitions, audio_manifest.json v2, players) | `src/audio/gameKit.ts` (`buildGameKitParts` also feeds the audition), `renderGroupStems` in `exportWav.ts`; the players are plain files in `src/gameKit/` imported with `?raw` (the web one was run on a real kit; the Godot and Unity ones haven't been compiled here: no engines in the container) |
| Dip under dialogue (video's speech to volume automation) | `src/store/dialogue.ts` (voice-band levels, speech spans, `dipLane`), `findDialogue` in `videoStore.ts`, store `dipUnderDialogue`, `DialogueDipButton` in `VideoLane.tsx` |
| Intensity and stem groups | `src/store/intensity.ts` (curves), `track.stemGroup`, store `intensity` / `intensityCurves`; a `level` gain after each strip's fader (`setIntensityLevel` in `trackStrip.ts`), set live by `applyLiveIntensity` and in renders by `RenderOptions.intensity`; UI `IntensityPanel.tsx` and the header slider |
| Clip launcher (Launcher dock tab) | Slots on `Track.slots` (saved, undone, parsed by `parseSlots` in `project.ts`); what plays is `useLauncher` segments in `src/store/launcherView.ts` (pure: `launcherClips` rewrites the clip list the live engine gets, unit tested in `scripts/launcher.test.mjs`); actions and Write to arrangement in `src/store/launcher.ts`; UI `LauncherPanel.tsx`. While in use the transport doesn't loop (`loopOf` in `connectTimelineToAudio`); stopping playback ends the session |
| Bounce in place | `bounceTrack` in `src/store/freezeActions.ts` (shares `renderTrackSound` with freezing) |
| Smart tools (chord progressions, chords for a melody, bass from chords, drummer, fills) | Pure, seeded, unit tested: `src/store/smartTools.ts` (`scripts/smartTools.test.mjs`); store side `src/store/smartActions.ts`; dialog `SmartDialog.tsx`; menu items in `ClipContextMenu.tsx` |
| Autosave storage format | Notes packed as `N: [note, startOffset, duration, velocity, expr?]` lists (`packForStorage` / `unpackStored` in `project.ts`), lossless; saved at most 3 s after the first unsaved edit; a last session only the autosave holds is never overwritten (`previousOnlyInAutosave`); an unreadable autosave is kept under `bos-beat-box.autosave.unreadable` |
| Micro-variations (clip menu › Generate variations) | `src/store/microVariations.ts` (takes, notes, trim), `src/audio/microVariations.ts` (render + resample), `VariationsDialog.tsx` |
| Ducking under a proxy track | `src/store/duck.ts` (curve from the proxies' clips), `track.duckProxy`; a `duck` gain after each strip's Intensity level, driven as a hidden lane by `automationSchedule.ts` (`update(tracks, duck)`), live via `setLiveDuck` and in renders from `opts`; `DuckProxyPanel` in `InsertFx.tsx` |
| Web runtime (bos-player.js) and its kit | `src/runtime/player.ts` (`loadSong`), built by `npm run build:runtime` (`vite.runtime.config.ts`) into `dist-runtime/bos-player.js`, which `src/audio/runtimeKit.ts` imports with `?raw`; `dev` and `build` run it first. Keep `timelineStore` out of `src/audio` (the runtime would carry the whole app store) |
| Lo-fi and Gate inserts | `createLightLofi` / `createLightGate` in `effects/lightFx.ts`; the Gate is chopped by the strip's beat clock (`createPumpClock`) |
| The Windows desktop app (Electron) | `desktop/` (`main.cjs` window, `app://fledgetone/` scheme and permissions; `serve.cjs` and `policy.cjs` pure and tested in `scripts/desktopServe.test.mjs`; `updater.cjs`; `electron-builder.yml`), built by `scripts/build-desktop.mjs` (`npm run build:desktop`); the page's side in `src/native/desktopApp.ts`; docs/DESKTOP.md |
| Genre starters, build-up & drop | `src/store/starters.ts`, `src/store/buildDrop.ts` (action `addBuildAndDrop`) |
| Audio clips, sound library (IndexedDB), Slicer | `audioClipSchedule.ts`, `soundLibrary.ts`, `slicing.ts`, `src/store/audioClips.ts` |
| MIDI keyboard, recording, metronome | `midi.ts`, `recorder.ts`, `metronome.ts`, `src/store/recording.ts` |
| Return tracks and sends; Delay and Reverb inserts | `isReturn` / `liveSends` / `tidySends` in `src/store/buses.ts`; `setSends` / `sendTarget` in `trackStrip.ts` (gains tapped from `merge` pre-fader or `duck` post); `src/audio/effects/spaceFx.ts` (`createEcho`, `createReverb` with a seeded noise impulse, `insertTailSeconds` for exports' ring-out) |
| Automate anything, MIDI learn | `specOf` / `parseParam` / `FX_AUTOMATION` / `pluginParamInfo` in `src/audio/automation.ts`; params are `send:<id>`, `fx:<insert>.<field>`, `plugin:<pluginId>:<paramId>`. Non-native settings are "controls" in `trackStrip.ts`: a ParamWriter on no param, read on every context tick (`controlTick`) and applied with `atControlTime` (so exports schedule ahead); plugin params via `setWamParam`. MIDI learn: `src/store/midiLearn.ts`, `Track.midiMap` |
| Audio editing: warp, quantize, gain envelope, reverse, normalize | `src/store/warp.ts` (pure, tested: `beatAt`/`srcAt`/`sourceAt`/`clipSecondsAt`, `quantizeWarp`); warped copies in `soundLibrary.ts` (`warpSound`, piecewise WSOLA); `audioClipSchedule.ts` plays them and the envelope (a second gain per voice); `src/audio/audioEdits.ts`; editor overlay `AudioWarpGain.tsx` |
| Drum Rack, Multi Sampler | `src/store/sampleKits.ts` (pure, tested: pads, `mapZones`, `zoneFor`, names to roots), `src/audio/presets/sampleKits.ts` (buffer-source voices; a WaveShaper with no curve was silent live, so the drive stage is patched in only when used), `SampleKitPanels.tsx` |
| CC lanes, per-note expression, MPE | `Clip.expression.cc<n>` lanes (`laneCc`, `lanesOf` in `expression.ts`); `src/store/ccLanes.ts` turns them into automation (`withControllerLanes`, used live in `connectTimelineToAudio` and in `renderTracks`); plugins get CC via `TrackInstrument.cc`. `NoteEvent.expr` (`noteExpression.ts`), played by `playExpressive` in `scheduler.ts` through `TrackInstrument.noteVoice` (Multi Sampler) or a whole-instrument bend; MPE input in `liveInput.ts` (`mpeNotes`), recorded by `Take.noteControl` |
| Notation, MusicXML | `src/store/notation.ts` (pure, tested: `notate`, `spell`, `musicXml`), `NotationView.tsx` (VexFlow with the Bravura font, imported statically so the one-file build has it) |
| Real instruments (hosted recordings, loudness layers, takes, guitar amps) | `hosted` in `instrumentCatalog.ts` (files in `public/fledgetone-samples`, rebuilt by `scripts/real-samples/`); `SampleSource.layers` played by a sampler per layer and take (`createSamplerVoice`); `AMPS` in `samplerManager.ts` (built in `shapingChain`); fledgetone.com serves the folder next to the page, twobirdsworkshop.com is the fallback address |
| App state, undo, project load | `src/store/timelineStore.ts`, `timelineTypes.ts` |
| Project file format, autosave | `src/store/project.ts` |
| Timeline UI | `src/components/timeline/` |
| Inspector (track and master panels) | `src/components/inspector/` |
| Drop a project file to open it / phone notice | `src/components/ProjectDrop.tsx`, `MobileNotice.tsx` |
| Drop pad: the effects (one kernel, live worklet and export), the moves from the Drop track's notes, live control, Pocket's pads | `src/audio/effects/dropFx.ts`, `src/store/dropMoves.ts`, `src/audio/dropLive.ts`, `src/pocket/PocketDrop.tsx`; in the master chain (`masterChain.ts`, setDrop) and the export's master pass (`masterAfter.ts`, `exportWav.ts` dropFramesOf) |
| Fledge Synth engine (Rust, GPL): parameters, voices, modulation, effects, presets, the bb_* interface | `engine/fledge-synth/src/` (`params.rs`, `synth.rs`, `fx.rs`, `tables.rs`, `presets.rs`, `abi.rs`), on the shared building blocks in `engine/fledge-dsp/src/` (filters, oversampling, shapers, envelopes, LFO shapes, delay line, OTT, FFT, wavetables); the `Plugin` trait in `engine/fledge-plugin` and the adapter that exports any `Plugin` as the bb_* interface in `engine/fledge-wasm`; all in the Cargo workspace `engine/` (`engine/build.sh` builds every Rust family); built to `public/fledgetone-plugins/fledge.wasm` by `engine/fledge-synth/build.sh` |
| Sidechains: a plugin effect listening to another track (Fledge Compressor) | `src/store/sidechain.ts` (which are allowed and in effect; pure), `WamPlugin.sidechain`; connected in `createPluginChain` (`src/audio/presets/wamPlugin.ts`) from the other strip's `keyTap` (`trackStrip.ts`), live (`liveTracks.ts`) and in exports (`exportWav.ts`: a track left out of a render is built for the plugin only; `renderParts.ts` keeps the two in one part); the worklet's second input (`processor.ts`, `bb_sidechain`); freezes (`freeze.ts`); the picker in `PluginDialogs.tsx`; the compressor in `engine/fledge-compressor` |
| Fledge Synth's table drawn as harmonics | `src/audio/plugins/harmonicTable.ts` (the maths, pure; the drawing travels as `UserTable.harmonics`), `harmonicUserTable` in `userTable.ts`, `src/components/timeline/HarmonicEditor.tsx` (opened from the oscillator's User table row in `FledgeSynthPanel.tsx`) |
| The tuner and the spectrum analyser (Tools menu): windows you work beside | `src/components/timeline/TunerWindow.tsx`, `AnalyserWindow.tsx`, `FloatingWindow.tsx`; the maths in `src/audio/tunerMath.ts` and `analyserMath.ts` (pure); they read a strip's `waveform` / `spectrum` (`liveTrackWaveform`, `liveTrackSpectrum`) and the master's (`masterSpectrum.ts`); opened from `uiStore` (`tunerOpen`, `analyserOpen`) |
| Effects that follow the song (Fledge Repeat): the tempo and position on every beat, and when the song stops | `Info::transport` in `engine/fledge-plugin`, `transport` in the catalog, `followsSong` on the instance; fed in `createPluginChain` (`src/audio/presets/wamPlugin.ts`) on the context's own transport, as `wam-transport` events (`processor.ts`: a stop is `bb_position` under 0) |
| A recorded room on a track's Reverb insert | `TrackFx.reverb.room` (a sound's id); `createReverb` and `prepareRecordedRooms` in `src/audio/effects/spaceFx.ts` (the impulse made by `roomImpulse` in `busEffects.ts`, as the master's); counted and moved with the song's sounds in `src/store/audioClips.ts`; its tail in `effectTails.ts`; the picker is `ReverbRoom` in `InsertFx.tsx` |
| The Tools page's Fledge effects download (the twelve Rust effects for other people's web pages) | `tools/fledge-effects/` (the wrapper `fledge-effects.js`, its worklet `fledge-effects-processor.js`, the example page and the README's template), built into a zip by `fledgeEffects()` in `scripts/tools-site.mjs` from `public/fledgetone-plugins/fledge-*.wasm` and `engine/`; a new Rust effect family goes into `FLEDGE_EFFECTS` there and `EFFECTS` in the wrapper (a test says so) |
| Fledge Synth window | `src/components/timeline/FledgeSynthPanel.tsx`, `src/audio/plugins/fledgeLayout.ts` (controls by parameter name), `fledgeWave.ts` (wave pictures from a main-thread copy of the engine) |
| Built-in plugin host (Fledge Synth and every other built-in plugin) | `src/audio/plugins/builtinHost.ts` (main thread), `processor.ts` (the worklet), `src/audio/wamHost.ts` (live instances, settings reads, retiring) |

`docs/ARCHITECTURE.md` (Audio engine details) has the engine notes: how the track strip
re-patches without gaps, why automation goes through a ParamWriter, how exports repeat exactly,
and so on.

| Recent area | Files |
|------|-------|
| Installable app: service worker, update notice, storage protection | `src/pwa/` (`pwa.ts`, `sw.js`, `installAdvice.ts`), `UpdateNotice.tsx`, `StorageStatus.tsx`, the `serviceWorker` plugin in `vite.config.ts`, `public/manifest.webmanifest`, `public/_headers`; tested in `scripts/pwa.test.mjs` |
| Exports that repeat exactly | `src/audio/exactSums.ts` + `sumChain.ts` (fixed summing order), `endedOnTime.ts` + `endedDue.ts` (ended handlers on the render's clock), `seededNoise.ts`; checked by `scripts/audio-check/repeat.cjs` |
| No sound until asked, silence on close | `holdUntilAsked` / `initAudio` in `src/audio/engine.ts` |
| Effects that make their own sound fade once their track is quiet | `followInput` in `src/audio/plugins/processor.ts`, `HOLDS_FOREVER` in `builtinHost.ts`; `scripts/pluginFollow.test.mjs` |
| Speed up into the drop | `src/store/speedUp.ts` (pure), `speedUpActions.ts`, `SpeedUpSection.tsx` (Arrange a beat), the clip menu's quick items in `ClipContextMenu.tsx` |
| Arrange a beat (dark melody, drops, beat switch, song form, producer tag) | `src/store/darkMelody.ts`, `arrangeActions.ts`, `beatSwitch.ts`, `songForm.ts`, `producerTag.ts`; `ArrangeDialog.tsx` |
| Heavy bass, drum, vocal, mix and sample tools | `bass808.ts`, `bassTools.ts`, `kickClash.ts`, `drumDesign.ts`, `drumGroove.ts`, `noteRepeat.ts`, `vocalChains.ts`, `vocalActions.ts`, `busPresets.ts`, `sampleFlip.ts`, `flipActions.ts` in `src/store/`; `hardTune.ts`, `vocalDouble.ts`, `mixCheck.ts`, `referenceTrack.ts`, `beatPack.ts`, `sampleAnalysis.ts` in `src/audio/` |
| Learn menu (tour and tutorials) | `MenuBar.tsx` (the Learn menu), `src/tour/lessons.ts`, `LearnDialog.tsx` |
| Shift+letter shortcuts for the tools (plugin browser, tuner, analyser, FX rack, Mixer) | `src/store/toolShortcuts.ts` (the keys and `toolForKey`), handled in `Timeline.tsx`'s key handler, shown by `MenuBar.tsx`; `scripts/toolShortcuts.test.mjs` |
| A plugin slider's value text | `src/audio/plugins/tidyValue.ts` (only four-place numbers are trimmed; "1/4" and "50 %" stay as the plugin wrote them) |
| Studio-grade pitch: notes between recordings, tuned pads and keys play a re-pitched copy at rate 1 | `src/audio/samplers/resampler.ts` (Kaiser windowed-sinc polyphase, loops onto whole frames; tested in `scripts/pitchedCopies.test.mjs`), `copyCache.ts` (LRU, pins), `pitchedCopies.ts` (Workers, `copySet`: a render plays only what `TrackInstrument.prepare` made ready), `resampleWorker.ts`; budgets and live planning (`copyAllowed`, `liveCopies`, `wishOf`) in `samplerManager.ts`; `neededPitches` / `trackPlan` in `songSamples.ts`; `prepare` called in `exportWav.ts` before a render |
| Hearing: the sound report and pictures (a fuller description of a sound, for an agent that can't hear) | Pure, in `src/audio/hearing/`: `hearSound.ts` (the report: `tone.ts`, `texture.ts`, `movement.ts`, `dynamics.ts`, `attack.ts`, `stereo.ts`, `pitch.ts`, `faults.ts`, on the frames of `frames.ts`), `words.ts` (its plain-word lines, places as the agent's bars and quarter beats), `compareSound.ts` (one sound against another or a saved one, level-matched), `hearingOf.ts` (the report with its pictures, and the saved hearing's shape), `pictures.ts`, `raster.ts`, `font5x7.ts`, `png.ts` (the PNG pictures), `types.ts` (the shapes and each group's rule version). Wired into `src/agent/listenReport.ts` and `src/runtime/render.ts` (`hearAudio`); on the command line in `tools/cli/src/hearingCommands.ts`, `commands.ts` (`measure`) and `renderCommands.ts` (`listen`), and the agent helper's `listen` in `mcpServer.ts`. Tests: `scripts/hearing*.test.mjs` (`hearingCheckSet.test.mjs` pins the reading check's made sounds); slower checks and the reading check in `scripts/audio-check/hearing/`; design in `docs/superpowers/specs/2026-11-20-hearing-design.md`; for agents, `docs/AGENT.md` and `tools/cli/README.md` ("Hearing more") |

### Things that bite

CONTRIBUTING.md's list is the full one (it also covers exports that must repeat exactly, code
inlined into a worklet as text, the service worker being production-only, the sound held until
asked, and built-in effects that fade by themselves). The ones met most often here:

- **The welcome dialog covers a fresh page.** Browser tests start from an empty browser, so set
  `localStorage['bosBeatbox.welcomeSeen'] = 'true'` first (Playwright `addInitScript`) or the
  dialog sits on top of what they click.

- **Tone's "ended" comes early in an export.** The offline clock runs ahead of the render, so a
  source's `onended` can fire before it has sounded. Clean up per-note nodes when the source is
  disposed (exportWav.ts disposes them once the render is past them), never in `onended`.

- **Live and export must sound the same.** Every sound path is built for both the live context and
  the offline export context. Change one, check both.
- **Switching an effect while playing must not drop out.** Track strips crossfade on the audio
  clock when inserts change. Keep that pattern for anything new on a track or the master.
- **Nodes made on the browser's own context.** Per-note nodes of the recorded instruments and the
  native buses are made straight on the native `AudioContext` (`nativeNodes.ts`) to skip Tone's
  wrapper. Connect native nodes into a Tone node with `nativeInputOf`, never the other way, and
  hold `keepActive(node)` on a Tone node only native nodes feed, or the wrapper decides it's idle
  and stops passing sound.
- **Vite hot reload and test pages.** After editing `src/`, restart the dev server before running
  the audio checks. Otherwise the test page can import a stale copy of a module and measure the old
  code.
- **Built-in plugins keep two sets of values** (`builtinHost.ts`): `own`, the settings the knobs,
  presets and saved state set (saved, and what a parameter goes back to), and `params`, what it
  plays and shows. While an automation lane holds a parameter (`laneHeld`), the lane is in charge:
  the knob follows the lane, is marked `held` (dimmed, outlined, "automated by a lane"), and
  ignores the knob, MIDI learn and Reset all until the lane is deleted (`resetParam`, which also
  drops the lane's queued events in the worklet). Knobs turned from a MIDI controller go through
  `setParamNow`, like a turn of the knob.
- **Plugin settings reach the tracks every 3 s.** Anything that saves, shares, renders or freezes
  awaits `captureWamStates()` first (renders do it in `renderTracks`); closing the tab uses
  `captureWamStatesNow()`. Reads are numbered so a slow, late answer never replaces a newer one.
- **Plugin memory is let go when a plugin goes.** Every built-in plugin family (and each Mutable
  plugin, which reads memory it never set and so gets an instance of its own, live and in renders:
  `ownMemoryFor` in paramLimits.ts) is a WebAssembly memory. `release()` in processor.ts drops every
  reference when a plugin is destroyed (renders destroy theirs at the end), and a shared family's
  instance goes with its last plugin. Keep it that way: before, renders kept their memories and
  after about 124 no built-in plugin loaded; sharing one instance across Mutable plugins made
  exports differ from run to run.
- **A guard restart runs on the audio thread.** When a built-in plugin blows up (processor.ts
  `blewUp`), it's made again inside `process()`, at most once a second: setBfree about 90 ms,
  Surge about 44 ms, the Mutable plugins up to 6 ms, Faust up to 4 ms (measured in Node), against
  2.7 ms per block, so the whole mix can glitch once at the restart. The held notes go with it.
  Rare now (the limits in paramLimits.ts keep the known blow-ups away); a restart prepared off the
  audio thread would remove it.
- **Tails read the tracks as they play.** Where a suggestion is heard (`songDiff.ts trackTails`)
  and an export's ring-out (`exportWav.ts ringOutSeconds`, `lushFed`) both read tracks through
  `effectTails.ts playedTracks` (the same `withStepLanes(withControllerLanes(...))` merge the
  render and the live engine play), so a CC 91/93 lane, a MIDI-learn CC mapped to `fx:` or a step
  lane counts exactly as an automation lane does (`feedsMasterDelay`, `feedsMasterReverb`,
  `movingFx`, at the slowest tempo: `slowestBpm`), and walk a track's way out through buses,
  returns and the master with `chainTail` (each with its own stage and master numbers; the
  ring-out counts a chain only where it's longer than its parts, so plain songs keep their exact
  length). Add a new way for a setting to move there, not
  beside it; a lane `isAutomationParam` doesn't know leaves the rules not sure. A note of a track
  another track's Pump ducks to (by `source`, or a drum track for kick/snare triggers) is heard as
  long as the ducked track rings on. Without Listen an agent reads `heard` as `heardByRules`
  (songWatch.ts), never the studio's own `heard`, which a sound check can change.
- **A note plays its whole length, past its clip's end too** (scheduler.ts, dropMoves.ts), though
  the piano roll and clip view draw it cut at the clip's edge. Every end worked out from notes
  counts that overhang: `auditionMath.ts clipSoundEnd` (musicEnd, preRollStart, restartHeldNotes,
  which begins a note again in a clip of its own when its clip is over by the run-in), songDiff's
  note, clip and track ranges, duck.ts proxy spans, and an export's ring-out (`exportWav.ts
  heldPast`/`ringOutFor`: only past RING_OUT_MARGIN, so songs whose notes run on less than that,
  all the starters, keep their exact length; the export dialog's ring-out wording reads the same
  `ringOutPlan`). In a loop (live, or a seamless render) a note ends where the loop goes round
  at the latest (`createClipSchedule`'s `loopTicksOf`, the duration cut to `<ticks>i` in `fire`),
  so it doesn't pile up under its next copy; a seamless warm-up (`loopTailSeconds`) needs only
  its release and the tails. The clip restartHeldNotes makes is `<id>~held` (`HELD_CLIP`): it keeps its clip's
  groove, and the scheduler seeds its notes and counts its passes by its own clip
  (`ownClipId` in noteChance.ts), so chance, Human drift and feel accents match; a clip whose
  notes it rewrites keeps its place in its run of copies (`keepContentKey`: `clipRuns` keys runs
  by notes), and swing is decided by where begun-again notes really begin (`heldFrom`). Use clipSoundEnd, not `startBar + lengthBars`, for
  where a clip stops sounding. A change of a proxy track (duck.ts) is heard wherever every other
  track dips (look-ahead, bridge, release, their tail: songDiff `proxyDucked`/`dipRange`).
- **Instruments that remember the notes before** (`src/audio/noteMemory.ts carriesState`, read by
  songDiff's hearing rules): recorded instruments with a second take at some loudness (one count per
  loudness for every pitch, samplerManager.ts `turn`; recorded kits per row, sampledKit.ts), the
  strummed guitars (guitarStrum.ts `lastStrum`), notes on some passes only (noteChance.ts runs of
  copies) and plugin instruments (not sure) make a note-level change heard from the change to where
  its track stops; the monophonic synths (`LEGATO_INSTRUMENTS`, and the Sub enhancer) along the run
  of notes joined to it (each starting before the one before has rung out); instruments where a
  new note can end one still sounding ('cuts', `cutsNotes`: every recorded or sampler-played
  instrument (bowed legato crossfade, SAME_PITCH and MAX_NOTES in samplerManager.ts makeRoom), the
  voice pools `VOICE_POOL_INSTRUMENTS` (keys, wavetable, brass: poly.ts), the designed synth with
  `synth.mono`) along the same run, which starts with every note sounding over the change in either
  version, so a short note added or removed under a held one is heard to the held note's end;
  swing on a clip (`swingReadsClip`, the song's swing for a clip with no groove that starts off the 16th grid) the whole clip. Sounds are unchanged. A new instrument that
  keeps state from note to note, or can cut a sounding note, must be added there;
  songDiff.test.mjs checks the mono list and the voice-pool list against instruments.ts and the
  takes against the catalogue.
- **Silent changes that aren't** (scan r11, songDiff.ts): a link or unlink counts as a note change
  of the clip when its track has pass-dependent notes (`playsPasses`; noteChance.ts `contentKey`
  groups linked clips by pattern), and any clip change on such a track is heard from the clip's
  start (`passStart`). A track whose feel clips (groove feel without `role`) play as another part
  in the other version (`mixCheck.ts feelPartOf`, shared with scheduler.ts feelRole: trackRole by
  name and every clip's notes, or a rack's pad names) adds those clips' ranges to every change on
  that track (`feelMoved`), and a note change in such a clip on a melodic part is heard over the
  whole clip (melodicRoleOf reads all its notes). scheduler.ts `feelNotesOf` gives a render's
  `~held` copies their own clip's notes at their real places (previews only; exports unchanged).
  The only play-time readers of a track's name are these (checked: mix check, Duck to kick,
  stage seats, arrange tools only write settings or report). `drumDesign` is now diffed (it was in `known` but
  never compared).
- **Plain names for inserts and their settings** (`src/agent/settingWords.ts`): values through
  `valueWord` (on/off, the menus' choice words), a Pump's `source` by track name; What changes
  (songDiff) and the cautions (ops.ts set_insert/set_master) name inserts, settings and master parts
  through `insertLabel`/`settingWord`/`masterPartLabel`, never the file keys; add a new insert's or
  setting's name there. get_suggestion runs `refreshSuggestions` before answering, so the agent
  never reads a state from before the song watch's wait.
- **The before-and-after's cut in a song not in 4/4** (`suggestionsStore.ts hearingPlan`) falls on
  the last measure start at or before the bars that fit (`measureAt`), part way through a bar too:
  after a measure of another length none starts on a whole bar again. `without` (heardRegions,
  the focus's pieces) subtracts exactly, so part-bars stay part-bars. An agent's `heard` comes from
  `heardForAgent` (never while `stale`).
- **What B played is kept on each suggestion** (`playedB`, per version and render; songWatch.ts
  recordPlayed/noteHeard over every suggestion), never read from the audition playing now, which
  starts again for each suggestion heard. Names in any sentence the studio writes go through
  `nm()`; agentOps.test.mjs fuzzes every op with a hostile name and fails on one outside its marks.
- **Comparing two renders' loudness**: never subtract their integrated LUFS (the relative gate
  drops different blocks on each side; turning quiet parts down read as "louder"). Use
  `loudness.ts pairedLoudnessDiff` on `RenderMeasure.blocks` (audition levelDiff and its turn-down,
  the command line's before-and-after `difference.mix.lufs` and tracks'). e2e checks of coverage
  decide with the app's own `playedThrough`, not exact bar ends.
- Wobble rates are `'1/4'`, `'1/8'`, `'1/16'` (not Tone's `'8n'`).
- Sample libraries load from GitHub (`nbrosowsky/tonejs-instruments`, files spell sharps with `s`,
  e.g. `As3.mp3`) and the FluidR3 General MIDI set. Check a file exists before listing it.

## Checking sound

The app can't be judged by unit tests alone. `scripts/audio-check/` renders real audio through the
app's own export path in a headless browser and measures it:

```
npm run dev -- --port 5200      # restart after editing src/
START=1 OUT=/tmp/before node scripts/audio-check/run.cjs scripts/audio-check/phrases.js '{"keys":["violin","cello"]}'
# change the code, restart the dev server
START=1 OUT=/tmp/after  node scripts/audio-check/run.cjs scripts/audio-check/phrases.js '{"keys":["violin","cello"]}'
python3 scripts/audio-check/phrases.py /tmp/before
python3 scripts/audio-check/phrases.py /tmp/after
ffmpeg -i /tmp/after/violin.wav -q:a 2 violin-after.mp3   # to listen to
```

`phrases.js` plays eight rising notes and a held note per instrument. `phrases.py` prints, per
note, the level (dB), spectral centroid (Hz) and the share of energy above 2.5 kHz. Write your own
page scripts the same way for other checks: `lib.js` (prepended) has `mkTrack`, `mkClip`, FFT and
spectrum helpers. Needs Playwright with Chromium, ffmpeg, Python with numpy. Analyse in Python,
not in the page: in-page spectra came out wrong before.

To read a sound's character as well as its level (to see what a change did to the tone, the width,
the attacks or the faults, or where a click is), use the hearing: `fledgetone measure <file>
--sound --pictures <folder>` on a WAV or MP3, or `fledgetone listen <song> --sound --pictures
<folder>` on bars of a song (add `--ops` or `--suggestion` for before and after, `--against` to read
it against another sound or a saved hearing, `--close 9.3` for a close-up of bar 9, beat 3). A
WAV is heard in Node; a song, and audio of any other type, needs the built runtime and a headless
browser (`npm run build:runtime`, `FLEDGETONE_BROWSER`). None of it needs the dev server, and it
describes rather than judges. After a change to anything
in `src/audio/hearing/`, run the reading check (`scripts/audio-check/hearing/README.md`): made
sounds, two starters and a heavy test song, each with one thing planted in it, are heard, and each
hearing alone is given to a fresh agent with one question; it passes when every agent names what
was planted and none reports something false on the clean sound or the unplanted song.

## Finished (on the work branch)

Performance and export fixes; timecode and frame rates; markers; ripple editing; stereo channel
strips; swing; automation lanes; EDM synths (Wobble, Growl, Reese, Supersaw, Pluck, FX) and the
Filter, Pump and Distortion inserts; audio tracks and clips, a sound library and the Slicer for
vocal chops; MIDI keyboard input, recording takes with count-in and loop overdub, metronome,
computer-keyboard piano; every recording the sample libraries offer for each instrument, with
shaping for the Erhu, Electric and Acoustic Guitar, Violin and Cello and a quieter top octave on
Violin and Erhu; drag a `.fledgetone.json` onto the page to open it; a one-time notice for phone users.

## Recently finished

- **Pigeons video picture, and the Pigeons on the keys tool** (2026.11.20): a fourth Picture for
  the MP4 export (Export › Video › Picture, or search *pigeons video*): low-poly pigeons play the
  song's notes on a big keyboard, in three.js (`src/audio/pigeonScene.ts`; `videoExport.ts` draws
  the scene's canvas as the frame's background, its text in dark ink on the pale floor). Every
  bird's moves are planned once (`planPigeons`: legs of stand, walk, hop, fly, press) and a frame
  is drawn from the time alone. **No two birds ever touch**: each has a footprint (a capsule,
  `BIRD_SHAPE`, that holds its whole model; wider with the wings out), `solveSpacing` pushes
  touching birds apart each frame, `spreadWings` opens wings only as far as there's room, and the
  planner avoids jams (birds are under a key wide; white keys are got on from the front and black
  from the back; a step to the next key is a side-step, further is a flight; turns happen up in the
  air; a key held by two tracks has one bird; idle birds get down). `scripts/pigeonScene.test.mjs`
  checks all of it at 60 frames a second, and that the footprint holds the model in every pose:
  **run it after any change to the model, the planner or the poses**. A bird playing the same key
  again hops on the spot (`REHOP_TIME`); a jump of `FLAP_DISTANCE` or more is flown, wings out.
  **Backgrounds and camera angles** are data in `src/audio/pigeonLooks.ts` (no three.js: nine
  backgrounds, five angles, `lookFor` turning the dialog's choices into change times from the bar
  lines and markers; `scripts/pigeonLooks.test.mjs`). The scene fades one background into the next
  (`dress`: floor colour, light, and each background's flat floor details from `floorDetails`,
  which lie on the floor so nothing stands in a bird's way) and cuts between angles (`aim`: an
  angle is where the camera stands and how steeply the keyboard runs across the frame; how far it
  pulls back is worked out from that). To add one, add it to the list (and, for a background, a
  case in `floorDetails`): the dialog, the tool and its README pick it up.
  **The backgrounds move with the music**: `senseMusic` (pigeonLooks.ts) works out once, from the
  notes, the beat (the kicks, else the bar lines), how busy the music is and how far drifting
  things have travelled; `pulseAt`, `energyAt`, `travelAt` and `flaresAt` read those by time alone.
  Each floor detail says how it moves (`FloorMove`: grow or glow on the beat, twinkle, sway, drift,
  flare on a struck note, show only in busy passages) and the moving is done in the details'
  shader (`floorMaterial`) from a handful of uniforms `dress` sets each frame, so it costs nothing
  per detail. `ripple` spreads a ring from each struck key. A background's `lively` (0 to 1) scales
  all of it and `drift` is its drifting things' top speed; the calm ones are low on purpose and a
  test holds them there (the clouds: under a key's width in six seconds). The look's `motion`
  (the dialog's With the music, Calmly, Still) scales everything.
  At most 30 birds on the keyboard: denser music still lights every key.
  **A stage for fast songs** (2026.11.21-2; `src/audio/pigeonStage.ts`, no three.js):
  `stageFor` sorts the song. A fast track (`isFastPart`: 16 notes or more, median length and
  median gap under 0.3 s, 16 pitches or fewer) gets a bank of pads in front of the keyboard (up
  to three, busiest first, never every pitched track), drum hits get drum pads behind it
  (`drumKind`: kick, snare, hats, other), and the keyboard gets the rest and a snug range
  (`keyboardRange(…, true)`). `planPigeons(data, { pads })` (off by default, on in the look)
  gives each bank resident birds (`role: 'pad'`, `playPads`: the bird on the pad re-strikes,
  else the nearest free bird hops, landing as the note starts), the kick a stomping bird
  (`role: 'kick'`) and each drum a bird that pecks (`role: 'drum'`, `pecks`, `peckAt`). Resident
  birds are never pushed by `solveSpacing`; the keyboard's spare birds then wait at its two
  ends. The scene builds the stage (`buildStage`), lights pads as it does keys (`light`,
  `byPad`/`padKey`) and frames the whole of `stageBox`, still, at every angle (the close-up too), inside the frame's `safe` part (an option: the export gives it the room between the title and the waveform), running steeply up a tall frame and nearly level across a wide one (`STAGE_SLOPE`). `PigeonLook.pads` /
  `PigeonChoices.pads` is the switch (the dialog's tick box; the tool's `pads` option). Tests:
  the stage's sorting, no contact on a fast song, every fast note with a bird on its pad at its
  start, pecks and stomps on the hits. The same scene is
  the Tools page's **Pigeons on the keys** (`tools/pigeon-keys/`, bundled with three.js inside,
  minified, from `src/audio/pigeonKit.ts` by `pigeonKeys()` in `scripts/tools-site.mjs`; MIT, with
  three's licence in the zip). The camera's aim is `focusAt` (pure, smooth: every note fades out of it however long it is). `PigeonLook.whole` (the dialog's Zoom out to show every note played) makes the camera hold every key the song plays (`played`), by the stage's fitting. Not done: on a stage the close-up is much like the diagonal (it holds everything), a look at it on a phone's GPU; from some
  angles the keyboard passes under the title (its halo keeps it readable).
- **Lines video picture** (2026.11.17-4): a third Picture for the MP4 export, built from the notes
  `showcaseData` collects (which now also marks a kit's `kick` and `perc`, an instrument with no
  pitch to follow). `lines.ts` and `linesDraw.ts` read no app state, so they can be lifted into a
  download: the Tools page's **Instrument lines** (`tools/instrument-lines/`, bundled from
  `src/audio/linesKit.ts` by `instrumentLines()` in `scripts/tools-site.mjs`; MIT; it takes chord
  names as given, it doesn't work them out). Height is shared between the instruments playing (bands,
  lowest part at the bottom), not pitch across the song's range: the owner's 16-track song was
  unreadable that way. A roll (the same note 3 or more times, each within 0.13 s) draws as teeth.
  The picture has no waveform and its chord lies over the lines. Fixed values, tuned by eye on the
  starters: allowance 1.5 s, bend 0.16 s, rise 1.1 s, a fast passage (4 or more lead notes under
  0.22 s apart) follows its average over 0.45 s. Chords are checked by unit tests on built chords,
  not against the starters' progressions (the starters don't state theirs as names). Not built:
  thickness from loudness, camera moves, names only as a line comes in, a live view, lines for
  audio clips. A stutter made by an effect (not written as notes) isn't seen; many lines' names
  can crowd beside the dots.

- **Songs made in Fledgetone, with a studio video** (Unreleased): "Lofi soul, after hours" has its own
  home-page section (#songs, before Features; a card grid in the films' style, one wide card for now:
  it can move to a page of its own once there are several songs). Its card plays
  site/video/lofi-soul-after-hours.mp4 (1280x720 H.264 at 24 fps, AAC 128 kbps, 8.1 MB; the audio is
  the app's export at the Streaming target, the one file for this song, replacing the MP3) like the
  films: a muted loop in view, Play with sound from the start through a Web Audio gain (fades, and
  SONG_FILE_LUFS = -14.0 in site/main.js puts it half a dB under the films). The films' section is back
  to two films. How the video was made, to redo it: the built studio (dist-site/app) at 1600x900 plays
  the song three times in Playwright, each time in one view (the timeline; the Glide Pad clip's piano
  roll with its glide lines, which doesn't follow the playhead, so it's used for bars 4 to 10; the
  mixer), while a CDP screencast (Page.startScreencast, 1280x720) keeps every frame with its time and
  the page reads the studio's timecode every animation frame. A straight-line fit of timecode against
  time places each frame in the song (within about 35 ms: the timecode shows 30 fps), and the 24 fps
  video takes the nearest frame at each song time: timeline 0-10 s, roll 10-27 s, mixer 27-56 s,
  timeline to the end, with 0.8 s crossfades at the same song time. Encoded with libx264 -crf 24 -g 48,
  faststart, under the export's WAV. Known limit: made by hand, so a change to the song or the studio's
  look needs a new recording.
- **Front-page song as one MP3** (2026.11.15-2): "Lofi soul, after hours" plays
  site/video/lofi-soul-after-hours.mp3 (1.9 MB, the app's export, the owner's one-off exception to the
  no-demo-audio rule) through an <audio> element and a Web Audio gain; the live site player is removed.
  A change to the song needs a new export and encode, and SONG_FILE_LUFS in site/main.js updated.
- **Frisson tool, front-page song, lofi fixes** (2026.11.15): the chills tools are shown as the Frisson
  tool (internal ids and saved data still say chills; search keywords keep "chills"). Home page counts
  come from the catalogs (scripts/guide-tables.mjs siteCounts, data-count, guideTables test); a third
  showcase plays "Lofi soul, after hours" from its export as one MP3 (site/video/lofi-soul-after-hours.mp3,
  128 kbps, ~1.9 MB: an exception to the no-audio rule for this showcase only), through Web Audio for
  its fades and level (main.js), nothing loading before Play. The earlier live player (rendering the
  project in the page) was removed: it took ~25 s and ~1.3 GB. Known limit: the MP3 is made by hand
  (export the project at the Streaming target, encode 128 kbps CBR; its measured loudness is
  SONG_FILE_LUFS in site/main.js), so a change to the song needs a new file. Glide Pad starts with reverb send 0
  (trackFactory newTrackReverbSend, also costumes and plugins); Brush Kit closed hat +4 dB.
- **Rich chords, glide and Glide Pad** (2026.11.13): chills progressions can be voiced Plain or Rich
  (src/store/chills.ts, voice leading with wrap-around, velocity scaled to keep loudness), two new
  progressions (a soul turnaround with a turn away; two minor chords, then a major home), key names
  spelled with flats and sharps (songKey.ts). Glide between chords (src/store/chordGlide.ts, Clip.glide,
  scheduler groupClipNotes, poly.ts glideVoice): common tones held, bass glides at most a whole step,
  upper voices at most a minor 3rd, no zig-turn. Glide Pad (src/audio/presets/glidePad.ts, glidePadRoom.ts):
  three detuned pools, 1.4 kHz low-pass, saturation that never clamps, its own fixed-seed stereo room;
  the build into a peak's peak pad uses it. Checks: scripts/audio-check/chord-glide.cjs, glidePad.test.mjs.
- **Hand-played hits and chills follow-ups** (2026.11.12): one strike rule for hits played by
  hand (soundLead.ts strikeWhole, toneStart.ts strikeTogether, strikeLive for native voices): every
  part of a hit is set together in the last step; a strike found late before it is heard is undone
  and struck again, one already heard plays on late and only a hit well under its level is brought
  up from what is sounding (ifLate, reshapeLate in toneFixes.ts); glide and filter values are put
  back on undo. Tests: toneStart, nativeStrike, liveStrike; browser: hand-hits.cjs. Cost: at 4x
  CPU slowdown about 1 hit in 100 comes 15-60 ms later. Chills: "New empty clip" uses
  clickedBarStart (tempoMap.ts) like the dialogs; CHILLS and Pocket's For chills rename a clip with
  an automatic name (autoClipName, namedForChills in chills.ts); Build into a peak has
  start: 'dip' | 'level' (chillsBuild.ts). Still open: a hold-up between two parts' attacks can put
  them up to about 9 ms apart; the "dbl-click" hint on New empty clip (1 bar) places on the beat.
- **Plugin switch on held notes** (2026.11.10-2): the Vocoder, JX10, Hall Reverb and Plateau
  start their new preset afresh during the dip; the JX10 lets held notes go and keeps pedal, bend,
  mod wheel, pressure and controllers (processor.ts); Fledge Synth's `bb_settle` (synth.rs) drops
  voices under -60 dB of their peak unless still in their attack, and carries sounding ones from the
  level they reached; a switch while silent fades in. Tests: pluginSwitch.test.mjs and the Rust
  switch tests; the sweep (switch-sweep.cjs) strikes the chord again before each action. Still
  open: the Tonewheel Organ and Ominous Drone settle for a moment after a switch.
- **Bug-scan rounds 28-43 and the chills work** (2026.11.10): chord progressions for chills
  (chills.ts, chillsBuild.ts, chillsActions.ts) with a measured build into a peak; recorded-kit
  takes and strums worked out from the song's place (takeTurns, drumHits.ts, struckLater) so live
  matches the export, with Play's wait cancelled and taken over by later presses (waitClaim);
  rate-independent shapers and room IRs (prepareRooms/releaseRooms); shared-sound ids checked by
  content (FNV or SHA-256); many agent-card wording fixes. Not in this release, still being checked:
  plugin switch bursts (scanfix44-a) and the single live-strike rule (scanfix44-b).
- **Bug-scan rounds 1-27** (2026.11.04): four reviewers a round (security, the agent bridge, renders,
  the app) over a frozen snapshot, fixes merged per round. Main themes: bars counted by the song's
  meter everywhere (tempoMap `measureAt`/`addMeasures`/`spanMeterLines`, timelineTypes
  `formatBarRange`/`barNumberAt`, `stingerHold`); all-or-nothing undo steps (`oneUndoStep`,
  `oneUndoStepOr`, putBack keeps past, future and the checkpoint); game kit file names
  (kitNames.ts `kitFileName`/`uniqueKitNames`, zip.ts `zipPath`); the Sub enhancer as one sine
  under chords (legato.ts `lowestRuns`/`lowestHeld` with SAME_MOMENT, `takeOverShape`, frequency
  steps on the running oscillator). Known and left: noteStepper growth on long bent notes, the Dark
  melody counts 4-beat bars, Beat switch doesn't copy time-signature changes, the Takes dialog snaps
  drags to quarter notes in every meter.
- **Sound fidelity programme** (2026.10.29): phase 1 2x sample decode (OVERSAMPLE, EXPORT_DECODE_BYTES
  512 MB, lowMemoryDevice), lossy exports limited at -1 dBTP with measured post-encode trim, gapless MP3
  tag, Fledge tables per level, 4x designer drive; phase 2 Fledge drive 2x (halfband, stage-internal
  dry/wet), cubic delay reads, native 4-tap chorus, room-IR insert reverb, split Loud clipper, glue
  20/150 ms, 24-bit kept renders, stereo hats (DRUM_RENDER_VERSION), makeSpace, retro sets re-rendered
  (soundfont-renders), hosted sets re-encoded at LAME V0 20 kHz (about 600 MB; per-file `tenths` in
  hostedSets.ts, BIG_SET_DECODED); phase 3 pre-resampled pitched copies (resampler.ts, pitchedCopies.ts,
  copyCache.ts, prepare(plan), live/export budgets, grid-snapped kernels for determinism) and a phase
  vocoder for tonal stretch / Move to key / Mangle (phaseVocoder.ts, harmonicPercussive.ts, channelMix.ts,
  dspWorker.ts with analysis cache, WSOLA stand-in, clipJobs.ts), Tune PSOLA with fractional marks.
  Freeze fingerprints include sample-source hashes. Open: Phaser vibrato about +6 dBFS; Musyng Kite
  renders are CC BY-SA 3.0; vibrato-voice stretch at 1.25-1.5x still -19 to -23 dB; tuned/mangled clips
  made before keep their old sound.
- **Bug cycle round 2** (2026.10.28-3): audio clip edits along the tempo map (`playsAlongMap`,
  `soundShift`, `barsForSeconds`, retime too); two-tab autosave (`tab` id, 'otherTab' versions,
  `useOtherTab`); share-link notes sorted by tick only; Pocket section jumps (`sectionJump`), linked
  copies cut at section edges (`cutAtEdges`), shared sections memo; Edit menu routed to the roll
  (`pianoPanel` note actions), `actionSelect` for action menus, keyboard clips (roving tabindex per
  lane); game kit `gridTimes` (barTimes/beatTimes/tempoChanges in manifests and all players),
  measure-based sections, runtime kit bundles plugin wasm; plugin limits for Phaser/Modal/Ominous +
  output trims (setBfree, mda EPiano, Analog Snare, Modal Voice), choir loud-layer cents. Open: Phaser
  vibrato mode reaches about +6 dBFS; seek doesn't release sounding notes; Wwise has one tempo per
  state; Piano Model's first render after load differs from later ones.

- **Hotfix** (2026.10.28-2): game intro+loop normalize capped by the intro's true peak too (`sharedGainDb`);
  plugin output clamped to ±4 after the guard; mda Loudness Output limit; Mutable own memory only in live
  contexts (`ownMemoryFor`); superseded by 2026.10.28-3 (own memory everywhere, freed on destroy).

- **Groove feels, glue styles, vocal chops, resampling, whole-app fixes** (2026.10.28): feels measured from
  real tracks (`grooveFeels.ts`, `grooveExtract.ts`, applied per part in scheduler.ts, meter-aware via
  `feelPos`); Glue styles + Group and glue (`glueMix.ts`, `placeBus` keeps folders whole); Vocal Chops
  instruments + Chop my voice (`voiceChops.ts`, `voiceChopActions.ts`, `barOfSource`); Resample/Mangle/user
  wavetables (`resample*.ts`, `mangle.ts`, Fledge `user_table`, exact-only "User table" choice). Whole-app
  bug cycle: audio clips follow the tempo map when it changes inside them (`steadyBetween`), seamless loop
  limiting is circular, plugin guard + `PARAM_LIMITS`/`OUTPUT_TRIMS_DB` (Piano Model -7 dB) +
  `OWN_MEMORY_FAMILIES` (mutable; the real fix is zeroed allocation in scripts/plugins/mutable on the next
  emsdk rebuild), embedded sounds held in memory until stored, Pocket roll keeps untouched notes exactly
  (`pocketGrid.ts`) and merges cell clips safely (`pocketClips.ts`), piano roll note clipboard
  (`noteClipboard.ts`), Modal focus trap. Open: Soul chop duplicate round-robins (needs the source
  recordings), Pocket Tune/Double on take folders, Pocket resample not repeatable across sessions, songs
  have no stored key, iPhone first-tap audio unchecked on a device.

- **Fledge Synth even across the keyboard** (2026.10.24-2): new params "Even keyboard" (mipmap
  crossfade `tables::level_blend`, random start by step not pitch, chorus spread and lows left dry) and
  "Detune key tracking", both off for states saved before (LEGACY; `tests/data/range_sound.bin` proves
  old sounds unchanged); presets' filter key tracking 0.85 (bass/lead/keys) / 0.75 (chords/pads) via the
  `EVEN` overlay in presets.rs. Measuring tool: engine/fledge-synth/examples/range.rs. Left uneven: fixed
  formant basses, big-reverb pads (the reverb's fixed delay lines), driven basses' fixed-frequency drive.
- **Fledge Synth previews and note outlines** (2026.10.24): `fledgePreview.ts` + `fledgePhrases.ts`
  (a phrase per preset category played on the track's live synth; an offline-rendered tour before
  adding; one preview at a time, stopped when the song plays); the piano roll outlines where a click
  or the next typed note will go (`hoverCell`, `pianoPanel.hoverMidi`).
- **Crunch, new presets and steadier drops** (2026.10.23): Crunch on the Loud master (a full-band
  oversampled clipper, `clipper.ts` band kind, 88-sample live latency padded on both kinds and counted
  in `masterSeconds`); 13 Fledge presets appended (program numbers of older ones unchanged); Drum
  Designer presets for crunchy, house and future-bass kits; the Syncopated drop drummer style; Duck to
  kick gentler on busy drums (`duckToKick.ts`); `pluginStartState.ts` so outside changes to a plugin's
  settings win over a stale live read. The Loud push is kept for live playback only from whole-song,
  full-mix WAV exports at the Loud master's own target.
- **Sound recipes** (2026.10.23): `docs/SOUND-RECIPES.md` records how the signed-off demo sounds were
  made (lessons, settings, the exact render command) with their scripts in `scripts/demos/`; the
  colour-bass drop re-renders bit-identical. Re-render a recipe after engine, preset or master
  changes to check the app can still make that sound.
- **Modern electronic sound, phases 1 and 2** (2026.10.22): aimed at modern bass music, EDM and
  artcore, measured against eight reference tracks the owner chose (targets in `src/audio/hitTargets.ts`).
  Phase 1: the "Does it hit?" check (`hitCheck.ts`, studio and Pocket), Fledge Synth per-note movement
  (LFO modes, note random seeded by song position and step, 16-slot matrix, drive stages, clean sub
  after FX, nine new presets), step lanes (`Clip.stepLanes`, sent as automation) and slides/dives
  (`expr.bend`). Phase 2: layered kick and snare voices in `drumSynth.ts` with key and tempo
  following (`drumFollow.ts`, a store subscription that writes the followed values, not an undo
  step); synthesized kits (`synthKits.ts`) replacing the unlicensed recorded ones, old keys mapped
  by `RETIRED_INSTRUMENTS`; duck shapes and kick/snare triggers (`duckShape.ts`, `pumpHitOf`,
  `pumpKitsOf` for frozen drums); Duck to kick styles; the Loud master (`loudMaster.ts`: mono lows,
  clipper, -1 dBTP limiter, a push matched per export in a Worker, `masterAfterWorker.ts`, kept
  for live only from whole-song full-mix exports at its own target); level-matched listening
  (`monitor.ts`, live only; exports always at 0 dB master volume); an 8x true-peak filter with an
  exact skip bound (`truePeakFilter.ts`); lossy exports at -2 dBTP; Fledge "Restart each note",
  "Random by step" (legacy off) and "Mono below". Next (phase 3): resampling, track roles, genre tools, then one
  new starter per style checked against the references. Known: a Loud export holds one extra copy
  of the song (~85 MB for 4 min); one unexplained ~0.5 s main-thread pause in a long export.
- **Starters cut to eight** (2026.10.22): only the Chill & World starters remain (Lo-Fi, Ambient,
  Celtic, Fantasy Tavern, Latin, Plaza, Mbira Morning, Eastern); every other starter, the game-ready
  ones, the Classics and the Sunset Stroll demo song were deleted with their files
  (`startersPlaylist`, `startersGame`, `startersGameMore`, `startersStory`, `startersShowcase`,
  `startersClassics`, `classicsScores`, `scoreNotes`). New and Pocket offer a blank song or the
  eight. The tutorials and Learn lessons that opened removed starters use the eight now (the game
  lessons rename a starter's sections and add their own transitions and stingers); their example
  links and screenshots were all taken again on 2026-11-18 (`capture.mjs --learn`, and the guide's
  shots; `SHOT_DEBUG=<folder>` shows why a setup fails, `ONLY_EXAMPLES=1` redoes just the links,
  and `STUDIO_URL=http://localhost:5200/?studio` takes them from the dev server). A new,
  smaller set of starters is to be made from scratch.
- **Tools page and exported-files licence** (2026.10.21-2): fledgetone.com/tools/ offers the game
  music players, Fledge Synth (wasm + a standalone Web Audio wrapper + its Rust source), the Drop
  pad effects and the song player as zips (MIT since 2026.11.17-3, with `engine/`: `tools/LICENSE`, `engine/LICENSE`; the song player, being the studio's engine, stays GPL with the kits' permission, as the studio stays GPL), built fresh by `scripts/tools-site.mjs`
  on every site build from the hand-written parts in `tools/` (it refuses to finish if the synth
  can't play a note cleanly). Every page's footer links it. Exported kits' extra permission
  (`src/audio/exportLicence.ts`, TERMS.md section 3) now lets the players ship in any game but keeps
  changes to the players themselves under the GPL; questions go to martin@twobirdsworkshop.com.
  The games page shows real clips of the 2D platformer and rhythm game (`site/video/`), recorded
  by scripted runs (the scripts were throwaway; the method: drive the game modules through
  page.evaluate, step their frames, capture each one).
- **Pocket features and Android groundwork** (2026.10.21-2; the Android app itself isn't published; from the mobile
  research):
  - *Drop pad plays the song*: a pad pressed while stopped starts it (`playPocket` in
    `pocketSession.ts`, shared with the transport's Play).
  - *Bounce to pad*: a bar range (whole mix or one track) rendered onto a Drum Rack pad, level
    matched (`bounceToPad.ts` pure, `bounceToPadActions.ts`); vocal takes onto a pad or chopped
    onto pads. Pocket edits Drum Rack tracks ("Your pads", `PocketRack.tsx`, `padsOf` in
    `pocketSound.ts`); the studio has Drum Rack › From loop and track-menu bounces. Rack pads'
    neutral filters are now left out of the chain (sampleKits.ts), so a bounce plays back exact.
  - *Fledge Synth on the phone*: named macros per preset (`fledgeMacros.ts`; every bass has three,
    presets.rs and fledge.wasm rebuilt), a tempo-synced wobble-rate picker, Pocket's Sound tool
    (`PocketSynth.tsx`), plugin moves undoable (`pluginEdits.ts`, `checkpointPlugin`), one sound
    as a file (`.fledgetone-sound.json`, a one-entry My sounds file).
  - *Versions*: IndexedDB snapshots per song (`songId` in the project), every 2 min while editing
    and before New/Open/link/restore, thinned by `versionPolicy.ts`; File › Versions… and Pocket's
    Song sheet / starters screen. Free unused keeps sounds a version uses.
  - *Chance and passes*: `chance` and `cond {n, of}` on notes (`noteChance.ts`), applied in the
    shared scheduler from each note's Human seed and the clip's pass (its place in a run of
    matching copies; live loop wraps count on, exports count copies only). Pocket: hold a step;
    studio: PLAYS in the piano roll (not on the Drop pad: its moves are rendered from notes in
    export without the scheduler). Dice: `rollDrums`/`guessDrumStyle` in smartTools.ts (kits only).
  - *Android*: `appLifecycle.ts` (autosave at once and keep a mic take on background; Android
    pauses the song; resume wakes audio quietly), `backButton.ts` (sheets, dialogs, then
    minimize), storage persistence asked in the app, any file in the open picker, a small native
    plugin (`FledgetonePlugin.java`) for files opened or shared from other apps and the app's
    settings page, a mic explanation sheet, recording line-up by clicks (`lineUp.ts`,
    `lineUpRun.ts`, per setup) and a Bluetooth delay notice, share-sheet cancel reported
    (`saveBlobFile`), and `npm run app:release` for a signed bundle (docs/APP.md "Publishing on
    Google Play"). Nothing of this has run on a real phone yet.
  - Settled: Fledge Synth and the other Fledge plugins are MIT (the owner's own code), so they ship
    in every build. Still open: the exported kits' permission (`src/audio/exportLicence.ts`,
    TERMS.md section 3) keeps changes to the game music players under the GPL, while the same
    players on the Tools page are MIT.
- **Drop pad** (2026.10.21-2): hold a pad to stutter, filter, tape-stop, crush,
  gate or echo the whole mix. It's a track (the Drop Pad instrument, kind `drop`) whose notes are
  the moves, one row per effect (DROP_ROWS), so copying a section copies its moves, the studio
  edits them in the piano roll, and mute turns them off. The effects run on the master after the
  OTT and width, before the Level and limiter: live in a worklet that's in the chain only while
  the song has a Drop track; in exports the same kernel runs over the render in masterAfter, at
  the samples dropFramesOf works out (checked: a Gate move's closed halves line up within 4 ms,
  in one piece and in parts). Drop notes play straight (no swing, groove shift or Human), a key
  change leaves them alone, and a held note lets go at the loop's end (live) or the range's end
  (export). In Pocket, presses and let-gos land on 16ths; with Rec on, each hold is written into
  the section over what that effect had there.
- **Pocket stage 1, the app shell** (on the work branch, not released): Pocket as a phone app with
  Capacitor ([docs/APP.md](docs/APP.md)). `ios/` and `android/` are the native projects;
  `src/native/nativeApp.ts` is the bridge (haptics, screen kept on, share sheet for exports and
  project files, links to fledgetone.com), and each function does nothing on the web. The iPhone
  project sets the audio session (`.playback`, background audio) and the microphone and Files
  settings. An Android test build was made and checked (`./gradlew assembleDebug`); the iPhone
  build needs a Mac with Xcode. The recordings aren't in the app and load from
  fledgetone.com/app/. Found on the way: the recordings' and plugins' fallback address pointed at
  twobirdsworkshop.com, whose copy of the recordings is gone (it answered with a web page), so
  the one-file build had no recorded instruments. Both now point at fledgetone.com/app/, and a
  web page in place of a file counts as missing (`fetchBytes`, `waitFor.ts`). Still to do for
  stage 1: run it on a real iPhone (the checklist is at the end of docs/APP.md). Still to decide:
  the app's name and ID, and whether some recordings go in the app.
- **Fledge Synth** (2026.10.21): Fledgetone's own GPL synthesizer, in Rust compiled to WebAssembly
  and loaded like any built-in plugin (`builtin:fledge/Fledge Synth`). 215 parameters by name
  (`params.rs`, `index_of`), 8 voices with up to 16 unison each, two wavetable oscillators, two
  filters, four LFOs (two drawn), three envelopes, macros, an 8-slot matrix, EQ, chorus,
  phaser/flanger, an 8 s delay, reverb, drive and an OTT, and 35 level-matched presets. After 23
  rounds of bug hunting the engine has 80 tests (`cargo test --release`), including the voice
  handling (repeated, very short and pedal-held notes, the same key struck twice, mono and legato
  retriggers, stealing). To change it: edit `engine/fledge-synth/src/` (or `engine/fledge-dsp/src/`), run `cargo test --release --workspace`,
  then `./build.sh` and `node scripts/plugins/catalog.mjs > /dev/null` (don't pipe it to `head`:
  that stops it before it writes), then `node --test scripts/plugins.test.mjs` (checks the window's
  layout against the engine and that every preset plays).

- **Tempo map and time signatures** (`src/audio/tempoMap.ts`, pure, tested in
  `scripts/tempoMap.test.mjs`): positions stay in bars of 4 quarter notes; a `Tempo` is a number
  or `{bpm, points}` where each point jumps or glides (linear in time) from the one before. Every
  bars↔seconds conversion takes a `Tempo` (`barToSeconds`, `secondsToBar`, `tempoAt`). Meters
  only change counting (ruler, grid, readouts, metronome, count-in): `measuresBetween`,
  `toMeasureBeat`. Live, `scheduleTempo` puts Transport tempo events at each change and at the loop
  In, and `applyTempoAt` sets it on start and seek; exports do the same in the offline Transport.
  Audio clips play at `tempoAt(clip.startBar)`. UI: `TempoRow.tsx` (the ruler's top row), ruler
  menu entries. Store: `tempoPoints`, `meter`, `meterPoints` (in history, saved).
- **Buses** (`src/store/buses.ts`, tested): a track with `instrumentKey: 'bus'`; others route to
  it with `Track.output`. `soloLit` / `audibleIds` carry solo and mute through bus chains;
  `busFirst` orders renders so a bus strip exists before its inputs. A bus strip gets √2 input
  makeup (`trackStrip.ts`) so 0 dB centred is transparent through the double pan law.
  Outputs and sends are one graph with no loop: `wouldLoop` / `sendWouldLoop` (via `routeReaches`)
  refuse a route that closes one (store `setTrackOutput` / `setTrackSend`, agent ops, menus via
  `busTargets` / `sendTargets`; `loopingBuses` / `loopingReturns` are shown greyed with why).
  `loopSends` (memoised per track list) drops the send that closes a loop, in track order, outputs
  kept: `liveSends` leaves those out, so live, export, renderParts, delay compensation and tails
  never wire one, and `breakLoops` cuts them in `parseProject` and `loadProject`.
- **Expression lanes** (`src/store/expression.ts`, tested): `Clip.expression = {bend, mod,
  sustain}`. Sustain lengthens notes (`sustainNotes`) before scheduling; bend and mod become pitch
  events every 1/128 bar where they move (`pitchEvents`), fired before notes. The recorded
  instruments bend through `samplerVoice`, which starts and releases its own sources and keeps
  each one's base rate (Tone's Sampler forgets a source once its release is scheduled).
  `ExpressionLane.tsx` is the editor.
- **Punch and takes** (`src/store/takes.ts`, tested; `recording.ts`): `Clip.takes` and `Clip.comp`
  (segments `{at, take}`). A MIDI folder's notes are rewritten from the comp (`applyComp`); a mic
  folder is expanded into one clip per segment at play time (`expandAudioComp`, live and export),
  overlapping by 10 ms so the automatic crossfade blends the joins. `Take` tracks the loop pass of
  each note (`cover` starts a pass); `finish(…, {passes, punch})` splits by pass and crops to the
  punch. Mic takes: one sound, each take an offset into it (`recordedPieces`). Punch state is
  session-only (`punch` in the store); `recordOptions.takes` is per browser. UI: `TakesDialog.tsx`,
  the record popover, the ruler's red punch bar.
- **WAM plugins** (`src/audio/wamHost.ts`, `presets/wamPlugin.ts`, `PluginDialogs.tsx`):
  `@webaudiomodules/sdk` sets up the host per native context; plugins load by dynamic import.
  They're wired into Tone's graph natively (`_nativeAudioNode`), and every Tone node a plugin plays
  into gets `keepActive` (a silent ConstantSource): standardized-audio-context takes nodes with no
  input it knows of out of the native graph, which silenced plugins live (offline worked). The
  SDK's base `initialize` ignores the initial state, so the host calls `setState` itself. Live
  instances register by plugin id (for their windows); `captureWamStates` reads settings every 3 s
  and on window close into `Track.plugin.state` / `pluginFx[].state` (no undo step). URLs from an
  opened project need allowing (`allowPluginUrls`, localStorage); the instrument rebuild key
  includes `pluginEpoch()`. Tested with two small SDK plugins (a sine synth and a level effect)
  served locally; the public plugin sites weren't reachable from the sandbox, so try a real one.

- **Spectrum styles** (`spectrumSkins.ts`): one `drawSpectrum(g, skin, rect, bands, t, memory)`
  draws LED bars, Neon city, Grid terrain, Radar HUD, Data rain or Holo pigeons into any canvas
  rect (in canvas pixels, no transform: the glitch and the city's reflection copy the canvas onto
  itself). Cyberpunk look: magenta/purple/cyan/yellow for lows to highs, `neon()` lines with
  additive glow, and `overlay()` (scanlines, HUD brackets, peak readout, glitch on bass hits) on
  every style. `memory` keeps each style's state between frames. The Mixer tab shows it live from
  an analyser on the master output (`masterSpectrum.ts`, connected only while shown; style in
  localStorage), and the MP4 export draws its spectrum with it ("Visualizer style", LED bars by
  default). The holo pigeons are the Two Birds logo's: one faceted (`FACETS`), one a pixel sprite
  (`SPRITE`).
- **Mastering** (merged from `qol/q`): the Inspector's Master tab has a loudness meter, an OTT
  (`src/audio/effects/ott.ts`, with makeup gain and a primed start so it doesn't burst when
  switched on) and Stereo Width (`masterChain.ts`). The header shows loudness. Exports report LUFS
  and true peak, and mixdowns can normalize to -14 LUFS (`ExportDialog.tsx`, `loudness.ts`).
- **Genre starters** in the New dialog (`src/store/starters.ts`): Dubstep, House, Drum & Bass,
  Trap. Each is 16 bars with section markers and master settings, balanced so drums lead.
- **Strings**: Violin and Cello now come from the Musyng Kite soundfont (dry, fast attack), plus a
  new Strings section instrument. The soundfont files stop at 3.1 s, so the loader loops their
  steady part up to 10 s (`extendSustain` in `samplerManager.ts`).

- **Freeze tracks** (`src/store/freeze.ts`, `freezeActions.ts`, `FreezeButton.tsx`): a track's
  instrument, inserts and EQ rendered to a library sound; the engine is handed a "live view" in
  which the frozen track is an Audio track with one clip of that sound (volume, pan, sends stay
  live). A fingerprint decides whether the freeze is current; otherwise the track plays live.
  The frozen gain adds back the centre pan law and the bus gain that playback applies a second
  time (`BUS_GAIN` in engine.ts). Cuts live audio work about 3.7x on a 36-track test song.
- **Built-in plugins** (`src/audio/plugins/`, `scripts/plugins/`): 644 open-source effects and
  instruments (Airwindows, MDA, Open303, Mutable Instruments with Braids, Faust) compiled to WebAssembly and
  hosted as WAM-shaped AudioWorklet nodes behind `builtin:` addresses. Plugins menu, browser
  (`PluginBrowser.tsx`), panel (`BuiltinPluginPanel.tsx`). Instruments are level-trimmed in their
  wrappers. GPL families (Surge XT with 607 factory patches fetched on demand, Dragonfly's four
  reverbs, Plateau reverb, setBfree organ) only in `VITE_GPL_PLUGINS=1` builds: the dev server and `npm run build:full`
  (`dist-full/`). Never copy `public/fledgetone-plugins/gpl/` to the site before the app's source
  is published.
  Surge's panel knob moves both scenes by the same amount (scene B keeps its offset from the
  patch) and writes nothing when set to the value already in effect, so a restored sound is the
  fresh patch exactly (checked over all 607 patches). Patch files have plain names (letters,
  digits, spaces, dots, dashes): a patch shown as "Splits/Bass+Drums" is the file "Splits/Bass and
  Drums.fxp", mapped by `shownAs` in `scripts/plugins/families.json` (the catalog's
  `presetFiles.files`, `presetFilePath` in `runtimePlugins.ts`); songs keep the shown name. The
  fallback download host needs the renamed files too.
  At a hold point (start, loop wrap, seek, unmute, plugin ready) the scheduler sets each bent
  track's bend to the song's there, after the Reset All Controllers (which centres a plugin's
  bend): `holdBends` in scheduler.ts. A note with its own bend still sounding then keeps its bend
  (`bentNotes`, notes played with `instrument.bend`), else the clip bend lane's value at that tick
  (`laneBendAt`, the latest bend event of the track's clips, a clip's end back to rest), else
  centre. Only instruments the song has bent (`bent`) or bends there get it, so songs without
  bends are unchanged; it covers every instrument with `bend`, not only plugins. The wheel played
  live (`bend(..., live = true)` from liveInput.ts) and live knobs (`cc(..., live = true)`) are
  sent again after the reset by `wamPlugin.ts`; where the song's bend is at rest the wheel stays
  as the player has it, and a clip lane on the same controller (or a song bend) takes it over.
  A note's own bend on an instrument that bends as a whole is sent in full when the note starts,
  on the audio clock (`playExpressive`), so a stalled main thread can't hold a slide up and a
  render's ring-out (its Transport stopped at the range end) hears it to its end. Every
  instrument with `bend` that has no per-note voices keeps its bends by time
  (`src/audio/bendTimeline.ts`: poly.ts, designer.ts, edmBass.ts, bass808Designer.ts,
  sampleKits.ts' Multi, samplerManager.ts; the Tone synths' detune and the plugins' timed MIDI
  already were): a note starts at the bend in force when it starts and follows the ones sent for
  later, while it sounds (`after(time, until)` to the voice's end and release: a long note's
  vibrato is thousands of points, and every short note under it was given them all). The
  timeline keeps 30 s behind the audio clock (`createBendTimeline(now)`), not behind the latest
  point sent. poly.ts feeds a live Tone voice the bends only FEED_AHEAD (2 s) ahead, the rest on
  a 0.25 s interval: standardized-audio-context checks each new event against every one the param
  has, so thousands at once froze the page (an export gets them all at once). samplerManager.ts
  follows a song note's bends to its end (`followedTo`) and its release's at `releaseAt`
  (`followOn`), and `bend` prunes by the clock, not the bend's time. Overlapping bent notes: the
  latest-begun sounding one has the bend (`noteBendAt`); `playExpressive` sends its value again
  at an earlier note's points and end inside it, and at its own end the earlier one's, not centre.
  Fledge Synth's wide Bend range is kept by time (`wideFrom` in wamPlugin.ts): each bend is coded
  on the range at its own time, and widening sends the bends already sent for after it again.
  `bend(cents, time, live, cut)`: `cut` drops the bends sent for `time` and after first
  (`cancelScheduledValues`, `dropBendsAfter` in builtinHost.ts and the worklet's `dropBends`; a
  plugin without it has each later bend followed by the held one, and a bend sent since for
  before one of those is sent again there: `overrides`). A jump (seek, loop wrap:
  `jumpAway`) cuts and holds the note's bend until the instrument's next note or a clip bend lane
  (`endHolding`, sent with `cut`) or the note's end (the song's bend there, sent at the jump);
  Tone says "stop" then "start" at one time on a seek, so `bentNotes` is only cleared on a real
  stop (`stoppedAt`) or when every voice is let go (`onVoicesLetGo`). Stop, Pause and Free
  memory (`releaseAllLiveVoices`) send every instrument a centred, `live`, `cut` bend: the bends
  to come go, and the player's wheel is centred and forgotten. `holdTrack` (unmute, solo, plugin
  ready) keeps a sounding note's bend. The live wheel on built-ins and samplers is kept by
  `liveInstrument` in liveTracks.ts (the plugin does it itself): a song bend of centre sends the
  wheel's instead, and a centre sent ahead (a bent note's end) gets the wheel sent again there
  when it moves. An MPE note's own bend on such an instrument is sent `live` and stays through
  the note's release and the pedal's hold (`endMpeBend` in liveInput.ts, `holdBendTillNextNote`
  in liveTracks.ts): the instrument goes back (to another bent MPE note's, else the master wheel)
  just before its next note starts, a key's or the song's (`watchBendBack` wraps play/noteOn/
  noteVoice), or once the tail has ended (a recorded instrument's release + 0.5 s, else 8 s);
  any other bend but the song's centre takes over, and `releaseAllLiveVoices` forgets it.
  A song note's own bend rings on with its release (`BentNote.until`: end + `bendTailSeconds`,
  shared with liveInput's MPE rule): nothing is sent at its end (unless an earlier bent note is
  still held: that one's), the song's bend is sent ahead at end + tail (`backAt`), and the
  instrument's next note sends it 1 ms before itself with `cut` (`backBefore`); so does a note
  played live on it (a key, a pad, note repeat, a preview: `onLiveNote` in liveTracks.ts, the
  song's own notes played inside `songNotes`, `letGoTail`, without `cut` because the song's
  look-ahead may already have sent bends for after it). A note cut short this way keeps `backAt`
  (and stays listed while it's to come), so a bent note begun before it sends its own bend there
  again (`letGoAtEnd`). It rings on only
  where no other note on the instrument sounds on past its end (`soundsTo`, and a note begun under
  it that does sends the song's bend at its end again): a held chord or a mono synth's legato note
  would be bent with it. `noteInForce` is
  the latest-begun held one, else the last to end of those ringing. A clip's bend/vibrato event is
  skipped while a held note's own bend is off rest (`REST_CENTS`), and while one rings on with its
  bend off rest unless the clip's is off rest (it then takes over); `songBendAt` (hold points, jumps) is the note's
  where off rest, else the clip's. A live note started late after a stall bases its curve on
  when it really starts (`playExpressive`, live transport only). The loop cut (`left` in `fire`)
  is in seconds by the tempo map (`transport.bpm.getDurationOfTicks`), as ticks at the start
  tempo. samplerManager's `releaseAll` leaves notes already let go (or stolen) to fade on (released
  again they restarted from the held level), and release sounds follow the bend
  (`releaseSounds`); the Drum Rack's Stop cut holds the level it has reached.
  The Multi Sampler bends each note on its own (`noteVoice`): there a note's own bend (an
  expressive note's, an MPE channel's) adds to the instrument's bend (a clip's bend lane, the
  master wheel), as MPE's per-note bend adds to its master channel's; the whole-instrument rule
  (a note's own bend off rest wins over the clip's) is only for instruments with one bend. Each
  voice keeps its own bend by time (`Voice.own`, `ownAt` in sampleKits.ts): the instrument's
  `bend` sets each voice to its own bend there plus the new one (and after a `cut` sets its own
  bends still to come again), and a new own bend sets again the instrument's bends already sent
  for after it (the look-ahead's few). The scheduler sends lane bends to it as to any instrument
  (no `bentNotes` for per-voice notes), live and in exports alike.
  Check with scripts/audio-check/live-controllers.cjs and scripts/audio-check/bends.cjs (each case
  a bug found before: overlapping bent notes, long curves, Fledge wide bends, a piano under a clip
  bend, a note longer than a seamless loop, the cost of a long vibrato under chords live, a slide
  under a resting bend or vibrato lane, a bent note's release, release sounds under a bend, a loop
  cut across a tempo change, Stop during a recorded release, a slide after a stall).
  The export dialog memoises its frames and ring-out (`useMemo`), and `withControllerLanes`
  without a memo reuses each track's lanes for the same track object (`lastLanes`), so the
  tails, the render's plan and the dialog don't merge long recorded lanes again each time.
  `ccLanes.ts`: volume and expression lanes are read by halving (`indexed`), and the memo keeps a
  track's lanes through edits that don't touch them (pan, fader, name), the same lane objects
  where the track's own setting for them is unchanged.
- **Sound effects maker** (`src/audio/sfx/sfxSynth.ts`, `src/components/sfx/SfxMakerPanel.tsx`): layered
  sounds (up to 4 layers: waves, noise, FM, bell, crackle; SVF filter; seq notes) with drive, echo
  and reverb over the whole; ~70 kinds in `SFX_GROUPS`, `SFX_SETS` made with a shared style seed;
  levelled per kind (`LEVEL_DB`), trimmed, seamless loops (`smpl`), variations (`varySfx`), WAV/OGG,
  zips; My sounds in localStorage (`bosBeatbox.mySounds`). Pure maths, unit-tested in sfx.test.mjs.
- **Game sounds in the game kit** (`src/store/gameSfx.ts`): `gameSfx` in the store / `sfx` in the
  project (not undo steps, like stingers); the kit renders `sfx/<name>_NN.wav` and lists them in
  `manifest.sfx`; every player has playSfx / stopSfx. Kit layouts `any` / `godot` / `unity`
  (`buildGameKit(..., layout)`): Godot and Unity zips unzip into a project, with example scenes
  (`src/gameKit/godot/`, `src/gameKit/unity/`). The Godot player was run headless in Godot 4.3;
  the Unity scripts compile against stub UnityEngine types (no Unity here).
- **Game-music vocabulary**: scales in `noteTools.ts` (SCALES), borrowed/chromatic progressions as
  `X(semis, quality)` degrees in `smartTools.ts` (PROGRESSIONS, CHORD_QUALITIES), per-clip swing
  `clip.groove` {swing, grid 8|16} (scheduler `lateOf`, `swungNotes(..., grid)`), drum styles that
  write measures of a meter (`drummer(..., meter)`, DRUM_STYLES `meter`/`groove`), and
  accompaniments (`accompany`, ACCOMP_STYLES; `accompanyChords` in smartActions).
- **More game starters** (since removed; were `src/store/startersGameMore.ts`): their `clip()` folds parts into each
  instrument's range; `boost()` levels a starter; a rule into '*' expands to every other state.
- **Costumes and state options** (`src/store/costumes.ts`): `costumes` / `stateOptions` in the store
  and project (saved, and undo steps like the rest of the Game tab's parts). The kit renders each state per costume (`states/<s> (<c>).wav`,
  `stems/<s> (<c>)/`), manifest `state.costumes`, `shuffleBars`, `gap`. All three players have
  setCostume / setEffect / setFilter / setReverb and play shuffled pieces with silences (web: scheduled
  on the audio clock, everything up front in an OfflineAudioContext; Godot: its own bus with a
  low-pass and reverb, pieces by timers; Unity: music on a child object with filters, pieces by
  PlayScheduled). Godot run headless; Unity compiled against stubs.
- **Melody variations** (`src/store/melodyVariations.ts`, `varyMelody` in smartActions, MelodyForm in
  SmartDialog): notes as scale degrees (`toDegree`/`fromDegree`, keeping chromatic alterations);
  answer (inverted contour, starts a step from the call's end, lands on the tonic), remode to
  minor/Phrygian or major/Lydian, simpler, busier (diatonic passing notes), syncopated, step up,
  mirror, harmony (+2 degrees, new track), surprise (seeded pair). Placed after / replace / new track.
- **Smarter transitions** (`src/store/transitions.ts`): rule `quantize` also 'phrase' (`phraseBars` 2/4/8
  from the state's start) and 'end' (the loop's or piece's end); kind 'bridge' (`bridgeBars` 1/2):
  `bridgeNotes` writes the new state's opening chord's dominant seventh (ii or iv before it for 2),
  bass stepping in through the leading tone, a drum fill; the kit renders it on the song's chord part,
  bass and drums (`bridgeFor` in gameKit.ts) as `transitions/bridge into <state>.wav`, and the players
  play it on the line and start the state `bridgeSeconds` later (like a stinger bridge). Live pads in
  the Game tab play it on preview instruments. Web and Godot timing checked.
- **Game parameters** (`src/store/gameParams.ts`, `GameParams.tsx`): `gameParams` in the store and
  project; each has targets (intensity, filter, reverb, volume, a group's layer) over a window of the
  parameter. `paramMix` combines them (highest intensity and reverb, lowest filter, volumes and layers
  multiply); the manifest's `parameters` carry them and all three players' `setParameter` do the same
  sums (web `mix()`, Godot `_mix()`, Unity `Mix()`; keep them in step, `scripts/gameParams.test.mjs`
  checks the web one). Audition has a slider per parameter; Try it drives danger/health by name.
- **Try it in a game** (`src/components/game/GameTryOut.tsx`, `tryOutScene.ts`, `src/store/tryOut.ts`):
  three.js scene (a robot hero and a cube guard) whose events drive the kit's web player
  (`AdaptiveMusic`) on the live mix: notice/lose switch states, distance sets intensity, coins and
  hits fire stingers and sfx. Renders with `buildGameKitParts(..., stemsOnly)`, cached per song
  JSON for the session. The guard naps until the music is ready. Note: Tone's current context is the
  offline one while a render runs, so the preview keeps the live context in a ref.
- **Game starters** (since removed; were `src/store/startersGame.ts`): states as markers, stem groups, transitions and
  stingers set up (`gameReady`). Starters fold into groups in the New dialog with a filter;
  `reveal()` opens a folded `<details>` it finds.
- **Auto-freeze** (`src/store/autoFreeze.ts`): renders settled tracks of a big song (6+ instrument
  tracks) while stopped, into memory-only sounds (`provideMemorySound`), within a memory budget;
  `liveView` takes them through its `autoFrozen` hook when the fingerprint still matches. Renders
  finished while playing wait in `pending` until stop. `renderTrackChannels` (freezeActions.ts) is
  the shared render. Heavy test song: audio-thread load 73% → 33%, 38 tracks, 208 MB, about a
  minute to settle. A render pauses between steps while the song plays (`hold` in RenderOptions);
  a track whose render didn't fit is remembered (`tooBig`) and one that can't fit isn't rendered
  (it used to re-render the same track forever once the budget was full).
- **Sleeping channels** (`liveTracks.ts`, the strip's `sleep`): while playing, a track whose last
  scheduled note (plus a tail: 6 s, 14 s with reverb/delay/chorus inserts) is over is cut off after
  its `duck` gain (output, sends, meter taps), so the audio thread skips its strip and instrument.
  The scheduler's `onActivity` and `scheduledInstrument` wake it ahead of its next note; keyboard
  play (`getLiveInstrument`) and previews keep it awake 30 s. Never: buses, returns, audio/frozen
  tracks, Pumps, armed tracks; everything wakes on stop. Idle Web Audio nodes are not free (about
  3% of the audio thread per 100 here): a 37-track orchestral song went from 67% to 41%.
- **Off-screen rows** (`src/components/offscreen.ts`): timeline rows and mixer strips out of sight
  get `content-visibility: hidden` (not `auto`, which didn't help); hidden strips' meters aren't
  read. The playhead line moves by style, not render. On the same song the page's main thread while
  playing went from about 90% to 60%.
- **Sampler voice limits** (`samplerManager.ts`): notes stop at their recording's last audible
  sample, releases end below -70 dB, at most 3 notes per pitch and 64 per instrument (oldest fades
  over ~50 ms). Renders differ from before by about -60 dB.
- **Stable playback** (`src/audio/playbackMode.ts`): a per-browser choice of a bigger audio
  buffer, applied at startup. Use `liveContext.ts` (`liveTransport`, `liveDestination`), never
  `Tone.Transport` / `Tone.Destination` / `Tone.context`: Tone creates those at import from its
  default context, which Stable playback replaces.

- **Game exports** (Export dialog, Range "Intro + loop"): the intro rendered exactly, the loop
  seamless, sharing one reverb impulse and gain; zipped with a WAV carrying `smpl` loop points.
  "Layers" are stems. File type WAV / MP3 (320k) / OGG (q8); the encoders are bundled inline and
  `vite.config.ts` appends their licence notices.
- **MP4 video**: 1280x720 at 30 fps with a spectrum, waveform and section names. H.264/AAC is
  preferred, VP9 or AV1 with Opus the fallback. WebCodecs needs https (or localhost). H.264 is
  untested here (no encoder in the test Chromium). `mp4-muxer` is deprecated for Mediabunny.
- **Share**: a link with the song deflated into `#s=` (short ids, settings at their defaults left
  out, notes as a few bytes each; sounds and freezes left out; `TRACK_DEFAULTS` and
  `defaultTrackFx()` are part of the format, so changing them changes old links). Older `#song=`
  links still open. An MP3 to the share sheet, or the project file. Discord cuts messages at
  2,000 characters, so the dialog warns over that.
- **Chiptune** instruments (`src/audio/presets/chiptune.ts`) and four more starters: Cinematic,
  Lo-Fi, Chiptune, Hip-Hop.
- **Build-up & drop** (ruler right-click): riser, snare roll, impact and markers in one undo step.
- **Marker flags from the keyboard**: Tab, Enter, F2, Delete, arrows, Shift+F10.

- **Big batch**: 66 more instruments from Musyng Kite (choir, pads, orchestra, world, rock guitars,
  bells) and 6 recorded drum kits, levels measured; every kit has 11 rows. 16 more starters (24 in
  4 groups). Piano roll SCALE / CHORD / TOOLS / GHOSTS and a STEPS mode for drums. Synth Designer.
  Video scoring (session only, not saved). Reverb up to 12 s with one-click spaces. Mixer with
  meters. Game preview (sections as states, layers, intensity). J / K / Shift+L. Magnetic clip
  edges. Pump can follow any track. Mic recording. Lag detection with Clear memory.

- **52 more instruments** (the rest of General MIDI from FluidR3 / Musyng Kite: more pianos,
  organs, leads, pads, guitars, basses, reeds, percussion, and a Sound Effects group), each
  level-matched, register-balanced and pitch-checked. Out-of-tune recordings are re-pitched at load
  (560 corrections in `sampleTuning.ts`; 99.8% of keys within 10 cents).
- **Credits kept up to date**: `src/credits.ts` names the source and licence of every sample set;
  `npm run guide-tables` writes the instrument table and credits into GUIDE.md, and
  `scripts/guideTables.test.mjs` fails when they're stale or a recorded instrument has no credit.
  After adding an instrument, run it.
- **Search**: `Ctrl+K` palette over tools, settings, instruments, starters and guide sections.
  Settings are reached by `data-search` marks on panels (and aria-labels / titles), which
  `reveal.ts` scrolls to, focuses and rings. Add a mark and a `SETTINGS` entry for a new panel.
  Add Track and the Inspector's SOUND GENERATOR use a searchable list (with a ▶ to hear each instrument).

- **From the style report** (Oct 2026): 808 slides
  (overlapping 808 notes glide, `create808`), key change from the ruler, Ratchet / Roll / Semitone
  tools, Lo-fi (bit crush, tone, tape wow) and Gate (tempo-synced chop) inserts, and 18 starters
  for those styles. Starters there keep the report's ear-safety rules: kicks at 0.8, no sub
  drop, soft impacts, distortion on one track at most (0.08). The report's other asks still open:
  a tempo map, time signatures, a piano sustain-pedal lane, per-note pitch bend, a break slicer
  with per-slice pitch, amp-sim / saturation, and more drum rows (rim, shaker, tambourine).

- **Video and game batch** (Oct 2026): hit points (Shift+M) and the tempo finder (FIT ›
  Hit points), Cut to length, scene cuts from the reference video, dip under dialogue, marker
  export for Premiere / Resolve / Final Cut / CSV, the sound effects maker, stingers, state
  transitions, loop variations and the game kit. The song's key is detected from its notes
  (`songKey.ts`) for the effects and stingers.
- **Human insert** (Oct 2026): per track, in the FX Rack above Distortion. It works on notes in
  the scheduler, not on audio: each note drifts late (0 to 15 ms, never early, because the
  export's look-ahead is about 5 ms), softer / harder and (pitched kinds only, via an `"…hz"`
  note string) sharp / flat. The drift is a hash of clip id + note id + tick, so live, export and
  freeze match. Mono basses, the 808 and drum kits keep a group together (one drift per group),
  so chords still pick the loudest note, 808 slides still slide and open hats still choke.

- **Browser tests and the tour**: a step's card scrolls its target into view smoothly, so wait
  ~800 ms before clicking at a measured position, or the click lands where the target was.
- **Type check with `npx tsc -b`** (what `npm run build` runs). `tsc --noEmit -p .` checks nothing
  here: the root tsconfig only has references.

- **DAW batch** (Oct 2026):
  - *Layout*: a menu bar (`components/menu/MenuBar.tsx`, every tool by DAW menu; Ctrl+S/O/E) holds
    the project controls; the old bottom sections became the **bottom panel**
    (`components/dock/BottomDock.tsx`): Mixer, EQ & Dynamics, Instruments, Game, Video, Sound FX tabs (the
    Instruments tab was retired in 2026.10.15-9, its ▶ previews moved into the instrument menus; the
    Launcher tab came later).
    `uiStore.setDialog('mixer' | 'game' | 'sfx')` opens the dock tab instead (search and the tour
    rely on that). Tab and height are in localStorage (`bosBeatbox.dock`).
  - *Crossfades*: `audioClips.crossfades()` (overlaps on a track; a clip wholly inside another
    is a layer); the clip schedule uses them as equal-power fades (`clipEnvelope` curveIn/curveOut).
  - *Follow tempo*: `ClipAudio.stretchBpm`; `timeStretch.ts` (WSOLA, hits placed on time);
    `soundLibrary.stretchSound / requestStretch` cache copies per speed (last 3); the schedule
    plays the raw sound sped up (varispeed) until the copy exists; exports await it.
  - *Curved automation*: `AutomationPoint.curve` (-1..1, `automation.bend`); the schedule
    samples bent pieces every 10 ms. Alt-drag a line, or the lane's right-click menu.
  - *Folders*: `Track.folder` on every member (so undo / save / autosave need nothing new);
    `store/folders.ts` keeps members together; `components/timeline/rows.ts` lays out rows
    (folder rows, folded tracks hidden, the video lane) for the marquee, recording marker, marker
    lines; clip drags find the lane under the pointer from the DOM.
  - *Pro EQ / Multiband*: `TrackFx.peq` (6 biquads always patched in; off = peaking 0 dB) and
    `TrackFx.mbc` (LR4 crossovers + DynamicsCompressorNodes; the browser's auto make-up gain,
    0.6 × what it takes off full scale, is divided back out). `audio/peq.ts` draws the exact
    curve. Freeze fingerprints leave them out while off, so older freezes stay valid.
  - *Tune vocal*: `audio/vocalTune.ts` (YIN at half rate, scale snap, TD-PSOLA); Apply imports a
    tuned copy and keeps `ClipAudio.tunedFrom` (saved with the project) for Untune.
  - *Video saved*: the file is kept in the sound DB (`soundLibrary.storeBlob`, key
    `video:name|size|lastModified`); `ProjectSnapshot.video` holds the reference and start;
    saved files embed it up to 40 MB (`VIDEO_EMBED_MAX`); autosave watches the video store.
  - *FMOD / Wwise*: `audio/enginePackage.ts` (renders via `buildGameKitParts`) and
    `audio/engineScripts.ts` (FMOD Studio script, WAAPI Python script, README); the test runs the
    FMOD script against a stand-in `studio` object and compiles the Python.
  - *Video export*: Mediabunny (`Output` + encoded packet sources, a write queue per track).
  - Bitcrusher was already there as Lo-fi.
- **Browser tests**: after editing `src`, restart Vite before a script imports `/src/...`
  modules: once HMR has re-imported a module with `?t=`, the script's import is a second copy
  (a different store), and what it sets isn't what the page shows.

## Ideas not started

- Per-voice note expression on the built-in synths and recorded instruments (only the Multi
  Sampler plays it per note; the rest bend as a whole); rim / shaker / tambourine rows on the
  kits; live mod-wheel vibrato while playing (it's recorded, and plays back, but isn't heard live).
- Notation: editing in the staff, triplets and second voices (it shows one voice per staff on a
  16th grid); a whole-song score.
- The desktop app's native plugin engine (VST3, then CLAP) for Fledgetone Pro: the Windows app
  itself exists (`desktop/`, docs/DESKTOP.md); the next step is a JUCE helper process that hosts
  plugins and sends their sound into the studio, reached as `native:` plugin addresses beside the
  WAM and `builtin:` ones, with agent tools to add plugins, pick presets and set parameters.
  A whole engine in Rust stays on hold.
- Time-stretch and vocal tuning run on the main thread (about 0.2 s and 1 s per 30 s of audio):
  a Worker would keep the page smooth on long takes.
- The FMOD and Wwise scripts haven't been run against the real tools (none here): each step
  reports OK / SKIP, so check them in the tools and fix the SKIPs.

## Small known issues

- On very large projects, a short hitch of up to 80 ms can follow Play. No notes play late. Freeze
  and Stable playback make it rare.
- A clip moved off the 16th grid and then cut off the grid plays without swing (on purpose: it
  can't be told from a triplet pattern).
- Supersaw chords lean up to about 0.6 dB per bar (single notes within 0.15 dB): inaudible.
- Ominous Drone (Mutable) shares Modal Voice's presets: "Bowed string" and "Glass harmonica" play
  nothing in its mode. It needs presets of its own in `scripts/plugins/mutable/bb_elements.cpp`
  (and its x10 trim lowered there) on the next emsdk rebuild; till then its Volume is limited and
  it's turned down (paramLimits.ts).
- Seeking while playing lets every instrument's sounding notes ring to their written end (Stop and
  Pause release them).
- The mda JX10 sounds about 1.5 dB darker in its highs (over 5 kHz, at about -72 dB) when bars
  1-2 are played again after Stop or a loop going round than the first time, with or without
  controller lanes: its own running state (likely its LFO's phase), not the controllers.

## On hold

- Whether the new starters, chiptune sounds and the build-up & drop sound right.
- **Remake the website's First Flight score** once the instrument updates are done (held until
  then). The film is AI-generated (`scripts/guide-shots/trailer.webm` is a small
  copy; the full 1280x720 one is in the Higgsfield library). The score is
  `site/video/first-flight.fledgetone.json` (117.76 BPM; cuts on bars 3, 5 and 7). To redo it: open
  it in the studio, rework it, Export > Mixdown, WAV, Ring out; then put it on the film with the last
  frame held while the chord rings, as `site/video/first-flight.mp4` (H.264 + AAC, faststart):
  `ffmpeg -i film.mp4 -i song.wav -filter_complex "[0:v]tpad=stop_mode=clone:stop_duration=2.6,fade=t=out:st=16.4:d=1.2,format=yuv420p[v];[1:a]atrim=0:17.6,afade=t=out:st=16.2:d=1.4[a]" -map "[v]" -map "[a]" -c:v libx264 -crf 22 -c:a aac -b:a 192k -movflags +faststart -t 17.6 site/video/first-flight.mp4`.
  Every picture or clip of the film carries an "AI-generated" note; the music doesn't need one.
- **Courier**, the second scored film on the website (modern electronic; a tempo map, 123.87 then 116.36 at bar 3 and 125.22 at bar 5, puts its cuts exactly on bars 3, 5 and 7):
  `site/video/courier.fledgetone.json`, shown as `site/video/courier.mp4`. Its sound effects (17, made
  in the sound effects maker and placed with Add to song) are on the SFX, SFX 2 and Ambience tracks. The film is AI-generated
  (stylized game-style footage of an original drone courier, deliberately not based on any existing game); it's in the
  Higgsfield library. Re-export it the same way as First Flight if the synths change.
