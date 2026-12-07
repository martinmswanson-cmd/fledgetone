import { MAX_CLIP_NOTES, MAX_SONG_NOTES, parseProject, PROJECT_FORMAT, serializeProject } from './project';
import { SONG_CAPS } from './songCaps';
import { clipHasConditions } from './noteChance';
import type { ProjectSnapshot } from './project';
import { defaultTrackFx } from './timelineTypes';
import type { NoteEvent, Track, WamPlugin } from './timelineTypes';
import { arpSig, liveArp, withoutStaleArp } from './clipArp';
import { linkUserTable, normalizeUserTable } from '../audio/plugins/userTable';
import { referencedSoundIds } from './audioClips';
import { songFileNames, withFileMarks, withNamesRead, withNeutralSoundIds, withoutFileNames, type FileNameOf } from './ownFiles';

/**
 * A song inside a link: the project (without its sound files), packed tight, deflated and written
 * in base64url after "#s=" on the app's own address. The part after # never reaches a server, so
 * the song travels only in the link. Opening the link opens the song (see SharedLinkOpener).
 *
 * The packing: the project as JSON, less every setting still at its default (most of a track's
 * effects are), and the notes as bytes after it, a few per note. Links made before it ("#song=",
 * the project as JSON with notes as short lists) still open.
 */
export const SHARE_PREFIX = '#s=';
/** Links made before the tighter packing */
const OLD_PREFIX = '#song=';

/** Whether `hash` (location.hash) holds a song. */
export const isShareHash = (hash: string) => hash.startsWith(SHARE_PREFIX) || hash.startsWith(OLD_PREFIX);

/** Links past this many characters don't fit in a message in some chat apps (they cut them off). */
export const LONG_LINK = 2000;

const toBase64Url = (bytes: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> => {
  const s = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return bytes;
};

/** The most a link may unpack to: far more than any song, but a made-up link can't fill the memory */
const MAX_UNPACKED = 32 * 1024 * 1024;

async function pipe(bytes: Uint8Array<ArrayBuffer>, stream: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_UNPACKED) {
      await reader.cancel();
      throw new Error('the link holds more than a song would');
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/**
 * The project with short ids. Every note, clip, track and marker has a random id, and random text
 * doesn't compress: on a typical song the ids were most of the link. Ids only need to be unique
 * within the song, and the app's own ids ("note-…") never look like these.
 */
function shortIds(project: ProjectSnapshot): ProjectSnapshot {
  let n = 0;
  const next = () => (n++).toString(36);
  // (A clip with notes that play only sometimes keeps its id: their draw comes from it, so the
  // link plays the same notes as the song it was made from. So does a clip on a track with the
  // Human insert on: each note's drift comes from it too (human.ts). The others' short ids go
  // round them: a song opened from a link has short ids already)
  const human = new Set(project.tracks.filter((t) => t.fx?.human?.on).map((t) => t.id));
  const kept = new Set(project.clips.filter((c) => clipHasConditions(c) || human.has(c.trackId)).map((c) => c.id));
  const nextClip = (): string => {
    let id = `c${next()}`;
    while (kept.has(id)) id = `c${next()}`;
    return id;
  };
  const renamed: ProjectSnapshot = {
    ...project,
    clips: project.clips.map((c) => (kept.has(c.id) ? c : { ...c, id: nextClip() })),
    stingers: project.stingers?.map((s) => ({ ...s, notes: s.notes.map((note) => ({ ...note, id: '' })) })),
  };
  // Track ids are pointed at from all over (clips, bus outputs, sends, a Pump's source, "send:" lanes,
  // MIDI mappings, the game's rules and costumes...), a stinger's from transitions, a marker's (a
  // game state's) from the transition rules ("from>to") and the state options: rename these
  // everywhere at once
  const ids = new Map<string, string>();
  for (const [list, letter] of [
    [project.tracks, 't'],
    [project.markers, 'm'],
    [project.stingers, 's'],
    [project.sfx, 'x'],
    [project.costumes, 'o'],
    [project.gameParams, 'p'],
  ] as const)
    for (const item of list ?? []) if (item.id && !ids.has(item.id)) ids.set(item.id, `${letter}${next()}`);
  if (!ids.size) return renamed;
  const escape = (id: string) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Whole ids only (an id inside a name, like 't1' in 'Beat1', stays): not next to a letter, digit, '_' or '-'
  const any = new RegExp('(?<![\\w-])(?:' + [...ids.keys()].sort((a, b) => b.length - a.length).map(escape).join('|') + ')(?![\\w-])', 'g');
  return JSON.parse(JSON.stringify(renamed).replace(any, (id) => ids.get(id)!)) as ProjectSnapshot;
}

/** Ticks per bar in a link's note positions (192 per quarter): every grid line, triplets included, is a whole number. */
const LINK_TICKS = 768;

/** A note as a link brings it back (pack, unpack): its start on the link's ticks, its velocity in hundredths. */
const asLinked = (n: NoteEvent): NoteEvent => ({ ...n, startOffset: Math.round(n.startOffset * LINK_TICKS) / LINK_TICKS, velocity: Math.max(0, Math.round(n.velocity * 100)) / 100 });

/**
 * Editable arpeggios (clipArp.ts) as a link carries them: one whose notes were edited away from
 * stays out (a file leaves it out too); a live one is signed for its notes as the link brings
 * them back (on its ticks, in hundredths), so it opens live. Its chords go as bytes (see pack).
 */
function linkArps(project: ProjectSnapshot): ProjectSnapshot {
  if (!project.clips.some((c) => c.arp)) return project;
  const clips = project.clips.map((c) => {
    if (!c.arp) return c;
    const live = liveArp(c);
    if (!live) return withoutStaleArp(c);
    // (its notes rounded here as the link rounds them anyway, so the file step finds it live)
    const notes = c.notes.map(asLinked);
    return { ...c, notes, arp: { ...live, sig: arpSig(notes) } };
  });
  return { ...project, clips };
}

/** A note in an old link ("#song="): [note, ticks, duration, velocity in hundredths] */
type PackedNote = [note: string, ticks: number, duration: string, velocity: number];

function unpackNotes(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || !Array.isArray((raw as { clips?: unknown }).clips)) return raw;
  const r = raw as { clips: Array<Record<string, unknown>> };
  let id = 0;
  return {
    ...r,
    clips: r.clips.map((c) =>
      Array.isArray(c.n)
        ? { ...c, n: undefined, notes: (c.n as PackedNote[]).map(([note, ticks, duration, velocity]) => ({ id: `n${(id++).toString(36)}`, note, startOffset: ticks / LINK_TICKS, duration, velocity: velocity / 100 })) }
        : c
    ),
  };
}

/**
 * Settings left out of a link while they're at these values, and put back when it's opened. Old
 * links rely on them: change a value here and the songs in links made before play differently.
 * (A track's effects are left out against defaultTrackFx() the same way.)
 */
const TRACK_DEFAULTS = { isMuted: false, isSoloed: false, isArmed: false, pan: 0, eq: { low: 0, mid: 0, high: 0 }, reverbSend: 0, delaySend: 0 };

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** `out[k] = v` as a plain key, whatever `k` is (a "__proto__" key from a link stays data, never the object's prototype). */
const put = (out: Record<string, unknown>, k: string, v: unknown) => Object.defineProperty(out, k, { value: v, enumerable: true, writable: true, configurable: true });

/** `value` less whatever matches `fallback` (key by key, all the way down); undefined if all of it does. */
function lessDefaults(value: unknown, fallback: unknown): unknown {
  if (same(value, fallback)) return undefined;
  if (!isPlain(value) || !isPlain(fallback)) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    const left = Object.hasOwn(fallback, k) ? lessDefaults(v, fallback[k]) : v;
    if (left !== undefined) put(out, k, left);
  }
  return out;
}

/** What lessDefaults left out, put back. */
function withDefaults(value: unknown, fallback: unknown): unknown {
  if (value === undefined) return fallback;
  if (!isPlain(value) || !isPlain(fallback)) return value;
  const out: Record<string, unknown> = { ...fallback };
  for (const [k, v] of Object.entries(value)) put(out, k, Object.hasOwn(fallback, k) ? withDefaults(v, fallback[k]) : v);
  return out;
}

/** Whole numbers as bytes, seven bits to a byte (most of a song's numbers fit in one). */
class Bytes {
  out: number[] = [];
  uint(n: number) {
    let v = Math.max(0, Math.round(n));
    while (v >= 0x80) {
      this.out.push((v % 0x80) | 0x80);
      v = Math.floor(v / 0x80);
    }
    this.out.push(v);
  }
  /** A number that may be below zero */
  int(n: number) {
    const v = Math.round(n);
    this.uint(v < 0 ? -2 * v - 1 : 2 * v);
  }
}

class Reader {
  at = 0;
  bytes: Uint8Array;
  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }
  uint(): number {
    let v = 0;
    let scale = 1;
    for (;;) {
      if (this.at >= this.bytes.length) throw new Error('The link is cut short');
      const b = this.bytes[this.at++];
      v += (b & 0x7f) * scale;
      if (b < 0x80) return v;
      scale *= 0x80;
    }
  }
  int(): number {
    const v = this.uint();
    return v % 2 ? -(v + 1) / 2 : v / 2;
  }
}

type Data = ReturnType<typeof serializeProject>;
type Note = Data['clips'][number]['notes'][number];
/** A clip or stinger as a link carries it: its notes in the bytes, their expression (by place) here */
type WithoutNotes<T> = Omit<T, 'notes'> & { notes?: undefined; x?: Array<[number, unknown]>; y?: Array<[number, unknown]> };

/**
 * The song as a link carries it: settings at their defaults left out, notes as bytes. Each clip's
 * (then each stinger's, then each editable arpeggio's chords) notes in time order (notes at the
 * same time in the clip's own order: the Human insert drifts them together by the first one, see
 * scheduler.ts), four numbers each: how far after the one before (in
 * ticks), which pitch and which length (from the song's lists of them), and the velocity in
 * hundredths. A note's own expression stays in the JSON, by the note's place in that order, and
 * so does its chance and condition (`y`: { chance?, cond? }; see noteChance.ts).
 */
function pack(data: Data): Uint8Array<ArrayBuffer> {
  const pitches: string[] = [];
  const lengths: string[] = [];
  const indexIn = (list: string[], v: string) => {
    const i = list.indexOf(v);
    return i >= 0 ? i : list.push(v) - 1;
  };
  const bytes = new Bytes();
  /** Notes as bytes, in time order; their curves and chances (by place) for the JSON, and that order. */
  const writeNotes = (list: readonly Note[]) => {
    const notes = list.map((n) => ({ n, ticks: Math.round(n.startOffset * LINK_TICKS) })).sort((a, b) => a.ticks - b.ticks);
    bytes.uint(notes.length);
    let last = 0;
    const expr: Array<[number, unknown]> = [];
    const when: Array<[number, unknown]> = [];
    notes.forEach(({ n, ticks }, i) => {
      bytes.int(ticks - last);
      last = ticks;
      bytes.uint(indexIn(pitches, n.note));
      bytes.uint(indexIn(lengths, n.duration));
      bytes.uint(n.velocity * 100);
      if (n.expr) expr.push([i, n.expr]);
      if (n.chance !== undefined || n.cond) when.push([i, { ...(n.chance !== undefined ? { chance: n.chance } : {}), ...(n.cond ? { cond: n.cond } : {}) }]);
    });
    return { order: notes.map(({ n }) => n), x: expr, y: when };
  };
  const lessNotes = <T extends { notes: Note[] }>(owner: T): WithoutNotes<T> => {
    const { x, y } = writeNotes(owner.notes);
    return { ...owner, notes: undefined, ...(x.length ? { x } : {}), ...(y.length ? { y } : {}) };
  };
  const plain = data.clips.map(lessNotes);
  const stingers = data.stingers?.map(lessNotes);
  // A clip's editable arpeggio (clipArp.ts): its chords as bytes too, after every clip's and
  // stinger's notes (one block per arpeggio, in clip order), their curves and chances in its own
  // `x` and `y`, and the picked ones (`only`) by place. At the end, an app from before arpeggios
  // stops reading before them and opens every clip with its own notes (it drops `arp` itself)
  const clips = plain.map((packed, i) => {
    const { arp } = data.clips[i];
    if (!arp) return packed;
    const { order, x, y } = writeNotes(arp.source);
    const at = new Map(order.map((n, k) => [n.id, k]));
    const only = arp.only?.flatMap((id) => (at.has(id) ? [at.get(id)!] : []));
    return { ...packed, arp: { ...arp, source: undefined, ...(only ? { only } : {}), ...(x.length ? { x } : {}), ...(y.length ? { y } : {}) } };
  });
  const fx = defaultTrackFx();
  const tracks = data.tracks.map((t) => ({ ...(lessDefaults({ ...t, fx: undefined }, TRACK_DEFAULTS) as object), ...(t.fx ? { fx: lessDefaults(t.fx, fx) ?? {} } : {}) }));
  const json = new TextEncoder().encode(JSON.stringify({ ...data, format: undefined, tracks, clips, stingers, p: pitches, l: lengths }));
  const head = new Bytes();
  head.uint(json.length);
  const out = new Uint8Array(head.out.length + json.length + bytes.out.length);
  out.set(head.out, 0);
  out.set(json, head.out.length);
  out.set(bytes.out, head.out.length + json.length);
  return out;
}

/** A link's song as JSON again, and how many of its notes were left out (past MAX_CLIP_NOTES in a clip or MAX_SONG_NOTES in all, as parseProject leaves them out of a file). */
function unpack(bytes: Uint8Array): { raw: unknown; leftOut: number } {
  const read = new Reader(bytes);
  const size = read.uint();
  const raw = JSON.parse(new TextDecoder().decode(bytes.subarray(read.at, read.at + size))) as Record<string, unknown>;
  read.at += size;
  const pitches = Array.isArray(raw.p) ? (raw.p as string[]) : [];
  const lengths = Array.isArray(raw.l) ? (raw.l as string[]) : [];
  let id = 0;
  let left = MAX_SONG_NOTES;
  let leftOut = 0;
  /** Notes from the bytes: the first `cap` made, the rest read past (how many is `past`); `x` and `y` their curves and chances by place. */
  const readNotes = (cap: number, x: unknown, y: unknown): { notes: Note[]; past: number } => {
    const count = read.uint();
    const keep = Math.max(0, Math.min(count, cap));
    let ticks = 0;
    const notes = Array.from({ length: keep }, (): Note => {
      ticks += read.int();
      const note = pitches[read.uint()] ?? 'C4';
      const duration = lengths[read.uint()] ?? '8n';
      return { id: `n${(id++).toString(36)}`, note, startOffset: ticks / LINK_TICKS, duration, velocity: read.uint() / 100 };
    });
    for (let i = keep; i < count; i++) {
      read.int();
      read.uint();
      read.uint();
      read.uint();
    }
    for (const [i, expr] of Array.isArray(x) ? (x as Array<[number, unknown]>) : []) if (notes[i]) notes[i].expr = expr as Note['expr'];
    for (const [i, when] of Array.isArray(y) ? (y as Array<[number, unknown]>) : []) if (notes[i] && when && typeof when === 'object') Object.assign(notes[i], { chance: (when as Note).chance, cond: (when as Note).cond });
    return { notes, past: count - keep };
  };
  const withNotes = (owner: WithoutNotes<{ notes: Note[] }>, kept: boolean) => {
    // The notes past the most a song opens with are read past, not made: a short link can say a
    // clip has millions (the bytes run out first: then it's cut short). So are the notes of a clip
    // or stinger past the most a song has of those (parseProject leaves it out, and counts it)
    const { notes, past } = readNotes(kept ? Math.min(MAX_CLIP_NOTES, left) : 0, owner.x, owner.y);
    left -= notes.length;
    if (kept) leftOut += past;
    return { ...owner, x: undefined, y: undefined, notes };
  };
  const list = (v: unknown) => (Array.isArray(v) ? (v as Array<WithoutNotes<{ notes: Note[] }>>) : []);
  const plain = list(raw.clips).map((c, i) => withNotes(c, i < SONG_CAPS.clips));
  const stingers = list(raw.stingers).map((st, i) => withNotes(st, i < SONG_CAPS.stingers));
  // Then the arpeggios' chords, one block per clip that has one, in clip order (see pack); a clip
  // past the most a song has reads past them
  const clips = plain.map((clip, i) => {
    const arp: unknown = (clip as { arp?: unknown }).arp;
    if (!isPlain(arp)) return clip;
    const { notes: source } = readNotes(i < SONG_CAPS.clips ? MAX_CLIP_NOTES : 0, arp.x, arp.y);
    const only = Array.isArray(arp.only) ? arp.only.flatMap((k) => (typeof k === 'number' && source[k] ? [source[k].id] : [])) : undefined;
    return { ...clip, arp: { ...arp, x: undefined, y: undefined, source, ...(only ? { only } : {}) } };
  });
  const fx = defaultTrackFx();
  const tracks = (Array.isArray(raw.tracks) ? raw.tracks : []).map((t) => {
    const track = withDefaults(t, TRACK_DEFAULTS);
    return isPlain(track) && Object.hasOwn(track, 'fx') ? { ...track, fx: withDefaults(track.fx, fx) } : track;
  });
  return { raw: { ...raw, format: PROJECT_FORMAT, p: undefined, l: undefined, tracks, clips, stingers }, leftOut };
}

/** A plugin's settings with its user table (if any) as a link carries it. */
async function lightPlugin(p: WamPlugin): Promise<WamPlugin> {
  const table = normalizeUserTable((p.state as { table?: unknown } | undefined)?.table);
  if (!table) return p;
  const light = await linkUserTable(table);
  const state = { ...(p.state as Record<string, unknown>) };
  delete state.table;
  return { ...p, state: light ? { ...state, table: light } : state };
}

async function lightTables(t: Track): Promise<Track> {
  if (!t.plugin && !t.pluginFx?.length) return t;
  return {
    ...t,
    ...(t.plugin ? { plugin: await lightPlugin(t.plugin) } : {}),
    ...(t.pluginFx ? { pluginFx: await Promise.all(t.pluginFx.map(lightPlugin)) } : {}),
  };
}

/**
 * The link to `project` at `base` (this page's address without its #). `fileNameOf` gives each
 * sound's file names where they're known, so an audio clip still named after any is renamed
 * (the song's own embedded sounds are asked too).
 */
export async function songLink(project: ProjectSnapshot, base: string, fileNameOf?: FileNameOf): Promise<string> {
  // Sound files stay out: they'd make the link megabytes long (Save carries them)
  // Frozen tracks' sounds can't come either: the receiver's copy plays them live
  // and a recorded room for the reverb stays out too (the receiver hears the generated hall)
  const masterFx = project.masterFx?.room ? { ...project.masterFx, room: undefined } : project.masterFx;
  // Fledge Synth's user tables go in as their lighter copy (about 2 KB each, see linkUserTable)
  // (A Sampler's sound still held in the song itself, from an older file, stays out as well)
  const tracks = await Promise.all(
    project.tracks.map(async (t) =>
      // (A track's recorded room stays out as the master's does: its Reverb plays its designed room)
      lightTables({ ...t, ...(t.frozen ? { frozen: undefined } : {}), ...(t.sample?.dataUrl ? { sample: { ...t.sample, dataUrl: undefined } } : {}), ...(t.fx?.reverb?.room ? { fx: { ...t.fx, reverb: { ...t.fx.reverb, room: undefined } } } : {}) })
    )
  );
  // The sounds' file names stay out too (the Sampler's, the Slicer's, the pads' and zones'), and
  // each sound's id, a hash of the file's bytes, is one that says nothing about the file (the
  // sounds don't come with the link, as the Share dialog says: whoever opens it sees them missing)
  // (A song from before the marks gets them first when its sounds' names are known: the link then says so)
  // (once the names still being read are, just after a song opens: past a while, what can't be checked goes)
  const nameOf = songFileNames(project.sounds, fileNameOf);
  const read = await withNamesRead({ ...project, masterFx, tracks }, nameOf);
  const own = withoutFileNames(withFileMarks(read, nameOf), nameOf);
  const compact = linkArps(shortIds(own));
  // (The receiver's copy is a song of their own: it gets its own id when it opens)
  // The reference video stays out too: it can't travel in a link, and its file name, size and
  // date are the sender's own
  const data = withNeutralSoundIds(serializeProject({ ...compact, sounds: undefined, songId: undefined, video: undefined }), referencedSoundIds(compact));
  return `${base}${SHARE_PREFIX}${toBase64Url(await pipe(pack(data), new CompressionStream('deflate-raw')))}`;
}

/** The project in a link's hash ("#s=..." or an older "#song=..."), or null if it has none. Throws if it's there but unreadable. */
export async function projectFromHash(hash: string): Promise<ProjectSnapshot | null> {
  if (hash.startsWith(SHARE_PREFIX)) {
    const { raw, leftOut } = unpack(await pipe(fromBase64Url(hash.slice(SHARE_PREFIX.length)), new DecompressionStream('deflate-raw')));
    const p = parseProject(raw);
    if (!leftOut) return p;
    const unread = p.unread ?? { tracks: 0, clips: 0 };
    return { ...p, unread: { ...unread, notes: (unread.notes ?? 0) + leftOut } };
  }
  if (!hash.startsWith(OLD_PREFIX)) return null;
  const bytes = await pipe(fromBase64Url(hash.slice(OLD_PREFIX.length)), new DecompressionStream('deflate-raw'));
  return parseProject(unpackNotes(JSON.parse(new TextDecoder().decode(bytes))));
}

/** Tracks whose sound comes from a file (audio clips, in the timeline or the clip launcher, the Sampler, the Slicer, Drum Rack and Multi Sampler sounds): a link can't carry those. */
export function tracksNeedingFiles(project: ProjectSnapshot): string[] {
  const names = new Set<string>();
  for (const t of project.tracks) if (t.sample || t.slicer || t.rack?.pads.some((p) => p.soundId) || t.multi?.zones.length) names.add(t.name);
  for (const c of project.clips) if (c.audio) names.add(project.tracks.find((t) => t.id === c.trackId)?.name ?? 'Audio');
  for (const t of project.tracks) if (t.slots?.some((s) => s.clip.audio)) names.add(t.name);
  return [...names];
}
