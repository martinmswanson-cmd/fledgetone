// The Glide Pad (src/audio/presets/glidePad.ts): in the catalog with a plain name among the keys and
// synths, a pad that glides between chords (and bends, and plays from a pool of voices), its own
// room the same every time, wide (another noise in each ear) and with no click at its start; and
// the build into a peak's pad is now a Glide Pad gliding its chords. Run with `npm test`.
import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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
const { INSTRUMENTS, INSTRUMENT_KEYS } = await import('../src/audio/instrumentCatalog.ts');
const G = await import('../src/store/chordGlide.ts');
const { bendSupport } = await import('../src/store/slides.ts');
const { VOICE_POOL_INSTRUMENTS } = await import('../src/audio/noteMemory.ts');
const { partKind } = await import('../src/store/partKind.ts');
const R = await import('../src/audio/presets/glidePadRoom.ts');
const IR = await import('../src/audio/effects/roomIR.ts');
const { createHash } = await import('node:crypto');

const src = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the Glide Pad is in the catalog: a plain name, keys and synths, a pad', () => {
  const d = INSTRUMENTS.glidePad;
  assert.ok(INSTRUMENT_KEYS.includes('glidePad'));
  assert.equal(d.name, 'Glide Pad');
  assert.equal(d.blurb, 'Soft, wide, dark pad that glides between chords');
  assert.equal(d.category, 'Keys & Synths');
  assert.equal(d.kind, 'synth');
  assert.deepEqual(d.range, [36, 88]);
  assert.ok(Array.isArray(d.taper));
  assert.equal(partKind('glidePad'), 'pad');
  // (no other instrument has its name)
  assert.equal(Object.values(INSTRUMENTS).filter((i) => i.name === 'Glide Pad').length, 1);
});

test('it glides between chords, bends, and plays from a pool of voices', () => {
  assert.ok(G.chordGlideSupport({ instrumentKey: 'glidePad' }));
  assert.equal(bendSupport({ instrumentKey: 'glidePad' }, 'synth'), 'yes');
  assert.ok(VOICE_POOL_INSTRUMENTS.has('glidePad'));
  assert.match(G.glideNotHere('Pluck'), /Glide Pad, Wavetable, Keys and Brass glide/);
  // Its instrument has the voice that glides (as Wavetable, Keys and Brass do: poly())
  const inst = src('src/audio/instruments.ts');
  assert.match(inst.slice(inst.indexOf("case 'glidePad'")), /return poly\(pad,/);
  const pad = src('src/audio/presets/glidePad.ts');
  assert.match(pad, /glide: \(note: string, time: number, velocity: number\): VoiceControl \| null/);
});

test('its room: the same every time, another noise in each ear, each ear’s energy 1, no click at its start, dying away', () => {
  // (made at the rate every room is made at, see roomIR.ts ROOM_RATE)
  assert.equal(R.DARK_ROOM_RATE, IR.ROOM_RATE);
  const rate = R.DARK_ROOM_RATE;
  const a = R.makeDarkRoom();
  const b = R.makeDarkRoom();
  assert.equal(a[0].length, Math.round(R.ROOM_SECONDS * rate));
  assert.ok(a[0].every((v, i) => v === b[0][i]) && a[1].every((v, i) => v === b[1][i]));
  for (const ch of a) {
    let e = 0;
    for (const v of ch) e += v * v;
    assert.ok(Math.abs(e - 1) < 1e-4, `energy ${e}`);
    // (its first sample silent, the first 5 ms fading in)
    assert.ok(Math.abs(ch[0]) === 0);
  }
  let lr = 0;
  for (let i = 0; i < a[0].length; i++) lr += a[0][i] * a[1][i];
  assert.ok(Math.abs(lr) < 0.05, `the ears alike by ${lr}`);
  // its last half second about 50 dB under its first
  const rms = (x, s, e) => Math.sqrt(x.subarray(s, e).reduce((t, v) => t + v * v, 0) / (e - s));
  const fall = 20 * Math.log10(rms(a[0], 0.01 * rate, 0.5 * rate) / rms(a[0], 3 * rate, 3.5 * rate));
  assert.ok(fall > 25, `${fall} dB`);
});

test('its room at 44.1 kHz is the one it was, sample for sample (44.1 kHz exports unchanged)', () => {
  const hash = (chs) => {
    const h = createHash('sha256');
    for (const c of chs) h.update(Buffer.from(c.buffer, c.byteOffset, c.byteLength));
    return h.digest('hex').slice(0, 16);
  };
  assert.equal(hash(IR.darkRoomChannels(44100)), '29b52e09107e1dd3');
});

test('its room is the same room at every rate: a note through it comes out as at 44.1 kHz, within 0.1 dB, from 60 Hz to 4 kHz', () => {
  // (made sample by sample at each rate, each rate had another room: a held C4 up to 3.3 dB louder or quieter than at 44.1 kHz)
  // The level of a partial at `hz` with the room beside it `db` under it, per ear (dB)
  const withRoom = (room, rate, hz, db) => {
    const g = 10 ** (db / 20);
    const w = (2 * Math.PI * hz) / rate;
    let p = 0;
    for (const x of room) {
      let re = 0;
      let im = 0;
      for (let i = 0; i < x.length; i++) {
        re += x[i] * Math.cos(w * i);
        im -= x[i] * Math.sin(w * i);
      }
      p += ((1 + g * re) ** 2 + (g * im) ** 2) / room.length;
    }
    return 10 * Math.log10(p);
  };
  // 16 frequencies over the pad's range and the partials it keeps (it's low-passed at 1.4 kHz, its tail at 2.5 kHz); the room as
  // loud against the dry sound as in the pad (wet 0.45 against dry 0.8)
  const freqs = Array.from({ length: 16 }, (_, k) => 60 * (4000 / 60) ** (k / 15) * (1 + 0.013 * Math.sin(k)));
  const db = 20 * Math.log10(0.45 / 0.8);
  const base = IR.darkRoomChannels(44100);
  const ref = freqs.map((hz) => withRoom(base, 44100, hz, db));
  for (const rate of [32000, 48000, 88200, 96000]) {
    const room = IR.darkRoomChannels(rate);
    assert.equal(room[0].length, Math.round(R.ROOM_SECONDS * rate), `${rate}: length`);
    let worst = 0;
    freqs.forEach((hz, i) => (worst = Math.max(worst, Math.abs(withRoom(room, rate, hz, db) - ref[i]))));
    assert.ok(worst < 0.1, `at ${rate}: ${worst.toFixed(2)} dB off`);
  }
});

test('its room is made like the others: kept per rate, made a little at a time live, beforehand for an export', async () => {
  // Kept: the same room twice, and made a little at a time it's the very same
  assert.equal(IR.darkRoomChannels(48000), IR.darkRoomChannels(48000));
  assert.equal(await IR.darkRoomChannelsSoon(48000), IR.darkRoomChannels(48000));
  const release = await IR.prepareRooms(88200, ['glidePad']);
  release();
  const pad = src('src/audio/presets/glidePad.ts');
  assert.match(pad, /out\.context\.isOffline/);
  assert.match(pad, /darkRoomChannelsSoon\(/);
  assert.match(src('src/audio/exportWav.ts'), /instrumentKey === 'glidePad'\)\) wishes\.push\('glidePad'\)/);
});

test('the build into a peak: its pad is a Glide Pad, gliding its chords', async () => {
  const C = src('src/store/chillsActions.ts');
  assert.match(C, /export const PEAK_PAD = 'glidePad' as const;/);
  assert.match(C, /makeTrack\(PEAK_PAD, made, 'Peak pad'\)/);
  assert.match(C, /glide: \{ ms: PEAK_PAD_GLIDE_MS \}/);
});
