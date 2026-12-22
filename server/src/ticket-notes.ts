import type { Thread } from '../../shared/threads.js';
import { ticketToMarkdown, type Ticket, type TicketNote } from '../../shared/tickets.js';
import { readConnections } from './connections.js';
import { cardSnapshot } from './thread-reply.js';
import { claimThreads, readThreads, releaseThread, trashTicketNotes } from './threads.js';
import { createTicket, deleteTicket, readTicket, readTickets } from './tickets.js';

/** Thread writes are undoable; callers pass the recorder so the claim lands in saved-change history. */
export type Record = <T>(label: string, write: () => Promise<T>) => Promise<T>;
const direct: Record = (_label, write) => write();

const liveIds = async (dir: string) => new Set((await readTickets(dir)).map((ticket) => ticket.id));

function requireOpen(ticket: Ticket) {
  if (ticket.status !== 'open') throw Object.assign(new Error('Notes can only be added or pulled back while the ticket is Open.'), { status: 400 });
}

/** Creates the ticket, then claims the notes; if the claim fails, the new ticket is removed again. */
export async function makeTicketFromNotes(dir: string, title: string, noteIds: string[], record: Record = direct): Promise<{ ticket: Ticket; threads: Thread[] }> {
  if (!Array.isArray(noteIds) || !noteIds.length) throw Object.assign(new Error('Choose at least one note'), { status: 400 });
  const ticket = await createTicket(dir, { title, origin: 'writer' });
  try {
    const threads = await record('Add notes to ticket', async () => claimThreads(dir, noteIds, ticket.id, await liveIds(dir)));
    return { ticket, threads };
  } catch (error) {
    await deleteTicket(dir, ticket.id).catch(() => undefined);
    throw error;
  }
}

export async function addNotesToTicket(dir: string, ticketId: string, noteIds: string[], record: Record = direct): Promise<Thread[]> {
  requireOpen(await readTicket(dir, ticketId));
  return record('Add notes to ticket', async () => claimThreads(dir, noteIds, ticketId, await liveIds(dir)));
}

export async function releaseNoteFromTicket(dir: string, ticketId: string, noteId: string, record: Record = direct): Promise<Thread> {
  requireOpen(await readTicket(dir, ticketId));
  return record('Pull note back to Board', () => releaseThread(dir, noteId, ticketId));
}

export async function deleteTicketWithNotes(dir: string, ticketId: string, record: Record = direct): Promise<{ ticket: Ticket; trashed: number }> {
  await readTicket(dir, ticketId);
  const held = (await readThreads(dir)).threads.some((thread) => thread.ticketId === ticketId);
  const trashed = held ? await record('Trash ticket notes', () => trashTicketNotes(dir, ticketId)) : 0;
  return { ticket: await deleteTicket(dir, ticketId), trashed };
}

/** The ticket's notes, oldest first, flattened for export and for Muse. */
export async function ticketNotes(dir: string, ticketId: string): Promise<TicketNote[]> {
  const held = (await readThreads(dir)).threads.filter((thread) => thread.ticketId === ticketId && !thread.trashedAt)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  if (!held.length) return [];
  const tags = new Map((await readConnections(dir).catch(() => ({ tags: [] as { id: string; label: string }[] }))).tags.map((tag) => [tag.id, tag.label]));
  return Promise.all(held.map(async (thread) => ({
    card: (await cardSnapshot(dir, thread.target)).label,
    ...(thread.anchor ? { quote: thread.anchor.quote } : {}),
    messages: thread.messages.filter((message) => message.state !== 'failed').map((message) => ({ who: message.author.kind === 'user' ? 'You' as const : 'Muse' as const, text: message.text })),
    tags: (thread.tagIds ?? []).flatMap((id) => tags.get(id) ?? []),
  })));
}

export async function ticketMarkdown(dir: string, ticket: Ticket): Promise<string> {
  return ticketToMarkdown(ticket, await ticketNotes(dir, ticket.id));
}
