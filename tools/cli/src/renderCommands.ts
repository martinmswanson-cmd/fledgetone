/**
 * `fledgetone render` and `fledgetone listen`: a song file rendered to WAV or MP3 (or its stems),
 * or bars of it rendered and measured (a listen report, or a before-and-after with a suggestion),
 * in a headless browser by the app's own export path (browserRender.ts, src/runtime/render.ts).
 * When asked, a listen also hears the sound (its character in words, pictures written to a folder,
 * close-ups at bars and beats, a comparison with another sound or a saved hearing, a saved hearing).
 * The agent helper's render_file and listen with a file use the same functions (renderSongFile,
 * listenSongFile). Arguments are checked before any browser starts (renderPlan, listenPlan).
 */
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import type { ProjectSnapshot } from '../../../src/store/project';
import { audibleIds } from '../../../src/store/buses';
import { barToSeconds } from '../../../src/audio/tempoMap';
import { classifySuggestion, parseSuggestionFile } from '../../../src/agent/suggestion';
import { applyOps, checkOpsShape, OPS_VERSION } from '../../../src/agent/ops';
import { tooLongToHear, type KeptPicture, type ListenComparison, type ListenReport } from '../../../src/agent/listenReport';
import { HEARING_FILE, type SavedHearing } from '../../../src/audio/hearing/hearingOf';
import { readJson, readSong, sameFile, writeFileSafe } from './files';
import { withRenderer, type BrowserOptions, type RenderSession } from './browserRender';
import { printOut } from './print';
import { barRange, loudnessText, sayLeftOut, suggestionIdBase } from './commands';
import { againstFrom, againstInPage, browserOptions, hearingFlags, hearingLines, takePictures, UsageError, withoutGrids, writeSavedHearing, type AgainstSound, type Flags, type WrittenPicture } from './hearingCommands';

export { browserOptions } from './hearingCommands';
import { maxOf } from '../../../src/support/minMax';
import { isNativeUrl } from '../../../src/audio/plugins/nativeAddress';

const say = printOut;
const r1 = (v: number | null) => (v === null ? '-' : (Math.round(v * 10) / 10).toFixed(1));
const clock = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
/** Song bars [from, to) as a person counts them: "bars 9 to 16" (the end included), or with the end said where it isn't a whole bar. */
export const barsText = (from: number, to: number) =>
  Number.isInteger(from) && Number.isInteger(to) ? (to - from === 1 ? `Bar ${from}` : `Bars ${from} to ${to - 1}`) : `Bars ${from} to ${to} (${to} not included)`;
const signed = (v: number | null) => (v === null ? '-' : `${v > 0 ? '+' : ''}${r1(v)}`);

/** The rates and bit depths offered (as Export: 88.2 and 96 kHz for WAV only). */
export const RATES = [44100, 48000, 88200, 96000] as const;
export const BITS = { '16': 16, '24': 24, '32': 32, '32f': 32 } as const;

/** What a render file holds, by its extension. */
export function audioFormatOf(path: string): 'wav' | 'mp3' | null {
  const ext = extname(path).toLowerCase();
  return ext === '.wav' ? 'wav' : ext === '.mp3' ? 'mp3' : null;
}

/** Where the music ends: the end of the last clip on a track that sounds (bar 1: nothing). */
export function songEndBar(song: Pick<ProjectSnapshot, 'tracks' | 'clips'>): number {
  const ids = audibleIds(song.tracks);
  return maxOf(1, song.clips.filter((c) => ids.has(c.trackId)).map((c) => c.startBar + c.lengthBars));
}

/** Seconds from bar `from` to bar `to` of a song. */
export const secondsBetween = (song: Pick<ProjectSnapshot, 'bpm' | 'tempoPoints'>, from: number, to: number) => {
  const tempo = { bpm: song.bpm, points: song.tempoPoints ?? [] };
  return barToSeconds(to, tempo) - barToSeconds(from, tempo);
};

export interface RenderPlan {
  song: string;
  /** The mixdown's file and format (none: stems only). */
  out?: { path: string; format: 'wav' | 'mp3' };
  /** The stems' folder and format. */
  stems?: { dir: string; format: 'wav' | 'mp3' };
  fromBar?: number;
  toBar?: number;
  sampleRate: (typeof RATES)[number];
  bitDepth: 16 | 24 | 32;
  /** A loudness target, false for none, undefined for the song's own (as Export). */
  target?: string | false;
  overwrite: boolean;
}

/** `render`'s arguments, checked (nothing is rendered or written here). */
export function renderPlan(args: string[], flags: Flags): RenderPlan {
  const song = args[0];
  if (!song) throw new UsageError('missing the song file');
  const out = typeof flags.o === 'string' ? flags.o : undefined;
  const stemsDir = typeof flags.stems === 'string' ? flags.stems : undefined;
  if (!out && !stemsDir) throw new UsageError('missing the file to write (-o song.wav or song.mp3), or --stems <folder>');
  if (args.length > 1) throw new UsageError(`render takes one song (got ${args.length})`);
  let format: 'wav' | 'mp3' | undefined;
  if (typeof flags.format === 'string') {
    if (flags.format !== 'wav' && flags.format !== 'mp3') throw new UsageError('--format takes wav or mp3');
    format = flags.format;
  }
  let outPlan: RenderPlan['out'];
  if (out) {
    const f = audioFormatOf(out);
    if (!f) throw new UsageError(`-o ${out}: give a .wav or .mp3 file`);
    if (format && format !== f) throw new UsageError(`-o ${out} is ${f.toUpperCase()}, but --format says ${format}`);
    if (sameFile(out, song)) throw new UsageError(`-o ${out} is the song itself`);
    if (existsSync(out) && !flags.overwrite) throw new UsageError(`${out} already exists: give another file, or --overwrite`);
    outPlan = { path: out, format: f };
  }
  const rate = flags.rate === undefined ? 44100 : Number(flags.rate);
  if (!(RATES as readonly number[]).includes(rate)) throw new UsageError(`--rate takes ${RATES.join(', ')}`);
  const fmt = outPlan?.format ?? format ?? 'wav';
  if (rate > 48000 && (fmt === 'mp3' || (format ?? 'wav') === 'mp3')) throw new UsageError('MP3 stops at 48000 Hz: --rate 88200 and 96000 are for WAV');
  const bitsText = flags.bits === undefined ? '24' : String(flags.bits);
  if (!Object.hasOwn(BITS, bitsText)) throw new UsageError('--bits takes 16, 24 or 32f (32-bit float)');
  if (flags.bits !== undefined && fmt === 'mp3' && !stemsDir) throw new UsageError('--bits is for WAV files');
  let stems: RenderPlan['stems'];
  if (stemsDir) {
    if (existsSync(stemsDir) && !statSync(stemsDir).isDirectory()) throw new UsageError(`--stems ${stemsDir} isn't a folder`);
    stems = { dir: stemsDir, format: format ?? outPlan?.format ?? 'wav' };
  }
  let target: RenderPlan['target'];
  if (typeof flags.target === 'string') target = flags.target === 'none' || flags.target === 'off' ? false : flags.target;
  const range = typeof flags.bars === 'string' ? barRange(flags.bars) : {};
  return { song, ...(outPlan ? { out: outPlan } : {}), ...(stems ? { stems } : {}), ...range, sampleRate: rate as RenderPlan['sampleRate'], bitDepth: BITS[bitsText as keyof typeof BITS], ...(target !== undefined ? { target } : {}), overwrite: flags.overwrite === true };
}

/** What the page's renderSong gives back (see src/runtime/render.ts). */
export interface RenderResult {
  song: string;
  range: { fromBar: number; toBar: number };
  format: 'wav' | 'mp3';
  sampleRate: number;
  bitDepth: number | null;
  ending: string;
  target: { id: string; lufs: number } | null;
  seconds: number;
  lufs: number | null;
  truePeakDbtp: number | null;
  files: Array<{ name: string; id: string; bytes: number; track?: { id: string; name: string } }>;
  notes: string[];
}

/**
 * Why this song can't be rendered here, or null: it plays plugins installed on the computer (VST3),
 * which only the Fledgetone desktop app plays (this helper renders in a browser, which can't). Said
 * up front, by name, rather than as a failed render.
 */
export function computerPluginWhy(song: Pick<ProjectSnapshot, 'tracks'>): string | null {
  const names = song.tracks.filter((t) => !t.isMuted && t.plugin && isNativeUrl(t.plugin.url)).map((t) => `"${t.name}" (${t.plugin!.name})`);
  if (!names.length) return null;
  return `${names.join(', ')} ${names.length === 1 ? 'plays a plugin' : 'play plugins'} installed on the computer, which only the Fledgetone desktop app plays: a song file can't be rendered here with ${names.length === 1 ? 'it' : 'them'}. Open the song in the desktop app and listen there (connect_studio), or mute ${names.length === 1 ? 'that track' : 'those tracks'} to hear the rest.`;
}

/**
 * Render a song file: its mixdown to `out` and/or its stems into a folder (writes checked first:
 * plain files only, nothing overwritten unless `overwrite`). Returns what was rendered, with the
 * files written in place of the page's ids.
 */
export async function renderSongFile(plan: RenderPlan, browser: BrowserOptions): Promise<{ mix?: RenderResult; stems?: RenderResult; written: string[] }> {
  const song = readSong(plan.song);
  const raw = readJson(plan.song);
  const end = songEndBar(song);
  if (end <= 1) throw new UsageError(`${basename(plan.song)} has no clips on a track that sounds: there's nothing to render`);
  const plugins = computerPluginWhy(song);
  if (plugins) throw new UsageError(plugins);
  if (plan.stems) mkdirSync(plan.stems.dir, { recursive: true });
  const range = plan.fromBar !== undefined ? { fromBar: plan.fromBar, toBar: plan.toBar } : {};
  const common = { ...range, sampleRate: plan.sampleRate, bitDepth: plan.bitDepth, ...(plan.target !== undefined ? { target: plan.target } : {}) };
  const written: string[] = [];
  return withRenderer(browser, async (session) => {
    const out: { mix?: RenderResult; stems?: RenderResult; written: string[] } = { written };
    if (plan.out) {
      const res = await session.call<RenderResult>('renderSong', raw, { ...common, format: plan.out.format });
      if (existsSync(plan.out.path) && !plan.overwrite) throw new UsageError(`${plan.out.path} already exists: give another file, or --overwrite`);
      writeFileSafe(plan.out.path, await session.take(res.files[0].id, res.files[0].bytes));
      written.push(plan.out.path);
      out.mix = { ...res, files: [{ ...res.files[0], name: plan.out.path }] };
    }
    if (plan.stems) {
      const res = await session.call<RenderResult>('renderSong', raw, { ...common, format: plan.stems.format, stems: true });
      const paths = res.files.map((f) => join(plan.stems!.dir, f.name));
      const there = paths.filter((p) => existsSync(p));
      if (there.length && !plan.overwrite) throw new UsageError(`${there.map((p) => basename(p)).join(', ')} already ${there.length === 1 ? 'exists' : 'exist'} in ${plan.stems.dir}: give another folder, or --overwrite`);
      const files = [];
      for (const [i, f] of res.files.entries()) {
        writeFileSafe(paths[i], await session.take(f.id, f.bytes));
        written.push(paths[i]);
        files.push({ ...f, name: paths[i] });
      }
      out.stems = { ...res, files };
    }
    return out;
  });
}

function renderText(r: RenderResult): string[] {
  const what = r.format === 'wav' ? `${r.sampleRate / 1000} kHz ${r.bitDepth === 32 ? '32-bit float' : `${r.bitDepth}-bit`} WAV` : `${r.sampleRate / 1000} kHz MP3 (320 kb/s)`;
  const lines = r.files.map((f) => `Wrote ${f.name}${f.track ? ` (${f.track.name})` : ''}`);
  lines.push(
    `${barsText(r.range.fromBar, r.range.toBar)}: ${clock(r.seconds)}, ${what}${r.lufs !== null ? `, ${r1(r.lufs)} LUFS` : ''}${r.truePeakDbtp !== null ? `, peak ${r1(r.truePeakDbtp)} dBTP` : ''}${r.target ? `, matched to ${r.target.lufs} LUFS (${r.target.id})` : ''}.`
  );
  return [...lines, ...r.notes];
}

export async function render(args: string[], flags: Flags): Promise<number> {
  const plan = renderPlan(args, flags);
  sayLeftOut(readSong(plan.song));
  const result = await renderSongFile(plan, browserOptions(flags));
  if (flags.json) say(JSON.stringify({ ...(result.mix ? { mix: result.mix } : {}), ...(result.stems ? { stems: result.stems } : {}), written: result.written }, null, 2));
  else {
    if (result.mix) say(renderText(result.mix).join('\n'));
    if (result.stems) say(renderText(result.stems).join('\n'));
  }
  return 0;
}

export interface ListenPlan {
  song: string;
  fromBar?: number;
  toBar?: number;
  perTrack: boolean;
  /** A suggestion (or plain ops) to hear the song with, before and after. */
  suggestion?: string;
  ops?: string;
  force: boolean;
  /** The hearing options (each only when given): the sound in words, the pictures' folder, close-ups at bars and quarter beats, another sound to read it against, the file to save it in. */
  sound?: true;
  pictures?: string;
  closeBars?: Array<{ bar: number; beat: number }>;
  /** Each close-up as it was typed (for messages). */
  closeTexts?: string[];
  against?: string;
  againstFromSeconds?: number;
  againstToSeconds?: number;
  save?: string;
}

/** A bar, or a bar and its quarter beat: `9` (bar 9, beat 1) or `9.3` (bar 9, beat 3). */
function closeBar(text: string): { bar: number; beat: number } {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(text);
  const bar = m ? Number(m[1]) : NaN;
  const beat = m?.[2] === undefined ? 1 : Number(m[2]);
  if (!m || bar < 1 || !(beat >= 1 && beat <= 4)) throw new UsageError(`--close ${text}: give a bar, or a bar and its quarter beat (1 to 4), like 9 or 9.3`);
  return { bar, beat };
}

export function listenPlan(args: string[], flags: Flags): ListenPlan {
  const song = args[0];
  if (!song) throw new UsageError('missing the song file');
  if (args.length > 1) throw new UsageError(`listen takes one song (got ${args.length}); a suggestion goes with --suggestion`);
  if (typeof flags.suggestion === 'string' && typeof flags.ops === 'string') throw new UsageError('give --suggestion or --ops, not both');
  const range = typeof flags.bars === 'string' ? barRange(flags.bars) : {};
  const closeTexts = Array.isArray(flags.close) ? flags.close : typeof flags.close === 'string' ? [flags.close] : [];
  const closeBars = closeTexts.map(closeBar);
  const { sound, ...hearing } = hearingFlags(flags, closeBars.length);
  return {
    song,
    ...range,
    perTrack: flags['per-track'] === true,
    ...(typeof flags.suggestion === 'string' ? { suggestion: flags.suggestion } : {}),
    ...(typeof flags.ops === 'string' ? { ops: flags.ops } : {}),
    force: flags.force === true,
    ...(sound ? { sound } : {}),
    ...hearing,
    ...(closeBars.length ? { closeBars, closeTexts } : {}),
  };
}

/** The ops to listen with, from a suggestion file (refused if it's out of date or for another song, unless `force`) or an ops file. */
export function opsToHear(song: ProjectSnapshot, plan: { suggestion?: string; ops?: string; force?: boolean }, read: (path: string) => unknown = readJson): { ops: unknown[]; idBase: string; title?: string } | null {
  if (plan.suggestion) {
    let s;
    try {
      s = parseSuggestionFile(read(plan.suggestion));
    } catch (err) {
      throw new UsageError(`${plan.suggestion}: ${(err as Error).message}`);
    }
    if (!plan.force) {
      if (s.songId && song.songId && s.songId !== song.songId) throw new UsageError(`${basename(plan.suggestion)} was made for another song (--force hears it anyway)`);
      const fresh = classifySuggestion({ touchedHashes: s.touchedHashes, touchedNames: s.touchedNames, touchedRows: s.touchedRows }, { song });
      if (fresh.status === 'out_of_date') throw new UsageError(`the song changed since ${basename(plan.suggestion)} was made (${fresh.changed.join('; ')}); --force hears it anyway`);
    }
    return { ops: s.ops, idBase: suggestionIdBase(s.ops), title: s.title };
  }
  if (plan.ops) {
    const raw = read(plan.ops) as unknown;
    const list = Array.isArray(raw) ? raw : (raw as { ops?: unknown } | null)?.ops;
    const shape = checkOpsShape({ opsVersion: OPS_VERSION, ops: list });
    if (shape.length) throw new UsageError(`${plan.ops}: the ops can't be read: ${shape.map((e) => `${e.path}: ${e.message}`).join('; ')}`);
    return { ops: list as unknown[], idBase: suggestionIdBase(list) };
  }
  return null;
}

/** A report whose pictures were written to files: each listed by its path in place of the page's id. */
export type WithWrittenPictures<T> = T extends KeptPicture ? WrittenPicture : T extends object ? { [K in keyof T]: WithWrittenPictures<T[K]> } : T;

/** What a listen hears beyond its report, when asked: the sound, pictures written to a folder, close-ups, another sound to read it against, a saved hearing. */
export interface ListenHearing {
  sound?: boolean;
  /** The folder to write the pictures in (none: no pictures). */
  pictures?: string;
  /** Moments to picture close up: the agent's bars and their quarter beats (and each as it was typed, for messages). */
  closeBars?: ReadonlyArray<{ bar: number; beat: number; text?: string }>;
  /** Another sound to read it against: one already heard, or a file (with a stretch of it) heard once the bars are checked. */
  against?: AgainstSound;
  againstFile?: { path: string; fromSeconds?: number; toSeconds?: number };
  /** The file to save the mix's hearing in (with a suggestion, the after version's). */
  save?: string;
}

/** Each picture of a report (the mix's and each track's) read from the page and written to `folder`. */
async function writeReportPictures(session: RenderSession, r: ListenReport, folder: string, written: string[]): Promise<WithWrittenPictures<ListenReport>> {
  const { pictures, tracks, ...rest } = r;
  // (one at a time, in the report's order)
  const heardTracks: WithWrittenPictures<ListenReport>['tracks'] = tracks ? [] : undefined;
  for (const { pictures: trackPictures, ...t } of tracks ?? []) heardTracks!.push({ ...t, ...(trackPictures ? { pictures: await takePictures(session, trackPictures, folder, written) } : {}) });
  return { ...rest, ...(pictures ? { pictures: await takePictures(session, pictures, folder, written) } : {}), ...(heardTracks ? { tracks: heardTracks } : {}) };
}

/**
 * Bars [fromBar, toBar) of a song file (whole song if not given): a listen report, or with ops a
 * before-and-after; heard too when `hearing` asks (its pictures written to its folder, listed by path).
 */
export async function listenSongFile(
  path: string,
  opts: { fromBar?: number; toBar?: number; perTrack?: boolean; with?: { ops: unknown[]; idBase: string } | null; limits?: { maxBars: number; maxSeconds: number }; hearing?: ListenHearing },
  browser: BrowserOptions
): Promise<WithWrittenPictures<ListenReport | ListenComparison>> {
  const song = readSong(path);
  const raw = readJson(path);
  const end = songEndBar(song);
  const fromBar = opts.fromBar ?? 1;
  const toBar = opts.toBar ?? Math.max(fromBar + 1, end);
  if (!(toBar > fromBar)) throw new UsageError('the bars end before they start');
  let after: ProjectSnapshot | null = null;
  if (opts.with) {
    const applied = applyOps(song, { opsVersion: OPS_VERSION, ops: opts.with.ops as never }, { idBase: opts.with.idBase });
    if (!applied.ok) throw new UsageError(`the ops can't be applied: ${applied.errors.map((e) => `op ${e.op}${e.path ? ` (${e.path})` : ''}: ${e.message}`).join('; ')}`);
    after = applied.song;
  }
  const plugins = computerPluginWhy(after ?? song);
  if (plugins) throw new UsageError(plugins);
  if (opts.limits) {
    if (toBar - fromBar > opts.limits.maxBars) throw new UsageError(`At most ${opts.limits.maxBars} bars at a time.`);
    const seconds = Math.max(secondsBetween(song, fromBar, toBar), after ? secondsBetween(after, fromBar, toBar) : 0);
    if (seconds > opts.limits.maxSeconds) throw new UsageError(`At most ${opts.limits.maxSeconds} seconds at a time (bars ${fromBar} to ${toBar} are ${Math.round(seconds)}).`);
  }
  const listenOpts: Record<string, unknown> = { fromBar, toBar, perTrack: opts.perTrack === true, ...(opts.with ? { ops: opts.with.ops, idBase: opts.with.idBase } : {}) };
  const h = opts.hearing;
  const heard = h && (h.sound || h.pictures !== undefined || h.save !== undefined || h.against || h.againstFile || h.closeBars?.length);
  // (what is pictured is the after version, when there is one: close-ups are placed by its tempo)
  const pictured = after ?? song;
  if (heard) {
    const long = tooLongToHear(secondsBetween(pictured, fromBar, toBar));
    if (long) throw new Error(long);
    const closeUps = (h.closeBars ?? []).map(({ bar, beat, text }) => {
      const at = bar + (beat - 1) / 4;
      if (!(at >= fromBar && at < toBar)) throw new UsageError(`--close ${text ?? (beat === 1 ? bar : `${bar}.${beat}`)} is outside the bars heard (${barsText(fromBar, toBar).toLowerCase()})`);
      return secondsBetween(pictured, fromBar, at);
    });
    Object.assign(listenOpts, { sound: true, ...(h.pictures !== undefined ? { pictures: true } : {}), ...(closeUps.length ? { closeUps } : {}), ...(h.against ? { against: h.against } : {}) });
  }
  // The sound to read it against, once the bars are checked: a saved hearing or a WAV here, other audio in the same page
  const asked = heard ? h.againstFile : undefined;
  if (asked && !againstInPage(asked.path)) listenOpts.against = await againstFrom(asked.path, asked, browser);
  const inPage = asked && againstInPage(asked.path) ? asked : undefined;
  const written: string[] = [];
  const result = await withRenderer<WithWrittenPictures<ListenReport | ListenComparison>>({ ...browser, ...(inPage ? { serve: [{ path: '/heard/0', file: inPage.path }] } : {}) }, async (session) => {
    if (inPage) listenOpts.against = await againstFrom(inPage.path, inPage, browser, session, '/heard/0');
    if (opts.with) {
      const c = await session.call<ListenComparison>('compare', raw, listenOpts);
      const folder = h?.pictures;
      if (!heard || folder === undefined) return c as WithWrittenPictures<ListenComparison>;
      const pictures = c.difference.pictures ? await takePictures(session, c.difference.pictures, folder, written) : undefined;
      return {
        before: await writeReportPictures(session, c.before, folder, written),
        after: await writeReportPictures(session, c.after, folder, written),
        difference: { ...c.difference, ...(pictures ? { pictures } : {}) },
      } as WithWrittenPictures<ListenComparison>;
    }
    const r = await session.call<ListenReport>('listen', raw, listenOpts);
    return heard && h.pictures !== undefined ? writeReportPictures(session, r, h.pictures, written) : (r as WithWrittenPictures<ListenReport>);
  });
  const mix = 'difference' in result ? result.after.sound : result.sound;
  if (h?.save && mix) {
    const fromSeconds = secondsBetween(pictured, 1, fromBar);
    const saved: SavedHearing = { fledgetoneHearing: HEARING_FILE, of: basename(path), range: { fromSeconds, toSeconds: fromSeconds + secondsBetween(pictured, fromBar, toBar), fromBar, toBar }, sound: mix };
    writeSavedHearing(h.save, saved);
  }
  return result;
}

/** A listen report in words: the mix, bar by bar, and each track (with its own sound in words, indented under its line, when it was heard). */
export function reportText(r: WithWrittenPictures<ListenReport>, label = ''): string[] {
  const m = r.mix;
  const lines = [
    `${label}${barsText(r.range.fromBar, r.range.toBar)}, ${r.heard}: ${clock(r.seconds)}`,
    `  ${loudnessText(m.lufs, m.shortTermMaxLufs, r.seconds)}, true peak ${r1(m.truePeakDbtp)} dBTP, crest ${r1(m.crestDb)} dB`,
    `  Master: the limiter takes up to ${r1(m.master.limiterMaxGrDb)} dB off${m.master.clipperMaxDb !== null ? `, the clipper up to ${r1(m.master.clipperMaxDb)} dB` : ''}`,
  ];
  if (m.regions.length) lines.push(`  Balance: ${m.regions.map((x) => `${x.name} ${signed(x.db)}`).join(', ')}`);
  lines.push(`  Bar by bar (LUFS): ${r.bars.map((b) => `${b.bar}: ${r1(b.lufs)}`).join(', ')}`);
  for (const t of r.tracks ?? []) {
    lines.push(`  "${t.name}": ${r1(t.lufs)} LUFS, peak ${r1(t.truePeakDbtp)} dBTP${t.regions.length ? `; ${t.regions.map((x) => `${x.name} ${signed(x.db)}`).join(', ')}` : ''}`);
    for (const w of t.sound?.words ?? []) lines.push(`      ${w}`);
  }
  return lines;
}

/** A report's hearing in words: the mix's sound, what it was read against, every picture written (the mix's, each track's, and `more`). */
function heardText(r: WithWrittenPictures<ListenReport>, against: string | undefined, heading: string, more: readonly WrittenPicture[] = []): string[] {
  const pictures = [...(r.pictures ?? []), ...(r.tracks ?? []).flatMap((t) => t.pictures ?? []), ...more];
  return hearingLines({ sound: r.sound, against: r.against, pictures }, against, heading);
}

export async function listen(args: string[], flags: Flags): Promise<number> {
  const plan = listenPlan(args, flags);
  const song = readSong(plan.song);
  sayLeftOut(song);
  const hearWith = opsToHear(song, plan);
  const againstFile = plan.against ? { path: plan.against, fromSeconds: plan.againstFromSeconds, toSeconds: plan.againstToSeconds } : undefined;
  const closeBars = plan.closeBars?.map((c, i) => ({ ...c, text: plan.closeTexts?.[i] }));
  const hearing: ListenHearing | undefined = plan.sound
    ? { sound: true, ...(plan.pictures !== undefined ? { pictures: plan.pictures } : {}), ...(closeBars ? { closeBars } : {}), ...(againstFile ? { againstFile } : {}), ...(plan.save ? { save: plan.save } : {}) }
    : undefined;
  const againstLabel = plan.against ? basename(plan.against) : undefined;
  const result = await listenSongFile(plan.song, { fromBar: plan.fromBar, toBar: plan.toBar, perTrack: plan.perTrack, with: hearWith, ...(hearing ? { hearing } : {}) }, browserOptions(flags, 'Listening'));
  if (flags.json) {
    // (the per-second grids are for a saved hearing and the pictures: --json leaves them out)
    say(JSON.stringify(hearing ? withoutGrids(result) : result, null, 2));
    return 0;
  }
  const saved = plan.save ? [`Saved the hearing in ${plan.save}.`] : [];
  if ('difference' in result) {
    const d = result.difference;
    say(
      [
        `Before and after${hearWith?.title ? ` "${hearWith.title}"` : ''}:`,
        ...d.summary.map((x) => `  ${x}`),
        `  Bar by bar (LU after against before; * sounds different): ${d.bars.map((b) => `${b.bar}${b.changed ? '*' : ''} ${signed(b.lufsChange)}`).join(', ')}`,
        '',
        ...reportText(result.before, 'Before. '),
        '',
        ...reportText(result.after, 'After. '),
        ...heardText(result.after, againstLabel, 'Sound (after)', d.pictures ?? []),
        ...saved,
        ...(result.after.findings.length ? ['', 'Findings (after):', ...result.after.findings.map((f) => `  - ${f}`)] : []),
      ].join('\n')
    );
    return 0;
  }
  say([...reportText(result), ...heardText(result, againstLabel, 'Sound'), ...saved, ...(result.findings.length ? ['', 'Findings:', ...result.findings.map((f) => `  - ${f}`)] : ['', 'Nothing to flag.'])].join('\n'));
  return 0;
}
