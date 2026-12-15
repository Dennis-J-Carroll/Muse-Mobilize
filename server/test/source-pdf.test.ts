import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Worker } from 'node:worker_threads';
import { importSource, readSourceText } from '../src/sources.js';

/**
 * PDF and DOCX decompression: Flate streams are zlib-wrapped (RFC 1950), some
 * writers emit raw DEFLATE, and a decompression bomb must be skipped, not expanded.
 */

async function projectFixture(t: TestContext) {
  const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-source-pdf-'));
  t.after(() => fs.rm(projectDir, { recursive: true, force: true }));
  return projectDir;
}

const show = (text: string) => `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;

function buildPdf(pages: string[], o: { compress?: boolean; raw?: boolean; filterFirst?: boolean; bodies?: Buffer[]; data?: Buffer } = {}): Buffer {
  const parts: Buffer[] = [Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Count ${pages.length} >> endobj\n`, 'latin1')];
  pages.forEach((text, i) => {
    const pageId = 3 + i * 2; const streamId = pageId + 1;
    parts.push(Buffer.from(`${pageId} 0 obj << /Type /Page /Parent 2 0 R /Contents ${streamId} 0 R >> endobj\n`, 'latin1'));
    const body = o.bodies?.[i] ?? Buffer.from(show(text), 'latin1');
    const encoded = o.compress ? (o.raw ? zlib.deflateRawSync(body) : zlib.deflateSync(body)) : body;
    const data = i === 0 && o.data ? o.data : encoded;
    const dict = !o.compress ? `<< /Length ${data.length} >>` : o.filterFirst ? `<< /Filter /FlateDecode /Length ${data.length} /DecodeParms << /Predictor 1 >> >>` : `<< /Length ${data.length} /Filter /FlateDecode >>`;
    parts.push(Buffer.from(`${streamId} 0 obj ${dict}\nstream\n`, 'latin1'), data, Buffer.from('\nendstream\nendobj\n', 'latin1'));
  });
  parts.push(Buffer.from('trailer << /Root 1 0 R >>\n%%EOF\n', 'latin1'));
  return Buffer.concat(parts);
}

/** One-file ZIP whose member is DEFLATE-compressed (method 8) in both headers. */
function deflatedZip(name: string, content: Buffer): Buffer {
  const data = zlib.deflateRawSync(content);
  const crc = zlib.crc32(content);
  const nameBuf = Buffer.from(name, 'utf8');
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(20, 4); head.writeUInt16LE(8, 8);
  head.writeUInt32LE(crc, 14); head.writeUInt32LE(data.length, 18); head.writeUInt32LE(content.length, 22);
  head.writeUInt16LE(nameBuf.length, 26);
  const cen = Buffer.alloc(46);
  cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(8, 10);
  cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(data.length, 20); cen.writeUInt32LE(content.length, 24);
  cen.writeUInt16LE(nameBuf.length, 28); cen.writeUInt32LE(0, 42);
  const centralBuf = Buffer.concat([cen, nameBuf]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
  end.writeUInt32LE(centralBuf.length, 12); end.writeUInt32LE(head.length + nameBuf.length + data.length, 16);
  return Buffer.concat([head, nameBuf, data, centralBuf, end]);
}

const b64 = (buf: Buffer) => buf.toString('base64');

test('a Flate-compressed PDF imports its text', async (t) => {
  const dir = await projectFixture(t);
  const pdf = buildPdf(['The lantern gate creaks open.'], { compress: true });
  const { source } = await importSource(dir, { name: 'lantern.pdf', data: b64(pdf) });
  assert.notEqual(source.extractionStatus, 'failed');
  assert.ok((await readSourceText(dir, source.id)).includes('The lantern gate creaks open.'));
});

test('every page of an uncompressed multi-page PDF is read, in order', async (t) => {
  const dir = await projectFixture(t);
  const pdf = buildPdf(['First page alpha', 'Second page beta', 'Third page gamma']);
  const { source } = await importSource(dir, { name: 'pages.pdf', data: b64(pdf) });
  assert.notEqual(source.extractionStatus, 'failed');
  const text = await readSourceText(dir, source.id);
  const at = ['First page alpha', 'Second page beta', 'Third page gamma'].map((s) => text.indexOf(s));
  assert.ok(at.every((i) => i >= 0), `missing a page: ${text}`);
  assert.ok(at[0] < at[1] && at[1] < at[2]);
});

test('every page of a compressed multi-page PDF is read, in order', async (t) => {
  const dir = await projectFixture(t);
  const pdf = buildPdf(['First page alpha', 'Second page beta', 'Third page gamma'], { compress: true });
  const { source } = await importSource(dir, { name: 'pages.pdf', data: b64(pdf) });
  assert.notEqual(source.extractionStatus, 'failed');
  const text = await readSourceText(dir, source.id);
  const at = ['First page alpha', 'Second page beta', 'Third page gamma'].map((s) => text.indexOf(s));
  assert.ok(at.every((i) => i >= 0), `missing a page: ${text}`);
  assert.ok(at[0] < at[1] && at[1] < at[2]);
});

test('a filter listed before the length is still decoded', async (t) => {
  const dir = await projectFixture(t);
  const pdf = buildPdf(['Filter comes first in this dictionary.'], { compress: true, filterFirst: true });
  const { source } = await importSource(dir, { name: 'filter-first.pdf', data: b64(pdf) });
  assert.notEqual(source.extractionStatus, 'failed');
  assert.ok((await readSourceText(dir, source.id)).includes('Filter comes first in this dictionary.'));
});

test('raw DEFLATE streams are read too', async (t) => {
  const dir = await projectFixture(t);
  const pdf = buildPdf(['Raw deflate text survives.'], { compress: true, raw: true });
  const { source } = await importSource(dir, { name: 'raw.pdf', data: b64(pdf) });
  assert.notEqual(source.extractionStatus, 'failed');
  assert.ok((await readSourceText(dir, source.id)).includes('Raw deflate text survives.'));
});

test('compressed pages after the first are not swallowed by the previous endstream', async (t) => {
  // Raw DEFLATE isolates the scanner bug from the zlib-header bug: the old scan matched the
  // "stream" inside "endstream" and kept only page one of four.
  const dir = await projectFixture(t);
  const pages = ['Alpha page one', 'Beta page two', 'Gamma page three', 'Delta page four'];
  const { source } = await importSource(dir, { name: 'four.pdf', data: b64(buildPdf(pages, { compress: true, raw: true })) });
  const text = await readSourceText(dir, source.id);
  let at = -1;
  for (const page of pages) { const next = text.indexOf(page); assert.ok(next > at, `${page} missing or out of order`); at = next; }
});

test('a truncated compressed stream keeps what it holds', async (t) => {
  const dir = await projectFixture(t);
  const body = Buffer.from('BT /F1 12 Tf 72 720 Td ' + Array.from({ length: 300 }, (_, i) => `(Line number ${i}) Tj T*`).join(' ') + ' ET', 'latin1');
  const whole = zlib.deflateSync(body);
  const truncated = whole.subarray(0, Math.floor(whole.length * 0.6));
  const pdf = buildPdf(['unused'], { compress: true, data: truncated });
  const { source } = await importSource(dir, { name: 'truncated.pdf', data: b64(pdf) });
  const text = await readSourceText(dir, source.id);
  assert.ok(text.includes('Line number 0'), 'early lines should survive truncation');
  assert.ok(!text.includes('Line number 299'));
});

test('a decompression bomb is skipped, not expanded', async (t) => {
  const dir = await projectFixture(t);
  const pdf = buildPdf(['Safe page text', ''], {
    compress: true,
    bodies: [Buffer.from(show('Safe page text'), 'latin1'), Buffer.alloc(80 * 1024 * 1024, 0x20)],
  });
  const { source } = await importSource(dir, { name: 'bomb.pdf', data: b64(pdf) });
  assert.ok((await readSourceText(dir, source.id)).includes('Safe page text'));
});

test('a stream with an unclosed "[" and many backslashes imports in linear time', async (t) => {
  // Real case: a Google Docs PDF whose inflated font program holds "[" followed by runs of
  // backslashes and no "] TJ". When the TJ pattern let a backslash match two ways, each
  // backslash pair doubled the work, and the synchronous import froze the server.
  // The import runs in a worker so a regression fails the test instead of hanging the run.
  const dir = await projectFixture(t);
  const hostile = Buffer.from('BT [' + '\\'.repeat(80) + ' ET', 'latin1');
  const pdf = buildPdf(['Readable page after the hostile one.', ''], {
    compress: true,
    bodies: [Buffer.from(show('Readable page after the hostile one.'), 'latin1'), hostile],
  });
  const file = path.join(dir, 'hostile.pdf');
  await fs.writeFile(file, pdf);
  const sourcesUrl = new URL('../src/sources.ts', import.meta.url).href;
  const worker = new Worker(
    `const { workerData, parentPort } = require('node:worker_threads');
     const fs = require('node:fs');
     const { tsImport } = require('tsx/esm/api');
     tsImport(workerData.sourcesUrl, __filename).then(async ({ importSource, readSourceText }) => {
       const data = fs.readFileSync(workerData.file).toString('base64');
       const { source } = await importSource(workerData.dir, { name: 'hostile.pdf', data });
       parentPort.postMessage(await readSourceText(workerData.dir, source.id));
     });`,
    { eval: true, workerData: { sourcesUrl, file, dir } },
  );
  const text = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => { void worker.terminate(); reject(new Error('PDF import did not finish within 10 s')); }, 10_000);
    worker.once('message', (m) => { clearTimeout(timer); void worker.terminate(); resolve(String(m)); });
    worker.once('error', (err) => { clearTimeout(timer); reject(err); });
  });
  assert.ok(text.includes('Readable page after the hostile one.'));
});

test('a deflate-compressed DOCX imports', async (t) => {
  const dir = await projectFixture(t);
  const xml = `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
    `<w:p><w:r><w:t>Compressed archive paragraph one.</w:t></w:r></w:p>` +
    `<w:p><w:r><w:t>Compressed archive paragraph two.</w:t></w:r></w:p>` +
    `</w:body></w:document>`;
  const docx = deflatedZip('word/document.xml', Buffer.from(xml, 'utf8'));
  const { source } = await importSource(dir, { name: 'compressed.docx', data: b64(docx) });
  assert.equal(source.extractionStatus, 'ready');
  const text = await readSourceText(dir, source.id);
  assert.ok(text.includes('Compressed archive paragraph one.'));
  assert.ok(text.includes('Compressed archive paragraph two.'));
});
