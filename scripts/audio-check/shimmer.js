// The Lush room's shimmer, in exports and live (run with run.cjs):
//
//   APP_URL='http://localhost:5200/?studio' node scripts/audio-check/run.cjs scripts/audio-check/shimmer.js
//
// Two short pluck notes (A4, then E5) sent all the way to the master reverb in the Lush room, its
// decay 5 s, rendered and played live (the bus before the master recorded) with the shimmer at 0
// and at arg.shimmer (default 0.6). Measured over 1.5 s to 4 s, when only the tail is left: its
// level, and its level an octave above the notes (820 to 1400 Hz) against the notes' own (400 to
// 700 Hz). Live should give the export's numbers. Live plays the shimmer first, in a fresh room: a
// room that has played goes on from where it was (its slow drift, and the shimmer's grains when it
// hasn't come to rest), so a second take differs from a fresh render by a dB or so, more with the
// shimmer (the octave measure most of all), as it always has without it.
const T = await import('/src/store/timelineTypes.ts');
const ex = await import('/src/audio/exportWav.ts');
const { useTimelineStore } = await import('/src/store/timelineStore.ts');
const { liveMix, initAudio } = await import('/src/audio/engine.ts');
const sr = 44100;
const bpm = 120;
const amount = arg.shimmer ?? 0.6;
const masterFx = (shimmer) => ({ ...T.DEFAULT_MASTER_FX, reverbDecay: 5, roomStyle: 'lush', ...(shimmer ? { shimmer } : {}) });
const track = mkTrack('p', 'pluck', T.defaultTrackFx(), { volume: -6, reverbSend: 1 });
const clips = [mkClip('c', 'p', 1, 3, [{ note: 'A4', startOffset: 0, duration: '8n' }, { note: 'E5', startOffset: 0.25, duration: '8n' }])];
const song = (shimmer) => ({ tracks: [track], clips, bpm, swing: 0, masterFx: masterFx(shimmer), startBar: 1, endBar: 4, ending: 'exact', sampleRate: sr, bypassMaster: true, threads: 1 });
/** Level (dB) of the band lo..hi Hz from a spectrum of 8192-sample windows */
const measure = (x, rate) => {
  let start = 0;
  while (start < x.length && Math.abs(x[start]) < 1e-3) start++;
  const tail = x.subarray(start + Math.round(1.5 * rate), start + Math.round(4 * rate));
  const n = 8192;
  const acc = new Float64Array(n / 2);
  let windows = 0;
  for (let i = 0; i + n <= tail.length; i += n / 2) {
    const s = spectrum(tail.subarray(i, i + n), n);
    for (let k = 0; k < n / 2; k++) acc[k] += s[k];
    windows++;
  }
  const bandDb = (lo, hi) => {
    let e = 0;
    for (let k = Math.round((lo * n) / rate); k <= Math.round((hi * n) / rate); k++) e += acc[k] / windows;
    return 10 * Math.log10(e + 1e-30);
  };
  let p = 0;
  for (const v of tail) p += v * v;
  return { tailDb: r1(10 * Math.log10(p / tail.length + 1e-30)), octaveOverNotes: r1(bandDb(820, 1400) - bandDb(400, 700)) };
};
const exported = async (shimmer) => measure((await ex.renderArrangement(song(shimmer))).getChannelData(0), sr);
const out = { shimmer: amount, export: { off: await exported(0), on: await exported(amount) } };
out.export.lift = r1(out.export.on.octaveOverNotes - out.export.off.octaveOverNotes);
const again = await ex.renderArrangement(song(amount));
const first = await ex.renderArrangement(song(amount));
let worst = 0;
for (let i = 0; i < again.length; i++) worst = Math.max(worst, Math.abs(again.getChannelData(0)[i] - first.getChannelData(0)[i]));
out.export.again = worst === 0 ? 'same' : r1(20 * Math.log10(worst));
if (arg.live === false) return out;

await initAudio();
const unhook = (await import('/src/store/timelineStore.ts')).connectTimelineToAudio();
const { createWorkletNode, loadWorklet } = await import('/src/audio/worklets.ts');
const ctx = liveMix.bus.context;
const SRC = `class Rec extends AudioWorkletProcessor { constructor() { super(); this.on = true; this.port.onmessage = () => (this.on = false); } process(inputs) { const x = inputs[0][0]; if (x) this.port.postMessage(x.slice()); return this.on; } } registerProcessor('shimmer-check-rec', Rec);`;
await loadWorklet(ctx, 'shimmer-check-rec', SRC);
const playLive = async (shimmer) => {
  useTimelineStore.getState().loadProject({ name: 'Shimmer check', bpm, swing: 0, tempoPoints: [], tracks: [track], clips, markers: [], masterFx: masterFx(shimmer), master: T.defaultMasterSettings(), loopRegion: { inBar: 1, outBar: 4, enabled: false } });
  const rec = createWorkletNode(ctx, 'shimmer-check-rec', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit' });
  const blocks = [];
  rec.port.onmessage = (e) => blocks.push(e.data);
  Tone.connect(liveMix.bus, rec);
  // (The Lush room is loaded the first time it's wanted)
  await new Promise((r) => setTimeout(r, 2500));
  await useTimelineStore.getState().play();
  await new Promise((r) => setTimeout(r, 6500));
  useTimelineStore.getState().stop();
  rec.port.postMessage('stop');
  Tone.disconnect(liveMix.bus, rec);
  const all = new Float32Array(blocks.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of blocks) {
    all.set(b, at);
    at += b.length;
  }
  await new Promise((r) => setTimeout(r, 6000));
  return measure(all, ctx.sampleRate);
};
out.live = { on: await playLive(amount), off: await playLive(0) };
out.live.lift = r1(out.live.on.octaveOverNotes - out.live.off.octaveOverNotes);
const gap = (a, b) => ({ tailDb: r1(a.tailDb - b.tailDb), octaveOverNotes: r1(a.octaveOverNotes - b.octaveOverNotes) });
out.liveMinusExport = { on: gap(out.live.on, out.export.on), off: gap(out.live.off, out.export.off) };
unhook();
return out;
