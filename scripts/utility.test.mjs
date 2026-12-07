// The Utility insert (src/audio/effects/utility.ts): its matrix (trim, width, mono, polarity, swap),
// how a saved one is read back (store/timelineTypes.ts normalizeUtility), that a split render may
// copy it (renderParts.ts) and that an agent can set it (agent/ops.ts). And the plugin browser's
// Essentials shelf (store/essentials.ts): every entry is a plugin in every build. Run with `npm test`.
import { register } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';

// The app imports its own modules without the .ts extension (Vite resolves them); do the same here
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

const { utilityMatrix } = await import('../src/audio/effects/utility.ts');
const T = await import('../src/store/timelineTypes.ts');
const rp = await import('../src/audio/renderParts.ts');
const { ESSENTIALS, essentialEntries } = await import('../src/store/essentials.ts');
const { PLUGIN_FAMILIES } = await import('../src/audio/plugins/pluginCatalog.ts');

const U = (patch = {}) => ({ ...T.DEFAULT_UTILITY, on: true, ...patch });
/** The Utility on one stereo sample */
const play = (u, l, r) => {
  const m = utilityMatrix(u);
  return [m.ll * l + m.rl * r, m.lr * l + m.rr * r];
};
const close = (a, b, msg) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-12, `${msg}: ${a} vs ${b}`));

test('utility: at its defaults it passes the sound through exactly', () => {
  assert.deepEqual(utilityMatrix(U()), { ll: 1, rl: 0, lr: 0, rr: 1 });
  assert.deepEqual(play(U(), 0.3, -0.7), [0.3, -0.7]);
});

test('utility: the trim, the width by mid and side, and mono', () => {
  close(play(U({ gain: 6 }), 0.5, 0.25), [0.5 * 10 ** 0.3, 0.25 * 10 ** 0.3], 'gain');
  // Width scales the side and keeps the middle: L = M + wS, R = M - wS
  for (const w of [0, 0.5, 1.6, 2]) {
    const [l, r] = play(U({ width: w }), 0.9, 0.1);
    close([(l + r) / 2, (l - r) / 2], [0.5, 0.4 * w], `width ${w}`);
  }
  // Mono is width 0 whatever the width says; a sound in the middle keeps its level
  close(play(U({ width: 1.8, mono: true }), 1, 0), [0.5, 0.5], 'mono');
  close(play(U({ mono: true }), 0.4, 0.4), [0.4, 0.4], 'mono centre');
});

test('utility: polarity per side, then the swap, then the width', () => {
  close(play(U({ flipL: true }), 0.3, 0.2), [-0.3, 0.2], 'flip left');
  close(play(U({ flipR: true }), 0.3, 0.2), [0.3, -0.2], 'flip right');
  close(play(U({ swap: true }), 0.3, 0.2), [0.2, 0.3], 'swap');
  // Flip the left, swap: the flipped left comes out on the right
  close(play(U({ flipL: true, swap: true }), 0.3, 0.2), [0.2, -0.3], 'flip then swap');
  // A side flipped in a mono sound cancels it when folded to mono (as it does on a phone)
  close(play(U({ flipR: true, mono: true }), 0.5, 0.5), [0, 0], 'cancels in mono');
  // The whole chain against doing each step in turn
  const u = U({ gain: -3, width: 1.6, flipR: true, swap: true });
  const g = 10 ** (-3 / 20);
  const [a, b] = [-0.25, 0.8]; // (polarity, then swapped)
  const [m, s] = [(a + b) / 2, ((a - b) / 2) * 1.6];
  close(play(u, 0.8, 0.25), [g * (m + s), g * (m - s)], 'in turn');
});

test('utility: a saved one is read back in range; songs without one stay without', () => {
  const fx = T.normalizeTrackFx(T.defaultTrackFx());
  assert.ok(!('utility' in fx), 'absent stays absent');
  assert.equal(T.normalizeUtility(undefined), undefined);
  assert.deepEqual(T.normalizeUtility({ on: true, gain: 99, width: -1, mono: 'yes', flipL: true }), { on: true, gain: 24, width: 0, mono: false, flipL: true, flipR: false, swap: false });
  assert.deepEqual(T.normalizeUtility('rubbish'), { ...T.DEFAULT_UTILITY });
  const kept = T.normalizeTrackFx({ ...T.defaultTrackFx(), utility: { on: true, gain: -4.5, width: 1.6, mono: false, flipL: false, flipR: true, swap: true } });
  assert.deepEqual(kept.utility, { on: true, gain: -4.5, width: 1.6, mono: false, flipL: false, flipR: true, swap: true });
  // Again gives the same
  assert.deepEqual(T.normalizeTrackFx(JSON.parse(JSON.stringify(kept))), kept);
});

test('utility: linear, so a bus or return with it on can be copied into the parts of a split render', () => {
  const bus = { fx: { ...T.defaultTrackFx(), utility: U({ width: 1.6, flipL: true }) } };
  assert.equal(rp.isNonLinearMix(bus), false);
});

test('utility: an agent can switch it on and set it, with its ranges listed', async () => {
  const { applyOps, INSERT_NAMES } = await import('../src/agent/ops.ts');
  const { listInserts } = await import('../src/agent/catalog.ts');
  const { createStarter } = await import('../src/store/starters.ts');
  assert.ok(INSERT_NAMES.includes('utility'));
  const listed = listInserts('utility')[0].settings;
  assert.deepEqual([listed.gain.min, listed.gain.max, listed.width.min, listed.width.max, listed.swap.default], [-24, 24, 0, 2, false]);
  const song = createStarter('lofi');
  const id = song.tracks[0].id;
  const out = applyOps(song, { opsVersion: 1, ops: [{ op: 'set_insert', trackId: id, insert: 'utility', settings: { on: true, width: 3, flipR: true } }] }, { idBase: 'u' });
  assert.ok(out.ok, JSON.stringify(out.errors));
  assert.deepEqual(out.song.tracks[0].fx.utility, { ...T.DEFAULT_UTILITY, on: true, width: 2, flipR: true });
  assert.equal(out.warnings.length, 1);
  assert.match(out.warnings[0], /Utility width 3 is out of range: set to 2/);
  // The change is said in words, never the file's keys
  const said = out.diff.changes.map((c) => c.text).join(' ');
  assert.doesNotMatch(said, /\bflipR\b|\butility\b/);
});

test('essentials: every entry is a built-in plugin in every build (none GPL), each listed once', () => {
  const found = essentialEntries(PLUGIN_FAMILIES);
  assert.deepEqual(
    found.map((e) => e.key),
    ESSENTIALS.map((e) => e.key)
  );
  for (const e of found) {
    assert.equal(e.family.gpl, false, `${e.key} must not be a GPL plugin`);
    assert.ok(!e.info.instrument, `${e.key} is an effect`);
  }
  assert.equal(new Set(ESSENTIALS.map((e) => e.key)).size, ESSENTIALS.length);
  assert.equal(new Set(ESSENTIALS.map((e) => e.role)).size, ESSENTIALS.length);
  // Named for what they do: no family's name in a role or its line
  for (const e of found) {
    const words = `${e.essential.role} ${e.essential.about}`.toLowerCase();
    for (const n of [e.family.label, e.family.family, e.family.family.split('-')[0]]) assert.ok(!new RegExp(`\\b${n.toLowerCase()}\\b`).test(words), `${e.essential.role}: names ${n}`);
  }
  // A missing family is left out rather than breaking the shelf
  assert.equal(essentialEntries(PLUGIN_FAMILIES.filter((f) => f.family !== 'mda')).length, ESSENTIALS.filter((e) => !e.key.startsWith('mda/')).length);
});
