// Finds held recordings whose repeating stretch (HostedSet.loops) runs on into the end of the bow
// stroke, so a note held on it sags or falls silent each time it comes round, and writes the part
// of each that does hold to src/audio/heldParts.ts, which the app lengthens instead (see
// samplerManager.ts). Each way of choosing that part (heldPart, steadyPart) is tried as the app
// would play it, and the one that repeats most evenly is kept.
// A set rebuilt from its sources with a better loop has a new fingerprint and needs none of it.
//   node scripts/real-samples/heldParts.mjs violin viola cello      (add --check to write nothing)
// Needs Chrome and playwright-core, as the command line's rendering does (tools/cli).
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire, register } from 'node:module';
import { fileURLToPath } from 'node:url';

const repo = new URL('../../', import.meta.url);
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
const { HOSTED_SETS } = await import(new URL('src/audio/hostedSets.ts', repo));
const { planSustain, lengthenSustain } = await import(new URL('src/audio/samplers/recordingMaths.ts', repo));
const { heldSeconds } = await import(new URL('src/audio/samplers/setSizes.ts', repo));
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
/** steadyPart: it never falls this far (dB, over 0.1 s) under the note, and starts and ends within this of it */
const STEADY = [[4, 2.5], [3, 2]];
/** A loop that falls less than this (dB, over 0.1 s) as it repeats is left alone, and a part must repeat better by BETTER */
const EVEN = 3;
const BETTER = 1;
const STEP = 0.02;
const RATE = 44100;

/** A recording (its channels mixed) and the same without the rumble under the note, which is what's measured. */
const read = async (page, file, hz) => {
  const [data, note] = await page.evaluate(
    async ({ b64, hz }) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const audio = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(bytes.buffer);
      const ctx = new OfflineAudioContext(1, audio.length, 44100);
      const source = new AudioBufferSourceNode(ctx, { buffer: audio });
      const cut = () => new BiquadFilterNode(ctx, { type: 'highpass', frequency: hz * 0.6 });
      source.connect(cut()).connect(cut()).connect(ctx.destination);
      source.start();
      const text = (x) => {
        const bytes = new Uint8Array(x.buffer, x.byteOffset, x.byteLength);
        let s = '';
        for (let i = 0; i < bytes.length; i += 32768) s += String.fromCharCode(...bytes.subarray(i, i + 32768));
        return btoa(s);
      };
      const flat = new Float32Array(audio.length);
      for (let c = 0; c < audio.numberOfChannels; c++) audio.getChannelData(c).forEach((v, i) => (flat[i] += v / audio.numberOfChannels));
      return [text(flat), text((await ctx.startRendering()).getChannelData(0))];
    },
    { b64: readFileSync(new URL(file, repo)).toString('base64'), hz }
  );
  const floats = (b64) => new Float32Array(Uint8Array.from(Buffer.from(b64, 'base64')).buffer);
  return { data: floats(data), note: floats(note) };
};

/** The level (dB) every STEP seconds, over `span` seconds. */
function levels(x, span = 0.06) {
  const sum = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) sum[i + 1] = sum[i] + x[i] * x[i];
  const n = Math.round(span * RATE);
  const out = [];
  for (let t = 0; Math.round(t * RATE) + n <= x.length; t += STEP) {
    const a = Math.round(t * RATE);
    out.push(10 * Math.log10((sum[a + n] - sum[a]) / n + 1e-12));
  }
  return out;
}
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

/** The longest part that starts and ends within `near` dB of the note's level and never falls `drop` under it over 0.1 s, or null. */
function steadyPart(e, wide, drop, near) {
  const first = Math.round(0.3 / STEP);
  const level = at(e.slice(Math.round(0.15 / STEP), Math.round(0.9 / STEP)), 0.6);
  let gone = first;
  while (gone < e.length - 3 && !e.slice(gone, gone + 3).every((v) => v < level - FALLS[0][0])) gone++;
  const own = at(e.slice(first, Math.max(first + 1, gone)), 0.5);
  const stop = Math.min(gone, wide.length);
  let best = null;
  for (let i = first; i < stop; i++) {
    if (wide[i] < own - drop) continue;
    let j = i;
    while (j + 1 < stop && wide[j + 1] >= own - drop) j++;
    let end = j;
    while (end > i && wide[end] < own - near) end--;
    let start = Math.max(i, Math.min(Math.round(FROM / STEP), end - Math.round(ROOM / STEP)));
    while (start < end && wide[start] < own - near) start++;
    const to = end * STEP + 0.08;
    const from = Math.max(start * STEP, to - MOST);
    // (a later stretch only if it's clearly longer: the note is itself soonest)
    if (!best || to - from > best.to - best.from + 0.4) best = { from, to, own };
    i = j;
  }
  return best;
}

/** How far (dB, over 0.1 s) a held note falls under its own level while it repeats `x[a, b)` (samples). */
function fallOver(x, a, b) {
  const twice = new Float32Array(2 * (b - a));
  twice.set(x.subarray(a, b));
  twice.set(x.subarray(a, b), b - a);
  const e = levels(twice, 0.1);
  return at(e, 0.5) - at(e, 0);
}

/** The same for a recording lengthened from `part` as it loads (samplerManager.ts extendSustain); Infinity if it can't be held on. */
function fallHeld({ data, note }, part, hz) {
  const [start, end] = part.map((s) => Math.round(s * RATE));
  const xf = Math.round(0.12 * RATE);
  const fade = Math.round(0.3 * RATE);
  const out = new Float32Array(Math.round(heldSeconds(part) * RATE));
  const plan = planSustain(data, start, end, xf, out.length, fade, Math.round(Math.min(RATE / hz, 0.03 * RATE)));
  if (!plan.loop) return Infinity;
  lengthenSustain(out, note, end, plan, xf, fade);
  return fallOver(out, plan.loop[0], plan.loop[1]);
}

const browser = await chromium.launch({ channel: 'chrome' });
const table = {};
try {
  const pages = await Promise.all([1, 2].map(() => browser.newPage()));
  for (const set of sets) {
    const { loops, shared, hash } = HOSTED_SETS[set];
    const found = {};
    const silent = [];
    const falls = [];
    const left = [];
    const queue = Object.entries(loops).filter(([rec]) => shared?.[rec] === undefined);
    await Promise.all(
      pages.map(async (page) => {
        for (let job; (job = queue.shift()); ) {
          const [rec, [a, b]] = job;
          const [midi, layer, take] = rec.split('_').map(Number);
          const file = `public/fledgetone-samples/${set}/${names[midi % 12]}${Math.floor(midi / 12) - 1}_${layer}_${take}.mp3`;
          const hz = 440 * 2 ** ((midi - 69) / 12);
          const sound = await read(page, file, hz);
          const e = levels(sound.note);
          const wide = levels(sound.note, 0.1);
          const loop = e.filter((_, i) => i * STEP >= a && i * STEP + 0.06 <= b);
          const now = at(loop, 0.8) > -45 ? fallOver(sound.note, Math.round(a * RATE), Math.round(b * RATE)) : Infinity;
          if (now < EVEN) continue;
          const tried = [...STEADY.map(([drop, near]) => steadyPart(e, wide, drop, near)), ...FALLS.map(([fall, lasts]) => heldPart(e, fall, lasts))];
          const best = tried
            .filter((p) => p && p.own >= -45 && p.to - p.from >= LEAST)
            .map((p) => [round(p.from), round(p.to)])
            .map((part) => ({ part, fall: fallHeld(sound, part, hz) }))
            .reduce((x, y) => (y.fall < x.fall - 0.5 ? y : x), { part: null, fall: Infinity });
          if (best.part && best.fall < now - BETTER) {
            found[rec] = best.part;
            falls.push([now, best.fall]);
          } else {
            left.push(now);
            if (now > 12) silent.push(`${rec} (falls ${now.toFixed(0)} dB)`);
          }
        }
      })
    );
    table[set] = { hash, parts: Object.fromEntries(Object.entries(found).sort((x, y) => x[0].localeCompare(y[0], 'en', { numeric: true }))) };
    const long = Object.values(found).map(([f, t]) => t - f);
    if (!long.length) console.log(`${set}: none of ${Object.keys(loops).length} recordings needs lengthening`);
    else console.log(`${set}: ${long.length} of ${Object.keys(loops).length} recordings are lengthened; their held parts are ${at(long, 0).toFixed(2)} to ${at(long, 0.999).toFixed(2)} s, half over ${at(long, 0.5).toFixed(2)} s`);
    const most = (list, over) => list.filter((v) => v > over).length;
    console.log(`  repeating, they fell over 4 dB in ${most(falls.map((f) => f[0]), 4)} and over 8 in ${most(falls.map((f) => f[0]), 8)}; now ${most(falls.map((f) => f[1]), 4)} and ${most(falls.map((f) => f[1]), 8)}. No better part for ${left.length} (the worst falls ${at([0, ...left], 0.999).toFixed(1)} dB)`);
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
 * Held recordings whose repeating stretch runs on into the end of the bow stroke: a note held on it
 * sagged or fell silent after about 3 s, came back, and did so again every 3 s. The part of each that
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
