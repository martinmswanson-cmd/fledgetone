/**
 * The parametric EQ's maths: each band is one Web Audio biquad or a few in series (a steep cut,
 * a tilt), and this works out the same filters the browser runs (the Web Audio spec's formulas,
 * from the Audio EQ Cookbook), so the curve drawn is the curve heard. No audio here, so Node can
 * unit-test it.
 */
import type { PeqBand, PeqType } from '../store/timelineTypes';

/** The shapes one filter can take: every band shape but the tilt, which is two shelves. */
export type PeqStageType = Exclude<PeqType, 'tilt'>;

/** One biquad of a band: its shape and settings, Q as a ratio (as a band has it). */
export interface PeqStage {
  type: PeqStageType;
  freq: number;
  gain: number;
  q: number;
}

/** The BiquadFilterNode type for a filter shape. */
export const BIQUAD_TYPE: Record<PeqStageType, BiquadFilterType> = {
  lowcut: 'highpass',
  lowshelf: 'lowshelf',
  bell: 'peaking',
  notch: 'notch',
  highshelf: 'highshelf',
  highcut: 'lowpass',
};

/** What a filter's Q param should be set to: Web Audio reads a low- or high-pass Q in dB, the others as a ratio. */
export function biquadQ(stage: Pick<PeqStage, 'type' | 'q'>): number {
  return stage.type === 'lowcut' || stage.type === 'highcut' ? 20 * Math.log10(stage.q) : stage.q;
}

/** Shapes whose gain matters (cuts and notches have none). */
export const hasGain = (type: PeqType): boolean => type === 'bell' || type === 'lowshelf' || type === 'highshelf' || type === 'tilt';
/** Shapes whose width (Q) matters (Web Audio's shelves, and so the tilt, have a fixed slope). */
export const hasQ = (type: PeqType): boolean => type !== 'lowshelf' && type !== 'highshelf' && type !== 'tilt';
/** Shapes that can be made steeper (PeqBand.slope). */
export const hasSlope = (type: PeqType): boolean => type === 'lowcut' || type === 'highcut';

/**
 * The Qs of the second-order sections of a Butterworth filter of `sections` sections (twice as
 * many poles), lowest first: Q_k = 1 / (2 cos((2k - 1) pi / (4 n))). One section is 1/sqrt(2).
 */
export function butterworthQs(sections: number): number[] {
  return Array.from({ length: sections }, (_, i) => 1 / (2 * Math.cos(((2 * (i + 1) - 1) * Math.PI) / (4 * sections))));
}

/**
 * The filters a band plays through, in order (none while it's off).
 * - A cut of `slope` dB per octave is slope / 12 sections of a Butterworth filter at the band's
 *   frequency. The band's Q scales the last, sharpest section (by Q / 0.7071), so at the default
 *   Q it's an exact Butterworth and a higher Q still gives the resonant bump. A 12 dB cut is the
 *   one filter it always was, its Q the band's.
 * - A tilt is a low shelf at minus half its gain and a high shelf at plus half, both at its frequency.
 * - Every other shape is one filter: the band itself.
 */
export function stagesOf(band: PeqBand): PeqStage[] {
  if (!band.on) return [];
  const { freq, gain, q } = band;
  if (band.type === 'tilt') {
    return [
      { type: 'lowshelf', freq, gain: -gain / 2, q: Math.SQRT1_2 },
      { type: 'highshelf', freq, gain: gain / 2, q: Math.SQRT1_2 },
    ];
  }
  const type = band.type;
  const sections = hasSlope(type) ? Math.max(1, Math.round((band.slope ?? 12) / 12)) : 1;
  if (sections === 1) return [{ type, freq, gain, q }];
  return butterworthQs(sections).map((sectionQ, i) => ({ type, freq, gain: 0, q: i === sections - 1 ? (sectionQ * q) / Math.SQRT1_2 : sectionQ }));
}

/** Every filter an EQ of `bands` runs, in order: the filters of the bands that are on. */
export const peqStages = (bands: readonly (PeqBand | undefined)[]): PeqStage[] => bands.flatMap((b) => (b ? stagesOf(b) : []));

/** How many filters an EQ of `bands` needs. */
export const peqStageCount = (bands: readonly (PeqBand | undefined)[]): number => peqStages(bands).length;

type Coefficients = [b0: number, b1: number, b2: number, a0: number, a1: number, a2: number];

/** A filter's biquad coefficients at `sampleRate`. */
export function coefficients(stage: PeqStage, sampleRate: number): Coefficients {
  const f = Math.min(stage.freq, sampleRate / 2 - 1);
  const w0 = (2 * Math.PI * f) / sampleRate;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const q = Math.max(1e-4, stage.q);
  const A = 10 ** (stage.gain / 40);
  switch (stage.type) {
    case 'lowcut': {
      const alpha = sin / (2 * q);
      return [(1 + cos) / 2, -(1 + cos), (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha];
    }
    case 'highcut': {
      const alpha = sin / (2 * q);
      return [(1 - cos) / 2, 1 - cos, (1 - cos) / 2, 1 + alpha, -2 * cos, 1 - alpha];
    }
    case 'bell': {
      const alpha = sin / (2 * q);
      return [1 + alpha * A, -2 * cos, 1 - alpha * A, 1 + alpha / A, -2 * cos, 1 - alpha / A];
    }
    case 'notch': {
      const alpha = sin / (2 * q);
      return [1, -2 * cos, 1, 1 + alpha, -2 * cos, 1 - alpha];
    }
    case 'lowshelf': {
      const s = 2 * Math.sqrt(A) * ((sin / 2) * Math.SQRT2);
      return [
        A * (A + 1 - (A - 1) * cos + s),
        2 * A * (A - 1 - (A + 1) * cos),
        A * (A + 1 - (A - 1) * cos - s),
        A + 1 + (A - 1) * cos + s,
        -2 * (A - 1 + (A + 1) * cos),
        A + 1 + (A - 1) * cos - s,
      ];
    }
    case 'highshelf': {
      const s = 2 * Math.sqrt(A) * ((sin / 2) * Math.SQRT2);
      return [
        A * (A + 1 + (A - 1) * cos + s),
        -2 * A * (A - 1 + (A + 1) * cos),
        A * (A + 1 + (A - 1) * cos - s),
        A + 1 - (A - 1) * cos + s,
        2 * (A - 1 - (A + 1) * cos),
        A + 1 - (A - 1) * cos - s,
      ];
    }
  }
}

/** How much one filter changes the level at `hz`, in dB. */
export function stageDb(stage: PeqStage, hz: number, sampleRate = 48000): number {
  const [b0, b1, b2, a0, a1, a2] = coefficients(stage, sampleRate);
  const w = (2 * Math.PI * Math.min(hz, sampleRate / 2)) / sampleRate;
  const c1 = Math.cos(w);
  const s1 = Math.sin(w);
  const c2 = Math.cos(2 * w);
  const s2 = Math.sin(2 * w);
  const numRe = b0 + b1 * c1 + b2 * c2;
  const numIm = -(b1 * s1 + b2 * s2);
  const denRe = a0 + a1 * c1 + a2 * c2;
  const denIm = -(a1 * s1 + a2 * s2);
  const mag2 = (numRe * numRe + numIm * numIm) / Math.max(1e-30, denRe * denRe + denIm * denIm);
  return 10 * Math.log10(Math.max(1e-30, mag2));
}

/** How much a band changes the level at `hz`, in dB (its filters in series add up in dB). */
export function bandDb(band: PeqBand, hz: number, sampleRate = 48000): number {
  let db = 0;
  for (const stage of stagesOf(band)) db += stageDb(stage, hz, sampleRate);
  return db;
}

/** The whole EQ's change of level at `hz`, in dB (the bands in series add up in dB). */
export function peqDb(bands: readonly PeqBand[], hz: number, sampleRate = 48000): number {
  let db = 0;
  for (const b of bands) db += bandDb(b, hz, sampleRate);
  return db;
}

/** The frequencies a curve is drawn at: `count` steps, evenly spaced on a log scale from 20 Hz to 20 kHz. */
export function logFrequencies(count: number, lo = 20, hi = 20000): number[] {
  return Array.from({ length: count }, (_, i) => lo * (hi / lo) ** (i / (count - 1)));
}

/**
 * The filter a band is listened through (the Pro EQ's band listen, live only): the part of the
 * sound the band works on. A bell or a notch: a band-pass at its frequency and width; a low cut or
 * a low shelf: what's under its frequency; a high cut or a high shelf: what's over it; a tilt: a
 * wide band-pass around its pivot. `q` is the BiquadFilterNode's Q param as Web Audio reads it.
 */
export function listenFilterOf(band: Pick<PeqBand, 'type' | 'freq' | 'q'>): { type: BiquadFilterType; freq: number; q: number } {
  switch (band.type) {
    case 'bell':
    case 'notch':
      return { type: 'bandpass', freq: band.freq, q: Math.max(0.3, band.q) };
    case 'lowcut':
    case 'lowshelf':
      return { type: 'lowpass', freq: band.freq, q: biquadQ({ type: 'highcut', q: Math.SQRT1_2 }) };
    case 'highcut':
    case 'highshelf':
      return { type: 'highpass', freq: band.freq, q: biquadQ({ type: 'lowcut', q: Math.SQRT1_2 }) };
    case 'tilt':
      return { type: 'bandpass', freq: band.freq, q: 0.5 };
  }
}
