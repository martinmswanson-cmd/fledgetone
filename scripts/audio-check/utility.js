// The Utility insert (src/audio/effects/utility.ts), in exports and live (run with run.cjs):
//
//   APP_URL='http://localhost:5200/?studio' node scripts/audio-check/run.cjs scripts/audio-check/utility.js
//
// A held chord on the Glide Pad (wide, and still: no chorus wobble), its track's Utility at a
// width of 1.6 with the right side's polarity flipped and a -3 dB trim. Measured, the master
// section left out:
// - neutral: the Utility switched on at its defaults against it off (it must be the same sound);
// - matrix: the export with the Utility against the export without it put through the Utility's
//   own matrix in plain JavaScript (the strip after it is linear, so they must agree to rounding);
// - stats: level per side, how alike the sides are (correlation) and side against middle, for the
//   export without and with the Utility and for live playback without and with it, over the same
//   2.5 s of the held chord. Live and export should give the same numbers, to a fraction of a dB;
// - kits: a beat on Drums and the Designed Kit with the right side flipped, against the matrix
//   (the Utility comes after the kits' fold to mono, so it must agree to rounding, at full level).
// arg.live === false skips the live part; arg.settings overrides the Utility's settings, arg.kits the kits.
const T = await import('/src/store/timelineTypes.ts');
const ex = await import('/src/audio/exportWav.ts');
const { utilityMatrix } = await import('/src/audio/effects/utility.ts');
const { useTimelineStore } = await import('/src/store/timelineStore.ts');
const { liveMix, initAudio } = await import('/src/audio/engine.ts');
const sr = 44100;
const bpm = 120;
const settings = { ...T.DEFAULT_UTILITY, on: true, gain: -3, width: 1.6, flipR: true, ...(arg.settings ?? {}) };
const pad = (utility) => mkTrack('pad', 'glidePad', { ...T.defaultTrackFx(), ...(utility ? { utility } : {}) }, { volume: -6 });
const chord = ['C4', 'E4', 'G4', 'C5'].map((note) => ({ note, startOffset: 0, duration: '1m', velocity: 0.8 }));
const clips = [mkClip('c', 'pad', 1, 2, chord)];
const base = { clips, bpm, swing: 0, masterFx: T.DEFAULT_MASTER_FX, startBar: 1, endBar: 3, ending: 'exact', sampleRate: sr, bypassMaster: true, threads: 1 };
const render = async (tracks) => {
  const buf = await ex.renderArrangement({ ...base, tracks });
  return [buf.getChannelData(0).slice(), buf.getChannelData(1).slice()];
};
const worstDiff = (a, b) => {
  let w = 0;
  for (let ch = 0; ch < 2; ch++) for (let i = 0; i < Math.min(a[ch].length, b[ch].length); i++) w = Math.max(w, Math.abs(a[ch][i] - b[ch][i]));
  return w === 0 ? 'same' : +(20 * Math.log10(w)).toFixed(1);
};
/** The first sample over -50 dBFS */
const onset = ([l, r]) => {
  for (let i = 0; i < l.length; i++) if (Math.abs(l[i]) + Math.abs(r[i]) > 0.003) return i;
  return 0;
};
/** The stereo stats over 0.5 s to 3 s after the chord starts */
const stats = (lr, rate) => {
  const from = onset(lr) + Math.round(0.5 * rate);
  const to = from + Math.round(2.5 * rate);
  return stereoStats(lr[0].subarray(from, to), lr[1].subarray(from, to));
};

const off = await render([pad(null)]);
const on = await render([pad(settings)]);
const m = utilityMatrix(settings);
const byMatrix = [off[0].map((l, i) => m.ll * l + m.rl * off[1][i]), off[0].map((l, i) => m.lr * l + m.rr * off[1][i])];
const out = { settings };
out.neutral = worstDiff(off, await render([pad({ ...T.DEFAULT_UTILITY, on: true })]));
out.matrix = worstDiff(on, byMatrix);
out.again = worstDiff(on, await render([pad(settings)]));
out.export = { off: stats(off, sr), on: stats(on, sr) };
// The drum kits: the strip folds them to mono (Drums), or under 1 kHz (the Designed Kit), and the
// Utility comes after that fold, so the right side flipped is the kit with its right side upside
// down (the matrix, as above), never a kit that cancels itself
const beat = ['C2', 'D2', 'F#2', 'C2', 'D2', 'F#2', 'A#2', 'C#3'].map((note, i) => ({ note, startOffset: i * 0.25, duration: '8n', velocity: 0.9 }));
const levelDb = (x) => r2(10 * Math.log10(x.reduce((a, v) => a + v * v, 0) / x.length + 1e-30));
out.kits = {};
for (const key of arg.kits ?? ['drums', 'designedKit']) {
  const kit = async (utility) => {
    const buf = await ex.renderArrangement({ ...base, clips: [mkClip('k', 'kit', 1, 2, beat)], tracks: [mkTrack('kit', key, { ...T.defaultTrackFx(), ...(utility ? { utility } : {}) }, { volume: -6 })] });
    return [buf.getChannelData(0).slice(), buf.getChannelData(1).slice()];
  };
  const flip = { ...T.DEFAULT_UTILITY, on: true, flipR: true };
  const plain = await kit(null);
  const flipped = await kit(flip);
  const k = utilityMatrix(flip);
  out.kits[key] = {
    off: { L: levelDb(plain[0]), R: levelDb(plain[1]) },
    flipR: { L: levelDb(flipped[0]), R: levelDb(flipped[1]) },
    matrix: worstDiff(flipped, [plain[0].map((l, i) => k.ll * l + k.rl * plain[1][i]), plain[0].map((l, i) => k.lr * l + k.rr * plain[1][i])]),
  };
}
if (arg.live === false) return out;

// Live: the song in the store, played, the bus before the master recorded (both sides)
await initAudio();
const unhook = (await import('/src/store/timelineStore.ts')).connectTimelineToAudio();
const { createWorkletNode, loadWorklet } = await import('/src/audio/worklets.ts');
const ctx = liveMix.bus.context;
const SRC = `class Rec extends AudioWorkletProcessor { constructor() { super(); this.on = true; this.port.onmessage = () => (this.on = false); } process(inputs) { const x = inputs[0]; if (x && x[0]) this.port.postMessage([x[0].slice(), (x[1] || x[0]).slice()]); return this.on; } } registerProcessor('utility-check-rec', Rec);`;
await loadWorklet(ctx, 'utility-check-rec', SRC);
const playLive = async (utility) => {
  useTimelineStore.getState().loadProject({ name: 'Utility check', bpm, swing: 0, tempoPoints: [], tracks: [pad(utility)], clips, markers: [], masterFx: T.DEFAULT_MASTER_FX, master: T.defaultMasterSettings(), loopRegion: { inBar: 1, outBar: 3, enabled: false } });
  const rec = createWorkletNode(ctx, 'utility-check-rec', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit' });
  const blocks = [];
  rec.port.onmessage = (e) => blocks.push(e.data);
  Tone.connect(liveMix.bus, rec);
  await new Promise((r) => setTimeout(r, 2500));
  await useTimelineStore.getState().play();
  await new Promise((r) => setTimeout(r, 5000));
  useTimelineStore.getState().stop();
  rec.port.postMessage('stop');
  Tone.disconnect(liveMix.bus, rec);
  const n = blocks.reduce((s, b) => s + b[0].length, 0);
  const lr = [new Float32Array(n), new Float32Array(n)];
  let at = 0;
  for (const b of blocks) {
    lr[0].set(b[0], at);
    lr[1].set(b[1], at);
    at += b[0].length;
  }
  await new Promise((r) => setTimeout(r, 1500));
  return stats(lr, ctx.sampleRate);
};
out.live = { off: await playLive(null), on: await playLive(settings) };
unhook();
const gap = (a, b) => ({ rmsL: r2(a.rmsL - b.rmsL), rmsR: r2(a.rmsR - b.rmsR), corr: r2(a.corr - b.corr), sideToMid: r2(a.sideToMid - b.sideToMid) });
out.liveMinusExport = { off: gap(out.live.off, out.export.off), on: gap(out.live.on, out.export.on) };
return out;
