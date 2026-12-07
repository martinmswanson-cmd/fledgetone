// Editable arpeggios in the running app (run with run.cjs):
//
//   APP_URL='http://localhost:5200/?studio' node scripts/audio-check/run.cjs scripts/audio-check/arp-edit.js
//
// Four bars of chords on the Harp (Real), linked to a copy at bar 5, arpeggiated with ring, swing
// and a little unevenness. Checked: the arpeggio is live and its linked copy follows; a change of
// its settings is one undo step, and Undo and Redo bring back the notes and the settings together;
// the piano roll's ARP controls change it (one undo step) while the song plays; a hand edit lets
// it go (its copy too), from the studio and from Pocket, and an undo of the edit brings it back; an export of it is the same twice,
// sample for sample, and not silent; and the Harp arpeggios and Fingerpicked guitar
// accompaniments made from the same chords export the same twice, at a sensible level.
// arg.live === false skips playing it live.
const T = await import('/src/store/timelineTypes.ts');
const ex = await import('/src/audio/exportWav.ts');
const store = await import('/src/store/timelineStore.ts');
const A = await import('/src/store/clipArp.ts');
const { accompanyChords } = await import('/src/store/smartActions.ts');
const { useTimelineStore } = store;
const st = () => useTimelineStore.getState();
const clipOf = (id) => st().clips.find((c) => c.id === id);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const bpm = 84;
const out = {};

// Am, F, C, G, a bar each, written as a player would (root, third, fifth, octave)
const chordNotes = [];
[['A3', 'C4', 'E4', 'A4'], ['F3', 'A3', 'C4', 'F4'], ['C4', 'E4', 'G4', 'C5'], ['G3', 'B3', 'D4', 'G4']].forEach((ch, b) => ch.forEach((note) => chordNotes.push({ note, startOffset: b, duration: '1m', velocity: 0.72 })));
const harp = mkTrack('harp', 'realHarp', T.defaultTrackFx());
const sketch = mkTrack('sketch', 'realGrandPiano', T.defaultTrackFx(), { isMuted: true });
const first = { ...mkClip('arp', 'harp', 1, 4, chordNotes), pattern: 'p1' };
const copy = { ...first, id: 'arp2', startBar: 5 };
const chords = mkClip('chords', 'sketch', 1, 4, chordNotes);
st().loadProject({ name: 'Arpeggio check', bpm, swing: 0, tempoPoints: [], tracks: [harp, sketch], clips: [first, copy, chords], markers: [], masterFx: T.DEFAULT_MASTER_FX, master: T.defaultMasterSettings(), loopRegion: { inBar: 1, outBar: 9, enabled: false } });

// Apply: one undo step, live, the copy follows
const settings = { style: 'upDown', octaves: 2, rateBars: 1 / 8, gate: 0.8, ring: true, swing: 0.25, human: 0.5, seed: 17 };
let past = st().past.length;
out.applied = st().applyArp('arp', settings);
out.applyOneStep = st().past.length - past === 1;
const a1 = clipOf('arp');
out.live = !!A.liveArp(a1);
out.notes = a1.notes.length;
out.copyFollows = clipOf('arp2').notes === a1.notes && clipOf('arp2').arp === a1.arp;

// A change of settings: one undo step; Undo and Redo bring back notes and settings together
past = st().past.length;
st().updateArp('arp', { ...A.arpSettingsOf(a1.arp), style: 'played', swing: 0.5 });
out.updateOneStep = st().past.length - past === 1;
const a2 = clipOf('arp');
out.updateChanged = a2.arp.sig !== a1.arp.sig && !!A.liveArp(a2) && a2.arp.style === 'played';
st().undo();
const u = clipOf('arp');
out.undoRestores = JSON.stringify(u.arp) === JSON.stringify(a1.arp) && A.arpSig(u.notes) === a1.arp.sig && JSON.stringify(u.notes) === JSON.stringify(a1.notes) && clipOf('arp2').arp.sig === a1.arp.sig;
st().redo();
const r = clipOf('arp');
out.redoRestores = JSON.stringify(r.arp) === JSON.stringify(a2.arp) && JSON.stringify(r.notes) === JSON.stringify(a2.notes) && clipOf('arp2').arp.sig === a2.arp.sig;

// An export, twice: sample for sample, and its level
const render = async () => {
  const s = st();
  const audio = await ex.renderArrangement({ clips: s.clips, tracks: s.tracks, bpm, swing: 0, masterFx: T.DEFAULT_MASTER_FX, master: s.master, startBar: 1, endBar: 9, ending: 'exact', sampleRate: 44100, peakCeilingDbtp: 30 });
  return [audio.getChannelData(0), audio.getChannelData(1)];
};
const compare = (x, y) => {
  if (x[0].length !== y[0].length) return `lengths ${x[0].length} vs ${y[0].length}`;
  let w = 0;
  for (let c = 0; c < 2; c++) for (let i = 0; i < x[c].length; i++) w = Math.max(w, Math.abs(x[c][i] - y[c][i]));
  return w === 0 ? 'same' : `differ by ${r1(20 * Math.log10(w))} dB`;
};
const level = (x) => {
  let p = 0, s = 0;
  for (const v of x[0]) {
    p = Math.max(p, Math.abs(v));
    s += v * v;
  }
  return { peakDb: r1(20 * Math.log10(p + 1e-12)), rmsDb: r1(10 * Math.log10(s / x[0].length + 1e-12)) };
};
const e1 = await render();
const e2 = await render();
out.exportTwice = compare(e1, e2);
out.exportLevel = level(e1);

// A hand edit (as any editor writes notes) lets it go, the copy too; an undo of it brings it back
st().checkpoint();
st().setClipNotes('arp', r.notes.map((n, i) => (i === 2 ? { ...n, velocity: 0.3 } : n)));
out.handEditLetsGo = !A.liveArp(clipOf('arp')) && !A.liveArp(clipOf('arp2'));
st().undo();
out.undoEditLiveAgain = !!A.liveArp(clipOf('arp')) && !!A.liveArp(clipOf('arp2'));
// The same from Pocket's piano roll (its section's notes, one softer)
const { editCell } = await import('/src/pocket/pocketCell.ts');
editCell('harp', { from: 1, to: 5 }, (notes) => notes.map((n, i) => (i === 0 ? { ...n, velocity: 0.31 } : n)));
const pocketArp = st().clips.filter((c) => c.trackId === 'harp' && c.startBar < 5);
out.pocketEditLetsGo = pocketArp.length > 0 && pocketArp.every((c) => !A.liveArp(c)) && !A.liveArp(clipOf('arp2') ?? {});
st().undo();
out.pocketUndoLiveAgain = !!A.liveArp(clipOf('arp')) && !!A.liveArp(clipOf('arp2'));

// The piano roll's ARP controls, while the song plays: the speed to 1/16, then Undo
let unhook = null;
if (arg.live !== false) {
  const { initAudio } = await import('/src/audio/engine.ts');
  await initAudio();
  unhook = store.connectTimelineToAudio();
  await st().play(1);
  await wait(1500);
}
st().openEditor('arp');
await wait(600);
const speed = document.querySelector('select[aria-label="Speed"]');
out.controlsShowLive = !!speed && [...document.querySelectorAll('span')].some((s) => s.textContent === 'ARP ●') && Math.abs(Number(speed.value) - 1 / 8) < 1e-9;
past = st().past.length;
if (speed) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(speed, String(1 / 16));
  speed.dispatchEvent(new Event('change', { bubbles: true }));
}
await wait(400);
const ui = clipOf('arp');
out.controlChanges = !!A.liveArp(ui) && Math.abs(ui.arp.rateBars - 1 / 16) < 1e-9 && ui.notes.length > r.notes.length && st().past.length - past === 1;
await wait(1200);
st().undo();
await wait(800);
out.controlUndo = JSON.stringify(clipOf('arp').arp) === JSON.stringify(a2.arp);
if (unhook) {
  st().stop();
  unhook();
}
st().closeEditor();

// The two accompaniments, from the chords: each exports the same twice, at a sensible level
for (const style of ['harpArp', 'fingerpick']) {
  const id = accompanyChords('chords', style, undefined, 3);
  const track = st().tracks.find((t) => t.id === id) ?? st().tracks[st().tracks.length - 1];
  const s = st();
  const only = s.tracks.map((t) => (t.id === track.id ? t : { ...t, isMuted: true }));
  const go = async () => {
    const audio = await ex.renderArrangement({ clips: s.clips, tracks: only, bpm, swing: 0, masterFx: T.DEFAULT_MASTER_FX, master: s.master, startBar: 1, endBar: 5, ending: 'exact', sampleRate: 44100, peakCeilingDbtp: 30 });
    return [audio.getChannelData(0), audio.getChannelData(1)];
  };
  const x = await go();
  const y = await go();
  const notes = s.clips.filter((c) => c.trackId === track.id).flatMap((c) => c.notes);
  out[style] = { instrument: track.instrumentKey, notes: notes.length, twice: compare(x, y), ...level(x) };
}
return out;
