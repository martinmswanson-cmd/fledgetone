// The Music Box's synth (src/audio/musicBoxSynth.ts): tines in tune, under the ceiling, ending in silence, repeatable; which tine a note plucks, and plucks a few ms apart as one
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
const M = await import('../src/audio/musicBoxSynth.ts');
const { COMB_LOW, COMB_HIGH, TINE_MODES, renderTine, renderDamperBuzz, combNote, tineHz, tineRing, stillRinging } = M;

const SR = 48000;
const db = (v) => 20 * Math.log10(Math.max(v, 1e-12));
const peakOf = (x) => x.reduce((p, v) => Math.max(p, Math.abs(v)), 0);
const rms = (x, from, to) => {
  let s = 0;
  for (let i = from; i < to; i++) s += x[i] * x[i];
  return Math.sqrt(s / Math.max(1, to - from));
};
const COMB = Array.from({ length: COMB_HIGH - COMB_LOW + 1 }, (_, i) => COMB_LOW + i);

/** Amplitude of `hz` in x[from, from + n) (Hann-windowed DFT at that one frequency). */
function amplitudeAt(x, hz, from, n) {
  let re = 0;
  let im = 0;
  let w = 0;
  const step = (2 * Math.PI * hz) / SR;
  for (let i = 0; i < n; i++) {
    const h = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1));
    const v = x[from + i] * h;
    re += v * Math.cos(step * i);
    im -= v * Math.sin(step * i);
    w += h;
  }
  return (2 * Math.hypot(re, im)) / w;
}

/** The frequency of the strongest peak within ±40 cents of `near`, to a tenth of a cent. */
function pitchNear(x, near, from, n) {
  let best = 0;
  let at = 0;
  for (let c = -40; c <= 40; c += 2) {
    const a = amplitudeAt(x, near * 2 ** (c / 1200), from, n);
    if (a > best) [best, at] = [a, c];
  }
  let fine = at;
  for (let c = at - 2; c <= at + 2; c += 0.1) {
    const a = amplitudeAt(x, near * 2 ** (c / 1200), from, n);
    if (a > best) [best, fine] = [a, c];
  }
  return near * 2 ** (fine / 1200);
}
const centsOff = (hz, want) => 1200 * Math.log2(hz / want);

test('every tine of the comb is in tune (its fundamental within 1 cent)', () => {
  for (const midi of COMB) {
    const x = renderTine(midi, SR, 7 + midi);
    const from = Math.round(0.15 * SR);
    const n = Math.min(Math.round(0.6 * SR), x.length - from - Math.round(0.1 * SR));
    const off = centsOff(pitchNear(x, tineHz(midi), from, n), tineHz(midi));
    assert.ok(Math.abs(off) < 1, `MIDI ${midi}: ${off.toFixed(2)} cents off`);
  }
  // Tuned off on purpose, it's off by that much
  const x = renderTine(69, SR, 1, { detuneCents: 12 });
  const off = centsOff(pitchNear(x, 440, Math.round(0.15 * SR), Math.round(0.6 * SR)), 440);
  assert.ok(Math.abs(off - 12) < 1, `12 cents sharp: ${off.toFixed(2)}`);
});

test('no tine peaks above -1 dBFS, at any rate, and they are about as loud as each other', () => {
  for (const rate of [44100, 48000, 96000]) {
    const levels = [];
    for (const midi of COMB) {
      const x = renderTine(midi, rate, midi);
      const peak = db(peakOf(x));
      assert.ok(peak < -1, `MIDI ${midi} at ${rate} Hz peaks at ${peak.toFixed(2)} dBFS`);
      assert.ok(peak > -12, `MIDI ${midi} at ${rate} Hz is far too quiet (${peak.toFixed(2)} dBFS)`);
      levels.push(db(rms(x, 0, Math.round(0.1 * rate))));
    }
    const spread = Math.max(...levels) - Math.min(...levels);
    assert.ok(spread < 4, `the first 100 ms of the tines differ by ${spread.toFixed(1)} dB at ${rate} Hz`);
  }
});

test('a tine ends in silence, without a click', () => {
  for (const midi of [COMB_LOW, 60, 72, 84, COMB_HIGH]) {
    const x = renderTine(midi, SR, midi);
    assert.equal(Math.abs(x[x.length - 1]), 0);
    const tail = Math.round(0.01 * SR);
    assert.ok(db(rms(x, x.length - tail, x.length)) < -70, `MIDI ${midi}: last 10 ms at ${db(rms(x, x.length - tail, x.length)).toFixed(1)} dBFS`);
    // No step anywhere in its last 50 ms
    let jump = 0;
    for (let i = x.length - Math.round(0.05 * SR); i < x.length; i++) jump = Math.max(jump, Math.abs(x[i] - x[i - 1]));
    assert.ok(jump < 1e-3, `MIDI ${midi}: a step of ${jump} near the end`);
    // And no step at the start either (it begins at 0)
    assert.ok(Math.abs(x[0]) < 1e-3, `MIDI ${midi} starts at ${x[0]}`);
    assert.ok(x.length / SR <= M.MAX_TINE_SECONDS + 0.001);
  }
});

test('the same seed renders the same samples; another seed another click', () => {
  const a = renderTine(67, SR, 42);
  const b = renderTine(67, SR, 42);
  assert.deepEqual(a, b);
  const c = renderTine(67, SR, 43);
  assert.notDeepEqual(a, c);
  // Only the click and the tick differ: after them the tine itself is the same
  const later = Math.round(0.05 * SR);
  assert.ok(Math.abs(rms(a, later, later + 4800) - rms(c, later, later + 4800)) < 0.02);
  assert.deepEqual(renderDamperBuzz(67, SR, 5), renderDamperBuzz(67, SR, 5));
});

test("the upper modes die away much faster than the fundamental, and the low tines ring longest", () => {
  for (const midi of [COMB_LOW, 60, 67]) {
    const x = renderTine(midi, SR, midi);
    const f = tineHz(midi);
    const n = Math.round(0.03 * SR);
    const early = Math.round(0.01 * SR);
    const late = Math.round(0.11 * SR);
    const fall = (hz) => db(amplitudeAt(x, hz, early, n)) - db(amplitudeAt(x, hz, late, n));
    const fund = fall(f);
    const second = fall(f * TINE_MODES[1]);
    assert.ok(second > fund + 6, `MIDI ${midi}: the second mode falls ${second.toFixed(1)} dB in 0.1 s, the fundamental ${fund.toFixed(1)} dB`);
    if (f * TINE_MODES[2] < 9000) {
      const third = fall(f * TINE_MODES[2]);
      assert.ok(third > second, `MIDI ${midi}: the third mode falls ${third.toFixed(1)} dB, the second ${second.toFixed(1)} dB`);
    }
    // The bending modes are really there at the start (it's a tine, not a sine)
    assert.ok(db(amplitudeAt(x, f * TINE_MODES[1], 0, Math.round(0.02 * SR))) > db(amplitudeAt(x, f, 0, Math.round(0.02 * SR))) - 20);
  }
  for (let m = COMB_LOW; m < COMB_HIGH; m++) assert.ok(tineRing(m) >= tineRing(m + 1));
  assert.ok(tineRing(COMB_LOW) > 3 && tineRing(COMB_HIGH) < 1.2);
  assert.ok(renderTine(COMB_LOW, SR, 1).length > renderTine(COMB_HIGH, SR, 1).length * 3);
});

test('notes off the comb move onto it by octaves; notes on it stay', () => {
  for (const midi of COMB) assert.equal(combNote(midi), midi);
  for (let midi = 0; midi <= 127; midi++) {
    const m = combNote(midi);
    assert.ok(m >= COMB_LOW && m <= COMB_HIGH, `${midi} -> ${m}`);
    assert.equal(((m - midi) % 12 + 12) % 12, 0, `${midi} -> ${m} keeps its pitch class`);
  }
  assert.equal(combNote(36), 60);
  assert.equal(combNote(108), 96);
  assert.equal(combNote(97), 85);
  assert.equal(combNote(52), 64);
  // A comb narrower than an octave keeps to its ends
  assert.equal(combNote(50, 60, 64), 62);
  assert.ok(Number.isNaN(combNote(NaN)));
});

test("the damper's buzz is short, under the ceiling, ends on 0, and follows how loud the tine still rings", () => {
  for (const midi of [COMB_LOW, 72, COMB_HIGH]) {
    const x = renderDamperBuzz(midi, SR, midi);
    assert.ok(x.length / SR < 0.1);
    assert.ok(db(peakOf(x)) < -1);
    assert.equal(Math.abs(x[x.length - 1]), 0);
  }
  assert.equal(stillRinging(60, 0), 1);
  assert.ok(stillRinging(60, 0.1) < 1 && stillRinging(60, 0.1) > stillRinging(60, 1));
  assert.ok(Math.abs(db(stillRinging(60, tineRing(60))) + 60) < 0.01, '60 dB down when the tine has rung out');
  assert.equal(stillRinging(60, -1), 0);
});

test("a note's Hz finds its tine and keeps how far Human moved it", () => {
  const { tineOf, tineHz } = M;
  assert.deepEqual({ ...tineOf(440) }, { midi: 69, cents: 0 });
  const c4 = tineOf(tineHz(60));
  assert.equal(c4.midi, 60);
  assert.ok(Math.abs(c4.cents) < 1e-6);
  // 12 cents sharp of C2: the C4 tine, still 12 cents sharp
  const drifted = tineOf(tineHz(36, 12));
  assert.equal(drifted.midi, 60);
  assert.ok(Math.abs(drifted.cents - 12) < 1e-6);
  const flat = tineOf(tineHz(72, -40));
  assert.equal(flat.midi, 72);
  assert.ok(Math.abs(flat.cents + 40) < 1e-6);
  assert.ok(Number.isNaN(tineOf(0).midi));
  assert.ok(Number.isNaN(tineOf(NaN).midi));
});

test('plucks of one tine a few ms apart are one, whichever comes in first', () => {
  const { meetPluck, ONE_PLUCK } = M;
  assert.equal(meetPluck(undefined, 1), 'next');
  assert.equal(meetPluck(1, 1 + ONE_PLUCK), 'next');
  assert.equal(meetPluck(1, 2), 'next');
  // A chord's octaves on one tine, Human moving each its own way
  assert.equal(meetPluck(1, 1), 'join');
  assert.equal(meetPluck(1, 1.012), 'join');
  assert.equal(meetPluck(1.012, 1), 'lead');
  // Sooner by more: it rings until the later one's damper
  assert.equal(meetPluck(1.5, 1), 'under');
  assert.equal(meetPluck(1 + ONE_PLUCK, 1), 'under');
});
