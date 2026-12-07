// A velocity sweep of recorded instruments, through the export path (each its own stem, master
// bypassed): for each key in arg.keys, notes across its range at arg.vels (soft, medium, loud),
// then arg.fine.length notes at many velocities (to check the loudnesses rise smoothly), then
// held notes (arg.hold seconds) to check their loops. Also fetches every file each instrument
// plays (and its release sounds) and reports any that's missing.
//
//   APP_URL=http://localhost:5200/?studio node scripts/audio-check/run.cjs scripts/audio-check/velocity-sweep.js \
//     '{"keys":["realArchtopGuitar","realNylonGuitar"],"step":5}'
//
// Per instrument: each note's peak and loudest 100 ms (dBFS), silent notes, each level's average
// over the notes the instruments share (arg.common: [lo, hi]), the fine sweep's levels, and the
// held notes' worst click (the largest jump in the signal's slope against its neighbourhood),
// from arg.clickFrom seconds into each held note (default 1: later, for notes that swell in).
// Levels are as played: the stem's peak ceiling is set out of reach (peakCeilingDbtp) and it's written
// as 32-bit float, else one loud note would turn the whole stem down and every level would read low.
localStorage.setItem('bosBeatbox.welcomeSeen', 'true');
const ex = await import('/src/audio/exportWav.ts');
const { barsToDuration, defaultTrackFx, DEFAULT_MASTER_FX } = await import('/src/store/timelineTypes.ts');
const { INSTRUMENTS } = await import('/src/audio/instrumentCatalog.ts');
const keys = arg.keys;
const vels = arg.vels || [0.3, 0.6, 0.9];
const fineVels = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];
const hold = arg.hold ?? 0;
const clickFrom = arg.clickFrom ?? 1;
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const nn = (m) => NAMES[m % 12] + (Math.floor(m / 12) - 1);
const bpm = 120, sr = 44100, beat = 0.5;
// Each note gets `gap` beats; it lasts `len` beats
const gap = arg.gap ?? 4, len = arg.len ?? 2;
// (r1, from lib.js, rounds to a tenth)

// Every file each instrument plays is there (an audio file, not the page a missing file falls back to)
const missing = [];
for (const key of keys) {
  const s = INSTRUMENTS[key].samples;
  const urls = [...Object.values(s.samples).map((f) => s.baseUrl + f), ...Object.values(s.releases?.samples ?? {}).map((f) => s.releases.baseUrl + f)];
  await Promise.all([...new Set(urls)].map(async (u) => {
    const r = await fetch('/' + u, { method: 'HEAD' });
    const type = r.headers.get('content-type') || '';
    if (!r.ok || !/audio|mpeg/.test(type)) missing.push(`${key}: ${u} (${r.status} ${type})`);
  }));
}

const tracks = [], clips = [], plan = {};
for (const key of keys) {
  const [lo, hi] = INSTRUMENTS[key].range;
  const step = arg.step || 5;
  const notes = [];
  for (let m = lo; m <= hi; m += step) notes.push(m);
  if (notes.at(-1) !== hi) notes.push(hi);
  const events = [];
  for (const m of notes) for (const v of vels) events.push({ kind: 'sweep', m, v });
  const fine = arg.fine || [lo + Math.round((hi - lo) * 0.25), lo + Math.round((hi - lo) * 0.5), lo + Math.round((hi - lo) * 0.75)];
  for (const m of fine) for (const v of fineVels) events.push({ kind: 'fine', m, v });
  const heldNotes = hold ? (arg.held || fine) : [];
  for (const m of heldNotes) events.push({ kind: 'hold', m, v: 0.7 });
  let at = 0;
  const clipNotes = events.map((e) => {
    const dur = e.kind === 'hold' ? hold / beat : len;
    const n = { note: nn(e.m), startOffset: at / 4, duration: barsToDuration(dur / 4), velocity: e.v };
    e.start = at * beat;
    e.end = (at + dur) * beat;
    at += e.kind === 'hold' ? dur + 6 : gap;
    return n;
  });
  // (a whole number of bars)
  const bars = Math.ceil(at / 4) + 1;
  plan[key] = { events, bars };
  tracks.push(mkTrack(key, key, defaultTrackFx()));
  clips.push(mkClip('c' + key, key, 1, bars, clipNotes));
}
const bars = Math.max(...Object.values(plan).map((p) => p.bars));
const stems = await ex.renderStems({ tracks, clips, bpm, swing: 0, masterFx: DEFAULT_MASTER_FX, startBar: 1, endBar: 1 + bars, ending: 'exact', sampleRate: sr, bypassMaster: true, peakCeilingDbtp: 30 }, 32);
const ctx = new OfflineAudioContext(1, 1, sr);
const out = { missing };
for (const { track, wav } of stems) {
  const buf = await ctx.decodeAudioData(await wav.arrayBuffer());
  const L = buf.getChannelData(0), R = buf.numberOfChannels > 1 ? buf.getChannelData(1) : L;
  const x = new Float32Array(L.length);
  for (let i = 0; i < x.length; i++) x[i] = 0.5 * (L[i] + R[i]);
  const { events } = plan[track.id];
  const measure = (e) => {
    const a = Math.round(e.start * sr), b = Math.min(x.length, Math.round((e.kind === 'hold' ? e.end : e.start + gap * beat) * sr));
    let pk = 0;
    for (let i = a; i < b; i++) pk = Math.max(pk, Math.abs(L[i]), Math.abs(R[i]));
    let best = 0;
    for (let j = a; j + 4410 < b; j += 441) { let s = 0; for (let k = 0; k < 4410; k++) s += x[j + k] * x[j + k]; best = Math.max(best, s / 4410); }
    // and over the note's first second
    let s1 = 0; for (let k = a; k < a + sr && k < b; k++) s1 += x[k] * x[k];
    return { peak: r1(20 * Math.log10(pk + 1e-9)), loud: r1(10 * Math.log10(best + 1e-12)), first: r1(10 * Math.log10(s1 / sr + 1e-12)) };
  };
  const res = { sweep: {}, fine: {}, hold: {}, silent: [] };
  for (const e of events) {
    const m = measure(e);
    if (m.peak < -60) res.silent.push(`${nn(e.m)}@${e.v}`);
    if (e.kind === 'sweep') (res.sweep[nn(e.m)] ??= {})[e.v] = [m.peak, m.loud];
    if (e.kind === 'fine') (res.fine[nn(e.m)] ??= []).push(m.loud);
    if (e.kind === 'hold') {
      // Clicks: the slope's jumps (second difference) every 5 ms, against the median over the held part
      const a = Math.round((e.start + clickFrom) * sr), b = Math.round((e.end - 0.2) * sr), h = 220;
      const frames = [];
      for (let j = a; j + h < b; j += h) { let mx = 0; for (let k = j; k < j + h; k++) mx = Math.max(mx, Math.abs(x[k + 1] - 2 * x[k] + x[k - 1])); frames.push(mx); }
      const sorted = [...frames].sort((p, q) => p - q);
      const med = sorted[Math.floor(sorted.length / 2)] + 1e-9;
      let worst = 0, at = 0;
      frames.forEach((f, i) => { if (f / med > worst) { worst = f / med; at = clickFrom + (i * h) / sr; } });
      // and how steady it holds: its level every half second from 1 s in
      const env = [];
      for (let t = e.start + 1; t + 0.5 < e.end; t += 0.5) { let s = 0; const p = Math.round(t * sr); for (let k = p; k < p + sr / 2; k++) s += x[k] * x[k]; env.push(r1(10 * Math.log10(s / (sr / 2) + 1e-12))); }
      res.hold[nn(e.m)] = { worstJump: r1(20 * Math.log10(worst)), at: r1(at), env };
    }
  }
  // Each velocity's average loudest 100 ms over the notes in arg.common
  const [clo, chi] = arg.common || [0, 127];
  res.average = {};
  for (const v of vels) {
    const ls = events.filter((e) => e.kind === 'sweep' && e.v === v && e.m >= clo && e.m <= chi).map((e) => measure(e).loud);
    const pk = events.filter((e) => e.kind === 'sweep' && e.v === v && e.m >= clo && e.m <= chi).map((e) => measure(e).peak);
    res.average[v] = { loud: r1(ls.reduce((p, q) => p + q, 0) / ls.length), peak: r1(pk.reduce((p, q) => p + q, 0) / pk.length), notes: ls.length };
  }
  out[track.id] = res;
}
return out;
