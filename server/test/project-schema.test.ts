import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-schema-'));
process.env.MUSE_CONFIG_DIR = path.join(root, 'config');
await fs.mkdir(process.env.MUSE_CONFIG_DIR);
await fs.writeFile(path.join(process.env.MUSE_CONFIG_DIR, 'settings.json'), JSON.stringify({ workspaceRoot: root, defaultProvider: 'mock' }));
const { createProject, readManifest, projectDir } = await import('../src/projects.js');
const { exportProjectBackup, restoreProjectBackup } = await import('../src/backups.js');
after(() => fs.rm(root, { recursive: true, force: true }));

async function rawManifest(id: string): Promise<string> {
  return fs.readFile(path.join(await projectDir(id), 'project.json'), 'utf8');
}

async function rewriteManifest(id: string, edit: (m: Record<string, unknown>) => void): Promise<void> {
  const file = path.join(await projectDir(id), 'project.json');
  const m = JSON.parse(await fs.readFile(file, 'utf8'));
  edit(m);
  await fs.writeFile(file, JSON.stringify(m, null, 2), 'utf8');
}

test('new projects record schemaVersion 1', async () => {
  const p = await createProject('Schema New');
  assert.equal(JSON.parse(await rawManifest(p.id)).schemaVersion, 1);
});

test('older manifests read as version 1 without being rewritten', async () => {
  const p = await createProject('Schema Older');
  await rewriteManifest(p.id, (m) => { delete m.schemaVersion; });
  const before = await rawManifest(p.id);
  assert.equal(JSON.parse(before).schemaVersion, undefined);
  const m = await readManifest(p.id);
  assert.equal(m.schemaVersion, 1);
  assert.equal(await rawManifest(p.id), before);
});

test('a manifest from a newer Muse is refused, not truncated', async () => {
  const p = await createProject('Schema Newer');
  await rewriteManifest(p.id, (m) => { m.schemaVersion = 2; });
  await assert.rejects(readManifest(p.id), { code: 'newer_schema' });
  await rewriteManifest(p.id, (m) => { m.schemaVersion = 0; });
  await assert.rejects(readManifest(p.id), { code: 'invalid_schema' });
  await rewriteManifest(p.id, (m) => { m.schemaVersion = 'x'; });
  await assert.rejects(readManifest(p.id), { code: 'invalid_schema' });
});

test('backups round-trip versioned and older manifests', async () => {
  const p = await createProject('Schema Backup');
  const restored = await restoreProjectBackup(await exportProjectBackup(p.id));
  assert.equal(restored.schemaVersion, 1);
  assert.equal((await readManifest(restored.id)).schemaVersion, 1);

  await rewriteManifest(p.id, (m) => { delete m.schemaVersion; });
  const older = await restoreProjectBackup(await exportProjectBackup(p.id));
  assert.equal((await readManifest(older.id)).schemaVersion, 1);

  await rewriteManifest(p.id, (m) => { m.schemaVersion = 2; });
  await assert.rejects(async () => restoreProjectBackup(await exportProjectBackup(p.id)));
});
