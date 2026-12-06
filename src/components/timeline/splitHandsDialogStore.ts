/**
 * Which clip the Split hands dialog (SplitHandsDialog.tsx) is open on, if any. Kept apart so the
 * clip menu and the search palette can open it.
 */
import { create } from 'zustand';

export const useSplitHandsDialog = create<{ clipId: string | null }>(() => ({ clipId: null }));

/** Open Split hands on a clip. */
export function openSplitHands(clipId: string): void {
  useSplitHandsDialog.setState({ clipId });
}
