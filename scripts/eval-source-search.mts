/**
 * Offline baseline for Sources search. Measures; changes nothing.
 *
 *   node --import tsx scripts/eval-source-search.mts <queries.json> <sources-folder>
 *
 * queries.json: [{ "query": "...", "expect": "<source file name>" }, ...]
 * Keep both the queries file and the sources folder OUTSIDE this repository:
 * they hold private story material. This script contains none.
 *
 * Every supported file in the folder (recursively) is imported with
 * importSource into a throwaway project, then each query runs through
 * searchSources with limit 50. Ranks count distinct sources, in the order
 * their best chunk first appears, so one source with many matching chunks
 * cannot push the others down.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { importSource, searchSources, sourceTypeForName } from '../server/src/sources.ts';

interface EvalQuery { query: string; expect: string }

function usage(msg: string): never {
  console.error(msg);
  console.error('usage: node --import tsx scripts/eval-source-search.mts <queries.json> <sources-folder>');
  process.exit(2);
}

const [queriesFile, sourcesFolder] = process.argv.slice(2);
if (!queriesFile || !sourcesFolder) usage('Missing arguments.');

const queries = JSON.parse(await fs.readFile(queriesFile, 'utf8')) as EvalQuery[];
if (!Array.isArray(queries) || !queries.every((q) => typeof q?.query === 'string' && typeof q?.expect === 'string')) {
  usage('queries.json must be an array of { "query": string, "expect": string }.');
}

const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-eval-'));
try {
  // Import. Map every file name to the source id importSource gave it; a
  // duplicate-content file maps to the source it duplicates.
  const idByName = new Map<string, string>();
  const nameById = new Map<string, string>();
  const statusCounts: Record<string, number> = {};
  const entries = (await fs.readdir(sourcesFolder, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile() && sourceTypeForName(e.name))
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    const full = path.join(e.parentPath, e.name);
    if (idByName.has(e.name)) console.error(`warn: duplicate file name ${e.name}; keeping the first`);
    try {
      const data = (await fs.readFile(full)).toString('base64');
      const { source, duplicate } = await importSource(projectDir, { name: e.name, data });
      if (!idByName.has(e.name)) idByName.set(e.name, source.id);
      if (!nameById.has(source.id)) nameById.set(source.id, e.name);
      const key = duplicate ? 'duplicate' : source.extractionStatus;
      statusCounts[key] = (statusCounts[key] ?? 0) + 1;
    } catch (err: any) {
      statusCounts.rejected = (statusCounts.rejected ?? 0) + 1;
      console.error(`warn: ${e.name} not imported: ${err?.message ?? err}`);
    }
  }
  console.log(`sources: ${entries.length} files · ${Object.entries(statusCounts).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
  console.log('');

  let hits1 = 0;
  let hits3 = 0;
  let reciprocal = 0;
  for (const [i, q] of queries.entries()) {
    const expectedId = idByName.get(q.expect);
    const hits = await searchSources(projectDir, { query: q.query, limit: 50 });
    const ranked: string[] = [];
    for (const h of hits) if (!ranked.includes(h.sourceId)) ranked.push(h.sourceId);
    const at = expectedId ? ranked.indexOf(expectedId) : -1;
    const rank = at === -1 ? null : at + 1;
    if (rank === 1) hits1 += 1;
    if (rank !== null && rank <= 3) hits3 += 1;
    if (rank !== null) reciprocal += 1 / rank;
    const top3 = ranked.slice(0, 3).map((id) => nameById.get(id) ?? id);
    const note = expectedId ? '' : '  (expected file was not imported)';
    console.log(`${String(i + 1).padStart(2)}. ${JSON.stringify(q.query)} → ${q.expect}`);
    console.log(`    rank: ${rank ?? 'miss'}${note} · chunk hits: ${hits.length}`);
    console.log(`    top 3: ${top3.length ? top3.join(' | ') : '(none)'}`);
  }

  const n = queries.length || 1;
  console.log('');
  console.log(`queries: ${queries.length}`);
  console.log(`hits@1: ${hits1}/${queries.length} (${(hits1 / n).toFixed(3)})`);
  console.log(`hits@3: ${hits3}/${queries.length} (${(hits3 / n).toFixed(3)})`);
  console.log(`MRR: ${(reciprocal / n).toFixed(3)}`);
} finally {
  await fs.rm(projectDir, { recursive: true, force: true });
}
