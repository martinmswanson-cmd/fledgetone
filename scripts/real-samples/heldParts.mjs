// Finds held recordings whose repeating stretch (HostedSet.loops) runs on past the end of the
// bow stroke, so a note held on it falls silent and comes back, and writes the part of each that
// does hold to src/audio/heldParts.ts, which the app lengthens instead (see samplerManager.ts).
// A set rebuilt from its sources with a better loop has a new fingerprint and needs none of it.
//   node scripts/real-samples/heldParts.mjs violin viola cello      (add --check to write nothing)
// Needs Chrome and playwright-core, as the command line's rendering does (tools/cli).
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const repo = new URL('../../', import.meta.url);
const { HOSTED_SETS } = await import(new URL('src/audio/hostedSets.ts', repo));
const { chromium } = createRequire(new URL('tools/cli/package.json', repo))('playwright-core');
const names = ['C', 'Cs', 'D', 'Ds', 'E', 'F', 'Fs', 'G', 'Gs', 'A', 'As', 'B'];
const sets = process.argv.slice(2).filter((a) => !a.startsWith('--'));
/**
 * Fallen away: this far (dB) under the note's level, for this long (seconds). The second is for a
 * soft note whose bow starts unevenly, which the first takes for a fall and leaves nothing of.
 */
const FALLS = [[9, 0.06], [12, 0.1]];
/** The held part ends where the level was last within this of the note's (dB) before it fell away */
const NEAR = 3;
/** Past the bow's attack (seconds; sooner in a short note, for a part of at least ROOM), and the longest part kept */
const FROM = 0.5;
const SOONEST = 0.25;
const ROOM = 1;
const MOST = 3;
/** The shortest part worth lengthening (planSustain needs room for its crossfades: 0.12 s at each join) */
const LEAST = 0.8;
const STEP = 0.02;

/** The level (dB) every STEP seconds over 60 ms, without the rumble under the note. */
const levels = async (page, file, hz) =>
  page.evaluate(
    async ({ b64, hz, step }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const audio = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes.buffer);
      const ctx = new OfflineAudioContext(1, audio.length, 44100);
      const source = new AudioBufferSourceNode(ctx, { buffer: audio });
      const cut = () => new BiquadFilterNode(ctx, { type: 'highpass', frequency: hz * 0.6 });
      source.connect(cut()).connect(cut()).connect(ctx.destination);
      source.start();
      const x = (await ctx.startRendering()).getChannelData(0);
      const out = [];
      for (let t = 0; t + 0.06 <= x.length / 44100; t += step) {
        const a = Math.round(t * 44100);
        let sum = 0;
        for (let i = a; i < a + 2646; i++) sum += x[i] * x[i];
        out.push(10 * Math.log10(sum / 2646 + 1e-12));
      }
      return out;
    },
    { b64: readFileSync(new URL(file, repo)).toString('base64'), hz, step: STEP }
  );
const at = (list, p) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))];
const round = (x) => Math.round(x * 100) / 100;

/** The part of a note (its levels `e`) that holds before it first falls `fall` dB for `lasts` seconds, and its level there. */
function heldPart(e, fall, lasts) {
  const first = Math.round(0.3 / STEP);
  const need = Math.round(lasts / STEP);
  const level = at(e.slice(Math.round(0.15 / STEP), Math.round(0.9 / STEP)), 0.6);
  let falls = first;
  while (falls < e.length - need && !e.slice(falls, falls + need).every((v) => v < level - fall)) falls++;
  const own = at(e.slice(first, Math.max(first + 1, falls)), 0.5);
  let end = falls;
  while (end > first && e[end] < own - NEAR) end--;
  const to = end * STEP;
  let from = Math.max(SOONEST, Math.min(FROM, to - ROOM));
  while (from < to && e[Math.round(from / STEP)] < own - NEAR) from += STEP;
  return { from: Math.max(from, to - MOST), to, own };
}

const browser = await chromium.launch({ channel: 'chrome' });
const table = {};
try {
  const pages = await Promise.all([1, 2, 3].map(() => browser.newPage()));
  for (const set of sets) {
    const { loops, shared, hash } = HOSTED_SETS[set];
    const found = {};
    const silent = [];
    const queue = Object.entries(loops).filter(([rec]) => shared?.[rec] === undefined);
    await Promise.all(
      pages.map(async (page) => {
        for (let job; (job = queue.shift()); ) {
          const [rec, [a, b]] = job;
          const [midi, layer, take] = rec.split('_').map(Number);
          const file = `public/fledgetone-samples/${set}/${names[midi % 12]}${Math.floor(midi / 12) - 1}_${layer}_${take}.mp3`;
          const e = await levels(page, file, 440 * 2 ** ((midi - 69) / 12));
          const loop = e.filter((_, i) => i * STEP >= a && i * STEP + 0.06 <= b);
          const top = at(loop, 0.8);
          if (loop.filter((v) => v < top - FALLS[0][0]).length * STEP < FALLS[0][1] && top > -45) continue;
          const tried = FALLS.map(([fall, lasts]) => heldPart(e, fall, lasts));
          const part = tried.find((p) => p.own >= -45 && p.to - p.from >= LEAST);
          if (part) found[rec] = [round(part.from), round(part.to)];
          else silent.push(`${rec} (level ${tried[1].own.toFixed(0)} dB, ${(tried[1].to - tried[1].from).toFixed(2)} s hold)`);
        }
      })
    );
    table[set] = { hash, parts: Object.fromEntries(Object.entries(found).sort((x, y) => x[0].localeCompare(y[0], 'en', { numeric: true }))) };
    const long = Object.values(found).map(([f, t]) => t - f);
    console.log(`${set}: ${long.length} of ${Object.keys(loops).length} recordings fall away as they repeat; their held parts are ${at(long, 0).toFixed(2)} to ${at(long, 0.999).toFixed(2)} s, half over ${at(long, 0.5).toFixed(2)} s`);
    if (silent.length) console.log(`  with nothing to hold (leave them out in hostedSets.ts): ${silent.join(', ')}`);
  }
} finally {
  await browser.close();
}
if (!process.argv.includes('--check')) {
  const lines = Object.entries(table).map(([set, { hash, parts }]) => `  '${set}': {\n    hash: '${hash}',\n    parts: { ${Object.entries(parts).map(([rec, [f, t]]) => `'${rec}': [${f}, ${t}]`).join(', ')} },\n  },`);
  writeFileSync(
    fileURLToPath(new URL('src/audio/heldParts.ts', repo)),
    `/**
 * Held recordings whose repeating stretch runs on past the end of the bow stroke: a note held on it
 * fell silent after about 3 s, came back, and fell silent again every 3 s. The part of each that
 * does hold (seconds), which the app lengthens instead (samplerManager.ts extendSustain). For the
 * set's files with this fingerprint only (HostedSet.hash): a set rebuilt with better loops needs
 * none. Generated by scripts/real-samples/heldParts.mjs; don't edit by hand.
 */
export const HELD_PARTS: Record<string, { hash: string; parts: Record<string, [number, number]> }> = {
${lines.join('\n')}
};
`
  );
}
