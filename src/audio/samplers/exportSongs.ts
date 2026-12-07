/**
 * Which song an export's recordings belong to, so that an export never plays from what another
 * song's export left behind. An export decodes the recordings its song needs and makes the
 * re-pitched copies its notes play, within a memory budget, and keeps them for a few seconds after
 * it ends, so the next stem, part or take of the same song (or the same song exported again)
 * starts at once (see samplerManager.ts). Those are kept per song: a different song starts with
 * nothing held of its own, so it plans its recordings and spends its budget exactly as it would
 * exported alone, and the other song's are kept beside it only while both fit in the budget
 * together. Pure, so Node can test it.
 */

/** The parts of a render that decide which recordings and copies it needs: its tracks, its clips and its tempo. */
export interface SongParts {
  tracks: readonly unknown[];
  clips: readonly unknown[];
  bpm: number;
  tempoPoints?: readonly unknown[];
  swing?: number;
  meter?: unknown;
}

/** A 53-bit hash of `text` (cyrb53), as hex. */
function hash53(text: string, seed: number): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
}

/** Each tracks-and-clips pair's hash, by the arrays (a song's are new arrays whenever it changes), so the stems of one export hash it once. */
const hashed = new WeakMap<object, WeakMap<object, string>>();

/** Songs that can't be written out, counted (each is a song of its own). */
let uniques = 0;

/** The hash of a song's tracks and clips (two seeds: 106 bits). */
function contentHash(tracks: readonly unknown[], clips: readonly unknown[]): string {
  let row = hashed.get(tracks);
  const known = row?.get(clips);
  if (known) return known;
  let text: string;
  try {
    text = JSON.stringify([tracks, clips]);
  } catch {
    // (can't be written out: a song of its own, never the same as another)
    return `unique:${++uniques}`;
  }
  const out = `${hash53(text, 1)}.${hash53(text, 2)}`;
  if (!row) hashed.set(tracks, (row = new WeakMap()));
  row.set(clips, out);
  return out;
}

/**
 * The key of the song a render plays, for keeping its recordings apart from other songs' (see
 * holdAction): the same for every render of the same tracks, clips and tempo however they're cut
 * (a range, a stem, a part of a mix, an intro and its loop), different when any note, track or
 * tempo differs, and different for a render the app plays itself (`recordings` 'playback': a
 * freeze, a preview) and a file (which decodes at twice the rate where it fits).
 */
export function songKey(song: SongParts, recordings: string): string {
  const tempo = JSON.stringify([song.bpm, song.tempoPoints ?? [], song.swing ?? 0, song.meter ?? null]);
  return `${recordings}|${hash53(tempo, 3)}|${contentHash(song.tracks, song.clips)}`;
}

/** The song key of recordings two songs' renders took together (see holdAction's 'share'): it never matches a song again. */
export const sharedKey = (a: string, b: string) => `${a}&${b}`;

/**
 * What a render of song `song` does with the recordings held at its sample rate (`active`: the
 * ones the last renders there used, and how many renders hold them now):
 * - `new`: none are held: it starts its own (or takes back its song's, kept from a few seconds ago);
 * - `join`: they're its song's: it shares them (a stem, a part, the same song again);
 * - `share`: another song's render holds them right now (two exports at once): it shares them,
 *   and they then belong to neither song (sharedKey), so neither song's next export reuses them;
 * - `switch`: they're another song's and nothing renders with them: they're put aside (kept while
 *   there's room, for a re-export of that song), and this song starts its own.
 */
export function holdAction(active: { song: string; holds: number } | undefined, song: string): 'new' | 'join' | 'share' | 'switch' {
  if (!active) return 'new';
  if (active.song === song) return 'join';
  return active.holds > 0 ? 'share' : 'switch';
}

/**
 * How many of the songs' recordings put aside (`parked`: each one's bytes, the oldest first) to
 * let go, oldest first, so they and the song rendering (`active` bytes, with what it's about to
 * decode) fit in `budget` together. The rendering song's own budget never counts what's put
 * aside: they only go, to make room.
 */
export function parkedToLetGo(active: number, parked: readonly number[], budget: number): number {
  let total = active + parked.reduce((a, b) => a + b, 0);
  let n = 0;
  while (n < parked.length && total > budget) total -= parked[n++];
  return n;
}
