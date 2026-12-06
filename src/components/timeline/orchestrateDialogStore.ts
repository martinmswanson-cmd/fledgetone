/**
 * Which clip the Orchestrate dialog (OrchestrateDialog.tsx) is open on, if any. Kept apart so the
 * clip menu and the search palette can open it.
 */
import { create } from 'zustand';

export const useOrchestrateDialog = create<{ clipId: string | null }>(() => ({ clipId: null }));

/** Open Orchestrate on a clip. */
export function openOrchestrate(clipId: string): void {
  useOrchestrateDialog.setState({ clipId });
}
