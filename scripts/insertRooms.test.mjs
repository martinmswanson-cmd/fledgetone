// The Reverb insert's room choice (TrackFx.reverb.roomStyle) and its pre-delay in time with the
// song (TrackFx.reverb.preSync): saved and opened (older songs keep the chamber and a pre-delay in
// ms, as they sounded), each room about as loud as the chamber at the same Mix, how long each
// rings, and the pre-delay's length at a tempo. Run with `npm test`.
import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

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
const { serializeProject, parseProject } = await import('../src/store/project.ts');
const T = await import('../src/store/timelineTypes.ts');
const R = await import('../src/audio/effects/roomIR.ts');
const tails = await import('../src/audio/effectTails.ts');

const source = (path) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');
const track = (id, reverb = {}) => ({ id, name: id, color: '#fff', instrumentKey: 'piano', isMuted: false, isSoloed: false, isArmed: false, volume: 0, pan: 0, eq: { low: 0, mid: 0, high: 0 }, reverbSend: 0, delaySend: 0, fx: { ...T.defaultTrackFx(), reverb: { ...T.defaultTrackFx().reverb, ...reverb } } });

test('a Reverb insert keeps its room and its pre-delay in time through saving and opening; older songs have the chamber and a pre-delay in ms', () => {
  const p = { name: 'Rooms', bpm: 120, swing: 0, loopRegion: { inBar: 1, outBar: 5, enabled: false }, clips: [], sounds: [] };
  const tracks = [
    track('a', { on: true, roomStyle: 'church', preSync: '1/16' }),
    track('b', { on: true }),
    track('c', { roomStyle: 'lush', preSync: '1/4' }),
    track('d', { roomStyle: 'chamber', preSync: 7 }),
    track('e', { roomStyle: 'plate', room: 'sound-1' }),
  ];
  const back = parseProject(JSON.parse(JSON.stringify(serializeProject({ ...p, tracks }))));
  assert.deepEqual(
    back.tracks.map((t) => [t.fx.reverb.roomStyle, t.fx.reverb.preSync]),
    [['church', '1/16'], [undefined, undefined], [undefined, undefined], [undefined, undefined], ['plate', undefined]]
  );
  // Nothing set is nothing saved: the chamber and a pre-delay in ms, as every song had them
  for (const t of back.tracks.slice(1, 4)) {
    assert.ok(!('roomStyle' in t.fx.reverb) && !('preSync' in t.fx.reverb));
    assert.equal(t.fx.reverb.preDelay, T.defaultTrackFx().reverb.preDelay);
  }
  assert.ok(!('roomStyle' in T.defaultTrackFx().reverb) && !('preSync' in T.defaultTrackFx().reverb));
  // A recorded room and a style can be there together (the recording plays; the style is for when it's taken off)
  assert.equal(back.tracks[4].fx.reverb.room, 'sound-1');
  // Set back to the chamber and off (as the Inspector does): the settings are gone, not left empty
  const off = T.normalizeTrackFx({ ...tracks[0].fx, reverb: { ...tracks[0].fx.reverb, roomStyle: 'chamber', preSync: undefined } });
  assert.ok(!('roomStyle' in off.reverb) && !('preSync' in off.reverb));
  // Every choice is one of the designed rooms (not the lush reverb, which isn't an impulse response)
  for (const id of T.INSERT_ROOM_STYLES) assert.ok(R.ROOM_STYLES[id] && !R.ROOM_STYLES[id].algorithmic, id);
});

test('the pre-delay in time is its note at the song tempo, at most a second; in ms it is as before', () => {
  const at = (preSync, bpm, preDelay = 20) => tails.reverbPreSeconds({ preDelay, preSync }, bpm);
  assert.equal(at(undefined, 120), 0.02);
  assert.equal(at(undefined, 60, 500), 0.2);
  assert.equal(at('1/64', 120), 0.03125);
  assert.equal(at('1/32', 120), 0.0625);
  assert.equal(at('1/16', 120), 0.125);
  assert.equal(at('1/8', 120), 0.25);
  // It follows the tempo: half as long at twice the tempo
  assert.equal(at('1/16', 240), 0.0625);
  assert.ok(Math.abs(at('1/8', 90) - 1 / 3) < 1e-12);
  // A 1/8 note at the slowest tempo (40 BPM) waits 0.75 s; slower than a song can be, it's held at a second
  assert.equal(at('1/8', 40), 0.75);
  assert.equal(at('1/8', 20), tails.REVERB_SYNC_MAX_SECONDS);
});

test("the room answers at its pre-delay, or its own first gap where that's longer (what the synced slider shows)", () => {
  const onset = (reverb, bpm) => tails.reverbOnsetSeconds({ preDelay: 0, ...reverb }, bpm);
  // The church's own gap is 40 ms: a 1/64 at 120 BPM (31 ms) is waited out by it, at 60 BPM (63 ms) it isn't
  assert.equal(onset({ roomStyle: 'church', preSync: '1/64' }, 120), R.ROOM_STYLES.church.preDelay);
  assert.equal(onset({ roomStyle: 'church', preSync: '1/64' }, 60), 0.0625);
  assert.equal(onset({ roomStyle: 'hall', preSync: '1/64' }, 180), R.ROOM_STYLES.hall.preDelay);
  // The plate answers at once: its note, whatever the tempo; an older song's chamber, as before
  assert.equal(onset({ roomStyle: 'plate', preSync: '1/64' }, 240), 0.015625);
  assert.equal(onset({ preDelay: 50 }, 120), 0.05);
  assert.equal(onset({ preDelay: 0 }, 120), R.ROOM_STYLES.chamber.preDelay);
  // A recording has no gap of its own here
  assert.equal(onset({ room: 'snd', roomStyle: 'church', preSync: '1/64' }, 120), 0.03125);
});

test('a room let go is unhooked from the pre-delay too, and a long room keeps its track awake live until it has rung out', () => {
  assert.match(source('audio/effects/spaceFx.ts'), /pre\.disconnect\(t\.feed\)/);
  assert.match(source('audio/liveTracks.ts'), /insertTailSeconds\(\{ reverb: fx\.reverb \}, stripTempo, 60, movingFx\(t\)\) \+ 2/);
});

test("each room rings as long as it lasts, and a pre-delay in time adds its note at the tempo", () => {
  const fx = (reverb) => ({ ...T.defaultTrackFx(), reverb: { ...T.defaultTrackFx().reverb, on: true, preDelay: 0, decay: 3, ...reverb } });
  // An older song's: the chamber, as before
  assert.equal(tails.insertTailSeconds(fx({}), 120), R.roomSeconds('chamber', 3));
  for (const style of T.INSERT_ROOM_STYLES) {
    assert.equal(tails.insertTailSeconds(fx({ roomStyle: style }), 120), R.roomSeconds(style, 3), style);
    // Its impulse response is that long
    assert.equal(R.insertRoomChannels(3, 44100, style)[0].length, Math.round(R.roomSeconds(style, 3) * 44100), style);
  }
  // The church's lows ring longest; the plate's and the studio's least
  assert.ok(tails.insertTailSeconds(fx({ roomStyle: 'church' }), 120) > tails.insertTailSeconds(fx({ roomStyle: 'hall' }), 120));
  assert.ok(tails.insertTailSeconds(fx({ roomStyle: 'hall' }), 120) > tails.insertTailSeconds(fx({}), 120));
  // In time: the note at the tempo it's asked at (an export asks at the song's slowest)
  assert.equal(tails.insertTailSeconds(fx({ preSync: '1/8' }), 60), R.roomSeconds('chamber', 3) + 0.5);
  // ...whatever a lane does to the pre-delay in ms (set aside while it's in time)
  assert.equal(tails.ownInsertTail({ fx: fx({ preSync: '1/16' }), automation: [{ param: 'fx:reverb.preDelay', points: [] }] }, 120), R.roomSeconds('chamber', 3) + 0.125);
  assert.equal(tails.ownInsertTail({ fx: fx({}), automation: [{ param: 'fx:reverb.preDelay', points: [] }] }, 120), R.roomSeconds('chamber', 3) + 0.2);
});

test("the chamber is the room it was, sample for sample, and every other room is its own", () => {
  const hash = (chs) => createHash('sha256').update(Buffer.concat(chs.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)))).digest('hex').slice(0, 16);
  // (The hash of the Reverb insert's room before there was a choice)
  assert.equal(hash(R.insertRoomChannels(2.2, 44100)), '877e95d4207b2ca6');
  assert.equal(R.insertRoomChannels(2.2, 44100, 'chamber'), R.insertRoomChannels(2.2, 44100));
  const hashes = T.INSERT_ROOM_STYLES.map((s) => hash(R.insertRoomChannels(2.2, 44100, s)));
  assert.equal(new Set(hashes).size, hashes.length);
  // Made the same every time
  assert.deepEqual(R.insertRoomChannels(1.35, 48000, 'church'), R.insertRoomChannels(1.35, 48000, 'church').map((c) => c.slice()));
});

// The steady level of pink noise through a room, wet only, through the insert's tone low-pass at
// 9 kHz and K-weighted (dB): from the room's power spectrum.
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}
/** A biquad's power at `f` Hz ([b0, b1, b2, a1, a2] at `sr`). */
const biquadPower = ([b0, b1, b2, a1, a2], f, sr) => {
  const w = (2 * Math.PI * f) / sr;
  const [c1, s1, c2, s2] = [Math.cos(w), Math.sin(w), Math.cos(2 * w), Math.sin(2 * w)];
  const nr = b0 + b1 * c1 + b2 * c2;
  const ni = -(b1 * s1 + b2 * s2);
  const dr = 1 + a1 * c1 + a2 * c2;
  const di = -(a1 * s1 + a2 * s2);
  return (nr * nr + ni * ni) / (dr * dr + di * di);
};
const lowpass = (f, q, sr) => {
  const w = (2 * Math.PI * f) / sr;
  const al = Math.sin(w) / (2 * q);
  const c = Math.cos(w);
  const a0 = 1 + al;
  return [(1 - c) / 2 / a0, (1 - c) / a0, (1 - c) / 2 / a0, (-2 * c) / a0, (1 - al) / a0];
};
const kShelf = (sr) => {
  const K = Math.tan((Math.PI * 1681.97) / sr);
  const Vh = 10 ** (3.99984 / 20);
  const Vb = Vh ** 0.4996667741545416;
  const q = 0.7072;
  const a0 = 1 + K / q + K * K;
  return [(Vh + (Vb * K) / q + K * K) / a0, (2 * (K * K - Vh)) / a0, (Vh - (Vb * K) / q + K * K) / a0, (2 * (K * K - 1)) / a0, (1 - K / q + K * K) / a0];
};
const kHigh = (sr) => {
  const K = Math.tan((Math.PI * 38.135) / sr);
  const q = 0.5003;
  const a0 = 1 + K / q + K * K;
  return [1 / a0, -2 / a0, 1 / a0, (2 * (K * K - 1)) / a0, (1 - K / q + K * K) / a0];
};
function pinkLevel(channels, sr = 44100) {
  const n = 2 ** Math.ceil(Math.log2(channels[0].length));
  const filters = [lowpass(9000, 0.5, sr), kShelf(sr), kHigh(sr)];
  let sum = 0;
  for (const x of channels) {
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    re.set(x);
    fft(re, im);
    for (let k = 1; k < n / 2; k++) {
      const f = (k * sr) / n;
      if (f < 20) continue;
      // (per bin: its power over the transform's length, which differs between rooms)
      sum += ((re[k] * re[k] + im[k] * im[k]) / n / f) * filters.reduce((p, b) => p * biquadPower(b, f, sr), 1);
    }
  }
  return 10 * Math.log10(sum);
}

test('every room is about as loud as the chamber at the same Mix (pink noise, K-weighted, within 1 dB at decays of 0.6 to 8 s)', () => {
  for (const decay of [0.6, 2.2, 8]) {
    const chamber = pinkLevel(R.insertRoomChannels(decay, 44100));
    for (const style of T.INSERT_ROOM_STYLES) {
      const off = pinkLevel(R.insertRoomChannels(decay, 44100, style)) - chamber;
      assert.ok(Math.abs(off) < 1, `${style} at ${decay} s: ${off.toFixed(2)} dB`);
    }
  }
  // (The chamber is never trimmed: older songs keep their level)
  assert.equal(R.INSERT_ROOM_TRIM_DB.chamber, 0);
});

test('an export makes each Reverb insert room first, in its own style, and the live insert moves between rooms without a gap', async () => {
  const release = await R.prepareRooms(96000, [{ insert: 1.45, room: 'plate' }, { insert: 1.45 }]);
  try {
    // Made already (the same channels each time it's asked for while held)
    assert.equal(R.insertRoomChannels(1.45, 96000, 'plate'), R.insertRoomChannels(1.45, 96000, 'plate'));
    assert.notDeepEqual(R.insertRoomChannels(1.45, 96000, 'plate')[0].subarray(0, 4000), R.insertRoomChannels(1.45, 96000)[0].subarray(0, 4000));
  } finally {
    release();
  }
  assert.match(source('audio/exportWav.ts'), /wishes\.push\(\{ insert: insertRoomDecay\(t\.fx\.reverb\.decay\), room: t\.fx\.reverb\.roomStyle \}\)/);
  const space = source('audio/effects/spaceFx.ts');
  // A new room live: a second convolver the sound moves over to, the first ringing out
  assert.match(space, /tail = makeTail\(0\);/);
  assert.match(space, /before\.feed\.gain\.linearRampToValueAtTime\(0, at \+ ROOM_SWAP_FADE\)/);
  assert.match(space, /tail\.feed\.gain\.linearRampToValueAtTime\(1, at \+ ROOM_SWAP_FADE\)/);
  // ...and the strip hands the tempo to a pre-delay in time when it changes
  assert.match(source('audio/effects/trackStrip.ts'), /if \(reverb && reverbSettings\?\.preSync\) reverb\.set\(reverbSettings, tempo, 0\.05\);/);
});
