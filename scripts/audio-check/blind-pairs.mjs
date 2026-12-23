// Blind listening pairs from any song files: the before and after of a change to a song, a starter
// or the engine, matched in loudness (review.mjs has how, and the folder it makes).
//
//   node scripts/audio-check/blind-pairs.mjs pairs.json --out <new folder>
//
// pairs.json: { "bars": "9-12", "leadIn": 1, "pairs": [{ "question": "...", "a": side, "b": side }, ...] }
// A side is { "project": "song.fledgetone.json", "label": "what it is", "solo": "<track id>",
// "bars": "1-16" }: solo and bars are optional (a pair's own "bars" comes before the file's), and
// project is a path from pairs.json's folder. With leadIn, every song is rendered from that bar and
// cut to its bars, so notes held from before them and the rooms are there (review.mjs renderAll). Both sides of a pair must be of the same bars, and
// both a solo or both a mix, so the change asked about is the only difference. The labels go in
// the key, never in the blind folder; a question should not give the change away.
import fs from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { cli, csv, madeFrom, newFolder, renderAll, to, writeBlind } from './review.mjs';
import { soloed } from './kit-compare.mjs';

/** The spec's pairs with every side's bars filled in, or an error saying what is wrong with it. */
export function readPairs(spec) {
  if (!Array.isArray(spec?.pairs) || !spec.pairs.length) throw new Error('no pairs in the file');
  return spec.pairs.map((p, i) => {
    const where = `pair ${i + 1}`;
    if (!p.question) throw new Error(`${where} has no question`);
    const [a, b] = [p.a, p.b].map((s) => {
      if (!s?.project || !s.label) throw new Error(`${where}: each side needs a project and a label`);
      return { ...s, bars: s.bars ?? p.bars ?? spec.bars };
    });
    if (a.bars !== b.bars) throw new Error(`${where} compares bars ${a.bars} with ${b.bars}`);
    if (!a.solo !== !b.solo) throw new Error(`${where} compares a solo with a mix`);
    return { id: i + 1, question: p.question, a, b };
  });
}

async function main() {
  const [file, ...rest] = process.argv.slice(2);
  if (!file || rest[0] !== '--out' || !rest[1]) {
    console.error('usage: node scripts/audio-check/blind-pairs.mjs pairs.json --out <new folder>');
    process.exit(2);
  }
  const out = resolve(rest[1]);
  const spec = JSON.parse(fs.readFileSync(file, 'utf8'));
  const pairs = readPairs(spec);
  const dir = newFolder(out);
  // Each song, solo and stretch once, however many pairs it is in
  const sides = new Map();
  for (const s of pairs.flatMap((p) => [p.a, p.b])) {
    const id = JSON.stringify([s.project, s.solo, s.bars]);
    if (!sides.has(id)) sides.set(id, { ...s, name: `${String(sides.size + 1).padStart(2, '0')}-${basename(s.project).replace(/(\.fledgetone)?\.json$/, '')}-${s.solo ? 'solo' : 'mix'}` });
    s.key = id;
  }
  const list = [...sides.values()];
  for (const project of new Set(list.map((s) => resolve(dirname(file), s.project)))) await cli(['check', project]);
  const { results, browser } = await renderAll(
    list.map((s) => {
      const song = JSON.parse(fs.readFileSync(resolve(dirname(file), s.project), 'utf8'));
      const project = join(dir.projects, `${s.name}.fledgetone.json`);
      if (s.solo && !song.tracks.some((t) => t.id === s.solo)) throw new Error(`${s.project} has no track "${s.solo}"`);
      fs.writeFileSync(project, JSON.stringify(s.solo ? soloed(song, s.solo) : song, null, 1));
      return { project, bars: s.bars, out: join(dir.raw, `${s.name}.wav`), leadIn: spec.leadIn };
    })
  );
  const at = new Map([...sides.keys()].map((id, i) => [id, i]));
  const side = (s) => {
    const r = results[at.get(s.key)];
    return { channels: r.channels, sampleRate: r.sampleRate, label: s.label, bars: s.bars, raw: basename(r.path), rawLufs: r.lufs, rawTruePeakDbtp: r.truePeakDbtp };
  };
  writeBlind(out, pairs.map((p) => ({ ...p, a: side(p.a), b: side(p.b) })));
  const table = csv([['file', 'what', 'bars', 'lufs', 'true peak dbtp', 'crest db', 'notes'], ...list.map((s, i) => [basename(results[i].path), s.label, s.bars, to(results[i].lufs), to(results[i].truePeakDbtp), to(results[i].crestDb), results[i].notes.join(' ')])]);
  fs.writeFileSync(join(out, 'levels.csv'), table);
  fs.writeFileSync(join(out, 'about.json'), `${JSON.stringify({ command: `node scripts/audio-check/blind-pairs.mjs ${process.argv.slice(2).join(' ')}`, ...(await madeFrom()), browser }, null, 2)}\n`);
  console.log(table);
  console.log(`Blind pairs in ${join(out, 'blind')}. Awaiting a listener: the numbers don't say which is better.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  await main().catch((e) => {
    console.error(`blind-pairs: ${e.message}`);
    process.exit(1);
  });
