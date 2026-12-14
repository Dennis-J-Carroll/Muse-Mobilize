import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-receipts-'));
process.env.MUSE_CONFIG_DIR = path.join(root, 'config');
await fs.mkdir(process.env.MUSE_CONFIG_DIR);
await fs.writeFile(path.join(process.env.MUSE_CONFIG_DIR, 'settings.json'), JSON.stringify({ workspaceRoot: root, defaultProvider: 'mock' }));
const { createProject, projectDir, readAgent } = await import('../src/projects.js');
const { buildContext } = await import('../src/context.js');
const { importSource, readSourceChunk } = await import('../src/sources.js');
after(() => fs.rm(root, { recursive: true, force: true }));

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

test('each source receipt hashes the cited chunk, not the joined sources body', async () => {
  const project = await createProject(`Receipts ${crypto.randomUUID()}`);
  const dir = await projectDir(project.id);
  const harbour = await importSource(dir, { name: 'harbour.md', data: Buffer.from('# Harbour\n\nThe lighthouse keeper counted ships.').toString('base64') });
  const cliffs = await importSource(dir, { name: 'cliffs.md', data: Buffer.from('# Cliffs\n\nA second lighthouse stood dark on the cliffs.').toString('base64') });
  const legacy = await readAgent(project.id, 'muse');
  const ids = [harbour.source.id, cliffs.source.id];
  const agent = { ...legacy, id: 'receipts', name: 'Receipts', access: { version: 1 as const, revision: 'draft', allow: [{ kind: 'source' as const, selection: { mode: 'selected' as const, ids } }], deny: [], selection: false, proposeEdits: false } };

  const bundle = await buildContext(project.id, agent, { question: 'lighthouse' });
  const records = (bundle.receipt?.records ?? []).filter((r) => r.kind === 'source');
  assert.equal(records.length, 2);
  for (const record of records) assert.ok(record.chunkId, `record for ${record.id} has no chunkId`);
  assert.notEqual(records[0].sha256, records[1].sha256);

  for (const record of records) {
    const chunk = await readSourceChunk(dir, record.id, record.chunkId!);
    assert.ok(chunk, `chunk ${record.chunkId} unreadable`);
    assert.equal(sha256(chunk.text), record.sha256);
    assert.equal(chunk.hash, record.sha256);
  }

  const body = bundle.sections.find((s) => s.name === 'sources')?.body;
  assert.ok(body, 'sources section missing');
  for (const record of records) assert.notEqual(sha256(body), record.sha256);
});
