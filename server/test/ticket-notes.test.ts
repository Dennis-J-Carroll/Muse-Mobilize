import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'muse-ticket-notes-'));
process.env.MUSE_CONFIG_DIR = path.join(root, 'config');
await fs.mkdir(process.env.MUSE_CONFIG_DIR);
await fs.writeFile(path.join(process.env.MUSE_CONFIG_DIR, 'settings.json'), JSON.stringify({ workspaceRoot: root, defaultProvider: 'mock' }));
const { createProject, projectDir } = await import('../src/projects.js');
const tickets = await import('../src/tickets.js');
const { claimedBy } = await import('../../shared/threads.js');
const { ticketToMarkdown } = await import('../../shared/tickets.js');
after(() => fs.rm(root, { recursive: true, force: true }));

async function freshProject(name: string) {
  const project = await createProject(name);
  return projectDir(project.id);
}

test('legacy threads key loads as subjects and is written back as threads', async () => {
  const dir = await freshProject('Legacy subjects');
  await fs.mkdir(path.join(dir, 'tickets'), { recursive: true });
  await fs.writeFile(path.join(dir, 'tickets', 'tickets.json'), JSON.stringify({ version: 1, tickets: [{ id: 't1', title: 'Old ticket', threads: ['House Lorne'] }] }));
  const [loaded] = await tickets.readTickets(dir);
  assert.deepEqual(loaded.subjects, ['House Lorne']);
  await tickets.updateTicket(dir, 't1', { wants: 'More' });
  const raw = JSON.parse(await fs.readFile(path.join(dir, 'tickets', 'tickets.json'), 'utf8'));
  assert.deepEqual(raw.tickets[0].threads, ['House Lorne']);
  assert.equal(raw.tickets[0].subjects, undefined);
});

test('claimedBy ignores deleted tickets', () => {
  const note = { id: 'n', ticketId: 'gone' } as any;
  assert.equal(claimedBy(note, new Set(['other'])), null);
  assert.equal(claimedBy({ ...note, ticketId: 'other' }, new Set(['other'])), 'other');
  assert.equal(claimedBy({ id: 'n' } as any, new Set(['other'])), null);
});

test('ticket markdown lists its notes with tags', () => {
  const md = ticketToMarkdown(
    { title: 'Explore Lorne', wants: '', subjects: [], sourceRefs: [], questions: [], status: 'open' },
    [{ card: 'compendium', quote: 'grey banners', messages: [{ who: 'You', text: 'Why grey?' }, { who: 'Muse', text: 'Mourning?' }], tags: ['lorne'] }],
  );
  assert.match(md, /## Notes/);
  assert.match(md, /### Note 1 — compendium/);
  assert.match(md, /> grey banners/);
  assert.match(md, /You: Why grey\?/);
  assert.match(md, /Muse: Mourning\?/);
  assert.match(md, /#lorne/);
});
