/**
 * The AudioWorklet that plays an installed plugin's sound in the studio (desktop app only; see
 * nativeHost.ts). It holds the port to the desktop app's plugin host (desktop/pluginHost.cjs) and:
 *
 * - asks for sound `lead` frames ahead of the audio clock, once per render quantum, so the host
 *   renders just ahead of when it's played (the clock is this context's currentFrame: the host has
 *   none of its own, so the two never drift apart);
 * - keeps what comes back in a ring, by frame, and plays each frame when the clock reaches it
 *   (silence for a frame that hasn't come: counted as a dropout);
 * - sends the notes and controls the page gives it straight on to the host, in order with its
 *   requests, each stamped with its frame (a note sent ahead plays on its frame exactly; one
 *   played live comes `lead` frames late, the price of rendering ahead).
 *
 * The processor is a plain string (loaded through a Blob URL, see worklets.ts): code turned into
 * text from a function would lose the module constants it reads in a production build.
 */

export const NATIVE_WORKLET = 'fledgetone-native-plugin';

/** How many frames ahead of the clock sound is asked for, unless set otherwise (see nativeHost.ts). */
export const DEFAULT_LEAD_FRAMES = 1024;

export const NATIVE_WORKLET_SOURCE = `
const CAP = 1 << 15;
class NativePluginProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.lead = Math.max(128, Math.min(16384, o.lead | 0 || 1024));
    this.left = new Float32Array(CAP);
    this.right = new Float32Array(CAP);
    this.validFrom = -1;
    this.validTo = -1;
    this.requested = -1;
    this.host = null;
    this.alive = true;
    this.ended = false;
    this.started = false;
    this.underrunFrames = 0;
    this.minMargin = Infinity;
    this.chunks = 0;
    this.peak = 0;
    this.statsAt = -1;
    this.port.onmessage = (e) => this.fromPage(e.data);
  }
  fromPage(m) {
    if (!m) return;
    if (m.t === 'port' && m.port) {
      this.host = m.port;
      this.host.onmessage = (e) => this.fromHost(e.data);
    } else if (m.t === 'ev' && this.host && Array.isArray(m.list)) {
      for (const ev of m.list) this.host.postMessage(ev);
    } else if (m.t === 'clear' && this.host) {
      this.host.postMessage({ t: 'clear' });
    } else if (m.t === 'close') {
      this.alive = false;
      if (this.host) this.host.close();
      this.host = null;
    }
  }
  fromHost(m) {
    if (!m) return;
    if (m.t === 'audio') {
      this.write(m.start, m.frames, m.channels, m.data);
    } else if (m.t === 'stats') {
      this.port.postMessage({ t: 'host', stats: m });
    } else if (m.t === 'exit') {
      this.ended = true;
      this.port.postMessage({ t: 'exit', code: m.code });
    }
  }
  write(start, frames, channels, data) {
    if (!(frames > 0) || !data) return;
    this.chunks++;
    const margin = start - currentFrame;
    if (margin < this.minMargin) this.minMargin = margin;
    // (Not following on from what came before: the host skipped ahead)
    if (this.validTo < 0 || start !== this.validTo) this.validFrom = start;
    const two = channels > 1;
    for (let i = 0; i < frames; i++) {
      const at = (start + i) & (CAP - 1);
      this.left[at] = data[i];
      this.right[at] = two ? data[frames + i] : data[i];
    }
    this.validTo = start + frames;
    if (this.validFrom < this.validTo - CAP) this.validFrom = this.validTo - CAP;
  }
  process(inputs, outputs) {
    const out = outputs[0];
    const left = out[0];
    const right = out[1] || out[0];
    const n = left.length;
    const now = currentFrame;
    let missing = 0;
    for (let i = 0; i < n; i++) {
      const f = now + i;
      if (f >= this.validFrom && f < this.validTo) {
        const at = f & (CAP - 1);
        left[i] = this.left[at];
        right[i] = this.right[at];
        const a = Math.max(Math.abs(left[i]), Math.abs(right[i]));
        if (a > this.peak) this.peak = a;
      } else {
        left[i] = 0;
        right[i] = 0;
        missing++;
      }
    }
    // (Frames missing before the first sound came, or after the host stopped, aren't dropouts)
    if (this.started && !this.ended) this.underrunFrames += missing;
    if (missing < n) this.started = true;
    if (this.host && !this.ended) {
      const want = now + n + this.lead;
      if (want > this.requested) {
        this.host.postMessage({ t: 'render', from: now + n, upTo: want });
        this.requested = want;
      }
    }
    if (this.statsAt < 0) this.statsAt = now;
    if (now - this.statsAt >= sampleRate) {
      this.port.postMessage({ t: 'stats', underrunFrames: this.underrunFrames, minMarginFrames: this.minMargin === Infinity ? null : this.minMargin, chunks: this.chunks, peak: this.peak, lead: this.lead, frames: now - this.statsAt });
      this.statsAt = now;
      this.underrunFrames = 0;
      this.minMargin = Infinity;
      this.chunks = 0;
      this.peak = 0;
    }
    return this.alive;
  }
}
registerProcessor('${NATIVE_WORKLET}', NativePluginProcessor);
`;
