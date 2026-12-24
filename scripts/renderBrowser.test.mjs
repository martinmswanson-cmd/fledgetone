// Rendering and listening in a headless browser (tools/cli/src/browserRender.ts running the app's
// own renderer, dist-runtime/fledgetone-render.js): a small song of built-in synths (nothing to
// download; the browser is kept offline) rendered to WAV, at its length, rate and loudness, the same
// bytes every time; a listen's report; and a before-and-after with a suggestion that changes only
// the bars it touches, through the agent helper's tools. Skipped, saying why, without a browser,
// without the built renderer (npm run build:runtime) or without tools/cli's dependencies.
// Run with `npm test`.
import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CLI = join(ROOT, 'tools/cli');
const SDK = join(CLI, 'node_modules/@modelcontextprotocol/sdk');
const SONG = join(ROOT, 'scripts/fixtures/render-song.fledgetone.json');
// The same song with a built-in plugin (Airwindows ADClip7) on its drums
const PLUGIN_SONG = join(ROOT, 'scripts/fixtures/render-plugin-song.fledgetone.json');

const work = mkdtempSync(join(tmpdir(), 'fledgetone-render-'));
// Downloads (none here: offline) and nothing else kept in a folder of the test's own
const env = { ...process.env, FLEDGETONE_CACHE: join(work, 'cache') };
test.after(() => rmSync(work, { recursive: true, force: true }));

async function why() {
  if (!existsSync(join(SDK, 'package.json'))) return 'tools/cli dependencies are not installed (run npm install in tools/cli)';
  if (!existsSync(join(ROOT, 'dist-runtime/fledgetone-render.js'))) return 'the renderer is not built (npm run build:runtime)';
  const { canRender } = await import('../tools/cli/src/browserRender.ts');
  const no = await canRender();
  return no ? `no browser to render with: ${no}` : false;
}
const skip = await why();
if (skip) console.log(`# renderBrowser: skipped: ${skip}`);

function cli(...args) {
  return new Promise((resolve) => {
    execFile(process.execPath, ['--import', pathToFileURL(join(CLI, 'src/tsHook.mjs')).href, join(CLI, 'src/fledgetone.ts'), ...args], { cwd: work, env, timeout: 240_000, maxBuffer: 16 << 20 }, (err, stdout, stderr) =>
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr })
    );
  });
}

/** A WAV file's format and length. */
function wavInfo(path) {
  const b = readFileSync(path);
  assert.equal(b.toString('latin1', 0, 4), 'RIFF');
  assert.equal(b.toString('latin1', 8, 12), 'WAVE');
  let at = 12;
  let fmt;
  let frames = 0;
  while (at + 8 <= b.length) {
    const id = b.toString('latin1', at, at + 4);
    const size = b.readUInt32LE(at + 4);
    if (id === 'fmt ') fmt = { format: b.readUInt16LE(at + 8), channels: b.readUInt16LE(at + 10), rate: b.readUInt32LE(at + 12), bits: b.readUInt16LE(at + 22) };
    if (id === 'data') frames = size / (fmt.channels * (fmt.bits / 8));
    at += 8 + size + (size % 2);
  }
  return { ...fmt, seconds: frames / fmt.rate };
}

test('render: the song as Export makes it, at its rate and length, the same bytes every time', { skip, timeout: 300_000 }, async () => {
  const r = await cli('render', SONG, '-o', 'song.wav', '--offline', '--json');
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.written, ['song.wav']);
  assert.deepEqual(out.mix.range, { fromBar: 1, toBar: 9 });
  const info = wavInfo(join(work, 'song.wav'));
  assert.deepEqual({ format: info.format, channels: info.channels, rate: info.rate, bits: info.bits }, { format: 1, channels: 2, rate: 44100, bits: 24 });
  // 8 bars at 120 BPM are 16 seconds, then the tails ring out (at most a few seconds more)
  assert.ok(info.seconds >= 16 && info.seconds < 24, `${info.seconds} s`);
  assert.ok(Math.abs(info.seconds - out.mix.seconds) < 0.01);
  const m = JSON.parse((await cli('measure', 'song.wav', '--json')).stdout);
  assert.ok(m.lufs > -24 && m.lufs < -12, `${m.lufs} LUFS`);
  assert.ok(Math.abs(m.lufs - out.mix.lufs) < 0.3, `the report (${out.mix.lufs}) says what the file measures (${m.lufs})`);
  assert.ok(m.truePeakDbtp <= -0.8, `true peak ${m.truePeakDbtp}`);
  // Again: the same file, byte for byte
  const again = await cli('render', SONG, '-o', 'again.wav', '--offline');
  assert.equal(again.code, 0, again.stderr);
  assert.ok(readFileSync(join(work, 'song.wav')).equals(readFileSync(join(work, 'again.wav'))), 'two renders of a song are the same file');
  // Never over a file unasked
  const over = await cli('render', SONG, '-o', 'song.wav', '--offline');
  assert.equal(over.code, 2);
  assert.match(over.stderr, /already exists/);
  // Other rates and depths, and a range
  const short = await cli('render', SONG, '-o', 'short.wav', '--offline', '--bars', '1-2', '--rate', '48000', '--bits', '16');
  assert.equal(short.code, 0, short.stderr);
  const s = wavInfo(join(work, 'short.wav'));
  assert.equal(s.rate, 48000);
  assert.equal(s.bits, 16);
  assert.ok(s.seconds >= 4 && s.seconds < 11, `${s.seconds} s`);
  for (const f of ['song.wav', 'again.wav', 'short.wav']) rmSync(join(work, f));
});

test('listen: the report an agent reads, bar by bar and track by track', { skip, timeout: 300_000 }, async () => {
  const r = await cli('listen', SONG, '--bars', '1-8', '--per-track', '--offline', '--json');
  assert.equal(r.code, 0, r.stderr);
  const rep = JSON.parse(r.stdout);
  assert.deepEqual(rep.range, { fromBar: 1, toBar: 9 });
  assert.equal(rep.renderMode, 'playback');
  assert.ok(Math.abs(rep.seconds - 16) < 0.01, `${rep.seconds} s`);
  for (const k of ['lufs', 'shortTermMaxLufs', 'truePeakDbtp', 'crestDb']) assert.equal(typeof rep.mix[k], 'number', k);
  assert.ok(rep.mix.regions.length >= 5);
  assert.equal(typeof rep.mix.master.limiterMaxGrDb, 'number');
  assert.deepEqual(rep.bars.map((b) => b.bar), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.ok(rep.bars.every((b) => typeof b.lufs === 'number'));
  assert.deepEqual(rep.tracks.map((t) => t.name).sort(), ['Bass', 'Drums', 'Keys']);
  assert.ok(rep.tracks.every((t) => typeof t.lufs === 'number' && t.lufs < rep.mix.lufs + 1));
  assert.ok(Array.isArray(rep.findings) && Array.isArray(rep.checks));
  // In plain words without --json
  const text = await cli('listen', SONG, '--bars', '1-2', '--offline');
  assert.equal(text.code, 0, text.stderr);
  assert.match(text.stdout, /^Bars 1 to 2, the song as it is: 0:04\.0\n  Loudness -\d+\.\d LUFS/);
});

/** Asserts every number anywhere in `x` is finite, naming the path of the first that is not (as hearingReport.test.mjs does). */
const finite = (x, path = 'report') => {
  if (typeof x === 'number') assert.ok(Number.isFinite(x), `${path} is ${x}`);
  else if (x && typeof x === 'object') for (const k of Object.keys(x)) finite(x[k], `${path}.${k}`);
};
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
/** Run `job` with a renderer page of its own (offline), as the command line does. */
const withPage = async (job, opts = {}) => {
  const { withRenderer } = await import('../tools/cli/src/browserRender.ts');
  return withRenderer({ offline: true, ...opts }, job);
};

test('listen hears the sound when asked: a sound report and pictures kept as PNGs; without the options, the report as it was', { skip, timeout: 300_000 }, async (t) => {
  const song = readFileSync(SONG, 'utf8');
  await withPage(async (session) => {
    let started = Date.now();
    const plain = await session.call('listen', song, { fromBar: 1, toBar: 9 });
    const plainMs = Date.now() - started;
    assert.ok(!('sound' in plain) && !('pictures' in plain) && !('against' in plain), Object.keys(plain).join(', '));
    started = Date.now();
    const rep = await session.call('listen', song, { fromBar: 1, toBar: 9, sound: true, pictures: true });
    const heardMs = Date.now() - started;
    t.diagnostic(`listen of bars 1 to 8: ${plainMs} ms plain, ${heardMs} ms with { sound: true, pictures: true }`);
    // The rest of the report is what it was
    assert.deepEqual({ ...rep, sound: undefined, pictures: undefined }, { ...plain, sound: undefined, pictures: undefined });
    // (imported here: a top-level await between the tests would let the folder's clean-up run early)
    const { HEARING_VERSIONS } = await import('../src/audio/hearing/types.ts');
    assert.deepEqual(rep.sound.versions, HEARING_VERSIONS);
    assert.equal(rep.sound.along.mid.length, Math.ceil(rep.seconds));
    assert.equal(rep.pictures[0].name, 'spectrogram');
    for (const f of rep.sound.faults) assert.ok(f.at && f.at.bar >= 1 && f.at.bar < 9, JSON.stringify(f));
    finite(rep.sound, 'sound');
    const png = await session.take(rep.pictures[0].id, rep.pictures[0].bytes);
    assert.equal(png.length, rep.pictures[0].bytes);
    assert.ok(png.subarray(0, 8).equals(PNG_SIGNATURE), 'a PNG file');
    // The sound alone: no pictures
    const sound = await session.call('listen', song, { fromBar: 1, toBar: 3, sound: true });
    assert.equal(typeof sound.sound, 'object');
    assert.ok(!('pictures' in sound));
    // The song's key is known, so its words do not guess one (the estimate stays in the report)
    assert.equal(typeof sound.sound.settings.knownKey, 'string');
    assert.ok(!sound.sound.words.some((w) => w.startsWith('Sounds in')));
    // Against another sound report: read as the song against it
    const against = await session.call('listen', song, { fromBar: 5, toBar: 7, sound: true, against: { sound: sound.sound, label: 'bars 1 to 2' } });
    assert.match(against.against.notes[0], /the song against bars 1 to 2/);
    finite(against.against, 'against');
    finite(against.sound, 'sound');
  });
});

test('listen track by track hears each stem: a small hearing, its pictures named for the track', { skip, timeout: 300_000 }, async () => {
  const song = readFileSync(SONG, 'utf8');
  await withPage(async (session) => {
    const rep = await session.call('listen', song, { fromBar: 1, toBar: 3, perTrack: true, sound: true, pictures: true });
    assert.equal(rep.tracks.length, 3);
    for (const track of rep.tracks) {
      assert.equal(typeof track.sound, 'object', track.name);
      finite(track.sound, `${track.name}.sound`);
      // (named for the track's id, which begins "track-" already; a small hearing has no per-second grids)
      assert.match(track.id, /^track-/);
      assert.deepEqual(track.pictures.map((p) => p.name), [`${track.id}-spectrogram`, `${track.id}-spectrum`]);
      assert.equal('along' in track.sound, false, `${track.name} has no grids`);
    }
    assert.equal(rep.sound.along.mid.length, Math.ceil(rep.seconds), 'the mix keeps its grids, for the pictures and a saved hearing');
    assert.ok(!rep.pictures.some((p) => p.name.startsWith('track-')), 'the mix keeps its own pictures');
  });
});

test('compare hears both versions: the sound difference, the after version pictured, and a difference picture', { skip, timeout: 300_000 }, async () => {
  const song = readFileSync(SONG, 'utf8');
  const ops = [{ op: 'set_track', trackId: 'track-fixture-1p', volumeDb: 6 }];
  await withPage(async (session) => {
    const plain = await session.call('compare', song, { fromBar: 1, toBar: 3, ops });
    assert.ok(!('sound' in plain.difference) && !('pictures' in plain.difference) && !('sound' in plain.before) && !('sound' in plain.after));
    const ab = await session.call('compare', song, { fromBar: 1, toBar: 3, ops, sound: true, pictures: true });
    assert.ok(ab.difference.sound.levelDb > 0, `level ${ab.difference.sound.levelDb} dB`);
    assert.match(ab.difference.sound.notes[0], /after against before/);
    finite(ab.difference.sound, 'difference.sound');
    assert.ok(!('pictures' in ab.before), 'the before version is not pictured');
    assert.ok(ab.after.pictures.length > 0 && ab.after.pictures.every((p) => p.name.startsWith('after-')), ab.after.pictures.map((p) => p.name).join(', '));
    const picture = ab.difference.pictures.find((p) => p.name === 'difference');
    assert.ok(picture, 'a difference picture');
    assert.equal(picture.kind, 'difference');
    const png = await session.take(picture.id, picture.bytes);
    assert.ok(png.subarray(0, 8).equals(PNG_SIGNATURE));
    // The summary ends with the sound's differences in words: at most five, in the comparison's order, each region
    // given once (one the balance above already gives is not said again from the sound report)
    const all = ab.difference.sound.differences.map((d) => d.words);
    const said = ab.difference.summary.filter((line) => all.includes(line));
    assert.ok(said.length > 0 && said.length <= 5, ab.difference.summary.join('\n'));
    assert.deepEqual(said, all.filter((w) => said.includes(w)));
    assert.deepEqual(ab.difference.summary.slice(-said.length), said);
    for (const r of ab.difference.mix.regions) assert.ok(ab.difference.summary.filter((line) => line.toLowerCase().startsWith(`${r.name.toLowerCase()}:`)).length <= 1, `${r.name} is given once`);
    assert.ok(Array.isArray(ab.difference.sound.faults));
  });
});

/** Every `beat` anywhere in `x`, and every beat a picture's name gives. */
const beatsIn = (x, out = []) => {
  if (Array.isArray(x)) x.forEach((v) => beatsIn(v, out));
  else if (x && typeof x === 'object') for (const [k, v] of Object.entries(x)) k === 'beat' && typeof v === 'number' ? out.push(v) : beatsIn(v, out);
  else if (typeof x === 'string') for (const m of x.matchAll(/beat-(\d+)/g)) out.push(Number(m[1]));
  return out;
};

test("listen names its places by the agent's bars and quarter beats, in 3/4 too (with the ruler's measure in words), and from part-way through a bar", { skip, timeout: 300_000 }, async () => {
  const song = JSON.parse(readFileSync(SONG, 'utf8'));
  const waltz = JSON.stringify({ ...song, meter: { num: 3, den: 4 } });
  await withPage(async (session) => {
    // 2.5 s from bar 1 at 120 BPM is bar 2.25: bar 2, beat 2, and on the 3/4 ruler measure 2 (from bar 1.75), beat 3
    const rep = await session.call('listen', waltz, { fromBar: 1, toBar: 5, sound: true, pictures: true, closeUps: [2.5] });
    const closeUp = rep.pictures.find((p) => p.kind === 'closeup');
    assert.equal(closeUp?.name, 'closeup-bar-2-beat-2', rep.pictures.map((p) => p.name).join(', '));
    assert.match(closeUp.shows, /bar 2, beat 2 \(measure 2, beat 3 on the ruler\)/);
    const beats = beatsIn([rep.sound, rep.pictures]);
    assert.ok(beats.every((b) => b >= 1 && b <= 4), `beats ${beats.join(', ')}`);
    // From bar 1.5 (4/4): a moment just after it is bar 1, beat 3, with no ruler
    const part = await session.call('listen', JSON.stringify(song), { fromBar: 1.5, toBar: 3, pictures: true, closeUps: [0.1] });
    const near = part.pictures.find((p) => p.kind === 'closeup');
    assert.equal(near?.name, 'closeup-bar-1-beat-3', part.pictures.map((p) => p.name).join(', '));
    assert.doesNotMatch(near.shows, /on the ruler/);
    assert.ok(beatsIn([part.sound, part.pictures]).every((b) => b >= 1 && b <= 4));
  });
});

/** A 16-bit WAV of a sine at `hz` (0.5 of full scale), `seconds` long, on every channel. */
function sineWav(seconds, channels, rate, hz = 1000) {
  const frames = Math.round(seconds * rate);
  const b = Buffer.alloc(44 + frames * channels * 2);
  b.write('RIFF', 0, 'latin1');
  b.writeUInt32LE(36 + frames * channels * 2, 4);
  b.write('WAVEfmt ', 8, 'latin1');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(channels, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * channels * 2, 28);
  b.writeUInt16LE(channels * 2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'latin1');
  b.writeUInt32LE(frames * channels * 2, 40);
  for (let i = 0; i < frames; i++) {
    const v = Math.round(0.5 * 32767 * Math.sin((2 * Math.PI * hz * i) / rate));
    for (let c = 0; c < channels; c++) b.writeInt16LE(v, 44 + (i * channels + c) * 2);
  }
  return b;
}

test('hearAudio: an audio file measured and heard, a stretch of it, and files it cannot read or stretches outside it refused', { skip, timeout: 300_000 }, async () => {
  // Served to the page from a folder of the test's own (as the renderer's recordings are)
  const served = mkdtempSync(join(work, 'served-'));
  writeFileSync(join(served, 'sine.wav'), sineWav(2, 2, 48000));
  writeFileSync(join(served, 'mono.wav'), sineWav(2, 1, 48000));
  writeFileSync(join(served, 'cd.wav'), sineWav(2, 2, 44100));
  writeFileSync(join(served, 'notes.txt'), 'These are not sounds.\n');
  // A header saying 16 minutes, and a second of samples: refused by its length before it is decoded
  const long = sineWav(1, 2, 48000);
  long.writeUInt32LE(48000 * 4 * 960, 40);
  writeFileSync(join(served, 'long.wav'), long);
  const url = (name) => `/fledgetone-samples/${name}`;
  await withPage(
    async (session) => {
      const whole = await session.call('hearAudio', url('sine.wav'), { name: 'sine.wav', sound: true, pictures: true });
      assert.equal(whole.file, 'sine.wav');
      assert.equal(whole.seconds, 2);
      assert.deepEqual(whole.range, { fromSeconds: 0, toSeconds: 2 });
      assert.equal(whole.channels, 2);
      assert.equal(whole.silent, false);
      assert.ok(Math.abs(whole.sound.tone.centreHz - 1000) < 20, `centre ${whole.sound.tone.centreHz} Hz`);
      for (const k of ['lufs', 'truePeakDbtp', 'crestDb']) assert.equal(typeof whole[k], 'number', k);
      assert.equal(whole.note, undefined);
      assert.equal(whole.pictures[0].name, 'spectrogram');
      assert.ok((await session.take(whole.pictures[0].id, whole.pictures[0].bytes)).subarray(0, 8).equals(PNG_SIGNATURE));
      finite(whole.sound, 'sound');
      // Without the options: the loudness alone
      const measured = await session.call('hearAudio', url('sine.wav'), { name: 'sine.wav' });
      assert.ok(!('sound' in measured) && !('pictures' in measured));
      const part = await session.call('hearAudio', url('sine.wav'), { name: 'sine.wav', fromSeconds: 0.5, toSeconds: 1.5, sound: true, against: { sound: whole.sound, label: 'the whole file' } });
      assert.equal(part.seconds, 1);
      assert.deepEqual(part.range, { fromSeconds: 0.5, toSeconds: 1.5 });
      assert.match(part.against.notes[0], /sine\.wav against the whole file/);
      finite(part.against, 'against');
      const mono = await session.call('hearAudio', url('mono.wav'), { name: 'mono.wav', sound: true });
      assert.equal(mono.channels, 1);
      assert.equal(mono.sound.channels, 1);
      assert.equal(mono.sound.stereo, undefined);
      // A CD-rate file is heard at its own rate
      const cd = await session.call('hearAudio', url('cd.wav'), { name: 'cd.wav', sound: true });
      assert.equal(cd.sound.settings.sampleRate, 44100);
      assert.equal(cd.seconds, 2);
      await assert.rejects(session.call('hearAudio', url('notes.txt'), { name: 'notes.txt' }), /notes\.txt can't be read as audio\./);
      await assert.rejects(session.call('hearAudio', url('sine.wav'), { name: 'sine.wav', fromSeconds: 3 }), /that stretch is outside the file/);
      await assert.rejects(session.call('hearAudio', url('long.wav'), { name: 'long.wav' }), /At most 15 minutes at a time \(this is 16:00\); name a stretch\./);
    },
    { samples: served }
  );
});

test('before and after a suggestion, through the agent helper: only the bars it touches change; render_file writes inside --root', { skip, timeout: 300_000 }, async () => {
  const root = mkdtempSync(join(work, 'root-'));
  copyFileSync(SONG, join(root, 'song.fledgetone.json'));
  const { Client } = await import(pathToFileURL(join(SDK, 'dist/esm/client/index.js')).href);
  const { StdioClientTransport } = await import(pathToFileURL(join(SDK, 'dist/esm/client/stdio.js')).href);
  const transport = new StdioClientTransport({ command: process.execPath, args: ['--import', pathToFileURL(join(CLI, 'src/tsHook.mjs')).href, join(CLI, 'src/fledgetone.ts'), 'mcp', '--port', '0', '--root', root, '--offline'], cwd: ROOT, env, stderr: 'pipe' });
  const client = new Client({ name: 'test agent', version: '1' });
  await client.connect(transport);
  const call = async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    const text = r.content.map((c) => c.text).join('');
    assert.ok(!r.isError, `${name}: ${text}`);
    return JSON.parse(text);
  };
  try {
    const song = await call('get_song', { file: 'song.fledgetone.json' });
    const keys = song.clips.find((c) => c.name === 'Chords');
    // Two high notes in bar 5 of the keys
    const ops = [{ op: 'add_notes', clipId: keys.id, notes: [{ pitch: 'A5', start: 4, length: 0.5, velocity: 0.9 }, { pitch: 'E5', start: 4.5, length: 0.25, velocity: 0.9 }] }];
    await call('suggest', { title: 'A high answer', explanation: 'Two notes in bar 5.', ops, file: 'song.fledgetone.json', out: 'answer.suggestion.json' });
    const ab = await call('listen', { file: 'song.fledgetone.json', fromBar: 1, toBar: 9, suggestion: 'answer.suggestion.json' });
    assert.equal(ab.before.heard, 'the song as it is');
    assert.equal(ab.after.heard, 'the song with the suggestion');
    const bars = ab.difference.bars;
    assert.deepEqual(bars.map((b) => b.bar), [1, 2, 3, 4, 5, 6, 7, 8]);
    // (before it: the same, or different only by rounding far under anything heard)
    for (const b of bars.slice(0, 4)) assert.ok(!b.changed && (b.differenceDb === null || b.differenceDb < -120), `bar ${b.bar} is untouched: ${JSON.stringify(b)}`);
    assert.ok(bars[4].changed && bars[4].differenceDb > -60, `bar 5 changes: ${JSON.stringify(bars[4])}`);
    assert.equal(ab.difference.changedBars.fromBar, 5);
    assert.ok(ab.difference.changedBars.toBar <= 8, `the change dies away soon after: ${JSON.stringify(ab.difference.changedBars)}`);
    assert.match(ab.difference.summary[0], /^Bars? 5/);

    const done = await call('render_file', { file: 'song.fledgetone.json', out: 'bars-1-2.wav', fromBar: 1, toBar: 3, bitDepth: 16 });
    assert.equal(done.written, 'bars-1-2.wav');
    assert.equal(typeof done.lufs, 'number');
    const w = wavInfo(join(root, 'bars-1-2.wav'));
    assert.equal(w.bits, 16);
    assert.ok(Math.abs(w.seconds - done.seconds) < 0.01);
  } finally {
    await client.close();
  }
});

test('built-in plugins play from this copy (offline); plugins from other sites are refused in plain words', { skip, timeout: 300_000 }, async () => {
  const withPlugin = await cli('render', PLUGIN_SONG, '-o', 'plugin.wav', '--offline', '--bars', '1-2', '--json');
  assert.equal(withPlugin.code, 0, withPlugin.stderr);
  const plain = await cli('render', SONG, '-o', 'plain.wav', '--offline', '--bars', '1-2');
  assert.equal(plain.code, 0, plain.stderr);
  assert.ok(!readFileSync(join(work, 'plugin.wav')).equals(readFileSync(join(work, 'plain.wav'))), 'the plugin is heard');
  rmSync(join(work, 'plugin.wav'));
  rmSync(join(work, 'plain.wav'));
  // A plugin from another site: not run, and the render says why and what to do
  const song = JSON.parse(readFileSync(SONG, 'utf8'));
  song.tracks.find((t) => t.name === 'Keys').pluginFx = [{ id: 'fx-web', url: 'https://plugins.example/reverb/index.js', name: 'Web Reverb' }];
  writeFileSync(join(work, 'web-plugin.fledgetone.json'), JSON.stringify(song));
  const r = await cli('render', 'web-plugin.fledgetone.json', '-o', 'web.wav', '--offline');
  assert.equal(r.code, 2);
  assert.match(r.stderr, /plugins from other sites.*"Keys" plays Web Reverb \(from https:\/\/plugins\.example\/reverb\/index\.js\).*Export it from the studio instead/s);
  assert.ok(!existsSync(join(work, 'web.wav')));
  // Bypassed, it plays no part: the song renders
  song.tracks.find((t) => t.name === 'Keys').pluginFx[0].bypass = true;
  writeFileSync(join(work, 'web-plugin-off.fledgetone.json'), JSON.stringify(song));
  const off = await cli('listen', 'web-plugin-off.fledgetone.json', '--bars', '1', '--offline');
  assert.equal(off.code, 0, off.stderr);
  const l = await cli('listen', 'web-plugin.fledgetone.json', '--bars', '1', '--offline');
  assert.equal(l.code, 2);
  assert.match(l.stderr, /plugins from other sites/);
});

test('a Faust instrument renders the same with no settings saved as with its own settings read back (as a live read saves them)', { skip, timeout: 300_000 }, async () => {
  // What the studio reads back from a fresh instance: every parameter's value as it holds it
  const mod = await WebAssembly.compile(readFileSync(join(ROOT, 'public/fledgetone-plugins/faust.wasm')));
  const imports = {};
  for (const i of WebAssembly.Module.imports(mod)) (imports[i.module] ??= {})[i.name] = () => 0;
  const { exports: e } = await WebAssembly.instantiate(mod, imports);
  e._initialize?.();
  const text = (p) => {
    const m = new Uint8Array(e.memory.buffer);
    let end = p;
    while (m[end]) end++;
    return Buffer.from(m.subarray(p, end)).toString('utf8');
  };
  for (const name of ['Piano Model', 'Waveguide Brass']) {
    let index = -1;
    for (let i = 0; i < e.bb_count(); i++) if (JSON.parse(text(e.bb_info(i))).name === name) index = i;
    assert.ok(index >= 0, name);
    const h = e.bb_create(index, 44100);
    const values = [...Array(e.bb_params(h))].map((_, i) => e.bb_get(h, i));
    e.bb_destroy(h);
    const files = [];
    for (const state of [undefined, { builtin: 1, values }]) {
      const song = JSON.parse(readFileSync(SONG, 'utf8'));
      const keys = song.tracks.find((t) => t.name === 'Keys');
      keys.instrumentKey = 'plugin';
      keys.plugin = { id: 'faust-keys', url: `builtin:faust/${name}`, name, ...(state ? { state } : {}) };
      const file = `faust-${files.length}.fledgetone.json`;
      writeFileSync(join(work, file), JSON.stringify(song));
      const r = await cli('render', file, '-o', `faust-${files.length}.wav`, '--offline', '--bars', '1-2');
      assert.equal(r.code, 0, r.stderr);
      files.push(join(work, `faust-${files.length}.wav`));
    }
    assert.ok(readFileSync(files[0]).equals(readFileSync(files[1])), `${name}: fresh and given its own settings back sound different`);
    for (const f of files) rmSync(f);
  }
});

/** The fixture song with only its keys, playing `notes` from bar 1 for 16 bars (and the clip's `extra`). */
function keysSong(name, notes, extra = {}) {
  const song = JSON.parse(readFileSync(SONG, 'utf8'));
  const keys = song.tracks.find((t) => t.name === 'Keys');
  song.tracks = [keys];
  song.clips = [{ ...song.clips.find((c) => c.trackId === keys.id), startBar: 1, lengthBars: 16, notes, ...extra }];
  writeFileSync(join(work, name), JSON.stringify(song));
  return name;
}

test('listen hears what the song plays: not a note a trim hides, and a note the sustain pedal holds; under 3 seconds there is no loudest 3 seconds', { skip, timeout: 300_000 }, async () => {
  const listenTo = async (file, bars) => {
    const r = await cli('listen', file, '--bars', bars, '--offline', '--json');
    assert.equal(r.code, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  // A long note starting a quarter bar before its clip (a left trim): the song never plays it
  const hidden = keysSong('hidden.fledgetone.json', [{ id: 'n1', note: 'D3', startOffset: -0.25, duration: '16m', velocity: 0.8 }, { id: 'n2', note: 'A3', startOffset: 0, duration: '1m', velocity: 0.8 }]);
  const h = await listenTo(hidden, '11-12');
  assert.equal(h.mix.lufs, null, `bars 11 to 12 are silent, as the song plays them: ${JSON.stringify(h.mix)}`);
  // A quarter note held by the pedal until 3 bars in: it sounds in bars 2 and 3
  const held = keysSong('sustain.fledgetone.json', [{ id: 'n1', note: 'D3', startOffset: 0, duration: '4n', velocity: 0.8 }, { id: 'n2', note: 'A3', startOffset: 8, duration: '4n', velocity: 0.8 }], { expression: { sustain: [{ at: 0, value: 1 }, { at: 3, value: 1 }, { at: 3.01, value: 0 }] } });
  const whole = await listenTo(held, '1-4');
  const s = await listenTo(held, '2-3');
  assert.equal(typeof s.mix.lufs, 'number', `the held note is heard: ${JSON.stringify(s.mix)}`);
  assert.ok(Math.abs(s.bars[0].lufs - whole.bars[1].lufs) < 1, `bar 2 alone (${s.bars[0].lufs}) as in the song (${whole.bars[1].lufs})`);
  // Bars 2 to 3 are 4 seconds: the loudest 3 seconds is a whole window; bar 2 alone (2 s) has none
  assert.equal(typeof s.mix.shortTermMaxLufs, 'number');
  const one = await listenTo(held, '2');
  assert.equal(one.mix.shortTermMaxLufs, null);
  const text = await cli('listen', held, '--bars', '2', '--offline');
  assert.match(text.stdout, /too short for the loudest 3 seconds: under 3 seconds long/);
  for (const f of [hidden, held]) rmSync(join(work, f));
});

const listenJson = async (file, bars) => {
  const r = await cli('listen', file, '--bars', bars, '--offline', '--json');
  assert.equal(r.code, 0, r.stderr);
  return JSON.parse(r.stdout);
};

test("a measured groove feel follows the song's meter (no studio to say what it is)", { skip, timeout: 300_000 }, async () => {
  const song = JSON.parse(readFileSync(SONG, 'utf8'));
  for (const c of song.clips) c.groove = { swing: 0, grid: 16, feel: { id: 'houseShuffle', amount: 1 } };
  writeFileSync(join(work, 'feel44.fledgetone.json'), JSON.stringify(song));
  writeFileSync(join(work, 'feel34.fledgetone.json'), JSON.stringify({ ...song, meter: { num: 3, den: 4 } }));
  for (const m of ['44', '34']) {
    const r = await cli('render', `feel${m}.fledgetone.json`, '-o', `feel${m}.wav`, '--bars', '1-3', '--offline');
    assert.equal(r.code, 0, r.stderr);
  }
  // The feel's steps count from each 3/4 measure's start, not from each 4/4 bar's
  assert.ok(!readFileSync(join(work, 'feel34.wav')).equals(readFileSync(join(work, 'feel44.wav'))), 'the 3/4 song plays its feel in 3/4');
  for (const f of ['feel44.fledgetone.json', 'feel34.fledgetone.json', 'feel44.wav', 'feel34.wav']) rmSync(join(work, f));
});

test("a controller lane's held value reaches the plugin in a range that starts after the clip does", { skip, timeout: 300_000 }, async () => {
  // Fledge Synth's organ (its mod wheel opens it up above 5 kHz), a chord a bar for 8 bars, CC 1 held at 1 from the start
  const notes = [];
  for (let b = 0; b < 8; b++) for (const [i, n] of ['C4', 'E4', 'G4'].entries()) notes.push({ id: `n${b}${i}`, note: n, startOffset: b, duration: '2n', velocity: 0.7 });
  const song = {
    format: 'fledgetone-project',
    version: 1,
    modWheel: 'dynamics',
    name: 'Organ wheel',
    bpm: 120,
    swing: 0,
    loopRegion: { inBar: 1, outBar: 9, enabled: false },
    tracks: [{ id: 't1', name: 'Organ', instrumentKey: 'plugin', volume: -12, pan: 0, reverbSend: 0, delaySend: 0, plugin: { id: 'p1', url: 'builtin:fledge/Fledge Synth', name: 'Fledge Synth', state: { builtin: 1, program: 23 } } }],
    clips: [{ id: 'c1', trackId: 't1', name: 'Organ', startBar: 1, lengthBars: 8, notes, expression: { cc1: [{ at: 0, value: 1 }] } }],
  };
  writeFileSync(join(work, 'wheel.fledgetone.json'), JSON.stringify(song));
  writeFileSync(join(work, 'nowheel.fledgetone.json'), JSON.stringify({ ...song, clips: [{ ...song.clips[0], expression: undefined }] }));
  const presence = (rep) => rep.mix.regions.find((r) => /^presence/.test(r.name)).db;
  const [first, later, none] = [await listenJson('wheel.fledgetone.json', '1-4'), await listenJson('wheel.fledgetone.json', '5-8'), await listenJson('nowheel.fledgetone.json', '5-8')];
  assert.ok(presence(first) - presence(none) > 3, `the wheel is heard: ${presence(first)} against ${presence(none)} dB without it`);
  assert.ok(Math.abs(presence(later) - presence(first)) < 0.5, `bars 5 to 8 (${presence(later)} dB) as bars 1 to 4 (${presence(first)} dB)`);
  for (const f of ['wheel.fledgetone.json', 'nowheel.fledgetone.json']) rmSync(join(work, f));
});

test("a controller's value outlives its clip: bars 5 to 8 rendered alone sound as they do in the whole song", { skip, timeout: 300_000 }, async () => {
  // The organ's wheel turned up by a clip of bars 1-2 and left there; the clip of bars 3-8 has no lane
  const notes = (from, n) => [...Array(n)].flatMap((_, b) => ['C4', 'E4', 'G4'].map((x, i) => ({ id: `n${from}_${b}${i}`, note: x, startOffset: b, duration: '2n', velocity: 0.7 })));
  const song = {
    format: 'fledgetone-project',
    version: 1,
    modWheel: 'dynamics',
    name: 'Organ wheel after its clip',
    bpm: 120,
    swing: 0,
    loopRegion: { inBar: 1, outBar: 9, enabled: false },
    tracks: [{ id: 't1', name: 'Organ', instrumentKey: 'plugin', volume: -12, pan: 0, reverbSend: 0, delaySend: 0, plugin: { id: 'p1', url: 'builtin:fledge/Fledge Synth', name: 'Fledge Synth', state: { builtin: 1, program: 23 } } }],
    clips: [
      { id: 'c1', trackId: 't1', name: 'A', startBar: 1, lengthBars: 2, notes: notes(1, 2), expression: { cc1: [{ at: 0, value: 1 }] } },
      { id: 'c2', trackId: 't1', name: 'B', startBar: 3, lengthBars: 6, notes: notes(3, 6) },
    ],
  };
  writeFileSync(join(work, 'after.fledgetone.json'), JSON.stringify(song));
  for (const [out, bars] of [['after-whole.wav', null], ['after-5-8.wav', '5-8']]) {
    const r = await cli('render', 'after.fledgetone.json', '-o', out, '--offline', '--target', 'none', ...(bars ? ['--bars', bars] : []));
    assert.equal(r.code, 0, r.stderr);
  }
  const { readWav } = await import('../tools/cli/src/files.ts');
  const whole = readWav(join(work, 'after-whole.wav'));
  const part = readWav(join(work, 'after-5-8.wav'));
  // Bars 5 to 8 (8 s in, at 120 BPM), but for the last second (the range's own ending)
  const from = 8 * whole.sampleRate;
  const n = 7 * whole.sampleRate;
  let diff = 0;
  let sig = 0;
  for (let c = 0; c < 2; c++)
    for (let i = 0; i < n; i++) {
      const w = whole.channels[c][from + i];
      diff += (w - part.channels[c][i]) ** 2;
      sig += w * w;
    }
  const db = (v) => 10 * Math.log10(v / (2 * n) + 1e-30);
  // A render begun at bar 5 differs from the whole song only as any fresh start does (about -56 dB
  // here); the wheel left down would be about -43 dB
  assert.ok(db(diff) < -52, `difference ${db(diff).toFixed(1)} dB (signal ${db(sig).toFixed(1)} dB)`);
  const presence = (rep) => rep.mix.regions.find((r) => /^presence/.test(r.name)).db;
  const [all, later] = [await listenJson('after.fledgetone.json', '1-8'), await listenJson('after.fledgetone.json', '5-8')];
  assert.ok(Math.abs(presence(later) - presence(all)) < 0.5, `bars 5 to 8 (${presence(later)} dB) as bars 1 to 8 (${presence(all)} dB)`);
  for (const f of ['after.fledgetone.json', 'after-whole.wav', 'after-5-8.wav']) rmSync(join(work, f));
});

test("a listen reports what the master did in the bars asked for, not in the run-in before them", { skip, timeout: 300_000 }, async () => {
  // Drums and bass in bars 1 to 4 pushed 15 dB into the limiter; a quiet note held from bar 1 to 9 makes a listen of bars 5 to 8 run in from bar 1
  const song = JSON.parse(readFileSync(SONG, 'utf8'));
  song.master = { ...song.master, level: 15 };
  const keys = song.tracks.find((t) => t.name === 'Keys');
  song.clips = song.clips.map((c) => (c.trackId === keys.id ? { ...c, notes: [{ id: 'held', note: 'D3', startOffset: 0, duration: '8m', velocity: 0.05 }] } : { ...c, notes: c.notes.filter((n) => n.startOffset < 4) }));
  writeFileSync(join(work, 'limited.fledgetone.json'), JSON.stringify(song));
  const loud = await listenJson('limited.fledgetone.json', '1-4');
  assert.ok(loud.mix.master.limiterMaxGrDb > 3, `bars 1 to 4 are limited: ${loud.mix.master.limiterMaxGrDb} dB`);
  const quiet = await listenJson('limited.fledgetone.json', '5-8');
  assert.ok(quiet.mix.master.limiterMaxGrDb < 0.5, `bars 5 to 8 aren't: ${quiet.mix.master.limiterMaxGrDb} dB`);
  assert.ok(!quiet.findings.some((f) => /limiter/i.test(f)), JSON.stringify(quiet.findings));
  rmSync(join(work, 'limited.fledgetone.json'));
});

test("a listen from where a pad's chord has just ended hears its release, as the song does", { skip, timeout: 300_000 }, async () => {
  // The Ambient starter's warm pad: two-bar chords, one ending exactly on bar 3 and ringing on
  const made = await cli('new', '--starter', 'ambient', '-o', 'ambient.fledgetone.json');
  assert.equal(made.code, 0, made.stderr);
  const song = JSON.parse(readFileSync(join(work, 'ambient.fledgetone.json'), 'utf8'));
  const pad = song.tracks[0];
  song.tracks = [pad];
  song.clips = song.clips.filter((c) => c.trackId === pad.id);
  writeFileSync(join(work, 'pad.fledgetone.json'), JSON.stringify(song));
  const whole = await listenJson('pad.fledgetone.json', '1-4');
  const from3 = await listenJson('pad.fledgetone.json', '3-4');
  assert.ok(Math.abs(from3.bars[0].lufs - whole.bars[2].lufs) < 0.3, `bar 3 alone (${from3.bars[0].lufs}) as in the song (${whole.bars[2].lufs})`);
  for (const f of ['ambient.fledgetone.json', 'pad.fledgetone.json']) rmSync(join(work, f));
});

/** A pad's one note held over bars 1 to 8, drums in bars 1 to 4 only, a bass from bar 5 (120 BPM: two seconds a bar). */
function heldSong() {
  const song = JSON.parse(readFileSync(SONG, 'utf8'));
  const [drums, bass, pad] = ['Drums', 'Bass', 'Keys'].map((name) => song.tracks.find((t) => t.name === name));
  Object.assign(pad, { name: 'Pad', instrumentKey: 'supersaw' });
  const clip = (track, startBar, lengthBars, notes) => ({ id: `held-${track.name}`, trackId: track.id, name: track.name, startBar, lengthBars, notes: notes.map((n, i) => ({ id: `held-${track.name}-${i}`, velocity: 0.8, ...n })) });
  song.clips = [
    clip(pad, 1, 8, [{ note: 'A3', startOffset: 0, duration: '8m' }]),
    clip(drums, 1, 4, [...Array(16)].map((_, i) => ({ note: 'C2', startOffset: i / 4, duration: '16n' }))),
    clip(bass, 5, 4, [...Array(8)].map((_, i) => ({ note: 'A1', startOffset: i / 2, duration: '8n' }))),
  ];
  return song;
}

test('render: a note held into the bars asked for is heard, as in the whole song, and the file starts at the first of them', { skip, timeout: 300_000 }, async () => {
  writeFileSync(join(work, 'held.fledgetone.json'), JSON.stringify(heldSong()));
  const { readWav } = await import('../tools/cli/src/files.ts');
  const [whole, part] = await Promise.all(
    [['held-whole.wav'], ['held-5-6.wav', '--bars', '5-6']].map(async ([out, ...bars]) => {
      const r = await cli('render', 'held.fledgetone.json', '-o', out, '--offline', '--target', 'none', ...bars);
      assert.equal(r.code, 0, r.stderr);
      return readWav(join(work, out));
    })
  );
  // Bars 5 and 6 (8 to 12 seconds in): sample for sample the whole song's, near enough
  const from = 8 * whole.sampleRate;
  const n = 4 * whole.sampleRate;
  let diff = 0;
  let sig = 0;
  for (let c = 0; c < 2; c++)
    for (let i = 0; i < n; i++) {
      const w = whole.channels[c][from + i];
      diff += (w - part.channels[c][i]) ** 2;
      sig += w * w;
    }
  const under = 10 * Math.log10(diff / sig + 1e-30);
  assert.ok(under < -40, `bars 5 and 6 alone differ from the whole song's by ${under.toFixed(1)} dB under them`);
  for (const f of ['held.fledgetone.json', 'held-whole.wav', 'held-5-6.wav']) rmSync(join(work, f));
});

test('stems of some bars: the note held into them is in its stem, and a track over before them has none', { skip, timeout: 300_000 }, async () => {
  writeFileSync(join(work, 'held-stems.fledgetone.json'), JSON.stringify(heldSong()));
  const r = await cli('render', 'held-stems.fledgetone.json', '--stems', 'stems-held', '--bars', '6-7', '--offline', '--json');
  assert.equal(r.code, 0, r.stderr);
  const files = JSON.parse(r.stdout).stems.files;
  assert.deepEqual(files.map((f) => f.track.name).sort(), ['Bass', 'Pad']);
  const pad = JSON.parse((await cli('measure', files.find((f) => f.track.name === 'Pad').name, '--json')).stdout);
  assert.ok(typeof pad.lufs === 'number' && pad.lufs > -40, `the pad's stem sounds: ${pad.lufs} LUFS`);
  rmSync(join(work, 'held-stems.fledgetone.json'));
  rmSync(join(work, 'stems-held'), { recursive: true, force: true });
});

test('an mda instrument plays every note of a chord: the JX10 chord is not its top note alone', { skip, timeout: 300_000 }, async () => {
  const song = (name, notes) => ({
    format: 'fledgetone-project',
    version: 1,
    name,
    bpm: 120,
    swing: 0,
    loopRegion: { inBar: 1, outBar: 3, enabled: false },
    tracks: [{ id: 't1', name: 'Keys', instrumentKey: 'plugin', volume: -12, pan: 0, reverbSend: 0, delaySend: 0, plugin: { id: 'p1', url: 'builtin:mda/JX10', name: 'JX10', state: { builtin: 1, program: 0 } } }],
    clips: [{ id: 'c1', trackId: 't1', name: 'A', startBar: 1, lengthBars: 2, notes: notes.map((n, i) => ({ id: `n${i}`, note: n, startOffset: 0, duration: '1n', velocity: 0.8 })) }],
  });
  writeFileSync(join(work, 'chord.fledgetone.json'), JSON.stringify(song('chord', ['C3', 'E3', 'G3', 'C4'])));
  writeFileSync(join(work, 'top.fledgetone.json'), JSON.stringify(song('top', ['C4'])));
  for (const f of ['chord', 'top']) {
    const r = await cli('render', `${f}.fledgetone.json`, '-o', `${f}.wav`, '--offline', '--target', 'none');
    assert.equal(r.code, 0, r.stderr);
  }
  assert.ok(!readFileSync(join(work, 'chord.wav')).equals(readFileSync(join(work, 'top.wav'))), 'the chord sounds like its top note alone');
  const [chord, top] = [await listenJson('chord.fledgetone.json', '1'), await listenJson('top.fledgetone.json', '1')];
  // Four notes against one: clearly louder (it was the same, to the byte)
  assert.ok(chord.mix.lufs - top.mix.lufs > 2, `chord ${chord.mix.lufs} LUFS, top note ${top.mix.lufs} LUFS`);
  for (const f of ['chord.fledgetone.json', 'top.fledgetone.json', 'chord.wav', 'top.wav']) rmSync(join(work, f));
});

test("a controller lane mapped to a setting (CC 11, expression) leaves the bars before its clip at the track's own level", { skip, timeout: 300_000 }, async () => {
  // A bass in bars 1-2 and 5-6; the clip of bars 5-6 has an expression lane at 10%
  const notes = (p) => [0, 1].map((b) => ({ id: `${p}${b}`, note: 'C2', startOffset: b, duration: '2n', velocity: 0.8 }));
  const song = (lane) => ({
    format: 'fledgetone-project',
    version: 1,
    name: 'swell',
    bpm: 120,
    swing: 0,
    loopRegion: { inBar: 1, outBar: 7, enabled: false },
    tracks: [{ id: 't1', name: 'Bass', instrumentKey: 'bass', volume: -6, pan: 0, reverbSend: 0, delaySend: 0 }],
    clips: [
      { id: 'c1', trackId: 't1', name: 'A', startBar: 1, lengthBars: 2, notes: notes('a') },
      { id: 'c2', trackId: 't1', name: 'B', startBar: 5, lengthBars: 2, notes: notes('b'), ...(lane ? { expression: { cc11: [{ at: 0, value: 0.1 }] } } : {}) },
    ],
  });
  writeFileSync(join(work, 'swell-lane.fledgetone.json'), JSON.stringify(song(true)));
  writeFileSync(join(work, 'swell-plain.fledgetone.json'), JSON.stringify(song(false)));
  const [lane, plain] = [await listenJson('swell-lane.fledgetone.json', '1-6'), await listenJson('swell-plain.fledgetone.json', '1-6')];
  for (const b of [0, 1]) assert.ok(Math.abs(lane.bars[b].lufs - plain.bars[b].lufs) < 0.1, `bar ${b + 1}: ${lane.bars[b].lufs} with the lane, ${plain.bars[b].lufs} without`);
  // In its own clip the lane turns it down (10% of the fader is under its floor: silent)
  assert.ok(plain.bars[4].lufs - (lane.bars[4].lufs ?? -Infinity) > 6, `bar 5: ${lane.bars[4].lufs} with the lane, ${plain.bars[4].lufs} without`);
  for (const f of ['swell-lane.fledgetone.json', 'swell-plain.fledgetone.json']) rmSync(join(work, f));
});

test('stems: never matched to a loudness target (and the summary says so); an MP3 stem\'s length includes the ring-out', { skip, timeout: 300_000 }, async () => {
  const r = await cli('render', SONG, '--stems', 'stems-wav', '--target', 'club', '--bars', '1-2', '--offline', '--json');
  assert.equal(r.code, 0, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.stems.target, null);
  assert.ok(out.stems.notes.some((n) => /Stems aren't matched to a loudness target/.test(n)), JSON.stringify(out.stems.notes));
  const text = await cli('render', SONG, '--stems', 'stems-text', '--target', 'club', '--bars', '1-2', '--offline');
  assert.ok(!/, matched to -?\d/.test(text.stdout), text.stdout);
  const wav = wavInfo(join(work, out.stems.files[0].name));
  assert.ok(Math.abs(wav.seconds - out.stems.seconds) < 0.01, `${wav.seconds} against ${out.stems.seconds}`);
  assert.ok(wav.seconds > 4.05, 'bars 1 to 2 ring out past their 4 seconds');
  const mp3 = JSON.parse((await cli('render', SONG, '--stems', 'stems-mp3', '--format', 'mp3', '--bars', '1-2', '--offline', '--json')).stdout);
  assert.ok(Math.abs(mp3.stems.seconds - wav.seconds) < 0.01, `the MP3 stems say ${mp3.stems.seconds} s, the frames rendered are ${wav.seconds} s`);
  for (const d of ['stems-wav', 'stems-text', 'stems-mp3']) rmSync(join(work, d), { recursive: true, force: true });
});

test('Ctrl+C twice: the browser and its folder are cleaned up all the same', { skip, timeout: 120_000 }, async () => {
  const tmpRoot = join(work, 'tmp');
  mkdirSync(tmpRoot);
  // Windows has no signals to send: kill('SIGINT') there ends the process at once, as no Ctrl+C does.
  // Node turns a real Ctrl+C into its SIGINT event, so there the command is sent that event instead.
  const windows = process.platform === 'win32';
  const heard = 'data:text/javascript,' + encodeURIComponent("process.on('message', (signal) => process.emit(signal, signal)); process.channel.unref();");
  const child = spawn(
    process.execPath,
    [...(windows ? ['--import', heard] : []), '--import', pathToFileURL(join(CLI, 'src/tsHook.mjs')).href, join(CLI, 'src/fledgetone.ts'), 'render', SONG, '-o', 'stopped.wav', '--offline', '--verbose'],
    // (the temporary folder is TMPDIR's, TEMP's on Windows)
    { cwd: work, env: { ...env, TMPDIR: tmpRoot, TMP: tmpRoot, TEMP: tmpRoot }, stdio: ['ignore', 'pipe', 'pipe', ...(windows ? ['ipc'] : [])] }
  );
  const ctrlC = () => (windows ? child.connected && child.send('SIGINT', () => {}) : child.kill('SIGINT'));
  const ended = new Promise((r) => child.on('exit', (c, sig) => r(c ?? sig)));
  let err = '';
  child.stderr.on('data', (d) => (err += d));
  const deadline = Date.now() + 60_000;
  // Once the page is up (it logs), stop it twice in a row
  while (!/\[page /.test(err) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  ctrlC();
  await new Promise((r) => setTimeout(r, 30));
  ctrlC();
  const code = await ended;
  assert.equal(code, 2, err.slice(-400));
  assert.match(err, /Stopped\./);
  assert.deepEqual(readdirSync(tmpRoot).filter((n) => n.startsWith('fledgetone-browser-')), [], 'no browser folder left');
  assert.ok(!existsSync(join(work, 'stopped.wav')));
});
