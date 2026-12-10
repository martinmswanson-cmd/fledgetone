/**
 * The desktop app's side of the plugin host's channel (desktop/native/fledge-host, Pipe.h): framing
 * the messages, reading the sound back, and checking what the studio's page sends before it goes
 * on to the host. Pure, tested (scripts/desktopPluginHost.test.mjs); pluginHost.cjs uses it.
 *
 * A frame is 4 bytes length (little-endian, counting the kind byte and the body), 1 byte kind
 * (1: JSON, 2: sound), then the body. Sound is [f64 first frame][u32 frames][u32 channels] and
 * then float32 samples, channel after channel.
 */
'use strict';

const KIND = Object.freeze({ json: 1, audio: 2 });

/** The biggest frame either side sends (as in Pipe.cpp). */
const MAX_FRAME = 64 * 1024 * 1024;

/** One frame: `body` a string (sent as UTF-8) or a Buffer. */
function encodeFrame(kind, body) {
  const data = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  const head = Buffer.alloc(5);
  head.writeUInt32LE(data.length + 1, 0);
  head.writeUInt8(kind, 4);
  return Buffer.concat([head, data]);
}

/** Collects bytes as they arrive and hands back whole frames. Throws on a frame that can't be right. */
class FrameReader {
  constructor() {
    this.chunks = [];
    this.size = 0;
  }

  /** Add bytes; returns the frames now whole, as { kind, body }. */
  push(chunk) {
    this.chunks.push(chunk);
    this.size += chunk.length;
    const frames = [];
    for (;;) {
      if (this.size < 5) break;
      const head = this.peek(5);
      const length = head.readUInt32LE(0);
      if (length < 1 || length > MAX_FRAME) throw new Error(`the plugin host sent a frame of ${length} bytes`);
      if (this.size < 4 + length) break;
      const whole = this.take(4 + length);
      frames.push({ kind: whole.readUInt8(4), body: whole.subarray(5) });
    }
    return frames;
  }

  peek(n) {
    if (this.chunks[0].length >= n) return this.chunks[0];
    const joined = Buffer.concat(this.chunks);
    this.chunks = [joined];
    return joined;
  }

  take(n) {
    const joined = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks);
    this.chunks = joined.length > n ? [joined.subarray(n)] : [];
    this.size -= n;
    return joined.subarray(0, n);
  }
}

/** A sound frame's body, read: its first frame, length, channels and the samples (copied, so they can be sent on). */
function decodeAudio(body) {
  if (body.length < 16) throw new Error('the plugin host sent a sound frame too short to read');
  const start = body.readDoubleLE(0);
  const frames = body.readUInt32LE(8);
  const channels = body.readUInt32LE(12);
  const samples = frames * channels;
  if (body.length !== 16 + samples * 4) throw new Error('the plugin host sent a sound frame of the wrong size');
  // (A copy: the body may sit at an offset a Float32Array can't start at)
  const data = new Float32Array(samples);
  Buffer.from(data.buffer).set(body.subarray(16));
  return { start, frames, channels, data };
}

const isFrame = (v) => Number.isSafeInteger(v) && v >= 0;
const isByte = (v) => Number.isInteger(v) && v >= 0 && v <= 255;

/**
 * What the page's AudioWorklet may send on to the host, checked and rebuilt from known fields only
 * (anything else is dropped: the page is never trusted to write the host's messages for it). Null
 * for a message that isn't one of these.
 */
function checkWorkletMessage(m) {
  if (!m || typeof m !== 'object') return null;
  switch (m.t) {
    case 'render':
      return isFrame(m.from) && isFrame(m.upTo) && m.upTo - m.from <= 1 << 20 ? { t: 'render', from: m.from, upTo: m.upTo } : null;
    case 'midi':
      return isFrame(m.f) && Array.isArray(m.b) && m.b.length >= 1 && m.b.length <= 3 && m.b.every(isByte) ? { t: 'midi', f: m.f, b: [...m.b] } : null;
    case 'param':
      return isFrame(m.f) && typeof m.id === 'string' && m.id.length <= 200 && Number.isFinite(m.v) ? { t: 'param', f: m.f, id: m.id, v: Math.max(0, Math.min(1, m.v)) } : null;
    case 'tempo':
      if (!isFrame(m.f) || !Number.isFinite(m.bpm) || m.bpm <= 0 || m.bpm > 2000) return null;
      return { t: 'tempo', f: m.f, bpm: m.bpm, playing: !!m.playing, ...(Number.isFinite(m.beat) ? { beat: m.beat } : {}) };
    case 'clear':
      return { t: 'clear' };
    default:
      return null;
  }
}

/** The requests the page may make of a plugin (answered by the host), checked likewise. */
function checkControl(m) {
  if (!m || typeof m !== 'object') return null;
  switch (m.t) {
    case 'getState':
    case 'params':
    case 'showEditor':
    case 'closeEditor':
    case 'programs':
      return { t: m.t };
    case 'setProgram':
      return Number.isInteger(m.index) && m.index >= 0 && m.index < 1 << 20 ? { t: 'setProgram', index: m.index } : null;
    case 'setState':
      return typeof m.data === 'string' && m.data.length <= MAX_FRAME / 2 && /^[A-Za-z0-9+/=.]*$/.test(m.data) ? { t: 'setState', data: m.data } : null;
    default:
      return null;
  }
}

/** One entry of the host's plugin list as the page sees it (the file's path stays in the app). */
function publicEntry(e) {
  return { uid: e.uid, name: e.name, vendor: e.vendor, version: e.version, category: e.category, instrument: !!e.instrument, format: e.format };
}

/** The host's --scan output, read and checked: entries with an id and a name. */
function readScan(text) {
  const list = JSON.parse(text);
  if (!Array.isArray(list)) return [];
  return list
    .filter((e) => e && typeof e.uid === 'string' && /^[0-9a-f]{8}$/i.test(e.uid) && typeof e.name === 'string' && typeof e.file === 'string')
    .map((e) => ({ ...publicEntry(e), uid: e.uid.toLowerCase(), vendor: String(e.vendor ?? ''), version: String(e.version ?? ''), category: String(e.category ?? ''), format: String(e.format ?? 'VST3'), file: e.file }));
}

module.exports = { KIND, MAX_FRAME, encodeFrame, FrameReader, decodeAudio, checkWorkletMessage, checkControl, publicEntry, readScan };
