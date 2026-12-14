import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { importSource, readSources, updateSourceMetadata, deleteSource } from '../src/sources.js';

/**
 * Per-project write lock: sources.json is read-modify-written by several
 * callers (HTTP routes, agents, rebuilds). Concurrent writes must not lose
 * each other's updates.
 */

async function projectFixture(t: TestContext) {
  const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-source-concurrency-'));
  t.after(() => fs.rm(projectDir, { recursive: true, force: true }));
  return projectDir;
}

const input = (text: string) => ({ name: 'x.md', data: Buffer.from(text).toString('base64') });

test('concurrent imports into one project keep every source', async (t) => {
  const dir = await projectFixture(t);
  const results = await Promise.all(Array.from({ length: 6 }, (_, i) => importSource(dir, input(`distinct text number ${i}`))));
  const stored = await readSources(dir);
  assert.equal(stored.length, 6);
  for (const { source } of results) assert.ok(stored.some((s) => s.id === source.id), `missing ${source.id}`);
});

test('an import racing a metadata edit and a delete loses neither', async (t) => {
  const dir = await projectFixture(t);
  const a = (await importSource(dir, input('alpha text'))).source;
  const b = (await importSource(dir, input('bravo text'))).source;
  const [c] = await Promise.all([
    importSource(dir, input('charlie text')).then((r) => r.source),
    updateSourceMetadata(dir, a.id, { title: 'Renamed' }),
    deleteSource(dir, b.id),
  ]);
  const stored = await readSources(dir);
  assert.deepEqual(new Set(stored.map((s) => s.id)), new Set([a.id, c.id]));
  assert.equal(stored.find((s) => s.id === a.id)?.title, 'Renamed');
});

test('a failed write does not block the next one', async (t) => {
  const dir = await projectFixture(t);
  await assert.rejects(importSource(dir, { name: 'empty.md', data: '' }));
  const ok = await importSource(dir, input('after the failure'));
  assert.equal(ok.duplicate, false);
  assert.equal((await readSources(dir)).length, 1);
});
