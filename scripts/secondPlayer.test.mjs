// A second player of a track (src/store/secondPlayer.ts): Split hands' left hand, its sound, knobs and Glue record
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

const { secondPlayer, glueWithSecond, listenersOf } = await import('../src/store/secondPlayer.ts');
const { applyGlue, removeGlue } = await import('../src/store/glueMix.ts');
const { defaultTrackFx } = await import('../src/store/timelineTypes.ts');

const track = (id, instrumentKey, extra = {}) => ({ id, name: id, color: '#fff', instrumentKey, isMuted: false, isSoloed: false, isArmed: false, volume: 0, pan: 0, eq: { low: 0, mid: 0, high: 0 }, fx: defaultTrackFx(), reverbSend: 0, delaySend: 0, ...extra });
const clip = (trackId, notes, chord = false) => ({
  id: 'c' + trackId,
  trackId,
  name: 'c',
  startBar: 1,
  lengthBars: 4,
  isSelected: false,
  notes: notes.map((note, i) => ({ id: trackId + i, note, startOffset: chord ? Math.floor(i / 3) * 0.25 : i * 0.125, duration: '8n', velocity: 0.8 })),
});
let buses = 0;
const newBus = (name) => track('bus' + ++buses, 'bus', { name });
const only = (t, fields) => Object.fromEntries(fields.map((f) => [f, t[f]]));

test('the second player has the same level, pan, bus, sends, automation and MIDI knobs, its plugins its own', () => {
  const from = track('piano', 'realGrandPiano', {
    volume: -4,
    pan: -0.2,
    reverbSend: 0.3,
    output: 'bus1',
    sends: [{ to: 'ret', level: 0.4 }],
    plugin: { id: 'p1', url: 'u', name: 'Inst', state: { cutoff: 0.5 } },
    pluginFx: [{ id: 'p2', url: 'v', name: 'Fx' }],
    automation: [{ param: 'volume', points: [{ time: 0, value: 0.5 }] }, { param: 'plugin:p2:mix', points: [] }],
    midiMap: [{ cc: 74, param: 'filterCutoff' }, { cc: 1, param: 'plugin:p1:cutoff' }],
  });
  const made = secondPlayer(track('lh', 'realGrandPiano', { name: 'piano LH' }), from);
  assert.equal(made.id, 'lh');
  assert.equal(made.name, 'piano LH');
  assert.deepEqual(only(made, ['volume', 'pan', 'reverbSend', 'output', 'sends']), only(from, ['volume', 'pan', 'reverbSend', 'output', 'sends']));
  assert.notEqual(made.plugin.id, 'p1', 'a plugin of its own');
  assert.deepEqual(made.plugin.state, { cutoff: 0.5 }, 'with the same knobs');
  assert.deepEqual(made.automation.map((l) => l.param), ['volume', `plugin:${made.pluginFx[0].id}:mix`], "a plugin's lane follows its copy");
  assert.deepEqual(made.midiMap, [{ cc: 74, param: 'filterCutoff' }, { cc: 1, param: `plugin:${made.plugin.id}:cutoff` }], "a MIDI knob moves both hands, a plugin's its copy");
  made.sends[0].level = 0;
  made.automation[0].points.length = 0;
  assert.equal(from.sends[0].level, 0.4, 'copies, not shared');
  assert.equal(from.automation[0].points.length, 1);
  assert.equal(secondPlayer(track('lh2', 'realGrandPiano'), track('p', 'realGrandPiano')).midiMap, undefined, 'no knobs: none');
});

test('Glue off puts both hands back alike', () => {
  const tracks = [track('kit', 'drums'), track('bass', 'realElectricBass'), track('piano', 'realGrandPiano'), track('pad', 'realStrings')];
  const clips = [
    clip('kit', ['C2', 'D2', 'F#2', 'C2', 'D2', 'F#2']),
    clip('bass', ['C2', 'G1', 'C2', 'A#1', 'C2', 'G1']),
    clip('piano', ['C3', 'E3', 'G3', 'C4', 'E4', 'G4', 'F3', 'A3', 'C5'], true),
    clip('pad', ['C3', 'E3', 'G3', 'A3', 'C4', 'E4', 'F3', 'A3', 'C5'], true),
  ];
  const { tracks: glued, record } = applyGlue(tracks, clips, newBus, 'clean');
  const piano = glued.find((t) => t.id === 'piano');
  assert.ok(record.changes.some((c) => c.trackId === 'piano'), 'glue changed the piano');
  const lh = secondPlayer(track('lh', 'realGrandPiano'), piano);
  const both = glueWithSecond(record, 'piano', 'lh');
  assert.equal(both.changes.length, record.changes.length + record.changes.filter((c) => c.trackId === 'piano').length);
  assert.equal(record.changes.filter((c) => c.trackId === 'lh').length, 0, 'the record it was given is left as it was');
  const off = removeGlue([...glued, lh], both);
  const by = (id) => off.find((t) => t.id === id);
  const fields = ['pan', 'reverbSend', 'output'];
  assert.deepEqual(only(by('lh'), fields), only(by('piano'), fields));
  assert.deepEqual(by('lh').fx, by('piano').fx);
  assert.deepEqual(only(by('piano'), fields), only(tracks.find((t) => t.id === 'piano'), fields), 'as before glue');
  // Without it, the left hand would stay as glue left it
  const stuck = removeGlue([...glued, lh], record).find((t) => t.id === 'lh');
  assert.notDeepEqual(only(stuck, fields), only(by('piano'), fields));
  assert.equal(glueWithSecond(record, 'nobody', 'lh'), record, 'nothing changed there: the same record');
});

test('the tracks listening to a track: a Pump following its notes, a plugin sidechain', () => {
  const pump = (trigger, source, on = true) => ({ ...defaultTrackFx(), pump: { on, depth: 0.5, release: 200, trigger, source } });
  const tracks = [
    track('piano', 'realGrandPiano'),
    track('pad', 'realStrings', { fx: pump('track', 'piano') }),
    track('off', 'realStrings', { fx: pump('track', 'piano', false) }),
    track('other', 'realStrings', { fx: pump('track', 'bass') }),
    track('kick', 'realStrings', { fx: pump('kick', 'piano') }),
    track('fx', 'realStrings', { pluginFx: [{ id: 'q', url: 'u', name: 'Duck', sidechain: 'piano' }] }),
    track('bypassed', 'realStrings', { pluginFx: [{ id: 'r', url: 'u', name: 'Duck', sidechain: 'piano', bypass: true }] }),
  ];
  assert.deepEqual(listenersOf(tracks, 'piano'), ['pad', 'fx']);
  assert.deepEqual(listenersOf(tracks, 'pad'), []);
});
