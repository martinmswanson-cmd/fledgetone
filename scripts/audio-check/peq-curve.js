// The Pro EQ's and the master EQ's curves as they're heard (run with run.cjs):
//
//   APP_URL='http://localhost:5200/?studio' node scripts/audio-check/run.cjs scripts/audio-check/peq-curve.js
//
// Each check is against the curve the editor draws (peqDb in src/audio/peq.ts):
// - factory: the EQ's own filters (createLightPeq, the factory live playback, exports and freezes
//   all use) at 44.1 and 48 kHz: their impulse response in an OfflineAudioContext, whose spectrum
//   is their response.
// - export: a track's Pro EQ and the master EQ in exports (renderArrangement) at 44.1 and 48 kHz:
//   a noisy drum beat rendered with the EQ and without it, the response being the ratio of their
//   spectra (frames 3 s long, so even a 48 dB cut's slope is measured sharply). The master EQ sits
//   before the glue, set to Off here, and the beat is quiet, so the limiter leaves it alone. Also
//   a two-track mix with the master EQ, rendered in one piece and in parts.
// - live: the same song played live with the EQs on and again with them off, recorded after the
//   glue (where an export's graph ends), and what the EQs change, third-octave band by band,
//   against what they change in the export.
// The factory and export cases report the worst difference in dB from 30 Hz to 16 kHz where the
// curve is above -50 dB (below that the measurement is the noise of the arithmetic): pass under
// 0.5 dB. arg.live === false skips the live part.
const T = await import('/src/store/timelineTypes.ts');
const ex = await import('/src/audio/exportWav.ts');
const { peqDb, logFrequencies } = await import('/src/audio/peq.ts');
const { createLightPeq, peqActiveStages } = await import('/src/audio/effects/lightFx.ts');
const { DRUM_NOTES } = await import('/src/audio/instruments.ts');
const { useTimelineStore } = await import('/src/store/timelineStore.ts');
const { liveMix } = await import('/src/audio/engine.ts');

const LO = 30;
const HI = 16000;
const FLOOR = -50;
const cut = (type, freq, slope, q = Math.SQRT1_2) => ({ on: true, type, freq, gain: 0, q, ...(slope ? { slope } : {}) });
const CASES = {
  steep: [cut('lowcut', 90, 48), cut('highcut', 4000, 36, 2), { on: true, type: 'bell', freq: 600, gain: 5, q: 1.5 }],
  cuts24: [cut('lowcut', 150, 24), cut('highcut', 8000, 24)],
  tilt: [{ on: true, type: 'tilt', freq: 900, gain: 8, q: 1 }],
  tiltDown: [{ on: true, type: 'tilt', freq: 2500, gain: -10, q: 1 }, cut('lowcut', 40, 24)],
  old: T.defaultPeqBands().map((b, i) => ({ ...b, on: true, gain: i % 2 ? 6 : -4 })),
};

/** The worst gap between a measured response (dB at bin k) and the curve, over LO..HI where the curve is above FLOOR. */
function compare(measuredDb, bands, sr, n, usable = () => true) {
  let worst = 0, at = 0, points = 0;
  for (const f of logFrequencies(80, LO, HI)) {
    const k = Math.round((f * n) / sr);
    const hz = (k * sr) / n;
    const want = peqDb(bands, hz, sr);
    if (want < FLOOR || !usable(k)) continue;
    const d = Math.abs(measuredDb(k) - want);
    points++;
    if (d > worst) [worst, at] = [d, Math.round(hz)];
  }
  return { worstDb: r2(worst), atHz: at, points };
}

const out = { factory: {}, export: {}, pass: true };
const note = (r) => {
  if (r.worstDb >= 0.5 || r.points < 20) out.pass = false;
  return r;
};

// 1. The filters themselves: their impulse response (3 s, long past any of these filters' ring)
for (const sr of arg.live === "only" ? [] : [44100, 48000]) {
  const n = 131072;
  for (const [name, bands] of Object.entries(CASES)) {
    const native = new OfflineAudioContext(1, n, sr);
    const context = new Tone.OfflineContext(native);
    const peq = createLightPeq(peqActiveStages(bands), context);
    peq.set(bands, 0);
    const buf = native.createBuffer(1, n, sr);
    buf.getChannelData(0)[0] = 1;
    const src = native.createBufferSource();
    src.buffer = buf;
    Tone.connect(src, peq.input);
    Tone.connect(peq.output, native.destination);
    src.start(0);
    const y = (await native.startRendering()).getChannelData(0);
    const re = Float64Array.from(y);
    const im = new Float64Array(n);
    fft(re, im);
    out.factory[`${name}@${sr}`] = note({ filters: peq.count, ...compare((k) => db(re[k] * re[k] + im[k] * im[k]), bands, sr, n) });
    peq.dispose();
  }
}

// 2. In an export: a track's Pro EQ, and the master EQ
const beat = [];
const rows = Object.values(DRUM_NOTES);
for (let s = 0; s < 64; s++) {
  if (s % 4 === 0) beat.push({ note: DRUM_NOTES.kick, startOffset: s / 16, duration: '16n', velocity: 0.9 });
  if (s % 8 === 4) beat.push({ note: DRUM_NOTES.snare, startOffset: s / 16, duration: '16n', velocity: 0.85 });
  beat.push({ note: DRUM_NOTES.closedHat, startOffset: s / 16, duration: '32n', velocity: 0.6 });
  beat.push({ note: rows[s % rows.length], startOffset: s / 16 + 1 / 32, duration: '16n', velocity: 0.5 });
}
const BARS = 16;
const clips = Array.from({ length: BARS / 4 }, (_, i) => mkClip(`b${i}`, 'd', 1 + 4 * i, 4, beat));
const drums = (peq) => mkTrack('d', 'drums', { ...T.defaultTrackFx(), ...(peq ? { peq } : {}) }, { volume: -18 });
const quietMaster = (eq) => ({ ...T.defaultMasterSettings(), glue: 'off', ...(eq ? { eq } : {}) });
const song = { clips, bpm: 120, swing: 0, masterFx: T.DEFAULT_MASTER_FX, startBar: 1, endBar: 1 + BARS, ending: 'exact' };
const renderL = async (tracks, master, sr, more = {}) => (await ex.renderArrangement({ ...song, tracks, master, sampleRate: sr, ...more })).getChannelData(0).slice();
for (const sr of arg.live === "only" ? [] : [44100, 48000]) {
  const n = 131072;
  const ref = spectrum(await renderL([drums()], quietMaster(), sr, { bypassMaster: true }), n);
  const refMaster = spectrum(await renderL([drums()], quietMaster(), sr), n);
  const top = Math.max(...ref);
  const topMaster = Math.max(...refMaster);
  for (const name of ['steep', 'tilt', 'tiltDown']) {
    const bands = CASES[name];
    const track = spectrum(await renderL([drums({ on: true, bands })], quietMaster(), sr, { bypassMaster: true }), n);
    out.export[`track ${name}@${sr}`] = note(compare((k) => db(track[k]) - db(ref[k]), bands, sr, n, (k) => ref[k] > top * 1e-8));
    const master = spectrum(await renderL([drums()], quietMaster({ on: true, bands }), sr), n);
    out.export[`master ${name}@${sr}`] = note(compare((k) => db(master[k]) - db(refMaster[k]), bands, sr, n, (k) => refMaster[k] > topMaster * 1e-8));
  }
}
// The master EQ in a mix rendered in parts (two tracks, so there are parts) and in one piece
{
  const two = [drums(), { ...drums(), id: 'd2', name: 'd2', pan: 0.5 }];
  const clips2 = [...clips, ...clips.map((c) => ({ ...c, id: `${c.id}-2`, trackId: 'd2' }))];
  const master = quietMaster({ on: true, bands: CASES.steep });
  const one = await ex.renderArrangement({ ...song, endBar: 5, clips: clips2, tracks: two, master, sampleRate: 44100, threads: 1 });
  const parts = await ex.renderArrangement({ ...song, endBar: 5, clips: clips2, tracks: two, master, sampleRate: 44100, threads: 2 });
  let worst = 0;
  for (let c = 0; c < 2; c++) {
    const a = one.getChannelData(c), b = parts.getChannelData(c);
    for (let i = 0; i < Math.min(a.length, b.length); i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
  }
  out.export.partsVsOnePieceDb = worst === 0 ? 'same' : r1(20 * Math.log10(worst));
  if (worst > 1e-4) out.pass = false;
}
if (arg.live === false) return out;

// 3. Live against the export: what a track's Pro EQ (a tilt and a 24 dB high cut) and the master
// EQ (steep cuts and a bell) change, live and in the export
const { initAudio } = await import('/src/audio/engine.ts');
await initAudio();
const ctx = liveMix.bus.context;
const sr = ctx.sampleRate;
const LIVE_BARS = 4;
// A held chord on the Synth Designer's first patch: every band full of steady partials, played the
// same live and in the export (a drum kit's hits overlap differently, a supersaw's voices beat differently)
const liveClips = [mkClip('p', 'd', 1, LIVE_BARS, ['C2', 'F#2', 'B2', 'E3', 'A#3'].map((note) => ({ note, startOffset: 0, duration: '4m', velocity: 0.7 })))];
const pad = (peq) => mkTrack('d', 'synthDesigner', { ...T.defaultTrackFx(), peq }, { volume: -24 });
const trackEq = { on: true, bands: CASES.tilt.concat([cut('highcut', 6000, 24)]) };
const masterEq = { on: true, bands: CASES.steep };
const n = 65536;
const thirds = logFrequencies(28, 40, 14000);
const bandsDb = (spec) => thirds.map((f) => db(band(spec, sr, n, f / 2 ** (1 / 6), f * 2 ** (1 / 6))));
const exportOn = bandsDb(spectrum(await renderL([pad(trackEq)], quietMaster(masterEq), sr, { clips: liveClips, endBar: 1 + LIVE_BARS }), n));
const exportOff = bandsDb(spectrum(await renderL([pad({ ...trackEq, on: false })], quietMaster({ ...masterEq, on: false }), sr, { clips: liveClips, endBar: 1 + LIVE_BARS }), n));
const unhook = (await import('/src/store/timelineStore.ts')).connectTimelineToAudio();
const store = useTimelineStore.getState();
store.loadProject({ name: 'EQ check', bpm: 120, swing: 0, tempoPoints: [], tracks: [pad(trackEq)], clips: liveClips, markers: [], masterFx: T.DEFAULT_MASTER_FX, master: quietMaster(masterEq), loopRegion: { inBar: 1, outBar: 1 + LIVE_BARS, enabled: true } });
const { createWorkletNode, loadWorklet } = await import('/src/audio/worklets.ts');
const SRC = `class Rec extends AudioWorkletProcessor { constructor() { super(); this.on = true; this.port.onmessage = () => (this.on = false); } process(inputs) { const x = inputs[0][0]; if (x) this.port.postMessage(x.slice()); return this.on; } } registerProcessor('peq-check-rec', Rec);`;
await loadWorklet(ctx, 'peq-check-rec', SRC);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Two loops (16 s) of what comes out of the glue, as live playback has it now */
const record = async () => {
  const rec = createWorkletNode(ctx, 'peq-check-rec', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit' });
  const got = [];
  rec.port.onmessage = (e) => got.push(e.data);
  Tone.connect(liveMix.compressor, rec);
  await wait(16000);
  rec.port.postMessage('stop');
  Tone.disconnect(liveMix.compressor, rec);
  const all = new Float32Array(got.reduce((k, b) => k + b.length, 0));
  got.reduce((at, b) => (all.set(b, at), at + b.length), 0);
  return all;
};
await wait(2500);
await useTimelineStore.getState().play();
// A loop in first, so every hit of the loop has been heard once
await wait(8500);
const liveOnRaw = await record();
// The same with both EQs off (a moment for the switch to cross over)
useTimelineStore.getState().setMasterEq({ on: false });
useTimelineStore.getState().setTrackFx('d', 'peq', { on: false });
await wait(500);
const liveOff = bandsDb(spectrum(await record(), n));
useTimelineStore.getState().stop();
unhook();
const liveOn = bandsDb(spectrum(liveOnRaw, n));
const top = Math.max(...exportOff);
/** The worst gap between two lists of band levels, their overall difference taken out (the live master volume, a part of a loop) */
const gap = (a, b) => {
  const used = thirds.map((_, i) => i).filter((i) => exportOn[i] > top - 60);
  const offset = used.reduce((s, i) => s + (b[i] - a[i]), 0) / used.length;
  let worst = 0, at = 0;
  for (const i of used) {
    const d = Math.abs(b[i] - a[i] - offset);
    if (d > worst) [worst, at] = [d, Math.round(thirds[i])];
  }
  return { worstBandDb: r2(worst), atHz: at, offsetDb: r2(offset) };
};
// What the EQs change: live (on against off) and in the export
const changeLive = liveOn.map((v, i) => v - liveOff[i]);
const changeExport = exportOn.map((v, i) => v - exportOff[i]);
out.live = {
  sampleRate: sr,
  seconds: r1(liveOnRaw.length / sr),
  eqChangeLiveVsExport: gap(changeExport, changeLive),
  withEqLiveVsExport: gap(exportOn, liveOn),
  withoutEqLiveVsExport: gap(exportOff, liveOff),
};
// (arg.bands: every band's numbers too)
if (arg.bands) out.live.bands = thirds.map((f, i) => ({ hz: Math.round(f), exportOn: r1(exportOn[i]), exportOff: r1(exportOff[i]), liveOn: r1(liveOn[i]), liveOff: r1(liveOff[i]) }));
if (out.live.eqChangeLiveVsExport.worstBandDb >= 0.5 || liveOnRaw.length < sr * 10) out.pass = false;
return out;
