// Showcase video (src/store/showcase.ts): the notes the song plays, in seconds from the start of the export, only what's heard.
import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';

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

const { showcaseData, firstFrom, onTheBeat } = await import('../src/store/showcase.ts');
const { defaultTrackFx } = await import('../src/store/timelineTypes.ts');

const track = (id, instrumentKey, extra = {}) => ({ id, name: id, color: `#${id.length}00000`, instrumentKey, isMuted: false, isSoloed: false, isArmed: false, volume: 0, pan: 0, eq: { low: 0, mid: 0, high: 0 }, fx: defaultTrackFx(), reverbSend: 0, delaySend: 0, ...extra });
const note = (n, at, duration = '4n') => ({ id: `${n}${at}`, note: n, startOffset: at, duration, velocity: 0.8 });
const clip = (id, trackId, startBar, lengthBars, notes) => ({ id, trackId, name: id, startBar, lengthBars, notes, isSelected: false });
// 120 BPM in 4/4: a bar is 2 seconds
const toSeconds = (bar) => (bar - 1) * 2;

test('notes in seconds from the start of the range, sorted, with the drums apart', () => {
  const tracks = [track('piano', 'piano'), track('kit', 'drums')];
  const clips = [clip('a', 'piano', 2, 2, [note('C4', 0), note('E4', 1, '2n')]), clip('b', 'kit', 2, 1, [note('C2', 0, '16n'), note('D2', 0.5, '16n')])];
  const d = showcaseData(tracks, clips, 2, 4, toSeconds);
  assert.deepEqual(d.notes.map((n) => [n.start, n.midi, n.drum]), [[0, 36, true], [0, 60, false], [1, 38, true], [2, 64, false]]);
  assert.equal(d.notes.find((n) => n.midi === 64).end, 3);
  assert.deepEqual(d.tracks.map((t) => t.name), ['piano', 'kit']);
  assert.deepEqual(d.drumRows, [36, 38]);
  assert.equal(d.low, 60);
  assert.equal(d.high, 64);
  assert.deepEqual(d.bars, [0, 2, 4]);
});

test('only what is heard: muted tracks, solos elsewhere and notes hidden by a trimmed clip are left out', () => {
  const tracks = [track('lead', 'piano'), track('pad', 'piano', { isMuted: true })];
  const clips = [clip('a', 'lead', 1, 1, [note('C5', 0), note('D5', 1.5)]), clip('b', 'pad', 1, 1, [note('C3', 0)])];
  const d = showcaseData(tracks, clips, 1, 3, toSeconds);
  assert.deepEqual(d.notes.map((n) => n.midi), [72]);
  const solo = showcaseData([track('lead', 'piano'), track('pad', 'piano', { isSoloed: true })], clips, 1, 3, toSeconds);
  assert.deepEqual(solo.notes.map((n) => n.midi), [48]);
});

test('a held note crosses a clip boundary but stops at the export boundary', () => {
  const d = showcaseData([track('p', 'piano')], [clip('a', 'p', 1, 1, [note('C4', 0.5, '1m')])], 1, 3, toSeconds);
  assert.equal(d.notes[0].end, 3);
  const r = showcaseData([track('p', 'piano')], [clip('a', 'p', 1, 4, [note('C4', 0, '1m'), note('D4', 3)])], 1, 2, toSeconds);
  assert.deepEqual(r.notes.map((n) => [n.midi, n.end]), [[60, 2]]);
});

test('firstFrom finds the first note starting at or after a time', () => {
  const notes = [0, 1, 1, 2, 5].map((start) => ({ start }));
  assert.equal(firstFrom(notes, 1), 1);
  assert.equal(firstFrom(notes, 1.5), 3);
  assert.equal(firstFrom(notes, 9), 5);
  assert.equal(firstFrom(notes, -1), 0);
});

test('doubled parts share their row, and a big arrangement gets a lane per track', async () => {
  const { prepare, showcaseLayoutFor } = await import('../src/audio/showcaseDraw.ts');
  const tracks = [track('cellos', 'cello'), track('basses', 'contrabass'), track('flute', 'flute')];
  // The cellos and basses play the same C3 at once; the flute plays alone
  const clips = [clip('a', 'cellos', 1, 1, [note('C3', 0, '2n')]), clip('b', 'basses', 1, 1, [note('C3', 0, '4n')]), clip('c', 'flute', 1, 1, [note('C3', 0.75, '4n')])];
  const d = showcaseData(tracks, clips, 1, 2, toSeconds);
  const p = prepare(d);
  const of = (name) => d.notes.findIndex((n) => d.tracks[n.track].name === name);
  assert.deepEqual([p.slots[of('cellos')], p.slots[of('basses')], p.slots[of('flute')]], [2, 2, 1]);
  assert.notEqual(p.slot[of('cellos')], p.slot[of('basses')]);
  assert.equal(showcaseLayoutFor(d, 'auto'), 'together');
  assert.equal(showcaseLayoutFor(d, 'lanes'), 'lanes');
  const big = { ...d, tracks: Array.from({ length: 7 }, (_, i) => ({ name: `t${i}`, color: '#fff' })) };
  assert.equal(showcaseLayoutFor(big, 'auto'), 'lanes');
  assert.equal(showcaseLayoutFor(big, 'together'), 'together');
});

test("the rhythm game's sound is on the written beat, as its notes are", () => {
  const fx = defaultTrackFx();
  const swung = { id: 't1', fx: { ...fx, human: { on: true, timing: 0.4, dynamics: 0.3, pitch: 0 } } };
  const plain = { id: 't2', fx };
  const clips = [{ id: 'a', groove: { swing: 0.6, grid: 8, feel: { id: 'houseShuffle', amount: 1 } } }, { id: 'b' }];
  const out = onTheBeat([swung, plain], clips);
  assert.equal(out.tracks[0].fx.human.timing, 0);
  assert.equal(out.tracks[0].fx.human.dynamics, 0.3);
  assert.equal(out.tracks[1], plain);
  assert.equal('groove' in out.clips[0], false);
  assert.equal(out.clips[1], clips[1]);
});

test('a drum kit\'s kick is marked, and an instrument without a pitch to follow', () => {
  const tracks = [track('piano', 'piano'), track('kit', 'drums')];
  const clips = [clip('a', 'piano', 1, 1, [note('C4', 0)]), clip('b', 'kit', 1, 1, [note('C1', 0, '16n'), note('D1', 0.5, '16n')])];
  const d = showcaseData(tracks, clips, 1, 2, toSeconds);
  assert.equal(d.notes.find((n) => n.midi === 24).kick, true);
  assert.equal(d.notes.find((n) => n.midi === 26).kick, undefined);
  const piano = d.notes.find((n) => n.midi === 60);
  assert.equal(piano.kick, undefined);
  assert.equal(piano.perc, undefined);
});

test('a held note is visible in the next bar even when its clip has ended, except on a seamless loop', () => {
  const tracks = [track('p', 'piano')];
  const clips = [clip('a', 'p', 1, 1, [note('C4', 0, '3m'), note('E4', 1, '3m'), note('A4', -0.5, '4m')])];
  const d = showcaseData(tracks, clips, 2, 3, toSeconds);
  assert.deepEqual(d.notes.map(n => [n.midi, n.start, n.end]), [[60, 0, 2]]);
  assert.deepEqual(showcaseData(tracks, clips, 2, 3, toSeconds, undefined, false).notes, []);
});

test('a pedal-held note lights up until pedal up, timed from the start of the video', () => {
  const c = clip('a', 'p', 1, 2, [note('G4', 0.5, '4n')]);
  c.expression = { sustain: [{ at: 0.25, value: 1 }, { at: 1.5, value: 0 }] };
  const d = showcaseData([track('p', 'piano')], [c], 2, 3, toSeconds);
  assert.deepEqual(d.notes.map(n => [n.midi, n.start, n.end]), [[67, 0, 1]]);
});

test('the stem picker includes a held-only track for an excerpt and an intro-only layer for game exports', async () => {
  const { stemCandidates, stemTracks } = await import('../src/audio/stemTracks.ts');
  const { sharedRunIn } = await import('../src/audio/auditionMath.ts');
  const tracks = [track('intro', 'piano'), track('held', 'piano'), track('mute', 'piano', { isMuted: true }), track('later', 'piano')];
  const clips = [clip('a', 'intro', 1, 1, [note('D4', 0)]), clip('b', 'held', 4, 1, [note('C4', 0, '3m')]),
    clip('c', 'mute', 5, 1, [note('D4', 0)]), clip('d', 'later', 6, 1, [note('G4', 0)])];
  const range = { tracks, clips, startBar: 5, endBar: 6, bpm: 120 };
  const runInFrom = sharedRunIn([range], range.startBar);
  assert.deepEqual(stemTracks(range), []);
  assert.deepEqual(stemCandidates({ ...range, runInFrom }).map(t => t.id), ['held']);
  assert.deepEqual(stemCandidates(range), []);
  assert.deepEqual(stemCandidates(range, true).map(t => t.id), ['intro', 'held']);
});
