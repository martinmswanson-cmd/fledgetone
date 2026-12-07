/**
 * The Glide Pad's own room (presets/glidePad.ts): decaying noise, a different one in each ear (so
 * it spreads the pad wide), each ear's energy 1, made the same from a fixed seed every time. Made
 * at DARK_ROOM_RATE (44.1 kHz) and, at any other rate, resampled from that (roomIR.ts
 * darkRoomChannels), so the pad has the same room at every rate it's played or exported at (made
 * sample by sample at each rate, each rate had another room: a held C4 came out up to 3.3 dB
 * louder or quieter than at 44.1 kHz). Pure, unit tested.
 */

/** The room's length (seconds) and how fast it dies away (its level falls by e every this many seconds) */
export const ROOM_SECONDS = 3.5;
export const ROOM_FALL = 0.9;
/** The rate the room is made at: every room's (roomIR.ts ROOM_RATE, which this module can't import: roomIR imports it) */
export const DARK_ROOM_RATE = 44100;

/** The room, made sample by sample at DARK_ROOM_RATE (see roomIR.ts darkRoomChannels for any rate). */
export function makeDarkRoom(): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  const rate = DARK_ROOM_RATE;
  const n = Math.round(ROOM_SECONDS * rate);
  const out: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] = [new Float32Array(n), new Float32Array(n)];
  out.forEach((x, c) => {
    // (a fixed-seed generator: the same room every time, another in each ear)
    let seed = (0x9e3779b9 ^ Math.imul(c + 1, 0x85ebca6b)) >>> 0;
    let energy = 0;
    for (let i = 0; i < n; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const v = (seed / 4294967296) * 2 - 1;
      // (a 5 ms fade in: no click at its start)
      x[i] = v * Math.exp(-i / rate / ROOM_FALL) * Math.min(1, i / (0.005 * rate));
      energy += x[i] * x[i];
    }
    const k = 1 / Math.sqrt(energy);
    for (let i = 0; i < n; i++) x[i] *= k;
  });
  return out;
}
