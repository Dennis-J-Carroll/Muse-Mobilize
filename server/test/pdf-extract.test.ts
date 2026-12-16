import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Worker } from 'node:worker_threads';
import { extractPdf } from '../src/pdf-extract.js';

interface Obj { n: number; dict: string; stream?: Buffer; flate?: boolean }

/** Assemble a PDF from hand-written objects. `dict` is the inner text of the dictionary. */
function build(objs: Obj[]): Buffer {
  const parts: Buffer[] = [Buffer.from('%PDF-1.5\n', 'latin1')];
  for (const o of objs) {
    if (!o.stream) { parts.push(Buffer.from(`${o.n} 0 obj << ${o.dict} >> endobj\n`, 'latin1')); continue; }
    const data = o.flate ? zlib.deflateSync(o.stream) : o.stream;
    const filter = o.flate ? '/Filter /FlateDecode ' : '';
    parts.push(Buffer.from(`${o.n} 0 obj << ${o.dict} ${filter}/Length ${data.length} >>\nstream\n`, 'latin1'), data, Buffer.from('\nendstream\nendobj\n', 'latin1'));
  }
  parts.push(Buffer.from('trailer << /Root 1 0 R >>\n%%EOF\n', 'latin1'));
  return Buffer.concat(parts);
}

const cmapText = (space: string, body: string) =>
  `/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n1 begincodespacerange\n${space}\nendcodespacerange\n${body}\nendcmap end end`;

const catalog: Obj[] = [
  { n: 1, dict: '/Type /Catalog /Pages 2 0 R' },
  { n: 2, dict: '/Type /Pages /Count 1' },
];

/** One page; fonts are F1, F2… with optional CMaps (undefined = no ToUnicode). */
function fontPdf(cmaps: (string | undefined)[], content: string, flate = false): Buffer {
  const objs: Obj[] = [...catalog];
  const fontEntries: string[] = [];
  cmaps.forEach((cmap, k) => {
    const fontId = 10 + k * 2;
    fontEntries.push(`/F${k + 1} ${fontId} 0 R`);
    objs.push({ n: fontId, dict: `/Type /Font /Subtype /Type0 /BaseFont /X${cmap ? ` /ToUnicode ${fontId + 1} 0 R` : ''}` });
    if (cmap) objs.push({ n: fontId + 1, dict: '', stream: Buffer.from(cmap, 'latin1'), flate });
  });
  objs.push({ n: 3, dict: `/Type /Page /Parent 2 0 R /Resources << /Font << ${fontEntries.join(' ')} >> >> /Contents 4 0 R` });
  objs.push({ n: 4, dict: '', stream: Buffer.from(content, 'latin1'), flate });
  return build(objs);
}

test('a. bfchar maps a hex code', () => {
  const cmap = cmapText('<0000> <FFFF>', '1 beginbfchar\n<0037> <0054>\nendbfchar');
  const doc = extractPdf(fontPdf([cmap], 'BT /F1 12 Tf <0037> Tj ET'));
  assert.ok(doc.text.includes('T'), doc.text);
});

test('b. bfrange increments the last unit', () => {
  const cmap = cmapText('<0000> <FFFF>', '1 beginbfrange\n<0020> <0022> <0041>\nendbfrange');
  const doc = extractPdf(fontPdf([cmap], 'BT /F1 12 Tf <002000210022> Tj ET', true));
  assert.ok(doc.text.includes('ABC'), doc.text);
});

test('c. bfrange array and a wide TJ gap inserts a space', () => {
  const cmap = cmapText('<0000> <FFFF>', '1 beginbfrange\n<0010> <0011> [<0061> <0062>]\nendbfrange');
  const doc = extractPdf(fontPdf([cmap], 'BT /F1 12 Tf [<0010> -300 <0011>] TJ ET'));
  assert.ok(doc.text.includes('a b'), doc.text);
});

test('d. surrogate pairs decode', () => {
  const cmap = cmapText('<0000> <FFFF>', '1 beginbfchar\n<0001> <D83DDE00>\nendbfchar');
  const doc = extractPdf(fontPdf([cmap], 'BT /F1 12 Tf <0001> Tj ET'));
  assert.ok(doc.text.includes('😀'), doc.text);
});

test('e. each font decodes with its own CMap, in order', () => {
  const one = cmapText('<0000> <FFFF>', '1 beginbfchar\n<0001> <0058>\nendbfchar');
  const two = cmapText('<0000> <FFFF>', '1 beginbfchar\n<0001> <0059>\nendbfchar');
  const doc = extractPdf(fontPdf([one, two], 'BT /F1 12 Tf <0001> Tj /F2 12 Tf <0001> Tj ET'));
  assert.ok(doc.text.includes('XY'), doc.text);
});

test('f. page, resources and font living in an object stream', () => {
  const cmap = cmapText('<00> <FF>', '1 beginbfchar\n<41> <0051>\nendbfchar');
  const members = [
    '<< /Type /Page /Parent 2 0 R /Resources 5 0 R /Contents 6 0 R >>',
    '<< /Font << /F1 7 0 R >> >>',
    '<< /Type /Font /Subtype /TrueType /ToUnicode 8 0 R >>',
  ];
  const nums = [3, 5, 7];
  let off = 0;
  const header = members.map((m, i) => { const s = `${nums[i]} ${off} `; off += m.length + 1; return s; }).join('');
  const body = Buffer.from(header + members.join('\n'), 'latin1');
  const pdf = build([
    ...catalog,
    { n: 6, dict: '', stream: Buffer.from('BT /F1 12 Tf <41> Tj ET', 'latin1') },
    { n: 8, dict: '', stream: Buffer.from(cmap, 'latin1') },
    { n: 9, dict: `/Type /ObjStm /N 3 /First ${header.length}`, stream: body, flate: true },
  ]);
  const doc = extractPdf(pdf);
  assert.ok(doc.text.includes('Q'), doc.text);
  assert.deepEqual(doc.locations, [{ paragraph: 1, page: 1 }]);
});

test('g. font-program streams are never read as text; fallback also skips them', () => {
  const fake = { n: 20, dict: '/Length1 20', stream: Buffer.from('BT (fake) Tj ET', 'latin1') };
  const withPage = build([
    ...catalog, fake,
    { n: 3, dict: '/Type /Page /Parent 2 0 R /Contents 4 0 R' },
    { n: 4, dict: '', stream: Buffer.from('BT (real page text) Tj ET', 'latin1') },
  ]);
  const a = extractPdf(withPage);
  assert.ok(a.text.includes('real page text'));
  assert.ok(!a.text.includes('fake'));
  const noPage = build([
    fake,
    { n: 21, dict: '/Subtype /Image', stream: Buffer.from('BT (picture) Tj ET', 'latin1') },
    { n: 22, dict: '', stream: Buffer.from('BT (loose stream) Tj ET', 'latin1') },
  ]);
  const b = extractPdf(noPage);
  assert.ok(b.text.includes('loose stream'));
  assert.ok(!b.text.includes('fake') && !b.text.includes('picture'), b.text);
});

test('h. hostile content stream finishes in linear time', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-pdf-extract-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const pdf = build([
    { n: 1, dict: '/Type /Catalog /Pages 2 0 R' },
    { n: 2, dict: '/Type /Pages /Count 2' },
    { n: 3, dict: '/Type /Page /Parent 2 0 R /Contents 4 0 R' },
    { n: 4, dict: '', stream: Buffer.from('BT [' + '\\'.repeat(80) + ' ET', 'latin1'), flate: true },
    { n: 5, dict: '/Type /Page /Parent 2 0 R /Contents 6 0 R' },
    { n: 6, dict: '', stream: Buffer.from('BT (Readable page after the hostile one.) Tj ET', 'latin1'), flate: true },
  ]);
  const file = path.join(dir, 'hostile.pdf');
  await fs.writeFile(file, pdf);
  const url = new URL('../src/pdf-extract.ts', import.meta.url).href;
  const worker = new Worker(
    `const { workerData, parentPort } = require('node:worker_threads');
     const fs = require('node:fs');
     const { tsImport } = require('tsx/esm/api');
     tsImport(workerData.url, __filename).then(({ extractPdf }) => {
       parentPort.postMessage(extractPdf(fs.readFileSync(workerData.file)).text);
     });`,
    { eval: true, workerData: { url, file } },
  );
  const text = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => { void worker.terminate(); reject(new Error('extraction did not finish within 10 s')); }, 10_000);
    worker.once('message', (m) => { clearTimeout(timer); void worker.terminate(); resolve(String(m)); });
    worker.once('error', (err) => { clearTimeout(timer); reject(err); });
  });
  assert.ok(text.includes('Readable page after the hostile one.'));
});

test('i. a font without ToUnicode never emits glyph ids', () => {
  const doc = extractPdf(fontPdf([undefined], 'BT /F1 12 Tf <0037> Tj ET'));
  assert.equal(doc.status, 'failed');
  assert.ok(!/\d/.test(doc.text));
});

test('j. a literal-string PDF with no fonts still extracts', () => {
  const pdf = build([
    ...catalog,
    { n: 3, dict: '/Type /Page /Parent 2 0 R /Contents 4 0 R' },
    { n: 4, dict: '', stream: Buffer.from('BT /F1 12 Tf 72 720 Td (Plain literal text.) Tj ET', 'latin1'), flate: true },
  ]);
  const doc = extractPdf(pdf);
  assert.ok(doc.text.includes('Plain literal text.'), doc.text);
});
