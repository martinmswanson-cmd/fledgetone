// The Piano panel of a recorded piano's track (src/audio/samplers/pianoFeel.ts): which instruments have it, that nothing set changes nothing, the mics' tone, the mechanics' level from off to double, the soft pedal's darker, rounder, quieter notes, and that the settings are kept when a song is saved, frozen or saved as a sound.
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
const stored = new Map();
globalThis.localStorage ??= { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, String(v)), removeItem: (k) => stored.delete(k) };

const P = await import('../src/audio/samplers/pianoFeel.ts');
const { noteAttack, OPEN_CUTOFF, QUICK_ATTACK } = await import('../src/audio/samplers/velocityTone.ts');
const { INSTRUMENTS, INSTRUMENT_KEYS } = await import('../src/audio/instrumentCatalog.ts');
const { serializeProject, parseProject } = await import('../src/store/project.ts');
const { freezeFingerprint } = await import('../src/store/freeze.ts');
const { soundOf, withSound } = await import('../src/store/mySounds.ts');
const { defaultTrackFx } = await import('../src/store/timelineTypes.ts');

const track = (id, instrumentKey, extra = {}) => ({ id, name: id, color: '#fff', instrumentKey, isMuted: false, isSoloed: false, isArmed: false, volume: 0, pan: 0, eq: { low: 0, mid: 0, high: 0 }, fx: defaultTrackFx(), reverbSend: 0, delaySend: 0, ...extra });
const C4 = 261.63;
const db = (g) => 20 * Math.log10(g);

test('the recorded pianos have it, and nothing else', () => {
  const pianos = INSTRUMENT_KEYS.filter((k) => P.isRecordedPiano(INSTRUMENTS[k]));
  assert.deepEqual(new Set(pianos), new Set(['piano', 'realGrandPiano', 'realUprightPiano', 'realFeltPiano', 'realSoftGrand', 'realFeltGrand', 'realStudioGrand', 'realOldUpright']));
  // the harpsichord lets go with its own (jack) sounds, the electric piano with none
  for (const k of ['realHarpsichord', 'realElectricPiano', 'keys', 'realMarimba']) assert.equal(P.isRecordedPiano(INSTRUMENTS[k]), false, k);
});

test('nothing set: no feel at all, so the piano plays exactly as it did', () => {
  assert.equal(P.pianoFeelOf({}), undefined);
  assert.equal(P.pianoFeelOf({ ring: 4 }), undefined);
  assert.ok(P.isPlainFeel(undefined));
  assert.ok(P.isPlainFeel({ ring: 3, breathe: false }));
  assert.ok(P.isPlainFeel({ mechanics: 1 }));
  assert.ok(!P.isPlainFeel({ mechanics: 0 }));
  assert.ok(!P.isPlainFeel({ mic: 'room' }));
  assert.ok(!P.isPlainFeel({ softPedal: true }));
  assert.deepEqual(P.pianoFeelOf({ pianoMic: 'close', mechanics: 0.5, softPedal: true }), { mic: 'close', mechanics: 0.5, softPedal: true });
  assert.deepEqual(P.pianoFeelOf({ mechanics: 0 }), { mechanics: 0 });
  // A feel that changes nothing gives the very numbers the voice uses without one
  const plain = { mechanics: 1 };
  assert.equal(P.pianoLevel(plain), 1);
  assert.equal(P.mechanicsGain(plain), 1);
  for (const attack of [QUICK_ATTACK, 0.014]) for (const v of [0, 0.3, 0.7, 1]) assert.equal(P.pianoAttack(plain, attack, v), noteAttack(attack, v));
  assert.equal(P.punchAt(1, 0), 1);
});

test('mechanics: off to double, louder with a close mic and fainter with a room one', () => {
  assert.equal(P.mechanicsGain({ mechanics: 0 }), 0);
  assert.equal(P.mechanicsGain({ mechanics: 2 }), 2);
  assert.equal(P.mechanicsGain({ mechanics: 0.5 }), 0.5);
  assert.equal(P.mechanicsGain({ mechanics: 9 }), P.MECHANICS_MAX);
  assert.equal(P.mechanicsGain({ mechanics: -1 }), 0);
  assert.ok(Math.abs(db(P.mechanicsGain({ mic: 'close' })) - P.MIC_STAGES.close.keys) < 1e-9);
  assert.ok(db(P.mechanicsGain({ mic: 'close' })) > 2);
  assert.ok(db(P.mechanicsGain({ mic: 'room' })) < -2);
  assert.equal(P.mechanicsGain({ mic: 'close', mechanics: 0 }), 0);
  // the soft pedal doesn't touch the dampers (the voice plays them from the note's level before
  // pianoLevel, which alone carries the soft pedal's and the mic's own levels)
  assert.equal(P.mechanicsGain({ softPedal: true }), 1);
  assert.equal(P.mechanicsGain({ softPedal: true, mic: 'close', mechanics: 2 }), P.mechanicsGain({ mic: 'close', mechanics: 2 }));
  assert.ok(Math.abs(db(P.mechanicsGain({ mic: 'room', softPedal: true })) - P.MIC_STAGES.room.keys) < 1e-9);
});

test('the mics: close is brighter with a sharper strike, room darker, further back and in the room', () => {
  const { close, room } = P.MIC_STAGES;
  const shelf = (m) => m.filters.find((f) => f.type === 'highshelf');
  assert.ok(shelf(close).db > 0 && shelf(room).db < 0);
  // close: less of the room's boom; room: more body
  assert.ok(close.filters.some((f) => f.type === 'peaking' && f.hz < 500 && f.db < 0));
  assert.ok(room.filters.some((f) => f.type === 'peaking' && f.hz < 500 && f.db > 0));
  assert.ok(room.filters.some((f) => f.type === 'lowpass'));
  // close: the strike lifted about 3 dB at its peak, settled within a tenth of a second
  assert.ok(Math.abs(db(close.punch) - 3) < 0.2);
  assert.equal(P.punchAt(close.punch, 0), close.punch);
  assert.ok(P.punchAt(close.punch, 0.1) < 1.02);
  assert.ok(P.punchAt(close.punch, 0.01) < close.punch && P.punchAt(close.punch, 0.01) > 1);
  assert.equal(P.punchAt(close.punch, -1), close.punch);
  // room: no lift, the strike comes in a little slower, a little quieter, with the stage around it
  assert.equal(room.punch, 1);
  assert.ok(P.pianoAttack({ mic: 'room' }, QUICK_ATTACK, 1) >= 0.008);
  assert.equal(P.pianoAttack({ mic: 'close' }, QUICK_ATTACK, 1), QUICK_ATTACK);
  assert.ok(db(P.pianoLevel({ mic: 'room' })) < -1);
  assert.ok(room.stage < -6 && room.stage > -15);
  assert.equal(close.stage, undefined);
  for (const m of P.PIANO_MICS) for (const f of P.MIC_STAGES[m].filters) assert.ok(f.hz > 20 && f.hz < 20000);
});

test('the soft pedal: about 2 dB quieter, darker at every velocity, a rounder strike', () => {
  assert.ok(Math.abs(db(P.pianoLevel({ softPedal: true })) + 2) < 1e-9);
  // close and soft: the two levels add
  assert.ok(Math.abs(db(P.pianoLevel({ softPedal: true, mic: 'room' })) - (-2 + P.MIC_STAGES.room.level)) < 1e-9);
  let last = Infinity;
  for (let v = 1; v >= 0; v -= 0.05) {
    const c = P.softPedalCutoff(v, C4);
    // darker even played hard (about an octave under the open filter), never brighter for a softer note
    assert.ok(c < OPEN_CUTOFF * 0.6, `${v}: ${c}`);
    assert.ok(c <= last + 1e-9);
    assert.ok(c >= 2500 - 1e-9);
    last = c;
  }
  assert.ok(P.softPedalCutoff(0.2, C4) < 4000);
  // a high note keeps its own fundamental and a couple of harmonics
  assert.ok(P.softPedalCutoff(0, 2093) >= 3 * 2093);
  for (const attack of [QUICK_ATTACK, 0.014])
    for (const v of [0, 0.3, 0.7, 1]) {
      const soft = P.pianoAttack({ softPedal: true }, attack, v);
      const extra = soft - noteAttack(attack, v);
      assert.ok(extra >= P.SOFT_ROUND_HARD - 1e-12 && extra <= P.SOFT_ROUND_SOFT + 1e-12, `${attack} at ${v}`);
    }
  // still rounder the softer it's played
  assert.ok(P.pianoAttack({ softPedal: true }, QUICK_ATTACK, 0) > P.pianoAttack({ softPedal: true }, QUICK_ATTACK, 1));
});

test('saved and opened; anything odd in a file is repaired; older songs have none of it', () => {
  const p = {
    name: 'Piano', bpm: 80, swing: 0, loopRegion: { inBar: 1, outBar: 5, enabled: false }, clips: [],
    tracks: [
      track('a', 'realGrandPiano', { pianoMic: 'close', mechanics: 1.5, softPedal: true }),
      track('b', 'realFeltPiano', { pianoMic: 'room', mechanics: 0 }),
      track('c', 'realUprightPiano', { pianoMic: 'far', mechanics: 7, softPedal: 'yes' }),
      track('d', 'realStudioGrand', { mechanics: -2 }),
      track('old', 'piano'),
    ],
  };
  const back = parseProject(JSON.parse(JSON.stringify(serializeProject(p))));
  const [a, b, c, d, old] = back.tracks;
  assert.deepEqual([a.pianoMic, a.mechanics, a.softPedal], ['close', 1.5, true]);
  assert.deepEqual([b.pianoMic, b.mechanics, b.softPedal], ['room', 0, undefined]);
  assert.deepEqual([c.pianoMic, c.mechanics, c.softPedal], [undefined, 2, undefined]);
  assert.equal(d.mechanics, 0);
  for (const k of ['pianoMic', 'mechanics', 'softPedal']) assert.ok(!(k in old), k);
});

test('a frozen piano goes out of date when its Piano panel changes; a saved sound keeps it', () => {
  const t = track('p', 'realGrandPiano');
  const all = { tracks: [t], clips: [], bpm: 100, swing: 0 };
  const before = freezeFingerprint(t, all);
  for (const change of [{ pianoMic: 'room' }, { mechanics: 0 }, { softPedal: true }]) {
    const u = { ...t, ...change };
    assert.notEqual(freezeFingerprint(u, { ...all, tracks: [u] }), before, JSON.stringify(change));
  }
  const s = soundOf(track('p', 'realSoftGrand', { pianoMic: 'close', mechanics: 0.4, softPedal: true }));
  assert.deepEqual([s.pianoMic, s.mechanics, s.softPedal], ['close', 0.4, true]);
  // a sound without them takes them off the track it goes on
  const onto = withSound(track('q', 'realGrandPiano', { pianoMic: 'room', softPedal: true }), soundOf(track('x', 'realGrandPiano')));
  assert.equal(onto.pianoMic, undefined);
  assert.equal(onto.softPedal, undefined);
});
