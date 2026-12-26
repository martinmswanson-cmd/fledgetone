// The recordings hosted with the app (public/fledgetone-samples): every file an instrument asks
// for is there, and every note has each loudness layer and take. Run with `npm test`.
import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
const { INSTRUMENTS } = await import('../src/audio/instrumentCatalog.ts');
const { HOSTED_SETS } = await import('../src/audio/hostedSets.ts');
const { nearestMidi } = await import('../src/audio/samplers/songSamples.ts');
const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

const hosted = Object.values(INSTRUMENTS).filter((d) => d.samples?.baseUrl.startsWith('fledgetone-samples/'));

test('the real instruments are hosted with the app, and only they and the retro instruments rendered afresh are', () => {
  // (and the Grand Piano, which plays the Concert Grand's recordings under the name it has always
  // had, and the retro instruments rendered afresh from their SoundFont: scripts/soundfont-renders)
  const real = Object.values(INSTRUMENTS).filter((d) => d.name.endsWith('(Real)') || d.key === 'piano' || (d.retro && d.samples?.baseUrl.startsWith('fledgetone-samples/retro-')));
  assert.deepEqual(hosted.map((d) => d.key).sort(), real.map((d) => d.key).sort());
  // The rendered ones are only retro instruments, each in a set of its own
  const rendered = hosted.filter((d) => d.samples.baseUrl.startsWith('fledgetone-samples/retro-'));
  assert.ok(rendered.length >= 10 && rendered.every((d) => d.retro && !d.name.endsWith('(Real)')));
  assert.equal(new Set(rendered.map((d) => d.samples.baseUrl)).size, rendered.length);
});

test('every hosted recording an instrument plays is in public/', () => {
  const used = new Set();
  for (const def of hosted) {
    const { baseUrl, fallbackUrl, samples } = def.samples;
    assert.ok(fallbackUrl?.endsWith(baseUrl), `${def.key}: the site fallback mirrors the folder`);
    for (const file of Object.values(samples)) {
      assert.ok(existsSync(join(PUBLIC, baseUrl, file)), `${def.key}: ${baseUrl}${file} is missing`);
      used.add(baseUrl + file);
    }
    // and those of its short, held and slurred notes
    for (const part of Object.values(def.samples.articulations ?? {})) {
      for (const file of Object.values(part.samples)) {
        assert.ok(existsSync(join(PUBLIC, part.baseUrl, file)), `${def.key}: ${part.baseUrl}${file} is missing`);
        used.add(part.baseUrl + file);
      }
    }
    // and its release sounds
    const rel = def.samples.releases;
    for (const file of Object.values(rel?.samples ?? {})) {
      assert.ok(existsSync(join(PUBLIC, rel.baseUrl, file)), `${def.key}: ${rel.baseUrl}${file} is missing`);
      used.add(rel.baseUrl + file);
    }
  }
  // Nothing hosted that no instrument plays
  for (const folder of readdirSync(join(PUBLIC, 'fledgetone-samples'), { withFileTypes: true }).filter((e) => e.isDirectory())) {
    for (const file of readdirSync(join(PUBLIC, 'fledgetone-samples', folder.name)).filter((f) => f.endsWith('.mp3'))) {
      assert.ok(used.has(`fledgetone-samples/${folder.name}/${file}`), `${folder.name}/${file} is hosted but unused`);
    }
  }
});

const midiOf = (n) => {
  const m = n.match(/^([A-G]#?)(-?\d)$/);
  return ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'].indexOf(m[1]) + 12 * (Number(m[2]) + 1);
};

test('each note has every loudness layer and take (a sparse set: one near it), layers rising to full velocity', () => {
  for (const def of hosted) {
    const { layers, samples } = def.samples;
    assert.ok(layers.length >= 1 && layers.at(-1) === 1, def.key);
    for (let i = 1; i < layers.length; i++) assert.ok(layers[i] > layers[i - 1], def.key);
    const byNote = new Map();
    /** Each loudness and take's notes */
    const bySlot = new Map();
    for (const name of Object.keys(samples)) {
      const [note, l, t] = name.split('|');
      assert.ok(Number(l) < layers.length, `${def.key} ${name}`);
      byNote.set(note, [...(byNote.get(note) ?? []), `${l}|${t}`]);
      bySlot.set(`${l}|${t}`, [...(bySlot.get(`${l}|${t}`) ?? []), midiOf(note)]);
    }
    const sparse = !!HOSTED_SETS[def.samples.baseUrl.split('/')[1]]?.shared;
    const shapes = new Set([...byNote.values()].map((v) => v.sort().join()));
    if (!sparse) assert.equal(shapes.size, 1, `${def.key}: every note has the same layers and takes`);
    const [lo, hi] = def.range;
    // No note in the playable range is more than 3 semitones from a recording (shifted further, a
    // recording starts to sound like a different instrument), at every loudness and take. The
    // harmonica has no reed between E4 and C5 to record, so its middle stretches 4.
    const most = def.key === 'realHarmonica' ? 4 : 3;
    // (a kit's rows are drums, not pitches)
    if (def.kind === 'drums') continue;
    assert.equal(bySlot.size, layers.length * Math.max(...[...bySlot.keys()].map((k) => Number(k.split('|')[1]) + 1)), `${def.key}: every loudness and take has recordings`);
    for (const [slot, midis] of bySlot) {
      for (let m = lo; m <= hi; m++) assert.ok(Math.min(...midis.map((r) => Math.abs(r - m))) <= most, `${def.key}: ${m} is far from any recording at ${slot}`);
    }
  }
});

test('the solo violin borrows a neighbour\'s recording only where its own was left out', () => {
  // [note, the recording it plays] at each loudness: those left out sound the wrong note, no note, or stop short
  const name = (m) => ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][m % 12] + (Math.floor(m / 12) - 1);
  const { range, samples } = INSTRUMENTS.realViolin;
  const borrowed = samples.layers.map((_, l) => {
    const has = Object.keys(samples.samples).filter((k) => k.split('|')[1] === String(l)).map((k) => midiOf(k.split('|')[0])).sort((a, b) => a - b);
    const out = [];
    for (let m = range[0]; m <= range[1]; m++) if (!has.includes(m)) out.push(`${name(m)} plays ${name(nearestMidi(has, m))}`);
    return out;
  });
  assert.deepEqual(borrowed, [
    ['C5 plays B4', 'C#5 plays B4', 'D5 plays F5', 'D#5 plays F5', 'E5 plays F5'],
    ['G#3 plays A3', 'D6 plays D#6'],
    ['G#3 plays A3', 'D6 plays C#6', 'D#6 plays E6', 'D7 plays D#7'],
  ]);
});
