// The bowed strings' legato, rendered by the app's own export with a plain tone for every recording
// (so its pitch can be read to a few cents): a slurred leap on the solo violin lands on its note
// without a scoop, a pitch bend that arrives during a change is kept (on a string with the full
// slide too), a note let go during it ends, the same song renders to the same bytes, and the same
// note again gets a new bow, Human on or off. The curve itself is in acousticArticulation.test.mjs. Needs
// tools/cli's dependencies, a built renderer (npm run build:runtime) and a browser; skipped
// without them. Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readWav } from './audio-check/hit-check.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const { INSTRUMENTS } = await import('../src/audio/instrumentCatalog.ts');
const { HUMAN_MAX_CENTS } = await import('../src/audio/human.ts');
const { canRender, withRenderer } = await import('../tools/cli/src/browserRender.ts');

async function why() {
  if (!existsSync(join(ROOT, 'tools/cli/node_modules/@modelcontextprotocol/sdk/package.json'))) return 'tools/cli dependencies are not installed (run npm install in tools/cli)';
  if (!existsSync(join(ROOT, 'dist-runtime/fledgetone-render.js'))) return 'the renderer is not built (npm run build:runtime)';
  const no = await canRender();
  return no ? `no browser to render with: ${no}` : false;
}
const skip = await why();
if (skip) console.log(`# violinLegato: skipped: ${skip}`);

const work = mkdtempSync(join(tmpdir(), 'fledgetone-violin-'));
test.after(() => rmSync(work, { recursive: true, force: true }));

const RATE = 44100;
const SEMITONE = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const midiOf = (note) => SEMITONE[note[0]] + (note[1] === '#' ? 1 : 0) + 12 * (Number(note.at(-1)) + 1);
const hzOf = (note, semitones = 0) => 440 * 2 ** ((midiOf(note) + semitones - 69) / 12);

/** What a recording's first moments (`bow` seconds) hold: heard only where a note starts in them, as a new bow does. */
const BOW_HZ = 5000;

/** A tone of `hz` as long as a recording: 16-bit mono. */
function tone(hz, seconds, bow = 0, bowLevel = 1) {
  const n = Math.round(seconds * RATE);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * (i < bow * RATE ? bowLevel : 1) * Math.sin((2 * Math.PI * (i < bow * RATE ? BOW_HZ : hz) * i) / RATE)), 44 + i * 2);
  return b;
}

/** A folder of tones standing in for every recording of an instrument's notes used here. */
function stringOfTones(key, notes, bow = 0, bowLevel = 1) {
  const { samples, baseUrl } = INSTRUMENTS[key].samples;
  const folder = join(work, baseUrl.replace('fledgetone-samples/', ''));
  mkdirSync(folder, { recursive: true });
  for (const [name, file] of Object.entries(samples)) {
    const note = name.split('|')[0];
    if (notes.includes(note)) writeFileSync(join(folder, file), tone(hzOf(note), 12, bow, bowLevel));
  }
}

/** A song of one dry string at 120 bpm: notes as [note, start, length] in seconds, bends in `more`; `human`: its Human insert. */
function stringSong(notes, key = 'realViolin', human = null) {
  const song = JSON.parse(readFileSync(join(ROOT, 'scripts/fixtures/render-song.fledgetone.json'), 'utf8'));
  const track = { ...song.tracks[0], id: 'violin', name: 'Violin', instrumentKey: key };
  if (human) track.fx = { ...track.fx, human: { on: true, ...human } };
  const clip = {
    id: 'line', trackId: 'violin', name: 'Line', startBar: 1, lengthBars: 2,
    notes: notes.map(([note, start, length, more], i) => ({ id: `n${i}`, note, startOffset: start / 2, duration: `0:0:${length * 8}`, velocity: 0.9, ...more })),
  };
  return { ...song, songId: 'violin-legato', tracks: [track], clips: [clip] };
}

/** How strong `hz` is over 60 ms centred on `t`. */
function strength(x, hz, t) {
  const w = Math.round(0.03 * RATE);
  const c = Math.round(t * RATE);
  let re = 0;
  let im = 0;
  for (let i = -w; i <= w; i++) {
    const v = (x[c + i] ?? 0) * (0.5 + 0.5 * Math.cos((Math.PI * i) / w));
    re += v * Math.cos((2 * Math.PI * hz * i) / RATE);
    im += v * Math.sin((2 * Math.PI * hz * i) / RATE);
  }
  return Math.hypot(re, im);
}

/** The strongest pitch within 3 semitones of `note` at `t`, in semitones from it. */
function pitchNear(x, note, t) {
  let best = [0, 0];
  for (let s = -3; s <= 3; s += 0.05) {
    const v = strength(x, hzOf(note, s), t);
    if (v > best[0]) best = [v, s];
  }
  return best[1];
}

const render = async (session, song, opts = {}) => {
  const said = await session.call('renderSong', song, { fromBar: 1, toBar: 3, sampleRate: RATE, bitDepth: 24, format: 'wav', target: false, ...opts });
  assert.deepEqual(said.notes, []);
  const bytes = await session.take(said.files[0].id, said.files[0].bytes);
  const file = join(work, 'out.wav');
  writeFileSync(file, bytes);
  return { bytes, x: readWav(file).channels[0] };
};

test('a slurred violin: leaps land clean, bends during the change are kept, a note let go in it ends', { skip, timeout: 300_000 }, async () => {
  // (C#6 to E6: D6's own medium and loud recordings are skipped, see hostedSets.ts)
  stringOfTones('realViolin', ['D5', 'E5', 'A5', 'C#6', 'D6', 'D#6', 'E6']);
  await withRenderer({ samples: work, offline: true }, async (session) => {
    // An octave down, held over by 100 ms: soon after, the pitch is the new note's own
    const leap = stringSong([['D6', 0, 1.1], ['D5', 1, 1]]);
    const first = await render(session, leap);
    assert.ok(Math.abs(pitchNear(first.x, 'D5', 1.05)) <= 0.3, `an octave lands ${pitchNear(first.x, 'D5', 1.05).toFixed(2)} semitones off`);
    assert.ok(first.bytes.equals((await render(session, leap)).bytes), 'the same song, the same bytes');

    // A bend up a tone 25 ms into a slurred step, held: it is still there once the change is over
    const at = 0.025 / 2;
    const bend = [{ at: 0, value: 0 }, { at, value: 0 }, { at: at + 0.0005, value: 2 }, { at: 0.5, value: 2 }];
    const bent = await render(session, stringSong([['E5', 0, 1.1], ['D5', 1, 1, { expr: { bend } }]]));
    assert.ok(Math.abs(pitchNear(bent.x, 'D5', 1.3) - 2) <= 0.3, `the bend plays ${pitchNear(bent.x, 'D5', 1.3).toFixed(2)} semitones, not 2`);

    // A fall drawn through the change, 4 semitones in 60 ms: every step of it is followed, and the pitch ends there
    const fall = Array.from({ length: 13 }, (_, i) => ({ at: (i * 0.005) / 2, value: -i / 3 }));
    const fallen = await render(session, stringSong([['E5', 0, 1.1], ['D5', 1, 1, { expr: { bend: fall } }]]));
    assert.ok(Math.abs(pitchNear(fallen.x, 'A#4', 1.3)) <= 0.3, `the fall ends ${pitchNear(fallen.x, 'A#4', 1.3).toFixed(2)} semitones off`);

    // A slurred note let go 40 ms in, during the change: it rings out and stops
    const short = await render(session, stringSong([['E5', 0, 1.1], ['D5', 1, 0.04]]));
    const peak = (from, to) => short.x.subarray(Math.round(from * RATE), Math.round(to * RATE)).reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    assert.ok(peak(0.7, 1) > 0.01);
    assert.ok(peak(3.2, 3.9) < peak(0.7, 1) / 300, 'no note left sounding');
  });
});

test('slurred cello notes start where their recordings have settled, quick or held; new bows do not', { skip, timeout: 300_000 }, async () => {
  // The recordings' first 0.25 s is weak (and marked): a slur starting 0.07 s in would play it
  stringOfTones('realSoloCello', ['E3', 'F#3', 'G3', 'A2'], 0.25, 0.15);
  await withRenderer({ samples: work, offline: true }, async (session) => {
    // A quick slurred run, a low note arrived at by slur and held, the same note bowed again, and one on its own
    const { x } = await render(session, stringSong([['E3', 0, 0.6], ['F#3', 0.5, 0.35], ['G3', 0.75, 0.35], ['A2', 1, 1.6], ['A2', 2.5, 0.8], ['E3', 3.5, 0.5]], 'realSoloCello'));
    // (Its last moments, under the crossfade, still echo off the stage a little)
    const start = (t) => strength(x, BOW_HZ, t + 0.1);
    for (const t of [0.5, 0.75, 1]) assert.ok(start(t) < start(0) * 0.25, `the slur at ${t} s is past it`);
    for (const t of [2.5, 3.5]) assert.ok(start(t) > start(0) * 0.5, `the note at ${t} s is bowed from its start`);
    for (const [note, t] of [['F#3', 0.65], ['G3', 0.9], ['A2', 1.6], ['A2', 2.95], ['E3', 3.9]]) assert.ok(Math.abs(pitchNear(x, note, t)) <= 0.3, `${note} sounds at ${t} s`);
  });
});

test('the same note again gets a new bow, Human on or off; another note is slurred', { skip, timeout: 300_000 }, async () => {
  assert.ok(HUMAN_MAX_CENTS < 50, 'a drifted note is still nearest the note as written');
  stringOfTones('realViolin', ['D5', 'E5'], 0.06);
  await withRenderer({ samples: work, offline: true }, async (session) => {
    const human = { timing: 0, dynamics: 0, pitch: 1 };
    /** How strong the bow is where the second note starts, against the line's first. */
    const bow = async (second, length, feel) => {
      const { x } = await render(session, stringSong([['E5', 0, 1.1], [second, 1, length]], 'realViolin', feel));
      return Math.max(...[0.02, 0.04].map((t) => strength(x, BOW_HZ, 1 + t))) / Math.max(...[0.02, 0.04].map((t) => strength(x, BOW_HZ, t)));
    };
    for (const feel of [null, human]) {
      const name = feel ? 'Human on' : 'Human off';
      assert.ok((await bow('E5', 1, feel)) > 0.5, `${name}: a held repeat is bowed again`);
      assert.ok((await bow('E5', 0.2, feel)) > 0.1, `${name}: a short repeat is bowed again`);
      assert.ok((await bow('D5', 1, feel)) < 0.05, `${name}: another note is slurred`);
    }
    // Held over by half a second, the old bow has gone by then: as loud as with no overlap
    const held = await render(session, stringSong([['E5', 0, 1.5], ['E5', 1, 1]]));
    const apart = await render(session, stringSong([['E5', 0, 1], ['E5', 1, 1]]));
    assert.ok(held.bytes.equals(apart.bytes), 'an overlapped repeat plays as one that only touches');
  });
});

test('a string with the full slide keeps the bends that arrive during it', { skip, timeout: 300_000 }, async () => {
  assert.notEqual(INSTRUMENTS.realContrabass.bowed.slide, 'light');
  stringOfTones('realContrabass', ['D3', 'G3']);
  await withRenderer({ samples: work, offline: true }, async (session) => {
    const line = (bend) => stringSong([['G3', 0, 1.1], ['D3', 1, 1, bend && { expr: { bend } }]], 'realContrabass');
    // Drawn up a tone 25 ms into the slide, and held
    const at = 0.025 / 2;
    const up = await render(session, line([{ at: 0, value: 0 }, { at, value: 0 }, { at: at + 0.0005, value: 2 }, { at: 0.5, value: 2 }]));
    assert.ok(Math.abs(pitchNear(up.x, 'D3', 1.4) - 2) <= 0.3, `the bend plays ${pitchNear(up.x, 'D3', 1.4).toFixed(2)} semitones, not 2`);
    // A fall of 3 semitones in 60 ms
    const fall = await render(session, line(Array.from({ length: 13 }, (_, i) => ({ at: (i * 0.005) / 2, value: -i / 4 }))));
    assert.ok(Math.abs(pitchNear(fall.x, 'B2', 1.4)) <= 0.3, `the fall ends ${pitchNear(fall.x, 'B2', 1.4).toFixed(2)} semitones off`);
    // With no bend it still slides all the way, to its own pitch
    const plain = await render(session, line());
    assert.ok(pitchNear(plain.x, 'D3', 1.02) > 1, 'the slide is there');
    assert.ok(Math.abs(pitchNear(plain.x, 'D3', 1.4)) <= 0.2, 'and ends on its pitch, give or take the vibrato');
  });
});

test('a slurred viola note starts past the slow start of its recording; a new bow does not', { skip, timeout: 300_000 }, async () => {
  // The recordings' first 0.13 s is marked: a slur starting 0.07 s in would play some of it
  stringOfTones('realViola', ['D4', 'E4'], 0.13);
  await withRenderer({ samples: work, offline: true }, async (session) => {
    const { x } = await render(session, stringSong([['E4', 0, 1.1], ['D4', 1, 1.1], ['D4', 2, 1]], 'realViola'));
    const start = (t) => Math.max(...[0.02, 0.04, 0.06].map((d) => strength(x, BOW_HZ, t + d)));
    assert.ok(start(1) < start(0) * 0.02, 'the slur is past it');
    assert.ok(start(2) > start(0) * 0.5, 'the repeated note is bowed from its start');
  });
});

test('a slur the singer recorded plays at every strength, then gives way to the note itself', { skip, timeout: 300_000 }, async () => {
  stringOfTones('realSoloVoice', ['C3', 'D3']);
  // (every recorded change of note a high tone, to tell it by)
  const { samples, baseUrl } = INSTRUMENTS.realSoloVoice.samples.articulations.slur;
  const folder = join(work, baseUrl.replace('fledgetone-samples/', ''));
  mkdirSync(folder, { recursive: true });
  for (const [name, file] of Object.entries(samples)) if (['C3', 'D3'].includes(name.split('|')[0])) writeFileSync(join(folder, file), tone(BOW_HZ, 0.55));
  await withRenderer({ samples: work, offline: true }, async (session) => {
    // Soft, by the border between two loudnesses (blended), and well clear of it
    for (const velocity of [0.2, 0.55, 0.75, 1]) {
      const { x } = await render(session, stringSong([['C3', 0, 1.1, { velocity }], ['D3', 1, 1, { velocity }]], 'realSoloVoice'));
      const before = strength(x, hzOf('C3'), 0.7);
      assert.ok(before > 0, `the first note sounds at ${velocity}`);
      assert.ok(strength(x, BOW_HZ, 1.12) > before * 0.5, `the change is the recorded one at ${velocity}`);
      assert.ok(strength(x, BOW_HZ, 0.7) < before * 0.01 && strength(x, BOW_HZ, 1.6) < before * 0.01, `and only the change at ${velocity}`);
      assert.ok(strength(x, hzOf('D3'), 1.7) > before * 0.5, `the note goes on by itself at ${velocity}`);
    }
  });
});
