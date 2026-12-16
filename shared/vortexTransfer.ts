export interface VortexPageTransfer {
  format: 'vortex-muse-page';
  version: 1;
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
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const layouts = new Set(['one', 'two', 'three', 'four', 'six']);
const panelCounts: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, six: 6 };
const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max;

export function parseVortexPageTransfer(value: unknown): VortexPageTransfer {
  if (!value || typeof value !== 'object') throw new Error('Vortex page package is invalid.');
  const transfer = value as Record<string, any>;
  if (transfer.format !== 'vortex-muse-page' || transfer.version !== 1) {
    throw new Error('This is not a supported Vortex page package.');
  }
  const page = transfer.page;
  const image = transfer.image;
  if (!page || !image || !isText(transfer.exportedAt, 40) || !Number.isFinite(Date.parse(transfer.exportedAt))
    || !isText(page.id, 100) || !/^[a-z0-9-]+$/i.test(page.id) || !isText(page.title, 120) || !page.title.trim()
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
  if (!['image/png', 'image/webp'].includes(image.mimeType) || typeof image.data !== 'string'
    || image.data.length % 4 !== 0 || !/^[a-z0-9+/]+={0,2}$/i.test(image.data)
    || BufferByteLength(image.data) > MAX_IMAGE_BYTES) {
    throw new Error('Vortex page image must be a PNG or WebP no larger than 5 MB.');
  }
  return transfer as VortexPageTransfer;
}

function BufferByteLength(base64: string): number {
  return Math.floor(base64.length * 3 / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
}
