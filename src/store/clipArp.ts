/**
 * An arpeggio that stays editable (Clip.arp): the piano roll's ARP keeps the chords it was made
 * from and its settings, so changing the pattern, speed, length, swing or unevenness later works
 * the notes out again from the chords (chordTools.ts arpNotes), one undo step each. The clip's
 * notes are always real notes, so everything that plays, exports, freezes or draws a song reads
 * them as it reads any other: nothing expands at playback.
 *
 * It's live only while the clip's notes are the ones it wrote, checked by a signature of their
 * content (`sig`, ids left out). Any other edit, from the piano roll, Pocket, the agent or a tool,
 * changes the notes and so lets the arpeggio go without each of them having to know: the notes
 * stay as they are and the settings no longer change them (an undo of that edit brings it back).
 * Linked clips share it with their notes (patterns.ts). Plain logic, so Node can unit-test it.
 */
import type { ArpSettings, ArpStyle, Clip, ClipArp, NoteEvent } from './timelineTypes';

const STYLES: readonly ArpStyle[] = ['up', 'down', 'upDown', 'downUp', 'converge', 'pinky', 'thumb', 'random', 'played'];
/** The most notes an arpeggio keeps as its source (more than any clip's chords need). */
const SOURCE_MAX = 4096;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** FNV-1a over a string from `basis`, as 8 hex digits. */
function fnv(text: string, basis: number): string {
  let h = basis >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** A value as JSON with every object's keys in order (so a note's curves read the same whichever lane was drawn first). */
const sortedJson = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(sortedJson).join(',')}]`
    : isObj(v)
      ? `{${Object.keys(v)
          .filter((k) => v[k] !== undefined)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${sortedJson(v[k])}`)
          .join(',')}}`
      : (JSON.stringify(v) ?? '');

/** One note's content as text: everything but its id. */
const noteText = (n: NoteEvent): string => `${n.note}|${n.startOffset}|${n.duration}|${n.velocity}|${n.chance ?? ''}|${n.cond ? `${n.cond.n}/${n.cond.of}` : ''}|${n.expr ? sortedJson(n.expr) : ''}`;

const sigMemo = new WeakMap<readonly NoteEvent[], string>();
/**
 * The signature of a clip's notes: their pitches, places, lengths, velocities, chances and
 * expression, in any order, ids left out (a copy of the clip, with new ids, has the same one).
 */
export function arpSig(notes: readonly NoteEvent[]): string {
  const known = sigMemo.get(notes);
  if (known) return known;
  const text = notes.map(noteText).sort().join('\n');
  const sig = `${notes.length.toString(36)}-${fnv(text, 0x811c9dc5)}${fnv(text, 0x050c5d1f)}`;
  sigMemo.set(notes, sig);
  return sig;
}

/** The clip's arpeggio while it's live (its notes are the ones it wrote), else null. */
export function liveArp(clip: Pick<Clip, 'notes' | 'arp'>): ClipArp | null {
  return clip.arp && clip.arp.sig === arpSig(clip.notes) ? clip.arp : null;
}

/** The clip without an arpeggio that's no longer live (a saved file, the agent's edits and a link don't carry one). */
export function withoutStaleArp<C extends Pick<Clip, 'notes' | 'arp'>>(clip: C): C {
  if (!clip.arp || liveArp(clip)) return clip;
  const { arp: _arp, ...rest } = clip;
  return rest as C;
}

/** Settings as the app keeps them: in range, the optional ones only when they do something. */
export function cleanArpSettings(s: ArpSettings): ArpSettings {
  const swing = Math.max(0, Math.min(0.75, s.swing ?? 0));
  const human = Math.max(0, Math.min(1, s.human ?? 0));
  return {
    style: STYLES.includes(s.style) ? s.style : 'up',
    octaves: Math.max(1, Math.min(3, Math.round(s.octaves))),
    rateBars: Math.max(1 / 64, Math.min(4, s.rateBars)),
    gate: Math.max(0.1, Math.min(4, s.gate)),
    ...(s.ring ? { ring: true as const } : {}),
    ...(swing > 0 ? { swing } : {}),
    ...(human > 0 ? { human } : {}),
    seed: Math.max(1, Math.floor(s.seed) >>> 0 || 1),
  };
}

/** The settings of an arpeggio (what the ARP controls show), without its notes. */
export function arpSettingsOf(arp: ClipArp): ArpSettings {
  const { source: _source, only: _only, sig: _sig, ...settings } = arp;
  return settings;
}

/** The arpeggio to keep with `notes` (the notes it wrote from `source`). */
export function makeClipArp(settings: ArpSettings, source: NoteEvent[], only: readonly string[] | undefined, notes: readonly NoteEvent[]): ClipArp {
  return { ...cleanArpSettings(settings), source, ...(only ? { only: [...only] } : {}), sig: arpSig(notes) };
}

/**
 * A clip's arpeggio from a file: kept only when it's whole and still matches the clip's notes
 * (else it's dropped, and the notes play as they are). `notes` are the notes as read; `rawNotes`
 * as the file wrote them, when every one could be read: the file check tidies some notes (a
 * chance of 1 left out, a length written another way, a curve cut at the note's end) without
 * changing what plays, so a match against the notes as written counts too, and the arpeggio is
 * signed again for the notes as read. `readNote` reads one source note, or null.
 */
export function normalizeClipArp(raw: unknown, notes: readonly NoteEvent[], readNote: (n: unknown) => NoteEvent | null, rawNotes?: readonly unknown[]): ClipArp | undefined {
  if (!isObj(raw) || !STYLES.includes(raw.style as ArpStyle) || !isNum(raw.octaves) || !isNum(raw.rateBars) || !isNum(raw.gate) || !isNum(raw.seed)) return undefined;
  if (typeof raw.sig !== 'string' || raw.sig.length > 40) return undefined;
  const sig = arpSig(notes);
  const written = () => !!rawNotes && rawNotes.length === notes.length && rawNotes.every(isObj) && raw.sig === arpSig(rawNotes as unknown as readonly NoteEvent[]);
  if (raw.sig !== sig && !written()) return undefined;
  if (!Array.isArray(raw.source) || !raw.source.length || raw.source.length > SOURCE_MAX) return undefined;
  const source: NoteEvent[] = [];
  for (const n of raw.source) {
    const read = readNote(n);
    if (!read) return undefined;
    source.push(read);
  }
  const only = Array.isArray(raw.only) ? raw.only.filter((x): x is string => typeof x === 'string').slice(0, SOURCE_MAX) : undefined;
  const settings = cleanArpSettings({
    style: raw.style as ArpStyle,
    octaves: raw.octaves,
    rateBars: raw.rateBars,
    gate: raw.gate,
    ...(raw.ring === true ? { ring: true as const } : {}),
    ...(isNum(raw.swing) ? { swing: raw.swing } : {}),
    ...(isNum(raw.human) ? { human: raw.human } : {}),
    seed: raw.seed,
  });
  return { ...settings, source, ...(only ? { only } : {}), sig };
}
