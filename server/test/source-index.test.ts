import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as sources from '../src/sources.js';
import { classifyError, DamagedStoreError, INTERNAL_MESSAGE } from '../src/errors.js';

/**
 * sources/index.json is the only record of what a project holds. A damaged
 * index must be reported and left alone, never read as empty and overwritten.
 */

const { importSource, readSources } = sources;
const DAMAGED = (sources as unknown as Record<string, string | undefined>).SOURCES_INDEX_DAMAGED;

async function projectFixture(t: TestContext) {
  const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-source-index-'));
  t.after(() => fs.rm(projectDir, { recursive: true, force: true }));
  return projectDir;
}

const md = (n: number) => ({ name: `note-${n}.md`, data: Buffer.from(`Distinct note text number ${n}.`).toString('base64') });
const indexFile = (dir: string) => path.join(dir, 'sources', 'index.json');

async function importFour(dir: string) {
  for (let n = 1; n <= 4; n++) await importSource(dir, md(n));
  return fs.readFile(indexFile(dir));
}

test('a truncated index is reported, not read as empty', async (t) => {
  const dir = await projectFixture(t);
  const full = await importFour(dir);
  await fs.writeFile(indexFile(dir), full.subarray(0, Math.floor(full.length / 2)));
  await assert.rejects(readSources(dir), (err: unknown) => {
    assert.ok(err instanceof DamagedStoreError, 'expected DamagedStoreError');
    assert.equal(err.publicMessage, DAMAGED);
    return true;
  });
});

test('an import into a damaged index leaves it untouched', async (t) => {
  const dir = await projectFixture(t);
  const full = await importFour(dir);
  const truncated = full.subarray(0, Math.floor(full.length / 2));
  await fs.writeFile(indexFile(dir), truncated);
  await assert.rejects(importSource(dir, md(5)), DamagedStoreError);
  assert.deepEqual(await fs.readFile(indexFile(dir)), truncated);
  await fs.writeFile(indexFile(dir), full);
  assert.equal((await readSources(dir)).length, 4);
});

test('a wrongly shaped index is damaged too', async (t) => {
  const dir = await projectFixture(t);
  await fs.mkdir(path.join(dir, 'sources'), { recursive: true });
  for (const shape of [{ version: 2, sources: [] }, { version: 1, sources: {} }]) {
    await fs.writeFile(indexFile(dir), JSON.stringify(shape));
    await assert.rejects(readSources(dir), DamagedStoreError);
  }
});

test('a missing index is an empty list', async (t) => {
  const dir = await projectFixture(t);
  assert.deepEqual(await readSources(dir), []);
});

test('index writes leave no temporary files', async (t) => {
  const dir = await projectFixture(t);
  for (let n = 1; n <= 3; n++) await importSource(dir, md(n));
  const walk = async (d: string): Promise<string[]> => {
    const out: string[] = [];
    for (const e of await fs.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) out.push(...await walk(p)); else out.push(p);
    }
    return out;
  };
  const files = await walk(path.join(dir, 'sources'));
  assert.ok(files.length > 0);
  assert.deepEqual(files.filter((f) => f.endsWith('.tmp')), []);
});

test('damaged stores reply with their writer message', () => {
  const withMessage = classifyError(new DamagedStoreError('bad at /abs/path', { publicMessage: 'P' }));
  assert.deepEqual(withMessage, { status: 500, body: { error: 'P', code: 'damaged_store' }, log: true });
  const generic = classifyError(new DamagedStoreError('bad at /abs/path'));
  assert.deepEqual(generic, { status: 500, body: { error: INTERNAL_MESSAGE, code: 'damaged_store' }, log: true });
});
