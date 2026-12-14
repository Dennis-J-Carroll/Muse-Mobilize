// Deterministic benchmark for source search. Usage:
//   node --import tsx scripts/bench-source-search.mts [path-to-sources.ts]
// Default module: server/src/sources.ts. Prints a few summary lines; no assertions.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const modulePath = path.resolve(process.argv[2] ?? path.join(root, 'server/src/sources.ts'));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const mod: any = await import(pathToFileURL(modulePath).href);

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rand = mulberry32(42);
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

const vocab: string[] = [];
for (let i = 0; i < 2000; i++) {
  const len = 3 + Math.floor(rand() * 8);
  let w = '';
  for (let k = 0; k < len; k++) w += LETTERS[Math.floor(rand() * 26)];
  vocab.push(w);
}
vocab.push('moon', 'harbour', 'island', 'crossing', 'lantern', 'gate');
const names = ['Søren', 'Ëlien', 'Kiala', 'Savair', 'Наташа', 'Ἀθηνᾶ', 'Zoë', 'Bjørn'];

const SOURCES = 200;
const PARAGRAPHS = 60;
const docs: { name: string; text: string }[] = [];
for (let s = 0; s < SOURCES; s++) {
  const paras: string[] = [];
  for (let p = 0; p < PARAGRAPHS; p++) {
    const count = 60 + Math.floor(rand() * 21);
    const words: string[] = [];
    for (let w = 0; w < count; w++) words.push(rand() < 0.02 ? pick(names) : pick(vocab));
    paras.push(words.join(' '));
  }
  // Unique leading line keeps every source's content hash distinct.
  paras[0] = `Chronicle ${s}. ${paras[0]}`;
  docs.push({ name: `chronicle-${s}.md`, text: paras.join('\n\n') });
}
const totalChars = docs.reduce((n, d) => n + d.text.length, 0);

const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-bench-source-search-'));
try {
  for (const doc of docs) {
    await mod.importSource(dir, { name: doc.name, data: Buffer.from(doc.text, 'utf8').toString('base64') });
  }

  const queries = ['Søren', 'soren moon', 'Kiala harbour', 'Наташа', 'Bjorn', 'island', 'Ëlien Savair crossing', 'zoe', 'the lantern gate', 'Athena'];
  const median = (xs: number[]) => {
    const sorted = [...xs].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  };

  const coldTimes: number[] = [];
  for (const query of queries) {
    mod.clearSourceSearchCache?.();
    const t0 = performance.now();
    await mod.searchSources(dir, { query, limit: 12 });
    coldTimes.push(performance.now() - t0);
  }

  for (const query of queries) await mod.searchSources(dir, { query, limit: 12 });
  const warmTimes: number[] = [];
  const hitCounts: string[] = [];
  for (const query of queries) {
    const t0 = performance.now();
    const hits = await mod.searchSources(dir, { query, limit: 12 });
    warmTimes.push(performance.now() - t0);
    hitCounts.push(`${query}=${hits.length}`);
  }

  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  console.log(`sources: ${SOURCES}, chars: ${totalChars}`);
  console.log(`cold: total ${sum(coldTimes).toFixed(1)} ms, median ${median(coldTimes).toFixed(1)} ms`);
  console.log(`warm: total ${sum(warmTimes).toFixed(1)} ms, median ${median(warmTimes).toFixed(1)} ms`);
  console.log(`hits: ${hitCounts.join(', ')}`);
  console.log(`heapUsed after warm: ${(process.memoryUsage().heapUsed / 1048576).toFixed(1)} MB`);
  if (mod.sourceSearchCacheStats) {
    const stats = mod.sourceSearchCacheStats();
    console.log(`cache: ${stats.entries} entries, ${stats.chars} chars`);
  }
} finally {
  await fs.rm(dir, { recursive: true, force: true });
}
