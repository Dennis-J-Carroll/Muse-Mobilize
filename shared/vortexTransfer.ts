export interface VortexPageTransfer {
  format: 'vortex-muse-page';
  version: 1 | 2;
  exportedAt: string;
  page: {
    id: string;
    title: string;
    worlds: string[];
    layout: 'one' | 'two' | 'three' | 'four' | 'six';
    panelCount: number;
    lettering: Array<{ panel: number; type: 'speech' | 'narration'; text: string }>;
    art: Array<{ panel: number; name: string; origin: string }>;
  };
  image: { mimeType: 'image/png' | 'image/webp'; data: string };
  source?: {
    panels: Array<{ mediaId: string | null; zoom: number; fx: number; fy: number }>;
    boxes: Array<{ id: string; panel: number; type: 'speech' | 'narration'; text: string; x: number; y: number; w: number; size: number; style: 'paper' | 'cream' | 'ink'; tail: 'left' | 'right' | 'none' }>;
    media: Array<{ id: string; name: string; origin: string; mimeType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | 'image/avif'; data: string }>;
  };
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
const layouts = new Set(['one', 'two', 'three', 'four', 'six']);
const panelCounts: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, six: 6 };
const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;
const isId = (value: unknown): value is string => isText(value, 100) && /^[a-z0-9-]+$/i.test(value);
const isNumber = (value: unknown, low: number, high: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;
const isBase64 = (value: unknown, maxBytes: number): value is string =>
  typeof value === 'string' && value.length % 4 === 0 && /^[a-z0-9+/]+={0,2}$/i.test(value)
  && BufferByteLength(value) <= maxBytes;

export function parseVortexPageTransfer(value: unknown): VortexPageTransfer {
  if (!value || typeof value !== 'object') throw new Error('Vortex page package is invalid.');
  const transfer = value as Record<string, any>;
  if (transfer.format !== 'vortex-muse-page' || ![1, 2].includes(transfer.version)) {
    throw new Error('This is not a supported Vortex page package.');
  }
  const page = transfer.page;
  const image = transfer.image;
  if (!page || !image || !isText(transfer.exportedAt, 40) || !Number.isFinite(Date.parse(transfer.exportedAt))
    || !isId(page.id) || !isText(page.title, 120) || !page.title.trim()
    || !Array.isArray(page.worlds) || page.worlds.length > 20 || !page.worlds.every((world: unknown) => isText(world, 120))
    || !layouts.has(page.layout) || page.panelCount !== panelCounts[page.layout]
    || !Array.isArray(page.lettering) || page.lettering.length > 100
    || !page.lettering.every((box: any) => Number.isInteger(box?.panel) && box.panel >= 1 && box.panel <= page.panelCount
      && ['speech', 'narration'].includes(box.type) && isText(box.text, 500))
    || !Array.isArray(page.art) || page.art.length > 6
    || !page.art.every((item: any) => Number.isInteger(item?.panel) && item.panel >= 1 && item.panel <= page.panelCount
      && isText(item.name, 200) && isText(item.origin, 200))) {
    throw new Error('Vortex page details are invalid.');
  }
  if (!['image/png', 'image/webp'].includes(image.mimeType) || !isBase64(image.data, MAX_IMAGE_BYTES)) {
    throw new Error('Vortex page image must be a PNG or WebP no larger than 5 MB.');
  }
  if (transfer.version === 1 && transfer.source !== undefined) throw new Error('Version 1 Vortex pages cannot contain editable source.');
  if (transfer.version === 2) {
    const source = transfer.source;
    const media = source?.media;
    const boxes = source?.boxes;
    const panels = source?.panels;
    if (!source || !Array.isArray(media) || media.length > 6 || !Array.isArray(boxes) || boxes.length > 100
      || !Array.isArray(panels) || panels.length !== page.panelCount) throw new Error('Vortex editable source is invalid.');
    const mediaIds = new Set<string>();
    let totalBytes = 0;
    for (const item of media) {
      if (!isId(item?.id) || mediaIds.has(item.id) || !isText(item.name, 200) || !isText(item.origin, 200)
        || !['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'].includes(item.mimeType)
        || !isBase64(item.data, MAX_IMAGE_BYTES)) throw new Error('Vortex source image is invalid.');
      mediaIds.add(item.id);
      totalBytes += BufferByteLength(item.data);
    }
    if (totalBytes > MAX_SOURCE_BYTES) throw new Error('Vortex source images exceed 20 MB.');
    if (!panels.every((panel: any) => (panel?.mediaId === null || isId(panel?.mediaId) && mediaIds.has(panel.mediaId))
      && isNumber(panel.zoom, 1, 3) && isNumber(panel.fx, 0, 100) && isNumber(panel.fy, 0, 100))) {
      throw new Error('Vortex source panels are invalid.');
    }
    const boxIds = new Set<string>();
    for (const box of boxes) {
      if (!isId(box?.id) || boxIds.has(box.id) || !Number.isInteger(box.panel) || box.panel < 0 || box.panel >= page.panelCount
        || !['speech', 'narration'].includes(box.type) || !isText(box.text, 500)
        || !isNumber(box.x, 0, 100) || !isNumber(box.y, 0, 90) || !isNumber(box.w, 18, 90)
        || box.x + box.w > 100 || !isNumber(box.size, 1.4, 4)
        || !['paper', 'cream', 'ink'].includes(box.style) || !['left', 'right', 'none'].includes(box.tail)) {
        throw new Error('Vortex source lettering is invalid.');
      }
      boxIds.add(box.id);
    }
  }
  return transfer as VortexPageTransfer;
}

function BufferByteLength(base64: string): number {
  return Math.floor(base64.length * 3 / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
}
