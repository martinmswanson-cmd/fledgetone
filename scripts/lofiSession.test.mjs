// Unit tests for the Lo-Fi Session starter (src/store/starters.ts): the Lo-Fi starter's notes at the
// same places on the recorded Session Kit, with only the drums' and bass's sound and the backbeats'
// velocities changed; and the Lo-Fi starter itself as it was before Lo-Fi Session was added. Run
// with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

// (Importing hit-check.mjs registers the .ts resolver)
await import('./audio-check/hit-check.mjs');
const { createStarter } = await import('../src/store/starters.ts');
const { serializeProject } = await import('../src/store/project.ts');
const { loudnessOf } = await import('../src/audio/takeTurns.ts');
const { INSTRUMENTS } = await import('../src/audio/instrumentCatalog.ts');

const lofi = serializeProject(createStarter('lofi'));
const session = serializeProject(createStarter('lofiSession'));
const named = (song, name) => song.tracks.find((t) => t.name === name);

test('the Lo-Fi starter is what it was before Lo-Fi Session', () => {
  // (Markers' ids are random and the songId is new each time: left out)
  const { markers, songId: _, ...rest } = lofi;
  const text = JSON.stringify({ ...rest, markers: markers.map(({ id: __, ...m }) => m) });
  assert.equal(createHash('sha256').update(text).digest('hex'), '7ae138f1bf29a17a74e440aba6780fa61178717da5913f3365ac1bad3f334e31');
});

test('Lo-Fi Session plays the same notes at the same times, with the same ids for the Human insert', () => {
  const places = (song) => song.clips.map((c) => ({ ...c, notes: c.notes.map(({ velocity: _, ...n }) => n) }));
  assert.deepEqual(places(session), places(lofi));
  // Only the backbeats are struck more softly, still on the recordings of the same loudness
  const drums = named(lofi, 'Drums').id;
  const changed = [];
  lofi.clips.forEach((c, i) => c.notes.forEach((n, j) => {
    const v = session.clips[i].notes[j].velocity;
    if (v !== n.velocity) changed.push([c.trackId, n.note, n.velocity, v]);
  }));
  assert.equal(new Set(changed.map(String)).size, 2);
  const { layers } = INSTRUMENTS.sessionKit.samples;
  for (const [track, note, was, is] of changed) {
    assert.deepEqual([track, note], [drums, 'D1']);
    assert.ok(is < was);
    assert.equal(loudnessOf(is, layers), loudnessOf(was, layers));
  }
});

test('Lo-Fi Session changes the drums’ and the bass’s sound and nothing else in the mix', () => {
  assert.equal(named(session, 'Drums').instrumentKey, 'sessionKit');
  const back = structuredClone(session);
  const [d, b] = ['Drums', 'Bass'].map((n) => named(back, n));
  const was = named(lofi, 'Drums');
  assert.ok(!d.fx.lofi.on && !d.fx.filter.on);
  Object.assign(d, { instrumentKey: was.instrumentKey, volume: was.volume, color: was.color });
  d.fx.lofi.on = d.fx.filter.on = true;
  b.volume = named(lofi, 'Bass').volume;
  assert.deepEqual(back.tracks, lofi.tracks);
  assert.deepEqual([session.bpm, session.swing, session.masterFx, { ...session.master, level: 0 }], [lofi.bpm, lofi.swing, lofi.masterFx, { ...lofi.master, level: 0 }]);
});

// The balance a blind listening review kept (PR 1, round 1): the snare behind the flute, the hats
// still heard between the backbeats. These are the velocities as written, before the Human insert.
// Listen again before changing them.
test('Lo-Fi Session keeps the snare and hat velocities that passed the listening review', () => {
  const drums = named(session, 'Drums').id;
  const notes = session.clips.filter((c) => c.trackId === drums).flatMap((c) => c.notes);
  // How many notes of a row are struck at each velocity, by the 16th of the bar they belong to
  const struck = (row, steps) => {
    const counts = {};
    for (const n of notes) {
      if (n.note !== row || !steps.includes(Math.floor((n.startOffset % 1) * 16 + 1e-6))) continue;
      counts[n.velocity] = (counts[n.velocity] ?? 0) + 1;
    }
    return counts;
  };
  const bars = 12; // the drums play from bar 5 to bar 16
  assert.deepEqual(struck('D1', [4]), { 0.58: bars });
  assert.deepEqual(struck('D1', [12]), { 0.6: bars });
  assert.deepEqual(struck('F#1', [0, 4, 8, 12]), { 0.45: 4 * bars });
  assert.deepEqual(struck('F#1', [2, 6, 10, 14]), { 0.28: 4 * bars });
  assert.equal(notes.filter((n) => n.note === 'F#1').length, 8 * bars);
});
