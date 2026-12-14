import assert from 'node:assert/strict';
import test from 'node:test';
import { api } from '../src/api.ts';
import { MAX_SOURCE_UPLOAD_BYTES, SOURCE_TOO_LARGE_MESSAGE, sourceFileTooLarge } from '../src/sources.ts';

test('sourceFileTooLarge allows files up to exactly 20 MB and refuses anything larger', () => {
  assert.equal(sourceFileTooLarge({ size: 20 * 1024 * 1024 }), false);
  assert.equal(sourceFileTooLarge({ size: 20 * 1024 * 1024 + 1 }), true);
  assert.equal(sourceFileTooLarge({ size: 0 }), false);
  assert.equal(MAX_SOURCE_UPLOAD_BYTES, 20 * 1024 * 1024);
});

test('oversize message names the 20 MB limit', () => {
  assert.match(SOURCE_TOO_LARGE_MESSAGE, /20 MB/);
});

test('api.importSource refuses oversize files before reading them or calling fetch', async () => {
  const originalFetch = globalThis.fetch;
  let fetched = false;
  globalThis.fetch = (() => { fetched = true; throw new Error('fetch should not happen'); }) as any;
  try {
    const file = {
      name: 'big.pdf',
      size: 20 * 1024 * 1024 + 1,
      arrayBuffer: () => { throw new Error('read should not happen'); },
    } as unknown as File;
    await assert.rejects(api.importSource('project-1', file, {}), { message: SOURCE_TOO_LARGE_MESSAGE });
    assert.equal(fetched, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
