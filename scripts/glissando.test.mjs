// Glissando (src/store/glissando.ts): harp, piano and bell sweeps between notes, in key, at a speed in notes a second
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
const { glissando, sweepPath, pitchClassesFor, chordTones, landingStep, fitBars, defaultTop, GLISS_DEFAULTS } = await import('../src/store/glissando.ts');
const { midiOf } = await import('../src/store/noteTools.ts');
const { durationToBars } = await import('../src/store/timelineTypes.ts');
const { barToSeconds } = await import('../src/audio/tempoMap.ts');

const FOUR = { base: { num: 4, den: 4 }, points: [] };
const C_MAJOR = { root: 0, id: 'major' };
const A_MINOR = { root: 9, id: 'minor' };
let n = 0;
const id = () => `g${n++}`;
const note = (name, startOffset, velocity = 0.8, duration = '4n') => ({ id: id(), note: name, startOffset, duration, velocity });
const place = (over = {}) => ({ clipStart: 1, clipLength: 4, tempo: 120, meter: FOUR, scale: C_MAJOR, chord: [], range: [21, 108], seed: 7, ...over });
const settings = (over = {}) => ({ ...GLISS_DEFAULTS, top: 72, loose: 0, ...over });
const pcOf = (m) => ((m % 12) + 12) % 12;
const sorted = (notes) => [...notes].sort((a, b) => a.startOffset - b.startOffset);

test('a scale sweep plays every step of the key, as a pedal harp tuned to it', () => {
  assert.deepEqual(sweepPath(60, 72, pitchClassesFor('scale', C_MAJOR, [])), [60, 62, 64, 65, 67, 69, 71, 72]);
  assert.deepEqual(sweepPath(69, 57, pitchClassesFor('scale', A_MINOR, [])), [69, 67, 65, 64, 62, 60, 59, 57]);
  // White keys whatever the key; up and back through the top
  assert.deepEqual(sweepPath(62, 62, pitchClassesFor('white', A_MINOR, []), 67), [62, 64, 65, 67, 65, 64, 62]);
  // The ends are kept even when out of the set
  assert.deepEqual(sweepPath(61, 66, pitchClassesFor('scale', C_MAJOR, [])), [61, 62, 64, 65, 66]);
});

test("the chord's tones: the notes sounding there, else the key's triad on the note", () => {
  assert.deepEqual(chordTones([57, 60, 64, 72], 60, C_MAJOR), [0, 4, 9]);
  assert.deepEqual(chordTones([62], 62, C_MAJOR), [2, 5, 9], 'D minor in C major');
  assert.deepEqual(sweepPath(60, 72, pitchClassesFor('chord', C_MAJOR, [0, 4, 7])), [60, 64, 67, 72]);
});

test('up to a top note: stays in key, lands on the top note on the beat, rising into it', () => {
  const from = note('C4', 0);
  const r = glissando([from], settings({ top: 84 }), place(), id);
  assert.equal(typeof r, 'object');
  const out = sorted(r.notes);
  // Every scale note above C4 up to C6: 14 new notes (the selected C4 stays as it is)
  assert.equal(out.length, 14);
  assert.equal(r.count, 15);
  for (const x of out) assert.ok([0, 2, 4, 5, 7, 9, 11].includes(pcOf(midiOf(x.note))));
  const landing = out[out.length - 1];
  assert.equal(landing.note, 'C6');
  assert.equal(landing.startOffset, r.landing);
  assert.ok(Math.abs(r.landing * 4 - Math.round(r.landing * 4)) < 1e-9, 'on a quarter-note beat');
  // 14 steps at 20 a second is 0.7 s; at 120 BPM a beat is 0.5 s, so it lands on beat 3 (half a bar in)
  assert.equal(r.landing, 0.5);
  assert.ok(Math.abs(r.perSecond - 20) < 1e-9);
  // The velocity rises into the landing, which is a touch louder than the note it came from
  for (let i = 1; i < out.length; i++) assert.ok(out[i].velocity >= out[i - 1].velocity - 1e-9);
  assert.ok(landing.velocity > 0.8 && out[0].velocity < 0.6);
  // Pitches climb, in time order
  for (let i = 1; i < out.length; i++) assert.ok(midiOf(out[i].note) > midiOf(out[i - 1].note));
});

test('the speed is in notes a second: the same at 70 and 170 BPM', () => {
  const gapsAt = (bpm) => {
    const r = glissando([note('C4', 0)], settings({ top: 84 }), place({ tempo: bpm }), id);
    const t = sorted(r.notes).map((x) => barToSeconds(1 + x.startOffset, bpm));
    return t.slice(1).map((s, i) => s - t[i]);
  };
  for (const bpm of [70, 170]) for (const g of gapsAt(bpm)) assert.ok(Math.abs(g - 0.05) < 1e-6, `${bpm} BPM: ${g}`);
});

test('a tempo change under the sweep: still notes a second, along the tempo map', () => {
  const tempo = { bpm: 90, points: [{ id: 't', bar: 1.25, bpm: 150, ramp: true }] };
  const r = glissando([note('C4', 0)], settings({ top: 96 }), place({ tempo }), id);
  const t = sorted(r.notes).map((x) => barToSeconds(1 + x.startOffset, tempo));
  for (let i = 1; i < t.length; i++) assert.ok(Math.abs(t[i] - t[i - 1] - 0.05) < 1e-6);
});

test('between two notes: fills the run in key and lands on the second note where it is', () => {
  const a = note('E4', 0);
  const b = note('E5', 1, 0.9);
  const r = glissando([b, a], settings({ ends: 'between', speed: { kind: 'rate', perSecond: 10 } }), place(), id);
  const out = sorted(r.notes);
  assert.deepEqual(out.map((x) => x.note), ['F4', 'G4', 'A4', 'B4', 'C5', 'D5']);
  assert.equal(r.landing, 1);
  assert.equal(r.fitted, false);
  // Right before the landing, 0.1 s apart (a bar at 120 is 2 s, so the run starts late, after E4 rings)
  const last = barToSeconds(1 + out[out.length - 1].startOffset, 120);
  assert.ok(Math.abs(barToSeconds(2, 120) - last - 0.1) < 1e-9);
  assert.ok(out[0].startOffset > 0.5);
  // Rising into the second note's velocity
  assert.ok(out[out.length - 1].velocity <= 0.9 && out[out.length - 1].velocity > out[0].velocity);
  // Down works the same way
  const down = glissando([note('G5', 0), note('G4', 0.5)], settings({ ends: 'between' }), place(), id);
  assert.deepEqual(sorted(down.notes).map((x) => x.note), ['F5', 'E5', 'D5', 'C5', 'B4', 'A4']);
});

test('between two notes too close for the speed: spread over the time there is', () => {
  const r = glissando([note('C3', 0), note('C6', 0.25)], settings({ ends: 'between', speed: { kind: 'rate', perSecond: 20 } }), place(), id);
  assert.equal(r.fitted, true);
  // 21 steps in half a second
  assert.ok(Math.abs(r.perSecond - 42) < 1e-9);
  const fit = glissando([note('C4', 0), note('C5', 1)], settings({ ends: 'between', speed: { kind: 'fit', length: 'bar' } }), place(), id);
  // 7 steps over 2 s: evenly from the first note
  assert.ok(Math.abs(fit.perSecond - 3.5) < 1e-9);
  assert.ok(Math.abs(sorted(fit.notes)[0].startOffset - 1 / 7) < 1e-9);
});

test('fitted to a length: lands at the end of it, the notes spread evenly', () => {
  const r = glissando([note('C4', 0.25)], settings({ top: 72, speed: { kind: 'fit', length: 'twoBeats' } }), place(), id);
  assert.equal(r.landing, 0.75);
  const out = sorted(r.notes);
  const t = [0.25, ...out.map((x) => x.startOffset)];
  for (let i = 1; i < t.length; i++) assert.ok(Math.abs(t[i] - t[i - 1] - 0.5 / 7) < 1e-9);
  assert.equal(fitBars('bar', 1, { base: { num: 3, den: 4 }, points: [] }), 0.75);
  assert.equal(landingStep({ num: 6, den: 8 }), 3 / 8);
  assert.equal(landingStep({ num: 7, den: 8 }), 1 / 8);
});

test('down falls from the top note into the selected note where it is; up and back lands on its pitch', () => {
  const r = glissando([note('C4', 1)], settings({ top: 72, direction: 'down' }), place(), id);
  const down = sorted(r.notes);
  // The top note opens the run, the selected C4 lands it: nothing is struck with it, nothing after it
  assert.deepEqual(down.map((x) => x.note), ['C5', 'B4', 'A4', 'G4', 'F4', 'E4', 'D4']);
  assert.equal(r.landing, 1);
  assert.ok(down.every((x) => x.startOffset < 1 - 1e-9));
  // 7 steps at 20 a second: 0.35 s (0.175 of a bar at 120) before the note, the last 0.05 s before it
  assert.ok(Math.abs(down[0].startOffset - 0.825) < 1e-9);
  assert.ok(Math.abs(barToSeconds(2, 120) - barToSeconds(1 + down[down.length - 1].startOffset, 120) - 0.05) < 1e-9);
  // Fitted to a beat: it starts a beat before the note
  const beat = sorted(glissando([note('C4', 1)], settings({ top: 72, direction: 'down', speed: { kind: 'fit', length: 'beat' } }), place(), id).notes);
  assert.ok(Math.abs(beat[0].startOffset - 0.75) < 1e-9);
  // Too near the clip's start: squeezed in after it
  const tight = glissando([note('C4', 0.05)], settings({ top: 72, direction: 'down' }), place(), id);
  assert.equal(tight.fitted, true);
  assert.equal(sorted(tight.notes)[0].startOffset, 0);
  assert.match(glissando([note('C4', 0)], settings({ top: 72, direction: 'down' }), place(), id), /no room/);
  const back = sorted(glissando([note('C4', 0)], settings({ top: 67, direction: 'upDown' }), place(), id).notes);
  assert.deepEqual(back.map((x) => x.note), ['D4', 'E4', 'F4', 'G4', 'F4', 'E4', 'D4', 'C4']);
});

test('the velocity swells over the run itself, from about 45% of the target, however far apart the notes are', () => {
  const near = (a, b) => Math.abs(a - b) < 0.02;
  for (const gap of [0.5, 1, 2]) {
    const out = sorted(glissando([note('C4', 0), note('C5', gap)], settings({ ends: 'between', speed: { kind: 'rate', perSecond: 20 } }), place(), id).notes);
    assert.ok(near(out[0].velocity, 0.45 * 0.8), `${gap} bar apart: ${out[0].velocity}`);
    assert.ok(out[out.length - 1].velocity > 0.6, "rising into the second note");
  }
  // Up to a top note at 60 BPM, where the landing waits for the beat
  const up = sorted(glissando([note('C4', 0)], settings({ top: 72 }), place({ tempo: 60 }), id).notes);
  assert.ok(near(up[0].velocity, 0.45 * 0.88), `${up[0].velocity}`);
  // Down: from the top note into the selected one
  const down = sorted(glissando([note('C4', 2)], settings({ top: 72, direction: 'down' }), place(), id).notes);
  assert.ok(near(down[0].velocity, 0.45 * 0.8), `${down[0].velocity}`);
});

test('lands on the beat as the meter counts it: a dotted quarter in 6/8, an eighth after a change to 7/8', () => {
  // 16 steps (C4 to E6) at 20 a second is 0.4 of a bar at 120: the next dotted quarter is 3/4 (an eighth or quarter grid would give 1/2)
  const six = { base: { num: 6, den: 8 }, points: [] };
  const r = glissando([note('C4', 0)], settings({ top: 88 }), place({ meter: six }), id);
  assert.equal(r.count, 17);
  assert.equal(r.landing, 3 / 4);
  // Later in the clip: every landing is a whole number of dotted quarters from the measure's start
  for (const from of [0.1, 0.8, 1.3]) {
    const x = glissando([note('C4', from)], settings({ top: 84 }), place({ meter: six }), id);
    assert.ok(Math.abs(x.landing / (3 / 8) - Math.round(x.landing / (3 / 8))) < 1e-9, `${from}: ${x.landing}`);
  }
  // From beat 4 of a 4/4 bar into a 7/8 bar: it reaches 0.1 into the 7/8 bar and lands on its next eighth
  const change = { base: { num: 4, den: 4 }, points: [{ id: 'm', bar: 2, num: 7, den: 8 }] };
  const c = glissando([note('C4', 0.75)], settings({ top: 84 }), place({ meter: change }), id);
  assert.ok(Math.abs(c.landing - 1.125) < 1e-9, `${c.landing}`);
});

test('loose timing is seeded: the same seed the same notes, never out of order, the landing exact', () => {
  const run = (seed) => glissando([note('C4', 0)], settings({ top: 84, loose: 1 }), place({ seed }), () => 'x');
  assert.deepEqual(run(3), run(3));
  assert.notDeepEqual(run(3).notes, run(4).notes);
  const out = run(3).notes;
  for (let i = 1; i < out.length; i++) assert.ok(out[i].startOffset > out[i - 1].startOffset);
  assert.equal(out[out.length - 1].startOffset, run(3).landing);
  // Each note rings a little, never more than an 8th
  for (const x of out.slice(0, -1)) assert.ok(durationToBars(x.duration) <= 1 / 8 + 1e-9);
});

test('says why when there is nothing to write', () => {
  assert.equal(typeof glissando([], settings(), place(), id), 'string');
  assert.match(glissando([note('C4', 0)], settings({ ends: 'between' }), place(), id), /two notes/);
  assert.match(glissando([note('C4', 0), note('E4', 0)], settings({ ends: 'between' }), place(), id), /start together/);
  assert.match(glissando([note('C4', 0), note('D4', 1)], settings({ ends: 'between' }), place(), id), /Nothing to sweep/);
  assert.match(glissando([note('C4', 0)], settings({ top: 55 }), place(), id), /above C4/);
  assert.match(glissando([note('C4', 0)], settings({ top: 100 }), place({ range: [48, 96] }), id), /highest/);
  assert.match(glissando([note('C4', 3.75)], settings({ top: 84 }), place(), id), /past the end/);
  assert.match(glissando([note('C2', 0), note('C7', 1 / 64)], settings({ ends: 'between' }), place(), id), /too fast/);
  assert.equal(defaultTop(60, [21, 108]), 72);
  assert.equal(defaultTop(100, [21, 108]), 108);
});

test('writes no sweep on an instrument whose notes swell in, and says why', async () => {
  const { sweepBlocked } = await import('../src/store/glissando.ts');
  const { INSTRUMENTS } = await import('../src/audio/instrumentCatalog.ts');
  const glissBlocked = (key) => sweepBlocked(INSTRUMENTS[key]);
  // (the Bowed Vibraphone's first tenth of a second is 35 dB or more under its swell: a sweep of short notes can't be heard)
  assert.match(glissBlocked('realBowedVibraphone'), /swell in.*harp, piano, bells/);
  assert.match(glissBlocked('realSwells'), /swell in/);
  for (const key of ['realHarp', 'realVibraphone', 'realCrotales', 'piano', 'realStrings']) assert.equal(glissBlocked(key), null, key);
});
