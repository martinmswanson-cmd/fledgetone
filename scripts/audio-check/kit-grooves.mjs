// Three original drum grooves to compare kits on (kit-compare.mjs --groove), each a one-track song
// with no effects or sends, made with the starters' own helpers: `ghosts` (quiet ghost notes round
// a soft backbeat), `hats` (dense closed hats with open ones) and `backbeat` (kick and snare hit
// hard, hats on the 8ths). Written for these checks, so they can go in the repository and be
// shared; every row they use is recorded in the Studio, Session and Brush Kits alike.
//
// Each is 4 bars. The same ids every time, so each plays exactly alike every time it is built.
import './hit-check.mjs'; // (registers the .ts resolver)

const { clip, D, master, project, track } = await import('../../src/store/starterKit.ts');
const { everyBar } = await import('../../src/store/demoSong.ts');
const { withStableIds } = await import('../../src/store/timelineTypes.ts');
const { parseProject, serializeProject } = await import('../../src/store/project.ts');

/** One drum track playing `steps` (4 bars of 16ths) at `bpm`. */
const groove = (id, name, bpm, swing, steps) => () =>
  withStableIds(`groove_${id}`, () => {
    const drums = track('Kit', 'sessionKit', { volume: -7 });
    const song = project(name, bpm, swing, [1, 5], [drums], [clip(drums, name, 1, 4, steps)], [], master({ on: false }, { on: false }, 'gentle'));
    // (through the file format and back, so it is the song a saved file opens as)
    return serializeProject(parseProject(serializeProject(song)));
  });

/** Each groove's song, by name. */
export const GROOVES = {
  ghosts: groove('ghosts', 'Ghost notes', 92, 0.2, everyBar(4, (b) => [
    [0, D.kick, 0.7], [b % 2 ? 9 : 7, D.kick, 0.5], [10, D.kick, 0.6],
    [4, D.snare, 0.55], [12, D.snare, 0.58],
    ...[2, 6, 9, 11, 15].filter((s) => !(b % 2 && s === 9)).map((s, i) => [s + 0.05, D.snare, 0.14 + 0.03 * (i % 3)]),
    ...[0, 2, 4, 6, 8, 10, 12, 14].map((s) => [s, D.closedHat, s % 4 ? 0.3 : 0.42]),
  ])),
  hats: groove('hats', 'Open and closed hats', 104, 0, everyBar(4, (b) => [
    [0, D.kick, 0.8], [6, D.kick, 0.6], [8, D.kick, 0.75],
    [4, D.snare, 0.7], [12, D.snare, 0.72],
    ...Array.from({ length: 16 }, (_, s) => ((b % 2 ? [6, 14] : [14]).includes(s) ? [s, D.openHat, 0.6] : [s, D.closedHat, s % 4 === 0 ? 0.65 : s % 2 ? 0.3 : 0.48])),
  ])),
  backbeat: groove('backbeat', 'Hard backbeat', 118, 0, everyBar(4, (b) => [
    [0, D.kick, 0.98], [8, D.kick, 0.95], ...(b % 2 ? [[10, D.kick, 0.85]] : [[7, D.kick, 0.8]]),
    [4, D.snare, 1], [12, D.snare, 1],
    ...[0, 2, 4, 6, 8, 10, 12, 14].map((s) => [s, D.closedHat, s % 4 ? 0.6 : 0.85]),
  ])),
};
