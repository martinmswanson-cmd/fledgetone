// The builds in package.json that set variables do it the same way in every shell
// (scripts/with-env.mjs): Windows' own can't read `NAME=value command`. Run with `npm test`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const WITH_ENV = fileURLToPath(new URL('./with-env.mjs', import.meta.url));
const run = (...args) => spawnSync(process.execPath, [WITH_ENV, ...args], { encoding: 'utf8' });

test('the command runs with the variables set, its arguments as given and its exit code kept', () => {
  const r = run('FT_A=1', 'FT_B=x=y z', 'node', '-e', 'console.log(JSON.stringify([process.env.FT_A, process.env.FT_B, process.argv.slice(1)])); process.exit(3)', '--', 'C=3', 'two words');
  assert.deepEqual(JSON.parse(r.stdout), ['1', 'x=y z', ['C=3', 'two words']]);
  assert.equal(r.status, 3);
});

test('no command, or one that is not there, is an error', () => {
  assert.equal(run('FT_A=1').status, 2);
  const missing = run('FT_A=1', 'no-such-command-here');
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /couldn't run no-such-command-here/);
});

test("package.json's scripts set variables only this way", () => {
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  for (const [name, line] of Object.entries(scripts))
    for (const part of line.split(/&&|\|\||;/)) assert.doesNotMatch(part.trim(), /^[A-Za-z_]\w*=/, `${name}: use node scripts/with-env.mjs`);
});
