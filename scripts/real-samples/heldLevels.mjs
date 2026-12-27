// Measures how loud each recording of a held set is, for the sets the app evens out note to note
// as they load (evenLevels in setLevels.ts), and writes src/audio/samplers/heldLevels.ts.
//   node scripts/real-samples/heldLevels.mjs concert-flute alto-flute bass-flute      (add --check to write nothing)
//
// A recording's level is halfway (in dB) between its power over the first 0.8 s, which is all a
// short note plays, and the level it holds after that. levels.py's first second is right for a
// piano; a wind player's note can swell in for most of a second, and evened by its start alone it
// would stand further out once held (alto flute, soft A4: +4.6 dB became +7.7).
// Needs Chrome and playwright-core, as the command line's rendering does (tools/cli).
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const repo = new URL('../../', import.meta.url);
const { HOSTED_SETS } = await import(new URL('src/audio/hostedSets.ts', repo));
const { chromium } = createRequire(new URL('tools/cli/package.json', repo))('playwright-core');
const names = ['C', 'Cs', 'D', 'Ds', 'E', 'F', 'Fs', 'G', 'Gs', 'A', 'As', 'B'];
const sets = process.argv.slice(2).filter((a) => !a.startsWith('--'));
/** The start of the note (seconds) */
const START = 0.8;
/** Where the note holds (seconds; less of a short one), and the windows its level is the median of */
const HOLDS = [0.5, 2];
const WINDOW = 0.06;
const STEP = 0.02;

/** A recording's level over its start, and once it holds (dB), without the rumble under the note. */
const measured = (page, file, hz) =>
  page.evaluate(
    async ({ b64, hz, START, HOLDS, WINDOW, STEP }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const audio = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes.buffer);
      const ctx = new OfflineAudioContext(audio.numberOfChannels, audio.length, 44100);
      const source = new AudioBufferSourceNode(ctx, { buffer: audio });
      const cut = () => new BiquadFilterNode(ctx, { type: 'highpass', frequency: hz * 0.6 });
      source.connect(cut()).connect(cut()).connect(ctx.destination);
      source.start();
      const heard = await ctx.startRendering();
      const channels = Array.from({ length: heard.numberOfChannels }, (_, c) => heard.getChannelData(c));
      const db = (from, to) => {
        let sum = 0;
        const [a, b] = [Math.round(from * 44100), Math.min(heard.length, Math.round(to * 44100))];
        for (const d of channels) for (let i = a; i < b; i++) sum += d[i] * d[i];
        return 10 * Math.log10(sum / (channels.length * (b - a)) + 1e-12);
      };
      const end = Math.min(HOLDS[1], heard.duration - 0.4);
      const windows = [];
      for (let t = HOLDS[0]; t + WINDOW <= end; t += STEP) windows.push(db(t, t + WINDOW));
      return { start: db(0, START), holds: windows.sort((a, b) => a - b)[windows.length >> 1] };
    },
    { b64: readFileSync(new URL(file, repo)).toString('base64'), hz, START, HOLDS, WINDOW, STEP }
  );

const browser = await chromium.launch({ channel: 'chrome' });
const table = {};
try {
  const pages = await Promise.all([1, 2, 3].map(() => browser.newPage()));
  for (const set of sets) {
    const { notes, layers, takes, shared, hash } = HOSTED_SETS[set];
    if (Object.keys(shared ?? {}).length) throw new Error(`${set} plays another set's recordings: measure that one`);
    const recordings = notes.flatMap((m) => Array.from({ length: layers * takes }, (_, i) => [m, Math.floor(i / takes), i % takes]));
    const queue = [...recordings];
    const levels = {};
    await Promise.all(
      pages.map(async (page) => {
        for (let job; (job = queue.shift()); ) {
          const [midi, layer, take] = job;
          const { start, holds } = await measured(page, `public/fledgetone-samples/${set}/${names[midi % 12]}${Math.floor(midi / 12) - 1}_${layer}_${take}.mp3`, 440 * 2 ** ((midi - 69) / 12));
          if (!Number.isFinite(holds)) throw new Error(`${set} ${job.join('_')} is too short to measure`);
          levels[job.join('_')] = Math.round(((start + holds) / 2) * 100) / 100;
        }
      })
    );
    table[set] = { hash, levels: recordings.map((r) => r.join('_')).map((k) => [k, levels[k]]) };
    console.log(`${set}: ${recordings.length} recordings, ${Math.min(...Object.values(levels))} to ${Math.max(...Object.values(levels))} dB`);
  }
} finally {
  await browser.close();
}
if (!process.argv.includes('--check')) {
  const lines = Object.entries(table).map(([set, { hash, levels }]) => `  '${set}': {\n    hash: '${hash}',\n    cents: 0,\n    levels: { ${levels.map(([k, v]) => `'${k}': ${v}`).join(', ')} },\n  },`);
  writeFileSync(
    new URL('src/audio/samplers/heldLevels.ts', repo),
    `/**
 * How loud each recording of a held set is ("<midi>_<layer>_<take>", dB: halfway between a short
 * note's level and a held one's), for the sets evened out note to note as they load (evenLevels in
 * setLevels.ts, evened in instrumentCatalog.ts). For the set's files with this fingerprint only
 * (HostedSet.hash): measure a rebuilt set again. Their tuning is left as it is (\`cents\` 0).
 * Generated by scripts/real-samples/heldLevels.mjs; don't edit by hand.
 */
import type { SetLevels } from './setLevels';

export const HELD_LEVELS: Record<string, SetLevels & { hash: string }> = {
${lines.join('\n')}
};
`
  );
}
