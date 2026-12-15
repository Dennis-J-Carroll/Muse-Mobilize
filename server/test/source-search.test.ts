import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  foldText, tokenizeFolded, queryTerms, prepareSource, prefixVariants, rankPrepared,
  importSource, searchSources, deleteSource, rebuildSourceIndexes,
  clearSourceSearchCache, sourceSearchCacheStats,
} from '../src/sources.js';
import type { SourceChunk } from '../src/types.js';

/**
 * Source search (T5): Unicode folding, whole-token matching, IDF weighting,
 * a bounded prepared-chunk cache. Pure ranking tests use prepareSource and
 * rankPrepared directly; end-to-end tests go through importSource/searchSources.
 */

const c = (id: string, text: string, ordinal = 0): SourceChunk => ({ id, sourceId: 's', text, ordinal, location: {}, hash: '' });
const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} != ${b}`);
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

async function projectFixture(t: TestContext) {
  const projectDir = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-source-search-'));
  t.after(() => fs.rm(projectDir, { recursive: true, force: true }));
  return projectDir;
}

/* ------------------------------------------------------- fold and tokenize */

test('foldText folds case, diacritics, and ligatures with an offset map', () => {
  assert.equal(foldText('Søren').text, 'soren');
  assert.equal(foldText('Ëlien').text, 'elien');
  const strasse = foldText('Straße');
  assert.equal(strasse.text, 'strasse');
  assert.equal(strasse.map.length, 8);
  assert.equal(strasse.map[7], 6);
  assert.equal(foldText('Æsir').text, 'aesir');
  assert.equal(foldText('Ἀθηνᾶ').text, 'αθηνα');
  assert.equal(foldText('ΜΑΣ ς').text, 'μασ σ');
  assert.equal(foldText('’').text, "'");
});

test('tokenizeFolded drops the possessive and keeps original-relative offsets', () => {
  assert.deepEqual(tokenizeFolded("savair's crossing"), [
    { term: 'savair', start: 0, end: 6 },
    { term: 'crossing', start: 9, end: 17 },
  ]);
});

test('queryTerms removes stop words and duplicates, keeps first-occurrence order', () => {
  assert.deepEqual(queryTerms('Did Savair’s crossing open? crossing'), ['savair', 'crossing', 'open']);
});

/* ------------------------------------------------------------ ranking (pure) */

test('IDF makes the rare term win (hand-computed)', () => {
  const set = prepareSource([
    c('A', 'stone stone stone gate', 0),
    c('B', 'lantern gate', 1),
    ...Array.from({ length: 8 }, (_, k) => c('F' + k, 'stone', 2 + k)),
  ]);
  const hits = rankPrepared([{ source: set, title: 't' }], 'stone lantern gate');
  assert.equal(hits.length, 2);
  assert.equal(hits[0].chunk.id, 'B');
  near(hits[0].score, 3.924763);
  assert.equal(hits[1].chunk.id, 'A');
  near(hits[1].score, 3.311354);
});

test('prefix credit: a term gains from longer vocabulary words that start with it', () => {
  const hits = rankPrepared([{ source: prepareSource([c('I', 'the islands rise')]), title: 't' }], 'island');
  assert.equal(hits.length, 1);
  near(hits[0].score, 1.162186);
  assert.deepEqual(hits[0].matchedTerms, ['islands']);
});

test('no substring hits; short terms get no prefix credit', () => {
  assert.equal(rankPrepared([{ source: prepareSource([c('H', 'a heart of stone')]), title: 't' }], 'art').length, 0);
  assert.equal(rankPrepared([{ source: prepareSource([c('R', 'the artist')]), title: 't' }], 'art').length, 0);
});

test('phrase bonus outranks proximity bonus', () => {
  const set = prepareSource([
    c('P', 'the new moon rises', 0),
    c('Q', 'moon over the new bridge', 1),
  ]);
  const hits = rankPrepared([{ source: set, title: 't' }], 'new moon');
  assert.equal(hits.length, 2);
  assert.equal(hits[0].chunk.id, 'P');
  // idf(new) = idf(moon) = ln(1 + 2/3); S = their sum = 1.021651.
  // P: S + coverage 1 + phrase (3.5 + 2S). Q: S + 1 + proximity (1.2 + 0.5S).
  near(hits[0].score, 7.564954);
  near(hits[1].score, 3.732477);
});

test('an exact phrase outranks a passage that only repeats its words', () => {
  // Real case: a five-word line typed exactly ranked 4th, behind passages that said
  // "dead" and "gods" many times. A flat phrase bonus could not keep up with IDF-weighted
  // repeats, so the bonus now scales with the query's own rarity.
  const set = prepareSource([
    c('P', 'At the ford she said you mourn the dead gods and went back to her ledger.', 0),
    c('R', 'The dead gods. The dead gods again. Mourn them, mourn them, mourn the gods, the dead gods.', 1),
    ...Array.from({ length: 8 }, (_, k) => c('F' + k, 'the harbor bell rang over the water', 2 + k)),
  ]);
  const hits = rankPrepared([{ source: set, title: 't' }], 'you mourn the dead gods');
  assert.equal(hits[0].chunk.id, 'P');
  assert.equal(hits[1].chunk.id, 'R');
});

test('prefixVariants only returns longer words that start with a term of 4+ letters', () => {
  const vocab = ['island', 'islands', 'islander', 'isle', 'is'].sort();
  assert.deepEqual(prefixVariants('island', vocab), ['islander', 'islands']);
  assert.deepEqual(prefixVariants('isl', vocab), []);
});

test('snippet offset maps folded positions back to the original text', () => {
  const text = 'ß'.repeat(100) + ' Kiala waits.';
  const hits = rankPrepared([{ source: prepareSource([c('K', text)]), title: 't' }], 'kiala');
  assert.equal(hits.length, 1);
  assert.ok(hits[0].snippet.startsWith('…'));
  assert.ok(hits[0].snippet.includes('Kiala waits.'));
});

/* ---------------------------------------------------------- end to end */

test('Søren is found by Soren and Søren, with the original spelling reported', async (t) => {
  const dir = await projectFixture(t);
  await importSource(dir, { name: 'soren.md', data: b64('Søren walked to the moon.') });
  for (const query of ['Soren', 'Søren']) {
    const hits = await searchSources(dir, { query });
    assert.equal(hits.length, 1);
    assert.deepEqual(hits[0].matchedTerms, ['Søren']);
  }
});

test('Ëlien is found by its unaccented form', async (t) => {
  const dir = await projectFixture(t);
  await importSource(dir, { name: 'elien.md', data: b64('Ëlien sang at dusk.') });
  assert.equal((await searchSources(dir, { query: 'elien' })).length, 1);
});

test('Cyrillic matches regardless of case', async (t) => {
  const dir = await projectFixture(t);
  await importSource(dir, { name: 'natasha.md', data: b64('Наташа видела маяк.') });
  assert.equal((await searchSources(dir, { query: 'наташа' })).length, 1);
  assert.equal((await searchSources(dir, { query: 'НАТАША' })).length, 1);
});

test('Greek matches with tonos and breathing marks removed', async (t) => {
  const dir = await projectFixture(t);
  await importSource(dir, { name: 'athena.md', data: b64('Η Ἀθηνᾶ περίμενε.') });
  assert.equal((await searchSources(dir, { query: 'Αθηνα' })).length, 1);
});

test('whole tokens only: art does not match heart', async (t) => {
  const dir = await projectFixture(t);
  await importSource(dir, { name: 'heart.md', data: b64('A heart of stone.') });
  assert.equal((await searchSources(dir, { query: 'art' })).length, 0);
});

test('rare term beats common term across sources', async (t) => {
  const dir = await projectFixture(t);
  await importSource(dir, { name: 'common-a.md', data: b64('stone stone stone gate') });
  const lantern = await importSource(dir, { name: 'lantern.md', data: b64('lantern gate') });
  for (const [k, w] of ['north', 'south', 'east', 'west', 'upper', 'lower', 'inner', 'outer'].entries()) {
    await importSource(dir, { name: `filler-${k}.md`, data: b64(`stone ${w}`) });
  }
  const hits = await searchSources(dir, { query: 'stone lantern gate' });
  assert.equal(hits[0].sourceId, lantern.source.id);
});

test('repeated searches return identical results and populate the cache', async (t) => {
  const dir = await projectFixture(t);
  clearSourceSearchCache();
  await importSource(dir, { name: 'one.md', data: b64('The harbour was empty, as promised.') });
  const first = await searchSources(dir, { query: 'harbour empty' });
  assert.ok(sourceSearchCacheStats().entries > 0);
  const second = await searchSources(dir, { query: 'harbour empty' });
  assert.deepEqual(second, first);
});

test('cache invalidation: delete and rebuild both drop prepared sources', async (t) => {
  const dir = await projectFixture(t);
  clearSourceSearchCache();
  const alpha = await importSource(dir, { name: 'alpha.md', data: b64('Søren crossed the bridge.') });
  await importSource(dir, { name: 'beta.md', data: b64('Kiala crossed the bridge.') });
  assert.equal((await searchSources(dir, { query: 'Søren' })).length, 1);
  const before = sourceSearchCacheStats().entries;
  assert.ok(before >= 2);

  await deleteSource(dir, alpha.source.id);
  assert.ok(sourceSearchCacheStats().entries < before);
  assert.equal((await searchSources(dir, { query: 'Søren' })).length, 0);

  await rebuildSourceIndexes(dir);
  assert.equal(sourceSearchCacheStats().entries, 0);
});

/* ------------------------------------------------------- cold path parity */

function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MIXED_ALPHABET = ['A', 'z', 'Q', ' ', '\n', "'", '’', 'ß', 'Æ', 'Ø', 'ø', 'İ', 'ı', '℃', 'Ⅳ', 'Ａ', 'é', 'é', 'Σ', 'ς', 'Н', 'а', 'т', 'ш', '😀', '\ud800', '7', '-', '.', 'ﬁ'];
function mixedStrings(): string[] {
  const rand = mulberry32(7);
  const out: string[] = [];
  for (let n = 0; n < 2000; n++) {
    const len = Math.floor(rand() * 41);
    let s = '';
    for (let k = 0; k < len; k++) s += MIXED_ALPHABET[Math.floor(rand() * MIXED_ALPHABET.length)];
    out.push(s);
  }
  return out;
}

test('foldPlain matches foldText on mixed scripts', async () => {
  const { foldPlain } = await import('../src/sources.js');
  for (const s of mixedStrings()) assert.equal(foldPlain(s), foldText(s).text, `foldPlain differs for ${JSON.stringify(s)}`);
});

test('countTerms matches token-by-token counting', async () => {
  const { foldPlain, countTerms } = await import('../src/sources.js');
  for (const s of mixedStrings()) {
    const folded = foldPlain(s);
    // Stop words are never produced by this alphabet, so the length filter alone is the reference.
    const expected = new Map<string, number>();
    for (const { term } of tokenizeFolded(folded)) if (term.length > 1) expected.set(term, (expected.get(term) ?? 0) + 1);
    assert.deepEqual(countTerms(folded), expected, `countTerms differs for ${JSON.stringify(s)}`);
  }
});

test('foldPlain keeps ASCII capitals produced by NFKD', async () => {
  const { foldPlain } = await import('../src/sources.js');
  const sample = '℃ Ⅳ İstanbul Søren’s';
  assert.equal(foldPlain(sample), foldText(sample).text);
  assert.equal(foldText(sample).text, "°C iv istanbul soren's");
});

/* ------------------------------------------------------------- cache races */

test('a search that overlaps a cache clear does not repopulate the cache', async (t) => {
  const dir = await projectFixture(t);
  await importSource(dir, { name: 'one.md', data: b64('The lantern burned low over the harbor wall at night.') });
  await importSource(dir, { name: 'two.md', data: b64('Another lantern hung above the market gate, unlit.') });
  clearSourceSearchCache();
  const pending = searchSources(dir, { query: 'lantern' });
  clearSourceSearchCache();
  const hits = await pending;
  assert.ok(hits.length > 0);
  assert.equal(sourceSearchCacheStats().entries, 0);
  await searchSources(dir, { query: 'lantern' });
  assert.equal(sourceSearchCacheStats().entries, 2);
});
