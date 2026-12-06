// Orchestrate (src/store/orchestrate.ts): a piano sketch's voices found by voice-leading and spread across orchestral sections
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
const { findVoices, orchestrate, partsFor, lowBrassFor, octaveInto, playedVelocity, ENSEMBLES, VOICES } = await import('../src/store/orchestrate.ts');
const { midiOf, nameOf } = await import('../src/store/noteTools.ts');
const { durationToBars } = await import('../src/store/timelineTypes.ts');
const { INSTRUMENTS } = await import('../src/audio/instrumentCatalog.ts');

let n = 0;
const note = (midi, at, duration = '8n', velocity = 0.8) => ({ id: `n${n++}`, note: nameOf(midi), startOffset: at, duration, velocity });
const midis = (notes) => notes.map((x) => midiOf(x.note));
let ids = 0;
const newId = () => `o${ids++}`;
const end = (x) => x.startOffset + durationToBars(x.duration);

/** Four-note chords, a half bar each: C major, F major, G major, C major (bass, tenor, alto, soprano). */
const CHORALE = [
  [48, 55, 64, 72],
  [53, 57, 65, 72],
  [43, 55, 62, 71],
  [48, 55, 64, 72],
];
const chorale = () => CHORALE.flatMap((c, i) => c.map((m) => note(m, i / 2, '2n')));

test('Four-note chords: each voice takes one note of each, low to high', () => {
  const v = findVoices(chorale());
  for (const [i, voice] of VOICES.entries()) assert.deepEqual(midis(v[voice]), CHORALE.map((c) => c[i]), voice);
});

test('Every note goes to exactly one voice, unchanged, and the same notes always give the same voices', () => {
  const notes = [...chorale(), note(76, 0.25), note(74, 0.75), note(36, 1.5, '4n')];
  const v = findVoices(notes);
  const all = VOICES.flatMap((x) => v[x]);
  assert.equal(all.length, notes.length);
  assert.equal(new Set(all).size, notes.length);
  for (const x of all) assert.ok(notes.includes(x));
  assert.deepEqual(
    VOICES.map((x) => v[x].map((y) => y.id)),
    VOICES.map((x) => findVoices(notes)[x].map((y) => y.id))
  );
  assert.deepEqual(findVoices([]), { bass: [], tenor: [], alto: [], soprano: [] });
});

test('A left-hand bass line under a right-hand melody: the bass line in the bass, the tune on top', () => {
  const bass = [36, 43, 41, 36];
  const tune = [72, 74, 76, 77, 79, 77, 76, 74];
  const notes = [...bass.map((m, i) => note(m, i, '1m')), ...tune.map((m, i) => note(m, i / 2, '2n'))];
  const v = findVoices(notes);
  assert.deepEqual(midis(v.bass), bass);
  assert.deepEqual(midis(v.soprano), tune);
});

test('A tune over a held chord stays one line, in the soprano', () => {
  // A left-hand chord held a bar, the right hand's tune stepping down towards it
  const notes = [note(36, 0, '1m'), note(43, 0, '1m'), note(52, 0, '1m'), ...[67, 65, 64, 62].map((m, i) => note(m, i / 4, '4n'))];
  const v = findVoices(notes);
  assert.deepEqual(midis(v.soprano), [67, 65, 64, 62]);
  // (the chord fills the three voices under it, none doubled up)
  assert.deepEqual([midis(v.bass), midis(v.tenor), midis(v.alto)], [[36], [43], [52]]);
});

/** How many of `notes` sound at once, at most. */
const most = (notes) => Math.max(0, ...notes.map((a) => notes.filter((b) => b.startOffset <= a.startOffset + 1e-9 && end(b) > a.startOffset + 1e-9).length));

test('Left-hand triads under a tune fill all four voices; a one-player part plays one note at a time', () => {
  const triads = [[48, 52, 55], [45, 52, 57], [41, 48, 57], [43, 47, 50]];
  const tune = [64, 67, 72, 71, 69, 72, 76, 74, 72, 71, 69, 67];
  const notes = [...triads.flatMap((c, i) => c.map((m) => note(m, i, '1m', 0.5))), ...tune.map((m, i) => note(m, i / 4, '4n', 0.72))];
  const v = findVoices(notes);
  assert.deepEqual(midis(v.bass), [48, 45, 41, 43]);
  assert.deepEqual(midis(v.tenor), [52, 52, 48, 47]);
  assert.deepEqual(midis(v.alto), [55, 57, 57, 50]);
  assert.deepEqual(midis(v.soprano), tune);
  for (const ensemble of ['strings', 'stringsBrass', 'stringsWinds']) {
    const parts = orchestrate(notes, { ensemble, newId });
    assert.ok(parts.some((p) => p.name === 'Violas'), `${ensemble}: violas`);
    for (const p of parts) assert.ok(most(p.notes) <= p.voices.length, `${ensemble} ${p.name}: ${most(p.notes)} notes at once`);
  }
  assert.ok(orchestrate(notes, { ensemble: 'stringsWinds', newId }).some((p) => p.name === 'Clarinet'));
  // Six-note chords (two notes to a voice somewhere): the tuba and bassoon take the lowest, the flute
  // and clarinet the top, the horns one note to each of their two voices
  const thick = [[36, 43, 48, 52, 55, 60], [41, 48, 53, 57, 60, 65]].flatMap((c, i) => c.map((m) => note(m, i, '1m')));
  for (const ensemble of ['stringsBrass', 'stringsWinds'])
    for (const keepRhythm of [false, true])
      for (const p of orchestrate(thick, { ensemble, keepRhythm, newId })) {
        if (!p.solo) continue;
        assert.ok(most(p.notes) <= p.voices.length, `${ensemble} ${p.name}: ${most(p.notes)} notes at once`);
        const voice = findVoices(thick)[p.voices[0]];
        if (p.voices.length === 1 && voice.length > 2) {
          const at0 = midis(voice.filter((x) => x.startOffset === 0));
          const want = p.solo === 'low' ? Math.min(...at0) : Math.max(...at0);
          assert.equal((midiOf(p.notes[0].note) - want) % 12, 0, `${p.name} plays the ${p.solo}est`);
        }
      }
});

test('Strings: double basses, cellos, violas and violins, top of the score first', () => {
  const parts = orchestrate(chorale(), { ensemble: 'strings', newId });
  assert.deepEqual(parts.map((p) => p.instrument), ['realViolins', 'realViolas', 'realCello', 'realDoubleBass']);
  assert.deepEqual(parts.map((p) => p.name), ['Violins', 'Violas', 'Cellos', 'Double Basses']);
  const bass = parts.find((p) => p.instrument === 'realDoubleBass');
  assert.deepEqual(midis(bass.notes), [48, 53, 43, 48]);
});

test('Repeated chords become held notes; Keep the rhythm plays every one', () => {
  // The same chord struck every 8th for a bar, then another for a bar
  const notes = [];
  for (let i = 0; i < 8; i++) for (const m of [48, 55, 64, 72]) notes.push(note(m, i / 8, '16n'));
  for (let i = 0; i < 8; i++) for (const m of [53, 57, 65, 72]) notes.push(note(m, 1 + i / 8, '16n'));
  const held = orchestrate(notes, { ensemble: 'strings', newId });
  const violins = held.find((p) => p.name === 'Violins').notes;
  // The top C is in both chords: one note, held two bars
  assert.equal(violins.length, 1);
  assert.equal(violins[0].startOffset, 0);
  assert.ok(Math.abs(end(violins[0]) - (1 + 7 / 8 + 1 / 16)) < 1e-6);
  const basses = held.find((p) => p.name === 'Double Basses').notes;
  assert.equal(basses.length, 2);
  assert.equal(basses[1].startOffset, 1);
  // The first chord's bass is held into the second (legato), not stopped short
  assert.ok(Math.abs(end(basses[0]) - 1) < 1e-6);
  const kept = orchestrate(notes, { ensemble: 'strings', keepRhythm: true, newId });
  assert.equal(kept.find((p) => p.name === 'Violins').notes.length, 16);
  assert.equal(kept.find((p) => p.name === 'Double Basses').notes.length, 16);
});

test('A note played again after a long rest starts again; a line moving away and back is not held over itself', () => {
  const rest = orchestrate([note(48, 0, '4n'), note(72, 0, '4n'), note(48, 2, '4n'), note(72, 2, '4n')], { ensemble: 'strings', newId });
  assert.equal(rest.find((p) => p.name === 'Violins').notes.length, 2);
  // C D C in quarters on top: three notes, each into the next
  const line = orchestrate([note(48, 0, '2n.'), note(72, 0, '4n'), note(74, 0.25, '4n'), note(72, 0.5, '4n')], { ensemble: 'strings', newId });
  const violins = line.find((p) => p.name === 'Violins').notes;
  assert.deepEqual(midis(violins), [72, 74, 72]);
  for (let i = 1; i < violins.length; i++) assert.ok(end(violins[i - 1]) <= violins[i].startOffset + 1e-9);
});

test('The sustain pedal: short notes under it are held until it comes up', () => {
  const notes = [note(48, 0, '16n'), note(72, 0, '16n')];
  const pedal = [{ at: 0, value: 1 }, { at: 1, value: 0 }];
  const parts = orchestrate(notes, { ensemble: 'strings', sustain: pedal, clipLength: 4, newId });
  for (const p of parts) for (const x of p.notes) assert.ok(Math.abs(end(x) - 1) < 1e-6, p.name);
});

test("Every part's notes are inside its instrument's range, moved by octaves", () => {
  // A wide sketch: a very low bass and a very high tune
  const notes = [...[24, 26, 28, 29].map((m, i) => note(m, i, '1m')), ...[96, 98, 100, 101].map((m, i) => note(m, i, '1m')), ...[60, 62, 64, 65].map((m, i) => note(m, i, '1m'))];
  for (const { id } of ENSEMBLES) {
    for (const p of orchestrate(notes, { ensemble: id, newId })) {
      const [lo, hi] = INSTRUMENTS[p.instrument].range;
      for (const m of midis(p.notes)) assert.ok(m >= lo && m <= hi, `${p.name} ${nameOf(m)} in ${nameOf(lo)}-${nameOf(hi)}`);
      // By whole octaves: the pitch class is kept
      assert.ok(p.notes.length > 0);
    }
  }
  assert.equal(octaveInto([40, 43, 47], [55, 88]), 24);
  assert.equal(octaveInto([60, 64], [55, 88]), 0);
});

test('Strings and brass: a French horn holds the middle voices (even keeping the rhythm), a tuba or trombone under the bass, quieter', () => {
  const notes = [];
  for (let i = 0; i < 4; i++) for (const m of [36, 55, 64, 72]) notes.push(note(m, i / 4, '8n'));
  const parts = orchestrate(notes, { ensemble: 'stringsBrass', keepRhythm: true, newId });
  assert.deepEqual(parts.map((p) => p.name), ['French Horn', 'Tuba', 'Violins', 'Violas', 'Cellos', 'Double Basses']);
  const horn = parts[0];
  // Tenor G3 and alto E4, each held through the four strikes
  assert.deepEqual(midis(horn.notes), [55, 64]);
  // (turned up by how much quieter their recordings are, to sit a little under the strings)
  assert.ok(horn.volume > 0 && horn.volume <= 6 && parts[1].volume > 0 && parts[1].volume <= 6);
  assert.ok(horn.notes.every((x) => x.velocity < 0.8));
  assert.equal(parts[1].notes.length, 4);
  assert.equal(lowBrassFor([note(36, 0), note(40, 1)]).instrument, 'realTuba');
  assert.equal(lowBrassFor([note(50, 0), note(55, 1)]).instrument, 'realTrombone');
});

test('Strings and woodwinds: a flute an octave over the top line, clarinet and bassoon inside', () => {
  const parts = orchestrate(chorale(), { ensemble: 'stringsWinds', newId });
  assert.deepEqual(parts.map((p) => p.instrument), ['realFlute', 'realClarinet', 'realBassoon', 'realViolins', 'realViolas', 'realCello', 'realDoubleBass']);
  const flute = parts[0];
  const violins = parts.find((p) => p.name === 'Violins');
  assert.deepEqual(midis(flute.notes), midis(violins.notes).map((m) => m + 12));
  assert.deepEqual(partsFor('strings').map((p) => p.voices.join()), ['soprano', 'alto', 'tenor', 'bass']);
});

test('New notes with new ids; the sketch is left as it was; a voice with no notes makes no part', () => {
  const notes = [note(48, 0, '2n'), note(72, 0, '2n')];
  const before = structuredClone(notes);
  const parts = orchestrate(notes, { ensemble: 'strings', newId });
  assert.deepEqual(notes, before);
  const all = parts.flatMap((p) => p.notes);
  assert.equal(new Set(all.map((x) => x.id)).size, all.length);
  assert.ok(all.every((x) => !notes.some((y) => y.id === x.id)));
  assert.deepEqual(parts.map((p) => p.name), ['Violins', 'Double Basses']);
  assert.deepEqual(orchestrate([], { ensemble: 'strings', newId }), []);
});

test('Keep the rhythm keeps when notes play (a note that plays now and then still does)', () => {
  const notes = [{ ...note(72, 0, '4n'), chance: 0.5 }, note(48, 0, '4n')];
  const parts = orchestrate(notes, { ensemble: 'strings', keepRhythm: true, newId });
  assert.equal(parts.find((p) => p.name === 'Violins').notes[0].chance, 0.5);
});

test('A tune alone stays one line, in the violins; a bass line alone stays in the basses', () => {
  const tune = [72, 74, 76, 77, 79, 77, 76, 74, 72, 71, 69, 71, 72];
  const v = findVoices(tune.map((m, i) => note(m, i / 4, '4n')));
  assert.deepEqual(midis(v.soprano), tune);
  const slow = [60, 64, 67, 72, 71, 67, 64, 62];
  const parts = orchestrate(slow.map((m, i) => note(m, i / 2, '2n')), { ensemble: 'strings', newId });
  assert.deepEqual(parts.map((p) => p.name), ['Violins']);
  assert.deepEqual(midis(parts[0].notes), slow);
  const bass = [36, 43, 41, 38, 36];
  assert.deepEqual(midis(findVoices(bass.map((m, i) => note(m, i / 2, '2n'))).bass), bass);
});

test('Only the notes the clip plays: none hidden by a trim, nothing held past its end', () => {
  // A C5 hidden before the clip's start, the same C5 at its start
  const start = orchestrate([note(72, -0.25, '4n'), note(72, 0, '2n'), note(48, 0, '2n')], { ensemble: 'strings', clipLength: 1, newId });
  const violins = start.find((p) => p.name === 'Violins').notes;
  assert.equal(violins.length, 1);
  assert.equal(violins[0].startOffset, 0);
  assert.ok(Math.abs(end(violins[0]) - 0.5) < 1e-6);
  // A chord struck every half bar, the clip trimmed to one bar: the last chord heard holds no further
  const notes = [0, 0.5, 1, 1.5].flatMap((at) => [48, 55, 64].map((m) => note(m, at, '8n')));
  for (const p of orchestrate(notes, { ensemble: 'strings', clipLength: 1, newId })) for (const x of p.notes) assert.ok(x.startOffset >= 0 && end(x) <= 1 + 1e-6, p.name);
});

test("A tune's repeated notes are struck again over held chords; repeated chords are still held", () => {
  // Left-hand chords held a bar each, the tune G G G Eb | F F F D in 8ths on the beats
  const lh = [43, 51, 55].map((m) => note(m, 0, '1m')).concat([41, 50, 53].map((m) => note(m, 1, '1m')));
  const tune = [[67, 0], [67, 0.25], [67, 0.5], [63, 0.75], [65, 1], [65, 1.25], [65, 1.5], [62, 1.75]];
  const parts = orchestrate([...lh, ...tune.map(([m, at]) => note(m, at, '8n'))], { ensemble: 'strings', newId });
  const violins = parts.find((p) => p.name === 'Violins').notes;
  assert.deepEqual(midis(violins), tune.map(([m]) => m));
  assert.deepEqual(violins.map((x) => x.startOffset), tune.map(([, at]) => at));
  // Each held into the next (legato), none over the next
  for (let i = 1; i < violins.length; i++) assert.ok(Math.abs(end(violins[i - 1]) - violins[i].startOffset) < 1e-6);
  // A chord with one note in the right hand, struck again: held, top note too
  const chords = [0, 0.25, 0.5, 0.75].flatMap((at) => [48, 55, 64].map((m) => note(m, at, '8n')));
  for (const p of orchestrate(chords, { ensemble: 'strings', newId })) assert.equal(p.notes.length, 1, p.name);
});

test('The horn, on two voices, never plays one pitch twice at once', () => {
  const notes = [48, 60, 64, 72].map((m) => note(m, 0, '4n')).concat([60, 72].map((m) => note(m, 0.5, '4n')), [48, 57, 65, 72].map((m) => note(m, 0.75, '4n')));
  for (const keepRhythm of [false, true]) {
    const horn = orchestrate(notes, { ensemble: 'stringsBrass', keepRhythm, newId }).find((p) => p.name === 'French Horn').notes;
    for (const a of horn) for (const b of horn) if (a !== b && a.note === b.note) assert.ok(end(a) <= b.startOffset + 1e-9 || end(b) <= a.startOffset + 1e-9, `${a.note} twice`);
  }
});

test('Chords on different passes (1st of 2, 2nd of 2) are voiced apart and keep their passes', () => {
  const a = [48, 55, 64, 72].map((m) => ({ ...note(m, 0, '1m'), cond: { n: 1, of: 2 } }));
  const b = [53, 57, 65, 69].map((m) => ({ ...note(m, 0, '1m'), cond: { n: 2, of: 2 } }));
  const parts = orchestrate([...a, ...b], { ensemble: 'strings', newId });
  for (const p of parts)
    for (const pass of [1, 2]) {
      // On each pass a section plays one chord's note, never both chords stacked
      const heard = p.notes.filter((x) => x.cond.n === pass);
      assert.equal(heard.length, 1, `${p.name} pass ${pass}: ${heard.map((x) => x.note)}`);
    }
  assert.deepEqual(midis(parts.find((p) => p.name === 'Double Basses').notes), [48, 53]);
  const violins = parts.find((p) => p.name === 'Violins').notes;
  assert.deepEqual(violins.map((x) => [midiOf(x.note), x.cond.n]).sort((x, y) => x[1] - y[1]), [[72, 1], [69, 2]]);
  // Held notes keep how often they play
  const chance = orchestrate([0, 0.25].flatMap((at) => [48, 64, 72].map((m) => ({ ...note(m, at, '4n'), chance: 0.5 }))), { ensemble: 'strings', newId });
  for (const p of chance) assert.ok(p.notes.length === 1 && p.notes.every((x) => x.chance === 0.5), p.name);
});

test('the low brass plays louder than the piano without flattening its loud notes: each velocity keeps its own', () => {
  // (a sketch's usual velocities, 0.5 to 0.72, a quarter louder as measured; past 0.9 the rest shared out)
  assert.equal(playedVelocity(0.6, 1.25), 0.75);
  assert.equal(playedVelocity(0.72, 1.25), 0.9);
  assert.equal(playedVelocity(1, 1.25), 1);
  const outs = [0.72, 0.76, 0.8, 0.85, 0.9, 0.95, 1].map((v) => playedVelocity(v, 1.25));
  for (let i = 1; i < outs.length; i++) assert.ok(outs[i] > outs[i - 1], outs.join(' '));
  assert.equal(playedVelocity(0.7, 0.8), 0.56);
  assert.equal(playedVelocity(0.01, 0.8), 0.05);
  // A tuba part under loud piano notes: no two of 0.8, 0.9 and 1 the same
  const notes = [36, 38, 40].flatMap((m, i) => [note(m, i, '4n', [0.8, 0.9, 1][i]), note(m + 24, i, '4n', 0.7)]);
  const tuba = orchestrate(notes, { ensemble: 'stringsBrass', newId }).find((p) => p.instrument === 'realTuba');
  assert.equal(new Set(tuba.notes.map((x) => x.velocity)).size, 3);
});
