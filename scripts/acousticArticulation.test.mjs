import test from 'node:test';
import assert from 'node:assert/strict';
import { damperGain, tongueAttack } from '../src/audio/samplers/acousticArticulation.ts';
import { atSongPlace, noteJitter } from '../src/audio/songPlace.ts';

test('damper recedes with hold and register while retaining some key noise', () => {
  for (const midi of [21, 60, 72, 80, 88, 108]) {
    const initial = damperGain(midi, 0);
    assert.ok(initial <= 0.5 && initial >= damperGain(midi + 1, 0));
    assert.ok(initial > damperGain(midi, 2) && damperGain(midi, 20) > 0);
  }
  assert.ok(damperGain(88, 0) < damperGain(72, 0) / 5);
});

test('tongue stays within the prepared attack, continuous across the short-note boundary', () => {
  for (const variation of [-1, 0, 1]) {
    const at = seconds => tongueAttack(seconds, 0.04, 0.05, variation);
    for (const seconds of [0.01, 0.14, 0.25, 0.36, 1, Infinity]) {
      const { offset, fade } = at(seconds);
      assert.ok(offset >= 0 && offset <= 0.04 && fade > 0 && fade < 0.07);
    }
    assert.ok(at(0.1).fade < at(1).fade);
    assert.ok(Math.abs(at(0.24999).fade - at(0.25001).fade) < 0.00001);
  }
});

test('flute attacks differ between repeats but survive a seek', () => {
  const play = (clock, place) => atSongPlace(clock, place, () =>
    tongueAttack(0.3, 0.04, 0.05, noteJitter('A5', clock, 107)));
  assert.deepEqual(play(3, 12), play(19, 12));
  assert.notDeepEqual(play(3, 12), play(3, 15));
});
