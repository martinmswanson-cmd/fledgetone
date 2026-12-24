// Held notes on the solo strings, their real recordings rendered by the app's own export: every
// note speaks as loudly as the ones beside it, and a note held for 9 s holds its level. (Most of the
// violin's and cello's recordings repeated a stretch that ran on past the end of the bow stroke, so
// a held note fell silent about 3 s in, came back, and fell silent again every 3 s: heldParts.ts.)
// Needs tools/cli's dependencies, a built renderer (npm run build:runtime) and a browser; skipped
// without them. Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readWav } from './audio-check/hit-check.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { canRender, withRenderer } = await import('../tools/cli/src/browserRender.ts');

async function why() {
  if (!existsSync(join(ROOT, 'tools/cli/node_modules/@modelcontextprotocol/sdk/package.json'))) return 'tools/cli dependencies are not installed (run npm install in tools/cli)';
  if (!existsSync(join(ROOT, 'dist-runtime/fledgetone-render.js'))) return 'the renderer is not built (npm run build:runtime)';
  const no = await canRender();
  return no ? `no browser to render with: ${no}` : false;
}
const skip = await why();
if (skip) console.log(`# heldStrings: skipped: ${skip}`);

const work = mkdtempSync(join(tmpdir(), 'fledgetone-held-'));
test.after(() => rmSync(work, { recursive: true, force: true }));

const RATE = 44100;
/** Seconds from one note to the next: 9 held, then a rest */
const EACH = 10;

/** `notes` ([note, velocity]) one after another on a dry `key`, each held 9 s: their levels (dB) every 0.25 s, without the rumble under them. */
async function held(session, key, notes) {
  const song = JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/render-song.fledgetone.json'), 'utf8'));
  const track = { ...song.tracks[0], id: 'held', name: 'Held', instrumentKey: key };
  const bars = (notes.length * EACH) / 2;
  const clip = {
    id: 'line', trackId: 'held', name: 'Line', startBar: 1, lengthBars: bars,
    notes: notes.map(([note, velocity], i) => ({ id: `n${i}`, note, startOffset: (i * EACH) / 2, duration: '0:0:72', velocity })),
  };
  const said = await session.call('renderSong', { ...song, songId: `held-${key}`, tracks: [track], clips: [clip] }, { fromBar: 1, toBar: 1 + bars, sampleRate: RATE, bitDepth: 24, format: 'wav', target: false });
  const file = join(work, `${key}.wav`);
  writeFileSync(file, await session.take(said.files[0].id, said.files[0].bytes));
  const x = Float64Array.from(readWav(file).channels[0]);
  // (three one-pole high-passes at 80 Hz)
  const a = Math.exp((-2 * Math.PI * 80) / RATE);
  for (let pass = 0; pass < 3; pass++) for (let i = 0, was = 0, y = 0; i < x.length; i++) [was, y, x[i]] = [x[i], a * (y + x[i] - was), a * (y + x[i] - was)];
  return notes.map((_, k) =>
    Array.from({ length: 34 }, (_, j) => {
      const from = Math.round((k * EACH + 0.5 + j * 0.25) * RATE);
      let sum = 0;
      for (let i = from; i < from + RATE / 4; i++) sum += x[i] * x[i];
      return 10 * Math.log10(sum / (RATE / 4) + 1e-12);
    })
  );
}
const middle = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];

test('a violin G#3 speaks as the notes beside it do', { skip, timeout: 300_000 }, async () => {
  // (its own medium and loud recordings hold no note, only rumble, 45 dB under their neighbours')
  await withRenderer({ samples: join(ROOT, 'public/fledgetone-samples'), offline: true }, async (session) => {
    for (const velocity of [0.5, 0.9]) {
      const [below, level, above] = (await held(session, 'realViolin', [['G3', velocity], ['G#3', velocity], ['A3', velocity]])).map((l) => middle(l.slice(0, 6)));
      assert.ok(level > Math.min(below, above) - 6, `at ${velocity}: ${level.toFixed(0)} dB between ${below.toFixed(0)} and ${above.toFixed(0)}`);
    }
  });
});

test('a note held on the solo violin, viola or cello keeps sounding', { skip, timeout: 300_000 }, async () => {
  await withRenderer({ samples: join(ROOT, 'public/fledgetone-samples'), offline: true }, async (session) => {
    for (const [key, notes] of [
      ['realViolin', [['G5', 0.5], ['F#4', 0.2], ['D4', 0.5], ['A#5', 0.9], ['D7', 0.9]]],
      ['realSoloCello', [['D4', 0.5], ['C4', 0.25], ['D3', 0.5], ['F#5', 0.5]]],
      ['realViola', [['A4', 0.5]]],
    ])
      (await held(session, key, notes)).forEach((levels, i) => {
        const low = Math.min(...levels) - middle(levels);
        assert.ok(low > -9, `${key} ${notes[i][0]} falls ${(-low).toFixed(0)} dB: ${levels.map((v) => v.toFixed(0)).join(' ')}`);
      });
  });
});

test('the worst recording of each other instrument whose repeats sagged holds too', { skip, timeout: 240_000 }, async () => {
  // (8 to 9 dB down each time round, and the psaltery all but silent after 2 s)
  await withRenderer({ samples: join(ROOT, 'public/fledgetone-samples'), offline: true }, async (session) => {
    for (const [key, note] of [['realContrabass', 'C4'], ['realBassClarinet', 'D4'], ['realBowedPsaltery', 'A#5']]) {
      const [levels] = await held(session, key, [[note, 0.2]]);
      const on = levels.slice(4);
      const low = Math.min(...on) - middle(on);
      assert.ok(low > -3, `${key} ${note} sags ${(-low).toFixed(1)} dB: ${levels.map((v) => v.toFixed(0)).join(' ')}`);
    }
  });
});

test('a low cello note held on does not sag each time its recording repeats', { skip, timeout: 300_000 }, async () => {
  // (the bow lifting at the end of the stroke was part of what repeated: 7 to 11 dB down for 0.2 s, every 3 s)
  await withRenderer({ samples: join(ROOT, 'public/fledgetone-samples'), offline: true }, async (session) => {
    const notes = [['F2', 0.2], ['F#2', 0.5], ['A2', 0.5], ['F3', 0.2]];
    (await held(session, 'realSoloCello', notes)).forEach((levels, i) => {
      const on = levels.slice(8);
      const low = Math.min(...on) - middle(on);
      assert.ok(low > -3, `${notes[i][0]} sags ${(-low).toFixed(1)} dB: ${levels.map((v) => v.toFixed(0)).join(' ')}`);
    });
  });
});
