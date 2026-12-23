// Unit tests for the listening-review tools (scripts/audio-check/review.mjs, kit-compare.mjs,
// blind-pairs.mjs and kit-grooves.mjs): a kit swap changes nothing but the kit, a row a kit has no recording of is
// refused, every written hit is looked for in the render, silent and unmeasurable renders are
// refused, a blind pair is matched by gain alone with headroom kept, and nothing in the blind
// folder says which file is which. The renders themselves need a browser and aren't made here.
// Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// (Importing hit-check.mjs through these registers the .ts resolver)
const R = await import('./audio-check/review.mjs');
const K = await import('./audio-check/kit-compare.mjs');
const { readPairs } = await import('./audio-check/blind-pairs.mjs');
const { GROOVES } = await import('./audio-check/kit-grooves.mjs');
const { createStarter } = await import('../src/store/starters.ts');
const { serializeProject, parseProject } = await import('../src/store/project.ts');

const SR = 44100;
/** A stereo tone of `seconds` at `amp`, with a click of `peak` at the start when given. */
const tone = (amp, seconds = 2, peak = 0) => {
  const x = Float32Array.from({ length: Math.round(SR * seconds) }, (_, i) => amp * Math.sin((2 * Math.PI * 997 * i) / SR));
  if (peak) x[100] = peak;
  return [x, x.slice()];
};
const near = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what ?? ''} ${a} is not within ${by} of ${b}`);

test('a kit swap changes the instrument key of one track and nothing else', () => {
  const song = serializeProject(createStarter('lofi'));
  const drums = song.tracks.find((t) => t.name === 'Drums');
  const before = structuredClone(song);
  const swapped = K.withKit(song, drums.id, 'sessionKit');
  assert.deepEqual(song, before, 'the song given is left alone');
  assert.equal(swapped.tracks.find((t) => t.id === drums.id).instrumentKey, 'sessionKit');
  swapped.tracks.find((t) => t.id === drums.id).instrumentKey = drums.instrumentKey;
  assert.deepEqual(swapped, before);
  assert.throws(() => K.withKit(song, 'nope', 'sessionKit'), /no track "nope"/);
  assert.throws(() => K.withKit(song, drums.id, 'notAKit'), /notAKit/);
  assert.throws(() => K.withKit(song, drums.id, 'realFlute'), /isn't a drum kit/);
});

test('a row a recorded kit has no recording of is found (the app plays a synthesized hit there)', () => {
  assert.deepEqual(K.rowsNotRecorded('sessionKit', ['C1', 'D1', 'F#1', 'A#1', 'D#1']), []);
  assert.deepEqual(K.rowsNotRecorded('studioKit', ['C1', 'D#1', 'G#2']), ['D#1', 'G#2']);
  // (a synthesized kit has recordings of nothing, and is meant to)
  assert.deepEqual(K.rowsNotRecorded('breakbeatKit', ['C1', 'D#1']), []);
});

test('the hits of a stretch of bars, by row, each at its time in the render', () => {
  const song = { bpm: 120, tracks: [], clips: [
    { trackId: 'd', startBar: 2, lengthBars: 2, notes: [{ note: 'C1', startOffset: 0 }, { note: 'D1', startOffset: 0.25 }, { note: 'C1', startOffset: 1 }, { note: 'C1', startOffset: 2.5 }] },
    { trackId: 'other', startBar: 2, lengthBars: 1, notes: [{ note: 'C1', startOffset: 0 }] },
  ] };
  // (bar 2 is 2 s in; the note past the clip's end doesn't play)
  assert.deepEqual(K.hitsIn(song, 'd', 2, 4), { C1: [0, 2], D1: [0.5] });
  assert.deepEqual(K.hitsIn(song, 'd', 3, 4), { C1: [0] });
});

test('a row on its own keeps only its notes, on that track', () => {
  const song = serializeProject(createStarter('lofi'));
  const id = song.tracks.find((t) => t.name === 'Drums').id;
  const only = K.rowAlone(song, id, 'D1');
  const notes = parseProject(only).clips.filter((c) => c.trackId === id).flatMap((c) => c.notes);
  assert.ok(notes.length > 0 && notes.every((n) => n.note === 'D1'));
  assert.deepEqual(only.clips.filter((c) => c.trackId !== id), song.clips.filter((c) => c.trackId !== id));
});

test('a written hit with no sound at its place is missing', () => {
  const x = new Float32Array(SR);
  for (const at of [0, 0.5]) for (let i = 0; i < 2000; i++) x[Math.round(at * SR) + i] = 0.3 * Math.exp(-i / 400);
  assert.deepEqual(K.missingHits([x, x], SR, [0, 0.5]), []);
  assert.deepEqual(K.missingHits([x, x], SR, [0, 0.25, 0.5]), [0.25]);
  const silent = new Float32Array(SR);
  assert.deepEqual(K.missingHits([silent, silent], SR, [0]), [0]);
});

test('a pair is matched to the quieter one, and both come down for headroom', () => {
  assert.deepEqual(R.matchGains({ lufs: -20, truePeakDbtp: -6 }, { lufs: -30, truePeakDbtp: -9 }), { a: -10, b: 0 });
  assert.deepEqual(R.matchGains({ lufs: -30, truePeakDbtp: -9 }, { lufs: -20, truePeakDbtp: -6 }), { a: 0, b: -10 });
  // The quieter one peaks at -0.2: both down 0.8 to the -1 dBTP ceiling
  const g = R.matchGains({ lufs: -14, truePeakDbtp: -3 }, { lufs: -15, truePeakDbtp: -0.2 });
  near(g.a, -1.8, 1e-9);
  near(g.b, -0.8, 1e-9);
  for (const bad of [null, -Infinity, NaN]) assert.throws(() => R.matchGains({ lufs: bad, truePeakDbtp: -3 }, { lufs: -15, truePeakDbtp: -3 }), /loudness/);
});

test('a written pair measures within 0.5 LU, changed by one gain alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fledgetone-review-'));
  try {
    const loud = { channels: tone(0.5, 2, 0.9), sampleRate: SR, label: 'the loud kit' };
    const quiet = { channels: tone(0.1), sampleRate: SR, label: 'the quiet kit' };
    const key = R.writeBlind(dir, [{ id: 1, question: 'Which one?', a: loud, b: quiet }, { id: 2, question: 'And here?', a: quiet, b: loud }], () => 1);
    const files = readdirSync(join(dir, 'blind')).sort();
    assert.deepEqual(files, ['QUESTIONS.md', 'pair-01-A.wav', 'pair-01-B.wav', 'pair-02-A.wav', 'pair-02-B.wav']);
    const [A, B] = ['A', 'B'].map((x) => R.readWav(join(dir, 'blind', `pair-01-${x}.wav`)));
    near(R.measure(A).lufs, R.measure(B).lufs, 0.5, 'loudness');
    // (coin 1: the first of the pair is B)
    assert.equal(key.pairs[0].B.label, 'the loud kit');
    const g = 10 ** (key.pairs[0].B.gainDb / 20);
    for (let i = 0; i < 4000; i += 37) near(B.channels[0][i], loud.channels[0][i] * g, 1e-6, `sample ${i}`);
    // Nothing in the blind folder says what was changed, in a name, the questions or a file's bytes
    const questions = readFileSync(join(dir, 'blind', 'QUESTIONS.md'), 'utf8');
    assert.match(questions, /Which one\?/);
    for (const f of files) assert.ok(!/loud kit|quiet kit/.test(readFileSync(join(dir, 'blind', f), 'latin1')), f);
    assert.ok(existsSync(join(dir, 'key', 'KEY.json')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the two of a pair are the same length: the shorter ends in silence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blind-'));
  try {
    const long = { channels: tone(0.2), sampleRate: SR, label: 'long' };
    const cut = long.channels[0].length - 5000;
    const short = { channels: tone(0.1).map((c) => c.slice(0, cut)), sampleRate: SR, label: 'short' };
    R.writeBlind(dir, [{ id: 1, question: 'Which one?', a: long, b: short }], () => 0);
    const [A, B] = ['A', 'B'].map((x) => R.readWav(join(dir, 'blind', `pair-01-${x}.wav`)).channels[0]);
    assert.equal(A.length, long.channels[0].length);
    assert.equal(B.length, A.length);
    assert.ok(B.slice(cut).every((v) => v === 0));
    assert.equal(short.channels[0].length, cut);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('silent renders are refused', () => {
  assert.throws(() => R.heard({ channels: tone(0), sampleRate: SR }, 'brushKit'), /brushKit.*silent/);
  assert.ok(R.heard({ channels: tone(0.1), sampleRate: SR }, 'x').lufs < 0);
});

test('a render keeps its audio beside its measurements', () => {
  const channels = tone(0.1);
  const r = R.withLevels({ channels, sampleRate: SR }, { path: 'x.wav', notes: [] });
  assert.equal(r.channels, channels);
  assert.ok(Number.isFinite(r.lufs) && Number.isFinite(r.truePeakDbtp) && Number.isFinite(r.crestDb));
});

test('a CSV field with a comma or a quote is quoted', () => {
  assert.equal(R.csv([['kit', 'note'], ['a,b', 'say "x"'], [1.25, null]]), 'kit,note\n"a,b","say ""x"""\n1.25,\n');
});

test('bars as --bars takes them, the last one included', () => {
  assert.deepEqual(R.barsOf('16-18'), [16, 19]);
  for (const bad of ['18-16', '0-4', '16', undefined]) assert.throws(() => R.barsOf(bad), /first and last bar/);
});

test('a render with a lead-in is cut to start at its first bar', () => {
  const x = Float32Array.from({ length: 6 * SR }, (_, i) => i);
  // (120 BPM: a bar is 2 seconds)
  const { channels } = R.cutLead({ channels: [x, x], sampleRate: SR }, { bpm: 120 }, 1, 3);
  assert.deepEqual([channels[0].length, channels[1][0]], [2 * SR, 4 * SR]);
  assert.equal(R.cutLead({ channels: [x], sampleRate: SR }, { bpm: 120 }, 3, 3).channels[0].length, 6 * SR);
  assert.throws(() => R.cutLead({ channels: [x], sampleRate: SR }, { bpm: 120 }, 4, 3), /starts after/);
});

test('a pair compares like with like: the same bars, solo with solo and mix with mix', () => {
  const a = { project: 'a.json', label: 'before' };
  const b = { project: 'b.json', label: 'after' };
  const [p] = readPairs({ bars: '9-12', pairs: [{ question: 'Q?', a, b }] });
  assert.deepEqual([p.id, p.a.bars, p.b.bars], [1, '9-12', '9-12']);
  assert.throws(() => readPairs({ bars: '9-12', pairs: [{ question: 'Q?', a, b: { ...b, bars: '1-4' } }] }), /compares bars/);
  assert.throws(() => readPairs({ bars: '9-12', pairs: [{ question: 'Q?', a: { ...a, solo: 't' }, b }] }), /a solo with a mix/);
  assert.throws(() => readPairs({ pairs: [{ a, b }] }), /no question/);
  assert.throws(() => readPairs({ pairs: [] }), /no pairs/);
});

test('the test grooves are drum-only songs with no effects, that open unchanged', () => {
  assert.deepEqual(Object.keys(GROOVES), ['ghosts', 'hats', 'backbeat']);
  for (const [id, make] of Object.entries(GROOVES)) {
    const song = make();
    assert.deepEqual(make(), song, `${id} is the same every time`);
    assert.equal(song.tracks.length, 1, id);
    const [t] = song.tracks;
    assert.ok(t.reverbSend === 0 && t.delaySend === 0 && Object.values(t.fx).every((f) => !f.on), id);
    assert.deepEqual(serializeProject(parseProject(song)), song, id);
    const rows = K.hitsIn(song, t.id, 1, 5);
    for (const row of ['C1', 'D1', 'F#1']) assert.ok(rows[row]?.length, `${id} has no ${row}`);
    // (every row recorded in each kit compared, so no kit plays a stand-in)
    for (const kit of ['studioKit', 'sessionKit', 'brushKit']) assert.deepEqual(K.rowsNotRecorded(kit, Object.keys(rows)), [], `${id} ${kit}`);
  }
  assert.ok(K.hitsIn(GROOVES.hats(), GROOVES.hats().tracks[0].id, 1, 5)['A#1'].length, 'the hat pattern has open hats');
});
