/**
 * Whether the Glissando dialog (GlissandoDialog.tsx) is open, and on what: a clip, the notes picked
 * in it (none: the whole clip) and the piano roll's scale, if one is set there. Kept apart so the
 * piano roll, the clip menu and the search can open it.
 */
import { create } from 'zustand';
import type { Scale } from '../../store/noteTools';

/** What the open Glissando dialog works on. */
export interface GlissandoTarget {
  clipId: string;
  noteIds: string[];
  /** The piano roll's scale (null: none set there, so the song's key) */
  scale: Scale | null;
}

export const useGlissandoDialog = create<{ open: GlissandoTarget | null }>(() => ({ open: null }));

/** Open Glissando on a clip: on the notes with `noteIds`, or with none, every note in it. */
export function openGlissando(clipId: string, noteIds: readonly string[] = [], scale: Scale | null = null): void {
  useGlissandoDialog.setState({ open: { clipId, noteIds: [...noteIds], scale } });
}
