import { existsSync } from 'node:fs';
import path from 'node:path';
import { test, expect, openTool, png } from './fixtures';

// The editor is the separate Vortex app. The server reads it from MUSE_VORTEX_HTML_PATH or from a
// Vortex folder beside this repository (server/src/index.ts, GET /api/vortex/editor). CI checks out
// only this repository, so these tests run where Vortex is present and skip elsewhere.
const vortexHtml = process.env.MUSE_VORTEX_HTML_PATH || path.resolve(__dirname, '../../Vortex/Vortex.html');
test.skip(!existsSync(vortexHtml), `Vortex editor not found at ${vortexHtml}. Set MUSE_VORTEX_HTML_PATH to run these tests.`);

test('Vortex source round trip edits same Muse page and returns to its reference', async ({ page, context, request, projectId }) => {
  await openTool(page, 'References');
  const transfer = {
    format: 'vortex-muse-page', version: 2, exportedAt: '2026-12-16T12:00:00.000Z',
    page: { id: 'browser-page-one', title: 'Browser comic page', worlds: ['Flameverse'], layout: 'one', panelCount: 1,
      lettering: [{ panel: 1, type: 'speech', text: 'Before.' }], art: [{ panel: 1, name: 'Panel art', origin: 'Test image' }] },
    image: { mimeType: 'image/png', data: png.buffer.toString('base64') },
    source: { panels: [{ mediaId: 'panel-art-one', zoom: 1, fx: 50, fy: 50 }],
      boxes: [{ id: 'bubble-one', panel: 0, type: 'speech', text: 'Before.', x: 10, y: 10, w: 60, size: 2.2, style: 'paper', tail: 'left' }],
      media: [{ id: 'panel-art-one', name: 'Panel art', origin: 'Test image', mimeType: 'image/png', data: png.buffer.toString('base64') }] },
  };
  await page.getByRole('button', { name: 'Import Vortex page' }).click();
  await page.getByLabel('Vortex package').setInputFiles({ name: 'browser-page.vortex-muse.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(transfer)) });
  await expect(page.getByText('Editable source included')).toBeVisible();
  await page.getByRole('button', { name: 'Pin page to project' }).click();
  const before = (await (await request.get(`/api/projects/${projectId}/references`)).json()).references.items;
  expect(before).toHaveLength(1);
  const referenceId = before[0].id;

  const popup = context.waitForEvent('page');
  await page.getByRole('link', { name: 'Edit Browser comic page in Vortex' }).click();
  const editor = await popup;
  const errors: string[] = [];
  editor.on('pageerror', (error) => errors.push(error.message));
  await expect(editor.locator('#comicTitle')).toHaveValue('Browser comic page');
  await expect(editor.locator('.comicBox')).toContainText('Before.');
  await editor.locator('.comicBox').click();
  await editor.locator('#comicBoxText').fill('After.');
  await editor.locator('#comicTitle').fill('Browser comic revised');
  await editor.getByRole('button', { name: 'Save back to Muse' }).click();
  await expect(editor.getByRole('heading', { name: 'Revise Browser comic revised' })).toBeVisible();
  expect(errors).toEqual([]);
  const after = (await (await request.get(`/api/projects/${projectId}/references`)).json()).references.items;
  expect(after).toHaveLength(1);
  expect(after[0].id).toBe(referenceId);
  expect(after[0].images).toHaveLength(2);
  const source = await (await request.get(`/api/projects/${projectId}/references/${referenceId}/vortex-edit`)).json();
  expect(source.flattened).toBe(false);
  expect(source.source.boxes[0].text).toBe('After.');
  await editor.close();
});

test('flat Muse image opens in Vortex as one panel, then saves new lettering on phone width', async ({ page, context, request, projectId }) => {
  await openTool(page, 'References');
  await page.getByRole('button', { name: '+ Pin reference' }).click();
  await page.getByLabel('Title', { exact: true }).fill('Flat comic page');
  await page.getByLabel('Choose images').setInputFiles(png);
  await expect(page.getByLabel('Caption for reference image 1')).toBeVisible();
  await page.getByRole('button', { name: 'Pin to board' }).click();
  const before = (await (await request.get(`/api/projects/${projectId}/references`)).json()).references.items;
  expect(before).toHaveLength(1);
  const popup = context.waitForEvent('page');
  await page.getByRole('link', { name: 'Edit Flat comic page in Vortex' }).click();
  const editor = await popup;
  await editor.setViewportSize({ width: 390, height: 844 });
  await expect(editor.locator('#comicTitle')).toHaveValue('Flat comic page');
  await expect(editor.locator('.comicBox')).toHaveCount(0);
  await editor.getByRole('button', { name: 'Speech bubble' }).click();
  await editor.locator('#comicBoxText').fill('New editable words.');
  await editor.getByRole('button', { name: 'Save back to Muse' }).click();
  await expect(editor.getByRole('heading', { name: 'Revise Flat comic page' })).toBeVisible();
  const after = (await (await request.get(`/api/projects/${projectId}/references`)).json()).references.items;
  expect(after).toHaveLength(1);
  expect(after[0].id).toBe(before[0].id);
  const source = await (await request.get(`/api/projects/${projectId}/references/${before[0].id}/vortex-edit`)).json();
  expect(source.flattened).toBe(false);
  expect(source.source.boxes[0].text).toBe('New editable words.');
  await editor.close();
});

test('reimporting a version 1 page adds editable source to its existing reference', async ({ page, context, request, projectId }) => {
  const legacy = {
    format: 'vortex-muse-page', version: 1, exportedAt: '2026-12-16T12:00:00.000Z',
    page: { id: 'browser-legacy-page', title: 'Legacy comic', worlds: ['Flameverse'], layout: 'one', panelCount: 1,
      lettering: [], art: [] },
    image: { mimeType: 'image/png', data: png.buffer.toString('base64') },
  };
  const first = await request.post(`/api/projects/${projectId}/references/vortex-import`, { data: legacy });
  expect(first.ok()).toBe(true);
  const referenceId = (await first.json()).reference.id;
  await openTool(page, 'References');
  await page.getByRole('button', { name: 'Import Vortex page' }).click();
  const editable = { ...legacy, version: 2, source: {
    panels: [{ mediaId: 'legacy-art', zoom: 1, fx: 50, fy: 50 }],
    boxes: [{ id: 'legacy-bubble', panel: 0, type: 'speech', text: 'Recovered lettering.', x: 10, y: 10, w: 60, size: 2.2, style: 'paper', tail: 'left' }],
    media: [{ id: 'legacy-art', name: 'Legacy art', origin: 'Test image', mimeType: 'image/png', data: png.buffer.toString('base64') }],
  } };
  await page.getByLabel('Vortex package').setInputFiles({ name: 'legacy.vortex-muse.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(editable)) });
  await page.getByRole('button', { name: 'Pin page to project' }).click();
  const references = (await (await request.get(`/api/projects/${projectId}/references`)).json()).references.items;
  expect(references).toHaveLength(1);
  expect(references[0].id).toBe(referenceId);
  const popup = context.waitForEvent('page');
  await page.getByRole('link', { name: 'Edit Legacy comic in Vortex' }).click();
  const editor = await popup;
  await expect(editor.locator('.comicBox')).toContainText('Recovered lettering.');
  await editor.close();
});
