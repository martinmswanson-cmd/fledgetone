// Breathing (src/store/breathe.ts, breatheSong.ts): tempo glides easing into each phrase end, a ritardando at the last,
// phrase ends from markers or rests, the V back up, and redoing it without touching the person's own tempo changes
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
const { breathe, breatheDetail, breathesAlready, editedByHand, markBreathing, phraseEndsAt, phraseEndsFromNotes } = await import('../src/store/breathe.ts');
const { breatheOptions, breatheStretch, restTrack } = await import('../src/store/breatheSong.ts');
const { barToSeconds, tempoAt } = await import('../src/audio/tempoMap.ts');
const { parseProject, serializeProject } = await import('../src/store/project.ts');
const { applyOps } = await import('../src/agent/ops.ts');
const { createStarter } = await import('../src/store/starters.ts');

const FOUR = { base: { num: 4, den: 4 }, points: [] };
let n = 0;
const id = () => `t${n++}`;

test('each 4-bar phrase eases into its end and picks up on the next downbeat', () => {
  const pts = breathe([], 100, FOUR, { from: 1, to: 9, phrase: 4, amount: 0.1 }, id);
  assert.ok(Array.isArray(pts));
  const map = { bpm: 100, points: pts };
  assert.equal(tempoAt(2, map), 100);
  assert.ok(tempoAt(4.5, map) < 100 && tempoAt(4.5, map) > 90, 'easing in the last bar');
  assert.equal(tempoAt(5, map), 100, 'back on the downbeat');
  // The last phrase slows more, over two bars
  assert.ok(tempoAt(7.5, map) < 100);
  assert.ok(tempoAt(8.9, map) < 85);
  // Longer than steady, but not by much
  const steady = barToSeconds(9, 100);
  assert.ok(barToSeconds(9, map) > steady && barToSeconds(9, map) < steady * 1.1);
});

test('phrases count measures: in 3/4, 4 measures are 3 bars', () => {
  const waltz = { base: { num: 3, den: 4 }, points: [] };
  const pts = breathe([], 120, waltz, { from: 1, to: 7, phrase: 4, amount: 0.1 }, id);
  const map = { bpm: 120, points: pts };
  assert.equal(tempoAt(4, map), 120, 'measure 5 starts at bar 4');
  assert.ok(tempoAt(3.9, map) < 120);
});

test('an existing jump after the range is kept, and a glide inside refuses', () => {
  const jump = [{ id: 'j', bar: 13, bpm: 140, ramp: false }];
  const pts = breathe(jump, { bpm: 100, points: jump }, FOUR, { from: 1, to: 9, phrase: 4, amount: 0.1 }, id);
  assert.ok(pts.some((p) => p.id === 'j'));
  const glide = [{ id: 'g', bar: 5, bpm: 120, ramp: true }];
  assert.equal(typeof breathe(glide, { bpm: 100, points: glide }, FOUR, { from: 1, to: 9, phrase: 4, amount: 0.1 }, id), 'string');
});

// What the two quick menu items' breathe() wrote before Breathe… came: it must keep writing exactly this
const LEGACY =
  '[[{"id":"t0","bar":4,"bpm":100,"ramp":false},{"id":"t1","bar":4.9375,"bpm":90,"ramp":true},{"id":"t2","bar":5,"bpm":100,"ramp":false},{"id":"t3","bar":7,"bpm":100,"ramp":false},{"id":"t4","bar":8.9375,"bpm":80,"ramp":true},{"id":"t5","bar":9,"bpm":100,"ramp":false}],' +
  '[{"id":"t0","bar":4,"bpm":100,"ramp":false},{"id":"t1","bar":4.9375,"bpm":92,"ramp":true},{"id":"t2","bar":5,"bpm":100,"ramp":false},{"id":"t3","bar":8,"bpm":100,"ramp":false},{"id":"t4","bar":8.9375,"bpm":92,"ramp":true},{"id":"t5","bar":9,"bpm":100,"ramp":false},{"id":"t6","bar":12,"bpm":100,"ramp":false},{"id":"t7","bar":12.9375,"bpm":92,"ramp":true},{"id":"t8","bar":13,"bpm":100,"ramp":false},{"id":"t9","bar":16,"bpm":100,"ramp":false},{"id":"t10","bar":16.9375,"bpm":92,"ramp":true},{"id":"t11","bar":17,"bpm":100,"ramp":false},{"id":"t12","bar":20,"bpm":100,"ramp":false},{"id":"t13","bar":20.9375,"bpm":92,"ramp":true},{"id":"t14","bar":21,"bpm":100,"ramp":false},{"id":"t15","bar":22.9375,"bpm":84,"ramp":true},{"id":"t16","bar":23,"bpm":100,"ramp":false}],' +
  '[{"id":"t0","bar":10,"bpm":97.5,"ramp":false},{"id":"t1","bar":10.9375,"bpm":83.85,"ramp":true},{"id":"t2","bar":11,"bpm":97.5,"ramp":false},{"id":"t3","bar":18,"bpm":97.5,"ramp":false},{"id":"t4","bar":18.9375,"bpm":83.85,"ramp":true},{"id":"t5","bar":19,"bpm":97.5,"ramp":false},{"id":"t6","bar":20.4375,"bpm":70.2,"ramp":true},{"id":"t7","bar":20.5,"bpm":97.5,"ramp":false}],' +
  '[{"id":"t0","bar":4,"bpm":100,"ramp":false},{"id":"t1","bar":4.9375,"bpm":88,"ramp":true},{"id":"t2","bar":5,"bpm":120,"ramp":false},{"id":"t3","bar":8,"bpm":116.81,"ramp":false},{"id":"t4","bar":8.9375,"bpm":102.79,"ramp":true},{"id":"t5","bar":9,"bpm":115.72,"ramp":false},{"id":"t6","bar":12,"bpm":112.41,"ramp":false},{"id":"t7","bar":12.9375,"bpm":98.92,"ramp":true},{"id":"t8","bar":13,"bpm":111.28,"ramp":false},{"id":"t9","bar":15,"bpm":109,"ramp":false},{"id":"t10","bar":16.9375,"bpm":82.84,"ramp":true},{"id":"t11","bar":17,"bpm":106.66,"ramp":false},{"id":"k","bar":30,"bpm":90,"ramp":true}],' +
  '[{"id":"t0","bar":4,"bpm":120,"ramp":false},{"id":"t1","bar":4.9375,"bpm":108,"ramp":true},{"id":"t2","bar":5,"bpm":120,"ramp":false},{"id":"t3","bar":7.25,"bpm":120,"ramp":false},{"id":"t4","bar":7.9375,"bpm":108,"ramp":true},{"id":"t5","bar":8,"bpm":120,"ramp":false},{"id":"t6","bar":10.625,"bpm":120,"ramp":false},{"id":"t7","bar":11.4375,"bpm":108,"ramp":true},{"id":"t8","bar":11.5,"bpm":120,"ramp":false},{"id":"t9","bar":14.125,"bpm":120,"ramp":false},{"id":"t10","bar":14.9375,"bpm":108,"ramp":true},{"id":"t11","bar":15,"bpm":120,"ramp":false},{"id":"t12","bar":17.625,"bpm":120,"ramp":false},{"id":"t13","bar":18.4375,"bpm":108,"ramp":true},{"id":"t14","bar":18.5,"bpm":120,"ramp":false},{"id":"t15","bar":19.9375,"bpm":96,"ramp":true},{"id":"t16","bar":20,"bpm":120,"ramp":false}],' +
  '[{"id":"t0","bar":2,"bpm":120,"ramp":false},{"id":"t1","bar":2.9375,"bpm":108,"ramp":true},{"id":"t2","bar":3,"bpm":120,"ramp":false}]]';

test('with only the four original options, it writes exactly what it always did', () => {
  const MIXED = { base: { num: 4, den: 4 }, points: [{ id: 'm', bar: 5, num: 3, den: 4 }, { id: 'm2', bar: 8, num: 7, den: 8 }] };
  const own = [{ id: 'j', bar: 5, bpm: 120, ramp: false }, { id: 'k', bar: 30, bpm: 90, ramp: true }];
  const cases = [
    [[], 100, FOUR, { from: 1, to: 9, phrase: 4, amount: 0.1 }],
    [[], 100, FOUR, { from: 1, to: 23, phrase: 4, amount: 0.08 }],
    [[], 97.5, FOUR, { from: 3, to: 20.5, phrase: 8, amount: 0.14 }],
    [own, { bpm: 100, points: own }, FOUR, { from: 1, to: 17, phrase: 4, amount: 0.12 }],
    [[], 120, MIXED, { from: 1, to: 20, phrase: 4, amount: 0.1 }],
    [[], 120, FOUR, { from: 2, to: 3, phrase: 4, amount: 0.1 }],
  ];
  const out = cases.map(([p, t, m, o]) => {
    let k = 0;
    return breathe(p, t, m, o, () => `t${k++}`);
  });
  assert.equal(JSON.stringify(out), LEGACY);
});

const V = { from: 1, to: 9, phrase: 4, amount: 0.1, recover: 1 };

test('gliding back: slowest on the downbeat, then back up over the first beat, a V', () => {
  const pts = breathe([], 100, FOUR, V, id);
  const at5 = pts.find((p) => p.bar === 5);
  assert.deepEqual([at5.bpm, at5.ramp], [90, true], 'the downbeat is the slow tempo, glided into');
  const back = pts.find((p) => p.bar === 5.25);
  assert.deepEqual([back.bpm, back.ramp], [100, true], 'a glide back to the old tempo over the first beat');
  assert.ok(pts.every((p) => p.source === 'breathe'), 'every point it wrote is marked');
  const map = { bpm: 100, points: pts };
  assert.equal(tempoAt(4, map), 100);
  assert.ok(tempoAt(4.5, map) < 100 && tempoAt(4.5, map) > 90, 'down...');
  assert.equal(tempoAt(5, map), 90, '...to the bottom of the V on the downbeat...');
  assert.ok(tempoAt(5.125, map) > 90 && tempoAt(5.125, map) < 100, '...and back up');
  assert.equal(tempoAt(5.25, map), 100);
  assert.equal(tempoAt(7, map), 100, 'steady again until the last phrase eases');
  // The last phrase is a ritardando into the end, and glides back after it too
  assert.equal(tempoAt(9, map), 80);
  assert.equal(tempoAt(9.25, map), 100);
  // In 6/8 a beat is an eighth note
  const jig = { base: { num: 6, den: 8 }, points: [] };
  const six = breathe([], 120, jig, { ...V, to: 7 }, id);
  assert.ok(six.some((p) => Math.abs(p.bar - (1 + 4 * 0.75 + 0.125)) < 1e-9 && p.bpm === 120 && p.ramp), 'back up an eighth note after the downbeat');
});

test('the ease takes half a measure to two, and the ritardando can be left off', () => {
  const held = (o) => breathe([], 100, FOUR, { from: 1, to: 9, phrase: 4, amount: 0.1, ...o }, id).filter((p) => !p.ramp && p.bpm === 100).map((p) => p.bar);
  assert.deepEqual(held({ easeBars: 0.5 }).slice(0, 2), [4.5, 5]);
  assert.deepEqual(held({ easeBars: 2 }).slice(0, 2), [3, 5]);
  const plain = breathe([], 100, FOUR, { from: 1, to: 9, phrase: 4, amount: 0.1, ritardando: false }, id);
  const map = { bpm: 100, points: plain };
  assert.equal(tempoAt(7.5, map), 100, 'no longer ease into the last phrase');
  assert.ok(Math.abs(tempoAt(8.9375, map) - 90) < 1e-9, 'and no deeper than the others');
});

test('phrase ends at section markers, on measure lines, two measures apart at least', () => {
  assert.deepEqual(phraseEndsAt([5.1, 13, 14, 2, 30], 1, 21, FOUR), [5, 13]);
  const song = {
    clips: [{ id: 'c', trackId: 'p', name: '', startBar: 1, lengthBars: 24, notes: [], isSelected: false }],
    tracks: [],
    markers: [{ id: 'a', name: 'Verse', anchor: 'bar', bar: 9, seconds: 0 }, { id: 'b', name: 'Hit', anchor: 'time', bar: 13, seconds: 0 }, { id: 'c', name: 'Chorus', anchor: 'bar', bar: 17, seconds: 0 }],
    loopRegion: { inBar: 1, outBar: 5, enabled: false },
    selectedTrackId: null,
  };
  const opts = breatheOptions(song, FOUR, { phrase: 4, amount: 0.1, ends: 'markers', recover: 0 });
  assert.deepEqual(opts.ends, [9, 17], 'the section markers, not the hit point locked to time');
  const out = breatheDetail([], 100, FOUR, opts, id);
  assert.deepEqual(out.ends, [9, 17, 25]);
  const map = { bpm: 100, points: out.points };
  assert.ok(tempoAt(8.5, map) < 100 && tempoAt(4.5, map) === 100, 'eases into the marker, not every 4 measures');
  assert.equal(typeof breatheOptions({ ...song, markers: [] }, FOUR, { phrase: 4, amount: 0.1, ends: 'markers' }), 'string', 'no markers: says so');
});

/** Quarter notes from `a` to `b` (song bars). */
const quarters = (a, b) => Array.from({ length: Math.round((b - a) * 4) }, (_, i) => ({ startOffset: a + i / 4, duration: '4n' }));

test('phrase ends where the music rests', () => {
  // A phrase to 4.5, a rest, the next from 5; a pickup an eighth before bar 9; a quarter rest mid-measure; legato to the end
  const notes = [...quarters(1, 4.5), ...quarters(5, 8.5), { startOffset: 8.875, duration: '8n' }, ...quarters(9, 10.25), ...quarters(10.5, 17)];
  assert.deepEqual(phraseEndsFromNotes(notes, 1, 17, FOUR), [5, 9]);
  // A melody track's rests, not the drums' or a muted pad's; the selected melody alone when it's selected
  const clip = (cid, trackId, list) => ({ id: cid, trackId, name: '', startBar: 1, lengthBars: 16, notes: list.map((x, i) => ({ id: `${cid}${i}`, note: 'C4', velocity: 0.8, ...x, startOffset: x.startOffset - 1 })), isSelected: false });
  const track = (tid, instrumentKey, more = {}) => ({ id: tid, name: tid, instrumentKey, isMuted: false, ...more });
  const song = {
    clips: [clip('m', 'lead', notes), clip('d', 'drums', quarters(1, 17)), clip('p', 'pad', quarters(1, 17))],
    tracks: [track('lead', 'piano'), track('drums', 'drums'), track('pad', 'strings', { isMuted: true })],
    markers: [],
    loopRegion: { inBar: 1, outBar: 5, enabled: false },
    selectedTrackId: null,
  };
  assert.deepEqual(breatheOptions(song, FOUR, { phrase: 4, amount: 0.1, ends: 'rests' }).ends, [5, 9]);
  assert.equal(restTrack(song), null);
  const held = { ...song, tracks: [track('lead', 'piano'), track('drums', 'drums'), track('pad', 'strings')] };
  assert.equal(typeof breatheOptions(held, FOUR, { phrase: 4, amount: 0.1, ends: 'rests' }), 'string', 'a pad holding through: no rests');
  assert.deepEqual(breatheOptions({ ...held, selectedTrackId: 'lead' }, FOUR, { phrase: 4, amount: 0.1, ends: 'rests' }).ends, [5, 9], 'the selected melody alone');
  assert.equal(restTrack({ ...held, selectedTrackId: 'lead' }).id, 'lead');
  assert.equal(restTrack({ ...held, selectedTrackId: 'drums' }), null, 'never the drums');
});

test('the quick menu items ask for the four original options only', () => {
  const song = { clips: [{ id: 'c', trackId: 't', name: '', startBar: 3, lengthBars: 8, notes: [], isSelected: false }], tracks: [], markers: [], loopRegion: { inBar: 5, outBar: 9, enabled: false }, selectedTrackId: null };
  assert.deepEqual(breatheStretch(song), { from: 1, to: 11 });
  assert.deepEqual(breatheOptions(song, FOUR, { phrase: 4, amount: 0.08 }), { from: 1, to: 11, phrase: 4, amount: 0.08 });
  assert.deepEqual(breatheStretch({ ...song, loopRegion: { ...song.loopRegion, enabled: true } }), { from: 5, to: 9 });
});

test("redoing takes out only the breathing written before, and the person's own changes stay", () => {
  const first = breathe([], 100, FOUR, { ...V, to: 13 }, id);
  const own = [{ id: 'mine-jump', bar: 20, bpm: 110, ramp: false }];
  const pts = [...first, ...own];
  assert.ok(breathesAlready(pts, 1, 13));
  assert.equal(typeof breathe(pts, { bpm: 100, points: pts }, FOUR, { ...V, to: 13, amount: 0.15 }, id), 'string', 'without Redo: says it breathes already');
  const again = breathe(pts, { bpm: 100, points: pts }, FOUR, { ...V, to: 13, amount: 0.15, replace: true }, id);
  assert.ok(again.some((p) => p.id === 'mine-jump' && p.bpm === 110 && !p.source), 'the own jump is untouched');
  assert.ok(!again.some((p) => first.some((f) => f.id === p.id)), 'none of the old breathing is left, the glide back after the last downbeat neither');
  assert.equal(tempoAt(5, { bpm: 100, points: again }), 85, 'the new depth');
  // The same as breathing the person's own points afresh
  const fresh = breathe(own, { bpm: 100, points: own }, FOUR, { ...V, to: 13, amount: 0.15 }, id);
  assert.deepEqual(again.map((p) => [p.bar, p.bpm, p.ramp]), fresh.map((p) => [p.bar, p.bpm, p.ramp]));
});

test('redoing a stretch leaves the breathing before and after it whole', () => {
  // The quick item over bars 1-17 (the store marks it), then Breathe… over 5-13 with Redo
  const quick = breathe([], 100, FOUR, { from: 1, to: 17, phrase: 4, amount: 0.08 }, id).map((p) => ({ ...p, source: 'breathe' }));
  assert.ok(breathesAlready(quick, 5, 13));
  assert.ok(!breathesAlready(quick, 17, 25), 'the jump back on bar 17 belongs to the phrase ending there');
  const redo = breathe(quick, { bpm: 100, points: quick }, FOUR, { from: 5, to: 13, phrase: 4, amount: 0.08, recover: 0, replace: true }, id);
  const map = { bpm: 100, points: redo };
  for (const bar of [6, 10, 14]) assert.equal(tempoAt(bar, map), 100, `back to tempo at bar ${bar}`);
  assert.ok(tempoAt(4.9, map) < 100 && tempoAt(16.9, map) < 100, 'the phrase ends before and after the stretch still breathe');
  // A V over 1-9, then 9-17: the V on bar 9 is the first stretch's, and stays
  const v = breathe([], 100, FOUR, { ...V }, id);
  assert.ok(!breathesAlready(v, 9, 17));
  const next = breathe(v, { bpm: 100, points: v }, FOUR, { ...V, from: 9, to: 17, replace: true }, id);
  const vmap = { bpm: 100, points: next };
  assert.equal(tempoAt(9, vmap), 80, 'the ritardando into bar 9');
  assert.equal(tempoAt(9.25, vmap), 100);
  assert.equal(tempoAt(13, vmap), 90, 'and the new stretch breathes too');
  // A later phrase easing in from the downbeat on `to`: its ease stays when the stretch before is redone
  const long = breathe([], 100, FOUR, { from: 1, to: 17, phrase: 4, amount: 0.1, recover: 0, easeBars: 2 }, id);
  const short = breathe(long, { bpm: 100, points: long }, FOUR, { from: 1, to: 13, phrase: 4, amount: 0.1, recover: 0, easeBars: 2, replace: true }, id);
  const smap = { bpm: 100, points: short };
  assert.equal(tempoAt(13, smap), 100);
  assert.ok(tempoAt(15, smap) < 100 && tempoAt(15, smap) > 80, 'still easing into bar 17');
  assert.equal(tempoAt(16.9375, smap), 80);
});

test("the quick items' breathing that took the place of the person's own tempo change stays theirs", () => {
  const own = [{ id: 'j', bar: 5, bpm: 120, ramp: false }];
  const fresh = new Set();
  const quick = breathe(own, { bpm: 100, points: own }, FOUR, { from: 1, to: 9, phrase: 4, amount: 0.08 }, () => {
    const k = id();
    fresh.add(k);
    return k;
  });
  const marked = markBreathing(quick, own, fresh);
  const on5 = marked.find((p) => p.bar === 5);
  assert.deepEqual([on5.bpm, on5.source], [120, undefined], 'their jump to 120, unmarked');
  assert.ok(marked.filter((p) => p.bar !== 5).every((p) => p.source === 'breathe'));
  const redo = breathe(marked, { bpm: 100, points: marked }, FOUR, { from: 1, to: 9, phrase: 4, amount: 0.08, recover: 0, replace: true }, id);
  assert.equal(tempoAt(6, { bpm: 100, points: redo }), 120, 'Redo breathing keeps their tempo');
});

test("breathing changed by hand becomes the person's own", () => {
  const p = { id: 'b', bar: 9, bpm: 84, ramp: true, source: 'breathe' };
  assert.equal(editedByHand(p, { ...p }).source, 'breathe', 'nothing changed: still breathing');
  for (const edit of [{ bpm: 70 }, { bar: 9.5 }, { ramp: false }]) assert.ok(!('source' in editedByHand(p, { ...p, ...edit })), JSON.stringify(edit));
  // Redo breathing then leaves the edited point as it is
  const pts = breathe([], 100, FOUR, V, id).map((x) => (x.bar === 9 ? editedByHand(x, { ...x, bpm: 70 }) : x));
  const redo = breathe(pts, { bpm: 100, points: pts }, FOUR, { ...V, replace: true }, id);
  assert.ok(redo.some((x) => x.bar === 9 && x.bpm === 70 && !x.source), 'the hand edit stays');
});

test("a phrase with the person's own tempo change in it is left alone; the rest still breathe", () => {
  const glide = [{ id: 'g0', bar: 6, bpm: 100, ramp: false }, { id: 'g', bar: 8.5, bpm: 120, ramp: true }];
  const out = breatheDetail(glide, { bpm: 100, points: glide }, FOUR, { from: 1, to: 17, phrase: 4, amount: 0.1, recover: 1 }, id);
  assert.deepEqual(out.ends, [5, 13, 17]);
  assert.deepEqual(out.skipped, [9], 'the phrase with the glide in it');
  assert.ok(out.points.some((p) => p.id === 'g' && p.bpm === 120 && p.ramp && !p.source));
  // A tempo change of their own on the downbeat: the tempo goes there as they wrote it, no V
  const jump = [{ id: 'j', bar: 9, bpm: 130, ramp: false }];
  const pts = breathe(jump, { bpm: 100, points: jump }, FOUR, { from: 1, to: 13, phrase: 4, amount: 0.1, recover: 1 }, id);
  assert.ok(pts.some((p) => p.id === 'j' && p.bpm === 130));
  assert.equal(pts.filter((p) => Math.abs(p.bar - 9) < 1e-9).length, 1);
  assert.equal(tempoAt(9.1, { bpm: 100, points: pts }), 130);
  assert.ok(tempoAt(8.9, { bpm: 100, points: pts }) < 100);
  // The quick items still refuse a glide in the stretch
  assert.equal(typeof breathe(glide, { bpm: 100, points: glide }, FOUR, { from: 1, to: 17, phrase: 4, amount: 0.1 }, id), 'string');
});

test('breathing written by Breathe stays marked through a project file and an agent edit', () => {
  const pts = breathe([], 100, FOUR, V, id);
  const song = { ...createStarter('lofi'), bpm: 100, tempoPoints: [...pts, { id: 'own', bar: 20, bpm: 90, ramp: false }] };
  const back = parseProject(JSON.parse(JSON.stringify(serializeProject(song))));
  assert.deepEqual(back.tempoPoints.map((p) => [p.bar, p.source]), song.tempoPoints.map((p) => [p.bar, p.source]));
  assert.ok(!('source' in back.tempoPoints.find((p) => p.id === 'own')), 'an own change has no mark');
  // A file from before, or a mark it doesn't know: opens, unmarked
  const odd = parseProject({ ...JSON.parse(JSON.stringify(serializeProject(song))), tempoPoints: [{ id: 'x', bar: 5, bpm: 90, ramp: true, source: 'robot' }] });
  assert.deepEqual(odd.tempoPoints, [{ id: 'x', bar: 5, bpm: 90, ramp: true }]);
  // An agent's change to the song carries the breathing through, still marked
  const out = applyOps(back, { opsVersion: 1, ops: [{ op: 'add_tempo_change', bar: 30, bpm: 95 }] }, { idBase: 'sg-test' });
  assert.ok(out.ok, JSON.stringify(out.errors));
  assert.equal(out.song.tempoPoints.filter((p) => p.source === 'breathe').length, pts.length);
});
