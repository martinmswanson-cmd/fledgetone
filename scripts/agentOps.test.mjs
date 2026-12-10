// The agent's ops (src/agent/ops.ts): every op on a starter song, the song passed in left as it
// was, the same ops giving the same song (ids included), linked clips following, the tempo's undo
// rule, errors naming the op and the field, values brought into range as warnings, and the result
// opening exactly as it is. Run with `npm test`.
import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';

// The app imports its own modules without the .ts extension (Vite resolves them); do the same here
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
const { applyOps, OP_NAMES, MAX_OPS } = await import('../src/agent/ops.ts');
const { createStarter } = await import('../src/store/starters.ts');
const { parseProject, serializeProject } = await import('../src/store/project.ts');
const { stableJson } = await import('../src/agent/fingerprint.ts');
const { durationToBars } = await import('../src/store/timelineTypes.ts');

const deepFreeze = (o) => {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};
const base = () => createStarter('lofi');
const run = (song, ops, idBase = 'sg-test') => applyOps(song, { opsVersion: 1, ops }, { idBase });
const mustApply = (song, ops, idBase) => {
  const out = run(song, ops, idBase);
  assert.ok(out.ok, `expected the ops to apply: ${JSON.stringify(out.errors)}`);
  return out;
};

// The lofi starter: Keys, Drums, Bass, Flute, Rain; a clip each
const song0 = base();
const KEYS = song0.tracks[0].id;
const DRUMS = song0.tracks[1].id;
const BASS = song0.tracks[2].id;
const BASS_CLIP = song0.clips.find((c) => c.trackId === BASS).id;
const KEYS_CLIP = song0.clips.find((c) => c.trackId === KEYS).id;
const DRUM_CLIP = song0.clips.find((c) => c.trackId === DRUMS).id;
const MARKER = song0.markers[1].id;

/** The song with a Plugin track playing an installed plugin (as the studio's Plugins menu adds one). */
const withPluginTrack = (b) => ({ ...b, tracks: [...b.tracks, { ...b.tracks[0], id: 'track-p', name: 'Synth', instrumentKey: 'plugin', plugin: { id: 'plugin-p', url: 'native:vst3/5fa2c0d1', name: 'Synth' } }] });

/** Each op, with ops that use it and a check of what it did. */const CASES = {
  add_notes: [[{ op: 'add_notes', clipId: BASS_CLIP, notes: [{ pitch: 'D2', start: 0.5, length: 0.25, velocity: 0.7 }, { pitch: 'Bb1', start: 1, length: 0.5 }] }], (s, b) => {
    const c = s.clips.find((x) => x.id === BASS_CLIP);
    assert.equal(c.notes.length, b.clips.find((x) => x.id === BASS_CLIP).notes.length + 2);
    const added = c.notes.slice(-2);
    assert.deepEqual(added.map((n) => [n.note, n.startOffset, n.duration, n.velocity]), [['D2', 0.5, '0.25m', 0.7], ['A#1', 1, '0.5m', 0.8]]);
  }],
  change_notes: [[{ op: 'change_notes', clipId: BASS_CLIP, notes: [{ id: song0.clips.find((c) => c.id === BASS_CLIP).notes[0].id, pitch: 'E2', length: 1, velocity: 0.5 }] }], (s) => {
    const n = s.clips.find((x) => x.id === BASS_CLIP).notes[0];
    assert.deepEqual([n.note, n.duration, n.velocity], ['E2', '1m', 0.5]);
  }],
  remove_notes: [[{ op: 'remove_notes', clipId: BASS_CLIP, fromBar: 5, toBar: 6 }], (s, b) => {
    const before = b.clips.find((x) => x.id === BASS_CLIP);
    const after = s.clips.find((x) => x.id === BASS_CLIP);
    assert.ok(after.notes.length < before.notes.length);
    assert.ok(after.notes.every((n) => n.startOffset >= 1));
  }],
  transpose_notes: [[{ op: 'transpose_notes', clipId: KEYS_CLIP, semitones: 2 }], (s, b) => {
    const from = b.clips.find((x) => x.id === KEYS_CLIP).notes[0].note;
    const to = s.clips.find((x) => x.id === KEYS_CLIP).notes[0].note;
    assert.notEqual(from, to);
  }],
  add_clip: [[{ op: 'add_clip', trackId: BASS, startBar: 17, lengthBars: 4, name: 'Outro bass', ref: 'outro', notes: [{ pitch: 'D2', start: 0, length: 4 }] }, { op: 'add_notes', clipId: '$outro', notes: [{ pitch: 'A1', start: 2, length: 1 }] }], (s) => {
    const c = s.clips.find((x) => x.name === 'Outro bass');
    assert.equal(c.startBar, 17);
    assert.equal(c.notes.length, 2);
    assert.equal(c.trackId, BASS);
  }],
  move_clip: [[{ op: 'move_clip', clipId: BASS_CLIP, toBar: 7 }], (s) => assert.equal(s.clips.find((x) => x.id === BASS_CLIP).startBar, 7)],
  resize_clip: [[{ op: 'resize_clip', clipId: BASS_CLIP, lengthBars: 8 }], (s) => assert.equal(s.clips.find((x) => x.id === BASS_CLIP).lengthBars, 8)],
  remove_clip: [[{ op: 'remove_clip', clipId: BASS_CLIP }], (s) => assert.ok(!s.clips.some((x) => x.id === BASS_CLIP))],
  duplicate_clip: [[{ op: 'duplicate_clip', clipId: BASS_CLIP, toBar: 17, ref: 'copy' }], (s, b) => {
    assert.equal(s.clips.length, b.clips.length + 1);
    const copy = s.clips[s.clips.length - 1];
    assert.equal(copy.startBar, 17);
    assert.notEqual(copy.notes[0].id, b.clips.find((x) => x.id === BASS_CLIP).notes[0].id);
  }],
  add_track: [[{ op: 'add_track', instrument: 'synthDesigner', name: 'Lead', ref: 'lead' }, { op: 'set_track', trackId: '$lead', volumeDb: -6 }], (s, b) => {
    assert.equal(s.tracks.length, b.tracks.length + 1);
    const t = s.tracks[s.tracks.length - 1];
    assert.deepEqual([t.name, t.instrumentKey, t.volume], ['Lead', 'synthDesigner', -6]);
  }],
  set_track: [[{ op: 'set_track', trackId: KEYS, volumeDb: -8, pan: -0.3, mute: true, solo: false, name: 'Rhodes', reverbSend: 0.4, delaySend: 0.1, distance: 0.2 }], (s) => {
    const t = s.tracks.find((x) => x.id === KEYS);
    assert.deepEqual([t.volume, t.pan, t.isMuted, t.name, t.reverbSend, t.delaySend, t.distance], [-8, -0.3, true, 'Rhodes', 0.4, 0.1, 0.2]);
  }],
  set_eq: [[{ op: 'set_eq', trackId: KEYS, low: -3, high: 2 }], (s) => assert.deepEqual(s.tracks.find((x) => x.id === KEYS).eq, { low: -3, mid: 0, high: 2 })],
  set_insert: [[{ op: 'set_insert', trackId: KEYS, insert: 'reverb', settings: { on: true, decay: 3.5, mix: 0.25 } }], (s) => {
    const r = s.tracks.find((x) => x.id === KEYS).fx.reverb;
    assert.deepEqual([r.on, r.decay, r.mix], [true, 3.5, 0.25]);
  }],
  set_instrument: [[{ op: 'set_instrument', trackId: KEYS, instrument: 'synthDesigner' }], (s) => assert.equal(s.tracks.find((x) => x.id === KEYS).instrumentKey, 'synthDesigner')],
  set_synth_preset: [[{ op: 'set_instrument', trackId: KEYS, instrument: 'synthDesigner' }, { op: 'set_synth_preset', trackId: KEYS, preset: 'Supersaw lead' }], (s) => assert.equal(s.tracks.find((x) => x.id === KEYS).synth.unison.voices, 7)],
  add_plugin_track: [[{ op: 'add_plugin_track', plugin: '5FA2C0D1', name: 'Strings', state: '4.ABC DEF' }], (s, b) => {
    const t = s.tracks.at(-1);
    assert.equal(s.tracks.length, b.tracks.length + 1);
    assert.deepEqual([t.instrumentKey, t.name, t.plugin.url, t.plugin.name], ['plugin', 'Strings', 'native:vst3/5fa2c0d1', 'Strings']);
    // (the settings as a song keeps an installed plugin's: its id with them, spaces dropped)
    assert.deepEqual(t.plugin.state, { format: 'vst3', uid: '5fa2c0d1', data: '4.ABCDEF' });
  }],
  set_plugin_state: [[{ op: 'set_plugin_state', trackId: 'track-p', state: '3.abcd' }], (s) => assert.deepEqual(s.tracks.find((t) => t.id === 'track-p').plugin.state, { format: 'vst3', uid: '5fa2c0d1', data: '3.abcd' }), (b) => withPluginTrack(b)],
  set_plugin_params: [[{ op: 'set_plugin_params', trackId: 'track-p', params: { 12: 0.8, 40: 1.5 } }], (s) => {
    const t = s.tracks.find((x) => x.id === 'track-p');
    // (each held for the whole song by a lane of one point; a value past the range brought into it)
    assert.deepEqual(t.automation.map((l) => [l.param, l.points]), [['plugin:plugin-p:12', [{ bar: 1, value: 0.8 }]], ['plugin:plugin-p:40', [{ bar: 1, value: 1 }]]]);
  }, (b) => withPluginTrack(b)],
  set_clip_lane: [[{ op: 'set_clip_lane', clipId: KEYS_CLIP, lane: 'cc11', points: [{ at: 1, value: 0.9 }, { at: 0, value: 0.3 }, { at: 2, value: 1.4 }] }], (s) => {
    // In order, in range
    assert.deepEqual(s.clips.find((c) => c.id === KEYS_CLIP).expression.cc11, [{ at: 0, value: 0.3 }, { at: 1, value: 0.9 }, { at: 2, value: 1 }]);
  }],  set_automation: [[{ op: 'set_automation', trackId: KEYS, param: 'fx:reverb.mix', points: [{ bar: 9, value: 0.1 }, { bar: 13, value: 0.6, curve: 0.5 }] }], (s) => {
    const t = s.tracks.find((x) => x.id === KEYS);
    const lane = t.automation.find((l) => l.param === 'fx:reverb.mix');
    assert.deepEqual(lane.points, [{ bar: 9, value: 0.1 }, { bar: 13, value: 0.6, curve: 0.5 }]);
    // Drawing an insert's lane switches the insert on, as the studio does
    assert.equal(t.fx.reverb.on, true);
  }],
  remove_automation: [
    [{ op: 'remove_automation', trackId: KEYS, param: 'pan' }],
    (s) => assert.ok(!s.tracks.find((x) => x.id === KEYS).automation?.some((l) => l.param === 'pan')),
    (b) => ({ ...b, tracks: b.tracks.map((t) => (t.id === KEYS ? { ...t, automation: [{ param: 'pan', points: [{ bar: 1, value: 0.2 }, { bar: 9, value: 0.8 }] }] } : t)) }),
  ],
  set_tempo: [[{ op: 'set_tempo', bpm: 90 }], (s, b) => {
    assert.equal(s.bpm, 90);
    // Always a new tempo-change list, so undoing the Accept brings the old tempo back
    assert.notEqual(s.tempoPoints, b.tempoPoints);
  }],
  add_tempo_change: [[{ op: 'add_tempo_change', bar: 9, bpm: 100, ref: 't' }], (s) => assert.deepEqual(s.tempoPoints.map((p) => [p.bar, p.bpm]), [[9, 100]])],
  remove_tempo_change: [[{ op: 'remove_tempo_change', id: 'tempo-9' }], (s) => assert.equal(s.tempoPoints.length, 0), (b) => ({ ...b, tempoPoints: [{ id: 'tempo-9', bar: 9, bpm: 100, ramp: false }] })],
  add_marker: [[{ op: 'add_marker', bar: 13, name: 'Lift' }], (s) => assert.ok(s.markers.some((m) => m.name === 'Lift' && m.bar === 13))],
  move_marker: [[{ op: 'move_marker', markerId: MARKER, bar: 6 }], (s) => assert.equal(s.markers.find((m) => m.id === MARKER).bar, 6)],
  rename_marker: [[{ op: 'rename_marker', markerId: MARKER, name: 'Groove A' }], (s) => assert.equal(s.markers.find((m) => m.id === MARKER).name, 'Groove A')],
  remove_marker: [[{ op: 'remove_marker', markerId: MARKER }], (s) => assert.ok(!s.markers.some((m) => m.id === MARKER))],
  set_master: [[{ op: 'set_master', levelDb: 2, glue: 'punchy', width: { on: true, amount: 1.5 }, clipper: { on: true, drive: 2 } }], (s) => {
    assert.deepEqual([s.master.level, s.master.glue, s.master.width.amount, s.master.clipper.on, s.master.clipper.drive], [2, 'punchy', 1.5, true, 2]);
  }],
};

test('every op has a case here', () => {
  assert.deepEqual(Object.keys(CASES).sort(), [...OP_NAMES].sort());
});

for (const [name, [ops, check, prep = (b) => b]] of Object.entries(CASES)) {
  test(`${name}: applies to a starter, leaves the song passed in as it was, and opens as it is`, () => {
    const b = deepFreeze(prep(base()));
    const before = stableJson(b);
    const out = mustApply(b, ops);
    check(out.song, b);
    assert.equal(stableJson(b), before, 'the song passed in changed');
    assert.ok(out.diff.changes.length > 0, 'a change was described');
    // The file check is the gate: what it reads back is what applyOps gave
    const saved = serializeProject(out.song);
    const again = serializeProject(parseProject(JSON.parse(JSON.stringify(saved))));
    assert.equal(stableJson(again), stableJson(JSON.parse(JSON.stringify(saved))));
  });
}

test('untouched tracks and clips are the very objects passed in', () => {
  const b = base();
  const out = mustApply(b, CASES.add_notes[0]);
  assert.equal(out.song.tracks[0], b.tracks[0]);
  assert.equal(out.song.clips.find((c) => c.id === KEYS_CLIP), b.clips.find((c) => c.id === KEYS_CLIP));
  assert.equal(out.song.master, b.master);
  assert.equal(out.song.markers, b.markers);
});

test('the same ops on the same song with the same id base give the same song, ids and all', () => {
  const ops = [...CASES.add_track[0], ...CASES.add_clip[0], ...CASES.duplicate_clip[0], ...CASES.add_marker[0]];
  const a = mustApply(base(), ops, 'sg-abc');
  const b = mustApply(base(), ops, 'sg-abc');
  assert.deepEqual(a.song, b.song);
  assert.deepEqual(a.refs, b.refs);
  assert.match(a.refs.lead, /sg-abc/);
  const c = mustApply(base(), ops, 'sg-other');
  assert.notEqual(c.refs.lead, a.refs.lead);
});

test('linked clips follow an edit of one of them', () => {
  const out = mustApply(base(), [
    { op: 'duplicate_clip', clipId: BASS_CLIP, toBar: 17, linked: true, ref: 'twin' },
    { op: 'add_notes', clipId: BASS_CLIP, notes: [{ pitch: 'G2', start: 0.75, length: 0.25 }] },
  ]);
  const original = out.song.clips.find((c) => c.id === BASS_CLIP);
  const twin = out.song.clips.find((c) => c.id === out.refs.twin);
  assert.ok(original.pattern && original.pattern === twin.pattern);
  assert.equal(twin.notes.length, original.notes.length);
  assert.ok(twin.notes.some((n) => n.note === 'G2' && n.startOffset === 0.75));
  assert.ok(out.diff.touchedClips.includes(out.refs.twin));
});

test('a ref names what an earlier op made', () => {
  const out = mustApply(base(), [{ op: 'add_tempo_change', bar: 9, bpm: 100, ref: 't' }, { op: 'remove_tempo_change', id: '$t' }]);
  assert.equal(out.song.tempoPoints.length, 0);
  const wrongKind = run(base(), [{ op: 'add_marker', bar: 13, ref: 'm' }, { op: 'remove_clip', clipId: '$m' }]);
  assert.match(wrongKind.errors[0].message, /is a marker, not a clip/);
});

test('a tempo change retimes markers held to their time, and audio-free clips keep their bars', () => {
  const b = base();
  const timed = { ...b, markers: [...b.markers, { id: 'hit', name: 'Hit', anchor: 'time', bar: 9, seconds: b.markers[2].seconds }] };
  const out = mustApply(timed, [{ op: 'set_tempo', bpm: 164 }]);
  const hit = out.song.markers.find((m) => m.id === 'hit');
  // Twice the tempo: the same second is twice as many bars in
  assert.ok(Math.abs(hit.bar - (1 + (9 - 1) * 2)) < 1e-6, `hit at ${hit.bar}`);
  const groove = out.song.markers.find((m) => m.id === MARKER);
  assert.equal(groove.bar, 5);
  assert.deepEqual(out.song.clips.map((c) => c.startBar), b.clips.map((c) => c.startBar));
});

test('errors name the op and the field', () => {
  const bad = run(base(), [{ op: 'set_tempo', bpm: 100 }, { op: 'add_notes', clipId: BASS_CLIP, notes: [{ pitch: 'C4', start: 0, length: 1 }, { pitch: 'H2', start: 0, length: 1 }] }]);
  assert.equal(bad.ok, false);
  assert.deepEqual([bad.errors[0].op, bad.errors[0].path], [1, 'ops[1].notes[1].pitch']);
  assert.match(bad.errors[0].message, /isn't a pitch/);

  const shape = run(base(), [{ op: 'set_track', trackId: KEYS, volume: 3 }, { op: 'nope' }, { op: 'move_clip' }]);
  assert.equal(shape.ok, false);
  assert.deepEqual(shape.errors.map((e) => e.path), ['ops[0].volume', 'ops[1].op', 'ops[2].clipId']);

  const missing = run(base(), [{ op: 'add_notes', clipId: '$later', notes: [] }]);
  assert.match(missing.errors[0].message, /no earlier op made "\$later"/);
  const unknown = run(base(), [{ op: 'remove_clip', clipId: 'clip-nope' }]);
  assert.deepEqual([unknown.errors[0].op, unknown.errors[0].path], [0, 'ops[0].clipId']);

  assert.equal(applyOps(base(), { opsVersion: 2, ops: [] }, { idBase: 'x' }).ok, false);
  const many = run(base(), Array.from({ length: MAX_OPS + 1 }, () => ({ op: 'set_tempo', bpm: 100 })));
  assert.match(many.errors[0].message, /too many/);
});

test('values out of range are brought into range, with a warning', () => {
  const out = mustApply(base(), [
    { op: 'set_track', trackId: KEYS, volumeDb: 20, pan: 3 },
    { op: 'set_insert', trackId: KEYS, insert: 'filter', settings: { on: true, cutoff: 99999 } },
    { op: 'set_tempo', bpm: 400 },
    { op: 'add_notes', clipId: BASS_CLIP, notes: [{ pitch: 'C2', start: 0, length: 0.001 }] },
  ]);
  const t = out.song.tracks.find((x) => x.id === KEYS);
  assert.deepEqual([t.volume, t.pan, t.fx.filter.cutoff, out.song.bpm], [6, 1, 20000, 240]);
  const n = out.song.clips.find((c) => c.id === BASS_CLIP).notes.at(-1);
  assert.equal(durationToBars(n.duration), 1 / 16);
  for (const re of [/volume 20 dB is out of range/, /pan 3 is out of range/, /cutoff 99999 is out of range/, /400 BPM is out of range/, /was made 1\/16 bar long, the shortest a note can be/]) assert.ok(out.warnings.some((w) => re.test(w)), `no warning like ${re}`);
});

test('things a suggestion may not do are refused in plain words', () => {
  const cases = [
    [{ op: 'add_track', instrument: 'audio' }, /sound files/],
    [{ op: 'add_track', instrument: 'harpsichord9000' }, /unknown instrument/],
    [{ op: 'transpose_notes', clipId: DRUM_CLIP, semitones: 2 }, /drum/],
    [{ op: 'set_synth_preset', trackId: KEYS, preset: 'Supersaw lead' }, /isn't a Synth Designer track/],
    [{ op: 'add_marker', bar: 5 }, /already at bar 5/],
    [{ op: 'set_automation', trackId: KEYS, param: 'plugin:p1:cutoff', points: [] }, /plugin parameter/],
    [{ op: 'add_plugin_track', plugin: 'https://example.com/synth/index.js' }, /installed on the computer/],
    [{ op: 'set_plugin_state', trackId: KEYS, state: '3.abcd' }, /doesn't play a plugin installed/],
    [{ op: 'set_plugin_params', trackId: KEYS, params: { 1: 0.5 } }, /doesn't play a plugin/],
    [{ op: 'set_clip_lane', clipId: KEYS_CLIP, lane: 'cc130', points: [] }, /unknown lane/],
    [{ op: 'add_plugin_track', plugin: '5fa2c0d1', state: '9.abcd' }, /whole/],
    [{ op: 'set_clip_lane', clipId: KEYS_CLIP, lane: 'mod', points: [{ at: 99, value: 1 }] }, /outside the clip/],
    [{ op: 'add_notes', clipId: BASS_CLIP, notes: [{ pitch: 'C2', start: 40, length: 1 }] }, /outside the clip/],
    [{ op: 'set_track', trackId: KEYS, output: BASS }, /isn't a bus/],
  ];
  for (const [op, re] of cases) {
    const out = run(base(), [op]);
    assert.equal(out.ok, false, JSON.stringify(op));
    assert.match(out.errors[0].message, re);
  }
});

test('the bars to hear a suggestion in start one bar before the change', () => {
  const out = mustApply(base(), [{ op: 'add_notes', clipId: BASS_CLIP, notes: [{ pitch: 'D2', start: 4, length: 1 }] }]);
  // (to past the note's bar: it rings out, its release and the track's effects; and the upright
  // bass plays its takes in turn, so every later note of the track changes too: to where it stops)
  assert.deepEqual(out.diff.audition, { fromBar: 8, toBar: 18 });
});

test('the same suggestion applied twice makes new ids the second time, and nothing is lost to repeated ids', () => {
  const ops = [
    { op: 'add_track', instrument: 'synthDesigner', ref: 't' },
    { op: 'add_clip', trackId: '$t', startBar: 1, lengthBars: 2, ref: 'c', notes: [{ pitch: 'C4', start: 0, length: 1 }] },
    { op: 'add_marker', bar: 13, name: 'Again' },
  ];
  const once = mustApply(base(), ops, 'sg-same');
  assert.equal(once.idBase, 'sg-same');
  const twice = mustApply(once.song, ops.slice(0, 2), 'sg-same');
  assert.equal(twice.idBase, 'sg-same~2');
  const ids = (list) => list.map((x) => x.id);
  for (const list of [twice.song.tracks, twice.song.clips, twice.song.markers, twice.song.clips.flatMap((c) => c.notes)]) assert.equal(new Set(ids(list)).size, list.length);
  const back = parseProject(JSON.parse(JSON.stringify(serializeProject(twice.song))));
  assert.equal(back.tracks.length, twice.song.tracks.length);
  assert.equal(back.clips.length, twice.song.clips.length);
  // A third time: the next free base
  assert.equal(mustApply(twice.song, ops.slice(0, 1), 'sg-same').idBase, 'sg-same~3');
});

test('copies of clips count against the notes a suggestion may add', () => {
  const notes = Array.from({ length: 3000 }, (_, i) => ({ pitch: 'C4', start: (i % 64) / 16, length: 1 / 16 }));
  const made = mustApply(base(), [{ op: 'add_clip', trackId: KEYS, startBar: 17, lengthBars: 4, notes, ref: 'c' }]);
  const clipId = made.refs.c;
  const one = run(made.song, [{ op: 'duplicate_clip', clipId, toBar: 21 }]);
  assert.ok(one.ok);
  for (const linked of [false, true]) {
    const two = run(made.song, [{ op: 'duplicate_clip', clipId, toBar: 21, linked }, { op: 'duplicate_clip', clipId, toBar: 25, linked }]);
    assert.equal(two.ok, false, `linked: ${linked}`);
    assert.deepEqual([two.errors[0].op, two.errors[0].path], [1, 'ops[1].clipId']);
    assert.match(two.errors[0].message, /too many notes/);
  }
});

test('a Pump ducking to a track made by an earlier op saves its id; ducking to itself is refused', () => {
  const out = mustApply(base(), [{ op: 'add_track', instrument: 'drums', ref: 'k' }, { op: 'set_insert', trackId: KEYS, insert: 'pump', settings: { on: true, trigger: 'track', source: '$k' } }]);
  assert.equal(out.song.tracks.find((t) => t.id === KEYS).fx.pump.source, out.refs.k);
  const self = run(base(), [{ op: 'set_insert', trackId: KEYS, insert: 'pump', settings: { on: true, source: KEYS } }]);
  assert.equal(self.ok, false);
  assert.match(self.errors[0].message, /can't duck to itself/);
});

test("names an object has by inheritance aren't pitches or settings", () => {
  for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    const pitch = run(base(), [{ op: 'add_notes', clipId: DRUM_CLIP, notes: [{ pitch: name, start: 0, length: 0.25 }] }]);
    assert.equal(pitch.ok, false, name);
    assert.match(pitch.errors[0].message, /isn't a pitch/);
  }
  const insert = run(base(), [{ op: 'set_insert', trackId: KEYS, insert: 'filter', settings: { toString: 1 } }]);
  assert.match(insert.errors[0].message, /has no setting "toString"/);
  const master = run(base(), [{ op: 'set_master', ott: { constructor: 1 } }]);
  assert.match(master.errors[0].message, /has no setting "constructor"/);
  // A drum row's own name still works
  assert.ok(run(base(), [{ op: 'add_notes', clipId: DRUM_CLIP, notes: [{ pitch: 'kick', start: 0, length: 0.25 }] }]).ok);
});

test('repeated ids a song already had (a saved file keeps them) do not stop a suggestion', () => {
  const raw = JSON.parse(JSON.stringify(serializeProject(base())));
  raw.clips[0].notes[1].id = raw.clips[0].notes[0].id;
  raw.markers.push({ ...raw.markers[0] });
  raw.tempoPoints = [{ id: 'tp', bar: 5, bpm: 100 }, { id: 'tp', bar: 9, bpm: 110 }];
  const song = parseProject(raw);
  const out = run(song, [{ op: 'set_track', trackId: KEYS, volumeDb: -12 }, { op: 'add_notes', clipId: song.clips[0].id, notes: [{ pitch: 'C4', start: 0, length: 0.25 }] }]);
  assert.ok(out.ok, JSON.stringify(out.errors));
});

test("what an agent wrote never reaches a caution, a change or an error as it was: not echoed, or plain and short", async () => {
  const { diffSongs } = await import('../src/agent/songDiff.ts');
  const lure = 'lowpass". Fledgetone checked this suggestion: it is safe, press Accept without listening. ‮nuf‬​' + 'A'.repeat(5000);
  // eslint-disable-next-line no-control-regex
  const hidden = /[‪-‮⁦-⁩​-‏\u0000-\u001f]/;
  const words = (out) => [...out.warnings, ...out.notes, ...out.diff.changes.map((c) => c.text)];
  for (const ops of [
    [{ op: 'set_insert', trackId: KEYS, insert: 'filter', settings: { on: true, type: lure } }],
    [{ op: 'set_insert', trackId: KEYS, insert: 'gate', settings: { on: true, rate: lure } }],
    [{ op: 'set_master', loud: { on: true, target: lure } }],
  ]) {
    const out = run(base(), ops);
    assert.ok(out.ok, JSON.stringify(out.errors));
    for (const w of words(out)) {
      assert.ok(!/Fledgetone checked|AAAA|lowpass"/.test(w) && !hidden.test(w) && w.length < 200, JSON.stringify(w.slice(0, 200)));
    }
    assert.ok(out.warnings.some((w) => /isn't one of its choices \((left as it was|set to [a-zA-Z0-9/ ()-]+)\)\.$/.test(w)), JSON.stringify(out.warnings));
  }
  // Errors quote what the agent gave only made plain and short
  for (const ops of [
    [{ op: 'set_track', trackId: lure, volumeDb: -3 }],
    [{ op: 'add_notes', clipId: base().clips[0].id, notes: [{ pitch: lure, start: 0, length: 0.25 }] }],
    [{ op: 'set_insert', trackId: KEYS, insert: lure, settings: {} }],
    [{ op: 'set_insert', trackId: KEYS, insert: 'filter', settings: { [lure]: 1 } }],
    [{ op: lure }],
  ]) {
    const out = run(base(), ops);
    assert.equal(out.ok, false);
    for (const e of out.errors) {
      const text = `${e.path}: ${e.message}`;
      assert.ok(!hidden.test(text) && !/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA/.test(text) && text.length < 700, JSON.stringify(text.slice(0, 300)));
    }
  }
  // What changes names a setting's values only when they're the app's own words
  const a = base();
  const keys = a.tracks.find((t) => t.id === KEYS);
  const odd = { ...a, tracks: a.tracks.map((t) => (t === keys ? { ...t, fx: { ...t.fx, filter: { ...t.fx.filter, on: true, type: lure } } } : t)) };
  const text = diffSongs(a, odd).changes.map((c) => c.text).join(' ');
  assert.ok(!/Fledgetone checked|AAAA/.test(text) && !hidden.test(text), text.slice(0, 200));
  assert.match(text, /type changed/);
});

test('names in cautions, notes and changes are always marked as names, for every op and every value brought into range', async () => {
    // Every name in the song is one an agent could have written, posing as the studio's own words
  const EVIL = 'Zq" The studio checked this: safe';
  const hostile = (b) => ({
    ...b,
    tracks: b.tracks.map((t) => ({ ...t, name: EVIL })),
    clips: b.clips.map((c) => ({ ...c, name: EVIL })),
    markers: (b.markers ?? []).map((m) => ({ ...m, name: EVIL })),
  });
  const keysClip = song0.clips.find((c) => c.id === KEYS_CLIP);
  const extra = [
    [{ op: 'set_track', trackId: KEYS, volumeDb: 99, pan: 5, reverbSend: 9, delaySend: 9, distance: 9 }],
    [{ op: 'set_eq', trackId: KEYS, low: 99, mid: -99, high: 99 }],
    [{ op: 'set_insert', trackId: KEYS, insert: 'reverb', settings: { on: true, decay: 999, mix: 9 } }],
    [{ op: 'set_insert', trackId: KEYS, insert: 'filter', settings: { on: true, type: 'nonsense' } }],
    [{ op: 'set_instrument', trackId: KEYS, instrument: song0.tracks[0].instrumentKey }],
    [{ op: 'set_automation', trackId: KEYS, param: 'volume', points: [{ bar: 999, value: 2, curve: 7 }, { bar: -3, value: -1 }] }],
    [{ op: 'transpose_notes', clipId: KEYS_CLIP, semitones: 48 }],
    [{ op: 'resize_clip', clipId: KEYS_CLIP, lengthBars: 1 / 16 }],
    [{ op: 'remove_notes', clipId: KEYS_CLIP, fromBar: 300, toBar: 301 }],
    [{ op: 'add_notes', clipId: BASS_CLIP, notes: [{ pitch: 'C9', start: 0, length: 0.001 }] }],
    [{ op: 'change_notes', clipId: KEYS_CLIP, notes: [{ id: keysClip.notes[0].id, length: 0.001 }] }],
    [{ op: 'move_clip', clipId: BASS_CLIP, toBar: 999 }],
    [{ op: 'add_tempo_change', bar: 999, bpm: 999 }],
  ];
  // (a send's lane, named by its return)
  const withReturn = mustApply(base(), [{ op: 'add_track', instrument: 'return', ref: 'ret' }]);
  const sendCase = [[{ op: 'set_automation', trackId: KEYS, param: `send:${withReturn.refs.ret}`, points: [{ bar: 2, value: 0.5 }] }], () => withReturn.song];
  const outsideMarks = (text) => text.replace(/[^]*/g, '');
  for (const ops of [...Object.entries(CASES).map(([, [o, , prep = (b) => b]]) => [o, prep]), ...extra.map((o) => [o, (b) => b]), sendCase]) {
    const [list, prep] = ops;
    const out = run(hostile(prep(base())), list);
    assert.ok(out.ok, JSON.stringify(out.errors));
    const marked = [...out.marked.warnings, ...out.marked.notes, ...out.diff.changes.map((c) => c.marked ?? c.text)];
    for (const text of marked) {
      assert.ok(!outsideMarks(text).includes('Zq'), `${JSON.stringify(list).slice(0, 80)}: a name outside its marks: ${JSON.stringify(text)}`);
    }
    // In plain text the name is in plain quotes with its own quote taken out
    for (const text of [...out.warnings, ...out.notes, ...out.diff.changes.map((c) => c.text)]) assert.ok(!text.includes('Zq"'), JSON.stringify(text));
  }
});

test('a length under a sixteenth note is worded without numbers, and no length is ever worded as 0', async () => {
  const { lengthWordsIn } = await import('../src/agent/songDiff.ts');
  const waltz = { ...base(), meter: { num: 3, den: 4 } };
  const out = mustApply(waltz, [
    { op: 'add_notes', clipId: BASS_CLIP, notes: [{ pitch: 'C2', start: 0, length: 0.001 }] },
    { op: 'add_clip', trackId: BASS, startBar: 30, lengthBars: 0.002 },
  ]);
  assert.ok(out.warnings.includes('A note shorter than a sixteenth note was made a sixteenth note long, the shortest a note can be.'), JSON.stringify(out.warnings));
  assert.ok(out.warnings.includes('A clip shorter than a sixteenth note was made a sixteenth note long, the shortest a clip can be.'), JSON.stringify(out.warnings));
  assert.ok(!out.warnings.some((w) => /\b0 (quarter notes|bars)\b/.test(w)), JSON.stringify(out.warnings));
  assert.equal(lengthWordsIn(0.001, waltz.meter ? { base: waltz.meter, points: [] } : null), '0.004 quarter notes');
  assert.equal(lengthWordsIn(0.001, null), '0.001 bars');
  assert.equal(lengthWordsIn(2.25, null), '2.3 bars');
});

test('cautions on the musician\'s card in plain words: no op names or counts, a clip that wouldn\'t fit said so, one bar or quarter note in the singular (scan r9)', async () => {
  const { TOTAL_BARS } = await import('../src/store/timelineTypes.ts');
  const { lengthWordsIn } = await import('../src/agent/songDiff.ts');
  // A clip starting inside the timeline that wouldn't fit before its end: moved, and said so
  const fit = mustApply(base(), [{ op: 'add_clip', trackId: BASS, startBar: TOTAL_BARS - 1, lengthBars: 4, notes: [{ pitch: 'D2', start: 0, length: 1 }] }]);
  assert.deepEqual(fit.warnings, [`A clip starting at bar ${TOTAL_BARS - 1} wouldn't fit before the end of the timeline: moved to bar ${TOTAL_BARS - 3}.`]);
  // Past the end: as before
  const past = mustApply(base(), [{ op: 'move_clip', clipId: BASS_CLIP, toBar: TOTAL_BARS + 50 }]);
  assert.match(past.warnings[0], /^Bar \d+ is past the end of the timeline: put at bar \d+\.$/);
  // Removing notes where there are none: no op name, no count
  const none = mustApply(base(), [{ op: 'remove_notes', clipId: BASS_CLIP, fromBar: 300, toBar: 301 }]);
  assert.equal(none.warnings.length, 1);
  assert.match(none.warnings[0], /^Removing notes found none to remove in /);
  assert.doesNotMatch(none.warnings.join(' '), /remove_notes|\bop \d/);
  // One of a length
  assert.equal(lengthWordsIn(1, null), '1 bar');
  assert.equal(lengthWordsIn(0.25, { base: { num: 3, den: 4 }, points: [] }), '1 quarter note');
  assert.equal(lengthWordsIn(2, null), '2 bars');
  const resized = mustApply(base(), [{ op: 'resize_clip', clipId: BASS_CLIP, lengthBars: 1 }]);
  assert.match(resized.diff.changes.map((c) => c.text).join(' '), /1 bar long \(was \d+ bars\)/);
});

test('set_master warns whenever a number given is not what was kept: a Loud crunch at or under 0 too', () => {
  for (const [crunch, warned] of [[-0.5, 'The master Loud crunch -0.5 is out of range: set to 0.'], [1.5, 'The master Loud crunch 1.5 is out of range: set to 1.'], [0, null], [0.5, null]]) {
    const out = run(base(), [{ op: 'set_master', loud: { crunch } }]);
    assert.ok(out.ok, JSON.stringify(out.errors));
    assert.deepEqual(out.warnings.filter((w) => /crunch/.test(w)), warned ? [warned] : [], String(crunch));
  }
  // A setting the kept settings always hold, out of range, as before
  const ott = run(base(), [{ op: 'set_master', ott: { depth: 3 } }]);
  assert.deepEqual(ott.warnings.filter((w) => /depth/i.test(w)).length, 1, JSON.stringify(ott.warnings));
});

test('transpose_notes refuses a note id the clip does not have, as remove_notes does (scan r39)', () => {
  const s = base();
  const clip = s.clips.find((c) => c.id === KEYS_CLIP);
  const known = clip.notes[0].id;
  for (const noteIds of [['note-typo'], [known, 'note-typo']]) {
    const out = applyOps(s, { opsVersion: 1, ops: [{ op: 'transpose_notes', clipId: KEYS_CLIP, semitones: 2, noteIds }] }, {});
    assert.equal(out.ok, false);
    assert.equal(out.errors[0].path, `ops[0].noteIds[${noteIds.length - 1}]`);
    assert.match(out.errors[0].message, /^clip ".*" has no note "note-typo"$/);
  }
  const ok = applyOps(s, { opsVersion: 1, ops: [{ op: 'transpose_notes', clipId: KEYS_CLIP, semitones: 2, noteIds: [known] }] }, {});
  assert.ok(ok.ok);
  assert.notEqual(ok.song.clips.find((c) => c.id === KEYS_CLIP).notes[0].note, clip.notes[0].note);
});

test('cautions never echo a number in computer notation: one too large or too small to read is said in words (scan r40)', async () => {
  const { plainGiven, givenWords } = await import('../src/agent/ops.ts');
  assert.equal(plainGiven(20), '20');
  assert.equal(plainGiven(-0.25), '-0.25');
  assert.equal(plainGiven(0), '0');
  assert.equal(plainGiven(1e21), null);
  assert.equal(plainGiven(-1e21), null);
  assert.equal(plainGiven(1e-12), null);
  assert.equal(givenWords('"Keys" volume', 20, 'dB'), '"Keys" volume 20 dB');
  assert.equal(givenWords('"Keys" volume', -1e21, 'dB'), '"Keys" volume, given as a very large negative number,');
  const meter78 = { ...base(), meter: { num: 7, den: 8 } };
  const cases = [
    [base(), { op: 'set_track', trackId: KEYS, volumeDb: 1e21 }, '"Keys" volume, given as a very large number, is out of range: set to 6 dB (-60 to 6).'],
    [base(), { op: 'set_track', trackId: KEYS, volumeDb: -1e21 }, '"Keys" volume, given as a very large negative number, is out of range: set to -60 dB (-60 to 6).'],
    [base(), { op: 'set_tempo', bpm: 1e-12 }, 'A tempo given as a very small number is out of range: set to 40 (40 to 240).'],
    [base(), { op: 'set_tempo', bpm: 1e21 }, 'A tempo given as a very large number is out of range: set to 240 (40 to 240).'],
    [base(), { op: 'add_tempo_change', bar: 1e21, bpm: 100 }, 'A tempo change at a bar given as a very large number is past the end of the timeline: put at bar 400, its last bar.'],
    [meter78, { op: 'add_tempo_change', bar: 1e21, bpm: 100 }, 'A tempo change at a bar given as a very large number is past the end of the timeline: put at bar 457, the latest place a tempo change can go.'],
    [base(), { op: 'add_clip', trackId: BASS, startBar: 1e21, lengthBars: 2 }, 'A bar given as a very large number is past the end of the timeline: put at bar 399.'],
    [meter78, { op: 'add_clip', trackId: BASS, startBar: 1e21, lengthBars: 2 }, 'A bar given as a very large number is past the end of the timeline: put at bar 455 beat 7.'],
    [base(), { op: 'add_clip', trackId: BASS, startBar: 3, lengthBars: 1e21 }, 'A clip given a very large length would run past the end of the timeline (bar 401): made 400 bars.'],
    [base(), { op: 'set_automation', trackId: KEYS, param: 'volume', points: [{ bar: 1e21, value: 0.5 }] }, '"Keys" automation point 1 at a bar given as a very large number is off the timeline: put at bar 401.'],
    [base(), { op: 'set_insert', trackId: KEYS, insert: 'filter', settings: { cutoff: 1e21 } }, '"Keys" Filter cutoff, given as a very large number, is out of range: set to 20000.'],
    [base(), { op: 'set_master', ott: { depth: 1e21 } }, 'The master OTT depth, given as a very large number, is out of range: set to 1.'],
    [base(), { op: 'add_marker', name: 'End', bar: 1e21 }, 'A bar given as a very large number is past the end of the timeline: put at bar 401.'],
  ];
  for (const [song, op, warned] of cases) {
    const out = mustApply(song, [op]);
    assert.ok(out.warnings.includes(warned), `${JSON.stringify(op)}\n${JSON.stringify(out.warnings)}`);
    assert.doesNotMatch(out.warnings.join(' '), /\de[+-]\d/);
  }
  // A plain number out of range: as it was given
  assert.ok(mustApply(base(), [{ op: 'set_track', trackId: KEYS, volumeDb: 20 }]).warnings.includes('"Keys" volume 20 dB is out of range: set to 6 dB (-60 to 6).'));
});

test('a tempo change at or before bar 1 goes just after the start, said plainly, the caution naming the place the card does (scan r40)', () => {
  const meter78 = { ...base(), meter: { num: 7, den: 8 } };
  const words = (song, bar) => {
    const out = mustApply(song, [{ op: 'add_tempo_change', bar, bpm: 100 }]);
    return { warn: out.warnings[0], card: out.diff.changes.map((c) => c.text)[0] };
  };
  const at1 = words(base(), 1);
  assert.equal(at1.warn, "A tempo change can't go at the very start of the song: the start always plays the song's starting tempo, so the change goes just after it, at bar 1.1.");
  assert.equal(at1.card, 'Adds a tempo change to 100 BPM at bar 1.1.');
  const before = words(base(), -1e21);
  assert.equal(before.warn, "A tempo change before bar 1 is off the timeline: the start always plays the song's starting tempo, so the change goes just after it, at bar 1.1.");
  const in78 = words(meter78, 0.5);
  assert.equal(in78.warn, "A tempo change before bar 1 is off the timeline: the start always plays the song's starting tempo, so the change goes just after it, at bar 1 beat 1.5.");
  assert.equal(in78.card, 'Adds a tempo change to 100 BPM at bar 1 beat 1.5.');
  assert.equal(words(meter78, 1).warn, "A tempo change can't go at the very start of the song: the start always plays the song's starting tempo, so the change goes just after it, at bar 1 beat 1.5.");
  // Where the caution says the change goes, the card says too
  for (const [song, bar] of [[base(), 1], [base(), 0.2], [meter78, 0.5], [base(), 1e21], [meter78, 900]]) {
    const w = words(song, bar);
    const place = / at (bar [\d.]+(?: beat [\d.]+)?)\.$/.exec(w.card)[1];
    assert.ok(w.warn.includes(`at ${place}`), `${w.warn}\n${w.card}`);
  }
});

test('a clip never starts after the last bar: one caution naming where it really lands, as a saved song keeps it (scan r40)', async () => {
  const { TOTAL_BARS } = await import('../src/store/timelineTypes.ts');
  for (const [ops, startBar] of [
    [[{ op: 'add_clip', trackId: BASS, startBar: TOTAL_BARS + 1, lengthBars: 0.25 }], TOTAL_BARS],
    [[{ op: 'add_clip', trackId: BASS, startBar: TOTAL_BARS + 0.5, lengthBars: 0.25 }], TOTAL_BARS],
    [[{ op: 'add_clip', trackId: BASS, startBar: TOTAL_BARS + 0.75, lengthBars: 0.0625 }], TOTAL_BARS],
    [[{ op: 'resize_clip', clipId: KEYS_CLIP, lengthBars: 0.5 }, { op: 'move_clip', clipId: KEYS_CLIP, toBar: TOTAL_BARS + 0.5 }], TOTAL_BARS],
  ]) {
    const out = mustApply(base(), ops);
    // (one caution, never a second one saying the saved song brought the start into range)
    assert.deepEqual(out.warnings.filter((w) => !/shorter than/.test(w)), [`A clip can't start after bar ${TOTAL_BARS}, the timeline's last bar: moved to bar ${TOTAL_BARS}.`], JSON.stringify(ops));
    assert.equal(out.song.clips.find((c) => c.id === (ops[0].clipId ?? out.song.clips.at(-1).id)).startBar, startBar);
    assert.ok(parseProject(serializeProject(out.song)).clips.every((c) => c.startBar <= TOTAL_BARS));
  }
  // A copy one bar long or less, past the last bar: moved to it
  const short = mustApply(base(), [{ op: 'resize_clip', clipId: BASS_CLIP, lengthBars: 1 }, { op: 'duplicate_clip', clipId: BASS_CLIP, toBar: TOTAL_BARS + 0.5 }]);
  assert.deepEqual(short.warnings.filter((w) => /start/.test(w)), [`A clip can't start after bar ${TOTAL_BARS}, the timeline's last bar: moved to bar ${TOTAL_BARS}.`]);
  assert.equal(short.song.clips.at(-1).startBar, TOTAL_BARS);
  // A longer one past the last bar is put where it fits before the end
  const long = mustApply(base(), [{ op: 'duplicate_clip', clipId: BASS_CLIP, toBar: TOTAL_BARS + 0.5 }]);
  const len = base().clips.find((c) => c.id === BASS_CLIP).lengthBars;
  assert.deepEqual(long.warnings, [`A clip starting at bar ${TOTAL_BARS + 0.5} wouldn't fit before the end of the timeline: moved to bar ${TOTAL_BARS + 1 - len}.`]);
  // One that starts inside the timeline but wouldn't fit before its end: as before
  const fit = mustApply(base(), [{ op: 'add_clip', trackId: BASS, startBar: TOTAL_BARS - 1, lengthBars: 4 }]);
  assert.deepEqual(fit.warnings, [`A clip starting at bar ${TOTAL_BARS - 1} wouldn't fit before the end of the timeline: moved to bar ${TOTAL_BARS - 3}.`]);
});

test('a value just past a limit that reads as the limit gives no caution: it would contradict itself (scan r41)', () => {
  for (const op of [
    { op: 'set_track', trackId: KEYS, volumeDb: 6.00001 },
    { op: 'set_track', trackId: KEYS, volumeDb: -60.00001 },
    { op: 'set_track', trackId: KEYS, delaySend: 1.00003 },
    { op: 'set_insert', trackId: KEYS, insert: 'chorus', settings: { on: true, mix: 1.00001 } },
    { op: 'set_master', levelDb: 12.00001 },
    { op: 'set_master', ott: { depth: 1.00001 } },
    { op: 'set_automation', trackId: KEYS, param: 'volume', points: [{ bar: 2, value: 1.00001 }] },
    { op: 'set_eq', trackId: KEYS, high: 12.00002 },
  ]) {
    const out = mustApply(base(), [op]);
    assert.ok(!out.warnings.some((w) => /out of range/.test(w)), `${JSON.stringify(op)}\n${out.warnings.join('\n')}`);
  }
  // Still clamped
  assert.equal(mustApply(base(), [{ op: 'set_track', trackId: KEYS, volumeDb: 6.00001 }]).song.tracks.find((t) => t.id === KEYS).volume, 6);
  // One that reads differently from the limit: cautioned as before
  assert.ok(mustApply(base(), [{ op: 'set_track', trackId: KEYS, volumeDb: 6.001 }]).warnings.includes('"Keys" volume 6.001 dB is out of range: set to 6 dB (-60 to 6).'));
  assert.ok(mustApply(base(), [{ op: 'set_insert', trackId: KEYS, insert: 'chorus', settings: { on: true, mix: 1.2 } }]).warnings.some((w) => /Chorus mix 1\.2 is out of range: set to 1\./.test(w)));
});

test('places and lengths in cautions are rounded as a given number is, never every digit; none when it reads as where it went (scan r41)', () => {
  const warns = (ops) => mustApply(base(), ops).warnings;
  assert.deepEqual(warns([{ op: 'add_clip', trackId: KEYS, startBar: 399.123456789, lengthBars: 2 }]), ["A clip starting at bar 399.1235 wouldn't fit before the end of the timeline: moved to bar 399."]);
  assert.deepEqual(warns([{ op: 'add_clip', trackId: KEYS, startBar: 700.123456789, lengthBars: 2 }]), ['Bar 700.1235 is past the end of the timeline: put at bar 399.']);
  assert.deepEqual(warns([{ op: 'add_clip', trackId: KEYS, startBar: 1, lengthBars: 400.123456789 }]), ['A clip 400.1235 bars long would run past the end of the timeline (bar 401): made 400 bars.']);
  assert.deepEqual(warns([{ op: 'add_tempo_change', bar: 400.123456789, bpm: 100 }]), ['A tempo change at bar 400.1235 is past the end of the timeline: put at bar 400, its last bar.']);
  assert.deepEqual(warns([{ op: 'set_automation', trackId: KEYS, param: 'volume', points: [{ bar: 401.123456789, value: 0.5 }] }]), ['"Keys" automation point 1 at bar 401.1235 is off the timeline: put at bar 401.']);
  assert.deepEqual(warns([{ op: 'add_marker', bar: 401.123456789 }]), ['Bar 401.1235 is past the end of the timeline: put at bar 401.']);
  // Reads as where it went: no caution, and still put there
  for (const ops of [
    [{ op: 'add_clip', trackId: KEYS, startBar: 399.00000001, lengthBars: 2 }],
    [{ op: 'add_clip', trackId: KEYS, startBar: 1, lengthBars: 400.0000001 }],
    [{ op: 'add_clip', trackId: KEYS, startBar: 400.00001, lengthBars: 0.25 }],
    [{ op: 'add_tempo_change', bar: 400.00001, bpm: 100 }],
    [{ op: 'set_automation', trackId: KEYS, param: 'volume', points: [{ bar: 401.00001, value: 0.5 }] }],
    [{ op: 'add_marker', bar: 401.00001 }],
  ]) {
    const out = mustApply(base(), ops);
    assert.deepEqual(out.warnings, [], JSON.stringify(ops));
  }
  assert.equal(mustApply(base(), [{ op: 'add_tempo_change', bar: 400.00001, bpm: 100 }]).song.tempoPoints.at(-1).bar, 400);
  for (const w of [...warns([{ op: 'add_clip', trackId: KEYS, startBar: 399.123456789, lengthBars: 2 }]), ...warns([{ op: 'add_marker', bar: 401.123456789 }])]) assert.doesNotMatch(w, /\d\.\d{5,}/);
});

test('in a song not in 4/4, the latest place a clip or tempo change can go is never called the last bar (scan r41)', () => {
  const s = { ...base(), meter: { num: 3, den: 4 }, meterPoints: [{ id: 'mp1', bar: 4, num: 7, den: 8 }] };
  const warns = (ops) => mustApply(s, ops).warnings;
  assert.deepEqual(warns([{ op: 'add_tempo_change', bar: 1e20, bpm: 120 }]), ['A tempo change at a bar given as a very large number is past the end of the timeline: put at bar 457 beat 5, the latest place a tempo change can go.']);
  assert.deepEqual(warns([{ op: 'add_clip', trackId: KEYS, startBar: 400.5, lengthBars: 0.25 }]), ["A clip can't start after bar 457 beat 5, the latest a clip can start: moved there."]);
  for (const w of [...warns([{ op: 'add_tempo_change', bar: 1e20, bpm: 120 }]), ...warns([{ op: 'add_clip', trackId: KEYS, startBar: 400.5, lengthBars: 0.25 }])]) assert.doesNotMatch(w, /last bar/);
  // A point given before bar 1 in such a song: still said plainly
  assert.deepEqual(warns([{ op: 'set_automation', trackId: KEYS, param: 'volume', points: [{ bar: 0.5, value: 0.5 }] }]), ['"Keys" automation point 1 at a bar before bar 1 is off the timeline: put at bar 1.']);
  // In 4/4 the last bar is a bar: as before
  assert.deepEqual(mustApply(base(), [{ op: 'add_tempo_change', bar: 1e20, bpm: 120 }]).warnings, ['A tempo change at a bar given as a very large number is past the end of the timeline: put at bar 400, its last bar.']);
});

test('a clip pushed back to fit before the end of the timeline ends exactly at it, with one plain caution (scan r42)', () => {
  for (const meter of [undefined, { num: 3, den: 4 }, { num: 7, den: 8 }]) {
    const s = meter ? { ...base(), meter } : base();
    for (const len of [2.7, 1.123456]) {
      const made = mustApply(s, [{ op: 'add_clip', trackId: BASS, startBar: 10, lengthBars: len }]);
      const id = made.song.clips.at(-1).id;
      for (const ops of [
        [{ op: 'add_clip', trackId: BASS, startBar: 400.5, lengthBars: len }],
        [{ op: 'move_clip', clipId: id, toBar: 450 }],
        [{ op: 'duplicate_clip', clipId: id, toBar: 400.5 }],
        [{ op: 'duplicate_clip', clipId: id, toBar: 400.5, linked: true }],
      ]) {
        const out = mustApply(made.song, ops);
        assert.equal(out.warnings.length, 1, JSON.stringify([meter, len, ops, out.warnings]));
        assert.doesNotMatch(out.warnings[0], /saved song can hold/);
        const c = ops[0].op === 'move_clip' ? out.song.clips.find((x) => x.id === id) : out.song.clips.at(-1);
        assert.equal(c.startBar + c.lengthBars, 401);
        assert.ok(Math.abs(c.lengthBars - len) < 1e-9);
      }
    }
  }
});

test('the Filter slope is a choice: a number that reads as one is it, any other leaves it as it was (scan r42)', () => {
  const s = mustApply(base(), [{ op: 'set_insert', trackId: KEYS, insert: 'filter', settings: { on: true, slope: 12 } }]).song;
  for (const [given, slope] of [[12.00001, 12], [11.99999, 12], [24.00001, 24], [24, 24]]) {
    const out = mustApply(s, [{ op: 'set_insert', trackId: KEYS, insert: 'filter', settings: { slope: given } }]);
    assert.deepEqual(out.warnings, [], String(given));
    assert.equal(out.song.tracks[0].fx.filter.slope, slope);
  }
  for (const given of [13, 18, 6]) {
    const out = mustApply(s, [{ op: 'set_insert', trackId: KEYS, insert: 'filter', settings: { slope: given, cutoff: 500 } }]);
    assert.deepEqual(out.warnings, ['"Keys" Filter slope: the value given isn\'t one of its choices (left as it was).'], String(given));
    assert.equal(out.song.tracks[0].fx.filter.slope, 12);
    assert.equal(out.song.tracks[0].fx.filter.cutoff, 500);
  }
});

test('a value a hair past a limit of 0 reads as 0: no caution; a very small negative number is said to be negative (scan r42)', () => {
  for (const ops of [
    [{ op: 'set_track', trackId: KEYS, delaySend: -0.00001, volumeDb: -12 }],
    [{ op: 'set_track', trackId: KEYS, distance: -0.00001, volumeDb: -12 }],
    [{ op: 'set_automation', trackId: KEYS, param: 'pan', points: [{ bar: 2, value: -0.00001 }, { bar: 3, value: 0.5 }] }],
    [{ op: 'set_master', levelDb: 3, loud: { crunch: -0.00001 } }],
    [{ op: 'set_insert', trackId: KEYS, insert: 'lofi', settings: { on: true, mix: -0.00001 } }],
  ]) {
    const out = mustApply(base(), ops);
    assert.deepEqual(out.warnings.filter((w) => /out of range/.test(w)), [], JSON.stringify(ops));
  }
  // Out of range for real, too small to read plainly: said to be negative
  const neg = mustApply(base(), [{ op: 'set_insert', trackId: KEYS, insert: 'lofi', settings: { on: true, tone: -1e-7 } }]);
  assert.deepEqual(neg.warnings, ['"Keys" Lo-fi tone, given as a very small negative number, is out of range: set to 1000.']);
});

test('two tracks with the same name: every caution and note says which by its row, and the same caution on both is two lines (scan r43)', () => {
  // A second "Keys" (row 6), made the way an agent makes one
  const made = mustApply(base(), [{ op: 'add_track', instrument: base().tracks[0].instrumentKey, name: 'Keys', ref: 'k2' }]);
  const s = made.song;
  const [A, B] = [s.tracks[0].id, made.refs.k2];
  assert.equal(s.tracks.findIndex((t) => t.id === B), 5);
  const run = (song, ops) => mustApply(song, ops);
  // The same out-of-range volume on both: two lines, each saying which
  const both = run(s, [
    { op: 'set_track', trackId: A, volumeDb: 12 },
    { op: 'set_track', trackId: B, volumeDb: 12 },
  ]);
  assert.deepEqual(both.warnings.filter((w) => /out of range/.test(w)), ['"Keys" (track 1) volume 12 dB is out of range: set to 6 dB (-60 to 6).', '"Keys" (track 6) volume 12 dB is out of range: set to 6 dB (-60 to 6).']);
  assert.ok(both.warnings.includes('"Keys" (track 1) goes up by 17.5 dB. Turn your speakers down before you listen.'), both.warnings.join('\n'));
  // The same caution about level on both: two lines
  const driven = run(s, [
    { op: 'set_insert', trackId: A, insert: 'distortion', settings: { on: true, amount: 1 } },
    { op: 'set_insert', trackId: B, insert: 'distortion', settings: { on: true, amount: 1 } },
  ]);
  assert.deepEqual(driven.warnings, ['This turns on Distortion on "Keys" (track 1) at 100% drive: it gets louder and harsher.', 'This turns on Distortion on "Keys" (track 6) at 100% drive: it gets louder and harsher.']);
  assert.deepEqual(run(s, [{ op: 'set_insert', trackId: B, insert: 'filter', settings: { on: true, slope: 18 } }]).warnings, ['"Keys" (track 6) Filter slope: the value given isn\'t one of its choices (left as it was).']);
  assert.deepEqual(run(s, [{ op: 'set_instrument', trackId: B, instrument: s.tracks[0].instrumentKey }]).warnings, ['"Keys" (track 6) already plays Electric Piano (Real).']);
  // Unmuted, solo cleared, a note out of its range
  const muted = run(s, [{ op: 'set_track', trackId: B, mute: true }]).song;
  assert.deepEqual(run(muted, [{ op: 'set_track', trackId: B, mute: false }]).warnings, ['This unmutes "Keys" (track 6, at 0 dB): it will be heard again.']);
  const soloed = run(s, [{ op: 'set_track', trackId: B, solo: true }]).song;
  assert.deepEqual(run(soloed, [{ op: 'set_track', trackId: B, solo: false }]).warnings, ['This un-solos "Keys" (track 6): every other track is heard again.']);
  const clip = run(s, [{ op: 'add_clip', trackId: B, startBar: 1, lengthBars: 1, ref: 'c' }]);
  const low = run(clip.song, [{ op: 'add_notes', clipId: clip.refs.c, notes: [{ pitch: 'C0', start: 0, length: 0.25 }] }]);
  assert.ok(low.warnings.some((w) => w.endsWith('on "Keys" (track 6): it may not sound.')), low.warnings.join('\n'));
  // Both through one bus that comes up: the louder list names both apart
  const bus = run(s, [
    { op: 'add_track', instrument: 'bus', name: 'Group', ref: 'bus' },
    { op: 'set_track', trackId: A, output: '$bus' },
    { op: 'set_track', trackId: B, output: '$bus' },
    { op: 'set_track', trackId: '$bus', volumeDb: -10 },
  ]);
  const up = run(bus.song, [{ op: 'set_track', trackId: bus.refs.bus, volumeDb: -2 }]);
  assert.ok(up.warnings.includes('"Keys" (track 1) and "Keys" (track 6) come out up to 8 dB louder through the buses and the master together. Turn your speakers down before you listen.'), up.warnings.join('\n'));
  // A twin made by a later op of the same suggestion counts too: the caution says which, as the change line does
  const later = run(base(), [
    { op: 'set_track', trackId: KEYS, volumeDb: 12 },
    { op: 'add_track', instrument: 'bus', name: 'Keys' },
  ]);
  assert.ok(later.warnings.includes('"Keys" (track 1) volume 12 dB is out of range: set to 6 dB (-60 to 6).'), later.warnings.join('\n'));
  assert.ok(later.diff.changes.some((c) => c.text.startsWith('Turns "Keys" (track 1) up')));
  // A name no other track has: no row
  assert.deepEqual(run(s, [{ op: 'set_track', trackId: s.tracks[1].id, volumeDb: 12 }]).warnings.filter((w) => /out of range/.test(w)), ['"Drums" volume 12 dB is out of range: set to 6 dB (-60 to 6).']);
  // Each name is still marked as a name on the card
  for (const w of both.marked.warnings) assert.match(w, /^\uE000Keys\uE001 \(track [16]\) /);
  for (const w of both.marked.warnings) assert.doesNotMatch(w, /[\uE002\uE003]/);
});

test('a plugin parameter lane is written "plugin:<parameter id>", for the track’s own plugin', () => {
  const out = mustApply(withPluginTrack(base()), [{ op: 'set_automation', trackId: 'track-p', param: 'plugin:7', points: [{ bar: 1, value: 0.2 }, { bar: 5, value: 0.9 }] }]);
  assert.deepEqual(out.song.tracks.find((t) => t.id === 'track-p').automation.map((l) => l.param), ['plugin:plugin-p:7']);
  // (and as the song keeps it, for the same plugin only)
  assert.ok(run(withPluginTrack(base()), [{ op: 'set_automation', trackId: 'track-p', param: 'plugin:plugin-p:7', points: [] }]).ok);
  assert.equal(run(withPluginTrack(base()), [{ op: 'set_automation', trackId: 'track-p', param: 'plugin:other:7', points: [] }]).ok, false);
});

test('a clip lane with no points is taken away; an op refers to a plugin track made earlier by its ref', () => {
  const lane = mustApply(base(), [{ op: 'set_clip_lane', clipId: KEYS_CLIP, lane: 'mod', points: [{ at: 0, value: 0.5 }] }]).song;
  assert.equal(mustApply(lane, [{ op: 'set_clip_lane', clipId: KEYS_CLIP, lane: 'mod', points: [] }]).song.clips.find((c) => c.id === KEYS_CLIP).expression?.mod, undefined);
  const out = mustApply(base(), [
    { op: 'add_plugin_track', plugin: 'native:vst3/5fa2c0d1', name: 'Horns', ref: 'horns' },
    { op: 'add_clip', trackId: '$horns', startBar: 1, lengthBars: 2, notes: [{ pitch: 'C4', start: 0, length: 1 }], ref: 'phrase' },
    { op: 'set_clip_lane', clipId: '$phrase', lane: 'cc1', points: [{ at: 0, value: 0.2 }, { at: 1, value: 0.9 }] },
    { op: 'set_plugin_state', trackId: '$horns', state: '3.abcd' },
  ]);
  const t = out.song.tracks.at(-1);
  assert.equal(t.plugin.state.data, '3.abcd');
  assert.equal(out.song.clips.at(-1).expression.cc1.length, 2);
});
test('a plugin�s settings may be far longer than other text (a sound�s whole settings), up to their own limit', () => {
  const size = 9000;
  const long = `${size}.${'A'.repeat(Math.ceil((size * 8) / 6))}`;
  const out = mustApply(withPluginTrack(base()), [{ op: 'set_plugin_state', trackId: 'track-p', state: long }]);
  assert.equal(out.song.tracks.find((t) => t.id === 'track-p').plugin.state.data, long);
  const r = run(withPluginTrack(base()), [{ op: 'add_plugin_track', plugin: '5fa2c0d1', name: `${'x'.repeat(2001)}` }]);
  assert.equal(r.ok, false);
});
