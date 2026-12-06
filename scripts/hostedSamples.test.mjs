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


test("the guide's size for Download all is what it fetches: the hosted recordings, the plugins and the retro recordings", async () => {
  const { readFileSync } = await import('node:fs');
  const { PLUGIN_FAMILIES } = await import('../src/audio/plugins/pluginCatalog.ts');
  const { GPL_PLUGIN_FAMILIES } = await import('../src/audio/plugins/pluginCatalogGpl.ts');
  const { RETRO_RECORDING_BYTES } = await import('../src/audio/soundfontSets.ts');
  // (as downloadAllMb in recordingStore.ts works it out, for the published build, which has the GPL plugins)
  const bytes = Object.values(HOSTED_SETS).reduce((a, s) => a + s.bytes, 0) + [...PLUGIN_FAMILIES, ...GPL_PLUGIN_FAMILIES].reduce((a, f) => a + f.bytes, 0) + RETRO_RECORDING_BYTES;
  const guide = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'GUIDE.md'), 'utf8');
  const said = Number(guide.match(/\*\*Download all\*\* fetches[^(]*\(about (\d+) MB/)?.[1]);
  assert.equal(said, Math.round(bytes / 1e7) * 10);
});
