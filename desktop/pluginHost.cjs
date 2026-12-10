/**
 * Plugins installed on the computer (VST3), in the desktop app: the main process's side. It lists
 * them (fledge-host --scan, once per run), starts one fledge-host program per plugin the studio
 * plays (desktop/native/fledge-host), and passes messages between that program and the page.
 * See docs/DESKTOP.md, "Plugins installed on this computer".
 *
 * The sound path: the page's AudioWorklet holds one end of a MessageChannel whose other end is
 * here; it asks for sound a little ahead of the audio clock and sends the notes stamped with their
 * frame. This relays both to the host over a local channel and sends the host's sound back on the
 * same port, so the page's main thread is never in the way. Requests that want an answer (the
 * plugin's settings, its window) come through ipc (preload.cjs) and are answered by the host.
 *
 * The page is sandboxed: it can only list plugins, open one by its id from that list, and send the
 * messages hostFrames.cjs lets through. It never names a file or a program to run.
 */
'use strict';

const { app, ipcMain, MessageChannelMain } = require('electron');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { KIND, encodeFrame, FrameReader, decodeAudio, checkWorkletMessage, checkControl, publicEntry, readScan } = require('./hostFrames.cjs');

/** Frames per block the host renders: the studio's own quantum. */
const BLOCK = 128;
/** How long a plugin may take to load before it's given up on (some load many sounds). */
const LOAD_TIMEOUT_MS = 60_000;
const REPLY_TIMEOUT_MS = 15_000;
const debug = process.env.FLEDGETONE_DEBUG_HOST === '1';

/** Where the host program is: beside the app when installed, in its build folder while developing. */
function hostProgram() {
  if (process.env.FLEDGETONE_HOST_EXE) return process.env.FLEDGETONE_HOST_EXE;
  const name = process.platform === 'win32' ? 'fledge-host.exe' : 'fledge-host';
  if (app.isPackaged) return path.join(process.resourcesPath, 'fledge-host', name);
  return path.join(__dirname, 'native', 'fledge-host', 'build', 'fledge-host_artefacts', 'Release', name);
}

/** A local channel's address for `name` (the host builds the same one: Pipe.cpp). */
function channelPath(name) {
  return process.platform === 'win32' ? `\\\\.\\pipe\\${name}` : path.join(process.env.TMPDIR || '/tmp', `${name}.sock`);
}

// --- The list of installed plugins ---

let scanning = null;

/** The installed plugins, with their files (main process only). Scanned once per run unless asked again. */
function scan(again = false) {
  if (scanning && !again) return scanning;
  scanning = new Promise((resolve, reject) => {
    const program = hostProgram();
    if (!fs.existsSync(program)) {
      reject(new Error('the plugin host isn’t in this copy of the app (build desktop/native/fledge-host: docs/DESKTOP.md)'));
      return;
    }
    const out = path.join(os.tmpdir(), `fledgetone-scan-${process.pid}-${Date.now()}.json`);
    const child = spawn(program, ['--scan', out], { stdio: debug ? 'inherit' : 'ignore', windowsHide: true });
    const timer = setTimeout(() => child.kill(), 120_000);
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      try {
        if (code !== 0) throw new Error(`looking for plugins stopped (code ${code}): a plugin may have crashed while it was asked`);
        resolve(readScan(fs.readFileSync(out, 'utf8')));
      } catch (err) {
        reject(err);
      } finally {
        fs.rm(out, { force: true }, () => {});
      }
    });
  });
  // (A failed look can be tried again)
  scanning.catch(() => {
    scanning = null;
  });
  return scanning;
}

// --- Plugins playing ---

/** Each plugin playing, by id: its host program, channels, port to the page and answers awaited. */
const playing = new Map();
let count = 0;

/** A server for one channel, and the one connection it takes. */
function listenOnce(name) {
  return new Promise((resolve, reject) => {
    const where = channelPath(name);
    if (process.platform !== 'win32') fs.rmSync(where, { force: true });
    const server = net.createServer();
    server.on('error', reject);
    server.listen(where, () => {
      resolve({
        server,
        connected: new Promise((done) => server.once('connection', (socket) => {
          server.close();
          done(socket);
        })),
      });
    });
  });
}

const withTimeout = (promise, ms, what) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(what)), ms))]);

/**
 * Start the plugin `uid` for the page in `webContents`, at the studio's `sampleRate` (`offline`: for a
 * render, see fledge-host's --offline). Resolves to its id and what it says it is; the page gets
 * its sound port as a 'fledgetone-native-port' message.
 */
async function open(webContents, uid, sampleRate, offline = false) {
  const entry = (await scan()).find((e) => e.uid === uid);
  if (debug) console.log('plugin host: open', uid, sampleRate, entry ? entry.name : 'not installed');
  if (!entry) throw new Error('it isn’t installed on this computer');
  const id = `${process.pid}-${++count}-${crypto.randomBytes(4).toString('hex')}`;
  const inbound = await listenOnce(`fledgetone-${id}-in`);
  const outbound = await listenOnce(`fledgetone-${id}-out`);
  const args = ['--play', '--file', entry.file, '--uid', entry.uid, '--rate', String(sampleRate), '--block', String(BLOCK), '--in', `fledgetone-${id}-in`, '--out', `fledgetone-${id}-out`, ...(offline ? ['--offline'] : [])];
  const child = spawn(hostProgram(), args, { stdio: debug ? 'inherit' : 'ignore', windowsHide: true });
  const p = { id, webContents, child, toHost: null, fromHost: null, port: null, replies: new Map(), next: 0, closed: false };
  playing.set(id, p);
  const exited = new Promise((_, reject) => child.on('exit', (code) => reject(new Error(`the plugin stopped while it loaded (code ${code})`))));
  exited.catch(() => {});
  try {
    const [toHost, fromHost] = await withTimeout(Promise.race([Promise.all([inbound.connected, outbound.connected]), exited]), 15_000, 'the plugin host didn’t start');
    p.toHost = toHost;
    p.fromHost = fromHost;
    const info = await withTimeout(Promise.race([firstMessage(p), exited]), LOAD_TIMEOUT_MS, 'the plugin took too long to load');
    if (info.t === 'error') throw new Error(info.message || 'the plugin didn’t load');
    connectPort(p);
    child.on('exit', (code) => finish(p, code));
    return { id, info: { name: String(info.name ?? entry.name), vendor: String(info.vendor ?? ''), instrument: !!info.instrument, latency: Number(info.latency) || 0, hasEditor: !!info.hasEditor } };
  } catch (err) {
    inbound.server.close();
    outbound.server.close();
    finish(p, null);
    throw err;
  }
}

/** The host's first message ('ready' or 'error'); then its frames go to `relay`. */
function firstMessage(p) {
  return new Promise((resolve, reject) => {
    const reader = new FrameReader();
    let first = true;
    p.fromHost.on('data', (chunk) => {
      let frames;
      try {
        frames = reader.push(chunk);
      } catch (err) {
        if (first) reject(err);
        else finish(p, null);
        return;
      }
      for (const f of frames) {
        if (first) {
          first = false;
          try {
            resolve(JSON.parse(f.body.toString('utf8')));
          } catch (err) {
            reject(err);
          }
          continue;
        }
        relay(p, f);
      }
    });
    p.fromHost.on('error', () => finish(p, null));
    p.fromHost.on('close', () => finish(p, null));
    p.toHost.on('error', () => finish(p, null));
  });
}

/** The page's end of the sound channel, sent to it; its messages go on to the host once checked. */
function connectPort(p) {
  const { port1, port2 } = new MessageChannelMain();
  p.port = port1;
  port1.on('message', ({ data }) => {
    const m = checkWorkletMessage(data);
    if (m && p.toHost && !p.closed) p.toHost.write(encodeFrame(KIND.json, JSON.stringify(m)));
  });
  port1.start();
  p.webContents.postMessage('fledgetone-native-port', { id: p.id }, [port2]);
}

/** A frame from the host: sound to the page, answers to whoever asked, stats to the page. */
function relay(p, f) {
  if (f.kind === KIND.audio) {
    if (!p.port) return;
    const a = decodeAudio(f.body);
    p.port.postMessage({ t: 'audio', start: a.start, frames: a.frames, channels: a.channels, data: a.data });
    return;
  }
  let m;
  try {
    m = JSON.parse(f.body.toString('utf8'));
  } catch {
    return;
  }
  if (m.t === 'reply') {
    const waiting = p.replies.get(m.id);
    if (!waiting) return;
    p.replies.delete(m.id);
    clearTimeout(waiting.timer);
    if (m.ok) waiting.resolve(m);
    else waiting.reject(new Error('the plugin couldn’t do that'));
  } else if (m.t === 'stats' && p.port) {
    p.port.postMessage(m);
    if (debug) console.log('plugin host', p.id, JSON.stringify(m));
  }
}

/** Ask the plugin `id` something that wants an answer (see hostFrames.checkControl). */
function control(id, request) {
  const p = playing.get(id);
  const m = checkControl(request);
  if (!p || p.closed || !p.toHost) return Promise.reject(new Error('that plugin isn’t playing'));
  if (!m) return Promise.reject(new Error('not a request the plugin takes'));
  const reqId = ++p.next;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      p.replies.delete(reqId);
      reject(new Error('the plugin didn’t answer'));
    }, REPLY_TIMEOUT_MS);
    p.replies.set(reqId, { resolve, reject, timer });
    p.toHost.write(encodeFrame(KIND.json, JSON.stringify({ ...m, id: reqId })));
  });
}

/** Let the plugin `id` go: the host is asked to quit, and stopped if it doesn't. */
function close(id) {
  const p = playing.get(id);
  if (!p) return;
  try {
    p.toHost?.write(encodeFrame(KIND.json, JSON.stringify({ t: 'quit' })));
  } catch {
    // Gone already
  }
  const kill = setTimeout(() => p.child.kill(), 3000);
  p.child.once('exit', () => clearTimeout(kill));
  finish(p, null);
}

/** Everything about one playing plugin let go (once), and the page told if the host stopped by itself. */
function finish(p, code) {
  if (p.closed) return;
  p.closed = true;
  playing.delete(p.id);
  for (const { reject, timer } of p.replies.values()) {
    clearTimeout(timer);
    reject(new Error('the plugin stopped'));
  }
  p.replies.clear();
  try {
    p.port?.postMessage({ t: 'exit', code });
    p.port?.close();
  } catch {
    // The page is gone
  }
  p.toHost?.destroy();
  p.fromHost?.destroy();
  if (code === null && p.child.exitCode === null) setTimeout(() => p.child.exitCode === null && p.child.kill(), 3000);
}

/** Stop every plugin a page started (it reloaded or closed). */
function closeAllOf(webContents) {
  for (const p of [...playing.values()]) if (p.webContents === webContents) close(p.id);
}

/** Answer the page's requests (only from the app's own page: `allowed` checks the sender). */
function startPluginHost(allowed) {
  const guard = (fn) => async (event, ...args) => {
    if (!allowed(event)) throw new Error('not allowed');
    return fn(event, ...args);
  };
  ipcMain.handle('fledgetone-native:list', guard(async (_e, again) => (await scan(again === true)).map(publicEntry)));
  ipcMain.handle(
    'fledgetone-native:open',
    guard(async (event, uid, sampleRate, offline) => {
      if (typeof uid !== 'string' || !/^[0-9a-f]{8}$/.test(uid)) throw new Error('not a plugin id');
      if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 384000) throw new Error('not a sample rate');
      const wc = event.sender;
      if (!wc.fledgetoneWatched) {
        wc.fledgetoneWatched = true;
        wc.on('destroyed', () => closeAllOf(wc));
        wc.on('did-start-navigation', (_ev, _url, isInPlace, isMainFrame) => !isInPlace && isMainFrame && closeAllOf(wc));
      }
      return open(wc, uid, sampleRate, offline === true);
    })
  );
  ipcMain.handle('fledgetone-native:control', guard(async (_e, id, request) => {
    const answer = await control(String(id), request);
    return answer.t === 'reply' ? { ok: !!answer.ok, data: answer.data, params: answer.params, programs: answer.programs } : {};
  }));
  ipcMain.handle('fledgetone-native:close', guard(async (_e, id) => close(String(id))));
  app.on('before-quit', () => {
    for (const p of [...playing.values()]) close(p.id);
  });
}

module.exports = { startPluginHost };
