// Unit tests for the Pro EQ's steep cuts, tilt and eight bands (src/audio/peq.ts stagesOf, and
// normalizePeqBands in src/store/timelineTypes.ts), and the master EQ in project files
// (src/store/project.ts). Run with `npm test`.
import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';

// The app imports its own modules without the .ts extension (Vite resolves them); do the same here
register(
  'data:text/javascript,' +
    encodeURIComponent(`export async function resolve(specifier, context, next) {
  try {
    return await next(specifier, context);
  } catch (err) {
    if (/^\\.\\.?\\//.test(specifier) && !/\\.[cm]?[jt]s$/.test(specifier)) return next(specifier + '.ts', context);
    throw err;
  }
}`)
);
const { bandDb, peqDb, stagesOf, peqStageCount, butterworthQs, coefficients, listenFilterOf, BIQUAD_TYPE } = await import('../src/audio/peq.ts');
const T = await import('../src/store/timelineTypes.ts');
const { serializeProject, parseProject } = await import('../src/store/project.ts');
const { freezeFingerprint } = await import('../src/store/freeze.ts');
const { readFileSync } = await import('node:fs');
const src = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const near = (a, b, tol = 0.05) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);
const cut = (type, freq, slope, q = Math.SQRT1_2) => ({ on: true, type, freq, gain: 0, q, ...(slope ? { slope } : {}) });

test('Butterworth sections: the known Qs, lowest first', () => {
  assert.deepEqual(butterworthQs(1).map((q) => +q.toFixed(4)), [0.7071]);
  assert.deepEqual(butterworthQs(2).map((q) => +q.toFixed(3)), [0.541, 1.307]);
  assert.deepEqual(butterworthQs(3).map((q) => +q.toFixed(3)), [0.518, 0.707, 1.932]);
  assert.deepEqual(butterworthQs(4).map((q) => +q.toFixed(3)), [0.51, 0.601, 0.9, 2.563]);
});

test('a 12 dB cut is the one filter it always was, its Q exactly the band\'s', () => {
  for (const q of [Math.SQRT1_2, 0.5, 3.3]) {
    const band = cut('lowcut', 80, undefined, q);
    assert.deepEqual(stagesOf(band), [{ type: 'lowcut', freq: 80, gain: 0, q }]);
    assert.deepEqual(stagesOf({ ...band, slope: 12 }), [{ type: 'lowcut', freq: 80, gain: 0, q }]);
  }
  // Every other shape is the band itself
  const bell = { on: true, type: 'bell', freq: 1000, gain: 4, q: 2 };
  assert.deepEqual(stagesOf(bell), [{ type: 'bell', freq: 1000, gain: 4, q: 2 }]);
  assert.deepEqual(stagesOf({ ...bell, on: false }), []);
});

test('steep cuts: -3 dB at the frequency, 12 dB an octave per filter far from it', () => {
  for (const slope of [12, 24, 36, 48]) {
    const lo = cut('lowcut', 1000, slope);
    const hi = cut('highcut', 1000, slope);
    assert.equal(stagesOf(lo).length, slope / 12);
    near(bandDb(lo, 1000), -3.01, 0.02);
    near(bandDb(hi, 1000), -3.01, 0.02);
    // An octave apart, far down the skirt: the slope
    near(bandDb(lo, 62.5) - bandDb(lo, 125), -slope, 0.4);
    // (Far from the top of the range, where the digital filter falls faster than the analog one)
    near(bandDb(hi, 16000, 384000) - bandDb(hi, 8000, 384000), -slope, 0.6);
    // Flat in the pass band
    near(bandDb(lo, 10000), 0, 0.05);
    near(bandDb(hi, 100), 0, 0.05);
  }
});

test('a steep cut\'s Q is a resonance on its last filter: a bump at the frequency', () => {
  const plain = cut('lowcut', 200, 24);
  const sharp = cut('lowcut', 200, 24, 3);
  assert.ok(bandDb(sharp, 200) > bandDb(plain, 200) + 6);
  const [a, b] = stagesOf(sharp);
  near(a.q, butterworthQs(2)[0], 1e-12);
  near(b.q, (butterworthQs(2)[1] * 3) / Math.SQRT1_2, 1e-9);
});

test('a tilt: half its gain down in the lows, half up in the highs, flat at its pivot', () => {
  const tilt = { on: true, type: 'tilt', freq: 1000, gain: 6, q: 1 };
  const stages = stagesOf(tilt);
  assert.deepEqual(stages.map((s) => [s.type, s.gain]), [['lowshelf', -3], ['highshelf', 3]]);
  near(bandDb(tilt, 20), -3, 0.1);
  near(bandDb(tilt, 1000), 0, 0.01);
  near(bandDb(tilt, 18000), 3, 0.15);
  near(bandDb({ ...tilt, gain: -8 }, 20), 4, 0.1);
  // A shape Web Audio runs for each of its filters
  for (const s of stages) assert.ok(BIQUAD_TYPE[s.type]);
});

test('how many filters an EQ needs: the bands that are on, a steep cut several, a tilt two', () => {
  const bands = [cut('lowcut', 40, 48), { on: true, type: 'bell', freq: 500, gain: 2, q: 1 }, { on: false, type: 'bell', freq: 900, gain: 2, q: 1 }, { on: true, type: 'tilt', freq: 900, gain: 2, q: 1 }, cut('highcut', 12000, 24)];
  assert.equal(peqStageCount(bands), 4 + 1 + 2 + 2);
  // The most there can be is the stage cap
  assert.equal(peqStageCount(Array.from({ length: T.PEQ_MAX_BANDS }, (_, i) => cut('lowcut', 30 + i, 48))), T.PEQ_MAX_STAGES);
  // The whole curve adds up its bands
  near(peqDb(bands, 2000), bands.reduce((s, b) => s + bandDb(b, 2000), 0), 1e-9);
});

test('the curve is the filters the browser runs: the coefficients of each section', () => {
  // The 24 dB cut's two sections, worked out by hand from the Audio EQ Cookbook at 48 kHz
  const [s1] = stagesOf(cut('highcut', 4800, 24));
  const w = (2 * Math.PI * 4800) / 48000;
  const alpha = Math.sin(w) / (2 * s1.q);
  const c = coefficients(s1, 48000);
  near(c[0], (1 - Math.cos(w)) / 2, 1e-12);
  near(c[3], 1 + alpha, 1e-12);
});

test('band listen: the part of the sound each shape works on', () => {
  assert.equal(listenFilterOf({ type: 'bell', freq: 700, q: 4 }).type, 'bandpass');
  assert.equal(listenFilterOf({ type: 'bell', freq: 700, q: 4 }).q, 4);
  assert.equal(listenFilterOf({ type: 'lowcut', freq: 80, q: 1 }).type, 'lowpass');
  assert.equal(listenFilterOf({ type: 'lowshelf', freq: 80, q: 1 }).type, 'lowpass');
  assert.equal(listenFilterOf({ type: 'highcut', freq: 9000, q: 1 }).type, 'highpass');
  assert.equal(listenFilterOf({ type: 'tilt', freq: 900, q: 1 }).type, 'bandpass');
});

test('normalizePeqBands: eight bands at most, slopes only on cuts and only when not 12, tilts kept', () => {
  const raw = [
    { on: true, type: 'lowcut', freq: 30, gain: 0, q: 0.7071, slope: 48 },
    { on: true, type: 'highcut', freq: 16000, gain: 0, q: 0.7071, slope: 12 },
    { on: true, type: 'bell', freq: 1000, gain: 3, q: 1, slope: 24 },
    { on: true, type: 'lowcut', freq: 30, gain: 0, q: 0.7071, slope: 30 },
    { on: true, type: 'tilt', freq: 800, gain: -40, q: 1 },
    { on: true, type: 'nonsense', freq: 1e6, gain: 0, q: 0 },
    { type: 'bell' },
    { type: 'bell' },
    { type: 'bell' },
  ];
  const bands = T.normalizePeqBands(raw, []);
  assert.equal(bands.length, T.PEQ_MAX_BANDS);
  assert.equal(bands[0].slope, 48);
  assert.equal('slope' in bands[1], false);
  assert.equal('slope' in bands[2], false);
  assert.equal('slope' in bands[3], false);
  assert.equal(bands[4].type, 'tilt');
  assert.equal(bands[4].gain, -T.PEQ_GAIN_MAX);
  assert.equal(bands[5].type, 'bell');
  assert.equal(bands[5].freq, 20000);
  // Round trip: what it gives back, it gives back the same
  assert.deepEqual(T.normalizePeqBands(JSON.parse(JSON.stringify(bands)), []), bands);
  // No list: the fallback
  const fallback = T.defaultPeqBands();
  assert.equal(T.normalizePeqBands(undefined, fallback), fallback);
});

/** A project with one track whose Pro EQ has the six bands every project had before slopes, tilts and eight bands. */
const oldSong = () => ({
  format: 'fledgetone-project',
  version: 1,
  name: 'Old',
  bpm: 120,
  swing: 0,
  loopRegion: { inBar: 1, outBar: 5, enabled: false },
  tracks: [
    {
      id: 't',
      name: 'Keys',
      color: '#fff',
      instrumentKey: 'piano',
      volume: -6,
      pan: 0,
      reverbSend: 0,
      delaySend: 0,
      fx: { ...T.defaultTrackFx(), peq: { on: true, bands: T.defaultPeqBands().map((b, i) => ({ ...b, on: true, gain: i % 2 ? 6 : -4 })) } },
    },
  ],
  clips: [],
});

test('an old six-band Pro EQ saves byte for byte as it was', () => {
  const file = JSON.parse(JSON.stringify(serializeProject(parseProject(oldSong()))));
  const again = JSON.stringify(serializeProject(parseProject(JSON.parse(JSON.stringify(file)))));
  assert.equal(again, JSON.stringify(file));
  assert.deepEqual(file.tracks[0].fx.peq, oldSong().tracks[0].fx.peq);
  // No master EQ appears in a file that had none
  assert.equal('eq' in file.master, false);
});

test('slopes, tilts and eight bands survive saving and opening', () => {
  const song = oldSong();
  song.tracks[0].fx.peq.bands = [...song.tracks[0].fx.peq.bands.slice(0, 5), cut('highcut', 15000, 36), { on: true, type: 'tilt', freq: 1200, gain: 3, q: 1 }, cut('lowcut', 25, 48)];
  const back = parseProject(JSON.parse(JSON.stringify(serializeProject(parseProject(song)))));
  assert.deepEqual(back.tracks[0].fx.peq.bands, song.tracks[0].fx.peq.bands);
});

test('the master EQ survives saving and opening; files without one have none (off)', () => {
  const song = oldSong();
  const eq = { on: true, bands: [cut('lowcut', 30, 24), { on: true, type: 'tilt', freq: 1000, gain: -2, q: 1 }, { on: false, type: 'bell', freq: 3000, gain: -3, q: 2 }] };
  song.master = { ...T.defaultMasterSettings(), eq };
  const back = parseProject(JSON.parse(JSON.stringify(serializeProject(parseProject(song)))));
  assert.deepEqual(back.master.eq, eq);
  assert.equal(parseProject(oldSong()).master.eq, undefined);
  // A broken one is repaired
  const wild = oldSong();
  wild.master = { eq: { on: 'yes', bands: [{ type: 'tilt', gain: 99 }] } };
  const fixed = parseProject(wild).master.eq;
  assert.equal(fixed.on, false);
  assert.equal(fixed.bands[0].gain, T.PEQ_GAIN_MAX);
  // No list: the flat starting bands
  wild.master = { eq: { on: true } };
  assert.deepEqual(parseProject(wild).master.eq.bands, T.defaultPeqBands());
});

test('a master EQ edit is a change of the master settings, even while the EQ is off', () => {
  const a = T.defaultMasterSettings();
  const eq = { on: false, bands: T.defaultPeqBands() };
  const b = { ...a, eq };
  assert.equal(T.sameMasterSettings(a, a), true);
  assert.equal(T.sameMasterSettings(a, b), false);
  assert.equal(T.sameMasterSettings(b, { ...a, eq: { ...eq, bands: eq.bands.map((x, i) => (i === 2 ? { ...x, gain: 3 } : x)) } }), false);
  assert.equal(T.sameMasterSettings(b, { ...a, eq: { ...eq, on: true } }), false);
  assert.equal(T.sameMasterSettings(b, { ...a, eq: { on: false, bands: T.defaultPeqBands() } }), true);
  assert.equal(T.sameMasterSettings({ ...a, eq: { on: true, bands: [cut('lowcut', 30, 24)] } }, { ...a, eq: { on: true, bands: [cut('lowcut', 30)] } }), false);
});

test('what the editor writes is what a reopened song has: a frozen track stays current', () => {
  // The editor spreads a patch onto a band, so it hands the store a slope of 12, or a bell that
  // kept the slope it had as a cut. The store keeps neither: setTrackFx and setMaster put every
  // edit through the file's own repair, so the song in memory, the file and the song reopened
  // are the same, and so is the fingerprint a freeze was made with.
  const store = src('src/store/timelineStore.ts');
  assert.match(store, /setTrackFx: \(id, effect, patch, record = false\) => \{\s*updateTrack\(id, \(t\) => \(\{ fx: normalizeTrackFx\(/);
  assert.match(store, /const setMaster = [^]*?const master = normalizeMasterSettings\(next\(s\.master\)\);/);
  const song = parseProject(oldSong());
  const edited = song.tracks[0].fx.peq.bands.map((b, i) => (i === 0 ? { ...b, type: 'lowcut', slope: 12 } : i === 1 ? { ...b, type: 'bell', slope: 24 } : i === 2 ? { ...b, type: 'highcut', slope: 48 } : b));
  const track = { ...song.tracks[0], fx: T.normalizeTrackFx({ ...song.tracks[0].fx, peq: { ...song.tracks[0].fx.peq, bands: edited } }) };
  const live = { ...song, tracks: [track] };
  assert.equal('slope' in track.fx.peq.bands[0], false);
  assert.equal('slope' in track.fx.peq.bands[1], false);
  assert.equal(track.fx.peq.bands[2].slope, 48);
  const reopened = parseProject(JSON.parse(JSON.stringify(serializeProject(live))));
  assert.deepEqual(reopened.tracks[0].fx.peq, track.fx.peq);
  assert.equal(freezeFingerprint(reopened.tracks[0], reopened), freezeFingerprint(track, live));
  // And the master EQ, through normalizeMasterSettings
  const master = T.normalizeMasterSettings({ ...song.master, eq: { on: true, bands: edited } });
  assert.deepEqual(parseProject(JSON.parse(JSON.stringify(serializeProject({ ...song, master })))).master.eq, master.eq);
});
