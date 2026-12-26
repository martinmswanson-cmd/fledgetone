// A piano key struck again and again with the pedal down, rendered by the app's own export: an even
// repeat sounds even. (The same recording begun again over itself built up and cancelled, and under
// the Human insert's pitch drift the sampler didn't know the notes for one key: samplerManager.ts
// makeRoom.) Needs tools/cli's dependencies, a built renderer (npm run build:runtime) and a browser;
// skipped without them. Run with `npm test`.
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
if (skip) console.log(`# pianoRepeats: skipped: ${skip}`);

const work = mkdtempSync(join(tmpdir(), 'fledgetone-piano-'));
test.after(() => rmSync(work, { recursive: true, force: true }));

test('an even repeat on one piano key stays even with the pedal down', { skip, timeout: 120_000 }, async () => {
  const RATE = 44100;
  const song = JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/render-song.fledgetone.json'), 'utf8'));
  await withRenderer({ samples: join(ROOT, 'public/fledgetone-samples'), offline: true }, async (session) => {
    for (const drift of [false, true]) {
      const track = { ...song.tracks[0], id: 'keys', name: 'Keys', instrumentKey: 'realGrandPiano', expressive: false, fx: { human: { on: drift, timing: 0, dynamics: 0, pitch: 0.3 } } };
      const notes = Array.from({ length: 12 }, (_, i) => ({ id: `n${i}`, note: 'C4', startOffset: i / 8, duration: '16n', velocity: 0.5 }));
      const clip = { id: 'line', trackId: 'keys', name: 'Line', startBar: 1, lengthBars: 2, notes, expression: { sustain: [{ at: 0, value: 1 }] } };
      const said = await session.call('renderSong', { ...song, bpm: 120, songId: `repeats-${drift}`, tracks: [track], clips: [clip] }, { fromBar: 1, toBar: 3, sampleRate: RATE, bitDepth: 24, format: 'wav' });
      const file = join(work, `${drift}.wav`);
      writeFileSync(file, await session.take(said.files[0].id, said.files[0].bytes));
      const x = readWav(file).channels[0];
      const levels = notes.map((_, i) => {
        const from = Math.round(i * 0.25 * RATE);
        let sum = 0;
        for (let k = from; k < from + 0.2 * RATE; k++) sum += x[k] * x[k];
        return 10 * Math.log10(sum / (0.2 * RATE) + 1e-12);
      });
      const spread = Math.max(...levels) - Math.min(...levels);
      assert.ok(spread < (drift ? 1.6 : 1), `strikes ${spread.toFixed(1)} dB apart${drift ? ' under Human' : ''}: ${levels.map((v) => v.toFixed(1)).join(' ')}`);
    }
  });
});
