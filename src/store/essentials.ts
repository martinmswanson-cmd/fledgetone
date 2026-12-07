/**
 * The Essentials shelf of the plugin browser (PluginBrowser.tsx): the everyday effects a mix
 * reaches for (phaser, flanger, width, transient shaper, limiter...), named for what they do
 * rather than by their plugin names, each pointing at one of the built-in plugins. Plain data with
 * no Web Audio or store in it, so Node can check every entry is in the catalog.
 *
 * Only families under MIT-style licences (Fledgetone's own, mda, airwindows, faust) are listed,
 * so every entry is in every build, the one without the GPL plugins included.
 */
import type { BuiltinPluginInfo, PluginFamily } from '../audio/plugins/pluginTypes';

export interface EssentialEffect {
  /** family/name of the built-in plugin, as favourites and recents store it */
  key: string;
  /** What it is, in a musician's words: the row's title */
  role: string;
  /** One line on what it does for the sound */
  about: string;
}

/** The shelf, in the order it shows: movement, stereo, dynamics, pitch, then space and colour. */
export const ESSENTIALS: readonly EssentialEffect[] = [
  { key: 'faust/Phaser', role: 'Phaser', about: 'A slow sweeping swirl, for keys, pads and guitars.' },
  { key: 'faust/Flanger', role: 'Flanger', about: 'A jet-like sweep, metallic when pushed: drums, risers, a whole bus.' },
  { key: 'airwindows/StereoEnsemble', role: 'Ensemble', about: 'A thick, wide chorus that turns one string or pad into a section.' },
  { key: 'fledge-shape/Fledge Shape', role: 'Rhythmic volume, filter or pan', about: 'A shape that repeats in time with the song: a sidechain feel, a pulsing filter, an auto-pan.' },
  { key: 'mda/Image', role: 'Stereo width', about: 'Wider or narrower, balance and rotation, by mid and side.' },
  { key: 'mda/Stereo', role: 'Mono to stereo', about: 'Spreads a mono sound across both sides with short delays.' },
  { key: 'mda/Transient', role: 'Transient shaper', about: 'More or less attack and more or less sustain: punchier drums, softer plucks.' },
  { key: 'mda/Limiter', role: 'Limiter', about: 'Catches the peaks so a track or bus never goes over.' },
  { key: 'mda/RezFilter', role: 'Envelope filter', about: 'A resonant filter that opens as you play harder: funk bass, quacking synths.' },
  { key: 'faust/Pitch Shifter', role: 'Pitch shifter', about: 'Moves the pitch up or down, keeping the timing: octaves, fifths, detuned doubles.' },
  { key: 'fledge-shifter/Fledge Shifter', role: 'Frequency shifter', about: 'Moves every frequency by the same amount: metallic, inharmonic, eerie.' },
  { key: 'mda/RingMod', role: 'Ring modulator', about: 'Bell-like and robotic tones from any sound.' },
  { key: 'fledge-repeat/Fledge Repeat', role: 'Beat repeat', about: 'Stutters and repeats a slice of the beat in time with the song.' },
  { key: 'fledge-heat/Fledge Heat', role: 'Saturation', about: 'Warmth and grit in three bands, from gentle tape to hard drive.' },
  { key: 'faust/Lush Reverb', role: 'Big reverb', about: 'A huge, moving, shimmering space for pads and leads.' },
];

/** The shelf's entries found among `families`, in the shelf's order (one missing is left out). */
export function essentialEntries(families: readonly PluginFamily[]): Array<{ family: PluginFamily; info: BuiltinPluginInfo; key: string; essential: EssentialEffect }> {
  const out: Array<{ family: PluginFamily; info: BuiltinPluginInfo; key: string; essential: EssentialEffect }> = [];
  for (const essential of ESSENTIALS) {
    const slash = essential.key.indexOf('/');
    const family = families.find((f) => f.family === essential.key.slice(0, slash));
    const info = family?.plugins.find((p) => p.name === essential.key.slice(slash + 1));
    if (family && info) out.push({ family, info, key: essential.key, essential });
  }
  return out;
}
