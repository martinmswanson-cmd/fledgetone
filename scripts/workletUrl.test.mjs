import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workletUrl } from '../src/audio/worklets.ts';

test('the one-file studio can load a processor on disk without a blob:null URL', async () => {
  const source = "registerProcessor('filter', Filter); // # & + % ♫";
  const url = workletUrl(source, 'file:');
  assert.ok(url.startsWith('data:text/javascript'));
  assert.equal(await (await fetch(url)).text(), source);
});

test('web audio processors keep their ordinary blob URL', () => {
  const url = workletUrl('/* processor */', 'https:');
  try {
    assert.ok(url.startsWith('blob:'));
  } finally {
    URL.revokeObjectURL(url);
  }
});
