// Unit tests for the desktop app's version (scripts/desktopVersion.mjs): the updater compares
// versions as semver, so every release must come out higher than the one before. Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { desktopVersion } from './desktopVersion.mjs';

/** Compare two x.y.z versions as semver does (no pre-release part here). */
const cmp = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};

test("a day's version, and its later releases, in order", () => {
  assert.equal(desktopVersion('2026.10.21'), '2026.10.2100');
  assert.equal(desktopVersion('2026.10.21-3'), '2026.10.2103');
  assert.equal(desktopVersion('2026.1.2'), '2026.1.200');
  const order = ['2026.9.30-12', '2026.10.1', '2026.10.20-9', '2026.10.20-10', '2026.10.21', '2026.10.21-2', '2027.1.2'].map(desktopVersion);
  assert.deepEqual([...order].sort(cmp), order);
});

test('every one is plain semver (no pre-release part the updater would skip)', () => {
  for (const v of ['2026.10.21', '2026.10.21-3', '2099.12.31-99']) assert.match(desktopVersion(v), /^\d+\.\d+\.\d+$/);
});

test('anything else is refused', () => {
  for (const bad of ['1.0', '2026.13.1', '2026.10.0', '2026.10.21-100', 'next']) assert.throws(() => desktopVersion(bad));
});

test("package.json's version is one", () => {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.doesNotThrow(() => desktopVersion(version));
});
