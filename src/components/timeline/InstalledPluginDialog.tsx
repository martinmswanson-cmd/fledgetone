import React, { useEffect, useState } from 'react';
import { Loader2, Plug, RefreshCw } from 'lucide-react';
import { Modal } from './Modal';
import { useTimelineStore } from '../../store/timelineStore';
import { useUiStore } from '../../store/uiStore';
import { initAudio } from '../../audio/engine';
import { nativePluginsApi, type InstalledPlugin } from '../../native/desktopApp';
import { nativeUrl } from '../../audio/plugins/nativeAddress';

/**
 * The desktop app's list of the plugins installed on this computer (VST3), from Plugins ›
 * Instrument installed on this computer: picking an instrument makes a new Plugin track that
 * plays it (audio/plugins/nativeHost.ts) and opens its window. Effects are listed but can't be
 * added yet (they come with the next step of the desktop app's plugins).
 */
export const InstalledPluginDialog: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [plugins, setPlugins] = useState<InstalledPlugin[] | null>(null);
  const [error, setError] = useState<string | null>(() => (nativePluginsApi() ? null : 'Plugins installed on a computer play only in the Fledgetone desktop app.'));
  const [looking, setLooking] = useState(() => !!nativePluginsApi());

  /** Ask the desktop app for its list (`again`: look in the folders afresh, after installing one). */
  const ask = (again: boolean) =>
    nativePluginsApi()
      ?.list(again)
      .then(
        (list) => {
          setError(null);
          setPlugins([...list].sort((a, b) => Number(b.instrument) - Number(a.instrument) || a.name.localeCompare(b.name)));
        },
        (err) => setError(`Couldn't list the plugins: ${err instanceof Error ? err.message : String(err)}`)
      )
      .finally(() => setLooking(false));
  useEffect(() => void ask(false), []);
  const look = () => {
    setLooking(true);
    void ask(true);
  };

  const add = async (p: InstalledPlugin) => {
    await initAudio();
    const id = useTimelineStore.getState().addPluginTrack(nativeUrl(p.uid), p.name);
    const plugin = useTimelineStore.getState().tracks.find((t) => t.id === id)?.plugin;
    if (plugin) useUiStore.getState().setPluginWindow({ trackId: id, pluginId: plugin.id });
    onClose();
  };

  return (
    <Modal title="Add an instrument installed on this computer" onClose={onClose}>
      <div className="p-4 flex flex-col gap-3 text-xs text-forge-muted min-w-[22rem]">
        <p className="leading-snug">
          VST3 instruments installed on this computer. Each becomes a new track you play like any other, with its own window. A song that uses one
          plays it only on a computer that has it installed, and can't be exported yet.
        </p>
        {error && <p className="text-red-300 leading-snug">{error}</p>}
        {!plugins && !error && (
          <p className="flex items-center gap-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Looking for plugins… (the first time can take a few seconds)
          </p>
        )}
        {plugins && plugins.length === 0 && <p>No VST3 plugins are installed in the usual folder (Common Files › VST3).</p>}
        {plugins && plugins.length > 0 && (
          <div className="flex flex-col gap-1 max-h-[50vh] overflow-auto">
            {plugins.map((p) => (
              <button
                key={p.uid}
                type="button"
                disabled={!p.instrument}
                onClick={() => void add(p)}
                className="text-left px-2 py-1.5 rounded border border-forge-border hover:border-cyan-500/70 disabled:opacity-50 disabled:hover:border-forge-border text-forge-text"
                title={p.instrument ? `Add ${p.name} as a new track` : 'An effect: effects from this computer come later'}
              >
                <Plug className="inline w-3 h-3 mr-1.5 text-fuchsia-300" />
                {p.name} <span className="text-forge-muted">{[p.vendor, p.version].filter(Boolean).join(' ')}{p.instrument ? '' : ' · effect (later)'}</span>
              </button>
            ))}
          </div>
        )}
        <div className="flex justify-between gap-2">
          <button type="button" disabled={looking} onClick={look} className="h-8 px-3 flex items-center gap-1.5 rounded-md border border-forge-border hover:text-forge-text disabled:opacity-50" title="Look again, after installing a plugin">
            <RefreshCw className={`w-3.5 h-3.5 ${looking ? 'animate-spin' : ''}`} /> Look again
          </button>
          <button type="button" onClick={onClose} className="h-8 px-3 rounded-md border border-forge-border hover:text-forge-text">
            Cancel
          </button>
        </div>
      </div>
    </Modal>
  );
};
