// The harps (src/audio/instrumentCatalog.ts): the Concert Harp and Lever Harp (Real) are what new
// music gets, and the one-loudness Harp and whole-tone Folk Harp they replaced are retro, kept as
// they were so older songs sound exactly the same (listed under Retro). The new ones, though big
// sets, fill in the rest of their recordings while they play, as the old ones did. Run with `npm test`.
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
const { INSTRUMENTS, listedCategory, RETRO_CATEGORY, seatOf } = await import('../src/audio/instrumentCatalog.ts');
const { HOSTED_SETS } = await import('../src/audio/hostedSets.ts');
const { creditFor } = await import('../src/credits.ts');
const { ACCOMP_STYLES } = await import('../src/store/smartTools.ts');
const { STARTERS, createStarter } = await import('../src/store/starters.ts');

const OLD = ['realHarp', 'realFolkHarp'];
const NEW = ['realConcertHarp', 'realLeverHarp'];

test('the old harps are retro and play as they always did', () => {
  const harp = INSTRUMENTS.realHarp;
  const folk = INSTRUMENTS.realFolkHarp;
  assert.equal(harp.retro, true);
  assert.equal(folk.retro, true);
  // (their recordings, level and place: what an older song plays them with)
  assert.equal(harp.samples.baseUrl, 'fledgetone-samples/harp/');
  assert.equal(folk.samples.baseUrl, 'fledgetone-samples/folk-harp/');
  assert.equal(harp.gain, 7);
  assert.equal(folk.gain, 8.5);
  assert.equal(folk.room, -9);
  assert.deepEqual(seatOf('realHarp'), { pan: -0.55, distance: 0.35 });
  assert.equal(HOSTED_SETS.harp.layers, 1);
  assert.equal(HOSTED_SETS['folk-harp'].notes.length, 29);
});

test('the Concert Harp plays its own set at two loudnesses, seated where the harp sits', () => {
  const d = INSTRUMENTS.realConcertHarp;
  assert.ok(!d.retro && d.name === 'Concert Harp (Real)' && d.category === 'Orchestra');
  assert.equal(d.samples.baseUrl, 'fledgetone-samples/concert-harp/');
  assert.equal(d.samples.layers.length, 2);
  assert.deepEqual(d.range, INSTRUMENTS.realHarp.range);
  assert.deepEqual(seatOf('realConcertHarp'), seatOf('realHarp'));
  assert.equal(d.samples.release, INSTRUMENTS.realHarp.samples.release);
  // Every note has both loudnesses (E1, recorded loud only, plays its loud recording soft too)
  const name = (m) => `${['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][m % 12]}${Math.floor(m / 12) - 1}`;
  const notes = HOSTED_SETS['concert-harp'].notes;
  for (const m of notes) for (const l of [0, 1]) assert.ok(`${name(m)}|${l}|0` in d.samples.samples, `${name(m)} ${l}`);
  assert.equal(Object.keys(d.samples.samples).length, notes.length * 2);
});

test('the new harps fill in the rest of their recordings while they play, as the old ones did; nothing else big does', () => {
  for (const k of NEW) assert.equal(INSTRUMENTS[k].samples.fillLive, true, k);
  for (const d of Object.values(INSTRUMENTS)) if (!NEW.includes(d.key)) assert.ok(!d.samples?.fillLive, d.key);
});

test('the old harps are listed with the other retro instruments, under a heading that fits them', () => {
  for (const k of OLD) assert.equal(listedCategory(INSTRUMENTS[k]), RETRO_CATEGORY, k);
  for (const k of NEW) assert.notEqual(listedCategory(INSTRUMENTS[k]), RETRO_CATEGORY, k);
  assert.doesNotMatch(RETRO_CATEGORY, /soundfont/i);
});

test('the Lever Harp has every semitone of the folk harp\'s range, soft and loud, in the same small room', () => {
  const d = INSTRUMENTS.realLeverHarp;
  const notes = HOSTED_SETS['lever-harp'].notes;
  assert.ok(!d.retro && d.name === 'Lever Harp (Real)' && d.category === 'World');
  assert.equal(notes.length, notes[notes.length - 1] - notes[0] + 1);
  assert.equal(notes[0], HOSTED_SETS['folk-harp'].notes[0]);
  assert.ok(notes[notes.length - 1] >= HOSTED_SETS['folk-harp'].notes.at(-1));
  assert.equal(HOSTED_SETS['lever-harp'].layers, 2);
  assert.equal(d.room, INSTRUMENTS.realFolkHarp.room);
  assert.equal(seatOf('realLeverHarp'), undefined);
});

test('the new harps are credited: the concert harp with the rest of VCSL, the lever harp under CC BY 4.0', () => {
  assert.match(creditFor('fledgetone-samples/concert-harp/C5_1_0.mp3').samples, /VCSL/);
  const lever = creditFor('fledgetone-samples/lever-harp/C5_1_0.mp3');
  assert.match(lever.samples, /Etherealwinds Harp II/);
  assert.match(lever.licence, /CC BY 4\.0/);
});

test('new music goes on the new harps: the accompaniments, the accompaniment dialog and the starters', () => {
  for (const s of ACCOMP_STYLES) assert.ok(!OLD.includes(s.instrument), s.id);
  assert.equal(ACCOMP_STYLES.find((s) => s.id === 'harpArp').instrument, 'realConcertHarp');
  assert.equal(ACCOMP_STYLES.find((s) => s.id === 'gliss').instrument, 'realConcertHarp');
  const dialog = readFileSync(new URL('../src/components/timeline/SmartDialog.tsx', import.meta.url), 'utf8');
  const list = /const ACCOMP_INSTRUMENTS: InstrumentKey\[\] = \[([^\]]*)\]/.exec(dialog)[1];
  for (const k of NEW) assert.ok(list.includes(`'${k}'`), k);
  for (const k of OLD) assert.ok(!list.includes(`'${k}'`), k);
  for (const { id } of STARTERS) for (const t of createStarter(id).tracks) assert.ok(!OLD.includes(t.instrumentKey), `${id}: ${t.name}`);
  const keys = (id) => createStarter(id).tracks.map((t) => t.instrumentKey);
  assert.ok(keys('musicBoxWaltz').includes('realConcertHarp'));
  assert.ok(keys('mbiraMorning').includes('realLeverHarp'));
});
