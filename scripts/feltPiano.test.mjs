// The felt pianos (src/audio/instrumentCatalog.ts): the Felt Piano and the Soft Grand play the Upright's and the Studio Grand's own files, only their two softer loudnesses (so a hard note plays the middle recording, never the loudest), with felt's shaping, a slower soft attack and soft notes much darker.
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
const { INSTRUMENTS, INSTRUMENT_KEYS } = await import('../src/audio/instrumentCatalog.ts');
const { loudnessOf } = await import('../src/audio/takeTurns.ts');
const { expressiveCutoff, FLOOR } = await import('../src/audio/samplers/velocityTone.ts');

const FELT = [
  ['realFeltPiano', 'realUprightPiano'],
  ['realSoftGrand', 'realStudioGrand'],
];

test('each plays the files of the piano it comes from, the softer two loudnesses only', () => {
  for (const [key, base] of FELT) {
    const def = INSTRUMENTS[key];
    const from = INSTRUMENTS[base];
    assert.equal(def.kind, 'sampled');
    assert.equal(def.category, 'Keys & Synths');
    assert.ok(def.name.endsWith('(Real)'));
    // the same folder and files: nothing more to download once the piano has been played
    assert.equal(def.samples.baseUrl, from.samples.baseUrl);
    assert.equal(def.samples.version, from.samples.version);
    assert.deepEqual(def.range, from.range);
    const files = new Set(Object.values(from.samples.samples));
    for (const file of Object.values(def.samples.samples)) assert.ok(files.has(file), `${key}: ${file}`);
    // the softest recording up to 0.6, the middle one above; the loudest never
    assert.deepEqual(def.samples.layers, [0.6, 1]);
    const names = Object.keys(def.samples.samples);
    assert.ok(names.some((n) => n.split('|')[1] === '0') && names.some((n) => n.split('|')[1] === '1'));
    for (const [name, file] of Object.entries(def.samples.samples)) {
      const layer = name.split('|')[1];
      assert.ok(layer === '0' || layer === '1', `${key}: ${name}`);
      assert.ok(file.includes(`_${layer}_`), `${key}: ${name} plays ${file}`);
      assert.ok(!/_2_\d+\.mp3$/.test(file), `${key}: ${file} is a loud recording`);
    }
    // so a full-velocity note plays the middle recording, a soft one the softest
    assert.equal(loudnessOf(1, def.samples.layers), 1);
    assert.equal(loudnessOf(0.85, def.samples.layers), 1);
    assert.equal(loudnessOf(0.6, def.samples.layers), 0);
    assert.equal(loudnessOf(0.3, def.samples.layers), 0);
    // and the piano's own release sounds, a little quieter
    assert.equal(def.samples.releases.baseUrl, from.samples.releases.baseUrl);
    assert.ok(def.samples.releases.db < from.samples.releases.db);
  }
});

test('felt: its shaping, a slower soft attack, and soft notes darker than any other piano', () => {
  for (const [key, base] of FELT) {
    const def = INSTRUMENTS[key];
    assert.equal(def.shaping, 'felt');
    assert.ok(def.attack > 0.004 && def.attack <= 0.02, `${key}: ${def.attack}`);
    assert.ok(def.expressive.floor < FLOOR);
    // a soft middle C on it is far darker than on the piano it comes from (that one keeps 7 kHz)
    const c4 = 261.63;
    assert.ok(expressiveCutoff(0.2, def.expressive.depth, c4, def.expressive.floor) < 4000);
    assert.ok(expressiveCutoff(0.2, 2.5 * 0.4, c4) >= FLOOR);
    assert.equal(INSTRUMENTS[base].shaping, undefined);
    assert.equal(INSTRUMENTS[base].attack, undefined);
  }
});

test('listed next to the upright, and the other pianos are as they were', () => {
  const at = INSTRUMENT_KEYS.indexOf('realUprightPiano');
  assert.deepEqual(INSTRUMENT_KEYS.slice(at, at + 3), ['realUprightPiano', 'realFeltPiano', 'realSoftGrand']);
  for (const key of ['piano', 'realGrandPiano', 'realUprightPiano', 'realStudioGrand', 'realOldUpright']) {
    const def = INSTRUMENTS[key];
    assert.equal(def.expressive, undefined, key);
    assert.ok(def.samples.layers.length >= 2 && def.samples.layers.at(-1) === 1, key);
  }
});
