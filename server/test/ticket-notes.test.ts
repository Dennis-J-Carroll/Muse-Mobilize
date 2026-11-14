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

const threads = await import('../src/threads.js');
const ticketNotesModule = await import('../src/ticket-notes.js');
const { importSource } = await import('../src/sources.js');
const { buildFocus } = await import('../src/focus.js');
const { createTag } = await import('../src/connections.js');

async function withNotes(name: string, count = 3) {
  const project = await createProject(name);
  const dir = await projectDir(project.id);
  const manifest = JSON.parse(await fs.readFile(path.join(dir, 'project.json'), 'utf8'));
  const target = { kind: 'document' as const, id: manifest.documents[0].id };
  const notes = [];
  for (let i = 0; i < count; i++) notes.push(await threads.createThread(dir, { target, text: `note ${i}` }));
  return { dir, notes, ids: notes.map((n) => n.id), projectId: project.id };
}
const live = async (dir: string) => new Set((await tickets.readTickets(dir)).map((t) => t.id));
const byId = async (dir: string, id: string) => (await threads.readThreads(dir)).threads.find((t) => t.id === id)!;

test('claim moves notes into an open ticket and refuses trashed or already-claimed notes (nothing claimed)', async () => {
  const { dir, ids } = await withNotes('Claim');
  const { ticket } = await ticketNotesModule.makeTicketFromNotes(dir, 'Bundle', [ids[0]]);
  assert.equal((await byId(dir, ids[0])).ticketId, ticket.id);
  const other = await tickets.createTicket(dir, { title: 'Other' });
  await assert.rejects(threads.claimThreads(dir, [ids[1], ids[0]], other.id, await live(dir)), /already in a ticket/);
  assert.equal((await byId(dir, ids[1])).ticketId, undefined);
  await threads.setTrashed(dir, ids[2], true);
  await assert.rejects(threads.claimThreads(dir, [ids[1], ids[2]], other.id, await live(dir)), /trash/);
  assert.equal((await byId(dir, ids[1])).ticketId, undefined);
  await tickets.setTicketStatus(dir, other.id, 'out');
  await assert.rejects(ticketNotesModule.addNotesToTicket(dir, other.id, [ids[1]]), /Open/);
});

test('release only while open', async () => {
  const { dir, ids } = await withNotes('Release', 2);
  const { ticket } = await ticketNotesModule.makeTicketFromNotes(dir, 'Bundle', ids);
  await ticketNotesModule.releaseNoteFromTicket(dir, ticket.id, ids[0]);
  assert.equal((await byId(dir, ids[0])).ticketId, undefined);
  await tickets.setTicketStatus(dir, ticket.id, 'out');
  await assert.rejects(ticketNotesModule.releaseNoteFromTicket(dir, ticket.id, ids[1]), /Open/);
  assert.equal((await byId(dir, ids[1])).ticketId, ticket.id);
});

test('claimed notes refuse edit, reply, trash, resolve, combine and tagging', async () => {
  const { dir, notes, ids } = await withNotes('Readonly', 2);
  await ticketNotesModule.makeTicketFromNotes(dir, 'Bundle', [ids[0]]);
  const pull = /Pull this note back to the Board first/;
  await assert.rejects(threads.editMessage(dir, ids[0], notes[0].messages[0].id, { text: 'x' }), pull);
  await assert.rejects(threads.addMessage(dir, ids[0], { author: { kind: 'user' }, text: 'x' }), pull);
  await assert.rejects(threads.setTrashed(dir, ids[0], true), pull);
  await assert.rejects(threads.setStatus(dir, ids[0], 'resolved'), pull);
  await assert.rejects(threads.mergeThreads(dir, ids), pull);
  await assert.rejects(threads.setConnections(dir, ids[0], { tagIds: [] }), pull);
});

test('dangling ticketId is editable and claimable', async () => {
  const { dir, notes, ids } = await withNotes('Dangling', 1);
  const raw = path.join(dir, 'threads', 'threads.json');
  const store = JSON.parse(await fs.readFile(raw, 'utf8'));
  store.threads[0].ticketId = 'deleted-ticket';
  await fs.writeFile(raw, JSON.stringify(store));
  await threads.editMessage(dir, ids[0], notes[0].messages[0].id, { text: 'still mine' });
  const { ticket } = await ticketNotesModule.makeTicketFromNotes(dir, 'Again', ids);
  assert.equal((await byId(dir, ids[0])).ticketId, ticket.id);
});

test('deleting a ticket trashes its notes', async () => {
  const { dir, ids } = await withNotes('Delete', 2);
  const { ticket } = await ticketNotesModule.makeTicketFromNotes(dir, 'Bundle', ids);
  const result = await ticketNotesModule.deleteTicketWithNotes(dir, ticket.id);
  assert.equal(result.trashed, 2);
  for (const id of ids) {
    const note = await byId(dir, id);
    assert.ok(note.trashedAt);
    assert.equal(note.ticketId, undefined);
  }
  assert.equal((await tickets.readTickets(dir)).length, 0);
});

test('from-notes with a bad id leaves no ticket', async () => {
  const { dir, ids } = await withNotes('Bad id', 1);
  await assert.rejects(ticketNotesModule.makeTicketFromNotes(dir, 'Bundle', [ids[0], 'nope']), /No such thread/);
  assert.equal((await tickets.readTickets(dir)).length, 0);
  assert.equal((await byId(dir, ids[0])).ticketId, undefined);
});

test('focus and export include claimed notes', async () => {
  const { dir, ids, projectId } = await withNotes('Focus', 1);
  const tag = await createTag(dir, { label: 'lorne' });
  await threads.setConnections(dir, ids[0], { tagIds: [tag.id] });
  const { ticket } = await ticketNotesModule.makeTicketFromNotes(dir, 'Bundle', ids);
  const md = await ticketNotesModule.ticketMarkdown(dir, ticket);
  assert.match(md, /note 0/);
  assert.match(md, /#lorne/);
  const focus = await buildFocus(projectId, { ticketId: ticket.id }, 'mock');
  assert.match(JSON.stringify(focus), /note 0/);
});

test('source notes require an existing source', async () => {
  const dir = await freshProject('Source notes');
  await assert.rejects(threads.createThread(dir, { target: { kind: 'source', id: 'missing' }, text: 'x' }), /No such source/);
  const { source } = await importSource(dir, { name: 'lore.md', data: Buffer.from('# Lore\n\nGrey banners.\n').toString('base64') });
  const note = await threads.createThread(dir, { target: { kind: 'source', id: source.id }, text: 'Why grey?' });
  assert.equal(note.target.kind, 'source');
});
