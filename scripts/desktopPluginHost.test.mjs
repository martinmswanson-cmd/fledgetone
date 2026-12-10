// Unit tests for the desktop app's side of the plugin host's channel (desktop/hostFrames.cjs):
// framing, reading sound back, and checking what the page may send to a plugin.
// Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { KIND, MAX_FRAME, encodeFrame, FrameReader, decodeAudio, checkWorkletMessage, checkControl, publicEntry, readScan } = require('../desktop/hostFrames.cjs');

/** A sound frame's body as the host writes it (Pipe.cpp / PluginRunner.cpp). */
function soundBody(start, channels) {
  const frames = channels[0].length;
  const body = Buffer.alloc(16 + frames * channels.length * 4);
  body.writeDoubleLE(start, 0);
  body.writeUInt32LE(frames, 8);
  body.writeUInt32LE(channels.length, 12);
  channels.forEach((ch, c) => ch.forEach((v, i) => body.writeFloatLE(v, 16 + (c * frames + i) * 4)));
  return body;
}

test('frames come back whole however the bytes are split', () => {
  const a = encodeFrame(KIND.json, '{"t":"ready"}');
  const b = encodeFrame(KIND.audio, soundBody(256, [[0.5, -0.5], [0.25, 1]]));
  const all = Buffer.concat([a, b]);
  for (const cut of [1, 3, 5, a.length, a.length + 7, all.length - 1]) {
    const reader = new FrameReader();
    const got = [...reader.push(all.subarray(0, cut)), ...reader.push(all.subarray(cut))];
    assert.deepEqual(got.map((f) => f.kind), [KIND.json, KIND.audio], `cut at ${cut}`);
    assert.equal(got[0].body.toString('utf8'), '{"t":"ready"}');
  }
});

test("a frame that can't be right stops the reading", () => {
  const head = Buffer.alloc(5);
  head.writeUInt32LE(MAX_FRAME + 1, 0);
  assert.throws(() => new FrameReader().push(head), /frame of/);
  head.writeUInt32LE(0, 0);
  assert.throws(() => new FrameReader().push(head), /frame of/);
});

test('sound is read channel after channel, from any byte offset', () => {
  const frame = encodeFrame(KIND.audio, soundBody(1024, [[0.5, -0.5, 0], [0.25, 1, -1]]));
  // (Shifted by one byte: a Float32Array couldn't sit on it directly)
  const shifted = Buffer.concat([Buffer.from([9]), frame]).subarray(1);
  const [f] = new FrameReader().push(shifted);
  const s = decodeAudio(f.body);
  assert.equal(s.start, 1024);
  assert.equal(s.frames, 3);
  assert.equal(s.channels, 2);
  assert.deepEqual([...s.data], [0.5, -0.5, 0, 0.25, 1, -1]);
  assert.throws(() => decodeAudio(Buffer.alloc(8)), /too short/);
  assert.throws(() => decodeAudio(soundBody(0, [[1, 2]]).subarray(0, 20)), /wrong size/);
});

test('the page may send the host only known messages, rebuilt from known fields', () => {
  assert.deepEqual(checkWorkletMessage({ t: 'render', from: 128, upTo: 1152, extra: 'x' }), { t: 'render', from: 128, upTo: 1152 });
  assert.deepEqual(checkWorkletMessage({ t: 'midi', f: 10, b: [0x90, 60, 100], file: 'C:/x' }), { t: 'midi', f: 10, b: [0x90, 60, 100] });
  assert.deepEqual(checkWorkletMessage({ t: 'param', f: 0, id: '7', v: 3 }), { t: 'param', f: 0, id: '7', v: 1 });
  assert.deepEqual(checkWorkletMessage({ t: 'clear' }), { t: 'clear' });
  for (const bad of [null, 'render', { t: 'quit' }, { t: 'midi', f: -1, b: [0x90] }, { t: 'midi', f: 0, b: [256] }, { t: 'render', from: 1.5, upTo: 2 }, { t: 'tempo', f: 0, bpm: 0 }]) assert.equal(checkWorkletMessage(bad), null, JSON.stringify(bad));

  assert.deepEqual(checkControl({ t: 'showEditor', file: 'x' }), { t: 'showEditor' });
  assert.deepEqual(checkControl({ t: 'programs' }), { t: 'programs' });
  assert.deepEqual(checkControl({ t: 'setProgram', index: 3 }), { t: 'setProgram', index: 3 });
  assert.deepEqual(checkControl({ t: 'setState', data: '12.AbC+' }), { t: 'setState', data: '12.AbC+' });
  for (const bad of [{ t: 'quit' }, { t: 'setProgram', index: -1 }, { t: 'setProgram', index: 1.5 }, { t: 'setState', data: '<xml>' }, { t: 'setState', data: 5 }]) assert.equal(checkControl(bad), null, JSON.stringify(bad));
});

test("the plugin list the page sees leaves out where each plugin's file is", () => {
  const scan = JSON.stringify([
    { uid: '190e4fbd', name: 'Surge XT', vendor: 'Surge Synth Team', version: '1.3.4', category: 'Instrument|Synth', instrument: true, format: 'VST3', file: 'C:\\Program Files\\Common Files\\VST3\\Surge XT.vst3' },
    { uid: 'nothex!!', name: 'Bad' },
    { uid: '18ed4fbd', name: '' },
  ]);
  const list = readScan(scan);
  assert.deepEqual(list.map((e) => e.uid), ['190e4fbd']);
  const shown = publicEntry(list[0]);
  assert.equal('file' in shown, false);
  assert.equal(shown.name, 'Surge XT');
});
