import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { importVortexPage } from '../src/vortexImport.js';
import { readReferences } from '../src/references.js';
import type { VortexPageTransfer } from '../../shared/vortexTransfer.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const transfer = (): VortexPageTransfer => ({
  format: 'vortex-muse-page', version: 1, exportedAt: '2026-12-14T12:00:00.000Z',
  page: {
    id: 'vortex-page-1', title: 'Elven waystation', worlds: ['Flameverse'], layout: 'two', panelCount: 2,
    lettering: [{ panel: 1, type: 'speech', text: 'Wait for me.' }],
    art: [{ panel: 1, name: 'Waystation', origin: 'Your artwork' }],
  },
  image: { mimeType: 'image/png', data: png },
});

test('Vortex package pins finished page and transcript once per image revision', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-vortex-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const first = await importVortexPage(dir, 'project-1', transfer());
  assert.equal(first.duplicate, false);
  assert.match(first.reference.images[0].src, /^\/api\/projects\/project-1\/assets\/images\/.+\.png$/);
  assert.match(first.reference.notes, /Panel 1 speech: Wait for me\./);
  assert.match(first.reference.notes, /Editable page and original art remain in Vortex/);
  const second = await importVortexPage(dir, 'project-1', transfer());
  assert.equal(second.duplicate, true);
  assert.equal(second.reference.id, first.reference.id);
  assert.equal((await readReferences(dir)).items.length, 1);
  assert.equal((await fs.readdir(path.join(dir, 'assets', 'images'))).length, 1);
});

test('Vortex import rejects bad image bytes before creating project files', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-vortex-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bad = transfer();
  bad.image.data = Buffer.from('not a PNG').toString('base64');
  await assert.rejects(importVortexPage(dir, 'project-1', bad), /file contents do not match image type/);
  assert.deepEqual((await readReferences(dir)).items, []);
  await assert.rejects(fs.stat(path.join(dir, 'assets', 'images')), /ENOENT/);
});

test('Vortex import rejects out-of-range lettering panel', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-vortex-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bad = transfer();
  bad.page.lettering[0].panel = 3;
  await assert.rejects(importVortexPage(dir, 'project-1', bad), /page details are invalid/);
  assert.deepEqual((await readReferences(dir)).items, []);
});
