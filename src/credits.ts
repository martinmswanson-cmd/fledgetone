/**
 * Where every recorded instrument's samples come from, by the start of their address. The Credits
 * in the guide are generated from this and the instrument list (`npm run guide-tables`), and a
 * test fails if an instrument loads samples from a source that isn't listed here, or if the guide's
 * tables are out of date.
 */
export interface SampleCredit {
  /** Every sample address starting with one of these is from this source */
  prefixes: string[];
  /** Who made the samples and where they come from (Markdown) */
  samples: string;
  /** The licence (Markdown) */
  licence: string;
  /** A file next to the hosted recordings (public/fledgetone-samples/) with the licence's full text, where it asks to be kept with them */
  licenceFile?: string;
}

const CC_BY = '[CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)';
const CC0 = '[CC0](https://creativecommons.org/publicdomain/zero/1.0/) (public domain)';
const CC_BY_4 = '[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)';
const CC_BY_SA = '[CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)';
const NB = 'https://raw.githubusercontent.com/nbrosowsky/tonejs-instruments/master/samples/';
const GLEITZ = "Benjamin Gleitzman's [MIDI.js Soundfonts](https://github.com/gleitz/midi-js-soundfonts)";
/** The FluidR3 GM SoundFont's licence: Frank Wen released it under the MIT licence (its README and COPYING) */
const FLUID_MIT = '[MIT](https://opensource.org/license/mit) (Frank Wen\'s licence for the SoundFont)';
/** The recordings hosted with the app (public/fledgetone-samples/) */
const HOSTED = 'fledgetone-samples/';

export const SAMPLE_CREDITS: SampleCredit[] = [
  { prefixes: [`${NB}bass-electric/`, `${NB}guitar-electric/`, `${NB}saxophone/`], samples: 'Karoryfer Samples, via [tonejs-instruments](https://github.com/nbrosowsky/tonejs-instruments)', licence: CC_BY },
  {
    prefixes: [`${NB}violin/`, `${NB}harp/`, `${NB}trumpet/`, `${NB}french-horn/`, `${NB}flute/`],
    samples: 'Versilian Studios Orchestra (VSCO 2), via [tonejs-instruments](https://github.com/nbrosowsky/tonejs-instruments)',
    licence: CC_BY,
  },
  {
    prefixes: [
      'cello-sustain', 'cello-spiccato', 'violins-sustain', 'violins-spiccato', 'violas-sustain', 'violas-spiccato', 'strings-pizzicato',
      'strings-tremolo', 'solo-violin', 'harp', 'flute-staccato', 'oboe', 'clarinet', 'bassoon', 'horn-staccato',
      'trumpet-staccato', 'trombone-staccato', 'marimba', 'xylophone', 'glockenspiel', 'pipe-organ', 'chapel-organ',
      'muted-trumpet', 'piccolo', 'muted-horn',
    ].map((set) => `${HOSTED}${set}/`),
    samples:
      'Strings, woodwinds (and a piccolo), brass (and a trumpet with a harmon mute and a muted horn), harp, mallets and organ from the [Versilian Community Sample Library, VSCO 2 CE](https://github.com/sgossner/VSCO-2-CE) by Versilian Studios (converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: ['timpani', 'tubular-bells', 'vibraphone', 'harpsichord', 'harpsichord-release', 'piano-release', 'kalimba', 'tenor-sax', 'harmonica', 'harmonica-long', 'harmonica-short', 'harmonica-release', 'ocarina', 'zither', 'concert-bass-drum', 'recorder', 'studio-grand', 'old-upright', 'folk-harp', 'glass-harp', 'mbira', 'balafon', 'bowed-psaltery', 'bowed-psaltery-short', 'bowed-psaltery-release', 'hand-chimes', 'gong', 'didgeridoo'].map((set) => `${HOSTED}${set}/`),
    samples:
      'Timpani, tubular bells, vibraphone, harpsichord, kalimba, tenor saxophone, harmonica, ocarina, zither (dan tranh), concert bass drum, baroque recorders, a grand and an upright piano, a folk harp, wine glasses, a mbira, a balafon, a bowed psaltery, hand chimes, a gong, a didgeridoo, and the harpsichord and piano release sounds from the [Versilian Community Sample Library (VCSL)](https://github.com/sgossner/VCSL) by Versilian Studios (converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: ['violin', 'viola', 'cello', 'contrabass', 'nylon-guitar', 'soprano-sax', 'concert-flute', 'alto-flute', 'bass-flute', 'bass-clarinet', 'bass-trombone', 'alto-sax-vib', 'trumpet-vib', 'french-horn', 'tenor-trombone', 'tuba-iowa'].map((set) => `${HOSTED}${set}/`),
    samples:
      'Solo violin, viola, cello and double bass, bowed, a nylon-string classical guitar (played by Brian Penkrot), soprano and alto saxophones, a concert flute with vibrato, alto and bass flutes, bass clarinet, trumpet, French horn, tenor and bass trombones and tuba, from the [University of Iowa Musical Instrument Samples](https://theremin.music.uiowa.edu/MIS.html) by Lawrence Fritts and the University of Iowa Electronic Music Studios (split into single notes and converted to MP3, hosted with the app)',
    licence: 'Free to download and use for any project, without restrictions (the studios\' statement)',
  },
  {
    prefixes: [`${HOSTED}celesta/`],
    samples: 'Celesta from [A Sampled Celesta](https://gitlab.com/echoparallax/a-sampled-celesta) by Neil Bickford (converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: [`${HOSTED}steel-drums/`],
    samples: 'Steel drums from [jSteelDrum](https://github.com/sfzinstruments/jlearman.SteelDrum) by jlearman (converted to MP3, hosted with the app)',
    licence: 'The Unlicense (public domain)',
  },
  {
    prefixes: [`${HOSTED}electric-piano/`],
    samples: 'Electric piano from [E-Pianos](https://github.com/sfzinstruments/GregSullivan.E-Pianos) by Greg Sullivan (converted to MP3, hosted with the app)',
    licence: CC_BY,
  },
  {
    prefixes: [`${HOSTED}soft-piano/`],
    samples: 'Soft piano from [Osiris Piano](https://github.com/sfzinstruments/Osiris_Piano) by Versilian Studios and Karoryfer Lecolds (converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: [`${HOSTED}steel-guitar/`],
    samples: 'Steel-string guitar from the [Meta Steel Guitar](https://github.com/facebookincubator/Meta-open-sound) by Meta (converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: [`${HOSTED}erhu/`, `${HOSTED}erhu-short/`],
    samples: 'Erhu from [aliexpress-erhu](https://github.com/sfzinstruments/aliexpress-erhu) by the sfzinstruments project (converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: [`${HOSTED}banjo/`],
    samples: 'Banjo from [ganjo](https://github.com/sfzinstruments/ganjo) by itsclipping (converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: [`${HOSTED}choir/`, `${HOSTED}choir-ooh/`],
    samples: 'Choirs made from the held "a" and "u" vowels of [VocalSet](https://zenodo.org/records/1193957) by Julia Wilkins, Prem Seetharaman, Alison Wahl and Bryan Pardo (20 singers, each moved onto the choir\'s notes with the vowel kept and layered into sections; converted to MP3, hosted with the app)',
    licence: CC_BY_4,
  },
  {
    prefixes: ['solo-voice', 'solo-voice-short', 'solo-voice-slur'].map((set) => `${HOSTED}${set}/`),
    samples: 'Solo voice from the [legato vocal tutorial](https://github.com/sfzinstruments/legato_vocal_tutorial) by Karoryfer Samples (converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: [`${HOSTED}chops-soul/`],
    samples: 'Soul vocal chops from the sung "a" of the [legato vocal tutorial](https://github.com/sfzinstruments/legato_vocal_tutorial) by Karoryfer Samples (tuned onto the keys, converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: [`${HOSTED}chops-airy/`],
    samples: 'Airy vocal chops from the "Air" recordings of [OddVoices](https://gitlab.com/oddvoices/oddvoices) by Nathan Ho (syllables joined and moved onto the keys with the vowel kept), and voice recordings on OpenGameArt: the [Voice Clip Packs for Visual Novels and RPGs](https://opengameart.org/content/voice-clip-packs-for-visual-novels-and-rpgs) by cicifyre, [Dialog vocal samples](https://opengameart.org/content/dialog-vocal-samples) by mirceakitsune, [OoOoOoOoOoOoOo](https://opengameart.org/content/oooooooooooooo), [Ghostly Humming](https://opengameart.org/content/ghostly-humming), [Cheers](https://opengameart.org/content/cheers-0) and [oh alright!](https://opengameart.org/content/oh-alright) by nocturnalvanguard, [Au yeah!](https://opengameart.org/content/au-yeah) by ignasd, [Greeting sounds](https://opengameart.org/content/greeting-sounds-by-emopreben) by emopreben and the [Voiceover Pack](https://opengameart.org/content/voiceover-pack-40-lines) by Kenney (cut into syllables and tuned onto the keys with the WORLD vocoder by scripts/vocal-chops/build.py, converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: [`${HOSTED}chops-shout/`],
    samples:
      'Shout vocal chops cut from voice recordings on OpenGameArt: the [Voice Clip Packs for Visual Novels and RPGs](https://opengameart.org/content/voice-clip-packs-for-visual-novels-and-rpgs) by cicifyre, [Dialog vocal samples](https://opengameart.org/content/dialog-vocal-samples) by mirceakitsune, [OoOoOoOoOoOoOo](https://opengameart.org/content/oooooooooooooo), [Ghostly Humming](https://opengameart.org/content/ghostly-humming), [Cheers](https://opengameart.org/content/cheers-0) and [oh alright!](https://opengameart.org/content/oh-alright) by nocturnalvanguard, [Au yeah!](https://opengameart.org/content/au-yeah) by ignasd, [Greeting sounds](https://opengameart.org/content/greeting-sounds-by-emopreben) by emopreben and the [Voiceover Pack](https://opengameart.org/content/voiceover-pack-40-lines) by Kenney (cut into syllables and tuned onto the keys with the WORLD vocoder by scripts/vocal-chops/build.py, converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: [`${HOSTED}studio-kit/`],
    samples: 'Studio drum kit from [Big Rusty Drums](https://github.com/sfzinstruments/karoryfer.big-rusty-drums) by Karoryfer Samples, close and overhead microphones mixed (converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: [`${HOSTED}session-kit/`, `${HOSTED}latin-percussion/`, `${HOSTED}percussion-extras/`],
    samples: 'Session drum kit, Latin percussion and percussion extras from [Virtuosity Drums](https://github.com/sfzinstruments/virtuosity_drums), microphones mixed (converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: [`${HOSTED}brush-kit/`],
    samples: 'Brush drum kit from [Unruly Drums](https://github.com/sfzinstruments/karoryfer.unruly-drums) by Karoryfer Samples, close and overhead microphones mixed (converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: [`${HOSTED}upright-piano/`],
    samples:
      'Upright piano sampled by Simon Dalzell of Ivy Audio, from the [VSCO 2 CE](https://github.com/sgossner/VSCO-2-CE) library by Versilian Studios, which may redistribute it (converted to MP3, hosted with the app)',
    licence: `${CC0}, as part of VSCO 2 CE`,
  },
  {
    prefixes: [`${HOSTED}grand-piano/`],
    samples: '[Splendid Grand Piano](https://github.com/sfzinstruments/SplendidGrandPiano), samples by AKAI, mapped by kinwie (converted to MP3, hosted with the app)',
    licence: 'Public domain',
  },
  {
    prefixes: [`${HOSTED}baritone-sax/`],
    samples: 'Baritone saxophone from [Bear Sax](https://github.com/sfzinstruments/karoryfer.bear-sax) by Karoryfer Lecolds (converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: [`${HOSTED}double-bass/`, `${HOSTED}upright-bass/`],
    samples: 'Double bass from [Meatbass](https://github.com/sfzinstruments/karoryfer.meatbass) by Karoryfer Lecolds, played by Drogomir Smolken (converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: [`${HOSTED}electric-bass/`, `${HOSTED}electric-bass-release/`],
    samples: 'Electric bass from [Growlybass](https://github.com/sfzinstruments/karoryfer.growlybass) by Karoryfer Lecolds (converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: [`${HOSTED}guitar-flatwound/`],
    samples: 'Electric guitar from [Emily Guitar](https://github.com/sfzinstruments/karoryfer.emilyguitar) by Karoryfer Lecolds, played by D. Smolken (converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: ['guitar-black', 'guitar-green', 'guitar-black-release', 'guitar-black-short', 'guitar-green-release'].map((set) => `${HOSTED}${set}/`),
    samples: 'Electric guitars and their release sounds from [Black And Green Guitars](https://github.com/sfzinstruments/karoryfer.black-and-green-guitars) by Karoryfer Lecolds, recorded by Brian Wood (converted to MP3, hosted with the app)',
    licence: CC0,
  },
  {
    prefixes: ['retro-fiddle', 'retro-shakuhachi', 'retro-bagpipe', 'retro-accordion', 'retro-rain', 'retro-dulcimer', 'retro-shamisen', 'retro-agogo', 'retro-crystal'].map((set) => `${HOSTED}${set}/`),
    samples:
      'The retro fiddle, shakuhachi, bagpipes, accordion, rain, dulcimer, shamisen, agogô and crystal, rendered afresh with [FluidSynth](https://www.fluidsynth.org) from the [Musyng Kite SoundFont](https://archive.org/details/musyng-kite) by Cose V. (SynthFont Viena) (converted to MP3, hosted with the app; the rendered files are shared under the same licence)',
    licence: CC_BY_SA,
  },
  {
    prefixes: [`${HOSTED}retro-taiko/`],
    samples: 'The retro taiko drums, rendered afresh with [FluidSynth](https://www.fluidsynth.org) from the FluidR3 GM SoundFont by Frank Wen (converted to MP3, hosted with the app)',
    licence: FLUID_MIT,
    licenceFile: 'FluidR3-LICENSE.txt',
  },
  { prefixes: ['https://gleitz.github.io/midi-js-soundfonts/MusyngKite/'], samples: `Musyng Kite SoundFont by Cose V. (SynthFont Viena), rendered by ${GLEITZ}`, licence: CC_BY_SA },
  { prefixes: ['https://gleitz.github.io/midi-js-soundfonts/FluidR3_GM/'], samples: `FluidR3 GM SoundFont by Frank Wen, rendered by ${GLEITZ}`, licence: FLUID_MIT },
];

/** The credit for a sample address, if it's from a listed source. */
export const creditFor = (url: string): SampleCredit | undefined => SAMPLE_CREDITS.find((c) => c.prefixes.some((p) => url.startsWith(p)));

/** Who made each built-in plugin family (see audio/plugins/), for the guide's Credits (generated). */
export interface PluginCredit {
  family: string;
  /** Who made them and where they come from (Markdown) */
  made: string;
  licence: string;
}

const MIT = '[MIT](https://opensource.org/license/mit)';
export const PLUGIN_CREDITS: PluginCredit[] = [
  { family: 'fledge', made: "Fledge Synth, Fledgetone's own synthesizer (its Rust source is in engine/fledge-synth and engine/fledge-dsp)", licence: MIT },
  { family: 'fledge-shape', made: "Fledge Shape, Fledgetone's own rhythmic shaper for volume, filter and pan (its Rust source is in engine/fledge-shape and engine/fledge-dsp)", licence: MIT },
  { family: 'fledge-heat', made: "Fledge Heat, Fledgetone's own three-band saturator (its Rust source is in engine/fledge-heat and engine/fledge-dsp)", licence: MIT },
  { family: 'fledge-eq', made: "Fledge Dynamic EQ, Fledgetone's own equaliser with moving bands and mid/side (its Rust source is in engine/fledge-eq and engine/fledge-dsp; its bell is the form in Robert Bristow-Johnson's Audio EQ Cookbook)", licence: MIT },
  { family: 'fledge-carve', made: "Fledge Carve, Fledgetone's own frequency-by-frequency ducking from a sidechain (its Rust source is in engine/fledge-carve and engine/fledge-dsp)", licence: MIT },
  { family: 'fledge-smooth', made: "Fledge Smooth, Fledgetone's own resonance suppressor (its Rust source is in engine/fledge-smooth and engine/fledge-dsp)", licence: MIT },
  { family: 'fledge-spectral', made: "Fledge Spectral, Fledgetone's own spectral effect: freeze, blur, smear and gate (its Rust source is in engine/fledge-spectral and engine/fledge-dsp)", licence: MIT },
  { family: 'fledge-shifter', made: "Fledge Shifter, Fledgetone's own frequency shifter (its Rust source is in engine/fledge-shifter and engine/fledge-dsp; the all-pass coefficients of its Hilbert transformer are Olli Niemitalo's published design, from his article 'Hilbert transform' at yehar.com)", licence: MIT },
  { family: 'fledge-harmony', made: "Fledge Harmony, Fledgetone's own harmoniser (its Rust source is in engine/fledge-harmony)", licence: MIT },
  { family: 'fledge-repeat', made: "Fledge Repeat, Fledgetone's own beat repeat (its Rust source is in engine/fledge-repeat)", licence: MIT },
  { family: 'fledge-vocoder', made: "Fledge Vocoder, Fledgetone's own vocoder with its voice from a sidechain (its Rust source is in engine/fledge-vocoder and engine/fledge-dsp)", licence: MIT },
  { family: 'fledge-gate', made: "Fledge Gate, Fledgetone's own gate with a sidechain (its Rust source is in engine/fledge-gate and engine/fledge-dsp)", licence: MIT },
  { family: 'fledge-compressor', made: "Fledge Compressor, Fledgetone's own compressor with a sidechain (its Rust source is in engine/fledge-compressor and engine/fledge-dsp)", licence: MIT },
  {
    family: 'airwindows',
    made: 'The [Airwindows](https://www.airwindows.com) effects by Chris Johnson, through the [Airwin Consolidated](https://github.com/baconpaul/airwin2rack) library by Paul Walker',
    licence: MIT,
  },
  { family: 'mda', made: 'The mda plug-ins by Paul Kellett ([mda-vst](https://sourceforge.net/projects/mda-vst/))', licence: `${MIT} (offered under MIT or the GPL)` },
  { family: 'open303', made: '[Open303](https://github.com/RobinSchmidt/Open303) by Robin Schmidt', licence: MIT },
  {
    family: 'mutable',
    made: 'Plaits, Braids, Rings, Elements and Clouds by Emilie Gillet ([Mutable Instruments eurorack](https://github.com/pichenettes/eurorack) code)',
    licence: MIT,
  },
  {
    family: 'faust',
    made:
      'Physical models and effects from the [Faust](https://faust.grame.fr) libraries and examples by GRAME and contributors, among them Romain Michon, Julius O. Smith III, Yann Orlarey and Stéphane Letz (the waveguide models after the Synthesis ToolKit by Perry Cook and Gary Scavone)',
    licence: `${MIT}, BSD and STK-4.3 (the library code is used under the Faust exception to its LGPL)`,
  },
  // GPL families: only in builds with them (see audio/plugins/pluginSources.ts)
  { family: 'surge', made: '[Surge XT](https://surge-synthesizer.github.io) by the Surge Synth Team, with its factory patches', licence: '[GPL-3.0](https://www.gnu.org/licenses/gpl-3.0.html)' },
  { family: 'dragonfly', made: '[Dragonfly Reverb](https://michaelwillis.github.io/dragonfly-reverb/) by Michael Willis and Rob van den Berg', licence: '[GPL-3.0](https://www.gnu.org/licenses/gpl-3.0.html)' },
  { family: 'plateau', made: 'Plateau by Dale Johnson ([Valley Audio ValleyRackFree](https://github.com/ValleyAudio/ValleyRackFree))', licence: '[GPL-3.0](https://www.gnu.org/licenses/gpl-3.0.html)' },
  { family: 'setbfree', made: '[setBfree](https://setbfree.org/) tonewheel organ by Fredrik Kilander, Robin Gareus and Will Panther', licence: '[GPL-2.0-or-later](https://www.gnu.org/licenses/old-licenses/gpl-2.0.html)' },
];

