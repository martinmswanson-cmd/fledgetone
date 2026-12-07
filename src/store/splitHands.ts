/**
 * Split hands: a piano part's notes divided into what the left hand plays and what the right hand
 * plays, so each hand can go on its own track (its own level, Human, EQ and reverb). Two ways: at
 * a split note (everything below it is the left hand), or by following the hands, where notes that
 * start together are shared out so each hand stays within its reach and close to where it was.
 *
 * Pure: plain note lists in, plain note lists out. Every note goes to exactly one hand, unchanged
 * (same object, same id), in the order it came in. No randomness: the same notes always split the
 * same way. Orchestrate (orchestrate.ts) shares the hands and the notes played at once to find
 * its voices.
 */
import type { NoteEvent } from './timelineTypes';
import { durationToBars } from './timelineTypes';
import { midiOf } from './noteTools';

/** The two hands' notes. */
export interface Hands {
  left: NoteEvent[];
  right: NoteEvent[];
}

/** How a part is split: at a note, or by following the hands. */
export type SplitMode = 'at' | 'hands';

/** Middle C: the split note when the notes leave no clear gap between the hands. */
export const MIDDLE_C = 60;
/** The narrowest gap (semitones) between two notes used that counts as the space between the hands. */
const MIN_GAP = 5;
/** Where a split can fall: from C3 to C5 (a gap far above or below is inside one hand). */
const SPLIT_LOW = 48;
const SPLIT_HIGH = 72;
/** Notes starting this close together (bars) are played at once: a chord, or a slightly rolled one. */
const TOGETHER = 1 / 64;
/** How far one hand reaches without stretching, in semitones (a ninth, a tenth for most players). */
export const HAND_SPAN = 14;

/** A note's MIDI number (middle C for a name that isn't a note). */
export const notePitch = (n: Pick<NoteEvent, 'note'>): number => {
  const m = midiOf(n.note);
  return Number.isFinite(m) ? m : MIDDLE_C;
};
const pitchOf = notePitch;

/**
 * The notes played at once (starting within a 64th of a bar of the first of them), as indices into
 * `notes`: the groups in time order, each low to high (then as they came).
 */
export function playedTogether(notes: readonly Pick<NoteEvent, 'note' | 'startOffset'>[]): number[][] {
  const pitches = notes.map(notePitch);
  const order = notes.map((_, i) => i).sort((a, b) => notes[a].startOffset - notes[b].startOffset || pitches[a] - pitches[b] || a - b);
  const groups: number[][] = [];
  for (let i = 0; i < order.length; ) {
    const start = notes[order[i]].startOffset;
    let end = i + 1;
    while (end < order.length && notes[order[end]].startOffset - start < TOGETHER - 1e-9) end++;
    groups.push(order.slice(i, end).sort((a, b) => pitches[a] - pitches[b] || a - b));
    i = end;
  }
  return groups;
}

/**
 * The split note for a part: where the widest gap in the notes used falls between C3 and C5 (the
 * note just above the gap: it and everything above is the right hand), if it's at least a fourth;
 * else middle C. Of two gaps as wide, the one nearer middle C.
 */
export function suggestSplitPoint(notes: readonly NoteEvent[]): number {
  const used = [...new Set(notes.map(pitchOf))].sort((a, b) => a - b);
  let best = MIDDLE_C;
  let bestGap = MIN_GAP - 1;
  for (let i = 1; i < used.length; i++) {
    const gap = used[i] - used[i - 1];
    const at = used[i];
    if (at < SPLIT_LOW || at > SPLIT_HIGH) continue;
    if (gap > bestGap || (gap === bestGap && bestGap >= MIN_GAP && Math.abs(at - MIDDLE_C) < Math.abs(best - MIDDLE_C))) {
      best = at;
      bestGap = gap;
    }
  }
  return best;
}

/** Notes below `midi` to the left hand; `midi` and above to the right. */
export function splitAtPitch(notes: readonly NoteEvent[], midi: number): Hands {
  const left: NoteEvent[] = [];
  const right: NoteEvent[] = [];
  for (const n of notes) (pitchOf(n) < midi ? left : right).push(n);
  return { left, right };
}

const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** What a new note costs a hand still holding notes down (in semitones moved): the free hand is the likelier one. */
const BUSY = 4;

/**
 * What a hand playing `pitches` (low to high) from `at` costs: how far it moves, a stretch past its
 * span, more notes than fingers, and new notes while it still holds others (`busy`).
 */
function handCost(pitches: readonly number[], at: number, span: number, busy: boolean): number {
  if (!pitches.length) return 0;
  let cost = 0;
  for (const p of pitches) cost += Math.abs(p - at) + (busy ? BUSY : 0);
  const stretch = pitches[pitches.length - 1] - pitches[0] - span;
  if (stretch > 0) cost += 4 * stretch;
  if (pitches.length > 5) cost += 8 * (pitches.length - 5);
  return cost;
}

/**
 * Follow the hands: notes starting together (within a 64th of a bar) are played at once, and each
 * such group is cut in two by pitch (the lowest notes to the left hand) where it costs least: each
 * hand moving as little as it can from where it last played, reaching no wider than `span`
 * semitones, five fingers each, and a hand still holding notes down less likely to play a new one
 * than a free hand. So a right hand that dips under middle C stays the right hand, a left hand
 * rolling up past it under a held chord stays the left hand, and a left-hand chord spread wider
 * than an octave stays together. Each hand starts on the notes on its side of the suggested split
 * note.
 */
export function splitByHands(notes: readonly NoteEvent[], { span = HAND_SPAN }: { span?: number } = {}): Hands {
  if (!notes.length) return { left: [], right: [] };
  const pitches = notes.map(pitchOf);
  const split = suggestSplitPoint(notes);
  const below = pitches.filter((p) => p < split);
  const above = pitches.filter((p) => p >= split);
  let leftAt = below.length ? median(below) : split - 7;
  let rightAt = above.length ? median(above) : split + 7;
  const toLeft = new Set<number>();
  // Until when (bars) each hand holds a note down
  let leftHeld = -Infinity;
  let rightHeld = -Infinity;
  // In time order, grouped into notes played at once
  for (const group of playedTogether(notes)) {
    const start = notes[group[0]].startOffset;
    const ps = group.map((g) => pitches[g]);
    // Where to cut: the left hand takes the lowest `cut` notes (ties: the cut nearer the middle of the group)
    let cut = 0;
    let best = Infinity;
    for (let c = 0; c <= ps.length; c++) {
      const cost = handCost(ps.slice(0, c), leftAt, span, leftHeld > start + TOGETHER) + handCost(ps.slice(c), rightAt, span, rightHeld > start + TOGETHER);
      if (cost < best - 1e-9) {
        best = cost;
        cut = c;
      }
    }
    for (let k = 0; k < group.length; k++) {
      const n = notes[group[k]];
      const end = n.startOffset + durationToBars(n.duration);
      if (k < cut) {
        toLeft.add(group[k]);
        leftHeld = Math.max(leftHeld, end);
      } else rightHeld = Math.max(rightHeld, end);
    }
    // Each hand moves most of the way to where it now plays
    if (cut > 0) leftAt = 0.3 * leftAt + 0.7 * mean(ps.slice(0, cut));
    if (cut < ps.length) rightAt = 0.3 * rightAt + 0.7 * mean(ps.slice(cut));
  }
  const left: NoteEvent[] = [];
  const right: NoteEvent[] = [];
  notes.forEach((n, i) => (toLeft.has(i) ? left : right).push(n));
  return { left, right };
}

/** A part split one way or the other: at `at` (a MIDI note; absent: the suggested one), or by following the hands. */
export function splitHands(notes: readonly NoteEvent[], mode: SplitMode, at?: number): Hands {
  return mode === 'hands' ? splitByHands(notes) : splitAtPitch(notes, at ?? suggestSplitPoint(notes));
}
