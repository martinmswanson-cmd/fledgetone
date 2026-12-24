// Unit tests for the loudness meter maths (src/audio/loudness.ts): K-weighting, gating, true peak
// and the normalize gain, against the test signals of ITU-R BS.1770 / EBU Tech 3341. Run with `npm test`.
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

const { createLoudnessAnalyser, normalizeGainDb, sharedGainDb, truePeakOf, LOUDNESS_WORKLET_SOURCE, LOUDNESS_WORKER_SOURCE, formatLufs, formatDbtp, exportedWords, loudnessWords, versionWords, notMatchedWords, isSilent, unmeasured } = await import('../src/audio/loudness.ts');

const near = (a, b, tol, what = '') => assert.ok(Math.abs(a - b) <= tol, `${what} ${a} is not within ${tol} of ${b}`);

/** A stereo sine (the same in both channels) of `seconds` at `dbfs` peak. */
function sine(sampleRate, hz, dbfs, seconds, phase = 0) {
  const n = Math.round(seconds * sampleRate);
  const a = Math.pow(10, dbfs / 20);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = a * Math.sin((2 * Math.PI * hz * i) / sampleRate + phase);
  return out;
}

const measure = (sampleRate, left, right = left) => {
  const analyser = createLoudnessAnalyser(sampleRate);
  analyser.feed(left, right, left.length);
  return analyser.read();
};

test('a 1 kHz stereo sine at -23 dBFS reads -23 LUFS (EBU Tech 3341 case 1), at 44.1 and 48 kHz', () => {
  for (const sr of [44100, 48000]) {
    const r = measure(sr, sine(sr, 1000, -23, 20));
    near(r.integrated, -23, 0.1, `integrated at ${sr}`);
    near(r.momentary, -23, 0.1, `momentary at ${sr}`);
    near(r.shortTerm, -23, 0.1, `short-term at ${sr}`);
    near(r.truePeakMax, -23, 0.15, `true peak at ${sr}`);
    near(r.seconds, 20, 1e-9);
  }
});

test('K-weighting: lows count for less and highs for more, as the standard intends', () => {
  const sr = 48000;
  const low = measure(sr, sine(sr, 60, -23, 10)).integrated;
  const mid = measure(sr, sine(sr, 1000, -23, 10)).integrated;
  const high = measure(sr, sine(sr, 8000, -23, 10)).integrated;
  assert.ok(low < mid - 2, `60 Hz (${low}) should read well under 1 kHz (${mid})`);
  // The shelf gives +4 dB at the top but is already up 0.7 dB at 1 kHz
  near(high, mid + 3.3, 0.3, '8 kHz sits on the +4 dB shelf');
});

test('silence reads -inf everywhere; a mono signal in one channel is 3 dB quieter than in both', () => {
  const sr = 48000;
  const quiet = measure(sr, new Float32Array(sr * 2));
  assert.equal(quiet.integrated, -Infinity);
  assert.equal(quiet.momentary, -Infinity);
  assert.equal(quiet.truePeakMax, -Infinity);
  const one = measure(sr, sine(sr, 1000, -23, 10), new Float32Array(sr * 10));
  near(one.integrated, -26, 0.1, 'one channel');
});

test('gating: a quiet stretch 17 dB under the loud one is left out of the integrated loudness', () => {
  const sr = 48000;
  const loud = sine(sr, 1000, -23, 20);
  const quiet = sine(sr, 1000, -40, 20);
  const both = new Float32Array(loud.length + quiet.length);
  both.set(loud);
  both.set(quiet, loud.length);
  const r = measure(sr, both);
  // Without the relative gate the mix would read about -26; with it only the loud part counts
  near(r.integrated, -23, 0.1, 'gated');
  // Short-term is over the last 3 s only, so it reads the quiet part
  near(r.shortTerm, -40, 0.1, 'short-term');
  // ...and anything under -70 LUFS is gated absolutely
  const floor = sine(sr, 1000, -80, 20);
  const withFloor = new Float32Array(loud.length + floor.length);
  withFloor.set(loud);
  withFloor.set(floor, loud.length);
  near(measure(sr, withFloor).integrated, -23, 0.1, 'absolute gate');
});

test('true peak finds peaks between samples: a sine at a quarter of the sample rate, 45 degrees off', () => {
  const sr = 48000;
  // Every sample sits at +-0.707 of the amplitude; the wave itself reaches the full amplitude
  // (Faded in and out over 50 ms: a sine that starts at once rings over its amplitude there)
  const fade = 2400;
  const signal = sine(sr, sr / 4, -6, 2, Math.PI / 4).map((v, i, all) => v * Math.min(1, Math.min(i, all.length - i) / fade));
  let samplePeak = 0;
  for (const v of signal) samplePeak = Math.max(samplePeak, Math.abs(v));
  near(20 * Math.log10(samplePeak), -9, 0.05, 'sample peak');
  const r = measure(sr, signal);
  // +3.01 dB over the samples (BS.1770's own 4x example filter read 0.22 dB over the wave)
  near(r.truePeakMax - 20 * Math.log10(samplePeak), 3.01, 0.03, 'true peak over the sample peak');
  near(r.truePeakMax, -6, 0.03, 'true peak');
  near(r.truePeak, -6, 0.03, 'recent true peak');
  near(20 * Math.log10(truePeakOf([signal])), -6, 0.03, 'truePeakOf');
});

test('true peak of sines up to 20 kHz: within 0.08 dB of the wave, never over (at 44.1 and 48 kHz)', () => {
  for (const sr of [44100, 48000]) {
    for (let hz = 500; hz <= 20000; hz += 500) {
      for (const phase of [0, 0.4, Math.PI / 4, 1.2]) {
        // Faded in and out, so the start and end don't ring
        const n = 2400;
        const edge = (i) => Math.min(i, n - i);
        const x = sine(sr, hz, -6, n / sr, phase).map((v, i) => (edge(i) < 800 ? v * Math.sin((Math.PI * edge(i)) / 1600) ** 2 : v));
        const tp = 20 * Math.log10(truePeakOf([x]));
        assert.ok(tp <= -6 + 0.01 && tp >= -6 - 0.08, `${hz} Hz at ${sr}, phase ${phase}: ${tp.toFixed(3)} dBTP`);
        near(measure(sr, x).truePeakMax, tp, 1e-6, `the analyser agrees at ${hz} Hz`);
      }
    }
  }
});

test('reset forgets everything, and readings before the first full block are partial, not wrong', () => {
  const sr = 48000;
  const analyser = createLoudnessAnalyser(sr);
  analyser.feed(sine(sr, 1000, -23, 5), sine(sr, 1000, -23, 5), sr * 5);
  near(analyser.read().integrated, -23, 0.1);
  analyser.reset();
  const empty = analyser.read();
  assert.equal(empty.integrated, -Infinity);
  assert.equal(empty.seconds, 0);
  // 50 ms in: no block banked yet
  analyser.feed(sine(sr, 1000, -23, 0.05), sine(sr, 1000, -23, 0.05), Math.round(sr * 0.05));
  assert.equal(analyser.read().momentary, -Infinity);
  // Half a second in: momentary reads, integrated too (one gating block)
  analyser.feed(sine(sr, 1000, -23, 0.45), sine(sr, 1000, -23, 0.45), Math.round(sr * 0.45));
  near(analyser.read().momentary, -23, 0.2);
  assert.ok(Number.isFinite(analyser.read().integrated));
});

test('feeding in blocks of 128 gives the same reading as all at once', () => {
  const sr = 44100;
  const left = sine(sr, 440, -12, 3);
  const right = sine(sr, 660, -18, 3, 1);
  const whole = measure(sr, left, right);
  const analyser = createLoudnessAnalyser(sr);
  for (let at = 0; at < left.length; at += 128) {
    const n = Math.min(128, left.length - at);
    analyser.feed(left.subarray(at, at + n), right.subarray(at, at + n), n);
  }
  const blocks = analyser.read();
  near(blocks.integrated, whole.integrated, 1e-9);
  near(blocks.truePeakMax, whole.truePeakMax, 1e-9);
  near(blocks.shortTerm, whole.shortTerm, 1e-9);
});

test('one gain for an intro and its loop keeps the louder of their peaks under the ceiling', () => {
  // A quiet loop (-42.6 LUFS, -30 dBTP) after a loud intro (-1.9 dBTP): measured by the loop alone
  // it took +28.6 dB and the intro came out at +26.7 dBTP
  const loop = { integrated: -42.6, truePeakMax: -30 };
  assert.deepEqual(normalizeGainDb(loop), { gainDb: 28.6, limited: false });
  const shared = sharedGainDb(loop, [-1.9]);
  near(shared.gainDb, 0.9, 1e-9);
  assert.equal(shared.limited, true);
  assert.equal(shared.peakDbtp, -1.9);
  assert.ok(shared.peakDbtp + shared.gainDb <= -1 + 1e-9);
  // A quieter intro changes nothing; a silent one (-inf) neither
  assert.deepEqual(sharedGainDb({ integrated: -18, truePeakMax: -6 }, [-12, -Infinity]), { gainDb: 4, limited: false, peakDbtp: -6 });
  // A silent loop: no gain, whatever the intro
  assert.equal(sharedGainDb({ integrated: -Infinity, truePeakMax: -Infinity }, [-1]).gainDb, 0);
});

test('the normalize gain reaches -14 LUFS unless the -1 dBTP ceiling holds it back', () => {
  assert.deepEqual(normalizeGainDb({ integrated: -18, truePeakMax: -6 }), { gainDb: 4, limited: false });
  assert.deepEqual(normalizeGainDb({ integrated: -18, truePeakMax: -3 }), { gainDb: 2, limited: true });
  assert.deepEqual(normalizeGainDb({ integrated: -8, truePeakMax: -0.5 }), { gainDb: -6, limited: false });
  assert.deepEqual(normalizeGainDb({ integrated: -Infinity, truePeakMax: -Infinity }), { gainDb: 0, limited: false });
  assert.deepEqual(normalizeGainDb({ integrated: -20, truePeakMax: -10 }, -16, -2), { gainDb: 4, limited: false });
  assert.equal(formatLufs(-14.04), '-14.0 LUFS');
  assert.equal(formatDbtp(-0.96), '-1.0 dBTP');
});

test('no reading is told in plain words, never as -inf: silent, too quiet to measure, or too short', () => {
  assert.equal(formatLufs(-Infinity), 'under -70 LUFS');
  assert.equal(formatDbtp(-Infinity), 'silent');
  // Digital silence (every sample zero): no loudness and no peak
  const sr = 48000;
  const zero = measure(sr, new Float32Array(sr * 2));
  assert.equal(exportedWords(zero.integrated, zero.truePeakMax, zero.seconds), "it's silent (nothing plays in this range)");
  assert.equal(exportedWords(zero.integrated, zero.truePeakMax, zero.seconds, 'in the song'), "it's silent (nothing plays in the song)");
  assert.equal(loudnessWords(zero.integrated, zero.truePeakMax, zero.seconds), 'silent');
  // A tone you can hear, every 400 ms of it under the -70 LUFS gate: no loudness, but a peak
  const hush = measure(sr, sine(sr, 1000, -75, 2));
  assert.equal(hush.integrated, -Infinity);
  assert.ok(Number.isFinite(hush.truePeakMax));
  assert.ok(unmeasured(hush.integrated, hush.truePeakMax) && !isSilent(hush.truePeakMax));
  assert.equal(exportedWords(hush.integrated, hush.truePeakMax, hush.seconds), `under -70 LUFS (too quiet to measure), peak ${hush.truePeakMax.toFixed(1)} dBTP`);
  assert.equal(loudnessWords(hush.integrated, hush.truePeakMax, hush.seconds, 'true peak'), `under -70 LUFS (too quiet to measure), true peak ${hush.truePeakMax.toFixed(1)} dBTP`);
  assert.equal(notMatchedWords(hush.seconds), '. Too quiet to match the loudness target, so it is left at its own level');
  // A loud blip shorter than one 400 ms block has no loudness either: it isn't quiet
  const blip = measure(sr, sine(sr, 1000, -6, 0.2));
  assert.equal(blip.integrated, -Infinity);
  assert.equal(exportedWords(blip.integrated, blip.truePeakMax, blip.seconds), `too short to measure its loudness, peak ${blip.truePeakMax.toFixed(1)} dBTP`);
  assert.equal(notMatchedWords(blip.seconds), '. Too short to match the loudness target, so it is left at its own level');
  // A reading: the numbers, as before
  assert.equal(exportedWords(-14.04, -1.04, 30), '-14.0 LUFS, peak -1.0 dBTP');
  // One version of several
  assert.equal(versionWords('underscore', zero, true), 'underscore: silent');
  assert.equal(versionWords('underscore', hush, false), 'underscore under -70 LUFS (too quiet to measure)');
  assert.equal(versionWords('underscore', hush, true), 'underscore under -70 LUFS (too quiet to measure), not matched to the target');
  assert.equal(versionWords('full', { integrated: -14.04, truePeakMax: -1, seconds: 30 }, true), 'full -14.0 LUFS');
  for (const words of [exportedWords(zero.integrated, zero.truePeakMax), exportedWords(hush.integrated, hush.truePeakMax), versionWords('x', hush, true), formatLufs(NaN), formatDbtp(NaN)]) {
    assert.doesNotMatch(words, /inf|NaN/i, words);
  }
});

test('every place that tells a measured loudness says it in these words (no -inf, -Infinity or NaN)', async () => {
  const { readFileSync } = await import('node:fs');
  const src = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const dialog = src('src/components/timeline/ExportDialog.tsx');
  assert.match(dialog, /exportedWords\(m\.reading\.integrated, m\.reading\.truePeakMax, m\.reading\.seconds\)/);
  assert.match(dialog, /versionWords\(m\.label\.toLowerCase\(\), m\.reading, settings\.normalize\)/);
  assert.match(dialog, /settings\.normalize && unmeasured\(reading\.integrated, reading\.truePeakMax\)\) note \+= notMatchedWords/);
  assert.match(dialog, /exportedWords\(videoLufs, videoPeak, reading\.seconds\)/);
  assert.match(dialog, /every stem is silent/);
  assert.match(dialog, /every layer is silent/);
  const store = src('src/components/timeline/BeatStoreDialog.tsx');
  assert.match(store, /Loudness: \$\{loudnessWords\(reading\.integrated, reading\.truePeakMax, reading\.seconds, 'true peak'\)\}/);
  assert.match(store, /exportedWords\(reading\.integrated, reading\.truePeakMax, reading\.seconds\)/);
  assert.match(src('src/components/inspector/MixCheckPanel.tsx'), /loudnessWords\(analysis\.lufs, analysis\.truePeakDb\)/);
  assert.match(src('src/components/inspector/ReferencePanel.tsx'), /isSilent\(ref\.truePeakDb\) \? 'silent' : formatLufs\(ref\.lufs\)/);
  // Pocket's MP3 says what the studio's Export says
  const pocket = src('src/pocket/PocketShare.tsx');
  assert.doesNotMatch(pocket, /lufs\.toFixed/);
  assert.match(pocket, /exportedWords\(out\.lufs, out\.peakDbtp, out\.seconds, 'in the song'\)/);
  // A song file rendered from the command line says silent / too quiet, and claims no target it didn't reach
  const runtime = src('src/runtime/render.ts');
  assert.match(runtime, /It is silent: nothing plays in this range\./);
  assert.match(runtime, /reading\.integrated - held\.trimDb, peak, !quiet\)/);
  for (const path of ['src/components/timeline/ExportDialog.tsx', 'src/components/timeline/BeatStoreDialog.tsx', 'src/components/inspector/MixCheckPanel.tsx', 'src/components/inspector/ReferencePanel.tsx', 'src/audio/loudness.ts']) {
    assert.doesNotMatch(src(path), /-inf (LUFS|dBTP)/, path);
  }
});

test('the worklet source is self-contained: it runs with only the worklet globals', () => {
  const registered = {};
  const globals = {
    sampleRate: 48000,
    AudioWorkletProcessor: class {
      constructor() {
        this.port = { postMessage: (m) => this.port.posted.push(m), posted: [] };
      }
    },
    registerProcessor: (name, cls) => (registered[name] = cls),
  };
  new Function(...Object.keys(globals), LOUDNESS_WORKLET_SOURCE)(...Object.values(globals));
  const Processor = registered['bbx-loudness'];
  assert.ok(Processor, 'registered');
  const p = new Processor();
  const left = sine(48000, 1000, -23, 1);
  for (let at = 0; at < left.length; at += 128) assert.equal(p.process([[left.subarray(at, at + 128), left.subarray(at, at + 128)]]), true);
  // About ten readings a second
  assert.ok(p.port.posted.length >= 9 && p.port.posted.length <= 11, `posted ${p.port.posted.length}`);
  near(p.port.posted.at(-1).momentary, -23, 0.1);
  p.port.onmessage({ data: 'reset' });
  assert.equal(p.process([[]]), true);
  p.port.onmessage({ data: 'dispose' });
  assert.equal(p.process([[]]), false);
});

test('the meter worklet and the export Worker run their own copy of the analyser', () => {
  // Their source is the analyser's text plus the constants it's given (in a minified build, its
  // module's own names don't exist there, so nothing may be left for it to find outside)
  const sr = 48000;
  const x = new Float32Array(sr * 3);
  for (let i = 0; i < x.length; i++) x[i] = 0.1 * Math.sin((2 * Math.PI * 1000 * i) / sr);
  const direct = createLoudnessAnalyser(sr);
  direct.feed(x, x, x.length);
  const want = direct.read().integrated;

  let workerReading;
  const self = { postMessage: (m) => (workerReading = m) };
  new Function('self', LOUDNESS_WORKER_SOURCE)(self);
  self.onmessage({ data: { channels: [x, x], sampleRate: sr } });
  assert.ok(Math.abs(workerReading.integrated - want) < 1e-6);

  let Proc;
  let posted;
  const AudioWorkletProcessor = class { constructor() { this.port = { postMessage: (m) => (posted = m) }; } };
  new Function('sampleRate', 'AudioWorkletProcessor', 'registerProcessor', LOUDNESS_WORKLET_SOURCE)(sr, AudioWorkletProcessor, (_, c) => (Proc = c));
  const p = new Proc();
  for (let at = 0; at < x.length; at += 128) p.process([[x.subarray(at, at + 128), x.subarray(at, at + 128)]]);
  assert.ok(Math.abs(posted.integrated - want) < 0.01);
});

test('the peak finder skips work only where no point could pass: the same peaks as running the whole filter, on random and adversarial signals', async () => {
  const { TRUE_PEAK_PHASES, TRUE_PEAK_PLAN, createPeakFinder } = await import('../src/audio/truePeakFilter.ts');
  const taps = TRUE_PEAK_PHASES[0].length;
  const half = taps / 2;
  // Every point between the samples half - 1 and half back, worked out in full
  const exactAt = (x, i) => {
    let m = Math.max(Math.abs(x[i - half + 1] ?? 0), Math.abs(x[i - half] ?? 0));
    for (const h of TRUE_PEAK_PHASES) {
      let acc = 0;
      for (let k = 0; k < taps; k++) acc += h[k] * (x[i - k] ?? 0);
      m = Math.max(m, Math.abs(acc));
    }
    return m;
  };
  let s = 99;
  const rnd = () => (s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32;
  const kinds = [
    (n) => Float32Array.from({ length: n }, () => rnd() * 2 - 1),
    (n) => Float32Array.from({ length: n }, () => (rnd() < 0.5 ? -1 : 1)),
    // Alternating full-scale samples (the most a point can pass the samples by), with holes
    (n) => Float32Array.from({ length: n }, (_, i) => (i % 2 ? 1 : -1) * (rnd() < 0.9 ? 1 : 0)),
    (n) => {
      const f = rnd() * 0.5;
      const ph = rnd() * 6.3;
      return Float32Array.from({ length: n }, (_, i) => Math.sin(2 * Math.PI * f * i + ph));
    },
    (n) => Float32Array.from({ length: n }, () => (rnd() < 0.05 ? (rnd() < 0.5 ? -1 : 1) : 0)),
    (n) => {
      let y = 0;
      return Float32Array.from({ length: n }, () => (y = Math.max(-1, Math.min(1, y + (rnd() - 0.5) * 0.3))));
    },
    // Square-ish near Nyquist, the levels jumping about
    (n) => {
      const f = 0.45 + rnd() * 0.05;
      return Float32Array.from({ length: n }, (_, i) => Math.sign(Math.sin(2 * Math.PI * f * i)) * (0.5 + 0.5 * rnd()));
    },
  ];
  let checks = 0;
  for (let trial = 0; trial < 700; trial++) {
    const x = kinds[trial % kinds.length](160);
    const finder = createPeakFinder(TRUE_PEAK_PLAN);
    for (let i = 0; i < x.length; i++) {
      finder.push(x[i]);
      const exact = exactAt(x, i);
      // Thresholds just under, at and over the true answer, and anywhere
      for (const over of [exact * 0.9, exact * 0.9999, exact * (1 - 1e-9), exact, exact * 1.001, rnd() * 1.5]) {
        const got = finder.peak(over);
        checks++;
        if (exact > over) assert.ok(Math.abs(got - exact) <= 1e-12 * Math.max(1, exact), `trial ${trial} sample ${i}: ${got} for ${exact} over ${over}`);
        else assert.ok(got <= over * (1 + 1e-12) && got >= Math.max(Math.abs(x[i - half + 1] ?? 0), Math.abs(x[i - half] ?? 0)) - 1e-12, `trial ${trial} sample ${i}: ${got} for ${exact} under ${over}`);
      }
    }
  }
  assert.ok(checks > 600000);
  // And the meter reads what the whole filter reads, on a bright, loud signal near its peak all the time
  const sr = 44100;
  const x = Float32Array.from({ length: sr }, (_, i) => 0.9 * Math.sin(i * 1.9) * (0.7 + 0.3 * rnd()));
  let want = 0;
  for (let i = 0; i < x.length; i++) want = Math.max(want, Math.abs(x[i]), exactAt(x, i));
  near(20 * Math.log10(truePeakOf([x])), 20 * Math.log10(want), 1e-9, 'truePeakOf');
  near(measure(sr, x).truePeakMax, 20 * Math.log10(want), 1e-9, 'the analyser');
});

test('a seamless loop is limited round its seam: its end leads into its start without a jump in gain', async () => {
  const { reachTarget, targetById } = await import('../src/audio/loudnessTarget.ts');
  const { measureLoudness } = await import('../src/audio/loudness.ts');
  // 2 s loop: a kick every half second over a quiet pad, far under the Loud target (so the limiter works)
  const sr = 44100;
  const n = 2 * sr;
  const make = () => Float32Array.from({ length: n }, (_, i) => {
    const t = (i % (sr / 2)) / sr;
    return 0.6 * Math.exp(-t * 8) * Math.sin(2 * Math.PI * 60 * t) + 0.05 * Math.sin((2 * Math.PI * 220 * i) / sr);
  });
  const orig = make();
  // The gain (dB) over the 200 samples before `end`: the pad just before a kick
  const gainBefore = (ch, end) => {
    let num = 0;
    let den = 0;
    for (let i = end - 200; i < end; i++) {
      num += ch[i] * orig[i];
      den += orig[i] * orig[i];
    }
    return 20 * Math.log10(num / den);
  };
  for (const loop of [false, true]) {
    const ch = [make(), make()];
    const reading = await measureLoudness(ch, sr);
    await reachTarget(ch, sr, reading, targetById('loud'), undefined, undefined, loop);
    // Before the kick that comes round at the seam, as before any other kick
    const step = Math.abs(gainBefore(ch[0], n) - gainBefore(ch[0], sr / 2));
    if (loop) assert.ok(step < 0.1, `the gain steps ${step.toFixed(2)} dB at the seam`);
    else assert.ok(step > 1, 'limited from silence to silence, the end runs hotter (the case this guards against)');
  }
});

test('two renders of the same moments compared block for block: a change that quiets the quiet parts reads quieter, not louder (scan r8)', async () => {
  const { pairedLoudnessDiff } = await import('../src/audio/loudness.ts');
  const sr = 48000;
  const join = (...parts) => {
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  };
  const run = (x) => {
    const a = createLoudnessAnalyser(sr);
    a.feed(x, x, x.length);
    return { integrated: a.read().integrated, blocks: a.blocks() };
  };
  // A loud intro, then a long part 10 dB under it (inside the relative gate); the suggestion turns
  // that part down 12 dB more (under the gate): its integrated loudness alone reads only the intro
  const before = run(join(sine(sr, 1000, -14, 8), sine(sr, 1000, -24, 50)));
  const after = run(join(sine(sr, 1000, -14, 8), sine(sr, 1000, -36, 50)));
  assert.ok(after.integrated - before.integrated > 3, `alone, the after reads louder: ${after.integrated} against ${before.integrated}`);
  const diff = pairedLoudnessDiff(before.blocks, after.blocks);
  assert.ok(diff < -1, `over the same moments it is quieter: ${diff}`);
  // A change of level everywhere reads as exactly that change, whatever the gate
  const quiet = run(join(sine(sr, 1000, -22, 8), sine(sr, 1000, -32, 50)));
  near(pairedLoudnessDiff(before.blocks, quiet.blocks), -8, 0.01, 'turned down 8 dB');
  near(pairedLoudnessDiff(before.blocks, before.blocks), 0, 1e-9, 'the same');
  // From silence: +Infinity; both silent: 0; not the same length: can't be compared (null)
  const silent = run(new Float32Array(sr * 4));
  const tone = run(sine(sr, 1000, -20, 4));
  assert.equal(pairedLoudnessDiff(silent.blocks, tone.blocks), Infinity);
  assert.equal(pairedLoudnessDiff(silent.blocks, silent.blocks), 0);
  assert.equal(pairedLoudnessDiff(tone.blocks, run(sine(sr, 1000, -20, 6)).blocks), null);
});

test('the Export dialog renders the notes held into a loop region, and plans the file with them', async () => {
  const { readFileSync } = await import('node:fs');
  const dialog = readFileSync(new URL('../src/components/timeline/ExportDialog.tsx', import.meta.url), 'utf8');
  // What it says (length, stems, ring-out) and what it renders both go through withRunIn, each from
  // the song's own clips: never from clips a run-in has already begun again
  assert.match(dialog, /const planned = useMemo\(\(\) => withRunIn\(chosen\), \[chosen\]\)/);
  assert.match(dialog, /const opts: RenderOptions = withRunIn\(\{\s*\.\.\.chosen,/);
  assert.equal(dialog.match(/\.\.\.planned/g), null);
});
