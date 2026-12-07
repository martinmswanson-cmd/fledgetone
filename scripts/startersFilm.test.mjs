// Unit tests for the Film & Game starters (src/store/startersFilm.ts) and starterKit's project()
// with a time signature and tempo points: the waltz is in 3/4 with its sections on measure lines,
// both breathe as Breathe writes it, the markers sit at the seconds the tempo map gives (written
// after the tempo points), every note is in its instrument's range, the harpsichord's arpeggios
// stay editable through a save and reopen, the swell peaks on the drop, the same starter builds
// the same every time, and the older starters' projects are as they were. Run with `npm test`.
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
const { createStarter, STARTERS, STARTER_GROUPS } = await import('../src/store/starters.ts');
const { project, master } = await import('../src/store/starterKit.ts');
const { barToSeconds, measureAt } = await import('../src/audio/tempoMap.ts');
const { INSTRUMENTS } = await import('../src/audio/instrumentCatalog.ts');
const { midiOf } = await import('../src/store/noteTools.ts');
const { liveArp } = await import('../src/store/clipArp.ts');
const { parseProject, serializeProject } = await import('../src/store/project.ts');
const { durationToBars } = await import('../src/store/timelineTypes.ts');
const { starterLoudness } = await import('../src/store/startersLoudness.ts');

const FILM = ['musicBoxWaltz', 'artcoreBreaks'];
const EPS = 1e-6;
const tempoOf = (p) => ({ bpm: p.bpm, points: p.tempoPoints ?? [] });
const reopen = (p) => parseProject(JSON.parse(JSON.stringify(serializeProject(p))));

test('the Film & Game group holds both, with their loudness targets', () => {
  assert.ok(STARTER_GROUPS.includes('Film & Game'));
  for (const id of FILM) assert.equal(STARTERS.find((s) => s.id === id)?.group, 'Film & Game', id);
  assert.equal(starterLoudness('musicBoxWaltz', 'Film & Game'), -19);
  assert.equal(starterLoudness('artcoreBreaks', 'Film & Game'), -14);
});

test('the same starter builds the same every time', () => {
  for (const id of FILM) assert.deepEqual(createStarter(id), createStarter(id), id);
});

test('the waltz is in 3/4, its sections and clips on measure lines, and it loops the whole piece', () => {
  const p = createStarter('musicBoxWaltz');
  assert.deepEqual(p.meter, { num: 3, den: 4 });
  const map = { base: p.meter, points: [] };
  const onLine = (bar) => Math.abs(measureAt(bar + EPS, map).start - bar) < 1e-4;
  for (const m of p.markers) assert.ok(onLine(m.bar), `${m.name} at ${m.bar}`);
  for (const c of p.clips) assert.ok(onLine(c.startBar), `${c.name} at ${c.startBar}`);
  assert.deepEqual(p.markers.map((m) => m.bar), [1, 4, 10, 16, 22]);
  assert.deepEqual(p.loopRegion, { inBar: 1, outBar: 25, enabled: true });
});

test('both breathe as Breathe writes it, and the markers sit where the tempo puts them', () => {
  for (const id of FILM) {
    const p = createStarter(id);
    assert.ok(p.tempoPoints?.length >= 3, id);
    assert.ok(p.tempoPoints.every((t) => t.source === 'breathe' && t.bpm < p.bpm + EPS && t.bpm > p.bpm * 0.85), id);
    for (const m of p.markers) assert.ok(Math.abs(m.seconds - barToSeconds(m.bar, tempoOf(p))) < 1e-9, `${id}: ${m.name}`);
    // (the tempo dips before a marker, so it's later than at a steady tempo)
    const last = p.markers[p.markers.length - 1];
    assert.ok(last.seconds > barToSeconds(last.bar, p.bpm) + 0.05, id);
  }
  // The break dips into the breakdown and, the V's lowest, on the drop's downbeat
  const b = createStarter('artcoreBreaks');
  const at = (bar) => b.tempoPoints.find((t) => Math.abs(t.bar - bar) < EPS);
  assert.ok(at(13).bpm < 160 && at(17).bpm < 160 && at(17).ramp);
  assert.equal(at(17.25).bpm, 174);
});

test('every note is in its instrument\'s range and inside its clip', () => {
  for (const id of FILM) {
    const p = createStarter(id);
    for (const c of p.clips) {
      const t = p.tracks.find((x) => x.id === c.trackId);
      const def = INSTRUMENTS[t.instrumentKey];
      for (const n of c.notes) {
        assert.ok(n.startOffset >= -EPS && n.startOffset < c.lengthBars - EPS, `${id}: ${c.name} note at ${n.startOffset}`);
        assert.ok(durationToBars(n.duration) > 0 && n.velocity > 0 && n.velocity <= 1, `${id}: ${c.name}`);
        if (def.kind !== 'drums') {
          const m = midiOf(n.note);
          assert.ok(m >= def.range[0] && m <= def.range[1], `${id}: ${c.name} ${n.note} on ${t.instrumentKey}`);
        }
      }
    }
  }
});

test('the waltz plays the felt piano in two hands, the harp arpeggios and the music box', () => {
  const p = createStarter('musicBoxWaltz');
  const keys = p.tracks.map((t) => t.instrumentKey);
  for (const k of ['musicBoxTine', 'realFeltPiano', 'realConcertHarp', 'realStrings']) assert.ok(keys.includes(k), k);
  assert.deepEqual(p.tracks.filter((t) => t.instrumentKey === 'realFeltPiano').map((t) => t.name), ['Felt piano', 'Felt piano LH']);
  // The left hand under the right, wherever both play
  const lh = p.tracks.find((t) => t.name === 'Felt piano LH').id;
  const rh = p.tracks.find((t) => t.name === 'Felt piano').id;
  const pitches = (id) => p.clips.filter((c) => c.trackId === id).flatMap((c) => c.notes.map((n) => midiOf(n.note)));
  assert.ok(Math.max(...pitches(lh)) < Math.min(...pitches(rh)) + 6);
});

test('the break: the Drummer\'s breakbeat with its artcore feel, one big drum on the drop, the swell peaking on it', () => {
  const p = createStarter('artcoreBreaks');
  const track = (k) => p.tracks.find((t) => t.instrumentKey === k);
  const breaks = p.clips.filter((c) => c.trackId === track('breakbeatKit').id && c.lengthBars === 8);
  assert.equal(breaks.length, 2);
  for (const c of breaks) assert.equal(c.groove?.feel?.id, 'artcoreBreathe');
  const big = p.clips.filter((c) => c.trackId === track('realBigDrums').id);
  assert.equal(big.length, 1);
  assert.equal(big[0].notes.length, 1);
  assert.equal(big[0].startBar + big[0].notes[0].startOffset, 17);
  assert.ok(p.markers.some((m) => m.name === 'Drop' && m.bar === 17));
  const swell = p.clips.find((c) => c.trackId === track('realSwells').id);
  const start = swell.startBar + swell.notes[0].startOffset;
  // D3 is loudest 2.1 s in (the GUIDE's table)
  assert.equal(swell.notes[0].note, 'D3');
  assert.ok(Math.abs(barToSeconds(17, tempoOf(p)) - barToSeconds(start, tempoOf(p)) - 2.1) < 0.01);
  assert.ok(start + durationToBars(swell.notes[0].duration) > 17);
  for (const k of ['realSoloCelloShort', 'realSoloCello', 'realHarpsichord', 'musicBoxTine']) assert.ok(track(k), k);
});

test('the harpsichord\'s arpeggios are live, and stay live through a save and reopen', () => {
  const p = createStarter('artcoreBreaks');
  const arps = p.clips.filter((c) => c.arp);
  assert.equal(arps.length, 3);
  for (const c of arps) assert.ok(liveArp(c), c.name);
  const back = reopen(p);
  assert.equal(back.clips.filter((c) => c.arp && liveArp(c)).length, 3);
  assert.deepEqual(back.tempoPoints.length, p.tempoPoints.length);
  const waltz = reopen(createStarter('musicBoxWaltz'));
  assert.deepEqual(waltz.meter, { num: 3, den: 4 });
});

test('project() without a meter or tempo points makes what it always made', () => {
  const p = project('x', 100, 0, [1, 5], [], [], [[1, 'A'], [3, 'B']], master({ on: false }, { on: false }));
  assert.equal('meter' in p, false);
  assert.equal('tempoPoints' in p, false);
  assert.deepEqual(p.markers.map((m) => [m.bar, m.seconds]), [[1, 0], [3, 4.8]]);
  // A 4/4 meter is left out too, as a song file leaves it out
  const q = project('x', 100, 0, [1, 5], [], [], [], master({ on: false }, { on: false }), { meter: { num: 4, den: 4 }, tempoPoints: [] });
  assert.equal('meter' in q, false);
  assert.equal('tempoPoints' in q, false);
  for (const s of STARTERS.filter((x) => !FILM.includes(x.id))) {
    const old = createStarter(s.id);
    assert.equal(old.meter, undefined, s.id);
    assert.equal(old.tempoPoints, undefined, s.id);
  }
});
