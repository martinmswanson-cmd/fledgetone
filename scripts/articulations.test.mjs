// Unit tests for recordings of notes played short, held long or slurred (SampleSource.articulations):
// which a note plays by its length, and which a song loads (src/audio/samplers/songSamples.ts).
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

const { articulationFor, articulationIn, indexRecordings, neededSamples, neededPitches, quickSamples, slurTake } = await import('../src/audio/samplers/songSamples.ts');

const midiOf = (n) => ({ C4: 60, D4: 62, E4: 64, G5: 79 })[n];
const names = ['C4|0|0', 'E4|0|0', 'short|C4|0|0', 'short|C4|0|1', 'short|E4|0|0', 'short|E4|0|1', 'long|C4|0|0', 'long|E4|0|0', `slur|E4|0|${slurTake(-4)}`, `slur|C4|0|${slurTake(4)}`];
const specs = { short: { below: 0.2 }, long: { from: 1 }, slur: {} };
const index = indexRecordings(names, midiOf, [1], specs);
const note = (midi, seconds) => ({ midi, velocity: 0.8, loudest: 0.8, seconds });
const need = (...notes) => [...neededSamples(index, notes)].sort();

test('a note plays the recording made for its length, and one of no known length the ordinary one', () => {
  const limits = { below: 0.2, from: 1 };
  assert.equal(articulationFor(0.1, limits), 'short');
  assert.equal(articulationFor(0.2, limits), undefined);
  assert.equal(articulationFor(0.5, limits), undefined);
  assert.equal(articulationFor(1, limits), 'long');
  // (a key held down by hand)
  assert.equal(articulationFor(Infinity, limits), undefined);
  assert.equal(articulationFor(0.1, {}), undefined);
  assert.equal(articulationIn('short|C4|0|0'), 'short');
  assert.equal(articulationIn('C4|0|0'), undefined);
  assert.equal(articulationIn('rel|C4|0'), undefined);
});

test('a song loads the ordinary recording always, and the others only for notes that can play them', () => {
  assert.deepEqual(need(note(60, 0.5)), ['C4|0|0']);
  assert.deepEqual(need(note(60, 0.1)), ['C4|0|0', 'short|C4|0|0', 'short|C4|0|1']);
  // (the tempo may shorten it under the limit)
  assert.ok(need(note(60, 0.3)).includes('short|C4|0|0'));
  assert.deepEqual(need(note(60, 2)), ['C4|0|0', 'long|C4|0|0']);
  // Its length not known: all of them
  assert.deepEqual(need(note(60)), ['C4|0|0', 'long|C4|0|0', 'short|C4|0|0', 'short|C4|0|1']);
});

test('a change between two notes loads where the song has both', () => {
  const both = need(note(60, 0.5), note(64, 0.5));
  assert.ok(both.includes(`slur|E4|0|${slurTake(-4)}`) && both.includes(`slur|C4|0|${slurTake(4)}`));
  assert.ok(!need(note(60, 0.5), note(62, 0.5)).some((n) => n.startsWith('slur')));
});

test('the first recordings loaded, and the copies between them, leave the ordinary ones as they were', () => {
  assert.deepEqual([...quickSamples(index)].sort(), ['C4|0|0', 'E4|0|0']);
  const plain = indexRecordings(names.slice(0, 2), midiOf);
  assert.equal(plain.articulations, undefined);
  assert.deepEqual([...neededPitches(plain, [note(61, 0.5)])], [...neededPitches(index, [note(61, 0.5)])]);
  assert.deepEqual([...neededPitches(index, [note(61, 0.1)]).keys()].sort(), ['C4|0|0', 'short|C4|0|0', 'short|C4|0|1']);
});
