// The Lush room's shimmer (src/audio/effects/lushReverb.ts): at 0 the kernel is sample for sample
// what it was before there was a shimmer; turned up, the tail climbs an octave, lasts about as long
// as the decay asks, stays finite and dies away, and bows out while frozen. And the setting's way
// through an export (lushAfter.ts, the Export dialog) and a project file (project.ts). Run with
// `npm test`.
import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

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

const { createLushKernel, LUSH_WORKLET_SOURCE } = await import('../src/audio/effects/lushReverb.ts');
const { lushReverbOf, lushShimmer } = await import('../src/audio/effects/lushAfter.ts');

/**
 * The kernel over half a second of noise and then silence, 3 s in blocks of 128: kind 0 at a steady
 * decay, kind 1 with the decay and size moving and a freeze held for half a second. `shimmer`
 * undefined: called as before the shimmer existed (nine arguments).
 */
function render(sr, kind, shimmer) {
  const k = createLushKernel(sr, { low: 1.3, preDelay: 0.01 });
  const n = Math.round(3 * sr);
  const inp = new Float32Array(n);
  let s = 12345;
  for (let i = 0; i < Math.round(0.4 * sr); i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    inp[i] = (s / 2 ** 32 - 0.5) * 0.5;
  }
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  for (let i = 0; i < n; i += 128) {
    const t = i / sr;
    const decay = kind === 0 ? 2.4 : t < 1 ? 1.5 : 6;
    const size = kind === 0 ? 1 : t < 1.5 ? 1 : 1.4;
    const freeze = kind === 1 && t > 1.8 && t < 2.3 ? 1 : 0;
    const args = [inp.subarray(i, i + 128), inp.subarray(i, i + 128), L.subarray(i, i + 128), R.subarray(i, i + 128), 128, decay, 0.5, size, freeze];
    if (shimmer !== undefined) args.push(shimmer);
    k.process(...args);
  }
  return [L, R];
}
const hashOf = ([L, R]) => createHash('sha256').update(Buffer.from(L.buffer)).update(Buffer.from(R.buffer)).digest('hex').slice(0, 16);

/** render()'s hashes from the kernel as it was before the shimmer (commit 8f5b26f), by rate and kind. */
const BEFORE = { '44100/0': 'b0bed2a59c76814d', '44100/1': '5a6268dfa2c5a667', '48000/0': '553c8c1e516b8b43', '48000/1': '4dabb6a2fb4b938b' };

test('shimmer at 0 (or not given) is the room exactly as it was before there was a shimmer', () => {
  for (const [key, hash] of Object.entries(BEFORE)) {
    const [sr, kind] = key.split('/').map(Number);
    assert.equal(hashOf(render(sr, kind)), hash, `${key}, not given`);
    assert.equal(hashOf(render(sr, kind, 0)), hash, `${key}, at 0`);
  }
});

const SR = 48000;
/** The level (dB) of `x` in a band, from single-frequency (Goertzel) measures every 4 Hz */
function band(x, lo, hi, sr = SR) {
  let e = 0;
  let n = 0;
  for (let f = lo; f <= hi; f += 4) {
    const w = (2 * Math.PI * f) / sr;
    let s1 = 0;
    let s2 = 0;
    for (let i = 0; i < x.length; i++) {
      const v = x[i] + 2 * Math.cos(w) * s1 - s2;
      s2 = s1;
      s1 = v;
    }
    e += (s1 * s1 + s2 * s2 - 2 * Math.cos(w) * s1 * s2) / x.length ** 2;
    n++;
  }
  return 10 * Math.log10(e / n + 1e-30);
}
const rms = (x) => 10 * Math.log10(x.reduce((s, v) => s + v * v, 0) / x.length + 1e-300);
/** Half a second of a 440 Hz tone into the room, then silence: the left side */
function tone(sr, shimmer, decay, seconds, freeze = () => 0) {
  const k = createLushKernel(sr, { low: 1.25, preDelay: 0.01 });
  const n = Math.round(seconds * sr);
  const inp = new Float32Array(n);
  for (let i = 0; i < Math.round(0.5 * sr); i++) inp[i] = 0.3 * Math.sin((2 * Math.PI * 440 * i) / sr);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  for (let i = 0; i < n; i += 128) k.process(inp.subarray(i, i + 128), inp.subarray(i, i + 128), L.subarray(i, i + 128), R.subarray(i, i + 128), 128, decay, 0.55, 1, freeze(i / sr), shimmer);
  return L;
}

test('shimmer lifts the tail an octave and more, at every rate', () => {
  for (const sr of [44100, 48000, 96000]) {
    const at = (x) => x.subarray(Math.round(1.5 * sr), Math.round(3 * sr));
    const plain = at(tone(sr, 0, 4, 3));
    const lifted = at(tone(sr, 0.6, 4, 3));
    // An octave up: next to nothing in the plain room, plenty with the shimmer
    assert.ok(band(lifted, 800, 960, sr) - band(plain, 800, 960, sr) > 15, `${sr}: the octave`);
    assert.ok(band(lifted, 1600, 1920, sr) - band(plain, 1600, 1920, sr) > 15, `${sr}: two octaves`);
    // ...and the tail about as loud as the plain room's (within 10 dB at 1.5 to 3 s)
    assert.ok(Math.abs(rms(lifted) - rms(plain)) < 10, `${sr}: tail ${rms(lifted).toFixed(1)} against ${rms(plain).toFixed(1)}`);
  }
});

/**
 * The room's RT60 (seconds) after half a second of a 440 Hz tone or of noise, by Schroeder's
 * backward integration of both sides: the fall from -5 to -35 dB, twice.
 */
function rt60(sr, source, decay, shimmer) {
  const k = createLushKernel(sr, { low: 1.3, preDelay: 0.01 });
  const n = Math.round((decay * 1.8 + 1.5) * sr);
  const inp = new Float32Array(n);
  let s = 1;
  for (let i = 0; i < Math.round(0.5 * sr); i++) {
    s = (s * 1103515245 + 12345) >>> 0;
    inp[i] = source === 'noise' ? (s / 2 ** 32 - 0.5) * 0.5 : 0.3 * Math.sin((2 * Math.PI * 440 * i) / sr);
  }
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  for (let i = 0; i < n; i += 128) k.process(inp.subarray(i, i + 128), inp.subarray(i, i + 128), L.subarray(i, i + 128), R.subarray(i, i + 128), 128, decay, 0.5, 1, 0, shimmer);
  const a = Math.round(0.5 * sr);
  const e = new Float64Array(n - a);
  let acc = 0;
  for (let i = n - 1; i >= a; i--) {
    acc += L[i] * L[i] + R[i] * R[i];
    e[i - a] = acc;
  }
  let t5 = -1;
  for (let i = 0; i < e.length; i++) {
    const d = 10 * Math.log10(e[i] / e[0]);
    if (t5 < 0 && d <= -5) t5 = i;
    if (d <= -35) return ((i - t5) / sr) * 2;
  }
  return Infinity;
}

test('the shimmer keeps the tail about as long as the decay asks, tones and noise, short and long', () => {
  // (What climbs is made up for, and a long tail climbs slowly: a pure tone, the worst case, keeps
  // 85% of its RT60 up to 60% shimmer, and 80% all the way up)
  for (const sr of [44100, 48000]) {
    for (const source of ['tone', 'noise']) {
      for (const decay of [2.4, 5, 11]) {
        const plain = rt60(sr, source, decay, 0);
        for (const [shimmer, least] of [[0.3, 0.85], [0.6, 0.85], [1, 0.8]]) {
          const rt = rt60(sr, source, decay, shimmer);
          assert.ok(rt >= least * plain && rt <= 1.1 * plain, `${sr} ${source} decay ${decay}, shimmer ${shimmer}: RT60 ${rt.toFixed(2)} s against ${plain.toFixed(2)} s`);
        }
      }
    }
  }
});

test('with the shimmer all the way up the tail stays finite and dies away, at the longest decay too', () => {
  const sr = 44100;
  const x = tone(sr, 1, 12, 20);
  assert.ok(x.every(Number.isFinite));
  const second = (t) => rms(x.subarray(Math.round(t * sr), Math.round((t + 1) * sr)));
  assert.ok(second(2) < second(0.5), 'falls after the note');
  assert.ok(second(18) < second(2) - 40, `dies away: ${second(2).toFixed(0)} dB at 2 s, ${second(18).toFixed(0)} dB at 18 s`);
  // An endless decay holds what it has, never more
  const held = tone(sr, 1, 1e6, 20);
  const peak = held.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  assert.ok(held.every(Number.isFinite) && peak < 1, `peak ${peak}`);
  const late = (t) => rms(held.subarray(Math.round(t * sr), Math.round((t + 1) * sr)));
  assert.ok(late(18) <= late(8) + 0.5, `endless: ${late(8).toFixed(1)} then ${late(18).toFixed(1)} dB`);
});

test('frozen, the shimmer bows out: the held tail stays as it is', () => {
  const sr = 48000;
  const x = tone(sr, 1, 3, 8, (t) => (t > 1 ? 1 : 0));
  const second = (t) => rms(x.subarray(Math.round(t * sr), Math.round((t + 1) * sr)));
  assert.ok(Math.abs(second(6) - second(3)) < 1, `${second(3).toFixed(1)} then ${second(6).toFixed(1)} dB`);
});

test('the export passes the shimmer on, and odd values are none', () => {
  assert.equal(lushShimmer(undefined), 0);
  assert.equal(lushShimmer(-1), 0);
  assert.equal(lushShimmer(NaN), 0);
  assert.equal(lushShimmer(0.4), 0.4);
  assert.equal(lushShimmer(7), 1);
  const n = 44100;
  const send = new Float32Array(n);
  for (let i = 0; i < 2000; i++) send[i] = Math.sin(i / 10) * 0.3;
  const same = (a, b) => a.every((v, i) => v === b[i]);
  const [l0] = lushReverbOf(send, send, 44100, 3);
  const [lz] = lushReverbOf(send, send, 44100, 3, 0);
  const [ls] = lushReverbOf(send, send, 44100, 3, 0.6);
  assert.ok(same(l0, lz));
  assert.ok(!same(l0, ls));
  // The worklet has the param
  assert.match(LUSH_WORKLET_SOURCE, /name: 'shimmer'/);
  assert.match(LUSH_WORKLET_SOURCE, /parameters\.shimmer\[0\]/);
  const make = new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', LUSH_WORKLET_SOURCE);
  let made;
  make(class { constructor() { this.port = {}; } }, (name, cls) => (made = cls), 48000);
  const node = new made({ processorOptions: { low: 1.25 } });
  const out = [new Float32Array(128), new Float32Array(128)];
  const one = new Float32Array(128);
  one[0] = 1;
  for (let i = 0; i < 40; i++) node.process([[i ? new Float32Array(128) : one]], [out], { decay: [2.4], high: [0.5], size: [1], freeze: [0], shimmer: [0.8] });
  assert.ok(out[0].some((v) => v !== 0) && out[0].every(Number.isFinite));
});

test("the Export dialog's renders take the master's effects as playback does (masterFxOf), the shimmer included", async () => {
  const { readFileSync, readdirSync } = await import('node:fs');
  const { join } = await import('node:path');
  const dialog = readFileSync(new URL('../src/components/timeline/ExportDialog.tsx', import.meta.url), 'utf8');
  assert.match(dialog, /masterFxOf\(\{[^}]*masterShimmer: shimmer/);
  assert.match(dialog, /s\.masterShimmer/);
  // No render anywhere builds the master's effects by hand from the store's settings (it would
  // leave the shimmer out). (The store makes songs, the starters' rooms among them: not renders)
  const src = new URL('../src/', import.meta.url).pathname;
  const files = readdirSync(src, { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !f.startsWith('store'));
  const byHand = files.filter((f) => /\{\s*reverbDecay\s*,\s*delayTime\b/.test(readFileSync(join(src, f), 'utf8')));
  assert.deepEqual(byHand, []);
});

test('a project keeps its shimmer; one without it opens without it', async () => {
  const { serializeProject, parseProject } = await import('../src/store/project.ts');
  const p = { name: 'Shimmer', bpm: 120, swing: 0, loopRegion: { inBar: 1, outBar: 5, enabled: false }, tracks: [], clips: [] };
  const masterFx = { reverbDecay: 5, delayTime: '8n', delayFeedback: 0.3, roomStyle: 'lush' };
  const back = (fx) => parseProject(JSON.parse(JSON.stringify(serializeProject({ ...p, masterFx: fx })))).masterFx;
  assert.equal(back({ ...masterFx, shimmer: 0.45 }).shimmer, 0.45);
  assert.equal(back({ ...masterFx, shimmer: 3 }).shimmer, 1);
  assert.ok(!('shimmer' in back(masterFx)));
  assert.ok(!('shimmer' in back({ ...masterFx, shimmer: 0 })));
  assert.ok(!('shimmer' in back({ ...masterFx, shimmer: 'lots' })));
});
