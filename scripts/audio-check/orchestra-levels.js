// Orchestrate's balance: each section it adds (horn, tuba or trombone, flute, clarinet, bassoon)
// against the string part it doubles, every part rendered alone through the export path with the
// track level and velocities Orchestrate gives it, measured in LUFS (K-weighted, as ears hear).
//
//   npm run dev -- --port 5200
//   node scripts/audio-check/run.cjs scripts/audio-check/orchestra-levels.js
//
// `ok` is false when an added section is more than 8 dB under its string part (unheard) or 2 dB
// over it on average, or more than 13 dB under or 6 dB over on any one sketch. One sketch can sit
// about 5 dB either side of the mean: the recordings' loudness changes across their range (the
// horn's and clarinet's low notes are much quieter than their high ones, the double basses' low
// notes louder), and Orchestrate sets one track level per section. arg.flat renders every part at
// 0 dB (to measure the recordings themselves, as orchestrate.ts QUIETER was), arg.vel plays every
// note at that velocity, arg.sketches / arg.ensembles pick what's rendered.
const T = await import('/src/store/timelineTypes.ts');
const ex = await import('/src/audio/exportWav.ts');
const O = await import('/src/store/orchestrate.ts');
const L = await import('/src/audio/loudness.ts');
const { loadSamples } = await import('/src/audio/samplers/samplerManager.ts');
let k = 0;
const n = (note, startOffset, duration = '4n', velocity = 0.6) => ({ id: 'p' + k++, note, startOffset, duration, velocity });
const tune = (ps, step = 0.25, d = '4n') => ps.map((p, i) => n(p, i * step, d, 0.72));
const chords = (cs, d, v) => cs.flatMap((c, b) => c.map((p) => n(p, b, d, v)));
const sketches = {
  // left-hand triads under a right-hand tune
  triadsTune: [
    ...chords([['C3', 'E3', 'G3'], ['A2', 'E3', 'A3'], ['F2', 'C3', 'A3'], ['G2', 'B2', 'D3']], '1m', 0.5),
    ...[['E4', 0], ['G4', 0.25], ['C5', 0.5], ['B4', 0.75], ['A4', 1], ['C5', 1.25], ['E5', 1.5], ['D5', 1.75], ['C5', 2, '2n'], ['G5', 3, '2n'], ['F5', 3.5], ['D5', 3.75]].map(([p, at, d]) => n(p, at, d ?? '4n', 0.72)),
  ],
  chorale: chords([['C3', 'G3', 'E4', 'C5'], ['A2', 'E3', 'C4', 'A4'], ['F2', 'C3', 'A3', 'F4'], ['G2', 'D3', 'B3', 'G4']], '1m', 0.6),
  // right-hand chords over left-hand octaves
  rhChords: [...chords([['C2', 'C3'], ['F2', 'F3'], ['G2', 'G3'], ['C2', 'C3']], '1m', 0.5), ...chords([['E4', 'G4', 'C5'], ['F4', 'A4', 'C5'], ['D4', 'G4', 'B4'], ['E4', 'G4', 'C5']], '2n', 0.6)],
  alberti: [...[0, 1, 2, 3].flatMap((b) => ['C3', 'G3', 'E3', 'G3'].map((p, i) => n(p, b + i / 4, '8n'))), ...tune(['C5', 'E5', 'G5', 'E5'], 1, '1m')],
  // a low tune over low, wide triads
  lowTune: [
    ...chords([['C2', 'G2', 'E3'], ['F2', 'C3', 'A3'], ['G2', 'D3', 'B3'], ['C2', 'G2', 'E3']], '1m', 0.5),
    ...tune(['G4', 'F4', 'E4', 'D4', 'C4', 'D4', 'E4', 'F4', 'G4', 'A4', 'G4', 'F4', 'E4', 'D4', 'C4', 'C4']),
  ],
};
// The string part each added section doubles (the horn, on tenor and alto, against the louder)
const PARTNER = { 'French Horn': ['Cellos', 'Violas'], Tuba: ['Double Basses'], Trombone: ['Double Basses'], Flute: ['Violins'], Clarinet: ['Violas'], Bassoon: ['Cellos'] };
const loaded = new Set();
const loudness = async (part) => {
  if (!loaded.has(part.instrument)) {
    await loadSamples(part.instrument);
    loaded.add(part.instrument);
  }
  const notes = part.notes.map(({ id, ...x }) => (arg.vel ? { ...x, velocity: arg.vel } : x));
  const track = mkTrack('t', part.instrument, T.defaultTrackFx(), { volume: arg.flat ? 0 : (part.volume ?? 0) });
  const a = await ex.renderArrangement({ tracks: [track], clips: [mkClip('c', 't', 1, 4, notes)], bpm: 96, swing: 0, masterFx: T.DEFAULT_MASTER_FX, startBar: 1, endBar: 6, ending: 'exact', sampleRate: 44100, bypassMaster: true, threads: 1 });
  return (await L.measureLoudness(ex.channelsOf(a), 44100)).integrated;
};
const under = {};
const out = { sketches: {} };
for (const [name, notes] of Object.entries(sketches).filter(([s]) => !arg.sketches || arg.sketches.includes(s))) {
  for (const ensemble of arg.ensembles ?? ['stringsBrass', 'stringsWinds']) {
    const parts = O.orchestrate(notes, { ensemble, clipLength: 4 });
    const lufs = {};
    for (const p of parts) lufs[p.name] = await loudness(p);
    const rows = {};
    for (const p of parts) {
      const partners = (PARTNER[p.name] ?? []).filter((x) => lufs[x] !== undefined);
      if (!partners.length) continue;
      const d = lufs[p.name] - Math.max(...partners.map((x) => lufs[x]));
      (under[p.name] ??= []).push(d);
      rows[p.name] = `${r1(d)} dB (track ${p.volume ?? 0} dB)`;
    }
    out.sketches[`${name} ${ensemble}`] = rows;
  }
}
out.mean = {};
let ok = true;
for (const [name, ds] of Object.entries(under)) {
  const mean = ds.reduce((a, b) => a + b, 0) / ds.length;
  out.mean[name] = `${r1(mean)} dB (${r1(Math.min(...ds))} to ${r1(Math.max(...ds))})`;
  if (!arg.flat && (mean < -8 || mean > 2 || ds.some((d) => d < -13 || d > 6))) ok = false;
}
out.ok = ok;
return out;
