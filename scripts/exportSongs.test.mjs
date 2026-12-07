// Unit tests for keeping each song's export recordings apart (src/audio/samplers/exportSongs.ts):
// which renders are the same song, what a render does with the recordings another left held, and
// which of those put aside are let go to make room. An export started a few seconds after another
// song's must plan and spend its memory exactly as it would alone. Run with `npm test`.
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

const { songKey, holdAction, parkedToLetGo, sharedKey } = await import('../src/audio/samplers/exportSongs.ts');

const song = (notes = [{ note: 'C4', startOffset: 0, duration: '4n', velocity: 0.8 }], extra = {}) => ({
  tracks: [{ id: 't1', instrumentKey: 'realFeltPiano', fx: { human: { on: false } } }],
  clips: [{ id: 'c1', trackId: 't1', startBar: 1, lengthBars: 4, notes }],
  bpm: 120,
  swing: 0,
  ...extra,
});

test('a song is the same song however it is cut: copies of its arrays, any range', () => {
  const a = song();
  const copy = JSON.parse(JSON.stringify(a));
  assert.equal(songKey(a, 'file'), songKey(copy, 'file'));
  // A render's range, ending and the like aren't part of it (a stem, an intro and its loop share)
  assert.equal(songKey({ ...a, startBar: 1, endBar: 5 }, 'file'), songKey({ ...a, startBar: 3, endBar: 9, ending: 'seamless' }, 'file'));
  // The same arrays hash once and give the same key again
  assert.equal(songKey(a, 'file'), songKey(a, 'file'));
});

test('any note, track or tempo that differs makes another song', () => {
  const a = song();
  const key = songKey(a, 'file');
  assert.notEqual(songKey(song([{ note: 'D4', startOffset: 0, duration: '4n', velocity: 0.8 }]), 'file'), key);
  assert.notEqual(songKey(song(undefined, { bpm: 121 }), 'file'), key);
  assert.notEqual(songKey(song(undefined, { tempoPoints: [{ bar: 3, bpm: 90 }] }), 'file'), key);
  assert.notEqual(songKey(song(undefined, { swing: 0.2 }), 'file'), key);
  assert.notEqual(songKey({ ...a, tracks: [{ ...a.tracks[0], instrumentKey: 'realHarp' }] }, 'file'), key);
  // ...and a render the app plays itself (a freeze, a preview) keeps apart from a file's
  assert.notEqual(songKey(a, 'playback'), key);
});

test("a render shares the held recordings only with its own song's renders", () => {
  const a = songKey(song(), 'file');
  const b = songKey(song(undefined, { bpm: 90 }), 'file');
  // Nothing held: its own
  assert.equal(holdAction(undefined, a), 'new');
  // Its song's: a stem, a part, the same song again soon after (rendering or not)
  assert.equal(holdAction({ song: a, holds: 2 }, a), 'join');
  assert.equal(holdAction({ song: a, holds: 0 }, a), 'join');
  // Another song's, nothing rendering with them: put aside, and it starts its own
  assert.equal(holdAction({ song: a, holds: 0 }, b), 'switch');
  // Another song's rendering right now: shared, and then neither song's
  assert.equal(holdAction({ song: a, holds: 1 }, b), 'share');
  const both = sharedKey(a, b);
  assert.equal(holdAction({ song: both, holds: 0 }, a), 'switch');
  assert.equal(holdAction({ song: both, holds: 0 }, b), 'switch');
});

test('recordings put aside go, oldest first, only to make room', () => {
  const MB = 1e6;
  // Room for all: none go
  assert.equal(parkedToLetGo(100 * MB, [200 * MB, 150 * MB], 512 * MB), 0);
  // The song rendering needs more: the oldest go first, only as many as it takes
  assert.equal(parkedToLetGo(200 * MB, [200 * MB, 150 * MB], 512 * MB), 1);
  assert.equal(parkedToLetGo(400 * MB, [200 * MB, 150 * MB], 512 * MB), 2);
  // The song rendering alone past the budget: all go (its own budget never counts them)
  assert.equal(parkedToLetGo(600 * MB, [10 * MB], 512 * MB), 1);
  assert.equal(parkedToLetGo(0, [], 512 * MB), 0);
});

test("three songs' recordings put aside never crowd out a fourth, smaller song's", () => {
  // Each song's own budget sees only its own bytes; what's put aside just shrinks to fit beside it
  const MB = 1e6;
  const aside = [365 * MB, 60 * MB, 80 * MB];
  const latin = 44 * MB;
  const n = parkedToLetGo(latin, aside, 512 * MB);
  assert.equal(n, 1);
  assert.ok(latin + aside.slice(n).reduce((a, b) => a + b, 0) <= 512 * MB);
});
