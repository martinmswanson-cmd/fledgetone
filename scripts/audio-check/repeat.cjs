// Check that exporting the same song twice gives exactly the same file.
//
//   npx vite --port 5200                 (in another terminal; restart it after editing src/)
//   node scripts/audio-check/repeat.cjs                         (every case below)
//   KEYS=synth node scripts/audio-check/repeat.cjs              (every generated instrument)
//   KEYS=none LONG=all FX=none STARTERS=none node scripts/audio-check/repeat.cjs   (every instrument, long)
//   KEYS=drums,reeseBass FX=none STARTERS=none node scripts/audio-check/repeat.cjs
//   STARTERS=trap,drill THREADS=1 KEYS=none FX=none node scripts/audio-check/repeat.cjs
//
// Each case is rendered RUNS times (default 2) in one page through the app's own export path
// (renderArrangement, master section included), and every render is compared with the first:
// the largest difference between their samples (dBFS; "same" when there is none), where it is and
// where the first is (seconds into the file), and whether the 16-bit WAV files are the same bytes. The cases:
// - KEYS: instruments, each playing a short phrase alone (chords, legato, a range of
//   velocities; every drum of the kit for a kit). "synth", "drums", "sampled" and "all" stand for
//   those kinds in the instrument catalog; "none" for no instruments. Default: synth,drums.
// - LONG: instruments again, each playing a half note (a kit: one drum) every LONG_EVERY bars
//   (default 1) for LONG_BARS bars (default 40: about 80 seconds at 122 BPM), so its voices stop
//   and start again many times well past a minute (a chorus's sweep once stood still between
//   notes for a different time in each export, from about 45 seconds in). LONG_EVERY=3 leaves
//   room for a long release (Wavetable's) to end between notes. Same names as KEYS; default: the
//   KEYS ones.
// - FX: inserts, each switched on alone on a reference instrument (FX_KEY, default reeseBass;
//   the Pump on a kick-led pair; "reverb:hall" and the like: the Reverb in that room, its
//   pre-delay a 1/16 note; "peq:steep" and "peq:tilt": the Pro EQ with steep cuts, with a tilt).
//   Default: every insert, and the Reverb in each of its rooms; "none"
//   for none. LONG_FX: inserts (or "all") the same way under LONG's notes. Default: none.
// - STARTERS: starter songs, their first STARTER_BARS bars (default 8). Default:
//   lofi,latin,celtic,plaza,eastern,lofi+eq,artcoreBreaks ("+eq": with a master EQ on); "none" for none.
//   "lofi:lush" plays the starter through the Lush master reverb; "lofi:shimmer" through the
//   Lush reverb with its shimmer at 0.6 (and "lofi:lush+eq" both).
// THREADS sets how many parts a mix may render in at once (1: in one piece; default: the
// browser's choice). Each line also carries a hash of the render, so two runs of this script (say
// with THREADS=1 and without) can be compared too. PAGES (default 2) also renders every case once
// more in each of that many fresh pages after the first, the cases in the opposite order, and
// checks each comes out as in the first page ("pages": its hashes there): a render mustn't depend
// on what the page made before it (a kernel kept from an earlier copy once changed one).
// It exits with 1 when any case differs. APP_URL overrides http://localhost:5200/. Needs Playwright
// with Chromium.
let playwright;
try { playwright = require('playwright'); } catch { playwright = require('/opt/node22/lib/node_modules/playwright'); }

const APP = process.env.APP_URL || 'http://localhost:5200/';
const RUNS = Math.max(2, Number(process.env.RUNS || 2));
const list = (v, fallback) => (v === undefined || v === '' ? fallback : v === 'none' ? [] : v.split(','));
const INSERTS = ['distortion', 'compressor', 'chorus', 'filter', 'pump', 'lofi', 'gate', 'echo', 'reverb', 'reverb:hall', 'reverb:plate', 'reverb:church', 'reverb:studio', 'human', 'peq', 'peq:steep', 'peq:tilt', 'mbc', 'bassDrive', 'saturate', 'monoLow', 'utility'];

// In the page: build case `c`, render it `runs` times, and compare
const RENDER = async ({ c, runs, threads }) => {
  const ex = await import('/src/audio/exportWav.ts');
  const T = await import('/src/store/timelineTypes.ts');
  const { INSTRUMENTS, isDrumKind } = await import('/src/audio/instrumentCatalog.ts');
  const { DRUM_NOTES } = await import('/src/audio/instruments.ts');
  const { loadSamples } = await import('/src/audio/samplers/samplerManager.ts');
  const { defaultBassDrive } = await import('/src/store/bassTools.ts');
  const sr = 44100;
  const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const name = (m) => NAMES[m % 12] + (Math.floor(m / 12) - 1);
  const track = (id, key, extra = {}) => ({ id, name: id, color: '#888', instrumentKey: key, isMuted: false, isSoloed: false, isArmed: false, volume: -6, pan: 0, eq: { low: 0, mid: 0, high: 0 }, fx: T.defaultTrackFx(), reverbSend: 0.15, delaySend: 0.1, expressive: true, ...extra });
  let n = 0;
  const note = (m, startOffset, duration, velocity) => ({ id: 'n' + n++, note: typeof m === 'number' ? name(m) : m, startOffset, duration, velocity });
  // A phrase over 4 bars (positions in bars): a line up the range, a held chord, legato steps, repeats
  const phrase = (key) => {
    const [lo, hi] = INSTRUMENTS[key].range;
    const mid = Math.round((lo + hi) / 2);
    const out = [];
    for (let i = 0; i < 8; i++) out.push(note(Math.round(lo + ((hi - lo) * i) / 7), i / 8, '8n', 0.5 + 0.06 * i));
    for (const m of [mid - 5, mid, mid + 4]) out.push(note(Math.max(lo, Math.min(hi, m)), 1, '2n', 0.8));
    for (let i = 0; i < 6; i++) out.push(note(Math.max(lo, Math.min(hi, mid - 7 + 2 * i)), 1.5 + i / 16, '8n', 0.7));
    for (let i = 0; i < 8; i++) out.push(note(mid, 2 + i / 8, '16n', 0.3 + 0.08 * i));
    out.push(note(Math.max(lo, mid - 12), 3, '1n', 0.9));
    return out;
  };
  const beat = () => {
    const rows = Object.values(DRUM_NOTES);
    const out = [];
    for (let s = 0; s < 64; s++) {
      if (s % 4 === 0) out.push(note(DRUM_NOTES.kick, s / 16, '16n', 0.9));
      if (s % 8 === 4) out.push(note(DRUM_NOTES.snare, s / 16, '16n', 0.85));
      if (s % 2 === 0) out.push(note(DRUM_NOTES.closedHat, s / 16, '32n', 0.4 + (s % 4) * 0.1));
      out.push(note(rows[s % rows.length], s / 16 + 1 / 32, '16n', 0.35 + (s % 5) * 0.12));
    }
    return out;
  };
  // A half note (a kit: each drum in turn) every c.every bars, the voice stopping and starting again in each gap
  const gaps = (key, bars) => {
    const drums = Object.values(DRUM_NOTES);
    const at = Array.from({ length: Math.ceil(bars / c.every) }, (_, i) => i * c.every);
    if (isDrumKind(key)) return at.map((b, i) => note(drums[i % drums.length], b, '4n', 0.8));
    const [lo, hi] = INSTRUMENTS[key].range;
    return at.map((b) => note(Math.round((lo + hi) / 2), b, '2n', 0.8));
  };
  const clip = (id, trackId, notes, lengthBars = 4) => ({ id, trackId, name: id, startBar: 1, lengthBars, notes, isSelected: false });
  const ON = {
    distortion: { on: true, amount: 0.5 }, compressor: { on: true, threshold: -24, ratio: 4, makeup: 3 }, chorus: { on: true, rate: 1.5, depth: 0.6, mix: 0.5 },
    filter: { on: true, type: 'lowpass', cutoff: 1200, resonance: 2, slope: 24 }, pump: { on: true, depth: 0.7, release: 300, trigger: 'kick' },
    lofi: { on: true, crush: 0.5, tone: 5000, wow: 0.5, mix: 1 }, gate: { on: true, rate: '1/16', depth: 0.9, length: 0.5 },
    echo: { on: true, time: '1/8d', feedback: 0.4, tone: 6000, pingPong: true, mix: 0.35 }, reverb: { on: true, decay: 2.2, preDelay: 20, tone: 9000, mix: 0.3 },
    human: { on: true, timing: 0.5, dynamics: 0.5, pitch: 0.5 }, mbc: { ...T.defaultTrackFx().mbc, on: true },
    peq: { on: true, bands: T.defaultPeqBands().map((b, i) => ({ ...b, on: true, gain: i % 2 ? 6 : -4 })) },
    // Steep cuts (several filters a band) and a tilt (two shelves), eight bands in all
    'peq:steep': { on: true, bands: [{ on: true, type: 'lowcut', freq: 90, gain: 0, q: 0.7071, slope: 48 }, { on: true, type: 'bell', freq: 400, gain: 4, q: 1.5 }, { on: true, type: 'notch', freq: 1200, gain: 0, q: 6 }, { on: true, type: 'highcut', freq: 4000, gain: 0, q: 2, slope: 36 }, { on: true, type: 'lowcut', freq: 40, gain: 0, q: 0.7071, slope: 24 }, { on: true, type: 'bell', freq: 2500, gain: -3, q: 1 }, { on: true, type: 'highshelf', freq: 8000, gain: 2, q: 0.7 }, { on: true, type: 'lowshelf', freq: 150, gain: 2, q: 0.7 }] },
    'peq:tilt': { on: true, bands: [{ on: true, type: 'tilt', freq: 900, gain: 8, q: 1 }, { on: true, type: 'highcut', freq: 9000, gain: 0, q: 0.7071, slope: 24 }] },
    bassDrive: { ...defaultBassDrive(), on: true }, saturate: { on: true, amount: 0.6, mix: 0.7 }, monoLow: { on: true, freq: 150 },
    utility: { on: true, gain: -3, width: 1.6, mono: false, flipL: false, flipR: true, swap: true },
  };

  let song;
  if (c.kind === 'starter') {
    const { createStarter } = await import('/src/store/starters.ts');
    // ("lofi+eq": the starter with a master EQ, steep cuts and a tilt among its bands;
    // "lofi:lush" and "lofi:shimmer": through the Lush master reverb, the second with its shimmer)
    const [head, withEq] = c.id.split('+');
    const [id, room] = head.split(':');
    const p = createStarter(id);
    const eq = { on: true, bands: [{ on: true, type: 'lowcut', freq: 35, gain: 0, q: 0.7071, slope: 24 }, { on: true, type: 'tilt', freq: 1000, gain: -2.5, q: 1 }, { on: true, type: 'bell', freq: 3000, gain: -2, q: 2 }, { on: true, type: 'highcut', freq: 17000, gain: 0, q: 0.7071, slope: 48 }] };
    const master = withEq === 'eq' ? { ...T.normalizeMasterSettings(p.master), eq } : p.master;
    const fx = p.masterFx ?? T.DEFAULT_MASTER_FX;
    const masterFx = room === 'lush' ? { ...fx, roomStyle: 'lush' } : room === 'shimmer' ? { ...fx, roomStyle: 'lush', shimmer: 0.6 } : fx;
    song = { tracks: p.tracks, clips: p.clips, bpm: p.bpm, tempoPoints: p.tempoPoints, swing: p.swing ?? 0, startBar: 1, endBar: 1 + c.bars, masterFx, master, ...(p.meter ? { meter: p.meter } : {}) };
  } else if (c.kind === 'insert') {
    const [fxKey, room] = c.fx.split(':');
    const t = track('t', c.key, { fx: { ...T.defaultTrackFx(), [fxKey]: ON[c.fx] ?? (room ? { ...ON[fxKey], roomStyle: room, preSync: '1/16' } : ON[fxKey]) } });
    const tracks = [t];
    const clips = [clip('c', 't', c.bars ? gaps(c.key, c.bars) : isDrumKind(c.key) ? beat() : phrase(c.key), c.bars || 4)];
    // The Pump follows a kit's kick
    if (c.fx === 'pump') {
      tracks.push(track('k', 'drums'));
      clips.push(clip('ck', 'k', beat()));
    }
    song = { tracks, clips, bpm: c.bars ? 122 : 120, swing: 0, startBar: 1, endBar: 1 + (c.bars || 4), masterFx: T.DEFAULT_MASTER_FX, master: T.defaultMasterSettings() };
  } else if (c.kind === 'long') {
    song = { tracks: [track('t', c.key)], clips: [clip('c', 't', gaps(c.key, c.bars), c.bars)], bpm: 122, swing: 0, startBar: 1, endBar: 1 + c.bars, masterFx: T.DEFAULT_MASTER_FX, master: T.defaultMasterSettings() };
  } else {
    song = { tracks: [track('t', c.key)], clips: [clip('c', 't', isDrumKind(c.key) ? beat() : phrase(c.key))], bpm: 120, swing: 0.2, startBar: 1, endBar: 5, masterFx: T.DEFAULT_MASTER_FX, master: T.defaultMasterSettings() };
  }
  for (const t of song.tracks) await loadSamples(t.instrumentKey).catch(() => {});
  const hashOf = async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].slice(0, 6).map((b) => b.toString(16).padStart(2, '0')).join('');
  const renders = [];
  for (let r = 0; r < runs; r++) {
    const a = await ex.renderArrangement({ ...song, ending: 'ringOut', sampleRate: sr, threads });
    const channels = ex.channelsOf(a).map((ch) => ch.slice());
    const wav = new Uint8Array(await ex.encodeChannels(channels, sr, 16).arrayBuffer());
    const all = new Float32Array(channels.reduce((s, ch) => s + ch.length, 0));
    channels.reduce((at, ch) => (all.set(ch, at), at + ch.length), 0);
    renders.push({ channels, wav, hash: await hashOf(all.buffer) });
  }
  const first = renders[0];
  let worst = 0, worstAt = -1, firstAt = Infinity, sameWav = true, sameLength = true;
  for (const r of renders.slice(1)) {
    if (r.channels[0].length !== first.channels[0].length) sameLength = false;
    for (let ch = 0; ch < first.channels.length; ch++) {
      const a = first.channels[ch], b = r.channels[ch];
      for (let i = 0; i < Math.min(a.length, b.length); i++) {
        const d = Math.abs(a[i] - b[i]);
        if (d > 0 && i < firstAt) firstAt = i;
        if (d > worst) [worst, worstAt] = [d, i];
      }
    }
    sameWav &&= r.wav.length === first.wav.length && r.wav.every((v, i) => v === first.wav[i]);
  }
  let peak = 0;
  for (const ch of first.channels) for (const v of ch) peak = Math.max(peak, Math.abs(v));
  const at = (i) => Math.round((i / sr) * 1000) / 1000;
  return { maxDiffDb: worst ? Math.round(200 * Math.log10(worst)) / 10 : null, ...(worst ? { firstAt: at(firstAt), worstAt: at(worstAt) } : {}), sameWav, sameLength, peakDb: Math.round(200 * Math.log10(peak || 1e-10)) / 10, hashes: renders.map((r) => r.hash) };
};

const PAGES = Math.max(1, Number(process.env.PAGES || 2));
/** LONG's notes: how many bars, and every how many bars a note starts */
const LONG = { bars: Number(process.env.LONG_BARS || 40), every: Math.max(1, Number(process.env.LONG_EVERY || 1)) };

(async () => {
  const browser = await playwright.chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const openPage = async () => {
  const page = await (await browser.newContext()).newPage();
  // gleitz.github.io is the same files as the repository's gh-pages branch, which some networks reach when the site isn't
  for (const [re, base] of [[/tonejs\.github\.io\/audio\/(.+)$/, 'https://raw.githubusercontent.com/Tonejs/audio/master/'], [/gleitz\.github\.io\/midi-js-soundfonts\/(.+)$/, 'https://raw.githubusercontent.com/gleitz/midi-js-soundfonts/gh-pages/']]) {
    await page.route(re, async (r) => {
      try {
        const response = await r.fetch({ url: base + r.request().url().match(re)[1] });
        return r.fulfill({ response, headers: { ...response.headers(), 'access-control-allow-origin': '*' } });
      } catch { return r.abort(); }
    });
  }
  page.on('pageerror', (e) => console.log('[pageerror]', e.message, (e.stack || '').split('\n').slice(1, 5).join(' | ')));
  page.on('console', (m) => { if (m.type() === 'error') console.log('[page]', m.text().slice(0, 300)); });
  await page.addInitScript(() => localStorage.setItem('bosBeatbox.welcomeSeen', 'true'));
  await page.goto(APP, { waitUntil: 'networkidle' });
  page.setDefaultTimeout(1800000);
  return page;
  };
  const page = await openPage();

  const catalog = await page.evaluate(async () => {
    const { INSTRUMENTS, INSTRUMENT_KEYS } = await import('/src/audio/instrumentCatalog.ts');
    return INSTRUMENT_KEYS.map((k) => ({ key: k, kind: INSTRUMENTS[k].kind }));
  });
  const expand = (names) => [...new Set(names.flatMap((k) => (['synth', 'drums', 'sampled'].includes(k) ? catalog.filter((i) => i.kind === k).map((i) => i.key) : k === 'all' ? catalog.filter((i) => ['synth', 'drums', 'sampled'].includes(i.kind)).map((i) => i.key) : [k])))];
  const keys = expand(list(process.env.KEYS, ['synth', 'drums']));
  const fxKey = process.env.FX_KEY || 'reeseBass';
  const cases = [
    ...keys.map((key) => ({ kind: 'instrument', key, label: key })),
    ...(process.env.LONG === undefined ? keys : expand(list(process.env.LONG, []))).map((key) => ({ kind: 'long', key, ...LONG, label: `long:${key}` })),
    ...list(process.env.FX, INSERTS).map((fx) => ({ kind: 'insert', key: fxKey, fx, label: `${fxKey}+${fx}` })),
    ...list(process.env.LONG_FX, []).flatMap((fx) => (fx === 'all' ? INSERTS : [fx])).map((fx) => ({ kind: 'insert', key: fxKey, fx, ...LONG, label: `long:${fxKey}+${fx}` })),
    ...list(process.env.STARTERS, ['lofi', 'latin', 'celtic', 'plaza', 'eastern', 'lofi+eq', 'artcoreBreaks']).map((id) => ({ kind: 'starter', id, bars: Number(process.env.STARTER_BARS || 8), label: `starter:${id}` })),
  ];
  const threads = process.env.THREADS ? Number(process.env.THREADS) : undefined;
  const results = new Map();
  for (const c of cases) {
    try {
      results.set(c.label, await page.evaluate(RENDER, { c, runs: RUNS, threads }));
    } catch (e) {
      results.set(c.label, { error: String(e.message || e).slice(0, 300) });
    }
  }
  // Fresh pages, the cases the other way round: each render as in the first page
  const pages = new Map(cases.map((c) => [c.label, []]));
  for (let p = 1; p < PAGES; p++) {
    const fresh = await openPage();
    for (const c of [...cases].reverse()) {
      try {
        pages.get(c.label).push((await fresh.evaluate(RENDER, { c, runs: 1, threads })).hashes[0]);
      } catch (e) {
        pages.get(c.label).push(`error: ${String(e.message || e).slice(0, 100)}`);
      }
    }
    await fresh.close();
  }
  let differs = 0;
  for (const c of cases) {
    const r = results.get(c.label);
    if (r.error) {
      differs++;
      console.log(JSON.stringify({ case: c.label, error: r.error }));
      continue;
    }
    const others = pages.get(c.label);
    const same = r.maxDiffDb === null && r.sameWav && r.sameLength && others.every((h) => h === r.hashes[0]);
    if (!same) differs++;
    console.log(JSON.stringify({ case: c.label, same, ...r, ...(others.length ? { pages: others } : {}) }));
  }
  console.log(`${cases.length - differs} of ${cases.length} cases render the same every time`);
  await browser.close();
  process.exit(differs ? 1 : 0);
})();
