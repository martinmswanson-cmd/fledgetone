// Editable arpeggios (src/store/clipArp.ts, chordTools.ts arpeggiateChords / arpNotes) and the
// Harp arpeggios and Fingerpicked guitar accompaniments (smartTools.ts accompany): the notes
// worked out again are the same every time, ringing notes last until their pitch comes round,
// swing and unevenness, the order played, a hand edit lets the arpeggio go, linked clips keep it
// in step, project files and share links keep it (or drop it, keeping the notes), and the agent's
// edits let it go without a warning. Run with `npm test`.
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
const T = await import('../src/store/chordTools.ts');
const A = await import('../src/store/clipArp.ts');
const S = await import('../src/store/smartTools.ts');
const { syncPatterns, shareLinkedContent } = await import('../src/store/patterns.ts');
const { serializeProject, parseProject } = await import('../src/store/project.ts');
const { songLink, projectFromHash } = await import('../src/store/shareLink.ts');
const { applyOps } = await import('../src/agent/ops.ts');
const { defaultTrackFx, durationToBars } = await import('../src/store/timelineTypes.ts');
const { midiOf } = await import('../src/store/noteTools.ts');
const src = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

const counter = (prefix = 'a') => {
  let n = 0;
  return () => `${prefix}${++n}`;
};
const N = (note, at, duration = '1m', id = `${note}@${at}`) => ({ id, note, startOffset: at, duration, velocity: 0.8 });
/** C major for a bar, then G major (B3 D4 G4) for a bar, as written */
const chords = () => [N('C4', 0), N('E4', 0), N('G4', 0), N('G4', 1), N('B3', 1), N('D4', 1)];
const settings = (extra = {}) => ({ style: 'up', octaves: 1, rateBars: 1 / 8, gate: 0.8, seed: 3, ...extra });
const content = (notes) => notes.map(({ id: _id, ...n }) => JSON.stringify(n)).sort();
const end = (n) => n.startOffset + durationToBars(n.duration);
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);

test('working an arpeggio out again gives the same notes (new ids), and its signature', () => {
  for (const extra of [{}, { style: 'random' }, { ring: true, human: 1 }, { swing: 0.5, human: 0.5, style: 'upDown', octaves: 2 }]) {
    const a = T.arpNotes(chords(), undefined, settings(extra), counter('x'));
    const b = T.arpNotes(chords(), undefined, settings(extra), counter('y'));
    assert.deepEqual(content(a), content(b), JSON.stringify(extra));
    assert.equal(A.arpSig(a), A.arpSig(b));
    assert.notEqual(a[0].id, b[0].id);
  }
  // Another seed, another random arpeggio; the seed is part of the settings kept
  const r1 = T.arpNotes(chords(), undefined, settings({ style: 'random', seed: 1 }), counter());
  const r2 = T.arpNotes(chords(), undefined, settings({ style: 'random', seed: 2 }), counter());
  assert.notEqual(A.arpSig(r1), A.arpSig(r2));
  // The signature reads any order, and any change of a note's content
  const notes = T.arpNotes(chords(), undefined, settings(), counter());
  assert.equal(A.arpSig([...notes].reverse()), A.arpSig(notes));
  assert.notEqual(A.arpSig(notes.map((n, i) => (i === 3 ? { ...n, velocity: 0.5 } : n))), A.arpSig(notes));
  assert.notEqual(A.arpSig(notes.map((n, i) => (i === 3 ? { ...n, chance: 0.5 } : n))), A.arpSig(notes));
});

test('only the chords picked are arpeggiated; the other notes stay as they were', () => {
  const src = [...chords(), N('A5', 0.5, '8n', 'single')];
  const out = T.arpNotes(src, ['C4@0', 'E4@0', 'G4@0'], settings(), counter());
  assert.ok(out.includes(src[3]) && out.includes(src[4]) && out.includes(src[5]) && out.includes(src[6]), 'the G chord and the single note are the same notes');
  assert.equal(out.filter((n) => n.startOffset < 1 && n.id !== 'single').length, 8);
});

test('ring: each note lasts until its pitch plays again, or the chord ends, and the roll swells to its top', () => {
  const out = T.arpeggiateChords(chords().slice(0, 3), { ...settings({ ring: true }), octaves: 2 }, counter());
  assert.equal(out.length, 8);
  // C4 E4 G4 C5 E5 G5 C4 E4: the first C4 rings until the next C4, the last ones to the chord's end
  assert.deepEqual(out.map((n) => n.note), ['C4', 'E4', 'G4', 'C5', 'E5', 'G5', 'C4', 'E4']);
  close(end(out[0]), out[6].startOffset);
  close(end(out[1]), out[7].startOffset);
  for (const n of out.slice(2)) assert.ok(end(n) <= 1 + 1e-9, `${n.note} ends by the chord's end`);
  close(end(out[2]), 1);
  // Overlapping, not cut at the next note
  assert.ok(end(out[1]) > out[2].startOffset);
  // Louder to the top of the roll (the cycle's first keeps its accent)
  assert.ok(out[1].velocity < out[3].velocity && out[3].velocity < out[5].velocity);
  assert.equal(out[0].velocity, 0.8);
  // Up and down: a middle note comes round sooner, and rings only until then
  const wave = T.arpeggiateChords(chords().slice(0, 3), { ...settings({ ring: true, style: 'upDown' }) }, counter());
  assert.deepEqual(wave.map((n) => n.note).slice(0, 5), ['C4', 'E4', 'G4', 'E4', 'C4']);
  close(end(wave[1]), wave[3].startOffset);
});

test('overlapping lengths: up to four times the step, held to the chord', () => {
  const out = T.arpeggiateChords(chords().slice(0, 3), settings({ gate: 4 }), counter());
  close(durationToBars(out[0].duration), 0.5);
  close(end(out[7]), 1);
  // A short gate is as it always was
  const short = T.arpeggiateChords(chords().slice(0, 3), settings({ gate: 0.5 }), counter());
  assert.ok(short.every((n) => Math.abs(durationToBars(n.duration) - 1 / 16) < 1e-9));
});

test('swing makes the second of each pair late, as a clip swing does; unevenness is a hair late and the same each time', () => {
  const straight = T.arpeggiateChords(chords().slice(0, 3), settings(), counter());
  const swung = T.arpeggiateChords(chords().slice(0, 3), settings({ swing: 0.5 }), counter());
  swung.forEach((n, i) => close(n.startOffset - straight[i].startOffset, i % 2 ? ((2 * (1 / 8)) / 3) * 0.5 : 0));
  const human = T.arpeggiateChords(chords().slice(0, 3), settings({ human: 1 }), counter());
  assert.equal(human[0].startOffset, 0, 'the chord starts on its beat');
  human.forEach((n, i) => assert.ok(n.startOffset >= straight[i].startOffset - 1e-9 && n.startOffset - straight[i].startOffset <= 6 / 768 + 1e-9));
  assert.ok(human.some((n, i) => n.startOffset !== straight[i].startOffset || n.velocity !== straight[i].velocity));
  // Unevenness never changes which notes Random picks
  const r = T.arpeggiateChords(chords().slice(0, 3), settings({ style: 'random' }), counter());
  const rh = T.arpeggiateChords(chords().slice(0, 3), settings({ style: 'random', human: 1 }), counter());
  assert.deepEqual(rh.map((n) => n.note), r.map((n) => n.note));
});

test("'played': the chord's notes in the order they were written", () => {
  // The G chord was written G4, B3, D4
  const out = T.arpeggiateChords(chords().slice(3), settings({ style: 'played', octaves: 2 }), counter());
  assert.deepEqual(out.map((n) => n.note), ['G4', 'B3', 'D4', 'G5', 'B4', 'D5', 'G4', 'B3']);
  assert.deepEqual(T.arpCycle([67, 59, 62], 'played', 1), [67, 59, 62]);
});

test('the arpeggiator without the new settings writes what it always did', () => {
  // (the same as the piano roll's Apply before it stayed editable: 16ths over two octaves, half length)
  const n = counter();
  const out = T.arpeggiateChords([...['C4', 'E4', 'G4'].map((x) => N(x, 0)), N('A4', 0.5, '4n')], { style: 'up', rateBars: 1 / 16, octaves: 2, gate: 0.5 }, n);
  assert.deepEqual(out.slice(0, 7).map((x) => [x.note, x.startOffset, x.duration, x.velocity]), [
    ['C4', 0, '32n', 0.8],
    ['E4', 0.0625, '32n', 0.68],
    ['G4', 0.125, '32n', 0.68],
    ['C5', 0.1875, '32n', 0.68],
    ['E5', 0.25, '32n', 0.68],
    ['G5', 0.3125, '32n', 0.68],
    ['C4', 0.375, '32n', 0.8],
  ]);
});

test('a hand edit lets the arpeggio go; an undo of the edit brings it back', () => {
  const source = chords();
  const notes = T.arpNotes(source, undefined, settings(), counter());
  const clip = { id: 'c', trackId: 't', name: 'Arp', startBar: 1, lengthBars: 2, notes, isSelected: false, arp: A.makeClipArp(settings(), source, undefined, notes) };
  assert.ok(A.liveArp(clip));
  // Moved, deleted, a new velocity, one added: each lets it go
  assert.equal(A.liveArp({ ...clip, notes: notes.map((n, i) => (i ? n : { ...n, startOffset: 0.01 })) }), null);
  assert.equal(A.liveArp({ ...clip, notes: notes.slice(1) }), null);
  assert.equal(A.liveArp({ ...clip, notes: notes.map((n, i) => (i ? n : { ...n, velocity: 0.3 })) }), null);
  assert.equal(A.liveArp({ ...clip, notes: [...notes, N('C6', 0.3, '16n')] }), null);
  // A copy of the clip with new note ids is still live
  assert.ok(A.liveArp({ ...clip, notes: notes.map((n, i) => ({ ...n, id: `copy${i}` })) }));
  // The settings as the controls show them
  assert.deepEqual(A.arpSettingsOf(clip.arp), settings());
  // Settings are kept in range, the optional ones only when they do something
  assert.deepEqual(A.cleanArpSettings({ style: 'nope', octaves: 7, rateBars: 0, gate: 9, swing: 0, human: 3, seed: 0 }), { style: 'up', octaves: 3, rateBars: 1 / 64, gate: 4, human: 1, seed: 1 });
});

test('linked clips: an arpeggio changed on one is changed on all, notes and settings together', () => {
  const source = chords();
  const notes = T.arpNotes(source, undefined, settings(), counter());
  const arp = A.makeClipArp(settings(), source, undefined, notes);
  const a = { id: 'a', trackId: 't', name: 'A', startBar: 1, lengthBars: 2, notes, isSelected: false, pattern: 'p', arp };
  const b = { ...a, id: 'b', startBar: 5 };
  const changed = T.arpNotes(source, undefined, settings({ style: 'down', ring: true }), counter('z'));
  const edited = { ...a, notes: changed, arp: A.makeClipArp(settings({ style: 'down', ring: true }), source, undefined, changed) };
  const synced = syncPatterns([a, b], [edited, b]);
  const followed = synced.find((c) => c.id === 'b');
  assert.equal(followed.notes, edited.notes);
  assert.equal(followed.arp, edited.arp);
  assert.ok(A.liveArp(followed));
  // A hand edit of one: all of them have the edited notes, and none is live
  const hand = { ...a, notes: notes.slice(1) };
  const after = syncPatterns([a, b], [hand, b]);
  assert.ok(after.every((c) => !A.liveArp(c)));
  // Read from a file, they share one copy of it again
  const read = shareLinkedContent([a, { ...b, notes: JSON.parse(JSON.stringify(a.notes)), arp: JSON.parse(JSON.stringify(a.arp)) }]);
  assert.equal(read[1].arp, read[0].arp);
});

test('project files keep a live arpeggio, drop a stale or broken one (keeping the notes), and old files load as they were', () => {
  const track = { id: 't1', name: 'Harp', color: '#fff', isMuted: false, isSoloed: false, isArmed: false, volume: 0, pan: 0, eq: { low: 0, mid: 0, high: 0 }, fx: defaultTrackFx(), reverbSend: 0, delaySend: 0, instrumentKey: 'realHarp' };
  const song = (clips) => ({ name: 'Arps', bpm: 90, swing: 0, loopRegion: { inBar: 1, outBar: 5, enabled: false }, tracks: [track], clips });
  const roundTrip = (clips) => parseProject(JSON.parse(JSON.stringify(serializeProject(song(clips))))).clips;
  const source = chords();
  const sets = settings({ ring: true, swing: 0.25, human: 0.5, style: 'played', octaves: 2 });
  const notes = T.arpNotes(source, ['C4@0', 'E4@0', 'G4@0'], sets, counter());
  const clip = { id: 'c1', trackId: 't1', name: 'Arp', startBar: 1, lengthBars: 2, notes, isSelected: false, arp: A.makeClipArp(sets, source, ['C4@0', 'E4@0', 'G4@0'], notes) };
  const [back] = roundTrip([clip]);
  assert.deepEqual(back.arp, clip.arp);
  assert.ok(A.liveArp(back));
  // Worked out again from the file: the same notes
  assert.equal(A.arpSig(T.arpNotes(back.arp.source, back.arp.only, A.arpSettingsOf(back.arp), counter('f'))), back.arp.sig);
  // Notes edited by an app that doesn't know arpeggios: the arpeggio goes, the notes stay
  const [stale] = roundTrip([{ ...clip, notes: notes.slice(2) }]);
  assert.equal(stale.arp, undefined);
  assert.equal(stale.notes.length, notes.length - 2);
  // Broken: no source, an unknown style, a source note that can't be read
  for (const arp of [{ ...clip.arp, source: [] }, { ...clip.arp, style: 'sideways' }, { ...clip.arp, source: [{ id: 1 }] }, 'yes']) {
    const [broken] = roundTrip([{ ...clip, arp }]);
    assert.equal(broken.arp, undefined);
    assert.equal(broken.notes.length, notes.length);
  }
  // A file without one: exactly as it was
  const plain = { id: 'c2', trackId: 't1', name: 'Chords', startBar: 1, lengthBars: 2, notes: chords(), isSelected: false };
  const [old] = roundTrip([plain]);
  assert.deepEqual(old, plain);
  assert.equal('arp' in old, false);
});

const arpTrack = { id: 't1', name: 'Harp', color: '#fff', isMuted: false, isSoloed: false, isArmed: false, volume: 0, pan: 0, eq: { low: 0, mid: 0, high: 0 }, fx: defaultTrackFx(), reverbSend: 0, delaySend: 0, instrumentKey: 'realHarp' };
const arpSong = (clips) => ({ name: 'Arps', bpm: 90, swing: 0, loopRegion: { inBar: 1, outBar: 5, enabled: false }, tracks: [arpTrack], clips, markers: [] });
/** A clip of `source` arpeggiated (live) */
const arpClip = (source, sets = settings(), only = undefined, id = 'c1') => {
  const notes = T.arpNotes(source, only, sets, counter(`${id}-`));
  return { id, trackId: 't1', name: 'Arp', startBar: 1, lengthBars: 2, notes, isSelected: false, arp: A.makeClipArp(sets, source, only, notes) };
};

test('a file keeps a live arpeggio whose untouched notes the reading tidies, and never writes a stale one', () => {
  const roundTrip = (clips) => parseProject(JSON.parse(JSON.stringify(serializeProject(arpSong(clips))))).clips;
  // A single note (not arpeggiated, so passed through) the file check tidies without changing how it plays
  const singles = [
    { ...N('A4', 1.5, '4n', 's1'), expr: { pressure: [{ at: 0, value: 0.5 }], bend: [{ at: 0, value: 1 }] } },
    { ...N('A4', 1.5, '8n', 's2'), expr: { bend: [{ at: 0, value: 0 }, { at: 0.5, value: 2 }] } },
    N('A4', 1.5, '0.25m', 's3'),
    { ...N('A4', 1.5, '4n', 's4'), chance: 1 },
  ];
  for (const single of singles) {
    const clip = arpClip([...chords(), single]);
    assert.ok(A.liveArp(clip));
    const [back] = roundTrip([clip]);
    assert.ok(back.arp && A.liveArp(back), JSON.stringify(single));
    assert.deepEqual(A.arpSettingsOf(back.arp), A.arpSettingsOf(clip.arp));
  }
  // The curves' lanes in either order sign the same
  const a = { ...N('A4', 0, '4n'), expr: { bend: [{ at: 0, value: 1 }], pressure: [{ at: 0, value: 0.5 }] } };
  const b = { ...N('A4', 0, '4n'), expr: { pressure: [{ at: 0, value: 0.5 }], bend: [{ at: 0, value: 1 }] } };
  assert.equal(A.arpSig([a]), A.arpSig([b]));
  // A stale arpeggio stays in memory (an undo of the edit brings it back) but is never written
  const clip = arpClip(chords());
  const stale = { ...clip, notes: clip.notes.slice(1) };
  const written = serializeProject(arpSong([stale, { ...clip, id: 'c2' }])).clips;
  assert.equal('arp' in written[0], false);
  assert.equal(written[0].notes.length, clip.notes.length - 1);
  assert.deepEqual(written[1].arp, clip.arp);
  assert.ok(A.withoutStaleArp(clip) === clip);
});

test('a share link keeps a live arpeggio live, its chords packed as notes are, and leaves a stale one out', async () => {
  // Recorded velocities (not in hundredths) and a note off the link's ticks: the link rounds both
  const source = [...chords().map((n, i) => ({ ...n, velocity: 0.787 + i / 1000 })), { ...N('C5', 1.5001, '8n', 'solo'), velocity: 0.613 }, N('E5', 2, '1m', 'e'), N('G5', 2, '1m', 'g')];
  const only = ['C4@0', 'E4@0', 'G4@0', 'e', 'g'];
  const sets = settings({ ring: true, human: 0.5, swing: 0.25 });
  const clip = arpClip(source, sets, only);
  const plain = { ...clip, id: 'c2', arp: undefined };
  const linkOf = async (clips) => {
    const link = await songLink(arpSong(clips), 'https://example.com/app');
    return { link, back: await projectFromHash(link.slice(link.indexOf('#'))) };
  };
  const { link, back } = await linkOf([clip]);
  const [opened] = back.clips;
  assert.ok(opened.arp && A.liveArp(opened));
  assert.equal(opened.notes.length, clip.notes.length);
  assert.deepEqual(A.arpSettingsOf(opened.arp), A.arpSettingsOf(clip.arp));
  assert.equal(opened.arp.source.length, source.length);
  // The picked chords are still the ones picked, so working it out again changes only those
  const at = (id) => opened.arp.source.find((n) => n.id === id);
  assert.deepEqual(opened.arp.only.map((id) => `${at(id).note}@${at(id).startOffset}`).sort(), ['C4@0', 'E4@0', 'E5@2', 'G4@0', 'G5@2']);
  const again = T.arpNotes(opened.arp.source, opened.arp.only, A.arpSettingsOf(opened.arp), counter('z'));
  assert.equal(again.length, clip.notes.length);
  // The chords cost a few bytes each, as notes do
  const { link: plainLink } = await linkOf([plain]);
  assert.ok(link.length < plainLink.length * 1.25, `${link.length} vs ${plainLink.length}`);
  // A stale one stays out; the notes travel as they are
  const { back: staleBack } = await linkOf([{ ...clip, notes: clip.notes.slice(1) }]);
  assert.equal(staleBack.clips[0].arp, undefined);
  assert.equal(staleBack.clips[0].notes.length, clip.notes.length - 1);
});

/**
 * A "#s=" link read the way the app read it before editable arpeggios (as at 8f5b26f, pinned here):
 * the JSON, then each clip's and each stinger's notes from the bytes, nothing after them. Each
 * clip's and stinger's notes as "pitch@start/length".
 */
async function readAsBefore(hash) {
  const b64 = hash.slice('#s='.length).replace(/-/g, '+').replace(/_/g, '/');
  const deflated = Uint8Array.from(atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4)), (c) => c.charCodeAt(0));
  const bytes = new Uint8Array(await new Response(new Blob([deflated]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());
  let at = 0;
  const uint = () => {
    let v = 0;
    for (let scale = 1; ; scale *= 0x80) {
      if (at >= bytes.length) throw new Error('The link is cut short');
      const b = bytes[at++];
      v += (b & 0x7f) * scale;
      if (b < 0x80) return v;
    }
  };
  const int = () => {
    const v = uint();
    return v % 2 ? -(v + 1) / 2 : v / 2;
  };
  const size = uint();
  const raw = JSON.parse(new TextDecoder().decode(bytes.subarray(at, at + size)));
  at += size;
  const notes = () => {
    let ticks = 0;
    return Array.from({ length: uint() }, () => {
      ticks += int();
      const pitch = raw.p[uint()];
      const length = raw.l[uint()];
      uint();
      return `${pitch}@${ticks / 768}/${length}`;
    });
  };
  return { clips: raw.clips.map(notes), stingers: (raw.stingers ?? []).map(notes) };
}

test('a link with arpeggios opens with every clip and stinger playing its own notes in an app from before them', async () => {
  const played = (list) => [...list].sort((a, b) => a.startOffset - b.startOffset).map((n) => `${n.note}@${n.startOffset}/${n.duration}`);
  const first = arpClip(chords(), settings(), undefined, 'c1');
  const tune = { id: 'c2', trackId: 't1', name: 'Tune', startBar: 3, lengthBars: 1, notes: [N('A5', 0, '4n', 'm1'), N('B5', 0.25, '4n', 'm2'), N('C6', 0.5, '2n', 'm3')], isSelected: false };
  const second = { ...arpClip([N('D4', 0), N('F4', 0), N('A4', 0)], settings({ style: 'down' }), undefined, 'c3'), startBar: 5 };
  const stinger = { id: 'st1', name: 'Win', kind: 'victory', instrumentKey: 'pluck', variation: 0, lengthBars: 1, notes: [N('C5', 0, '16n', 's1'), N('G5', 0.0625, '4n', 's2')] };
  const song = { ...arpSong([first, tune, second]), stingers: [stinger] };
  const link = await songLink(song, 'https://example.com/app');
  const hash = link.slice(link.indexOf('#'));
  const before = await readAsBefore(hash);
  assert.deepEqual(before.clips, [first, tune, second].map((c) => played(c.notes)));
  assert.deepEqual(before.stingers, [played(stinger.notes)]);
  // This app reads the same notes, and the arpeggios' chords after them
  const back = await projectFromHash(hash);
  assert.deepEqual(back.clips.map((c) => played(c.notes)), before.clips);
  assert.deepEqual(back.stingers.map((st) => played(st.notes)), before.stingers);
  assert.ok(A.liveArp(back.clips[0]) && A.liveArp(back.clips[2]));
  assert.equal(back.clips[1].arp, undefined);
  assert.deepEqual(back.clips[0].arp.source.map((n) => `${n.note}@${n.startOffset}`).sort(), chords().map((n) => `${n.note}@${n.startOffset}`).sort());
  assert.deepEqual(back.clips[2].arp.source.map((n) => n.note).sort(), ['A4', 'D4', 'F4']);
});

test("the agent's edits let an arpeggio go without a warning; a live one it only moves keeps it", () => {
  const clip = arpClip(chords());
  const live = arpSong([clip]);
  const edit = applyOps(live, { opsVersion: 1, ops: [{ op: 'change_notes', clipId: 'c1', notes: [{ id: clip.notes[0].id, velocity: 0.5 }] }] }, { idBase: 'sg-a' });
  assert.ok(edit.ok, JSON.stringify(edit.errors));
  assert.deepEqual(edit.warnings, []);
  assert.equal(edit.song.clips[0].arp, undefined);
  const moved = applyOps(live, { opsVersion: 1, ops: [{ op: 'move_clip', clipId: 'c1', toBar: 9 }] }, { idBase: 'sg-b' });
  assert.ok(moved.ok, JSON.stringify(moved.errors));
  assert.deepEqual(moved.warnings, []);
  assert.ok(A.liveArp(moved.song.clips[0]));
  // A clip a hand edit left stale: moving it gives no warning, and its arpeggio goes
  const stale = arpSong([{ ...clip, notes: clip.notes.slice(1) }]);
  const movedStale = applyOps(stale, { opsVersion: 1, ops: [{ op: 'move_clip', clipId: 'c1', toBar: 9 }] }, { idBase: 'sg-c' });
  assert.ok(movedStale.ok, JSON.stringify(movedStale.errors));
  assert.deepEqual(movedStale.warnings, []);
  assert.equal(movedStale.song.clips[0].arp, undefined);
  // A clip the ops didn't touch keeps it as it was (an undo of the hand edit can still bring it back)
  const other = applyOps(stale, { opsVersion: 1, ops: [{ op: 'set_tempo', bpm: 100 }] }, { idBase: 'sg-d' });
  assert.ok(other.ok, JSON.stringify(other.errors));
  assert.deepEqual(other.song.clips[0].arp, clip.arp);
});

test('the store keeps an arpeggio in one undo step, and the agent hears it only through its notes', () => {
  const store = src('src/store/timelineStore.ts');
  for (const action of ['applyArp: (clipId, settings, only) => {', 'updateArp: (clipId, settings) => {', 'releaseArp: (clipId) =>']) {
    const at = store.indexOf(action);
    assert.ok(at > 0, action);
    const body = store.slice(at, store.indexOf('\n\n', at));
    assert.equal((body.match(/pushPast\(s\)/g) ?? []).length, 1, `${action} is one undo step`);
  }
  assert.match(src('src/agent/songDiff.ts'), /'isSelected', 'arp'\]/);
  assert.match(src('src/store/patterns.ts'), /'glide', 'arp'\] as const/);
});

const pcOf = (n) => ((midiOf(n.note) % 12) + 12) % 12;

test('Harp arpeggios: rolling up each chord from its root (to two octaves and back on a long chord), every note ringing to its next pluck or the chord change', () => {
  const out = S.accompany(chords(), 2, 'harpArp', counter(), { num: 4, den: 4 }, 5);
  assert.deepEqual(S.accompany(chords(), 2, 'harpArp', counter(), { num: 4, den: 4 }, 5).map((n) => [n.note, n.startOffset, n.duration, n.velocity]), out.map((n) => [n.note, n.startOffset, n.duration, n.velocity]), 'the same seed, the same part');
  const first = out.filter((n) => n.startOffset < 1);
  const second = out.filter((n) => n.startOffset >= 1);
  assert.equal(first.length, 8);
  assert.ok(first.every((n) => [0, 4, 7].includes(pcOf(n))) && second.every((n) => [7, 11, 2].includes(pcOf(n))));
  // Up over two octaves: C3 E3 G3 C4 E4 G4 C5, then back down (a bar holds one note of the way down)
  assert.deepEqual(first.map((n) => n.note), ['C3', 'E3', 'G3', 'C4', 'E4', 'G4', 'C5', 'G4']);
  // A chord a bar and a half long comes all the way back down (as GUIDE says)
  const long = S.accompany([N('C4', 0, '1m.'), N('E4', 0, '1m.'), N('G4', 0, '1m.')], 1.5, 'harpArp', counter(), { num: 4, den: 4 }, 5);
  assert.deepEqual(long.map((n) => n.note), ['C3', 'E3', 'G3', 'C4', 'E4', 'G4', 'C5', 'G4', 'E4', 'C4', 'G3', 'E3']);
  assert.equal(first[0].startOffset, 0);
  for (const n of first) assert.ok(n.startOffset - Math.round(n.startOffset * 8) / 8 < 3 / 768 + 1e-9, 'on its 8th or a hair late');
  // Ringing: G4 until it's plucked again, the rest to the chord change; never past it
  close(end(first[5]), first[7].startOffset);
  close(end(first[0]), 1);
  assert.ok(out.every((n) => (n.startOffset < 1 ? end(n) <= 1 + 1e-9 : end(n) <= 2 + 1e-9)));
  // Swelling up the roll: the top note louder than the ones under it (the first is the chord's accent)
  assert.ok(first[6].velocity > first[2].velocity);
  // In 3/4 a measure is three 8ths a beat... six 8ths
  const waltz = S.accompany(chords().map((n) => ({ ...n, startOffset: n.startOffset * 0.75, duration: '2n.' })), 1.5, 'harpArp', counter(), { num: 3, den: 4 });
  assert.equal(waltz.filter((n) => n.startOffset < 0.75).length, 6);
  assert.equal(S.ACCOMP_STYLES.find((s) => s.id === 'harpArp').instrument, 'realConcertHarp');
});

test('Fingerpicked guitar: an alternating thumb on the beats, the fingers between, a pinch on one', () => {
  const out = S.accompany(chords(), 2, 'fingerpick', counter(), { num: 4, den: 4 }, 2);
  const at = (t) => out.filter((n) => Math.abs(Math.round(n.startOffset * 8) / 8 - t) < 1e-9).sort((a, b) => midiOf(a.note) - midiOf(b.note));
  // The thumb: C, G, C, G on the beats of the C bar; G, D, G, D in the G bar
  assert.deepEqual([0, 0.25, 0.5, 0.75].map((t) => at(t)[0].note), ['C3', 'G2', 'C3', 'G2']);
  assert.deepEqual([1, 1.25, 1.5, 1.75].map((t) => pcOf(at(t)[0])), [7, 2, 7, 2]);
  // A pinch on one: the thumb and the top finger together
  assert.deepEqual(at(0).map((n) => n.note), ['C3', 'E4']);
  // The fingers between, from the G string up: i m a m (G3 C4 E4 C4)
  assert.deepEqual([0.125, 0.375, 0.625, 0.875].map((t) => at(t)[0].note), ['G3', 'C4', 'E4', 'C4']);
  assert.ok(out.every((n) => (n.startOffset < 1 ? [0, 4, 7] : [7, 11, 2]).includes(pcOf(n))));
  // Left to ring: the bass until its next pluck
  close(end(at(0)[0]), at(0.5)[0].startOffset);
  // In 6/8, the thumb on each dotted quarter
  const jig = S.accompany(chords().map((n) => ({ ...n, startOffset: n.startOffset * 0.75, duration: '2n.' })), 1.5, 'fingerpick', counter(), { num: 6, den: 8 });
  const thumbs = jig.filter((n) => midiOf(n.note) < 55).map((n) => n.startOffset);
  assert.deepEqual(thumbs.slice(0, 2), [0, 0.375]);
  assert.equal(S.ACCOMP_STYLES.find((s) => s.id === 'fingerpick').instrument, 'realNylonGuitar');
});
