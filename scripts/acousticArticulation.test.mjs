import test from 'node:test';
import assert from 'node:assert/strict';
import { damperGain, lightSlide, SETTLED_LATEST, settledEntry, tongueAttack } from '../src/audio/samplers/acousticArticulation.ts';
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

test('a light slide stays under a semitone, leans towards the old note and leaves wide leaps clean', () => {
  // (interval: the old note's pitch less the new one's, in semitones)
  for (const size of [1, 2, 3, 4, 5, 6]) {
    const up = lightSlide(-size, 1);
    const down = lightSlide(size, 1);
    assert.ok(down.from > 0 && down.from <= 0.35, `${size}: starts ${down.from} off`);
    assert.equal(up.from, -down.from);
    assert.equal(up.glide, down.glide);
  }
  for (let size = 1; size < 12.5; size += 0.05) assert.ok((lightSlide(size + 0.05, 1)?.from ?? 0) <= (lightSlide(size, 1)?.from ?? 0) + 1e-9, `no wider at ${size}`);
  // Human detunes each note a few cents, so an octave can measure 12.02 semitones: both sides alike
  for (const size of [7, 8.99, 11.98, 12, 12.02, 24]) assert.equal(lightSlide(size, 1), null);
  // The same pitch again, a few cents off
  for (const size of [0, 0.02, -0.02, 0.49]) assert.equal(lightSlide(size, 1), null);
});

test('a light slide is over within the first quarter of a short note, and fades out as notes shorten', () => {
  for (const seconds of [0.02, 0.05, 0.1, 0.156, 0.234, 0.25, 0.5, 4, Infinity]) {
    const { from, glide } = lightSlide(2, seconds);
    assert.ok(glide > 0 && glide <= seconds / 4 + 1e-12 && glide < 0.1, `${seconds}: ${glide}`);
    assert.ok(from <= lightSlide(2, 1).from);
  }
  assert.ok(lightSlide(2, 0.05).from < lightSlide(2, 0.2).from);
  assert.ok(Math.abs(lightSlide(2, 0.2499).from - lightSlide(2, 0.2501).from) < 0.001);
  assert.equal(lightSlide(2, 0), null);
});

test('a slur enters a recording where it has settled, and no later than it must', () => {
  /** 2 s of a tone at these levels (dB): [until s, level] */
  const recording = (rate, ...levels) => Float32Array.from({ length: 2 * rate }, (_, i) => {
    const db = levels.find(([until]) => i / rate < until)[1];
    return 0.3 * 10 ** (db / 20) * Math.sin((2 * Math.PI * 200 * i) / rate);
  });
  for (const rate of [44100, 48000]) {
    const at = (...levels) => settledEntry(recording(rate, ...levels), rate, 0.07);
    assert.equal(at([9, 0]), 0.07, 'steady from the start: no later than before');
    assert.equal(at([0.05, -20], [9, 0]), 0.07, 'settled by then already');
    assert.equal(at([0.3, -6], [9, 0]), 0.07, 'a gentle swell is left as it is');
    // Speaks, sags, settles: past the sag, not at the first peak
    const uneven = at([0.15, -15], [0.2, 0], [0.3, -14], [9, 0]);
    assert.ok(uneven >= 0.26 && uneven <= 0.32, `starts ${uneven} s in`);
    // Never settles in time: within bounds still
    const slow = at([0.9, -20], [9, 0]);
    assert.ok(slow >= 0.07 && slow <= SETTLED_LATEST);
  }
  assert.equal(settledEntry(new Float32Array(4000), 44100, 0.07), 0.07, 'too short to tell');
});
