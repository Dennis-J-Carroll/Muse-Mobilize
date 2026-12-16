import zlib from 'node:zlib';

/**
 * PDF text extraction. Reads page content streams only (never font programs,
 * images or xref streams), resolves hex strings through each font's ToUnicode
 * CMap, and unpacks object streams so modern writers' page trees are found.
 * Every scan is linear: no regex here nests a quantifier over overlapping
 * alternatives, and content tokenizing is a hand-written scanner.
 */

export interface ExtractedDoc {
  text: string;
  status: 'ready' | 'partial' | 'failed' | 'pending';
  warning?: string;
  locations: { paragraph: number; page?: number; heading?: string }[];
}

const MAX_INFLATED_BYTES = 64 * 1024 * 1024;
const MAX_CMAP_EXPANSION = 200_000;

/**
 * FlateDecode streams are zlib-wrapped (RFC 1950); a few writers emit raw DEFLATE.
 * A truncated stream yields what it holds.
 */
function inflatePdfStream(data: Buffer): Buffer {
  const options = { maxOutputLength: MAX_INFLATED_BYTES, finishFlush: zlib.constants.Z_SYNC_FLUSH };
  try { return zlib.inflateSync(data, options); } catch { return zlib.inflateRawSync(data, options); }
}

function decodeAscii85(data: Buffer): Buffer {
  const output = Buffer.allocUnsafe(Math.min(MAX_INFLATED_BYTES, Math.ceil(data.length * 4 / 5) + 4));
  let length = 0;
  let value = 0;
  let digits = 0;
  const push = (count: number) => {
    if (value > 0xffffffff || length + count > output.length) throw new Error('Invalid ASCII85 data in PDF.');
    for (let shift = 24; count > 0; shift -= 8, count -= 1) output[length++] = (value >>> shift) & 0xff;
    value = 0;
    digits = 0;
  };
  for (let i = 0; i < data.length; i += 1) {
    const byte = data[i];
    if (byte === 60 && data[i + 1] === 126 && length === 0 && digits === 0) { i += 1; continue; }
    if (byte === 126 && data[i + 1] === 62) break;
    if (byte === 9 || byte === 10 || byte === 12 || byte === 13 || byte === 32) continue;
    if (byte === 122 && digits === 0) { value = 0; push(4); continue; }
    if (byte < 33 || byte > 117) throw new Error('Invalid ASCII85 data in PDF.');
    value = value * 85 + byte - 33;
    digits += 1;
    if (digits === 5) push(4);
  }
  if (digits === 1) throw new Error('Invalid ASCII85 data in PDF.');
  if (digits > 1) {
    const count = digits - 1;
    while (digits < 5) { value = value * 85 + 84; digits += 1; }
    push(count);
  }
  return output.subarray(0, length);
}

interface PdfObject { dict: string; streamStart?: number; streamEnd?: number }
interface CMap { width: number; map: Map<number, string> }

// ---------------------------------------------------------------- object index

function indexObjects(bytes: Buffer, pdf: string): Map<string, PdfObject> {
  const objects = new Map<string, PdfObject>();
  const headerRe = /(?<![0-9])(\d{1,10})[ \t\r\n]+(\d{1,5})[ \t\r\n]+obj(?![A-Za-z])/g;
  let nextStream = -2; // -2 = not computed, -1 = none left
  let nextEnd = -2;
  const findStream = (from: number): number => {
    if (nextStream === -1 || (nextStream >= from)) return nextStream;
    let idx = pdf.indexOf('stream', from);
    while (idx > 2 && pdf.startsWith('end', idx - 3)) idx = pdf.indexOf('stream', idx + 6);
    nextStream = idx;
    return idx;
  };
  const findEnd = (from: number): number => {
    if (nextEnd === -1 || nextEnd >= from) return nextEnd;
    nextEnd = pdf.indexOf('endobj', from);
    return nextEnd;
  };

  let m: RegExpExecArray | null;
  while ((m = headerRe.exec(pdf))) {
    const bodyStart = m.index + m[0].length;
    const key = `${Number(m[1])} ${Number(m[2])}`;
    const endIdx = findEnd(bodyStart);
    const streamIdx = findStream(bodyStart);
    if (streamIdx !== -1 && (endIdx === -1 || streamIdx < endIdx)) {
      let start = streamIdx + 'stream'.length;
      if (pdf[start] === '\r' && pdf[start + 1] === '\n') start += 2;
      else if (pdf[start] === '\n' || pdf[start] === '\r') start += 1;
      let end = pdf.indexOf('endstream', start);
      if (end === -1) end = bytes.length;
      if (!objects.has(key)) objects.set(key, { dict: pdf.slice(bodyStart, streamIdx), streamStart: start, streamEnd: end });
      headerRe.lastIndex = end;
    } else {
      const stop = endIdx === -1 ? pdf.length : endIdx;
      if (!objects.has(key)) objects.set(key, { dict: pdf.slice(bodyStart, stop) });
      headerRe.lastIndex = stop;
    }
  }
  return objects;
}

function streamData(bytes: Buffer, obj: PdfObject): Buffer | null {
  if (obj.streamStart === undefined || obj.streamEnd === undefined) return null;
  let data = bytes.subarray(obj.streamStart, obj.streamEnd);
  const filterSpec = keyValue(obj.dict, 'Filter');
  const filters = filterSpec?.startsWith('[')
    ? (filterSpec.slice(0, filterSpec.indexOf(']') + 1).match(/\/[A-Za-z0-9]+/g) ?? [])
    : (filterSpec?.match(/^\/[A-Za-z0-9]+/) ?? []);
  try {
    for (const filter of filters) {
      if (filter === '/ASCII85Decode' || filter === '/A85') data = decodeAscii85(data);
      else if (filter === '/FlateDecode' || filter === '/Fl') data = inflatePdfStream(data);
      else return null;
    }
    return data;
  } catch { return null; }
}

/** Expand every /Type /ObjStm into its member objects, keeping document order. */
function expandObjectStreams(bytes: Buffer, objects: Map<string, PdfObject>): Map<string, PdfObject> {
  const out = new Map<string, PdfObject>();
  for (const [key, obj] of objects) {
    if (!out.has(key)) out.set(key, obj);
    if (!/\/Type\s*\/ObjStm(?![A-Za-z])/.test(obj.dict)) continue;
    const data = streamData(bytes, obj);
    if (!data) continue;
    const count = Number(/\/N\s+(\d+)/.exec(obj.dict)?.[1]);
    const first = Number(/\/First\s+(\d+)/.exec(obj.dict)?.[1]);
    if (!Number.isFinite(count) || !Number.isFinite(first) || count <= 0) continue;
    const decoded = data.toString('latin1');
    const nums = decoded.slice(0, first).trim().split(/\s+/).map(Number);
    const entries: { num: number; offset: number }[] = [];
    for (let i = 0; i < count && i * 2 + 1 < nums.length; i += 1) entries.push({ num: nums[i * 2], offset: nums[i * 2 + 1] });
    entries.forEach((entry, i) => {
      if (!Number.isFinite(entry.num) || !Number.isFinite(entry.offset)) return;
      const start = first + entry.offset;
      const end = i + 1 < entries.length ? first + entries[i + 1].offset : decoded.length;
      const memberKey = `${entry.num} 0`;
      if (!out.has(memberKey)) out.set(memberKey, { dict: decoded.slice(start, end) });
    });
  }
  return out;
}

// ------------------------------------------------------------ dictionary reads

/** Text after `/Key` (with whitespace skipped), or undefined. */
function keyValue(dict: string, key: string): string | undefined {
  const re = new RegExp(`/${key}(?![A-Za-z0-9_.#-])\\s*`);
  const m = re.exec(dict);
  return m ? dict.slice(m.index + m[0].length) : undefined;
}

/** Inner text of the `<< … >>` starting at `start`, matched by depth counting. */
function balancedDict(s: string, start: number): string {
  let depth = 0;
  for (let i = start; i < s.length - 1; i += 1) {
    if (s[i] === '<' && s[i + 1] === '<') { depth += 1; i += 1; }
    else if (s[i] === '>' && s[i + 1] === '>') {
      depth -= 1; i += 1;
      if (depth === 0) return s.slice(start + 2, i - 1);
    }
  }
  return s.slice(start + 2);
}

const REF_RE = /^(\d+)\s+(\d+)\s+R(?![A-Za-z])/;

function refKey(text: string | undefined): string | undefined {
  const m = text ? REF_RE.exec(text) : null;
  return m ? `${Number(m[1])} ${Number(m[2])}` : undefined;
}

// --------------------------------------------------------------------- CMaps

function utf16Hex(hex: string): string {
  let h = hex.replace(/\s+/g, '');
  if (h.length % 2) h += '0';
  let buf = Buffer.from(h, 'hex');
  if (buf.length % 2) buf = Buffer.concat([Buffer.from([0]), buf]);
  return buf.swap16().toString('utf16le');
}

function parseCMap(text: string): CMap {
  const map = new Map<number, string>();
  const cs = /begincodespacerange\s*<([0-9a-fA-F\s]+)>/.exec(text);
  const width = cs ? Math.max(1, Math.ceil(cs[1].replace(/\s+/g, '').length / 2)) : 2;

  const blocks = (begin: string, end: string): string[] => {
    const found: string[] = [];
    let from = 0;
    for (;;) {
      const b = text.indexOf(begin, from);
      if (b === -1) break;
      const bodyStart = b + begin.length;
      const e = text.indexOf(end, bodyStart);
      found.push(text.slice(bodyStart, e === -1 ? text.length : e));
      if (e === -1) break;
      from = e + end.length;
    }
    return found;
  };

  for (const block of blocks('beginbfchar', 'endbfchar')) {
    const re = /<([0-9a-fA-F\s]+)>\s*<([0-9a-fA-F\s]+)>/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(block))) map.set(parseInt(m[1].replace(/\s+/g, ''), 16), utf16Hex(m[2]));
  }

  let budget = MAX_CMAP_EXPANSION;
  for (const block of blocks('beginbfrange', 'endbfrange')) {
    const re = /<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(?:<([0-9a-fA-F]+)>|\[([^\]]*)\])/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(block))) {
      const lo = parseInt(m[1], 16);
      const hi = parseInt(m[2], 16);
      if (!(hi >= lo) || hi - lo > 0xffff) continue;
      if (m[3] !== undefined) {
        const base = utf16Hex(m[3]);
        if (!base) continue;
        for (let k = 0; k <= hi - lo && budget > 0; k += 1, budget -= 1) {
          map.set(lo + k, base.slice(0, -1) + String.fromCharCode((base.charCodeAt(base.length - 1) + k) & 0xffff));
        }
      } else if (m[4] !== undefined) {
        const items = m[4].match(/<[0-9a-fA-F]+>/g) ?? [];
        for (let k = 0; k < items.length && lo + k <= hi && budget > 0; k += 1, budget -= 1) map.set(lo + k, utf16Hex(items[k].slice(1, -1)));
      }
    }
  }
  return { width, map };
}

// ------------------------------------------------------------- content scanner

type Operand =
  | { t: 's'; v: string }
  | { t: 'h'; v: string }
  | { t: 'n'; v: string }
  | { t: 'num'; v: number }
  | { t: 'a'; v: Operand[] };

const WS = new Set([' ', '\t', '\r', '\n', '\f', '\0']);
const DELIM = new Set(['(', ')', '<', '>', '[', ']', '{', '}', '/', '%']);

function readLiteral(s: string, start: number): { value: string; next: number } {
  let depth = 1;
  let out = '';
  let i = start + 1;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\') {
      const d = s[i + 1];
      if (d === undefined) { i += 1; break; }
      if (d === 'n' || d === 'r') { out += '\n'; i += 2; }
      else if (d === 't') { out += ' '; i += 2; }
      else if (d === 'b' || d === 'f') { i += 2; }
      else if (d >= '0' && d <= '7') {
        let j = i + 1;
        let oct = '';
        while (j < s.length && oct.length < 3 && s[j] >= '0' && s[j] <= '7') { oct += s[j]; j += 1; }
        out += String.fromCharCode(parseInt(oct, 8) & 0xff);
        i = j;
      } else if (d === '\r') { i += s[i + 2] === '\n' ? 3 : 2; }
      else if (d === '\n') { i += 2; }
      else { out += d; i += 2; }
      continue;
    }
    if (c === '(') depth += 1;
    else if (c === ')') { depth -= 1; if (depth === 0) { i += 1; break; } }
    out += c;
    i += 1;
  }
  return { value: out, next: i };
}

function readArray(s: string, start: number): { items: Operand[]; next: number } {
  const items: Operand[] = [];
  let i = start + 1;
  while (i < s.length) {
    const c = s[i];
    if (c === ']') { i += 1; break; }
    if (c === '(') { const lit = readLiteral(s, i); items.push({ t: 's', v: lit.value }); i = lit.next; continue; }
    if (c === '<' && s[i + 1] !== '<') {
      const close = s.indexOf('>', i + 1);
      if (close === -1) { i = s.length; break; }
      items.push({ t: 'h', v: s.slice(i + 1, close).replace(/[^0-9a-fA-F]/g, '') });
      i = close + 1;
      continue;
    }
    if (c === '-' || c === '+' || c === '.' || (c >= '0' && c <= '9')) {
      let j = i + 1;
      while (j < s.length && ((s[j] >= '0' && s[j] <= '9') || s[j] === '.')) j += 1;
      const n = Number(s.slice(i, j));
      if (Number.isFinite(n)) items.push({ t: 'num', v: n });
      i = j;
      continue;
    }
    i += 1; // anything else (including stray backslashes) is skipped
  }
  return { items, next: i };
}

interface FontInfo { cmap?: CMap }

function showString(op: Operand | undefined, font: FontInfo | undefined): string {
  if (!op) return '';
  if (op.t === 's') {
    const encoded = Buffer.from(op.v, 'latin1');
    return new TextDecoder(encoded[0] === 0xfe && encoded[1] === 0xff ? 'utf-16be' : 'windows-1252').decode(encoded);
  }
  if (op.t !== 'h') return '';
  const cmap = font?.cmap;
  if (!cmap) return ''; // never emit glyph ids
  const hex = op.v.length % 2 ? `${op.v}0` : op.v;
  const step = cmap.width * 2;
  let out = '';
  for (let i = 0; i + step <= hex.length; i += step) {
    const mapped = cmap.map.get(parseInt(hex.slice(i, i + step), 16));
    if (mapped !== undefined) out += mapped;
  }
  return out;
}

function scanContent(s: string, fonts: Map<string, FontInfo>): string {
  let out = '';
  let operands: Operand[] = [];
  let font: FontInfo | undefined;
  const newline = () => { if (out && !out.endsWith('\n')) out += '\n'; };
  const push = (op: Operand) => { operands.push(op); if (operands.length > 64) operands.shift(); };
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (WS.has(c)) { i += 1; continue; }
    if (c === '%') { const nl = s.indexOf('\n', i); i = nl === -1 ? s.length : nl + 1; continue; }
    if (c === '(') { const lit = readLiteral(s, i); push({ t: 's', v: lit.value }); i = lit.next; continue; }
    if (c === '[') { const arr = readArray(s, i); push({ t: 'a', v: arr.items }); i = arr.next; continue; }
    if (c === '<') {
      if (s[i + 1] === '<') { i += 2; continue; }
      const close = s.indexOf('>', i + 1);
      if (close === -1) break;
      push({ t: 'h', v: s.slice(i + 1, close).replace(/[^0-9a-fA-F]/g, '') });
      i = close + 1;
      continue;
    }
    if (c === '/') {
      let j = i + 1;
      while (j < s.length && !WS.has(s[j]) && !DELIM.has(s[j])) j += 1;
      push({ t: 'n', v: s.slice(i + 1, j) });
      i = j;
      continue;
    }
    if (DELIM.has(c)) { i += 1; continue; } // stray ) ] > { }
    let j = i + 1;
    while (j < s.length && !WS.has(s[j]) && !DELIM.has(s[j])) j += 1;
    const word = s.slice(i, j);
    i = j;
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) { push({ t: 'num', v: Number(word) }); continue; }
    const last = operands[operands.length - 1];
    switch (word) {
      case 'Tf': {
        const name = operands[operands.length - 2];
        font = name?.t === 'n' ? fonts.get(name.v) : undefined;
        break;
      }
      case 'Tj': out += showString(last, font); break;
      case "'": newline(); out += showString(last, font); break;
      case '"': newline(); out += showString(last, font); break;
      case 'TJ':
        if (last?.t === 'a') {
          for (const item of last.v) {
            if (item.t === 'num') { if (item.v < -200 && out && !out.endsWith(' ') && !out.endsWith('\n')) out += ' '; }
            else out += showString(item, font);
          }
        }
        break;
      case 'T*': newline(); break;
      case 'Td': case 'TD': {
        const ty = operands[operands.length - 1];
        if (ty?.t === 'num' && ty.v !== 0) newline();
        break;
      }
      case 'Tm': newline(); break;
      default: break;
    }
    operands = [];
  }
  return out;
}

// ---------------------------------------------------------------- document

const NOT_CONTENT = /\/Length[123](?![A-Za-z0-9])|\/FontFile|\/Subtype\s*\/Image|\/Type\s*\/XRef|\/Type\s*\/ObjStm/;

export function extractPdf(bytes: Buffer): ExtractedDoc {
  let pdf: string;
  try { pdf = bytes.toString('latin1'); } catch { throw new Error('This PDF could not be read.'); }
  if (!pdf.startsWith('%PDF')) throw new Error('This PDF could not be read: not a PDF file.');

  const objects = expandObjectStreams(bytes, indexObjects(bytes, pdf));
  const objectFor = (key: string | undefined) => (key ? objects.get(key) : undefined);

  const dictOrRef = (dict: string, key: string): string | undefined => {
    const v = keyValue(dict, key);
    if (v === undefined) return undefined;
    if (v.startsWith('<<')) return balancedDict(v, 0);
    return objectFor(refKey(v))?.dict;
  };

  const cmapCache = new Map<string, CMap | undefined>();
  const fontInfo = (fontKey: string): FontInfo => {
    const toUni = refKey(keyValue(objectFor(fontKey)?.dict ?? '', 'ToUnicode'));
    if (!toUni) return {};
    if (!cmapCache.has(toUni)) {
      const obj = objectFor(toUni);
      const data = obj ? streamData(bytes, obj) : null;
      cmapCache.set(toUni, data ? parseCMap(data.toString('latin1')) : undefined);
    }
    return { cmap: cmapCache.get(toUni) };
  };

  const pageObjects: PdfObject[] = [];
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Page(?![A-Za-z])/.test(obj.dict)) pageObjects.push(obj);
  }

  const chunks: { page?: number; text: string }[] = [];

  if (pageObjects.length > 0) {
    pageObjects.forEach((page, index) => {
      let resources: string | undefined;
      let holder: PdfObject | undefined = page;
      for (let depth = 0; holder && depth < 32 && resources === undefined; depth += 1) {
        resources = dictOrRef(holder.dict, 'Resources');
        if (resources === undefined) holder = objectFor(refKey(keyValue(holder.dict, 'Parent')));
      }
      const fonts = new Map<string, FontInfo>();
      const fontDict = resources === undefined ? undefined : dictOrRef(resources, 'Font');
      if (fontDict) {
        const re = /\/([^\s/<>[\]()]+)\s+(\d+)\s+(\d+)\s+R(?![A-Za-z])/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(fontDict))) fonts.set(m[1], fontInfo(`${Number(m[2])} ${Number(m[3])}`));
      }

      const contents = keyValue(page.dict, 'Contents');
      const refs: string[] = [];
      if (contents !== undefined) {
        if (contents.startsWith('[')) {
          const close = contents.indexOf(']');
          const re = /(\d+)\s+(\d+)\s+R(?![A-Za-z])/g;
          const inner = contents.slice(1, close === -1 ? contents.length : close);
          let m: RegExpExecArray | null;
          while ((m = re.exec(inner))) refs.push(`${Number(m[1])} ${Number(m[2])}`);
        } else {
          const single = refKey(contents);
          if (single) refs.push(single);
        }
      }
      let text = '';
      for (const ref of refs) {
        const obj = objectFor(ref);
        const data = obj ? streamData(bytes, obj) : null;
        if (data) text += `${scanContent(data.toString('latin1'), fonts)}\n`;
      }
      chunks.push({ page: index + 1, text });
    });
  } else {
    for (const obj of objects.values()) {
      if (obj.streamStart === undefined || NOT_CONTENT.test(obj.dict)) continue;
      const data = streamData(bytes, obj);
      if (data) chunks.push({ text: scanContent(data.toString('latin1'), new Map()) });
    }
  }

  const lines: string[] = [];
  const locations: ExtractedDoc['locations'] = [];
  let paragraph = 0;
  for (const chunk of chunks) {
    const pageText = chunk.text.replace(/[ \t]+\n/g, '\n').trim();
    if (!pageText) continue;
    paragraph += 1;
    lines.push(pageText);
    locations.push({ paragraph, page: chunk.page });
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
  let total = 0;
  let clean = 0;
  for (const ch of text) {
    if (/\s/u.test(ch)) continue;
    total += 1;
    if (/[\p{L}\p{N}\p{P}\p{S}]/u.test(ch)) clean += 1;
  }
  if (total > 0 && clean / total < 0.9) {
    return { text, status: 'partial', warning: 'Some text in this PDF could not be decoded cleanly.', locations };
  }
  return { text, status: 'ready', locations };
}
