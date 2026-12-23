// The pieces of a blind listening review: songs rendered with the built command line, measured,
// and written as pairs for someone to listen to without knowing which is which.
//
// A review folder holds, once made:
//   blind/     what the listener opens: pair-01-A.wav, pair-01-B.wav... and QUESTIONS.md, one
//              question per pair. Nothing in it says what was changed.
//   key/       KEY.json: which file is which, and the gain each was given. Opened after the verdict.
//   raw/       the renders as they came out, unmatched.
//   projects/  the song file each was rendered from.
//
// The two of a pair are matched by one constant gain each: down to the quieter one's integrated
// loudness, then both down together if a true peak would pass CEILING_DBTP. Nothing is compressed
// or limited, so the balance and the transients are the render's own. The shorter of a pair ends in
// silence, so both are the same length. The renders come from
// `npm run build:runtime` and `npm run build:cli`: build both after changing src/.
//
// Used by kit-compare.mjs and blind-pairs.mjs. Matching loudness says nothing about which sounds
// better: only a listener can.
import { execFile, execFileSync } from 'node:child_process';
import { randomInt } from 'node:crypto';
import fs from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readWav } from './hit-check.mjs';

const { measureAudio } = await import('../../tools/cli/src/hearingCommands.ts');
const { barToSeconds } = await import('../../src/audio/tempoMap.ts');
const { withRenderer } = await import('../../tools/cli/src/browserRender.ts');

export { readWav };

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const CLI = join(ROOT, 'tools', 'cli', 'dist', 'fledgetone.mjs');
/** The most a matched file may peak at (dBTP), and how close a pair's loudness must be (LU). */
export const CEILING_DBTP = -1;
export const MATCHED_WITHIN = 0.5;
/** The command line with `args`: what it printed, or an error with what it said. */
export const cli = (args) =>
  new Promise((done, fail) => {
    execFile(process.execPath, [CLI, ...args], { maxBuffer: 1 << 26 }, (err, stdout, stderr) => (err ? fail(new Error(`fledgetone ${args.slice(0, 2).join(' ')}: ${(stderr || stdout || err.message).trim()}`)) : done(stdout)));
  });

/** Loudness, true peak, crest and balance of a WAV read by readWav (as `fledgetone measure`). */
export const measure = ({ channels, sampleRate }) => measureAudio(channels, sampleRate);

/** A render's measurements, refused when it is silent or too quiet or short for a loudness. */
export function heard(wav, name) {
  const m = measure(wav);
  if (m.silent) throw new Error(`${name} is silent: check the bars, the track and its recordings`);
  if (!Number.isFinite(m.lufs)) throw new Error(`${name} has no loudness reading (${m.note ?? 'too quiet or too short'})`);
  return m;
}

/** A WAV with its measurements beside its audio (whose `channels` stay the sound's, not the count measured). */
export const withLevels = (wav, more) => ({ ...heard(wav, more.path), ...more, channels: wav.channels, sampleRate: wav.sampleRate });

/** A range as --bars takes it ("16-18", 18 included) as [16, 19]. */
export function barsOf(text) {
  const m = /^(\d+)-(\d+)$/.exec(text ?? '');
  if (!m || +m[1] < 1 || +m[2] < +m[1]) throw new Error(`bars ${text}: give the first and last bar, like 16-18`);
  return [+m[1], +m[2] + 1];
}

/**
 * Render song files, each { project, bars, out, leadIn? }: 44.1 kHz, 24-bit, what `fledgetone render
 * <project> --bars <bars> --rate 44100 --bits 24 -o <out>` writes, byte for byte. It uses that
 * command's own session (tools/cli/src/browserRender.ts) for all the songs, one after another,
 * where the command starts a browser for each. (One session at a time in a process: each moves the
 * process's temp folder into its own, so two at once delete each other's files. Two runs of a
 * script side by side are fine.) Resolves with each WAV and its measurements, in order, and the
 * browser's name. With `leadIn` (a bar before them) the render starts there and what comes back is
 * cut to the bars, for a stretch in its place in the song: a render that starts at bar 9 leaves out
 * a note held since bar 1, and the rooms start empty. The file keeps the lead-in. A silent render, or one whose recordings won't load, is an error.
 */
export async function renderAll(jobs) {
  return withRenderer({}, async (session) => {
    const results = [];
    for (const { project, bars, out, leadIn } of jobs) {
      const [fromBar, toBar] = barsOf(bars);
      const song = JSON.parse(fs.readFileSync(project, 'utf8'));
      const said = await session.call('renderSong', song, { fromBar: leadIn ?? fromBar, toBar, sampleRate: 44100, bitDepth: 24, format: 'wav' });
      fs.writeFileSync(out, await session.take(said.files[0].id, said.files[0].bytes), { flag: 'wx' });
      results.push(withLevels(cutLead(readWav(out), song, leadIn ?? fromBar, fromBar), { path: out, notes: said.notes }));
    }
    return { results, browser: session.browserName };
  });
}

/** A render of `song` that starts at bar `from`, cut to start at bar `at`. */
export function cutLead({ channels, sampleRate }, song, from, at) {
  const tempo = { bpm: song.bpm, points: song.tempoPoints ?? [] };
  const start = Math.round((barToSeconds(at, tempo) - barToSeconds(from, tempo)) * sampleRate);
  if (!(start >= 0)) throw new Error(`the lead-in (bar ${from}) starts after bar ${at}`);
  return { channels: channels.map((c) => c.subarray(start)), sampleRate };
}

/** What a review was made from: the commit, any uncommitted changes to tracked files, the command line's version. */
export async function madeFrom() {
  const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  return { commit: git('rev-parse', 'HEAD'), uncommitted: git('status', '--porcelain', '--untracked-files=no').split('\n').filter(Boolean), version: (await cli(['--version'])).trim() };
}

/** A new folder for a review: refused when it holds anything already. */
export function newFolder(out) {
  if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Error(`${out} isn't empty: give a new folder`);
  const dir = { projects: join(out, 'projects'), raw: join(out, 'raw') };
  for (const d of Object.values(dir)) fs.mkdirSync(d, { recursive: true });
  return dir;
}

/** The gains (dB) that bring two sounds to the quieter one's loudness, both under the ceiling. */
export function matchGains(a, b, ceiling = CEILING_DBTP) {
  for (const s of [a, b]) if (!Number.isFinite(s.lufs)) throw new Error('a sound with no loudness reading can’t be matched');
  const target = Math.min(a.lufs, b.lufs);
  const over = Math.max(0, a.truePeakDbtp + target - a.lufs - ceiling, b.truePeakDbtp + target - b.lufs - ceiling);
  return { a: target - a.lufs - over, b: target - b.lufs - over };
}

const gained = (channels, db) => {
  const g = 10 ** (db / 20);
  return channels.map((c) => c.map((v) => v * g));
};

/** Channels with silence added at the end, up to `frames`. */
const padded = (channels, frames) =>
  channels.map((c) => {
    const out = new Float32Array(frames);
    out.set(c);
    return out;
  });

/**
 * Write the blind pairs of a review into `dir` (blind/ and key/KEY.json) and return the key.
 * A pair is { id, question, a, b }, each side { channels, sampleRate, label, ...anything to keep in
 * the key }. `coin` picks which side is A (0 or 1).
 */
export function writeBlind(dir, pairs, coin = () => randomInt(2)) {
  const [blind, keyDir] = ['blind', 'key'].map((d) => join(dir, d));
  for (const d of [blind, keyDir]) fs.mkdirSync(d, { recursive: true });
  const key = { matchedWithin: MATCHED_WITHIN, ceilingDbtp: CEILING_DBTP, pairs: [] };
  const name = (id, side) => `pair-${String(id).padStart(2, '0')}-${side}.wav`;
  for (const { id, question, a, b } of pairs) {
    const gains = matchGains(measure(a), measure(b));
    const sides = [[a, gains.a], [b, gains.b]];
    if (coin()) sides.reverse();
    const entry = { id, question };
    const after = [];
    // A render ends when its sound does, so the longer file could give away which side it is
    const frames = Math.max(a.channels[0].length, b.channels[0].length);
    for (const [i, [{ channels, sampleRate, ...about }, gainDb]] of sides.entries()) {
      const side = 'AB'[i];
      const file = join(blind, name(id, side));
      fs.writeFileSync(file, wavBytes(padded(gained(channels, gainDb), frames), sampleRate));
      const m = measure(readWav(file));
      after.push(m.lufs);
      entry[side] = { ...about, gainDb, matchedLufs: m.lufs, matchedTruePeakDbtp: m.truePeakDbtp };
    }
    if (!(Math.abs(after[0] - after[1]) <= MATCHED_WITHIN)) throw new Error(`pair ${id} measures ${after.map((v) => v.toFixed(2)).join(' and ')} LUFS: not matched`);
    key.pairs.push(entry);
  }
  const lines = ['# Listen, then answer', '', 'Each pair is the same music at the same loudness. For each: A, B or a tie, how sure you are, when you heard it (timestamps), and anything that got worse.', '', ...pairs.map((p) => `- **Pair ${String(p.id).padStart(2, '0')}**: ${p.question}`), ''];
  fs.writeFileSync(join(blind, 'QUESTIONS.md'), lines.join('\n'));
  fs.writeFileSync(join(keyDir, 'KEY.json'), `${JSON.stringify(key, null, 2)}\n`);
  return key;
}

/** A 24-bit WAV's bytes (the app's encodeChannels gives a Blob, whose bytes Node only reads asynchronously). */
function wavBytes(channels, sampleRate) {
  const frames = channels[0].length;
  const block = channels.length * 3;
  const b = Buffer.alloc(44 + frames * block);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + frames * block, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(channels.length, 22);
  b.writeUInt32LE(sampleRate, 24);
  b.writeUInt32LE(sampleRate * block, 28);
  b.writeUInt16LE(block, 32);
  b.writeUInt16LE(24, 34);
  b.write('data', 36);
  b.writeUInt32LE(frames * block, 40);
  for (let i = 0, at = 44; i < frames; i++) for (const c of channels) at = b.writeIntLE(Math.max(-8388608, Math.min(8388607, Math.round(c[i] * 8388608))), at, 3);
  return b;
}

/** Rows as CSV text. */
export const csv = (rows) => rows.map((r) => r.map((v) => (/[",\n]/.test(String(v ?? '')) ? `"${String(v).replaceAll('"', '""')}"` : String(v ?? ''))).join(',')).join('\n') + '\n';
/** A number to `n` places, for a table. */
export const to = (v, n = 1) => (Number.isFinite(v) ? Number(v.toFixed(n)) : null);
