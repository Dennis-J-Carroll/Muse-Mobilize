import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createReference, readReferences, updateReference } from '../src/references.js';
import { saveImageAsset } from '../src/assets.js';
import { importVortexPage } from '../src/vortexImport.js';
import { openVortexPage, readVortexSource, saveVortexRevision } from '../src/vortexRoundTrip.js';
import type { VortexPageTransfer } from '../../shared/vortexTransfer.js';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const transfer = (): VortexPageTransfer => ({
  format: 'vortex-muse-page', version: 2, exportedAt: '2026-12-16T12:00:00.000Z',
  page: { id: 'vortex-page-one', title: 'First title', worlds: ['Flameverse'], layout: 'one', panelCount: 1,
    lettering: [{ panel: 1, type: 'speech', text: 'Hello.' }], art: [{ panel: 1, name: 'Panel art', origin: 'Supplied image' }] },
  image: { mimeType: 'image/png', data: png },
  source: {
    panels: [{ mediaId: 'panel-art-one', zoom: 1.2, fx: 42, fy: 61 }],
    boxes: [{ id: 'bubble-one', panel: 0, type: 'speech', text: 'Hello.', x: 12, y: 18, w: 50, size: 2.2, style: 'cream', tail: 'right' }],
    media: [{ id: 'panel-art-one', name: 'Panel art', origin: 'Supplied image', mimeType: 'image/png', data: png }],
  },
});

test('editable Vortex import reopens exact geometry and saves revision to same reference', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-vortex-roundtrip-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const imported = await importVortexPage(dir, 'project-1', transfer());
  const opened = await openVortexPage(dir, imported.reference.id);
  assert.equal(opened.flattened, false);
  assert.deepEqual(opened.source?.boxes, transfer().source?.boxes);
  assert.equal(opened.source?.panels[0].zoom, 1.2);
  const next = transfer();
  next.page.title = 'Revised title';
  next.source!.boxes[0].text = 'Changed in Vortex.';
  const saved = await saveVortexRevision(dir, 'project-1', imported.reference.id, { expectedHash: opened.expectedHash, transfer: next });
  assert.equal(saved.reference.id, imported.reference.id);
  assert.equal(saved.reference.title, 'Revised title');
  assert.equal(saved.reference.images.length, 2);
  assert.equal((await readReferences(dir)).items.length, 1);
  assert.equal((await readVortexSource(dir, imported.reference.id))?.source?.boxes[0].text, 'Changed in Vortex.');
  assert.equal((await fs.readdir(path.join(dir, 'assets', 'images'))).length, 2);
  await assert.rejects(saveVortexRevision(dir, 'project-1', imported.reference.id, { expectedHash: opened.expectedHash, transfer: next }), /Page changed in Muse/);
  assert.equal((await readReferences(dir)).items[0].images.length, 2);
});

test('flat Muse reference opens as one editable image and gains source on save', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-vortex-roundtrip-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const stored = await saveImageAsset(dir, { name: 'Original.png', mimeType: 'image/png', data: png });
  const original = await createReference(dir, {
    kind: 'image', title: 'Original page', images: [{ id: path.parse(stored.fileName).name, src: `/api/projects/project-1/assets/images/${stored.fileName}`, caption: '', tags: [] }],
  });
  const opened = await openVortexPage(dir, original.id);
  assert.equal(opened.flattened, true);
  assert.equal(opened.source?.media[0].data, png);
  const edited = transfer();
  edited.page.id = original.id;
  edited.source!.media[0].id = `media-${original.id}`;
  edited.source!.panels[0].mediaId = `media-${original.id}`;
  await saveVortexRevision(dir, 'project-1', original.id, { expectedHash: opened.expectedHash, transfer: edited });
  assert.equal((await openVortexPage(dir, original.id)).flattened, false);
});

test('external image change opens current pixels and archives older Vortex source on save', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-vortex-roundtrip-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const imported = await importVortexPage(dir, 'project-1', transfer());
  const old = await openVortexPage(dir, imported.reference.id);
  const replacement = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64');
  const changed = await saveImageAsset(dir, { name: 'Replacement.png', mimeType: 'image/png', data: replacement.toString('base64') });
  await updateReference(dir, imported.reference.id, {
    images: [{ id: path.parse(changed.fileName).name, src: `/api/projects/project-1/assets/images/${changed.fileName}`, caption: 'New image', tags: [] }, ...imported.reference.images],
  });
  const opened = await openVortexPage(dir, imported.reference.id);
  assert.equal(opened.flattened, true);
  assert.equal(opened.source?.media[0].data, replacement.toString('base64'));
  await assert.rejects(saveVortexRevision(dir, 'project-1', imported.reference.id, { expectedHash: old.expectedHash, transfer: transfer() }), /Page changed in Muse/);
  const edited = transfer();
  edited.page.id = imported.reference.id;
  edited.source!.media[0].id = `media-${imported.reference.id}`;
  edited.source!.panels[0].mediaId = `media-${imported.reference.id}`;
  await saveVortexRevision(dir, 'project-1', imported.reference.id, { expectedHash: opened.expectedHash, transfer: edited });
  assert.equal((await openVortexPage(dir, imported.reference.id)).flattened, false);
  assert.equal((await fs.readdir(path.join(dir, 'references', 'vortex', 'archive'))).length, 1);
});
