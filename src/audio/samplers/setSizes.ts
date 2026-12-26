/**
 * How big a recorded instrument's recordings are, before they're downloaded: their files (from
 * hostedSets.ts) and about how much memory they take decoded. For the choices samplerManager.ts
 * makes before it decodes anything: which sets are too big to fill in the background or decode at
 * twice the rate live, and how much of a song an export can afford at twice the rate. Pure, so
 * Node can test it.
 */
import { HOSTED_SETS } from '../hostedSets';
import type { SampleSource } from '../instrumentCatalog';
import { RING_MOST } from './recordingMaths';
import { articulationIn } from './songSamples';

/** A hosted file's set (the folder under fledgetone-samples/), from its address. */
const folderOf = (url: string) => /^fledgetone-samples\/([^/]+)\//.exec(url)?.[1];

/** How many files a hosted set has of its own (a recording shared from another has none). */
function fileCount(folder: string): number {
  const set = HOSTED_SETS[folder];
  if (!set) return 0;
  return Math.max(1, set.notes.length * set.layers * set.takes - Object.keys(set.shared ?? {}).length);
}

/** About how many bytes a recording's file has where the set isn't hosted (a soundfont's note: a few seconds of MP3). */
const OTHER_FILE_BYTES = 60e3;

/**
 * About how many bytes of memory a byte of a recording's MP3 takes decoded, at 48 kHz, for one
 * that isn't hosted (a soundfont's note). A hosted set says how much sound its files hold
 * (HostedSet.audio, HostedSet.tenths), so its recordings are reckoned from that instead: by their files' bytes the
 * sets differ too much (from 15 for the grand piano's to 44 for the hand chimes', since their
 * files were encoded at higher quality) for one figure to be right for all.
 */
export const DECODED_PER_FILE_BYTE = 48;

/**
 * About how many bytes of memory a soundfont's note takes decoded at 48 kHz once it's rung on or
 * lengthened as it loads (SampleSource.ringOn, sustain): up to RING_MOST seconds (or the held
 * length), in stereo where the file is (some are), as 32-bit samples. A struck note was 3.1 s
 * before it was rung on; this is the most it can be now.
 */
const lengthenedBytes = (source: Pick<SampleSource, 'ringOn' | 'sustain'>) =>
  source.ringOn || source.sustain ? Math.max(source.ringOn ? RING_MOST : 0, source.sustain?.hold ?? 0) * 48000 * 4 * 2 : 0;

type Sized = Pick<SampleSource, 'baseUrl' | 'samples' | 'releases' | 'ringOn' | 'sustain' | 'held' | 'articulations'>;

/** The source of one of an instrument's articulations (SampleSource.articulations) and the recording's name in it, for a name that is one's ("short|C4|0|1"). */
function articulated(source: Pick<SampleSource, 'articulations'>, name: string): [SampleSource, string] | undefined {
  const how = articulationIn(name);
  const part = how && source.articulations?.[how];
  return part ? [part, name.slice(how.length + 1)] : undefined;
}

/**
 * How long a hosted recording is once it's lengthened from its held part as it loads (seconds:
 * SampleSource.held): room after the part for all of it again and the fade at the end, or
 * planSustain makes no loop and a longer note stops there.
 */
export const heldSeconds = ([from, to]: [number, number]): number => Math.max(6, to + (to - from) + 0.4);

/** About how many bytes one of `source`'s recordings' files has (a note "<note>|<layer>|<take>", or a release sound "rel|<note>|<take>"). */
export function fileBytesOf(source: Pick<SampleSource, 'baseUrl' | 'samples' | 'releases' | 'articulations'>, name: string): number {
  const part = articulated(source, name);
  if (part) return fileBytesOf(...part);
  const release = name.startsWith('rel|');
  const url = release ? `${source.releases?.baseUrl ?? ''}${source.releases?.samples[name.slice(4)] ?? ''}` : `${source.baseUrl}${source.samples[name] ?? ''}`;
  const folder = folderOf(url);
  const set = folder ? HOSTED_SETS[folder] : undefined;
  return set ? set.bytes / fileCount(folder!) : OTHER_FILE_BYTES;
}

const PITCH: Record<string, number> = { C: 0, Cs: 1, D: 2, Ds: 3, E: 4, F: 5, Fs: 6, G: 7, Gs: 8, A: 9, As: 10, B: 11 };

/**
 * A hosted file's seconds of sound (each channel counted, HostedSet.tenths), from its name
 * ("Cs4_1_0.mp3": the note, loudness layer and take); undefined for a name that isn't one.
 */
function fileSeconds(folder: string, url: string): number | undefined {
  const set = HOSTED_SETS[folder];
  const m = /\/([A-G]s?)(-?\d+)_(\d+)_(\d+)\.mp3$/.exec(url);
  if (!set || !m) return undefined;
  const note = set.notes.indexOf(12 * (Number(m[2]) + 1) + PITCH[m[1]]);
  const layer = Number(m[3]);
  const take = Number(m[4]);
  if (note < 0 || layer >= set.layers || take >= set.takes) return undefined;
  const tenths = set.tenths[(note * set.layers + layer) * set.takes + take];
  return tenths ? tenths / 10 : undefined;
}

/**
 * About how many bytes of memory one of `source`'s recordings takes decoded at 48 kHz: its file's
 * sound (seconds, each channel counted, as 32-bit samples; rounded up), never less than the
 * sampler keeps (it cuts silent tails, so this is on the safe side). Not the set's average: a
 * low note's recording can be half as long again as its set's average (the grand piano's below
 * C4), a pizzicato's twice, so a few low notes' would come in under.
 */
export function decodedOf(source: Sized, name: string): number {
  const part = articulated(source, name);
  if (part) return decodedOf(...part);
  const release = name.startsWith('rel|');
  const url = release ? `${source.releases?.baseUrl ?? ''}${source.releases?.samples[name.slice(4)] ?? ''}` : `${source.baseUrl}${source.samples[name] ?? ''}`;
  const folder = folderOf(url);
  const set = folder ? HOSTED_SETS[folder] : undefined;
  if (set) {
    const seconds = fileSeconds(folder!, url) ?? set.audio / fileCount(folder!);
    return (source.held?.[name] ? heldSeconds(source.held[name]) : seconds) * 48000 * 4;
  }
  return Math.max(OTHER_FILE_BYTES * DECODED_PER_FILE_BYTE, release ? 0 : lengthenedBytes(source));
}

/**
 * About how many bytes `source`'s files have in all (its notes, not its release sounds): the
 * hosted set's size, or the parts of the sets an ensemble plays (SampleSource.samples naming
 * files in several), counted file by file. Not hosted: 0 (the soundfonts and the like are small).
 */
export function setBytes(source: Pick<SampleSource, 'baseUrl' | 'samples' | 'releases'>): number {
  let bytes = 0;
  const files = new Set<string>();
  for (const [name, file] of Object.entries(source.samples)) {
    if (files.has(file)) continue;
    files.add(file);
    if (folderOf(`${source.baseUrl}${file}`)) bytes += fileBytesOf(source, name);
  }
  return bytes;
}

/** About how many bytes of memory `names` of `source`'s recordings take decoded at `decodeRate`. */
export function decodedBytes(source: Sized, names: Iterable<string>, decodeRate: number): number {
  let bytes = 0;
  for (const name of names) bytes += decodedOf(source, name);
  return bytes * (decodeRate / 48000);
}

/**
 * About how many bytes of memory `source`'s recordings (its notes, not its release sounds) take
 * decoded at 48 kHz, every one of them: a hosted set's (its whole sound, HostedSet.audio), or the
 * parts of the sets an ensemble plays, each file once. Not hosted: 0 (the soundfonts and the like
 * are small).
 */
export function setDecodedBytes(source: Sized): number {
  const parts = new Map<string, { files: number; bytes: number }>();
  const files = new Set<string>();
  for (const [name, file] of Object.entries(source.samples)) {
    if (files.has(file)) continue;
    files.add(file);
    const folder = folderOf(`${source.baseUrl}${file}`);
    if (!folder) continue;
    const part = parts.get(folder) ?? { files: 0, bytes: 0 };
    part.files++;
    part.bytes += decodedOf(source, name);
    parts.set(folder, part);
  }
  let bytes = 0;
  for (const [folder, part] of parts) bytes += part.files >= fileCount(folder) && !source.held ? HOSTED_SETS[folder].audio * 48000 * 4 : part.bytes;
  // (and its short, held and slurred notes')
  for (const part of Object.values(source.articulations ?? {})) bytes += setDecodedBytes(part);
  return bytes;
}
