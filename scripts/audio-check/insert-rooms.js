// The Reverb insert's rooms and its pre-delay in time with the song, in exports and live (run with run.cjs):
//
//   APP_URL='http://localhost:5200/?studio' node scripts/audio-check/run.cjs scripts/audio-check/insert-rooms.js
//
// Measured, through the app's own export path:
// - levels: a piano phrase (KEY, default 'piano') and a drum break, all wet (Mix 100%), in each
//   room, against the chamber (dB, K-weighted as a loudness meter hears, while it plays), and each
//   room's brightness on the piano (the frequency under which half the wet sound's power lies);
// - tails: how long after the last note each room's sound takes to fall 60 dB below its loudest,
//   against what the export leaves for it (effectTails.ts insertTailSeconds);
// - pre-delay in time: a single drum hit through the plate (which answers at once), its room
//   coming in a 1/16 note after the hit at 120 and at 90 BPM (125 and 167 ms), and 20 ms with
//   it off; and through the church, whose own first gap (40 ms) waits out a 1/64 at 120 BPM
//   (31 ms) but not at 60 BPM (63 ms): what the synced slider shows (effectTails.ts reverbOnsetSeconds);
// - the same twice (sample for sample), and a freeze of each room against its export (and, for
//   scale, a freeze of the phrase with no reverb against its export).
// Live (arg.live !== false): the piano phrase through the hall played and recorded against the
// export (dB), and a held pad through the Reverb alone switched from the chamber to the church
// (and to the plate) half way through while it plays, and not switched, for comparison: the
// quietest and loudest 10 ms around the switch against the level before it (a dropout would show
// as a deep dip), and the largest step between two samples there against before it (a click).
const T = await import('/src/store/timelineTypes.ts');
const ex = await import('/src/audio/exportWav.ts');
const tails = await import('/src/audio/effectTails.ts');
const { loadSamples } = await import('/src/audio/samplers/samplerManager.ts');
const sr = 44100;
const KEY = arg.key ?? 'piano';
const ROOMS = T.INSERT_ROOM_STYLES;
await loadSamples(KEY).catch(() => {});

const reverb = (extra = {}) => ({ on: true, decay: 2.2, preDelay: 0, tone: 9000, mix: 1, ...extra });
const phrase = ['C4', 'E4', 'G4', 'C5', 'B4', 'G4', 'E4', 'D4', 'C4', 'G3', 'A3', 'C4', 'E4', 'D4', 'B3', 'G3'].map((note, i) => ({ note, startOffset: i / 8, duration: '8n', velocity: 0.55 + 0.03 * (i % 5) }));
const breakBeat = [];
for (let s = 0; s < 32; s++) {
  if (s % 16 === 0 || s % 16 === 10) breakBeat.push({ note: 'C1', startOffset: s / 16 });
  if (s % 8 === 4) breakBeat.push({ note: 'D1', startOffset: s / 16 });
  breakBeat.push({ note: 'F#1', startOffset: s / 16, velocity: 0.4 });
}
const song = (key, notes, rev, bpm = 120, bars = 2) => ({
  tracks: [mkTrack('t', key, { ...T.defaultTrackFx(), reverb: rev })],
  clips: [mkClip('c', 't', 1, bars, notes)],
  bpm,
  swing: 0,
  masterFx: T.DEFAULT_MASTER_FX,
  startBar: 1,
  endBar: 1 + bars,
  sampleRate: sr,
  bypassMaster: true,
});
const both = (a) => [a.getChannelData(0), a.getChannelData(1)];
const render = async (s, ending = 'ringOut') => both(await ex.renderArrangement({ ...s, ending, threads: 1 }));
/** K-weighted (as loudness meters hear: the lows under 100 Hz count less, the top a little more), at `rate`. */
const kWeighted = (x, rate = sr) => {
  const run = (v, [b0, b1, b2, a1, a2]) => {
    const y = new Float32Array(v.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < v.length; i++) {
      const o = b0 * v[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = v[i]; y2 = y1; y1 = o; y[i] = o;
    }
    return y;
  };
  let K = Math.tan((Math.PI * 1681.97) / rate);
  const Vh = 10 ** (3.99984 / 20), Vb = Vh ** 0.4996667741545416;
  let a0 = 1 + K / 0.7072 + K * K;
  const shelf = [(Vh + (Vb * K) / 0.7072 + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / 0.7072 + K * K) / a0, (2 * (K * K - 1)) / a0, (1 - K / 0.7072 + K * K) / a0];
  K = Math.tan((Math.PI * 38.135) / rate);
  a0 = 1 + K / 0.5003 + K * K;
  const high = [1 / a0, -2 / a0, 1 / a0, (2 * (K * K - 1)) / a0, (1 - K / 0.5003 + K * K) / a0];
  return run(run(x, shelf), high);
};
const rmsDb = (chs, a, b) => {
  let s = 0;
  for (const c of chs) for (let i = a; i < b; i++) s += c[i] * c[i];
  return 10 * Math.log10(s / (chs.length * (b - a)) + 1e-30);
};
/** The frequency under which half the power lies (Hz). */
const median = (x) => {
  const p = spectrum(x, 4096);
  const total = p.reduce((a, b) => a + b, 0);
  let acc = 0;
  for (let k = 0; k < p.length; k++) if ((acc += p[k]) >= total / 2) return Math.round((k * sr) / 4096);
  return sr / 2;
};
const out = { key: KEY, levels: {}, brightness: {}, tails: {}, again: {}, freeze: {} };

// Levels while it plays (the first 2 bars: 4 s at 120 BPM), against the chamber
const playing = Math.round(4 * sr);
for (const [name, key, notes] of [['piano', KEY, phrase], ['break', 'designedKit', breakBeat]]) {
  const level = {};
  for (const room of ROOMS) {
    const chs = await render(song(key, notes, reverb({ roomStyle: room })));
    level[room] = rmsDb(chs.map((c) => kWeighted(c.subarray(0, playing))), Math.round(0.2 * sr), playing);
    if (name === 'piano') out.brightness[room] = median(chs[0].subarray(0, playing));
    if (name === 'piano') {
      // The tail: from the last note's end until 60 dB under the loudest 10 ms
      const env = [];
      const step = Math.round(0.01 * sr);
      for (let i = 0; i + step <= chs[0].length; i += step) env.push(rmsDb(chs, i, i + step));
      const top = Math.max(...env);
      let last = env.length - 1;
      while (last > 0 && env[last] < top - 60) last--;
      const spare = chs[0].length / sr - 4;
      out.tails[room] = { to60dB: +((last + 1) * 0.01 - 4).toFixed(2), exportLeaves: +spare.toFixed(2), predicted: +tails.insertTailSeconds({ reverb: reverb({ roomStyle: room }) }, 120).toFixed(2) };
      const again = await render(song(key, notes, reverb({ roomStyle: room })));
      let worst = 0;
      for (let c = 0; c < 2; c++) for (let i = 0; i < chs[c].length; i++) worst = Math.max(worst, Math.abs(chs[c][i] - again[c][i]));
      out.again[room] = worst === 0 ? 'same' : +(20 * Math.log10(worst)).toFixed(1);
      const s = song(key, notes, reverb({ roomStyle: room }));
      const frozen = await ex.renderForFreeze({ ...s, ending: 'ringOut' }, s.tracks[0]);
      const n = Math.min(frozen.channels[0].length, chs[0].length);
      let diff = 0;
      for (let c = 0; c < 2; c++) for (let i = 0; i < n; i++) diff = Math.max(diff, Math.abs(frozen.channels[c][i] - chs[c][i]));
      out.freeze[room] = diff === 0 ? 'same' : +(20 * Math.log10(diff)).toFixed(1);
    }
  }
  out.levels[name] = Object.fromEntries(ROOMS.map((r) => [r, +(level[r] - level.chamber).toFixed(2)]));
}
{
  const s = song(KEY, phrase, { ...reverb(), on: false });
  const chs = await render(s);
  const frozen = await ex.renderForFreeze({ ...s, ending: 'ringOut' }, s.tracks[0]);
  let diff = 0;
  for (let c = 0; c < 2; c++) for (let i = 0; i < Math.min(chs[c].length, frozen.channels[c].length); i++) diff = Math.max(diff, Math.abs(frozen.channels[c][i] - chs[c][i]));
  out.freeze.noReverb = diff === 0 ? 'same' : +(20 * Math.log10(diff)).toFixed(1);
}

// The pre-delay in time: where a single hit's room comes in (the plate answers at once), against the hit with no reverb
const onset = (chs) => {
  let peak = 0;
  for (const c of chs) for (const v of c) peak = Math.max(peak, Math.abs(v));
  for (let i = 0; i < chs[0].length; i++) if (Math.abs(chs[0][i]) > peak * 0.01 || Math.abs(chs[1][i]) > peak * 0.01) return i;
  return -1;
};
out.preDelay = {};
for (const [bpm, preSync, roomStyle = 'plate'] of [[120, '1/16'], [90, '1/16'], [120, '1/64'], [120, undefined], [120, '1/64', 'church'], [60, '1/64', 'church']]) {
  const hit = [{ note: 'D1', startOffset: 0, duration: '32n' }];
  const dry = onset(await render(song('designedKit', hit, { ...reverb(), on: false }, bpm, 1), 'exact'));
  const wet = onset(await render(song('designedKit', hit, reverb({ roomStyle, preDelay: 20, ...(preSync ? { preSync } : {}) }), bpm, 1), 'exact'));
  out.preDelay[`${roomStyle}, ${preSync ?? 'off (20 ms)'} at ${bpm}`] = { ms: +(((wet - dry) / sr) * 1000).toFixed(1), expected: +(tails.reverbOnsetSeconds({ preDelay: 20, preSync, roomStyle }, bpm) * 1000).toFixed(1) };
}
// (The church's first reflection loud enough to count comes a little after the room starts: how
// much later it answers at 60 than at 120 BPM is what to read, the 1/64's 62.5 ms against its own 40)
{
  const [a, b] = [out.preDelay['church, 1/64 at 120'], out.preDelay['church, 1/64 at 60']];
  out.preDelay['church, 60 against 120 BPM'] = { ms: +(b.ms - a.ms).toFixed(1), expected: +(b.expected - a.expected).toFixed(1) };
}
if (arg.live === false) return out;

// Live
const { initAudio, liveMix } = await import('/src/audio/engine.ts');
await initAudio();
const store = await import('/src/store/timelineStore.ts');
const unhook = store.connectTimelineToAudio();
const { createWorkletNode, loadWorklet } = await import('/src/audio/worklets.ts');
const ctx = liveMix.bus.context;
const SRC = `class Rec extends AudioWorkletProcessor { constructor() { super(); this.on = true; this.port.onmessage = () => (this.on = false); } process(inputs) { const x = inputs[0]; if (x[0]) this.port.postMessage([x[0].slice(), (x[1] ?? x[0]).slice()]); return this.on; } } registerProcessor('insert-rooms-rec', Rec);`;
await loadWorklet(ctx, 'insert-rooms-rec', SRC);
const record = async (project, seconds, during) => {
  store.useTimelineStore.getState().loadProject({ name: 'Insert rooms check', swing: 0, tempoPoints: [], markers: [], masterFx: T.DEFAULT_MASTER_FX, master: T.defaultMasterSettings(), loopRegion: { inBar: 1, outBar: 9, enabled: false }, ...project });
  await new Promise((r) => setTimeout(r, 2500));
  const rec = createWorkletNode(ctx, 'insert-rooms-rec', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit' });
  const got = [];
  rec.port.onmessage = (e) => got.push(e.data);
  Tone.connect(liveMix.bus, rec);
  await store.useTimelineStore.getState().play();
  if (during) await during();
  await new Promise((r) => setTimeout(r, seconds * 1000));
  store.useTimelineStore.getState().stop();
  rec.port.postMessage('stop');
  Tone.disconnect(liveMix.bus, rec);
  const len = got.reduce((s, b) => s + b[0].length, 0);
  const chs = [new Float32Array(len), new Float32Array(len)];
  let at = 0;
  for (const [l, r] of got) {
    chs[0].set(l, at);
    chs[1].set(r, at);
    at += l.length;
  }
  return chs;
};
const firstSound = (chs) => {
  for (let i = 0; i < chs[0].length; i++) if (Math.abs(chs[0][i]) > 1e-3) return i;
  return 0;
};
const rate = ctx.sampleRate;
const liveHall = await record({ bpm: 120, tracks: [mkTrack('t', KEY, { ...T.defaultTrackFx(), reverb: reverb({ roomStyle: 'hall' }) })], clips: [mkClip('c', 't', 1, 2, phrase)] }, 5);
const s0 = firstSound(liveHall);
const exportHall = await render(song(KEY, phrase, reverb({ roomStyle: 'hall' })));
out.live = { rate, hallVsExport: +(rmsDb(liveHall, s0 + Math.round(0.2 * rate), s0 + Math.round(4 * rate)) - rmsDb(exportHall, firstSound(exportHall) + Math.round(0.2 * sr), firstSound(exportHall) + Math.round(4 * sr))).toFixed(2) };

// A held chord through the Reverb alone (Mix 100%), switched from the chamber to `to` 2 s after it
// starts (or not switched, for comparison: a pad's own level moves too)
const pad = ['C4', 'E4', 'G4'].map((note) => ({ note, startOffset: 0, duration: '2m' }));
const heldThrough = async (to) => {
  const held = await record({ bpm: 120, tracks: [mkTrack('p', 'wavetable', { ...T.defaultTrackFx(), reverb: reverb({ decay: 3 }) })], clips: [mkClip('c', 'p', 1, 2, pad)] }, 3.5, async () => {
    await new Promise((r) => setTimeout(r, 2000));
    if (to) store.useTimelineStore.getState().setTrackFx('p', 'reverb', { roomStyle: to }, true);
  });
  const p0 = firstSound(held);
  const w = Math.round(0.01 * rate);
  const env = [];
  for (let i = p0; i + w <= held[0].length; i += w) env.push(rmsDb(held, i, i + w));
  // The switch lands within half a second of the click (the new room is made a little at a time)
  const from = Math.round(1.8 / 0.01);
  const around = env.slice(from, from + 80);
  const before = env.slice(from - 50, from);
  const step = (a, b) => {
    let m = 0;
    for (const c of held) for (let i = Math.max(1, a); i < b; i++) m = Math.max(m, Math.abs(c[i] - c[i - 1]));
    return m;
  };
  return {
    levelBefore: +(before.reduce((a, b) => a + b, 0) / before.length).toFixed(1),
    quietestAround: +Math.min(...around).toFixed(1),
    loudestAround: +Math.max(...around).toFixed(1),
    biggestStepAround: +step(p0 + from * w, p0 + (from + 80) * w).toFixed(4),
    biggestStepBefore: +step(p0 + (from - 100) * w, p0 + from * w).toFixed(4),
  };
};
out.live.toChurch = await heldThrough('church');
out.live.toPlate = await heldThrough('plate');
out.live.noSwitch = await heldThrough(null);
unhook();
return out;
