// Unit tests for plugins installed on the computer (desktop app): the address and the events in
// src/audio/plugins/nativeAddress.ts, and the AudioWorklet's ring of rendered sound
// (src/audio/plugins/nativeWorklet.ts, run here with stand-ins for the worklet globals).
// Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { nativeUrl, isNativeUrl, nativeUidOf, frameAt, hostEventOf, nativeStateOf, savedDataFor, NATIVE_RENDER_WORDS } = await import('../src/audio/plugins/nativeAddress.ts');
const { NATIVE_WORKLET, NATIVE_WORKLET_SOURCE } = await import('../src/audio/plugins/nativeWorklet.ts');

test('an installed plugin has one address, the same on every computer', () => {
  assert.equal(nativeUrl('190E4FBD'), 'native:vst3/190e4fbd');
  assert.equal(nativeUidOf('native:vst3/190e4fbd'), '190e4fbd');
  assert.equal(nativeUidOf(' native:vst3/190E4FBD '), '190e4fbd');
  assert.equal(isNativeUrl('native:vst3/190e4fbd'), true);
  assert.equal(isNativeUrl('builtin:plateau/Plateau'), false);
  // Anything else isn't one this version can play
  for (const bad of ['native:vst3/190e4fb', 'native:vst3/190e4fbd0', 'native:au/190e4fbd', 'native:vst3/../../x', 'native:vst3/zzzzzzzz']) assert.equal(nativeUidOf(bad), null, bad);
});

test("the engine's plugin events become the host's, stamped with their frame", () => {
  assert.equal(frameAt(1.5, 48000), 72000);
  assert.equal(frameAt(-1, 48000), 0);
  assert.deepEqual(hostEventOf({ type: 'wam-midi', time: 0.5, data: { bytes: [0x90, 60, 100] } }, 48000), { t: 'midi', f: 24000, b: [0x90, 60, 100] });
  // Bytes out of range are brought into range; too many bytes (sysex) isn't taken
  assert.deepEqual(hostEventOf({ type: 'wam-midi', time: 0, data: { bytes: [400, -3, 'x'] } }, 48000).b, [255, 0, 0]);
  assert.equal(hostEventOf({ type: 'wam-midi', time: 0, data: { bytes: [0xf0, 1, 2, 3] } }, 48000), null);
  assert.deepEqual(hostEventOf({ type: 'wam-automation', time: 1, data: { id: '42', value: 1.5 } }, 44100), { t: 'param', f: 44100, id: '42', v: 1 });
  assert.deepEqual(hostEventOf({ type: 'wam-transport', time: 0, data: { tempo: 120, playing: true, beat: 4 } }, 48000), { t: 'tempo', f: 0, bpm: 120, playing: true, beat: 4 });
  assert.deepEqual(hostEventOf({ type: 'wam-transport', time: 0, data: { tempo: 90 } }, 48000), { t: 'tempo', f: 0, bpm: 90, playing: false });
  for (const bad of [null, {}, { type: 'wam-midi', data: { bytes: [0x90, 1, 1] } }, { type: 'wam-transport', time: 0, data: { tempo: 0 } }, { type: 'wam-sysex', time: 0, data: {} }]) assert.equal(hostEventOf(bad, 48000), null);
});

test("a song keeps a plugin's settings for that plugin only", () => {
  const s = nativeStateOf('190e4fbd', '12.ABCD');
  assert.equal(savedDataFor('190e4fbd', s), '12.ABCD');
  assert.equal(savedDataFor('d7709eec', s), null);
  assert.equal(savedDataFor('190e4fbd', { ...s, data: '' }), null);
  assert.equal(savedDataFor('190e4fbd', { values: [1] }), null);
  assert.match(NATIVE_RENDER_WORDS('Surge XT'), /^Surge XT is a plugin installed on this computer/);
});

/** The worklet's processor, run with stand-ins for what an AudioWorkletGlobalScope gives it. */
function loadProcessor(options) {
  const scope = { currentFrame: 0, sampleRate: 48000, registered: null };
  class AudioWorkletProcessor {
    constructor() {
      this.port = { sent: [], postMessage(m) { this.sent.push(m); } };
    }
  }
  const run = new Function('AudioWorkletProcessor', 'registerProcessor', 'scope', `with (scope) { ${NATIVE_WORKLET_SOURCE} }`);
  run(AudioWorkletProcessor, (name, cls) => (scope.registered = { name, cls }), scope);
  assert.equal(scope.registered.name, NATIVE_WORKLET);
  const proc = new scope.registered.cls(options);
  const host = { sent: [], closed: false, postMessage(m) { this.sent.push(m); }, close() { this.closed = true; } };
  proc.fromPage({ t: 'port', port: host });
  const quantum = () => {
    const out = [[new Float32Array(128), new Float32Array(128)]];
    proc.process([], out);
    scope.currentFrame += 128;
    return out[0];
  };
  const audio = (start, frames, value) => {
    const data = new Float32Array(frames * 2).fill(value);
    proc.fromHost({ t: 'audio', start, frames, channels: 2, data });
  };
  return { scope, proc, host, quantum, audio };
}

test('the worklet asks for sound ahead of the clock, once per quantum, and plays it on its frame', () => {
  const { proc, host, quantum, audio } = loadProcessor({ processorOptions: { lead: 512 } });
  quantum();
  // (From the end of this quantum to `lead` past it)
  assert.deepEqual(host.sent, [{ t: 'render', from: 128, upTo: 640 }]);
  // Before any sound comes, silence isn't a dropout
  assert.equal(proc.underrunFrames, 0);
  audio(128, 512, 0.25);
  const out = quantum();
  assert.equal(out[0][0], 0.25);
  assert.equal(out[1][127], 0.25);
  assert.equal(host.sent.at(-1).upTo, 768);
  // Then a frame that hasn't come is silence, counted
  for (let i = 0; i < 4; i++) quantum();
  assert.equal(proc.underrunFrames, 128);
});

test('the worklet passes notes on in order and stops asking once closed', () => {
  const { proc, host, quantum } = loadProcessor({});
  assert.equal(proc.lead, 1024);
  proc.fromPage({ t: 'ev', list: [{ t: 'midi', f: 10, b: [0x90, 60, 90] }, { t: 'midi', f: 20, b: [0x80, 60, 0] }] });
  proc.fromPage({ t: 'clear' });
  assert.deepEqual(host.sent.map((m) => m.t), ['midi', 'midi', 'clear']);
  proc.fromPage({ t: 'close' });
  assert.equal(host.closed, true);
  assert.equal(proc.process([], [[new Float32Array(128), new Float32Array(128)]]), false);
  quantum();
  assert.equal(host.sent.filter((m) => m.t === 'render').length, 0);
});
