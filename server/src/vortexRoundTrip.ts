import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { imageAssetPath, managedImageFileName, matchesImageSignature, saveImageAsset } from './assets.js';
import { readReferences, updateReference } from './references.js';
import { ensureDir } from './paths.js';
import { parseVortexPageTransfer, type VortexPageTransfer } from '../../shared/vortexTransfer.js';
import type { StoryReference } from './types.js';

type EditableSource = Pick<VortexPageTransfer, 'page' | 'source'> & { previewHash?: string };
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const revisionToken = (reference: StoryReference, bytes: Buffer, source: EditableSource | null) =>
  sha256(Buffer.from(`${reference.updatedAt}\n${sha256(bytes)}\n${source ? sha256(Buffer.from(JSON.stringify(source))) : ''}`));
const referenceFile = (projectDir: string, referenceId: string) => {
  if (!/^[a-f0-9-]{36}$/i.test(referenceId)) throw new Error('Valid reference ID required.');
  return path.join(projectDir, 'references', 'vortex', `${referenceId}.json`);
};

async function referenceAndImage(projectDir: string, referenceId: string): Promise<{ reference: StoryReference; bytes: Buffer }> {
  const reference = (await readReferences(projectDir)).items.find((item) => item.id === referenceId);
  const fileName = managedImageFileName(reference?.images[0]?.src ?? '');
  if (!reference || reference.kind !== 'image' || !fileName) throw new Error('This reference needs a project image before Vortex can edit it.');
  return { reference, bytes: await fs.readFile(imageAssetPath(projectDir, fileName)) };
}

export async function readVortexSource(projectDir: string, referenceId: string): Promise<EditableSource | null> {
  try { return JSON.parse(await fs.readFile(referenceFile(projectDir, referenceId), 'utf8')) as EditableSource; }
  catch (error: any) { if (error?.code === 'ENOENT') return null; throw error; }
}

export async function writeVortexSource(projectDir: string, referenceId: string, transfer: VortexPageTransfer): Promise<void> {
  if (transfer.version !== 2 || !transfer.source) return;
  // Source pixels stay with project backup; Vortex need not share browser storage with Muse.
  for (const item of transfer.source.media) {
    if (!matchesImageSignature(Buffer.from(item.data, 'base64'), item.mimeType)) throw new Error('Vortex source image contents do not match image type.');
  }
  const file = referenceFile(projectDir, referenceId);
  await ensureDir(path.dirname(file));
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify({ page: transfer.page, source: transfer.source, previewHash: sha256(Buffer.from(transfer.image.data, 'base64')) }), 'utf8');
    await fs.rename(temporary, file);
  } catch (error) {
    await fs.rm(temporary, { force: true });
    throw error;
  }
}

export async function removeVortexSource(projectDir: string, referenceId: string): Promise<void> {
  await fs.rm(referenceFile(projectDir, referenceId), { force: true });
}

export async function openVortexPage(projectDir: string, referenceId: string) {
  const { reference, bytes } = await referenceAndImage(projectDir, referenceId);
  const prior = await readVortexSource(projectDir, referenceId);
  const saved = prior?.previewHash === sha256(bytes) ? prior : null;
  const fileName = managedImageFileName(reference.images[0].src)!;
  const mimeType = ({ png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', avif: 'image/avif' } as Record<string, string>)[path.extname(fileName).slice(1)];
  const source: EditableSource = saved ? { ...saved, page: { ...saved.page, title: reference.title } } : {
    page: { id: referenceId, title: reference.title, worlds: [reference.notes.match(/^Worlds: (.+)$/m)?.[1] ?? 'Muse'], layout: 'one', panelCount: 1, lettering: [], art: [{ panel: 1, name: reference.title, origin: reference.attribution }] },
    source: { panels: [{ mediaId: `media-${referenceId}`, zoom: 1, fx: 50, fy: 50 }], boxes: [], media: [{ id: `media-${referenceId}`, name: reference.title, origin: reference.attribution, mimeType: mimeType as 'image/png', data: bytes.toString('base64') }] },
  };
  return { referenceId, expectedHash: revisionToken(reference, bytes, saved), page: source.page, source: source.source, flattened: !saved };
}

export async function saveVortexRevision(projectDir: string, projectId: string, referenceId: string, input: unknown) {
  const body = input as { expectedHash?: unknown; transfer?: unknown };
  const transfer = parseVortexPageTransfer(body?.transfer);
  if (transfer.version !== 2 || !transfer.source) throw new Error('Editable Vortex source required.');
  const { reference, bytes } = await referenceAndImage(projectDir, referenceId);
  const previousSource = await readVortexSource(projectDir, referenceId);
  const currentSource = previousSource?.previewHash === sha256(bytes) ? previousSource : null;
  if (body.expectedHash !== revisionToken(reference, bytes, currentSource)) {
    throw Object.assign(new Error('Page changed in Muse. Reopen it from Muse before saving.'), { status: 409, code: 'conflict' });
  }
  if (transfer.page.id !== (currentSource?.page.id ?? referenceId)) throw new Error('Vortex page ID does not match this reference.');
  const file = referenceFile(projectDir, referenceId);
  const previousBytes = previousSource ? await fs.readFile(file) : null;
  const archive = previousBytes && !currentSource ? path.join(path.dirname(file), 'archive', `${referenceId}-${sha256(previousBytes)}.json`) : null;
  const stored = await saveImageAsset(projectDir, {
    name: `${transfer.page.title}.${transfer.image.mimeType === 'image/png' ? 'png' : 'webp'}`,
    mimeType: transfer.image.mimeType,
    data: transfer.image.data,
  });
  let sourceWritten = false;
  let archived = false;
  try {
    if (archive && previousBytes) {
      await ensureDir(path.dirname(archive));
      try { await fs.writeFile(archive, previousBytes, { flag: 'wx' }); archived = true; }
      catch (error: any) { if (error?.code !== 'EEXIST') throw error; }
    }
    await writeVortexSource(projectDir, referenceId, transfer);
    sourceWritten = true;
    const updated = await updateReference(projectDir, referenceId, {
      title: transfer.page.title,
      images: [{ id: path.parse(stored.fileName).name, src: `/api/projects/${encodeURIComponent(projectId)}/assets/images/${stored.fileName}`, caption: transfer.page.title, tags: ['Vortex', 'current comic page'] }, ...reference.images],
    });
    return { reference: updated, previousHash: sha256(bytes), currentHash: sha256(Buffer.from(transfer.image.data, 'base64')) };
  } catch (error) {
    if (sourceWritten) {
      if (previousBytes) await fs.writeFile(file, previousBytes);
      else await fs.rm(file, { force: true });
    }
    if (archived && archive) await fs.rm(archive, { force: true });
    await fs.rm(imageAssetPath(projectDir, stored.fileName), { force: true });
    throw error;
  }
}
