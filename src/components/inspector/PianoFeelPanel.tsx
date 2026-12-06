/**
 * The Track Inspector's Piano section, on a recorded piano (Track.pianoMic, Track.mechanics,
 * Track.softPedal; see pianoFeel.ts): where the mics are (Close, Player, Room), how loud the keys
 * and dampers are, and the soft pedal. Not the on-screen keyboard (PianoPanel.tsx). Each pick and
 * each slider drag is one undo step; a change is heard from the next note.
 */
import React from 'react';
import { Piano } from 'lucide-react';
import { useTimelineStore } from '../../store/timelineStore';
import type { Track } from '../../store/timelineTypes';
import { INSTRUMENTS } from '../../audio/instrumentCatalog';
import { isRecordedPiano, MECHANICS_MAX } from '../../audio/samplers/pianoFeel';
import { FxChoice, FxSlider } from './InsertFx';

const st = useTimelineStore.getState;
type Mic = 'close' | 'player' | 'room';
const MICS: ReadonlyArray<{ value: Mic; label: string; title: string }> = [
  { value: 'close', label: 'Close', title: 'Mics over the strings: brighter and closer, a sharper strike, more of the keys' },
  { value: 'player', label: 'Player', title: 'Where the player sits: the piano as recorded' },
  { value: 'room', label: 'Room', title: 'Mics out in the room: further back, a softer top, more of the room around it' },
];
const mechanicsText = (v: number) => (v < 0.005 ? 'Off' : `${Math.round(v * 100)}%`);

export const PianoFeelPanel: React.FC<{ track: Track }> = ({ track }) => {
  if (!isRecordedPiano(INSTRUMENTS[track.instrumentKey])) return null;
  const accent = '#e7d3b0';
  const mic: Mic = track.pianoMic ?? 'player';
  const changed = mic !== 'player' || track.mechanics !== undefined || !!track.softPedal;
  return (
    <div data-search="piano mic mechanics" className="flex flex-col gap-2 bg-forge-bg p-2.5 rounded-lg border shadow-md transition-colors" style={{ borderColor: changed ? `${accent}66` : undefined }}>
      <div className="flex items-center gap-1.5">
        <Piano className="w-3.5 h-3.5" style={{ color: accent }} />
        <span className="text-[11px] font-mono font-bold tracking-wider uppercase text-white">Piano</span>
      </div>
      <FxChoice label="Mic" value={mic} options={MICS} onChange={(m) => st().setTrackFeel(track.id, { pianoMic: m === 'player' ? undefined : m })} accent={accent} disabled={false} />
      <FxSlider
        label="Mechanics"
        value={track.mechanics ?? 1}
        min={0}
        max={MECHANICS_MAX}
        step={0.05}
        format={mechanicsText}
        onChange={(v) => st().setTrackFeel(track.id, { mechanics: Math.abs(v - 1) < 1e-9 ? undefined : v }, false)}
        reset={1}
        accent={accent}
        disabled={false}
      />
      <label data-search="soft pedal" className="flex items-center gap-2 text-[11px] text-forge-text cursor-pointer" title="The soft pedal (una corda) down: every note darker and rounder, and a little quieter, as on a grand.">
        <input type="checkbox" className="accent-amber-200" checked={!!track.softPedal} onChange={(e) => st().setTrackFeel(track.id, { softPedal: e.target.checked ? true : undefined })} />
        Soft pedal
        <span className="text-forge-muted text-[10px]">darker, rounder, quieter</span>
      </label>
    </div>
  );
};
