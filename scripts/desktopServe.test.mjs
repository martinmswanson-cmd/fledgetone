// Unit tests for the desktop app's file serving and page policy (desktop/serve.cjs,
// desktop/policy.cjs): no address reaches outside the app's web folder, byte ranges for media,
// and only the app's own page gets the permissions the studio uses. Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join, resolve, sep } from 'node:path';

const require = createRequire(import.meta.url);
const { fileFor, contentType, headersFor, rangeOf, ORIGIN } = require('../desktop/serve.cjs');
const { allowPermission, routeForNewWindow, allowNavigation } = require('../desktop/policy.cjs');

const root = resolve('/tmp/fledgetone-web');

test("an app address names a file in the web folder; the origin and folders name index.html", () => {
  assert.equal(fileFor(root, `${ORIGIN}/index.html`), join(root, 'index.html'));
  assert.equal(fileFor(root, `${ORIGIN}/`), join(root, 'index.html'));
  assert.equal(fileFor(root, `${ORIGIN}/assets/index-abc.js?v=1#x`), join(root, 'assets', 'index-abc.js'));
  assert.equal(fileFor(root, `${ORIGIN}/fledgetone-samples/studio-grand/C%234_0_0.mp3`), join(root, 'fledgetone-samples', 'studio-grand', 'C#4_0_0.mp3'));
  assert.equal(fileFor(root, `${ORIGIN}/learn/`), join(root, 'learn', 'index.html'));
});

test('no address leaves the web folder', () => {
  for (const url of [
    `${ORIGIN}/../secret.txt`,
    `${ORIGIN}/assets/../../secret.txt`,
    `${ORIGIN}/%2e%2e/secret.txt`,
    `${ORIGIN}/assets/..%2f..%2fsecret.txt`,
    `${ORIGIN}/assets/..%5c..%5csecret.txt`,
    `${ORIGIN}/a%00b`,
    `${ORIGIN}/%E0%A4%A`,
  ]) {
    const file = fileFor(root, url);
    assert.ok(file === null || file.startsWith(root + sep), `${url} -> ${file}`);
  }
  assert.equal(fileFor(root, `${ORIGIN}/assets/..%2f..%2fsecret.txt`), null);
});

test('other schemes and hosts name nothing', () => {
  for (const url of ['https://fledgetone.com/index.html', 'app://other/index.html', 'file:///etc/passwd', 'not a url']) assert.equal(fileFor(root, url), null);
});

test('content types: what the engine and the page need', () => {
  assert.equal(contentType('a/b.wasm'), 'application/wasm');
  assert.match(contentType('index.HTML'), /^text\/html/);
  assert.match(contentType('x.js'), /^text\/javascript/);
  assert.equal(contentType('a.mp3'), 'audio/mpeg');
  assert.equal(contentType('noext'), 'application/octet-stream');
  assert.equal(headersFor('a.js')['X-Content-Type-Options'], 'nosniff');
});

test('byte ranges, as media elements ask for them', () => {
  assert.equal(rangeOf(null, 100), null);
  assert.deepEqual(rangeOf('bytes=0-9', 100), [0, 9]);
  assert.deepEqual(rangeOf('bytes=90-', 100), [90, 99]);
  assert.deepEqual(rangeOf('bytes=-10', 100), [90, 99]);
  assert.deepEqual(rangeOf('bytes=50-500', 100), [50, 99]);
  assert.equal(rangeOf('bytes=100-', 100), 'unsatisfiable');
  assert.equal(rangeOf('bytes=9-1', 100), 'unsatisfiable');
  assert.equal(rangeOf('bytes=0-1,5-6', 100), null);
});

test("only the app's own page gets permissions, and only the studio's", () => {
  assert.ok(allowPermission(ORIGIN, 'midi'));
  assert.ok(allowPermission(ORIGIN, 'fileSystem'));
  assert.ok(allowPermission(ORIGIN, 'media', { mediaTypes: ['audio'] }));
  assert.ok(!allowPermission(ORIGIN, 'media', { mediaTypes: ['audio', 'video'] }));
  assert.ok(!allowPermission(ORIGIN, 'media', {}));
  assert.ok(allowPermission(ORIGIN, 'midiSysex'));
  assert.ok(allowPermission(ORIGIN, 'persistent-storage'));
  assert.ok(allowPermission(ORIGIN, 'media', { mediaType: 'audio' }));
  assert.ok(!allowPermission(ORIGIN, 'media', { mediaType: 'video' }));
  assert.ok(!allowPermission(ORIGIN, 'media', { mediaType: 'unknown' }));
  assert.ok(!allowPermission(ORIGIN, 'geolocation'));
  assert.ok(!allowPermission(ORIGIN, 'notifications'));
  assert.ok(!allowPermission('https://fledgetone.com', 'midi'));
  assert.ok(!allowPermission('', 'midi'));
});

test('web links go to the browser; the print window opens; nothing else', () => {
  assert.equal(routeForNewWindow('https://github.com/martinmswanson-cmd/fledgetone'), 'external');
  assert.equal(routeForNewWindow('mailto:someone@example.com'), 'external');
  assert.equal(routeForNewWindow('about:blank'), 'popup');
  assert.equal(routeForNewWindow(''), 'popup');
  assert.equal(routeForNewWindow('file:///C:/Windows/notepad.exe'), 'deny');
  assert.equal(routeForNewWindow('javascript:alert(1)'), 'deny');
  assert.ok(allowNavigation(`${ORIGIN}/index.html?studio`));
  assert.ok(!allowNavigation('https://fledgetone.com/app/'));
});
