/**
 * Whether the Breathe dialog (BreatheDialog.tsx) is open, and the settings it last breathed with,
 * so it opens the way it was left. Kept apart so the Song menu and the search palette can open it.
 */
import { create } from 'zustand';
import type { BreatheChoice } from '../../store/breatheSong';

/** The settings the dialog starts on: every 4 measures, 8% slower, a measure's ease, a V back up, a ritardando. */
export const BREATHE_DEFAULTS: Required<Omit<BreatheChoice, 'replace'>> = { phrase: 4, amount: 0.08, ends: 'measures', recover: 1, easeBars: 1, ritardando: true };

export const useBreatheDialog = create<{ open: boolean; choice: Required<Omit<BreatheChoice, 'replace'>> }>(() => ({ open: false, choice: BREATHE_DEFAULTS }));

/** Open the Breathe dialog. */
export const openBreathe = (): void => useBreatheDialog.setState({ open: true });
