// The flutes' recordings evened out note to note as they load (heldLevels.ts): the measured table
// fits the hosted sets and keeps each loudness's own level, and the notes that stood out, rendered
// from the real recordings by the app's own export, sit with the notes beside them whether they
// are played short or held. (19 of the 336 recordings were 6 to 15 dB off their neighbours.)
// The renders need tools/cli's dependencies, a built renderer (npm run build:runtime) and a
// browser; they are skipped without them. Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readWav } from './audio-check/hit-check.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { INSTRUMENTS } = await import('../src/audio/instrumentCatalog.ts');
const { HOSTED_SETS } = await import('../src/audio/hostedSets.ts');
const { HELD_LEVELS } = await import('../src/audio/samplers/heldLevels.ts');
const { EVEN_MOST_DB, SET_LEVELS, evenLevels } = await import('../src/audio/samplers/setLevels.ts');
const { canRender, withRenderer } = await import('../tools/cli/src/browserRender.ts');

async function why() {
  if (!existsSync(join(ROOT, 'tools/cli/node_modules/@modelcontextprotocol/sdk/package.json'))) return 'tools/cli dependencies are not installed (run npm install in tools/cli)';
  if (!existsSync(join(ROOT, 'dist-runtime/fledgetone-render.js'))) return 'the renderer is not built (npm run build:runtime)';
  const no = await canRender();
  return no ? `no browser to render with: ${no}` : false;
}
const skip = await why();
if (skip) console.log(`# evenFlutes: renders skipped: ${skip}`);

const work = mkdtempSync(join(tmpdir(), 'fledgetone-flutes-'));
test.after(() => rmSync(work, { recursive: true, force: true }));

const RATE = 44100;
/** Beats (at 120) from one note to the next, and how long each is held */
const EACH = 5;
const HELD = 4;
/** A note this far (dB) from the notes within 3 semitones of it stands out of the line */
const MOST = 6;
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const nameOf = (m) => NAMES[m % 12] + (Math.floor(m / 12) - 1);
const midiOf = (name) => NAMES.indexOf(name.slice(0, -1)) + 12 * (Number(name.slice(-1)) + 1);
const middle = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  return (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2;
};

/** Each of `asked` ([velocity, note]) on `key`, played among the notes within 3 semitones of it: those that stand out of the line, short or held, as text. */
async function standOut(key, asked) {
  const [low, high] = INSTRUMENTS[key].range;
  const lines = asked.map(([velocity, name]) => {
    const own = midiOf(name);
    return { velocity, own, midis: Array.from({ length: 7 }, (_, i) => own - 3 + i).filter((m) => m >= low && m <= high) };
  });
  const played = lines.flatMap(({ velocity, midis }) => midis.map((m) => ({ m, velocity })));
  const song = JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/render-song.fledgetone.json'), 'utf8'));
  const track = { ...song.tracks[0], id: 'flute', name: 'Flute', instrumentKey: key };
  const bars = Math.ceil((played.length * EACH) / 4);
  const clip = {
    id: 'line', trackId: 'flute', name: 'Line', startBar: 1, lengthBars: bars,
    notes: played.map(({ m, velocity }, i) => ({ id: `n${i}`, note: nameOf(m), startOffset: (i * EACH) / 4, duration: `0:${HELD}:0`, velocity })),
  };
  const file = join(work, `${key}.wav`);
  await withRenderer({ samples: join(ROOT, 'public/fledgetone-samples'), offline: true }, async (session) => {
    const said = await session.call('renderSong', { ...song, songId: `even-${key}`, tracks: [track], clips: [clip] }, { fromBar: 1, toBar: 1 + bars, sampleRate: RATE, bitDepth: 24, format: 'wav', target: false });
    writeFileSync(file, await session.take(said.files[0].id, said.files[0].bytes));
  });
  const heard = readWav(file).channels;
  // Each note's level over its first 0.8 s, and once it holds (the median of 50 ms windows from 0.5 to 1.9 s)
  const levels = played.map(({ m }, i) => {
    const at = Math.round(((i * EACH) / 2) * RATE);
    // (without the breath and rumble under the note: three one-pole high-passes an octave below it)
    const a = Math.exp((-Math.PI * 440 * 2 ** ((m - 69) / 12)) / RATE);
    const both = heard.map((channel) => {
      const x = Float64Array.from(channel.subarray(at, at + 2 * RATE));
      for (let pass = 0; pass < 3; pass++) for (let j = 0, was = 0, y = 0; j < x.length; j++) [was, y, x[j]] = [x[j], a * (y + x[j] - was), a * (y + x[j] - was)];
      return x;
    });
    const db = (from, to) => {
      let sum = 0;
      for (const x of both) for (let j = Math.round(from * RATE); j < Math.round(to * RATE); j++) sum += x[j] * x[j];
      return 10 * Math.log10(sum / (both.length * (to - from) * RATE) + 1e-12);
    };
    return { short: db(0, 0.8), held: middle(Array.from({ length: 28 }, (_, k) => db(0.5 + k * 0.05, 0.55 + k * 0.05))) };
  });
  const out = [];
  let at = 0;
  for (const { velocity, own, midis } of lines) {
    const line = levels.slice(at, (at += midis.length));
    for (const how of ['short', 'held']) {
      const off = line[midis.indexOf(own)][how] - middle(line.filter((_, i) => midis[i] !== own).map((l) => l[how]));
      if (Math.abs(off) > MOST) out.push(`${nameOf(own)} at ${velocity}, ${how}: ${off > 0 ? '+' : ''}${off.toFixed(1)} dB`);
    }
  }
  return out;
}

/** `key` loads its set evened out, every recording of it. */
function loadsEvened(key, folder) {
  const { gains, samples } = INSTRUMENTS[key].samples;
  const wanted = evenLevels(HELD_LEVELS[folder].levels);
  for (const [k, db] of Object.entries(wanted)) {
    const [m, l, t] = k.split('_');
    const name = `${nameOf(Number(m))}|${l}|${t}`;
    assert.ok(samples[name], name);
    assert.ok(Math.abs((gains?.[name] ?? 0) - db) < 0.006, `${name}: ${gains?.[name] ?? 0} dB, not ${db.toFixed(2)}`);
  }
}

test("the held sets' measured levels are of the recordings hosted now, every one", () => {
  for (const [folder, { hash, levels }] of Object.entries(HELD_LEVELS)) {
    const set = HOSTED_SETS[folder];
    assert.equal(hash, set.hash, `${folder} was rebuilt: run scripts/real-samples/heldLevels.mjs again`);
    assert.equal(Object.keys(levels).length, set.notes.length * set.layers * set.takes, folder);
    assert.ok(!SET_LEVELS[folder], `${folder} is measured twice`);
  }
});

test('evening a held set out leaves each loudness as loud as it was, and no recording is made over', () => {
  for (const [folder, { levels }] of Object.entries(HELD_LEVELS)) {
    const gains = Object.entries(evenLevels(levels));
    for (const [k, db] of gains) assert.ok(Math.abs(db) <= EVEN_MOST_DB, `${folder} ${k}: ${db}`);
    for (let layer = 0; layer < HOSTED_SETS[folder].layers; layer++) {
      const own = gains.filter(([k]) => k.split('_')[1] === String(layer)).map(([, db]) => db);
      const mean = own.reduce((a, b) => a + b, 0) / own.length;
      assert.ok(Math.abs(mean) < 0.15, `${folder}, loudness ${layer}: ${mean.toFixed(2)} dB`);
    }
  }
});

// The concert flute (medium G#5 and loud A5 take most of a second to swell in)

test("Flute (Real) plays its recordings evened out: the notes that stood out sit with the ones beside them", { skip, timeout: 300_000 }, async () => {
  assert.deepEqual(await standOut('realFlute', [[0.2, 'G#4'], [0.2, 'A5'], [0.5, 'G#5'], [0.5, 'A5'], [0.9, 'A5']]), []);
  loadsEvened('realFlute', 'concert-flute');
});

// The alto flute (soft A4 and medium G5 swell in, and soft and medium E6)

test('Alto Flute (Real) plays its recordings evened out: the notes that stood out sit with the ones beside them', { skip, timeout: 300_000 }, async () => {
  assert.deepEqual(await standOut('realAltoFlute', [[0.2, 'G#3'], [0.2, 'A4'], [0.5, 'G5'], [0.5, 'C#6'], [0.2, 'E6']]), []);
  loadsEvened('realAltoFlute', 'alto-flute');
});

// The bass flute (G#5 swells in at every loudness; soft C3, 15 dB under the notes above it, is
// raised by no more than EVEN_MOST_DB, so it is still the quietest)
