// The same drum part on several kits: rendered, measured, and paired up blind to listen to.
//
//   npm run build:runtime && npm run build:cli       (after any change to src/)
//   node scripts/audio-check/kit-compare.mjs song.fledgetone.json --track <id> --bars 16-18
//        --kits breakbeatKit,studioKit,sessionKit,brushKit --out <new folder> [--mix]
//   node scripts/audio-check/kit-compare.mjs --groove ghosts|hats|backbeat --kits ... --out <new folder>
//
// Each kit gets a copy of the song in which only that track's instrumentKey is changed
// (projects/); the song given is never written to. Per kit it renders the track on its own
// (soloed, through its own effects and the master) and each drum row on its own the same way.
// levels.csv holds the loudness, true peak and crest of each. The first kit is the one the others
// are paired with: one blind pair each (see review.mjs for the folder it makes). --mix adds the
// whole song, with the track's fader moved so the kit plays as loud on its own as the first one
// does (levels.csv says how far): kits differ by 10 LU and more on the same part, and at one fader
// setting a comparison in the mix would be of loudness alone.
//
// It stops, saying why, when a render is silent, when a recorded kit has no recording of a row the
// part uses (the app plays a synthesized hit there without a word), when a recording can't be
// loaded (the renderer's own error) and when a hit written in the part isn't heard in its row's
// render. C1, D1 and F#1 (kick, snare, closed hat) must all be in the bars: a comparison without
// one says nothing about it.
//
// It measures and matches; which kit is better is for a listener to say. A difference in level is
// this pattern's own, not a reason to change a kit's gain in the catalog.
import fs from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { barsOf, cli, csv, madeFrom, newFolder, renderAll, to, writeBlind } from './review.mjs';
import { GROOVES } from './kit-grooves.mjs';

const { INSTRUMENTS } = await import('../../src/audio/instrumentCatalog.ts');
const { barToSeconds } = await import('../../src/audio/tempoMap.ts');
const { drumHits } = await import('../../src/audio/drumHits.ts');

/** The rows every comparison must hear: kick, snare, closed hat. */
export const NEEDED = ['C1', 'D1', 'F#1'];
/** A hit is looked for from just before its written place to this long after (swing, the Human insert and an attack's rise move it later), in seconds. */
const HIT_WINDOW = [-0.005, 0.09];
/** How far under the render's peak a hit may be and still count (dB): a ghost note is some 35 dB under a hard hit. */
const HIT_FLOOR_DB = 50;
/** The faders' range in the app (dB). */
const FADER = [-60, 6];

const trackOf = (song, id) => {
  const t = song.tracks.find((x) => x.id === id);
  if (!t) throw new Error(`no track "${id}": the song has ${song.tracks.map((x) => `${x.id} (${x.name})`).join(', ')}`);
  return t;
};
const withTrack = (song, id, patch) => {
  trackOf(song, id);
  return { ...song, tracks: song.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)) };
};

/** A copy of `song` with track `id` on `kit`, everything else as it was. */
export function withKit(song, id, kit) {
  const def = Object.hasOwn(INSTRUMENTS, kit) ? INSTRUMENTS[kit] : undefined;
  if (!def) throw new Error(`${kit} isn't an instrument (fledgetone list instruments lists them)`);
  if (def.kind !== 'drums') throw new Error(`${kit} (${def.name}) isn't a drum kit`);
  return withTrack(structuredClone(song), id, { instrumentKey: kit });
}

/** Track `id` alone in the song. */
export const soloed = (song, id) => ({ ...withTrack(song, id, { isMuted: false }), tracks: song.tracks.map((t) => ({ ...t, isSoloed: t.id === id, ...(t.id === id ? { isMuted: false } : {}) })) });

/** A copy of `song` whose track `id` plays only its notes on `row`. */
export const rowAlone = (song, id, row) => ({ ...song, clips: song.clips.map((c) => (c.trackId === id ? { ...c, notes: c.notes.filter((n) => n.note === row) } : c)) });

/** The rows of `rows` a recorded kit has no recording of (none for a synthesized kit). */
export function rowsNotRecorded(kit, rows) {
  const samples = INSTRUMENTS[kit].samples?.samples;
  return samples ? rows.filter((row) => !Object.keys(samples).some((name) => name.startsWith(`${row}|`))) : [];
}

/** The hits track `id` plays in bars [from, to), by row: seconds from the start of bar `from`. A closed hat with an open hat gives way to it, as the kits play them. */
export function hitsIn(song, id, from, to) {
  const at = new Map();
  for (const c of song.clips) {
    if (c.trackId !== id) continue;
    for (const n of c.notes) {
      const bar = c.startBar + n.startOffset;
      if (n.startOffset < c.lengthBars && bar >= from - 1e-6 && bar < to - 1e-6) at.set(bar, [...(at.get(bar) ?? []), { velocity: 1, ...n }]);
    }
  }
  const tempo = { bpm: song.bpm, points: song.tempoPoints ?? [] };
  const rows = {};
  for (const [bar, notes] of [...at].sort(([a], [b]) => a - b))
    for (const { index } of drumHits(notes, () => 0, false, false)) (rows[notes[index].note] ??= []).push(barToSeconds(bar, tempo) - barToSeconds(from, tempo));
  return rows;
}

/** Which of the hits written at `times` (seconds) have no sound at their place in a render. */
export function missingHits(channels, sampleRate, times) {
  const peakIn = (from, upTo) => {
    let peak = 0;
    for (const c of channels) for (let i = Math.max(0, Math.round(from * sampleRate)); i < Math.min(c.length, Math.round(upTo * sampleRate)); i++) peak = Math.max(peak, Math.abs(c[i]));
    return peak;
  };
  const floor = Math.max(1e-5, peakIn(0, Infinity) * 10 ** (-HIT_FLOOR_DB / 20));
  return times.filter((t) => peakIn(t + HIT_WINDOW[0], t + HIT_WINDOW[1]) < floor);
}

const write = (path, song) => {
  fs.writeFileSync(path, JSON.stringify(song, null, 1));
  return path;
};

/** Compare `kits` on track `id` of `song` over `bars` ("16-18"), into the new folder `out`. */
export async function compareKits({ song, id, bars, kits, out, mix = false, command = '' }) {
  const [fromBar, toBar] = barsOf(bars);
  if (kits.length < 2) throw new Error('--kits needs two kits or more');
  const hits = hitsIn(song, id, fromBar, toBar);
  const rows = Object.keys(hits);
  const absent = NEEDED.filter((r) => !hits[r]);
  if (absent.length) throw new Error(`bars ${bars} have no ${absent.join(', ')}: choose bars that play the kick, snare and closed hat`);
  // Everything that can be refused without a render, before the first one
  const songs = kits.map((kit) => {
    const swapped = withKit(song, id, kit);
    const standIns = rowsNotRecorded(kit, rows);
    if (standIns.length) throw new Error(`${kit} has no recording of ${standIns.join(', ')}: the app would play a synthesized hit there`);
    return swapped;
  });
  const dir = newFolder(out);
  const job = (name, made) => ({ project: write(join(dir.projects, `${name}.fledgetone.json`), made), bars, out: join(dir.raw, `${name}.wav`) });

  // Each kit's groove and rows, alone
  const jobs = kits.flatMap((kit, k) => [null, ...rows].map((row) => ({ kit, k, row, name: row ? `${kit}-${row.replace('#', 's')}` : `${kit}-solo` })));
  for (const [k, kit] of kits.entries()) write(join(dir.projects, `${kit}.fledgetone.json`), songs[k]);
  const { results: solos, browser } = await renderAll(jobs.map(({ k, row, name }) => job(name, soloed(row ? rowAlone(songs[k], id, row) : songs[k], id))));
  for (const [i, { row, name }] of jobs.entries()) {
    const missing = row ? missingHits(solos[i].channels, solos[i].sampleRate, hits[row]) : [];
    if (missing.length) throw new Error(`${name}: ${missing.length} of ${hits[row].length} hits not heard, at ${missing.map((t) => `${t.toFixed(2)} s`).join(', ')}`);
  }
  const groove = kits.map((_, k) => solos[jobs.findIndex((j) => j.k === k && !j.row)]);
  const table = [['kit', 'heard', 'hits', 'lufs', 'true peak dbtp', 'crest db', 'fader moved db', 'lu against first kit', 'notes']];
  const line = (kit, what, n, r, fader, against) => table.push([kit, what, n, to(r.lufs), to(r.truePeakDbtp), to(r.crestDb), to(fader), against && to(r.lufs - against.lufs), r.notes.join(' ')]);
  for (const [i, j] of jobs.entries()) line(j.kit, j.row ?? 'groove', j.row ? hits[j.row].length : Object.values(hits).flat().length, solos[i], 0, solos[jobs.findIndex((x) => x.k === 0 && x.row === j.row)]);

  const side = (kit, r) => ({ channels: r.channels, sampleRate: r.sampleRate, label: kit, raw: basename(r.path), rawLufs: r.lufs, rawTruePeakDbtp: r.truePeakDbtp });
  const pairs = [];
  const pair = (question, a, b) => pairs.push({ id: pairs.length + 1, question, a, b });
  for (let k = 1; k < kits.length; k++) pair('On its own: which kit suits this groove, and does either repeat like a machine?', side(kits[0], groove[0]), side(kits[k], groove[k]));

  if (mix) {
    const fader = trackOf(song, id).volume;
    const volumes = kits.map((kit, k) => {
      const volume = fader + groove[0].lufs - groove[k].lufs;
      if (volume > FADER[1] || volume < FADER[0]) throw new Error(`${kit} would need its fader at ${volume.toFixed(1)} dB to match ${kits[0]}: past the fader's range`);
      return volume;
    });
    const { results: mixes } = await renderAll(kits.map((kit, k) => job(`${kit}-mix`, withTrack(songs[k], id, { volume: volumes[k] }))));
    for (const [k, kit] of kits.entries()) line(kit, 'mix', Object.values(hits).flat().length, mixes[k], volumes[k] - fader, mixes[0]);
    for (let k = 1; k < kits.length; k++) pair('In the mix: does the snare sit behind the lead while the hats stay audible and the kick keeps its weight?', side(kits[0], mixes[0]), side(kits[k], mixes[k]));
  }

  writeBlind(out, pairs);
  fs.writeFileSync(join(out, 'levels.csv'), csv(table));
  const about = { command, ...(await madeFrom()), browser, song: song.name, track: id, bars, kits, hits: Object.fromEntries(rows.map((r) => [r, hits[r].length])) };
  fs.writeFileSync(join(out, 'about.json'), `${JSON.stringify(about, null, 2)}\n`);
  return table;
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const valued = new Set(['--track', '--bars', '--kits', '--out', '--groove']);
  const file = args.find((a, i) => !a.startsWith('--') && !valued.has(args[i - 1]));
  const groove = opt('groove');
  if (!opt('kits') || !opt('out') || !(groove ? Object.hasOwn(GROOVES, groove) : file && opt('track') && opt('bars'))) {
    console.error(`usage: node scripts/audio-check/kit-compare.mjs <song.fledgetone.json> --track <id> --bars 16-18 --kits a,b[,c] --out <new folder> [--mix]\n       node scripts/audio-check/kit-compare.mjs --groove ${Object.keys(GROOVES).join('|')} --kits a,b[,c] --out <new folder>`);
    process.exit(2);
  }
  const song = groove ? GROOVES[groove]() : JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!groove) await cli(['check', file]); // (exit 1: the app would change something as it opens it)
  const table = await compareKits({ song, id: opt('track') ?? song.tracks[0].id, bars: opt('bars') ?? '1-4', kits: opt('kits').split(','), out: resolve(opt('out')), mix: args.includes('--mix'), command: `node scripts/audio-check/kit-compare.mjs ${args.join(' ')}` });
  console.log(csv(table));
  console.log(`Blind pairs in ${join(resolve(opt('out')), 'blind')}. Awaiting a listener: the numbers don't say which is better.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main().catch((e) => {
    console.error(`kit-compare: ${e.message}`);
    process.exit(1);
  });
