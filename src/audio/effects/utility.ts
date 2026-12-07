/**
 * The Utility insert (TrackFx.utility): the small fixes a mix keeps needing, in one place. A trim
 * (gain), stereo width (0 mono, 1 as it is, 2 twice as wide), mono, a polarity flip on either side
 * and a left/right swap. All of them are fixed gains between the two sides, so the whole insert is
 * one 2 x 2 matrix (utilityMatrix, plain maths that Node tests) played by four native gains between
 * a splitter and a merger: linear, no delay, and the same nodes live and in an export.
 *
 * The order it works in: each side's polarity, then the swap, then the width (by mid and side, as
 * the master's width: the side is scaled, the middle kept; mono is a width of 0), then the trim.
 * At its defaults the matrix is the identity, which passes the sound through sample for sample.
 *
 * Where it sits (trackStrip.ts): after the Pump and the Volume lane and before Mono bass; on a drum
 * kit the strip folds to mono, after that fold, so its width, swap and flips act on what is heard.
 */
import { smoothSet } from './smoothParam';
import type { UtilityFx } from '../../store/timelineTypes';

/** The four gains: out left = ll x left + rl x right, out right = lr x left + rr x right. */
export interface UtilityMatrix {
  ll: number;
  rl: number;
  lr: number;
  rr: number;
}

/** The matrix the Utility's settings make (see the header for the order). */
export function utilityMatrix(u: Pick<UtilityFx, 'gain' | 'width' | 'mono' | 'flipL' | 'flipR' | 'swap'>): UtilityMatrix {
  const g = 10 ** (u.gain / 20);
  const w = u.mono ? 0 : Math.max(0, u.width);
  const pL = u.flipL ? -1 : 1;
  const pR = u.flipR ? -1 : 1;
  // Each output side keeps (1 + w) / 2 of its own input and takes (1 - w) / 2 of the other
  const same = (g * (1 + w)) / 2;
  const other = (g * (1 - w)) / 2;
  return u.swap ? { ll: other * pL, rl: same * pR, lr: same * pL, rr: other * pR } : { ll: same * pL, rl: other * pR, lr: other * pL, rr: same * pR };
}

export interface UtilityUnit {
  input: AudioNode;
  output: AudioNode;
  /** New settings, gliding there over about `ramp` seconds (0: at once). */
  set: (u: UtilityFx, ramp?: number) => void;
  dispose: () => void;
}

/** The Utility, made of native nodes on `raw` (see the header), set to `settings` at once. */
export function createUtility(raw: BaseAudioContext, settings: UtilityFx): UtilityUnit {
  // A mono source becomes the same on both sides
  const input = raw.createGain();
  input.channelCount = 2;
  input.channelCountMode = 'explicit';
  const split = raw.createChannelSplitter(2);
  const merge = raw.createChannelMerger(2);
  const ll = raw.createGain();
  const rl = raw.createGain();
  const lr = raw.createGain();
  const rr = raw.createGain();
  input.connect(split);
  split.connect(ll, 0);
  split.connect(lr, 0);
  split.connect(rl, 1);
  split.connect(rr, 1);
  ll.connect(merge, 0, 0);
  rl.connect(merge, 0, 0);
  lr.connect(merge, 0, 1);
  rr.connect(merge, 0, 1);
  const pairs: Array<[GainNode, keyof UtilityMatrix]> = [
    [ll, 'll'],
    [rl, 'rl'],
    [lr, 'lr'],
    [rr, 'rr'],
  ];
  const set = (u: UtilityFx, ramp = 0.03) => {
    const m = utilityMatrix(u);
    const at = raw.currentTime;
    for (const [node, k] of pairs) {
      if (ramp > 0) smoothSet(node.gain, m[k], at, ramp / 3);
      else node.gain.value = m[k];
    }
  };
  set(settings, 0);
  const nodes: AudioNode[] = [input, split, merge, ll, rl, lr, rr];
  return { input, output: merge, set, dispose: () => nodes.forEach((n) => n.disconnect()) };
}
