import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { runExtraction } from '../src/extract-worker.js';
import { importSource, readSources } from '../src/sources.js';

/**
 * Source extraction runs in a worker thread with a time limit, so one pathological
 * file cannot freeze the API while it is being read.
 */

const TIMEOUT_WARNING = 'This file took too long to read, so Muse stopped. The original is kept.';

async function projectFixture(t: TestContext) {
  const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-extract-worker-'));
  t.after(() => fs.rm(projectDir, { recursive: true, force: true }));
  return projectDir;
}

/** About 5 MB that starts like a PDF. Extraction is not the point here; the work just has to be real. */
const bigPdf = () => Buffer.concat([Buffer.from('%PDF-1.4\n', 'latin1'), Buffer.alloc(5 * 1024 * 1024, 0x20)]);

test('a markdown source is extracted in the worker', async () => {
  const doc = await runExtraction('markdown', Buffer.from('# Title\n\nHello worker.'));
  assert.equal(doc.status, 'ready');
  assert.ok(doc.text.includes('Hello worker.'));
});

test('a worker that runs past the time limit is stopped and reported as failed', async () => {
  const doc = await runExtraction('pdf', bigPdf(), { timeoutMs: 1 });
  assert.equal(doc.status, 'failed');
  assert.equal(doc.warning, TIMEOUT_WARNING);
  assert.equal(doc.text, '');
  assert.deepEqual(doc.locations, []);
});

test('the main event loop stays free while a worker extracts', async (t) => {
  const dir = await projectFixture(t);
  const pending = runExtraction('pdf', bigPdf(), { timeoutMs: 3000 });
  const started = performance.now();
  await readSources(dir);
  const elapsed = performance.now() - started;
  assert.ok(elapsed < 500, `readSources took ${elapsed.toFixed(0)} ms while extraction ran`);
  const doc = await pending;
  assert.ok(['ready', 'partial', 'failed'].includes(doc.status));
});

test('importSource of a markdown file still yields a ready source', async (t) => {
  const dir = await projectFixture(t);
  const data = Buffer.from('# Notes\n\nThe harbor bell rings at dusk.\n', 'utf8').toString('base64');
  const { source, duplicate } = await importSource(dir, { name: 'notes.md', data });
  assert.equal(duplicate, false);
  assert.equal(source.extractionStatus, 'ready');
});
