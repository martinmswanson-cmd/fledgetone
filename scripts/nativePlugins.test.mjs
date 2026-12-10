// Unit tests for plugins installed on the computer (desktop app): the address and the events in
// src/audio/plugins/nativeAddress.ts, a render's take of the host's sound (HostTake), and the
// AudioWorklet's ring of rendered sound
// (src/audio/plugins/nativeWorklet.ts, run here with stand-ins for the worklet globals).
// Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { nativeUrl, isNativeUrl, nativeUidOf, frameAt, hostEventOf, nativeStateOf, savedDataFor, NATIVE_RENDER_WORDS, HostTake } = await import('../src/audio/plugins/nativeAddress.ts');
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
  // A render that can't play one says which and why, and how to export the rest
  assert.match(NATIVE_RENDER_WORDS('Surge XT'), /^Surge XT couldn't play in this export: it plays only in the Fledgetone desktop app/);
  assert.match(NATIVE_RENDER_WORDS('Dexed', 'it isnâ€™t installed on this computer'), /^Dexed couldn't play in this export: it isnâ€™t installed on this computer\. To export the rest of the song now, mute that track\.$/);
});

/** The host's sound for its frames start on: left start + i, right -(start + i). */
function hostChunk(start, frames) {
  const data = new Float32Array(2 * frames);
  for (let i = 0; i < frames; i++) {
    data[i] = start + i;
    data[frames + i] = -(start + i);
  }
  return data;
}

test("a render takes the host's sound by song frame, the plugin's delay taken off", () => {
  const take = new HostTake(100);
  assert.equal(take.needs(1000), 1100);
  // The host renders in whole blocks, so a little past what was asked
  assert.equal(take.add(0, 1152, 2, hostChunk(0, 1152)), true);
  assert.equal(take.received, 1152);
  const [l, r] = take.take(0, 1000);
  assert.equal(l.length, 1000);
  // Song frame 0 is the host's frame 100: a note on the beat sounds on it
  assert.equal(l[0], 100);
  assert.equal(r[0], -100);
  assert.equal(l[999], 1099);
  // The next step follows on exactly: no frame lost or played twice where steps meet
  assert.equal(take.add(1152, 1152, 2, hostChunk(1152, 1152)), true);
  const [l2] = take.take(1000, 2000);
  assert.equal(l2[0], 1100);
  assert.equal(l2[999], 2099);
});

test("a render's take keeps the host's sound in order, and a mono plugin plays in both ears", () => {
  const take = new HostTake(0);
  // Not following on from what came before
  assert.equal(take.add(128, 128, 2, hostChunk(128, 128)), false);
  assert.equal(take.add(0, 128, 2, new Float32Array(10)), false);
  const mono = new Float32Array(128).map((_, i) => i);
  assert.equal(take.add(0, 128, 1, mono), true);
  const [l, r] = take.take(0, 128);
  assert.deepEqual([...r], [...l]);
  // Asking past what came is an error, not silence passed off as the plugin's sound
  assert.throws(() => take.take(128, 256));
  // Many small chunks, many steps: still every frame once, in order
  const t2 = new HostTake(7);
  let sent = 0;
  const got = [];
  for (let step = 1; step <= 50; step++) {
    const to = step * 333;
    while (t2.received < t2.needs(to)) {
      assert.equal(t2.add(sent, 128, 2, hostChunk(sent, 128)), true);
      sent += 128;
    }
    got.push(...t2.take((step - 1) * 333, to)[0]);
  }
  assert.equal(got.length, 50 * 333);
  assert.ok(got.every((v, i) => v === i + 7));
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
