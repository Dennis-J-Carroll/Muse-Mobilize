import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { safeJoin, ensureDir, exists } from './paths.js';
import { ValidationError } from './errors.js';
import type {
  StorySource, SourceChunk, SourceSearchHit, SourceCitation, SourceLocation,
  SourceClassification, SourceAuthority,
} from './types.js';

/**
 * Sources (handoff Phase B–C): imported story material kept as evidence.
 *
 * A Source is NOT Canon. Nothing here promotes source claims into the canon
 * store; agents may only retrieve passages through the scoped context engine.
 *
 * Storage layout (all inside the project, all portable):
 *   sources/index.json      — source records (metadata only)
 *   sources/originals/<id>  — exact uploaded bytes (the authoritative artifact)
 *   sources/extracted/<id>.txt — reproducible plain-text extraction
 *   sources/search/<id>.json   — regenerable chunk index
 *
 * The lexical search index is derived data: it can be rebuilt from extracted
 * text, which itself can be regenerated from the original where possible.
 */

export const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
export const MAX_SOURCES = 500;

const CLASSIFICATIONS: SourceClassification[] = ['manuscript', 'notes', 'research', 'reference', 'archive', 'other'];
const AUTHORITIES: SourceAuthority[] = ['unknown', 'historical', 'working', 'authoritative'];

const EXTENSION_TYPES: Record<string, StorySource['sourceType']> = {
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.txt': 'text',
  '.docx': 'docx',
  '.pdf': 'pdf',
};

interface SourcesIndex {
  version: 1;
  sources: StorySource[];
}

/* ------------------------------------------------------------------- paths */

export function sourcesDir(projectDir: string): string {
  return safeJoin(projectDir, 'sources');
}

function originalPath(projectDir: string, sourceId: string): string {
  return safeJoin(projectDir, path.join('sources', 'originals', sourceId));
}

function extractedPath(projectDir: string, sourceId: string): string {
  return safeJoin(projectDir, path.join('sources', 'extracted', `${sourceId}.txt`));
}

function searchIndexPath(projectDir: string, sourceId: string): string {
  return safeJoin(projectDir, path.join('sources', 'search', `${sourceId}.json`));
}

function indexPath(projectDir: string): string {
  return safeJoin(projectDir, path.join('sources', 'index.json'));
}

/* ------------------------------------------------------------------ hashing */

export function hashBytes(bytes: Buffer | string): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/* ------------------------------------------------------------------ reading */

const sourceLocks = new Map<string, Promise<void>>();

/** Serializes read-modify-write of sources.json per project, whoever the caller is (HTTP, agents, rebuilds). */
export async function withSourceLock<T>(projectDir: string, fn: () => Promise<T>): Promise<T> {
  const key = path.resolve(projectDir);
  const prev = sourceLocks.get(key) ?? Promise.resolve();
  const run = prev.then(fn);
  const tail = run.then(() => undefined, () => undefined);
  sourceLocks.set(key, tail);
  void tail.then(() => { if (sourceLocks.get(key) === tail) sourceLocks.delete(key); });
  return run;
}

async function readIndex(projectDir: string): Promise<SourcesIndex> {
  const file = indexPath(projectDir);
  if (!(await exists(file))) return { version: 1, sources: [] };
  try {
    const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as SourcesIndex;
    if (parsed?.version !== 1 || !Array.isArray(parsed.sources)) return { version: 1, sources: [] };
    return { version: 1, sources: parsed.sources.filter((s) => s && typeof s.id === 'string') };
  } catch {
    // A damaged index must not take the project down; treated as empty.
    return { version: 1, sources: [] };
  }
}

async function writeIndex(projectDir: string, index: SourcesIndex): Promise<void> {
  await ensureDir(sourcesDir(projectDir));
  await fs.writeFile(indexPath(projectDir), JSON.stringify(index, null, 2), 'utf8');
}

export async function readSources(projectDir: string): Promise<StorySource[]> {
  return (await readIndex(projectDir)).sources.sort((a, b) => a.importedAt.localeCompare(b.importedAt));
}

export async function readSource(projectDir: string, sourceId: string): Promise<StorySource> {
  const found = (await readIndex(projectDir)).sources.find((s) => s.id === sourceId);
  if (!found) throw new ValidationError(`No such source: ${sourceId}`, 'not_found');
  return found;
}

/** The extracted plain text behind a source (never the original binary). */
export async function readSourceText(projectDir: string, sourceId: string): Promise<string> {
  await readSource(projectDir, sourceId);
  return fs.readFile(extractedPath(projectDir, sourceId), 'utf8');
}

/** The original uploaded bytes, for download/provenance inspection. */
export async function readSourceOriginal(projectDir: string, sourceId: string): Promise<Buffer> {
  const source = await readSource(projectDir, sourceId);
  const bytes = await fs.readFile(originalPath(projectDir, sourceId));
  if (hashBytes(bytes) !== source.sourceHash) {
    throw new Error('Source original does not match its recorded hash.');
  }
  return bytes;
}

/* ------------------------------------------------------------- extraction */

function stripMarkdown(text: string): string {
  return text
    .replace(/^---\n[\s\S]*?\n---\n/, '') // frontmatter
    .replace(/```[\s\S]*?```/g, (m) => m.replace(/```\w*\n?/g, ''))
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*> \??/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '• ')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/(\*\*\*|\*\*|__|\*|_)(?=\S)(.+?)(?<=\S)\1/g, '$2')
    .replace(/^\s*([-*_]\s*){3,}\s*$/gm, '* * *')
    .replace(/\n{3,}/g, '\n\n');
}

interface ExtractedDoc {
  text: string;
  status: StorySource['extractionStatus'];
  warning?: string;
  locations: { paragraph: number; page?: number; heading?: string }[];
}

function extractMarkdown(bytes: Buffer): ExtractedDoc {
  const raw = bytes.toString('utf8');
  const text = stripMarkdown(raw);
  // Locations must describe the STRIPPED text the chunker actually sees, so
  // derive them from its paragraph structure. stripMarkdown preserves the
  // paragraph order of the raw Markdown (minus frontmatter), and a heading
  // is always its own paragraph — so paragraph k in maps to paragraph k out.
  const paragraphs = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const rawBlocks = raw.replace(/^---\n[\s\S]*?\n---\n/, '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const locations: ExtractedDoc['locations'] = [];
  let heading: string | undefined;
  paragraphs.forEach((paragraph, index) => {
    const rawBlock = rawBlocks[index];
    const h = rawBlock ? /^#{1,6}\s+(.*)$/.exec(rawBlock) : null;
    if (h) heading = h[1].trim();
    locations.push({ paragraph: index + 1, heading });
  });
  return { text, status: 'ready', locations };
}

function extractText(bytes: Buffer): ExtractedDoc {
  const raw = bytes.toString('utf8');
  const locations: ExtractedDoc['locations'] = [];
  let paragraph = 0;
  for (const line of raw.split('\n')) {
    if (line.trim()) paragraph += 1;
    locations.push({ paragraph });
  }
  return { text: raw, status: 'ready', locations };
}

/**
 * DOCX is a ZIP of XML parts. Extract word/document.xml with a tiny, trusted
 * inflate (RFC 1951 raw DEFLATE) and pull paragraph text from the XML —
 * enough for prose retrieval, not pixel-perfect Word reconstruction.
 */
function inflateRaw(data: Buffer): Buffer {
  const out: number[] = [];
  let bitPos = 0;
  const readBits = (count: number): number => {
    let value = 0;
    for (let i = 0; i < count; i++) {
      const byte = data[bitPos >> 3] ?? 0;
      value |= ((byte >> (bitPos & 7)) & 1) << i;
      bitPos += 1;
    }
    return value;
  };
  const LENS = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DISTS = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

  interface Huff { counts: number[]; symbols: number[] }
  const table = (lengths: number[]): Huff => {
    const counts = new Array(16).fill(0);
    for (const l of lengths) counts[l] += 1;
    counts[0] = 0;
    const offsets = new Array(16).fill(0);
    for (let i = 1; i < 16; i++) offsets[i] = offsets[i - 1] + counts[i - 1];
    const symbols = new Array(lengths.filter((l) => l !== 0).length);
    for (let sym = 0; sym < lengths.length; sym++) if (lengths[sym]) symbols[offsets[lengths[sym]]++] = sym;
    return { counts, symbols };
  };
  const decode = (t: Huff): number => {
    let code = 0; let first = 0; let index = 0;
    for (let len = 1; len < 16; len++) {
      code |= readBits(1);
      const count = t.counts[len];
      if (code - first < count) return t.symbols[index + (code - first)];
      index += count; first += count; first <<= 1; code <<= 1;
    }
    throw new Error('Invalid compressed data in DOCX archive.');
  };

  for (;;) {
    const final = readBits(1);
    const type = readBits(2);
    if (type === 0) {
      bitPos = (bitPos + 7) & ~7;
      const len = data[bitPos >> 3] | (data[(bitPos >> 3) + 1] << 8);
      bitPos += 32;
      for (let i = 0; i < len; i++) out.push(data[bitPos >> 3]);
      bitPos += len * 8;
    } else {
      let litLens: number[]; let distLens: number[];
      if (type === 1) {
        litLens = new Array(288).fill(8); litLens.fill(9, 144, 256); litLens.fill(7, 256, 280); litLens.fill(8, 280, 288);
        distLens = new Array(30).fill(5);
      } else if (type === 2) {
        const nlit = readBits(5) + 257;
        const ndist = readBits(5) + 1;
        const ncode = readBits(4) + 4;
        const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
        const codeLens = new Array(19).fill(0);
        for (let i = 0; i < ncode; i++) codeLens[order[i]] = readBits(3);
        const codeTable = table(codeLens);
        const lens: number[] = [];
        while (lens.length < nlit + ndist) {
          const sym = decode(codeTable);
          if (sym < 16) lens.push(sym);
          else if (sym === 16) { const prev = lens[lens.length - 1]; const n = 3 + readBits(2); for (let i = 0; i < n; i++) lens.push(prev); }
          else if (sym === 17) { const n = 3 + readBits(3); for (let i = 0; i < n; i++) lens.push(0); }
          else { const n = 11 + readBits(7); for (let i = 0; i < n; i++) lens.push(0); }
        }
        litLens = lens.slice(0, nlit);
        distLens = lens.slice(nlit, nlit + ndist);
      } else throw new Error('Invalid DOCX compression block.');
      const litTable = table(litLens);
      const distTable = table(distLens);
      for (;;) {
        const sym = decode(litTable);
        if (sym < 256) out.push(sym);
        else if (sym === 256) break;
        else {
          const li = sym - 257;
          const length = LENS[li] + readBits(LEXT[li]);
          const dsym = decode(distTable);
          const dist = DISTS[dsym] + readBits(DEXT[dsym]);
          for (let i = 0; i < length; i++) out.push(out[out.length - dist]);
        }
      }
    }
    if (final) break;
    bitPos = (bitPos + 7) & ~7;
  }
  return Buffer.from(out);
}

/** List local-file entries of a ZIP central directory. */
function zipEntries(bytes: Buffer): { name: string; start: number; compressedSize: number; method: number }[] {
  // Find the End Of Central Directory record from the tail.
  const sig = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65_536); i--) {
    if (bytes[i] === sig[0] && bytes[i + 1] === sig[1] && bytes[i + 2] === sig[2] && bytes[i + 3] === sig[3]) { eocd = i; break; }
  }
  if (eocd === -1) throw new Error('This DOCX could not be read: not a valid DOCX (ZIP) file.');
  const count = bytes.readUInt16LE(eocd + 10);
  let offset = bytes.readUInt32LE(eocd + 16);
  const entries: { name: string; start: number; compressedSize: number; method: number }[] = [];
  const central = Buffer.from([0x50, 0x4b, 0x01, 0x02]);
  for (let i = 0; i < count; i++) {
    if (offset + 46 > bytes.length || bytes.readUInt32LE(offset) !== central.readUInt32LE(0)) break;
    const method = bytes.readUInt16LE(offset + 10);
    const compressedSize = bytes.readUInt32LE(offset + 20);
    const nameLen = bytes.readUInt16LE(offset + 28);
    const extraLen = bytes.readUInt16LE(offset + 30);
    const commentLen = bytes.readUInt16LE(offset + 32);
    const localOffset = bytes.readUInt32LE(offset + 42);
    const name = bytes.toString('utf8', offset + 46, offset + 46 + nameLen);
    // Local header: fixed 30 bytes + name + extra.
    const localNameLen = bytes.readUInt16LE(localOffset + 26);
    const localExtraLen = bytes.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + localNameLen + localExtraLen;
    entries.push({ name, start, compressedSize, method });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function xmlToText(xml: string): { text: string; locations: ExtractedDoc['locations'] } {
  // Paragraphs first, then runs; w:tab becomes a space, w:br a newline.
  const paragraphs = xml.split(/<\/w:p>/).slice(0, -1);
  const lines: string[] = [];
  const locations: ExtractedDoc['locations'] = [];
  let paragraph = 0;
  for (const p of paragraphs) {
    paragraph += 1;
    const headingMatch = /<w:pStyle[^>]*w:val="(?:Heading|heading|Title|Subtitle)(\d?)"?/.exec(p);
    const text = p
      .replace(/<w:tab\b[^>]*\/>/g, ' ')
      .replace(/<w:br\b[^>]*\/>/g, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
    const heading = headingMatch ? text.trim() : undefined;
    if (text.trim()) {
      lines.push(heading ? `## ${heading}` : text);
      locations.push({ paragraph, heading });
    }
  }
  return { text: lines.join('\n\n'), locations };
}

function extractDocx(bytes: Buffer): ExtractedDoc {
  const entries = zipEntries(bytes);
  const doc = entries.find((e) => e.name === 'word/document.xml');
  if (!doc) throw new Error('This DOCX could not be read: word/document.xml is missing.');
  const slice = bytes.subarray(doc.start, doc.start + doc.compressedSize);
  const xmlBytes = doc.method === 0 ? slice : inflateRaw(slice);
  const { text, locations } = xmlToText(xmlBytes.toString('utf8'));
  if (!text.trim()) {
    return { text: '', status: 'partial', warning: 'This DOCX opened, but no readable text was found in its document body.', locations };
  }
  return { text, status: 'ready', locations };
}

/**
 * PDF: extract text from uncompressed or Flate-compressed content streams.
 * Handles plain Tj/TJ operators; images and exotic encodings yield little
 * text and are reported honestly as `partial` (never silently OCR'd).
 */
function extractPdf(bytes: Buffer): ExtractedDoc {
  let pdf: string;
  try { pdf = bytes.toString('latin1'); } catch { throw new Error('This PDF could not be read.'); }
  if (!pdf.startsWith('%PDF')) throw new Error('This PDF could not be read: not a PDF file.');

  const chunks: { page?: number; text: string }[] = [];
  // Content streams, newest objects first is unnecessary; order by appearance.
  const streamRe = /stream\r?\n?/g;
  let match: RegExpExecArray | null;
  while ((match = streamRe.exec(pdf))) {
    const start = match.index + match[0].length;
    const end = pdf.indexOf('endstream', start);
    if (end === -1) break;
    const raw = bytes.subarray(Buffer.byteLength(pdf.slice(0, start), 'latin1'), Buffer.byteLength(pdf.slice(0, end), 'latin1'));
    streamRe.lastIndex = end;
    let content: string;
    if (pdf.slice(Math.max(0, match.index - 20), match.index).includes('FlateDecode')) {
      try { content = inflateRaw(raw).toString('latin1'); } catch { continue; }
    } else {
      content = raw.toString('latin1');
    }
    // Page number: count /Type /Page occurrences before this stream.
    const before = pdf.slice(0, match.index);
    const page = (before.match(/\/Type\s*\/Page[^s]/g) ?? []).length || undefined;
    chunks.push({ page, text: content });
  }

  const decodePdfString = (s: string): string => s
    .replace(/\\n/g, '\n').replace(/\\r/g, '\n').replace(/\\t/g, ' ')
    .replace(/\\([()\\])/g, '$1')
    .replace(/\\(\d{1,3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));

  const lines: string[] = [];
  const locations: ExtractedDoc['locations'] = [];
  let paragraph = 0;
  for (const chunk of chunks) {
    let pageText = '';
    const showRe = /\((?:\\.|[^\\()])*\)\s*Tj|\[((?:\\.|[^\]])*)\]\s*TJ/g;
    let m: RegExpExecArray | null;
    while ((m = showRe.exec(chunk.text))) {
      const piece = m[0].endsWith('Tj')
        ? decodePdfString(/^\((.*)\)\s*Tj$/.exec(m[0])?.[1] ?? '')
        : (m[1].match(/\((?:\\.|[^\\()])*\)/g) ?? []).map((s) => decodePdfString(s.slice(1, -1))).join('');
      pageText += piece;
      if (/(Tj|TJ)$/.test(m[0].trim())) pageText += '\n';
    }
    if (/\/Type\s*\/Page[^s]/.test(chunk.text) === false && pageText.trim() && chunks.length === 1) {
      // single-page docs without page objects in streams
    }
    if (pageText.trim()) {
      paragraph += 1;
      lines.push(pageText.replace(/[ \t]+\n/g, '\n').trim());
      locations.push({ paragraph, page: chunk.page });
    }
  }

  const text = lines.join('\n\n').trim();
  if (!text) {
    return {
      text: '', status: 'failed',
      warning: 'Text extraction was limited. This may be a scanned PDF, or its text may use an encoding this importer cannot read. No searchable text was extracted.',
      locations,
    };
  }
  if (text.length < Math.max(200, bytes.length / 200)) {
    return { text, status: 'partial', warning: 'Text extraction was limited. This may be a scanned PDF with little embedded text.', locations };
  }
  return { text, status: 'ready', locations };
}

function extractionFor(type: StorySource['sourceType']): ((bytes: Buffer) => ExtractedDoc) | null {
  switch (type) {
    case 'markdown': return extractMarkdown;
    case 'text': return extractText;
    case 'docx': return extractDocx;
    case 'pdf': return extractPdf;
    default: return null;
  }
}

/* ---------------------------------------------------------------- chunking */

const MAX_CHUNK_CHARS = 1400;
const MIN_CHUNK_CHARS = 120;

/** Deterministic structure-aware chunks: paragraphs grouped under MAX size. */
export function chunkSourceText(sourceId: string, text: string, locations: ExtractedDoc['locations'] = []): SourceChunk[] {
  const chunks: SourceChunk[] = [];
  const paragraphs = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  let ordinal = 0;
  let buffer: string[] = [];
  let bufferStart = 0;
  let lastHeading: string | undefined;
  let lastPage: number | undefined;

  const flush = () => {
    if (!buffer.length) return;
    const joined = buffer.join('\n\n');
    const location: SourceLocation = {};
    if (lastHeading) location.heading = lastHeading;
    if (lastPage !== undefined) location.page = lastPage;
    location.paragraph = bufferStart + 1;
    chunks.push({
      id: `${sourceId}-c${String(ordinal).padStart(4, '0')}`,
      sourceId,
      text: joined,
      ordinal,
      location,
      hash: hashBytes(joined),
    });
    ordinal += 1;
    buffer = [];
  };

  paragraphs.forEach((paragraph, index) => {
    const location = locations[index];
    const isHeading = Boolean(location?.heading) && lastHeading !== location.heading;
    if (isHeading) {
      // A new heading starts a new chunk so retrieval keeps section boundaries.
      flush();
      lastHeading = location.heading;
    }
    if (location?.page !== undefined && location.page !== lastPage) {
      flush();
      lastPage = location.page;
    }
    if (buffer.length && (buffer.join('\n\n').length + paragraph.length) > MAX_CHUNK_CHARS) flush();
    if (!buffer.length) bufferStart = index;
    buffer.push(paragraph);
  });
  flush();
  return chunks;
}

async function writeSearchIndex(projectDir: string, sourceId: string, chunks: SourceChunk[]): Promise<void> {
  await ensureDir(path.dirname(searchIndexPath(projectDir, sourceId)));
  await fs.writeFile(searchIndexPath(projectDir, sourceId), JSON.stringify({ version: 1, chunks }, null, 2), 'utf8');
}

/* -------------------------------------------------------------- import etc */

function extensionOf(name: string): string {
  return path.extname(name).toLowerCase();
}

export function sourceTypeForName(name: string): StorySource['sourceType'] | null {
  return EXTENSION_TYPES[extensionOf(name)] ?? null;
}

export interface ImportSourceInput {
  name: string;
  data: string; // base64
  classification?: SourceClassification;
  authority?: SourceAuthority;
}

/**
 * Import one file. Duplicate content hashes are detected and reused rather
 * than re-extracted; same name + different content stays a distinct source.
 */
export async function importSource(projectDir: string, input: ImportSourceInput): Promise<{ source: StorySource; duplicate: boolean }> {
  return withSourceLock(projectDir, () => importSourceLocked(projectDir, input));
}

async function importSourceLocked(projectDir: string, input: ImportSourceInput): Promise<{ source: StorySource; duplicate: boolean }> {
  const name = String(input.name ?? '').trim();
  const base = path.basename(name).replace(/[\\/\u0000-\u001f]/g, '_');
  if (!base || base === '.' || base === '..') throw new ValidationError('A readable file name is required.');
  const type = sourceTypeForName(base);
  if (!type) throw new ValidationError('Supported source types are .md, .txt, .docx, and .pdf.');
  const data = String(input.data ?? '').replace(/\s+/g, '');
  if (!data || !/^[a-z0-9+/]+={0,2}$/i.test(data)) throw new ValidationError('Valid base64 file data is required.');
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length) throw new ValidationError('The file is empty.');
  if (bytes.length > MAX_SOURCE_BYTES) throw new ValidationError('Source files must be 20 MB or smaller.', 'too_large');

  const hash = hashBytes(bytes);
  const existing = await readIndex(projectDir);
  if (existing.sources.length >= MAX_SOURCES) throw new ValidationError('This project has reached its Sources limit.', 'limit_reached');
  const duplicate = existing.sources.find((s) => s.sourceHash === hash);
  if (duplicate) return { source: duplicate, duplicate: true };

  const now = new Date().toISOString();
  const source: StorySource = {
    id: randomUUID(),
    title: base.replace(/\.[^.]+$/, ''),
    originalName: base,
    sourceType: type,
    classification: CLASSIFICATIONS.includes(input.classification as SourceClassification) ? input.classification as SourceClassification : 'other',
    authority: AUTHORITIES.includes(input.authority as SourceAuthority) ? input.authority as SourceAuthority : 'unknown',
    importedAt: now,
    updatedAt: now,
    sourceHash: hash,
    extractionStatus: 'pending',
    textLength: 0,
    chunkCount: 0,
  };

  const extract = extractionFor(type);
  let doc: ExtractedDoc;
  try {
    doc = extract ? extract(bytes) : { text: '', status: 'failed', warning: 'This file type has no extractor.', locations: [] };
  } catch (err: any) {
    // Parser failure must not corrupt the project: record, keep the original.
    doc = { text: '', status: 'failed', warning: `This file could not be read: ${String(err?.message ?? err)}`, locations: [] };
  }

  source.extractionStatus = doc.status;
  if (doc.warning) source.extractionWarning = doc.warning;
  source.textLength = doc.text.length;
  const chunks = doc.text ? chunkSourceText(source.id, doc.text, doc.locations) : [];
  source.chunkCount = chunks.length;

  await ensureDir(sourcesDir(projectDir));
  await ensureDir(path.dirname(originalPath(projectDir, source.id)));
  await ensureDir(path.dirname(extractedPath(projectDir, source.id)));
  await fs.writeFile(originalPath(projectDir, source.id), bytes);
  await fs.writeFile(extractedPath(projectDir, source.id), doc.text, 'utf8');
  if (chunks.length) await writeSearchIndex(projectDir, source.id, chunks);

  existing.sources.push(source);
  await writeIndex(projectDir, existing);
  return { source, duplicate: false };
}

export interface SourceMetadataPatch {
  title?: string;
  classification?: SourceClassification;
  authority?: SourceAuthority;
}

/** Metadata edits never touch the original file bytes or the extraction. */
export async function updateSourceMetadata(projectDir: string, sourceId: string, patch: SourceMetadataPatch): Promise<StorySource> {
  return withSourceLock(projectDir, () => updateSourceMetadataLocked(projectDir, sourceId, patch));
}

async function updateSourceMetadataLocked(projectDir: string, sourceId: string, patch: SourceMetadataPatch): Promise<StorySource> {
  const index = await readIndex(projectDir);
  const source = index.sources.find((s) => s.id === sourceId);
  if (!source) throw new ValidationError(`No such source: ${sourceId}`, 'not_found');
  if (patch.title !== undefined) {
    const title = String(patch.title).trim().slice(0, 300);
    if (!title) throw new ValidationError('Title cannot be empty.');
    source.title = title;
  }
  if (patch.classification !== undefined) {
    if (!CLASSIFICATIONS.includes(patch.classification)) throw new ValidationError('Unknown classification.');
    source.classification = patch.classification;
  }
  if (patch.authority !== undefined) {
    if (!AUTHORITIES.includes(patch.authority)) throw new ValidationError('Unknown authority.');
    source.authority = patch.authority;
  }
  source.updatedAt = new Date().toISOString();
  await writeIndex(projectDir, index);
  return source;
}

/** Remove a source and its managed index data. Originals go with it. */
export async function deleteSource(projectDir: string, sourceId: string): Promise<StorySource> {
  return withSourceLock(projectDir, () => deleteSourceLocked(projectDir, sourceId));
}

async function deleteSourceLocked(projectDir: string, sourceId: string): Promise<StorySource> {
  const index = await readIndex(projectDir);
  const found = index.sources.find((s) => s.id === sourceId);
  if (!found) throw new ValidationError(`No such source: ${sourceId}`, 'not_found');
  index.sources = index.sources.filter((s) => s.id !== sourceId);
  await writeIndex(projectDir, index);
  await fs.rm(originalPath(projectDir, sourceId), { force: true });
  await fs.rm(extractedPath(projectDir, sourceId), { force: true });
  await fs.rm(searchIndexPath(projectDir, sourceId), { force: true });
  forgetPreparedSources(projectDir, sourceId);
  return found;
}

/* ------------------------------------------------------------------ search */

/**
 * Function words drown out names in natural-language questions ("Did I ever
 * establish how old character-1 was here?"). Retrieval runs on content words.
 */
const STOP_WORDS = new Set([
  'about', 'after', 'again', 'all', 'also', 'am', 'an', 'and', 'any', 'are', 'as', 'at', 'be',
  'because', 'been', 'before', 'being', 'but', 'by', 'can', 'could', 'did', 'do', 'does',
  'doing', 'down', 'during', 'each', 'ever', 'few', 'for', 'from', 'further', 'had',
  'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'him', 'his', 'how', 'i', 'if', 'in',
  'into', 'is', 'it', 'its', 'itself', 'just', 'me', 'more', 'most', 'my', 'no', 'nor', 'not',
  'now', 'of', 'off', 'on', 'once', 'only', 'or', 'other', 'our', 'out', 'over', 'own', 'same',
  'she', 'should', 'so', 'some', 'such', 'than', 'that', 'the', 'their', 'them', 'then',
  'there', 'these', 'they', 'this', 'those', 'through', 'to', 'too', 'under', 'until', 'up',
  'very', 'was', 'we', 'were', 'what', 'when', 'where', 'which', 'while', 'who', 'whom', 'why',
  'will', 'with', 'would', 'you', 'your',
]);

/** Letters that NFKD does not decompose; folded to their closest ASCII spelling. */
const FOLD_MAP: Record<string, string> = { 'ø': 'o', 'æ': 'ae', 'œ': 'oe', 'ß': 'ss', 'ł': 'l', 'đ': 'd', 'þ': 'th', 'ð': 'd', 'ı': 'i', 'ς': 'σ', '’': "'", '‘': "'", 'ʼ': "'" };

/**
 * Case- and diacritic-folded text. map[k] is the original index of the
 * character that produced folded char k, so folded ranges map back to the
 * original with text.slice(map[s], map[e]). map.length === folded.length + 1.
 */
export function foldText(text: string): { text: string; map: Int32Array } {
  // ASCII fast path: one unit per char, so the map is the identity.
  if (!/[^\x00-\x7f]/.test(text)) {
    const identity = new Int32Array(text.length + 1);
    for (let k = 0; k <= text.length; k++) identity[k] = k;
    return { text: text.toLowerCase(), map: identity };
  }
  let folded = '';
  const map: number[] = [];
  let i = 0;
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    let piece: string;
    if (code < 128) piece = code >= 65 && code <= 90 ? ch.toLowerCase() : ch;
    else piece = foldChar(ch);
    folded += piece;
    for (let u = 0; u < piece.length; u++) map.push(i);
    i += ch.length;
  }
  map.push(text.length);
  return { text: folded, map: Int32Array.from(map) };
}

/** Memoized fold of one non-ASCII code point. Bounded so a hostile corpus cannot grow it without limit. */
const FOLD_CHAR = new Map<string, string>();
function foldChar(ch: string): string {
  let out = FOLD_CHAR.get(ch);
  if (out === undefined) {
    out = [...ch.toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '')].map((c) => FOLD_MAP[c] ?? c).join('');
    if (FOLD_CHAR.size >= 50_000) FOLD_CHAR.clear();
    FOLD_CHAR.set(ch, out);
  }
  return out;
}

/** Same text as foldText(text).text, without building the offset map. */
export function foldPlain(text: string): string {
  return text.replace(/[A-Z]+|[^\x00-\x7f]+/g, (run) => {
    if (run.charCodeAt(0) < 128) return run.toLowerCase();
    let out = ''; for (const ch of run) out += foldChar(ch);
    return out;
  });
}

const TOKEN = /[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu;

/** Whole-word tokens of folded text. "savair's" becomes "savair" (possessive dropped). */
export function tokenizeFolded(folded: string): { term: string; start: number; end: number }[] {
  const out: { term: string; start: number; end: number }[] = [];
  for (const m of folded.matchAll(TOKEN)) {
    const start = m.index ?? 0;
    let term = m[0];
    let end = start + term.length;
    if (term.endsWith("'s") && term.length > 2) { term = term.slice(0, -2); end -= 2; }
    out.push({ term, start, end });
  }
  return out;
}

/** Content terms of a query, folded, de-duplicated in first-occurrence order. */
export function queryTerms(query: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const { term } of tokenizeFolded(foldPlain(query))) {
    if (term.length > 1 && !STOP_WORDS.has(term) && !seen.has(term)) { seen.add(term); out.push(term); }
  }
  return out;
}

/** Term counts of folded text, with the same filters as the tokenizeFolded loop, but no token objects. */
export function countTerms(folded: string): Map<string, number> {
  const counts = new Map<string, number>();
  for (let term of folded.match(TOKEN) ?? []) {
    if (term.endsWith("'s") && term.length > 2) term = term.slice(0, -2);
    if (term.length <= 1 || STOP_WORDS.has(term)) continue;
    counts.set(term, (counts.get(term) ?? 0) + 1);
  }
  return counts;
}

export interface PreparedChunk { chunk: SourceChunk; folded: string; counts: Map<string, number> }
export interface PreparedSource { chunks: PreparedChunk[]; vocab: string[]; chars: number }

/** Per-chunk folded text and term counts. Maps and token arrays are recomputed only for returned hits. */
export function prepareSource(chunks: SourceChunk[]): PreparedSource {
  const vocab = new Set<string>();
  let chars = 0;
  const prepared: PreparedChunk[] = chunks.map((chunk) => {
    const folded = foldPlain(chunk.text);
    const counts = countTerms(folded);
    for (const term of counts.keys()) vocab.add(term);
    chars += chunk.text.length;
    return { chunk, folded, counts };
  });
  return { chunks: prepared, vocab: [...vocab].sort(), chars };
}

/** Longer vocabulary words that start with a query term (4+ letters only). Binary search on the sorted vocab. */
export function prefixVariants(term: string, vocab: readonly string[]): string[] {
  if (term.length < 4) return [];
  let lo = 0;
  let hi = vocab.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (vocab[mid] < term) lo = mid + 1;
    else hi = mid;
  }
  const out: string[] = [];
  for (let k = lo; k < vocab.length && vocab[k].startsWith(term); k++) {
    if (vocab[k] !== term && vocab[k].length >= 4) out.push(vocab[k]);
  }
  return out;
}

export interface RankedHit { setIndex: number; chunk: SourceChunk; score: number; snippet: string; matchedTerms: string[] }

/** True when the phrase occurs at least once with a non-word character (or string edge) on both sides. */
function phraseAtBoundary(flat: string, phrase: string): boolean {
  const word = /[\p{L}\p{N}]/u;
  if (!phrase) return false;
  for (let at = flat.indexOf(phrase); at !== -1; at = flat.indexOf(phrase, at + 1)) {
    const before = [...flat.slice(Math.max(0, at - 2), at)].pop() ?? '';
    const after = [...flat.slice(at + phrase.length, at + phrase.length + 2)][0] ?? '';
    if (!(before && word.test(before)) && !(after && word.test(after))) return true;
  }
  return false;
}

/**
 * Lexical ranking over prepared sources. Scores are IDF-weighted term weights
 * with prefix credit, coverage, and phrase or proximity bonuses.
 */
export function rankPrepared(sets: { source: PreparedSource; title: string }[], query: string, limit = 12): RankedHit[] {
  const terms = queryTerms(query);
  if (!terms.length) return [];
  const flatQuery = foldText(query).text.replace(/\s+/g, ' ').trim();
  const variants = sets.map((set) => terms.map((t) => prefixVariants(t, set.source.vocab)));

  let N = 0;
  for (const set of sets) N += set.source.chunks.length;

  // Pass 1: effective term frequency per chunk; keep only chunks with some match, and count document frequency.
  type Cand = { setIndex: number; pc: PreparedChunk; tfs: number[] };
  const cands: Cand[] = [];
  const df = terms.map(() => 0);
  sets.forEach((set, s) => {
    for (const pc of set.source.chunks) {
      const tfs = terms.map((t, ti) => {
        let variantCount = 0;
        for (const v of variants[s][ti]) variantCount += pc.counts.get(v) ?? 0;
        return (pc.counts.get(t) ?? 0) + 0.4 * variantCount;
      });
      if (!tfs.some((x) => x > 0)) continue;
      cands.push({ setIndex: s, pc, tfs });
      tfs.forEach((x, ti) => { if (x > 0) df[ti] += 1; });
    }
  });

  const idf = df.map((d) => Math.log(1 + N / (1 + d)));
  const weight = (tf: number) => (tf >= 1 ? 1 + 0.35 * Math.min(4, tf - 1) : tf);
  // Questions carry filler words; a chunk that answers them rarely repeats every term.
  const needed = terms.length <= 2 ? terms.length : Math.ceil(terms.length * 0.6);

  // Pass 2: score candidates.
  const scored: { cand: Cand; score: number }[] = [];
  for (const cand of cands) {
    const matched = cand.tfs.filter((x) => x > 0).length;
    if (matched === 0 || matched < needed) continue;
    let score = 0;
    cand.tfs.forEach((tf, ti) => { score += weight(tf) * idf[ti]; });
    score += matched / terms.length;
    if (terms.length > 1) {
      const flat = cand.pc.folded.replace(/\s+/g, ' ');
      if (phraseAtBoundary(flat, flatQuery)) score += 3.5;
      else if (matched === terms.length) {
        const tokens = tokenizeFolded(cand.pc.folded);
        const starts: number[] = [];
        let complete = true;
        terms.forEach((t, ti) => {
          const tok = tokens.find((x) => x.term === t) ?? tokens.find((x) => variants[cand.setIndex][ti].includes(x.term));
          if (tok) starts.push(tok.start);
          else complete = false;
        });
        if (complete && starts.length && Math.max(...starts) - Math.min(...starts) < 160) score += 1.2;
      }
    }
    scored.push({ cand, score });
  }

  scored.sort((a, b) =>
    b.score - a.score
    || sets[a.cand.setIndex].title.localeCompare(sets[b.cand.setIndex].title)
    || a.cand.setIndex - b.cand.setIndex
    || a.cand.pc.chunk.ordinal - b.cand.pc.chunk.ordinal);

  // Pass 3: snippets and matched words, only for the hits we return.
  return scored.slice(0, Math.min(Math.max(1, limit), 50)).map(({ cand, score }) => {
    const { map } = foldText(cand.pc.chunk.text);
    const tokens = tokenizeFolded(cand.pc.folded);
    const s = cand.setIndex;
    const isMatch = (tokTerm: string, ti: number) => tokTerm === terms[ti] || variants[s][ti].includes(tokTerm);
    const relevant = tokens.filter((tok) => terms.some((_, ti) => isMatch(tok.term, ti)));
    const firstStart = relevant.length ? Math.min(...relevant.map((tok) => tok.start)) : 0;
    const orig = map[firstStart];
    const snippetStart = Math.max(0, orig - 60);
    const text = cand.pc.chunk.text;
    const snippet = (snippetStart > 0 ? '…' : '') + text.slice(snippetStart, snippetStart + 240).replace(/\s+/g, ' ').trim() + (snippetStart + 240 < text.length ? '…' : '');

    const matchedTerms: string[] = [];
    terms.forEach((t, ti) => {
      if (cand.tfs[ti] <= 0) return;
      const tok = tokens.find((x) => x.term === t) ?? tokens.find((x) => variants[s][ti].includes(x.term));
      if (!tok) return;
      const word = text.slice(map[tok.start], map[tok.end]);
      if (!matchedTerms.includes(word)) matchedTerms.push(word);
    });
    return { setIndex: s, chunk: cand.pc.chunk, score, snippet, matchedTerms };
  });
}

async function loadChunks(projectDir: string, sourceId: string): Promise<SourceChunk[]> {
  const file = searchIndexPath(projectDir, sourceId);
  if (await exists(file)) {
    try {
      const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as { version: number; chunks: SourceChunk[] };
      if (parsed.version === 1 && Array.isArray(parsed.chunks)) return parsed.chunks;
    } catch { /* rebuild below */ }
  }
  // Derived data: rebuild from extracted text when the chunk index is missing.
  const extractedFile = extractedPath(projectDir, sourceId);
  if (!(await exists(extractedFile))) return [];
  const text = await fs.readFile(extractedFile, 'utf8');
  const chunks = chunkSourceText(sourceId, text);
  if (chunks.length) await writeSearchIndex(projectDir, sourceId, chunks);
  return chunks;
}

/* --------------------------------------------------- prepared-chunk cache */

// ~13 bytes of retained heap per cached char (measured on 6.2M chars), so about 260 MB at this cap.
export const SEARCH_CACHE_MAX_CHARS = 20_000_000;
const prepared = new Map<string, { key: string; source: PreparedSource }>();
let preparedChars = 0;
// Bumped by every clear or forget. A load that started before a bump must not repopulate the cache.
let cacheGeneration = 0;

/** Prepared chunks for one source; rebuilt when the source's content key changes. Evicts oldest first. */
async function preparedFor(projectDir: string, source: StorySource, generation: number): Promise<PreparedSource> {
  const id = `${path.resolve(projectDir)}\u0000${source.id}`;
  const key = `${source.updatedAt}|${source.sourceHash}`;
  const hit = prepared.get(id);
  if (hit && hit.key === key) {
    prepared.delete(id);
    prepared.set(id, hit);
    return hit.source;
  }
  const built = prepareSource(await loadChunks(projectDir, source.id));
  if (generation !== cacheGeneration) return built;
  // A concurrent search may have inserted an entry while we were loading.
  const stale = prepared.get(id);
  if (stale) {
    prepared.delete(id);
    preparedChars -= stale.source.chars;
  }
  prepared.set(id, { key, source: built });
  preparedChars += built.chars;
  for (const [oldId, entry] of prepared) {
    if (preparedChars <= SEARCH_CACHE_MAX_CHARS) break;
    if (oldId === id) continue;
    prepared.delete(oldId);
    preparedChars -= entry.source.chars;
  }
  return built;
}

/** Drop one source's prepared chunks, or every source under a project directory. */
export function forgetPreparedSources(projectDir: string, sourceId?: string): void {
  cacheGeneration += 1;
  const prefix = `${path.resolve(projectDir)}\u0000`;
  const target = sourceId === undefined ? undefined : `${prefix}${sourceId}`;
  for (const [id, entry] of prepared) {
    if (target !== undefined ? id !== target : !id.startsWith(prefix)) continue;
    prepared.delete(id);
    preparedChars -= entry.source.chars;
  }
}

export function clearSourceSearchCache(): void {
  cacheGeneration += 1;
  prepared.clear();
  preparedChars = 0;
}

export function sourceSearchCacheStats(): { entries: number; chars: number } {
  return { entries: prepared.size, chars: preparedChars };
}

export interface SourceSearchRequest {
  query: string;
  sourceIds?: string[];
  classifications?: SourceClassification[];
  authorities?: SourceAuthority[];
  limit?: number;
}

/**
 * Offline lexical retrieval. Exact fictional names, multi-word queries, and
 * phrases all work with no model, no embeddings, and no network. Matching is
 * on whole words, folded for case and diacritics.
 */
export async function searchSources(projectDir: string, request: SourceSearchRequest): Promise<SourceSearchHit[]> {
  const generation = cacheGeneration;
  const query = String(request.query ?? '');
  if (!queryTerms(query).length) return [];

  const sources = await readSources(projectDir);
  const wanted = new Set(request.sourceIds ?? []);
  const classes = request.classifications?.length ? new Set(request.classifications) : null;
  const authorities = request.authorities?.length ? new Set(request.authorities) : null;

  const owners: StorySource[] = [];
  const sets: { source: PreparedSource; title: string }[] = [];
  for (const source of sources) {
    if (wanted.size && !wanted.has(source.id)) continue;
    if (classes && !classes.has(source.classification)) continue;
    if (authorities && !authorities.has(source.authority)) continue;
    if (source.extractionStatus === 'failed' || source.extractionStatus === 'pending') continue;
    owners.push(source);
    sets.push({ source: await preparedFor(projectDir, source, generation), title: source.title });
  }

  return rankPrepared(sets, query, request.limit ?? 12).map((hit) => ({
    sourceId: owners[hit.setIndex].id,
    chunkId: hit.chunk.id,
    score: hit.score,
    title: sets[hit.setIndex].title,
    snippet: hit.snippet,
    location: hit.chunk.location,
    retrievalMethod: 'lexical',
    matchedTerms: hit.matchedTerms,
  }));
}

/* ---------------------------------------------------------------- citation */

/** Resolve one chunk for citation display; proves the chunk actually exists. */
export async function resolveChunk(projectDir: string, sourceId: string, chunkId: string): Promise<SourceCitation | null> {
  const generation = cacheGeneration;
  const source = await readSource(projectDir, sourceId);
  const chunk = (await preparedFor(projectDir, source, generation)).chunks.find((c) => c.chunk.id === chunkId)?.chunk;
  if (!chunk) return null;
  return {
    sourceId,
    title: source.title,
    chunkId,
    location: chunk.location,
    snippet: chunk.text.slice(0, 240).replace(/\s+/g, ' ').trim() + (chunk.text.length > 240 ? '…' : ''),
  };
}

/** Full chunk text for context assembly. Returns null for unknown chunks. */
export async function readSourceChunk(projectDir: string, sourceId: string, chunkId: string): Promise<SourceChunk | null> {
  const generation = cacheGeneration;
  const source = await readSource(projectDir, sourceId);
  return (await preparedFor(projectDir, source, generation)).chunks.find((c) => c.chunk.id === chunkId)?.chunk ?? null;
}

/** Rebuild every derived index from extracted text (backup restore path). */
export async function rebuildSourceIndexes(projectDir: string): Promise<{ rebuilt: number; sources: number }> {
  return withSourceLock(projectDir, () => rebuildSourceIndexesLocked(projectDir));
}

async function rebuildSourceIndexesLocked(projectDir: string): Promise<{ rebuilt: number; sources: number }> {
  forgetPreparedSources(projectDir);
  const index = await readIndex(projectDir);
  let rebuilt = 0;
  for (const source of index.sources) {
    const file = extractedPath(projectDir, source.id);
    if (!(await exists(file))) continue;
    const text = await fs.readFile(file, 'utf8');
    const chunks = chunkSourceText(source.id, text);
    if (chunks.length) {
      await writeSearchIndex(projectDir, source.id, chunks);
      rebuilt += 1;
    }
  }
  return { rebuilt, sources: index.sources.length };
}
