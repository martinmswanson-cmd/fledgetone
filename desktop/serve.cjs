/**
 * How the desktop app serves its own web files (the build in desktop/web/) at app://fledgetone/:
 * which file an address names, its Content-Type, and the headers every response carries. Pure
 * (no Electron), so Node tests it (scripts/desktopServe.test.mjs); main.cjs reads the file and
 * answers.
 *
 * An address that would step outside the web folder (`..`, an encoded slash or backslash) names
 * nothing, so a page can never read other files on the computer through it. An address with no
 * file of its own answers 404, which is what sends the recordings and the plugins to their
 * fledgetone.com fallback when the installer was built without them (see
 * src/audio/recordingStore.ts, addressesOf).
 */
'use strict';

const path = require('node:path');

/** The app's own scheme and host: app://fledgetone/index.html */
const SCHEME = 'app';
const HOST = 'fledgetone';
const ORIGIN = `${SCHEME}://${HOST}`;

/** Content types by extension (what the build holds; anything else is served as bytes). */
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.zip': 'application/zip',
  '.fxp': 'application/octet-stream',
};

/** The Content-Type for a file name. */
function contentType(file) {
  return TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * The file under `root` that `url` names, or null when it names none of the app's files (another
 * scheme or host, or a path that would leave `root`). The bare origin and a folder name its
 * index.html.
 */
function fileFor(root, url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== `${SCHEME}:` || u.host !== HOST) return null;
  // An encoded slash or backslash could hide a step out of the folder from the check below
  if (/%2f|%5c/i.test(u.pathname)) return null;
  let rel;
  try {
    rel = decodeURIComponent(u.pathname);
  } catch {
    return null;
  }
  if (rel.includes('\0') || rel.includes('\\')) return null;
  if (rel.endsWith('/')) rel += 'index.html';
  const base = path.resolve(root);
  const file = path.resolve(base, `.${rel}`);
  if (file !== base && !file.startsWith(base + path.sep)) return null;
  return file;
}

/**
 * The headers on every answer: its type, and the same caching rules as fledgetone.com where they
 * matter (the files are local, so it's only to keep the engine from reading them twice).
 */
function headersFor(file) {
  return {
    'Content-Type': contentType(file),
    'Cache-Control': 'no-cache',
    // (The recordings and plugins are read by pages and workers alike, as on the site)
    'Access-Control-Allow-Origin': '*',
    'X-Content-Type-Options': 'nosniff',
  };
}

/**
 * The byte range a Range header asks of a file `size` bytes long, as [start, end] (end included),
 * or null for the whole file (no header, or one this doesn't read), or 'unsatisfiable'. Media
 * elements ask for ranges to seek; only the single-range forms they send are read.
 */
function rangeOf(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  let start, end;
  if (m[1] === '') {
    // The last N bytes
    const n = Number(m[2]);
    if (n === 0) return 'unsatisfiable';
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  }
  if (start >= size || start > end) return 'unsatisfiable';
  return [start, end];
}

module.exports = { SCHEME, HOST, ORIGIN, contentType, fileFor, headersFor, rangeOf };
