// Split hands (src/store/splitHands.ts): a piano part's left and right hands, at a note or by following the hands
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
const { splitAtPitch, splitByHands, splitHands, suggestSplitPoint, MIDDLE_C } = await import('../src/store/splitHands.ts');
const { midiOf, nameOf } = await import('../src/store/noteTools.ts');

let n = 0;
const note = (midi, at, duration = '8n') => ({ id: `n${n++}`, note: nameOf(midi), startOffset: at, duration, velocity: 0.8 });
const pitches = (list) => list.map((x) => midiOf(x.note)).sort((a, b) => a - b);

/** Left plus right is the input: every note once, the same objects, each side in the input's order. */
function assertWhole(input, { left, right }) {
  assert.equal(left.length + right.length, input.length);
  const ids = [...left, ...right].map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length, 'no note twice');
  assert.deepEqual([...ids].sort(), input.map((x) => x.id).sort());
  for (const side of [left, right]) {
    for (const x of side) assert.ok(input.includes(x), 'the same note objects');
    const at = side.map((x) => input.indexOf(x));
    assert.deepEqual(at, [...at].sort((a, b) => a - b), 'in the order they came');
  }
}

/** Two bars of a broken-chord left hand (C3 G3 E3 G3 in 8ths) under a melody in quarters. */
function brokenChordsUnderMelody() {
  const lh = [];
  const pattern = [48, 55, 52, 55];
  for (let i = 0; i < 16; i++) lh.push(note(pattern[i % 4], i / 8));
  const melody = [72, 74, 76, 77, 79, 77, 76, 74].map((m, i) => note(m, i / 4, '4n'));
  // Shuffled together, as notes come out of the piano roll
  return { lh, melody, all: [melody[3], ...lh.slice(0, 7), ...melody.slice(0, 3), ...lh.slice(7), ...melody.slice(4)] };
}

test('a broken-chord left hand under a melody splits cleanly, both ways', () => {
  const { lh, melody, all } = brokenChordsUnderMelody();
  for (const hands of [splitAtPitch(all, suggestSplitPoint(all)), splitByHands(all), splitHands(all, 'at'), splitHands(all, 'hands')]) {
    assertWhole(all, hands);
    assert.deepEqual(new Set(hands.left), new Set(lh));
    assert.deepEqual(new Set(hands.right), new Set(melody));
  }
});

test('the suggested split note sits on the widest gap between the hands', () => {
  const { all } = brokenChordsUnderMelody();
  // G3 (55) is the left hand's highest, C5 (72) the melody's lowest: the note above the gap
  assert.equal(suggestSplitPoint(all), 72);
});

test('suggestSplitPoint falls back to middle C with no clear gap, or no notes', () => {
  assert.equal(MIDDLE_C, 60);
  assert.equal(suggestSplitPoint([]), 60);
  // A scale from C3 to C5: no gap wider than a tone
  const scale = [48, 50, 52, 53, 55, 57, 59, 60, 62, 64, 65, 67, 69, 71, 72].map((m, i) => note(m, i / 8));
  assert.equal(suggestSplitPoint(scale), 60);
  // A gap only above C5 is inside the right hand
  const high = [60, 62, 64, 84, 86].map((m, i) => note(m, i / 8));
  assert.equal(suggestSplitPoint(high), 60);
});

test('a right hand that dips under middle C stays in the right hand when following the hands', () => {
  // Left hand: a low bass and fifth on every beat (C2 and G2). Right hand: a melody walking down to A3 and back
  const lh = [];
  for (let i = 0; i < 8; i++) lh.push(note(36, i / 4, '4n'), note(43, i / 4, '4n'));
  const rh = [67, 64, 62, 60, 59, 57, 59, 60].map((m, i) => note(m, i / 4, '4n'));
  const all = [...lh, ...rh];
  const hands = splitByHands(all);
  assertWhole(all, hands);
  assert.deepEqual(new Set(hands.right), new Set(rh), 'B3 and A3 stay with the melody');
  assert.deepEqual(new Set(hands.left), new Set(lh));
  // At middle C, B3, A3 and B3 would have gone to the left hand: that's what following the hands is for
  const atC = splitAtPitch(all, 60);
  assert.equal(atC.left.length, lh.length + 3);
});

test('a left hand rolling up past middle C under held right-hand chords stays in the left hand', () => {
  // Left hand: rolling 8ths C3 G3 D4 G3 (up to D4); right hand: long chords from G4 up
  const lh = [];
  for (let i = 0; i < 16; i++) lh.push(note([48, 55, 62, 55][i % 4], i / 8));
  const rh = [];
  for (let i = 0; i < 4; i++) rh.push(note(67, i / 2, '2n'), note(71, i / 2, '2n'), note(74, i / 2, '2n'));
  const all = [...rh, ...lh];
  const hands = splitByHands(all);
  assertWhole(all, hands);
  assert.deepEqual(new Set(hands.left), new Set(lh));
  assert.deepEqual(new Set(hands.right), new Set(rh));
});

test('chords wider than an octave are kept to a hand where they fit, and split where one hand cannot reach', () => {
  // A left-hand tenth (C2 G2 E3: 16 semitones) under right-hand chords
  const parts = [];
  const lh = [];
  const rh = [];
  for (let i = 0; i < 4; i++) {
    lh.push(note(36, i, '1n'), note(43, i, '1n'), note(52, i, '1n'));
    rh.push(note(67, i, '1n'), note(72, i, '1n'), note(76, i, '1n'));
  }
  parts.push(...lh, ...rh);
  const hands = splitByHands(parts);
  assertWhole(parts, hands);
  assert.deepEqual(new Set(hands.left), new Set(lh));
  assert.deepEqual(new Set(hands.right), new Set(rh));
  // A single chord three octaves wide can't be one hand: it's shared out, low to the left
  const wide = [36, 43, 48, 60, 67, 72].map((m) => note(m, 0, '1n'));
  const split = splitByHands(wide);
  assertWhole(wide, split);
  assert.ok(split.left.length && split.right.length);
  assert.ok(Math.max(...pitches(split.left)) < Math.min(...pitches(split.right)), 'the left hand below the right in one chord');
  for (const side of [split.left, split.right]) assert.ok(Math.max(...pitches(side)) - Math.min(...pitches(side)) <= 14);
});

test('an empty side, and no notes at all', () => {
  const melody = [72, 74, 76, 74, 72].map((m, i) => note(m, i / 4));
  for (const hands of [splitByHands(melody), splitAtPitch(melody, suggestSplitPoint(melody))]) {
    assertWhole(melody, hands);
    assert.equal(hands.left.length, 0);
    assert.equal(hands.right.length, 5);
  }
  const bass = [36, 38, 40, 41].map((m, i) => note(m, i / 4));
  const low = splitByHands(bass);
  assertWhole(bass, low);
  assert.equal(low.left.length, 4);
  assert.deepEqual(splitByHands([]), { left: [], right: [] });
  assert.deepEqual(splitAtPitch([], 60), { left: [], right: [] });
});

test('splitting is the same every time, whatever order the notes come in', () => {
  const { all } = brokenChordsUnderMelody();
  const a = splitByHands(all);
  const b = splitByHands(all);
  assert.deepEqual(a.left.map((x) => x.id), b.left.map((x) => x.id));
  const reversed = [...all].reverse();
  const c = splitByHands(reversed);
  assert.deepEqual(new Set(c.left.map((x) => x.id)), new Set(a.left.map((x) => x.id)));
  assert.deepEqual(splitHands(all, 'at', 60).left.map((x) => x.id), splitAtPitch(all, 60).left.map((x) => x.id));
});

test('a note name the roll cannot read counts as middle C, and is never lost', () => {
  const odd = [note(40, 0), { ...note(60, 0), note: '??' }, note(80, 0)];
  const hands = splitByHands(odd);
  assertWhole(odd, hands);
  assertWhole(odd, splitAtPitch(odd, 61));
  assert.equal(splitAtPitch(odd, 61).left.length, 2);
});
