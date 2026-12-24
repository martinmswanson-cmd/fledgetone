# Architecture

How Fledgetone is put together: the parts, how a change travels through them, and where to
start when you want to change something. For a one-line description of every file, see
[CODEMAP.md](CODEMAP.md). For how to use the app, see [GUIDE.md](../GUIDE.md).

## The shape of it

Fledgetone is a single-page app with no server: React for the screen, a zustand store for the
song, and Tone.js over the Web Audio API for the sound. Everything runs in the browser; songs
autosave to the browser and save to `.fledgetone.json` files.

```
            ┌──────────────────────────────────────────────────────────┐
            │  UI  (src/components, React)                             │
            │  reads the store with hooks, calls its actions           │
            └───────────────┬──────────────────────────────▲───────────┘
                            │ actions                      │ state
            ┌───────────────▼──────────────────────────────┴───────────┐
            │  Store  (src/store/timelineStore.ts, zustand)            │
            │  the song + view + transport state, every action, undo   │
            │  uses pure logic from src/store/*.ts                     │
            └───────┬───────────────────────────────┬──────────────────┘
                    │ subscribe                     │ subscribe
     ┌──────────────▼──────────────┐     ┌──────────▼───────────────────┐
     │ connectTimelineToAudio      │     │ connectAutosave              │
     │ keeps the live engine in    │     │ writes the song to the       │
     │ step with the song          │     │ browser after each change    │
     └──────────────┬──────────────┘     └──────────────────────────────┘
                    │
     ┌──────────────▼──────────────────────────────────────────────────┐
     │  Audio engine  (src/audio, Tone.js / Web Audio)                 │
     │  per track: instrument -> channel strip -> master chain -> out   │
     │  Transport events play the notes, audio clips and automation    │
     │  the export rebuilds the same graph offline                     │
     └─────────────────────────────────────────────────────────────────┘
```

Three rules hold the design together:

1. **The store is the single source of truth.** The UI never talks to the audio engine to change
   the song; it calls a store action, and the engine follows the store. (The exceptions are
   things that aren't the song: auditioning a sound, playing a MIDI keyboard live, meters.)
2. **Logic is pure where it can be.** Most files in `src/store` and many in `src/audio` are plain
   functions on plain data, with no React, store or Web Audio in them, so `npm test` runs them
   under Node. The store's actions call them and apply what they return.
3. **Live and export share their code.** Every instrument, strip, schedule and the master chain
   is built by a factory that works in whatever audio context is current. Live playback builds
   them once; an export builds them again in an `OfflineAudioContext`. That's why an export sounds
   like the app, and why a change to the sound must work in both.

## Core ideas and units

- **Positions are bars.** Everywhere in the app a song position is a 1-based number of bars
  (bar 1 is the start; 5.75 is three quarters into bar 5). A "bar" is always four quarter notes,
  whatever the time signature: the meter only changes how positions are counted and drawn
  (`src/audio/tempoMap.ts`). Note positions inside a clip are bars from the clip's start.
- **Ticks** are Tone's Transport units, 192 per quarter note. `transport.ts` converts.
- **Tempo** is a map: a starting BPM plus tempo changes (jumps or glides) and meter changes,
  in `tempoMap.ts`. `songTempo(state)` gives the map; seconds and bars convert through it.
- **The song length limit** is `TOTAL_BARS` (400).
- **Tracks** (`Track` in `timelineTypes.ts`) each have one instrument (`instrumentKey`), a mixer
  channel's settings (volume, pan, sends, inserts in `fx`), automation lanes, and options such as
  a folder, a bus output, freeze and Expressive playing. Two special kinds have no clips of their
  own: **buses** (tracks route into them) and **returns** (tracks send to them); see `buses.ts`.
- **Clips** (`Clip`) sit on one track. A note clip has `notes` (`NoteEvent`: note name, start,
  duration, velocity, optional per-note expression); an audio clip has `audio` (a sound file from
  the library, its offset, gain, fades, stretch and warp markers). Clips can also carry
  controller lanes and take folders.
- **Instruments** are listed in `src/audio/instrumentCatalog.ts`: name, category, range, kind
  (`synth`, `drums`, `sampled`, `custom`, `slicer`, `rack`, `multi`, `audio`, `plugin`, `bus`,
  `return`...), and for recorded ones where their samples come from. Every part of the app that
  lists or validates instruments reads this one table.

## The data

`timelineTypes.ts` defines the song's data. The store's state is that data plus things that
aren't saved (selection, zoom, the playhead, what's open). `currentProject()` in the store
gives the saveable part as a `ProjectSnapshot`; `project.ts` turns it into the file format
(`serializeProject`) and reads a file back, checking and repairing every field
(`parseProject`), so old files and hand-edited ones still open.

Sound files are not in the store. They live in the **sound library** (`soundLibrary.ts`): stored
in IndexedDB under a hash of their bytes, decoded once per sample rate, with waveform peaks
measured in idle time. Clips and instruments refer to them by id. A saved project file embeds
the sounds it uses; the browser autosave doesn't (they're already in IndexedDB). A file's sounds
are checked against their ids (`soundIds.ts`, by the id's own form) before anything keeps or
plays them: one under another id is kept under its own, and the song is pointed there
(`withSoundsMoved`). A stored copy is used only once its bytes have been checked against its id,
and its name and length show only then. A page with no crypto (not served over https) still makes
FNV ids, so the files it already keeps are found again, and checks SHA-256 ids with the SHA-256 in
`soundIds.ts`.

## What happens when...

### The page loads

`main.tsx` first picks the live audio context's buffering (`playbackMode.ts`), then mounts
`App`. The **Timeline** component wires the app together when it mounts:
`connectTimelineToAudio()` (the engine follows the store), `connectAutosave()` and
`installLiveInput()` (MIDI and the computer keyboard). `App.tsx` starts the performance monitor
and the error log. The app always opens on an empty timeline; if the last session had work,
`RestoreSessionBanner` offers it back (the previous autosave is set aside at startup by
`project.ts`). Browsers only allow sound after a click, so the audio context starts on the first
Play or Start Audio (`initAudio` in `engine.ts`). Even where the browser would allow sound
without one (Chrome trusts an installed or often-used page, and reopens its tabs after a restart),
`engine.ts` holds the live context suspended until `initAudio` is called, and suspends it again
on `pagehide`, so a page nobody is looking at never plays on its own. `main.tsx` also starts the
installed-app support (`startPwa` in `src/pwa/pwa.ts`), which registers the service worker in a
production build (see Builds).

`main.tsx` mounts one of two interfaces, each loaded only when it's used: the studio (`App.tsx`)
or, on a phone, Pocket (`src/pocket/PocketApp.tsx`; `pocketMode.ts` decides, `?pocket` and
`?studio` override). Pocket is only screens: it connects the same store to the engine and the
autosave as the studio's timeline does and edits the song through the store's own actions
(`setClipNotes`, `addTrack`, `createEmptyClip`...), so both edit one song in one format. Its grids'
logic is plain functions in `pocketGrid.ts`.

### Someone edits the song

Take dragging a clip. `ClipView` calls `checkpoint()` when the drag starts (one undo step per
gesture), then a store action such as `moveClips` with each move. The action computes the new
clips (often with a helper from `src/store`) and `set()`s them. Then, all from that one `set`:

- React components that read those clips re-render (components select only what they need, so
  the rest don't).
- `connectTimelineToAudio`'s subscription sees new clips. It works out what the engine should
  play now (`liveView` in `freeze.ts` swaps frozen tracks for their audio, `launcherClips` swaps
  in clip-launcher slots, `withControllerLanes` turns CC lanes into automation), and updates only
  what changed: `syncLiveTracks` (track strips and instruments, `liveTracks.ts`),
  `rescheduleClips` (the note events, `scheduler.ts`), the audio clips and automation schedules,
  the Transport's loop, tempo and swing, the master settings, ducking and intensity.
- `connectAutosave` writes the song to localStorage a moment later.

**Undo** keeps up to 100 snapshots of the song's data (`HistoryEntry` in `timelineStore.ts`: the
tracks, clips, markers, tempo and meter maps, and master settings). `undo()` puts the previous
one back with `set()`, and the same subscriptions bring the screen and the sound along. The view
(zoom, scroll, the playhead, what's open) and the loop aren't in it, except that undoing an
insert or delete of bars puts the loop and playhead back where they were. Plugins play on as they
are through an undo (their settings are read back onto the tracks), except for a step that turned a
built-in plugin's knobs (`checkpointPlugin`, via `store/pluginEdits.ts`: every built-in plugin's
window, Fledge Synth's panel included, and Pocket's Sound tool), whose undo and redo put that
plugin's settings back.

### Play is pressed

`play()` starts the audio context if needed and starts the live Transport at the playhead
(`startTransportAt` in `transport.ts`). From there the Transport drives everything on the audio
clock, ahead of time, so the main thread being busy doesn't make notes late:

- **Notes**: `createClipSchedule` (`scheduler.ts`) keeps one Transport event per tick that has
  notes. When it fires, it looks up that tick's note groups and hands each to its track's
  instrument, found by track id at that moment (so swapping an instrument needs no reschedule).
  Swing and the Human insert's drift are applied here.
- **Audio clips**: `createAudioClipSchedule` (`audioClipSchedule.ts`) starts each clip's sound at
  its tick, and handles starting, seeking or looping into the middle of one.
- **Automation**: `createAutomationSchedule` (`automationSchedule.ts`) writes each lane as
  parameter automation a short stretch ahead of the clock, through each parameter's
  `ParamWriter` (`effects/paramWriter.ts`), so a lane and a hand on the control never fight.
  Clips' controller lanes and step lanes (`store/ccLanes.ts`, `store/stepLanes.ts`) are turned
  into automation lanes of their tracks before the engine sees them (`withControllerLanes`, then
  `withStepLanes`, live in `connectTimelineToAudio` and in `renderTracks`), a step lane in place of
  the track's own lane within its clip. A plugin parameter's lane reaches the plugin as timed
  events read on a 16-sample grid a little ahead of the clock (`controlEvents.ts`, from the strip's
  control tick), so it lands in the same place live and in an export.
- **Controllers to plugins**: a clip's controller lane also reaches a plugin as MIDI, sent only
  where its value changes, and a controller keeps its value after its clip ends, for the rest of
  the song. So wherever playback starts (Play, a seek, a loop going round, a render of some bars, a
  game kit's loop, a track unmuted or a plugin loaded mid-song), each of the track's controllers is
  set to its value there in a playback of the whole song, the last one any of its clips sent, or
  as the fresh plugin has it if none has yet: a plugin sent a controller since it was made gets
  Reset All Controllers (CC 121) first, which every built-in instrument family takes to mean its own
  fresh controllers (preset by preset); any other plugin also gets the rests MIDI defines (mod
  wheel, breath, foot, pedals, expression) (`ccHold.ts`, applied by the clip schedule's `hold`).
  Stop sends each plugin Reset All Controllers (`wamPlugin.ts`), so nothing is left turned up. A
  plugin given its own settings back sounds as it did fresh, so whether a live read of its settings
  reached the track before an export makes no difference.
- **The playhead** is drawn by a `requestAnimationFrame` loop in the store that reads where the
  listener is now (`getAudiblePositionBar`, which allows for output latency) and sets
  `playheadPosition`.

Each instrument plays into its track's **channel strip** (`effects/trackStrip.ts`): inserts in a
fixed order, then pan, solo and mute, the fader, and sends. Strips play into the **master chain**
(`createMixChain` in `engine.ts`): master bus, compressor, the OTT and width inserts, the Level
(a plain gain), limiter and a soft ceiling, plus the shared reverb and delay returns.

A compressor looks ahead, so it holds back the sound through it by a few milliseconds. **Delay
compensation** lines every path up again: `delayCompensation.ts` works out, from the tracks, how
long to hold back each strip (after its inserts, on its way out, on each send) so that every path
reaches the master together, and the strips apply it with delay lines that glide to a new amount
too slowly to hear (`effects/delayLink.ts`, `delayGlide.ts`): crossfading to it mixed two copies a
few milliseconds apart, which made a held low note dip. The compressor's delay is measured once per sample rate
(`compressorLatency.ts`). Live and in exports alike; an export trims the delay off its start.

### Someone plays a MIDI keyboard or records

`liveInput.ts` takes Web MIDI messages (decoded by `midi.ts`) and computer-keyboard notes, and
plays them straight on the audio clock (not through the Transport) into the armed or selected
track's instrument. While recording, `recorder.ts` stamps each note with where in the song the
player heard the music when they played it (`latency.ts`), and the store turns the take into a
clip (`recording.ts`, with quantize; loop passes and punches become take folders, `takes.ts`).
Microphone recording is `micRecorder.ts`.

### The song is exported

`ExportDialog` calls a render in `exportWav.ts`. `renderArrangement` makes an
`OfflineAudioContext`, makes it Tone's current context, and builds the whole graph in it from
the same factories as live: the master chain, a strip and instrument per audible track, and the
note, audio clip and automation schedules on the offline Transport. Rather than scheduling the
whole song up front, it renders in steps (`suspend()`), scheduling a little ahead each time and
disposing finished notes, so long songs render in linear time. A mix through the master section
is split, where that sounds exactly the same, into parts rendered at once, each in an
`OfflineAudioContext` of its own, which Chromium runs on a core of its own: the parts' sound
before the master section is added up and the master section runs once over the sum
(`renderParts.ts` says which tracks must stay together). The parts load no AudioWorklet unless a
track's plugin does, since Chromium renders every offline context that has one on a single shared
thread; with the lush reverb (a worklet live) on, the parts send what they'd feed it and it
plays once, over their sum, in plain JavaScript (`effects/lushAfter.ts`; a render in one piece
goes this way too, as one part). Every part uses the same delay compensation, worked out
over the whole song. The master section after the compressor (the OTT, width, Level and limiter)
is in no render: it runs in plain JavaScript over the finished one (`effects/masterAfter.ts`),
because Chromium never frees an `OfflineAudioContext` an AudioWorklet was loaded into. The result
is scaled down if its true peak passes -1 dBTP (-1.5 for MP3 and Ogg, which encoding pushes up a
little), a ring-out cut where its tails have fallen under -70 dBFS (`ringOutTail.ts`; the render
runs as long as the reverb's impulse response, or 6 s at least), then encoded: WAV here (16/24/32-bit, markers as cue points), MP3 and
Ogg in `encoders.ts`, MP4 video in `videoExport.ts`. A render without the master section splits the same way (just the sum), and stems render
several at once, each in a context of its own. Stems, intro-plus-loop, seamless loops,
a loop region (from a run-in, so notes held into it are heard: `withRunIn`), the game kit (`gameKit.ts`), FMOD / Wwise packages and freezing a track are all variations on
the same render.

One thing to know when touching this: Tone's clock runs ahead of the offline render, so
JavaScript callbacks (a source's `onended`, say) can fire before their sound has been rendered.
Clean up per-note nodes when they're disposed, not when they report ending.

### The song is saved, opened or shared

- **Autosave**: every change, to localStorage (`writeAutosave` in `project.ts`).
- **Save / Save As / Open**: `projectFile.ts`, with the File System Access API where the browser
  has it (Save then rewrites the same file), and a download elsewhere. Files embed their sounds.
- **Share**: a link with the whole song (without sound files) packed and compressed after `#s=`
  (`shareLink.ts`; older `#song=` links still open); opening it is `SharedLinkOpener`.
- Anything that replaces the song (New, Open, a link, Restore) goes through `loadProject`, which
  tells `onProjectReplaced` listeners (for example, to forget which file Save writes to).

### An agent suggests a change

Optional, and nothing of it loads until the musician asks (docs/AGENT.md has the protocol, the
ops and the security model):

- **The helper** (`tools/cli/`, `fledgetone mcp`): an MCP server on stdio for the agent, and a
  WebSocket server on 127.0.0.1 that a studio pairs with by a code (pairing in
  `src/agent/protocol.ts`; the helper's end in `tools/cli/src/bridgeServer.ts`).
- **In the studio**: `AgentMount` (in the main bundle, tiny) loads `AgentStudio` as a chunk of its
  own when the Suggestions panel or "Let an agent connect…" opens (not precached; if it can't load,
  an error boundary closes the panel and shows a note with Reload, and the studio carries on). `bridgeClient.ts` wires a
  WebSocket to the protocol client (`bridgeProtocolClient.ts`) and the handlers (`handlers.ts`,
  with the reading ones in `studioReads.ts`). Suggestions live in `suggestionsStore.ts` (never
  saved): each is the ops applied to the song with an id base of its own (`ops.ts`), so what's
  heard is what's accepted.
- **Hearing it**: `auditionPlayer.ts` renders the same bars of the song now and as suggested
  (`listen.ts`, which the Mix check shares; from a run-in of up to 8 bars or 20 s when notes are
  held into the range or end just before it and are still ringing out (their release: about 2 s,
  or a recorded instrument's own), notes held from before that and still sounding at the range begun again
  at its start (keeping their own Human seed and feel: `heldFrom`), then trimmed:
  `preRollStart` and `restartHeldNotes` in `auditionMath.ts`; both versions from the earlier of
  their run-ins, on a whole tick, trimmed from the tick the render's Transport starts on
  (`sharedRunIn`, `runInFrames`), so they line up sample for sample, here and in the agent's
  before-and-after `compare`; what the master section did is counted from the range's start) and plays each looped after the master (the end of each crossfading
  15 ms into what leads into its start, `loopChannels`, so going round doesn't click), crossfading
  20 ms between them; a switch starts the other at the same bar (`auditionMath.ts`), so a tempo
  change still switches in step. Renders are kept by the suggestion's version. The store isn't
  touched.
- **Keeping suggestions true** (`songWatch.ts`): each suggestion records the song it was made
  from (`songGeneration`, its `songParts` and the swing and intensity, which undo doesn't keep).
  At most every 150 ms after a change, while connected, while the panel is open or while one
  waits, each is checked by fingerprints only: another song (it can never go in), out of date,
  or changed (made again, a new version, only when it's heard or accepted); an accepted one says
  undone when its undo step (named at Accept: `tagLastStep`, `stepPlace`) moves to the redo
  history, and accepted again when it comes back. Hearing makes it again first and notes the version heard; Accept
  takes it in one press only as heard, otherwise the first press offers "Accept without
  listening" and a separate second press (0.7 to 5 s later, never a double-click or Space) accepts.
- **Accept** (`accept.ts`): one undo step (a checkpoint, then one change of the tracks, clips,
  markers, tempo and master), only from a real click on a card that stayed where it was
  (`cardGuard.ts`). The suggestion is marked accepted first, so the agent never hears it out of
  date on the way. `revision.ts` counts changes of `songParts` for the agent's `changed` events.
- **Hearing a file, no studio open** (`fledgetone render` and `listen`, the helper's `render_file`
  and `listen {file}`): the helper starts a headless browser (`tools/cli/src/browserRender.ts`,
  playwright-core found at run time; launched as a server so its process can always be ended),
  serves it a page on 127.0.0.1 (`staticServer.ts`) and refuses its every request but that
  server's and the app's own site's recordings, which it keeps in `~/.cache/fledgetone`. The page
  loads `dist-runtime/fledgetone-render.js` (`src/runtime/render.ts`, built without the store),
  which renders with the Export dialog's own mixdown (`exportMix.ts`: render, loudness, target
  match) and stems (some bars of a song from a run-in too, so notes held into them are heard:
  `withRunIn` in `exportWav.ts`), or with `listen.ts` as the studio's listen does, and reports in the shape of
  `src/agent/listenReport.ts` (bar by bar; per track through `renderRangeStems`; before and after
  with the level of the difference in each bar). Files cross back a few megabytes at a time and are
  written by the helper's safe writes (`files.ts`).
- **The studio from the helper** (`studioServer.ts`): `fledgetone studio`, or `mcp --studio`, serves
  a built app on 127.0.0.1:47200 for Safari and Brave; with `--studio` its origin is let in.

## The instruments

`createInstrument(key, output, options)` in `instruments.ts` builds any instrument as a
`TrackInstrument`: `play(notes, time)` for scheduled notes, `noteOn` for held keys, and
`dispose`. By kind:

- **Synths** (`presets/`): Tone.js synths (`synths.ts`, `poly.ts`), or per-note plain Web Audio
  nodes (`native.ts`: the EDM basses and synths, chiptune, the FX instrument, the Synth Designer)
  that exist only while a note sounds.
- **Drum kits**: synthesized (`drums.ts`, `kitExtras.ts`) or recorded (`sampledKit.ts`), all on
  the same drum note map (`DRUM_NOTES`) so parts move between kits.
- **Recorded instruments** (`samplers/samplerManager.ts`): multi-sampled recordings downloaded
  once ever (kept in IndexedDB by `recordingStore.ts`, which can also download them all for
  offline use) and shared, with onset trimming, sustain looping, tuning fixes, tone shaping (including
  guitar amps), loudness layers and round-robin takes, and Expressive playing. Recordings are decoded at the rate they play at
  (an export at another rate than the live context's decodes the ones it needs again, at its own),
  and the brightest sets at twice that (`doubleRate`), since a buffer source re-pitches with linear
  interpolation; code that counts samples uses the buffer's own `sampleRate`.
- **Your sounds**: the Sampler, Slicer, Drum Rack and Multi Sampler play sounds from the library;
  Plugin tracks host Web Audio Modules (`wamHost.ts`, `presets/wamPlugin.ts`).

Each instrument also gets its level correction from the catalog (`gain`) and a high-note taper.

## Built-in plugins

The Plugins menu's effects and instruments are open-source plugins compiled to WebAssembly
(`scripts/plugins/`, see its README), one file per family in `public/fledgetone-plugins/`,
described by the generated `audio/plugins/pluginCatalog.ts`. On a track they're Web Audio Module
plugins with a `builtin:<family>/<name>` address: `wamHost.loadWam` hands those to
`plugins/builtinHost.ts`, which makes an AudioWorkletNode (`plugins/processor.ts`) that looks like
a WAM (parameters, timed MIDI and automation events, getState / setState), so plugin tracks,
effect chains, automation lanes, saving, freezing and exports need nothing new. A family's
WebAssembly is downloaded once (kept like the instruments' recordings, `recordingStore.ts`),
compiled once per page, and instantiated once per audio context; every plugin of the family in
that context lives in that one instance's memory. Exports render in steps (suspend, schedule,
resume): `syncBuiltinPlugins` waits for every plugin's processor to have the step's events
before the render resumes. Families marked GPL are only in builds with `VITE_GPL_PLUGINS=1` (the website, the dev server and `build:full`).

An effect plugin can make sound with nothing going in (a Shepard tone, a noise source, a filter
left oscillating), which would drone on through the song and while it's stopped. So the processor
follows its input (`followInput` in `plugins/processor.ts`): once the input has been silent for a
second, it watches the output a second at a time, and output that doesn't fade (by 1 dB a second)
for two seconds is faded out over half a second, while a reverb's or delay's tail, which fades,
is left alone. The next sound in opens it again in 5 ms. It's decided from the samples alone, so
live and exports agree. Instruments, and the reverbs made to hold a sound for ever
(`HOLDS_FOREVER` in `builtinHost.ts`), don't follow their input.

## Keeping it fast

Web Audio keeps processing every connected node, even silent ones, and Tone's `Signal`s are
`ConstantSourceNode`s that run all the time. So:

- An insert effect exists only while it's switched on; switching it off disconnects and disposes
  it (`trackStrip.ts`). The common inserts are lean re-implementations (`effects/lightFx.ts`)
  with no Signals.
- Per-note instruments make their nodes when a note starts and let them go when it ends;
  polyphonic Tone synths free idle voices (`poly.ts`).
- The audio thread's cost is mostly a fixed price per node, so fewer nodes is the whole game.
  Recorded instruments play each note as one buffer source and one gain made straight on the
  browser's own context (`samplerManager.ts`, `nativeNodes.ts`), skipping the extra nodes and
  graph walks Tone's wrapper adds; their expressive filters are shared by notes of similar
  brightness. The parametric EQ builds only the bands in use, a send joins the track only while
  it's turned up, and the meter and spectrum analysers join only while something on screen reads
  them (`trackStrip.ts`).
- A recorded note stops where its recording falls silent, a long release stops once it's below
  -70 dB, and at most three notes of one pitch (64 in all) ring per instrument: a further one fades
  the oldest in about 50 ms (`samplerManager.ts`), so fast repeats of a ringing note don't pile up.
- Auto-freeze (`store/autoFreeze.ts`): in a song with 6 or more instrument tracks, tracks left
  unchanged for a few seconds are rendered in the background while the song is stopped, kept in
  memory only (`provideMemorySound` in `soundLibrary.ts`, budgeted by the device's memory), and
  handed to the engine through the same live view as a manual freeze (`liveView` in `freeze.ts`).
  A changed fingerprint puts the track back live at once. On the 5-starter test song it cut the
  audio thread's load from about 73% to 33%.
- The scheduler keeps one Transport event per tick, not per note, and updates incrementally.
- React components subscribe to the smallest slice of state they need; things that move every
  frame (the playhead, meters) are drawn by small components of their own, on one shared frame
  loop at a rate each asks for (`frameTicker.ts`, `playheadReadout.ts`), moving with CSS
  transforms and never reading layout (`scrollLeft`, `clientWidth`) in a frame.
- The lag badge (`perfMonitor.ts`) also checks that the audio clock keeps up with the wall
  clock, which catches the audio thread overloading even when the page itself is smooth.

## Where to start for common changes

- **Add an instrument**: an entry in `INSTRUMENT_KEYS` and `INSTRUMENTS`
  (`instrumentCatalog.ts`). A synth needs a factory in `presets/` and a case in
  `createInstrument`; a recorded one needs a sample source and an entry in `src/credits.ts`
  (a test checks every recording is credited). Then `npm run guide-tables` updates the guide's
  instrument list.
- **Add a track insert effect**: its settings in `TrackFx` with defaults and parsing
  (`timelineTypes.ts`: `defaultTrackFx`, `normalizeTrackFx`), the effect (usually in
  `effects/lightFx.ts`), its place in the chain (`trackStrip.ts`), its panel (`InsertFx.tsx`),
  and, if it can be automated, its parameters in `automation.ts`.
- **Add an action** (something that changes the song): declare it in `TimelineState` and
  implement it in `useTimelineStore` (`timelineStore.ts`), calling `checkpoint()` first if it
  should be undoable. Put the logic in a pure helper in `src/store` with a test if it's more than
  a few lines.
- **Add a field to the song**: the type in `timelineTypes.ts`, saving and reading it in
  `project.ts` (old files without it must still open), and `historyEntry` / `restoreEntry` in
  the store if undo should cover it.
- **Add a menu item, button or palette entry**: menus are `MenuBar.tsx`; the search palette's
  entries are `paletteEntries.ts`; dialogs open through `uiStore.ts`.
- **Add a starter**: `starters.ts` (or a file beside it, as `startersWorld.ts`), built with the
  helpers in `starterKit.ts`, with its level in `startersLoudness.ts`.
- **A tool that changes the tempo**: write tempo points (`tempoPoints` in the store, `tempoMap.ts`)
  in one undo step, as Breathe (`breathe.ts`) and Speed up into the drop (`speedUp.ts` for the
  maths, `speedUpActions.ts` to apply it: it also cuts audio clips that follow the tempo on the
  beats and keeps markers locked to time at their times) do; playback, exports, the metronome and the grid follow
  the map with nothing more.

## Audio engine details

The hard-won rules of the engine. Each one is there because breaking it caused a real bug.

- Every Tone.js `Signal` is a `ConstantSourceNode` that Chrome processes all the time, even
  when nothing is connected to it. Idle nodes cost CPU, so effects are created only while
  they're switched on, polyphonic voices are disposed after a few seconds of silence, and the
  instrument menus' preview players are built on first use.
- The WAV export drives Tone's offline clock by hand (`exportWav.ts`): it renders a second at a
  time, and before each second runs the clock in 128-sample steps to a quarter of a second past
  it. So Tone's callbacks run ahead of the audio; anything that disposes nodes must wait until
  the render has passed them.
- Settings that automation can drive (pan, sends, Filter cutoff / resonance, EQ bands, a Volume
  lane's gain) are written only through a `ParamWriter` (`effects/paramWriter.ts`), by the track
  strip and the automation scheduler alike. It never cancels a stretch that has started:
  `cancelScheduledValues()` inside a running ramp snaps the param back to where it was before,
  which clicks. So lanes are written in stretches of at most 50 ms, which bounds how late a seek
  or an edit is heard. Stretches are jumps and linear ramps, never `setValueCurveAtTime()`:
  Chrome only checks an event against the clock when it renders that param, and a strip nothing
  sounds into isn't rendered, so curves written meanwhile are moved when a note wakes it, end up
  overlapping, and crash the page. A `ParamWriter` never throws (it runs inside Tone's clock and
  store actions).
- Live, Tone runs on standardized-audio-context, which on every `connect()` and `disconnect()`
  walks every path downstream of the connection looking for loops (it stops only at a
  DelayNode). Each note connects fresh nodes, so the walk's length is paid per note: every live
  track strip starts with a zero-delay DelayNode that ends it there. Diamonds (a split that joins
  again) double the paths after them, so keep them behind that barrier.
- A connection made or broken on the main thread takes effect whenever the audio thread next
  renders, so re-patching a playing graph link by link opens gaps (or doubles the sound) for
  as long as the main thread takes in between. Live, each link of a strip's insert chain goes
  through a gain of its own, and switching an insert crossfades the old links into the new ones
  on the audio clock, then takes the old ones apart (`rewire` in `trackStrip.ts`).
  `cancelAndHoldAtTime()` holds nothing when no ramp is under way, so a fade that follows it
  needs a `setValueAtTime()` first, or it ramps from the param's last event.
- A param that is sounding never jumps: setting `.value` or `setValueAtTime()` clicks, and
  `cancelScheduledValues()` throws away a ramp under way (the param snaps back first). A control
  the user moves goes through `smoothSet` (`effects/smoothParam.ts`): hold where it is, then glide
  there with `setTargetAtTime()`. Automation lanes go through `ParamWriter` (`paramWriter.ts`).
- Transport positions are written in ticks (`` `${ticks}i` ``). Tone converts those through seconds,
  so `toneFixes.ts` makes results within float noise of a whole tick whole again; otherwise about
  one tick in ten was filed a tick early (skipped when playback started on it or a loop came back
  to it).
- Swing is applied by the clip schedule, not Tone's Transport, which bends every position inside
  an 8th; keep the Transport's own swing at 0. `swungNotes` in `transport.ts` picks the notes it
  delays per clip (off-beat 16ths on the clip's own 16th grid, or the song's if more of its notes
  sit there, as after a cut off the grid; an 8th holding a 1/32 or triplet run stays straight)
  and `swingDelay` says by how much.
- Project files are versioned (`PROJECT_VERSION` in `project.ts`). New optional fields don't
  need a version bump; older builds ignore fields they don't know.
- Live input and recording work in *heard* time (`heardTime` in `latency.ts`): the clock says
  what the graph renders now, the listener hears it an output latency later (30-40 ms in Chrome,
  from `getOutputTimestamp()` on the native context behind standardized-audio-context's). A note
  played against the music is placed at the Transport position heard when the key went down, and
  a take ends where the listener was when they stopped. Held keys use each instrument's `noteOn`
  (a Tone synth's `triggerAttack`, or for the native-node synths a long note let go early with
  `VoiceSet.release`); an instrument without one plays held keys as short sequenced notes.
- An export renders the same samples every time (`scripts/audio-check/repeat.cjs` checks it).
  Randomness is seeded from the song (`seededNoise.ts`, `noteSeed` in `human.ts`), never from
  `Math.random` or the time. Two things in the browser varied too, and the export's offline
  contexts work around them: Chromium adds up the connections into an input in an order that
  changes from one render to the next, so with three or more the sum differed in its last bit
  (`exactSums.ts` gives each node at most two, through pass-through links); and it reports a
  source's end whenever the main thread gets to it, so the nodes a note let go of went at
  different moments, and the filters after them rang out for different lengths
  (`endedOnTime.ts` runs ended handlers at the render's suspends instead); and once nothing plays
  into a delay or a filter, it switches the node off when its tail is over, again whenever the main
  thread gets to it, stopping the oscillator that sweeps it (a chorus) for a different time in
  each render (`keepOn.ts` keeps such a node on in an export). A render is split into
  parts the same way whether or not they run side by side.

## Builds

- `npm run dev`: Vite dev server.
- `npm run build`: type check and production build into `dist/`.
- `npm run build:single`: `dist-single/index.html`, the whole app inlined into one HTML file
  (`scripts/build-single.mjs`), to run from a file. It isn't published; the real instruments'
  recordings and the plugins aren't inlined, so it downloads them from their fallback address on
  twobirdsworkshop.com.
- `npm run build:full`: the one-file build with the GPL plugins, in `dist-full/`.
- `npm run build:runtime`: `dist-runtime/bos-player.js`, the player that games use to play a
  saved project (`src/runtime/player.ts`), and `dist-runtime/fledgetone-render.js`, the command
  line's renderer (`src/runtime/render.ts`, `vite.render.config.ts`).

fledgetone.com is made by Netlify from `master` on every push (`netlify.toml`: `npm run
build:site`): the home page (`site/`, plain HTML and CSS) at `/`, the guide's pages at `/guide/`,
the Learn lessons (`learn/`, `scripts/learn-site.mjs`) at `/learn/` and the licences at `/licenses/`, and the production build of the app at `/app/`
(`scripts/build-site.mjs`; built with `VITE_GPL_PLUGINS=1`, so the GPL plugins are in it), with
`public/fledgetone-samples/` and `public/fledgetone-plugins/` served next to the app. The app
uses relative addresses throughout, so it runs under any folder; `site/sw.js` retires the worker
installed while the app lived at the root.
twobirdsworkshop.com's old addresses for the app redirect there, and it still serves those two
folders as the app's fallback download addresses (`SITE_SAMPLES` in `instrumentCatalog.ts`,
`pluginSources.ts`).

The production build is an installable web app: `public/manifest.webmanifest`
and its icons, and `dist/sw.js`, written by the `serviceWorker` plugin in `vite.config.ts` from
`src/pwa/sw.js` with the build's file list. The worker keeps the page, the hashed scripts and
styles and the fonts, and leaves recordings and plugins to `recordingStore.ts` (IndexedDB, keyed
by address and set fingerprint, downloaded with `?v=<fingerprint>`). A new worker waits until the
person clicks Reload (`src/pwa/pwa.ts`, `UpdateNotice.tsx`). Only production builds register it;
the dev server removes any it finds. The one-file build has neither manifest nor worker
(`build-single.mjs` marks it with `<meta name="fledgetone-build" content="single">`).
`public/_headers` sets Netlify's cache rules (moved under `/app/` by `scripts/site-headers.mjs`): no-cache for `sw.js`, the manifest and
`version.json`, a year (immutable) for `assets/` and the versioned recordings and plugins.
