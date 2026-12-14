import assert from 'node:assert/strict';
import test from 'node:test';
import { useStore } from '../src/store.ts';

const realFetch = globalThis.fetch;
const hit = { sourceId: 's', chunkId: 'c', score: 1, title: 'T', snippet: 'moon rises', location: '', retrievalMethod: 'lexical' };
const reply = (body: unknown) => ({ ok: true, status: 200, text: async () => JSON.stringify(body), headers: { get: () => null } });

function resetSources(project: string | null = 'P') {
  useStore.setState({ project: project ? { id: project } as any : null, sources: null, sourceHits: null, sourceHitsFor: null, sourcesBusy: false, error: null });
}

test('search with a blank query clears hits without a request', async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  resetSources();
  useStore.setState({ sourceHits: [], sourceHitsFor: 'x' });
  globalThis.fetch = (async () => { throw new Error('no request expected'); }) as unknown as typeof fetch;
  await useStore.getState().searchSources('   ');
  assert.equal(useStore.getState().sourceHits, null);
  assert.equal(useStore.getState().sourceHitsFor, null);
});

test('search stores hits and the trimmed query', async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  resetSources();
  let body: any = null;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => { body = JSON.parse(String(init?.body)); return reply({ hits: [hit] }); }) as unknown as typeof fetch;
  await useStore.getState().searchSources('  moon ');
  const s = useStore.getState();
  assert.equal(s.sourceHits?.length, 1);
  assert.equal(s.sourceHitsFor, 'moon');
  assert.equal(s.sourcesBusy, false);
  assert.equal(body.query, 'moon');
});

test('a reply for a project the writer left is dropped', async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  resetSources('P');
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  globalThis.fetch = (async () => { await gate; return reply({ hits: [hit] }); }) as unknown as typeof fetch;
  const pending = useStore.getState().searchSources('moon');
  useStore.setState({ project: { id: 'Q' } as any });
  release();
  await pending;
  assert.equal(useStore.getState().sourceHits, null);
  assert.equal(useStore.getState().sourceHitsFor, null);
});

test('an oversized file is refused before any request', async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  resetSources();
  let called = false;
  globalThis.fetch = (async () => { called = true; return reply({}); }) as unknown as typeof fetch;
  const result = await useStore.getState().importSource({ name: 'big.pdf', size: 21 * 1024 * 1024 } as File);
  assert.equal(result, null);
  assert.match(useStore.getState().error ?? '', /over 20 MB/);
  assert.equal(called, false);
});
