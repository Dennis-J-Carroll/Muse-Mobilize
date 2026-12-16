import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { importVortexPage } from '../src/vortexImport.js';
import { readReferences, updateReference } from '../src/references.js';
import { readVortexSource } from '../src/vortexRoundTrip.js';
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

test('same preview upgrades a version 1 reference with editable source without duplicating it', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-vortex-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const first = await importVortexPage(dir, 'project-1', transfer());
  await updateReference(dir, first.reference.id, { title: 'Writer title' });
  const editable = transfer();
  editable.version = 2;
  editable.source = {
    panels: [{ mediaId: 'art-one', zoom: 1.3, fx: 44, fy: 53 }, { mediaId: null, zoom: 1, fx: 50, fy: 50 }],
    boxes: [{ id: 'speech-one', panel: 0, type: 'speech', text: 'Wait for me.', x: 8, y: 9, w: 55, size: 2.1, style: 'paper', tail: 'left' }],
    media: [{ id: 'art-one', name: 'Waystation', origin: 'Your artwork', mimeType: 'image/png', data: png }],
  };
  const upgraded = await importVortexPage(dir, 'project-1', editable);
  assert.equal(upgraded.duplicate, true);
  assert.equal(upgraded.upgraded, true);
  assert.equal(upgraded.reference.id, first.reference.id);
  assert.equal(upgraded.reference.title, 'Writer title');
  assert.match(upgraded.reference.notes, /Editable source saved with this Muse project/);
  assert.deepEqual((await readVortexSource(dir, first.reference.id))?.source?.boxes, editable.source.boxes);
  const repeated = await importVortexPage(dir, 'project-1', editable);
  assert.equal(repeated.upgraded, undefined);
  assert.equal((await readReferences(dir)).items.length, 1);
  assert.equal((await fs.readdir(path.join(dir, 'assets', 'images'))).length, 1);
});

test('Vortex import rejects out-of-range lettering panel', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-vortex-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bad = transfer();
  bad.page.lettering[0].panel = 3;
  await assert.rejects(importVortexPage(dir, 'project-1', bad), /page details are invalid/);
  assert.deepEqual((await readReferences(dir)).items, []);
});
