import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { imageAssetPath, managedImageFileName, saveImageAsset } from './assets.js';
import { createReference, deleteReference, readReferences, updateReference } from './references.js';
import { readVortexSource, removeVortexSource, writeVortexSource } from './vortexRoundTrip.js';
import { parseVortexPageTransfer, type VortexPageTransfer } from '../../shared/vortexTransfer.js';
import type { StoryReference } from './types.js';

export async function importVortexPage(projectDir: string, projectId: string, input: unknown): Promise<{ reference: StoryReference; duplicate: boolean; upgraded?: boolean }> {
  const transfer = parseVortexPageTransfer(input);
  const bytes = Buffer.from(transfer.image.data, 'base64');
  const hash = createHash('sha256').update(bytes).digest('hex');
  const receipt = `Vortex receipt: ${transfer.page.id}/${hash}`;
  const existing = (await readReferences(projectDir)).items.find((item) => item.kind === 'image' && item.notes.includes(receipt));
  if (existing) {
    if (transfer.version === 2 && transfer.source && !(await readVortexSource(projectDir, existing.id))) {
      const fileName = managedImageFileName(existing.images[0]?.src ?? '');
      const currentHash = fileName ? createHash('sha256').update(await fs.readFile(imageAssetPath(projectDir, fileName))).digest('hex') : null;
      if (currentHash !== hash) return { reference: existing, duplicate: true };
      await writeVortexSource(projectDir, existing.id, transfer);
      try {
        const oldLine = 'Finished comic page exported from Vortex. Editable page and original art remain in Vortex.';
        const newLine = 'Finished comic page exported from Vortex. Editable source saved with this Muse project.';
        const notes = existing.notes.replace(oldLine, newLine);
        const reference = notes === existing.notes ? existing : await updateReference(projectDir, existing.id, { notes });
        return { reference, duplicate: true, upgraded: true };
      } catch (error) {
        await removeVortexSource(projectDir, existing.id);
        throw error;
      }
    }
    return { reference: existing, duplicate: true };
  }

  const extension = transfer.image.mimeType === 'image/png' ? 'png' : 'webp';
  const stored = await saveImageAsset(projectDir, {
    name: `${transfer.page.title}.${extension}`,
    mimeType: transfer.image.mimeType,
    data: transfer.image.data,
  });
  let reference: StoryReference | null = null;
  try {
    reference = await createReference(projectDir, {
      kind: 'image',
      title: transfer.page.title,
      images: [{
        id: stored.fileName.slice(0, -1 - extension.length),
        src: `/api/projects/${encodeURIComponent(projectId)}/assets/images/${stored.fileName}`,
        caption: transfer.page.title,
        tags: ['Vortex', 'comic page'],
      }],
      attribution: 'Vortex',
      notes: transferNotes(transfer, receipt),
    });
    await writeVortexSource(projectDir, reference.id, transfer);
    return { reference, duplicate: false };
  } catch (error) {
    if (reference) {
      await deleteReference(projectDir, reference.id);
      await removeVortexSource(projectDir, reference.id);
    }
    await fs.rm(imageAssetPath(projectDir, stored.fileName), { force: true });
    throw error;
  }
}

export function transferNotes(transfer: VortexPageTransfer, receipt: string): string {
  const page = transfer.page;
  const lines = [
    transfer.version === 2 ? 'Finished comic page exported from Vortex. Editable source saved with this Muse project.' : 'Finished comic page exported from Vortex. Editable page and original art remain in Vortex.',
    receipt,
    `Exported: ${transfer.exportedAt}`,
    `Worlds: ${page.worlds.join(', ') || 'Unspecified'}`,
    `Layout: ${page.layout} (${page.panelCount} panels)`,
  ];
  if (page.lettering.length) {
    lines.push('Lettering:');
    for (const box of page.lettering) lines.push(`Panel ${box.panel} ${box.type}: ${box.text}`);
  }
  if (page.art.length) {
    lines.push('Panel art:');
    for (const art of page.art) lines.push(`Panel ${art.panel}: ${art.name}${art.origin ? ` · ${art.origin}` : ''}`);
  }
  return lines.join('\n');
}
