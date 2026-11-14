import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../store';
import { TICKET_STATUSES, TICKET_STATUS_LABELS, type Ticket, type TicketStatus } from '../../../shared/tickets';
import { attachReturn, canShareFiles, deleteTicket, detachReturn, exportTicket, loadTickets, releaseNote, updateTicket, useTickets } from '../tickets';
import { useThreads } from '../threads';
import { cardLabel } from '../threadView';
import { loadStoryRecords, storyRecords } from '../storyRecords';
import { api } from '../api';
import type { Thread } from '../../../shared/threads';
import type { StoryTag } from '../../../shared/connections';
import { workOnTicket } from '../conversationFocus';

const lines = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean);
const RETURN_TYPES = '.pdf,.docx,.md,.markdown,.txt';

/** Tickets: assignments that carry a story thread out to the notebook and back. */
export function TicketsPane() {
  const projectId = useStore((s) => s.project?.id);
  const { tickets, loading, projectId: loadedFor } = useTickets();
  const [filter, setFilter] = useState<TicketStatus | 'all'>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const notes = useThreads((s) => s.threads);
  useEffect(() => { void useThreads.getState().ensureLoaded(); }, [projectId]);
  const noteCount = (id: string) => notes.filter((n) => n.ticketId === id && !n.trashedAt).length;

  useEffect(() => { if (projectId && loadedFor !== projectId) void loadTickets(); }, [projectId, loadedFor]);

  const shown = useMemo(() => tickets.filter((t) => filter === 'all' ? t.status !== 'closed' : t.status === filter)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), [tickets, filter]);
  const counts = useMemo(() => Object.fromEntries(TICKET_STATUSES.map((status) => [status, tickets.filter((t) => t.status === status).length])), [tickets]);
  const open = tickets.find((t) => t.id === openId) ?? null;

  if (open) return <TicketEditor key={open.id} ticket={open} onBack={() => setOpenId(null)} />;

  return (
    <div className="tickets-workspace">
      <header className="tickets-head">
        <h2>Tickets</h2>
        <p>Assignments you take away and bring back. Build them on the Notes Board by bundling notes.</p>
        <button className="btn" onClick={() => useStore.getState().openPane('threads', { title: 'Notes Board', region: 'main', focus: true })}>Open Notes Board</button>
      </header>
      <div className="tickets-filter" role="group" aria-label="Filter tickets by status">
        <button className={filter === 'all' ? 'is-on' : ''} aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>Active</button>
        {TICKET_STATUSES.map((status) => (
          <button key={status} className={filter === status ? 'is-on' : ''} aria-pressed={filter === status} onClick={() => setFilter(status)}>
            {TICKET_STATUS_LABELS[status]} <small>{counts[status]}</small>
          </button>
        ))}
      </div>
      {loading && !tickets.length ? <p className="tickets-empty">Loading…</p> : shown.length === 0 ? (
        <p className="tickets-empty">{tickets.length ? 'No tickets here.' : 'No tickets yet. Select notes on the Notes Board and make a ticket from them.'}</p>
      ) : (
        <ul className="tickets-list" aria-label="Tickets">
          {shown.map((ticket) => (
            <li key={ticket.id}>
              <button className="ticket-row" onClick={() => setOpenId(ticket.id)}>
                <span className={`ticket-status status-${ticket.status}`}>{TICKET_STATUS_LABELS[ticket.status]}</span>
                <strong>{ticket.title}</strong>
                <small>{[ticket.origin === 'muse' ? 'Suggested by Muse' : null, noteCount(ticket.id) ? `${noteCount(ticket.id)} note${noteCount(ticket.id) === 1 ? '' : 's'}` : null, ticket.returns.length ? `${ticket.returns.length} returned` : null, ticket.subjects.length ? `${ticket.subjects.length} thread${ticket.subjects.length === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ')}</small>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function TicketEditor({ ticket, onBack }: { ticket: Ticket; onBack: () => void }) {
  const [title, setTitle] = useState(ticket.title);
  const [wants, setWants] = useState(ticket.wants);
  const [threads, setThreads] = useState(ticket.subjects.join('\n'));
  const [questions, setQuestions] = useState(ticket.questions.join('\n'));
  const [busy, setBusy] = useState(false);
  const [format, setFormat] = useState<'markdown' | 'docx' | 'txt'>('markdown');
  const file = useRef<HTMLInputElement>(null);
  const shareable = useMemo(canShareFiles, []);
  const allNotes = useThreads((s) => s.threads);
  const heldNotes = useMemo(() => allNotes.filter((n) => n.ticketId === ticket.id && !n.trashedAt), [allNotes, ticket.id]);
  const dirty = title !== ticket.title || wants !== ticket.wants || threads !== ticket.subjects.join('\n') || questions !== ticket.questions.join('\n');

  const run = async (work: () => Promise<unknown>) => { setBusy(true); try { await work(); } finally { setBusy(false); } };
  const save = () => run(() => updateTicket(ticket.id, { title: title.trim(), wants, subjects: lines(threads), questions: lines(questions) }));
  const saveFirst = async () => { if (dirty) await updateTicket(ticket.id, { title: title.trim(), wants, subjects: lines(threads), questions: lines(questions) }); };

  return (
    <div className="tickets-workspace ticket-editor">
      <header className="tickets-head">
        <button className="linkish" onClick={onBack}>← All tickets</button>
        <span className={`ticket-status status-${ticket.status}`}>{TICKET_STATUS_LABELS[ticket.status]}</span>
        {ticket.origin === 'muse' && <small>Suggested by Muse, accepted by you</small>}
      </header>
      <fieldset disabled={busy}>
        <label>Assignment<input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></label>
        <label>Current wants<textarea rows={3} value={wants} onChange={(e) => setWants(e.target.value)} /></label>
        <label>Current threads <small>one per line</small><textarea rows={4} value={threads} onChange={(e) => setThreads(e.target.value)} /></label>
        <label>Questions to start from <small>one per line</small><textarea rows={3} value={questions} onChange={(e) => setQuestions(e.target.value)} /></label>
        <div className="ticket-actions">
          <button className="btn btn-primary" disabled={!dirty || !title.trim()} onClick={() => void save()}>Save ticket</button>
          <button className="btn" onClick={() => void run(async () => { await saveFirst(); workOnTicket({ id: ticket.id, title: title.trim() || ticket.title }); })}>Work on with Muse</button>
        </div>
      </fieldset>

      <TicketNotes ticket={ticket} busy={busy} run={run} />

      {ticket.sourceRefs.length > 0 && <section className="ticket-section" aria-label="From the source">
        <h3>From the source</h3>
        {ticket.sourceRefs.map((ref, index) => <blockquote key={index}>{ref.quote}<cite>{ref.title}{ref.section ? ` — ${ref.section}` : ''}</cite></blockquote>)}
      </section>}

      <section className="ticket-section" aria-label="Take it away">
        <h3>Take it away</h3>
        <p>Export marks the ticket Out.{shareable ? ' Share opens your device’s share sheet (LocalSend, Drive).' : ''}</p>
        <div className="ticket-actions">
          <label className="ticket-format">Format<select aria-label="Export format" value={format} onChange={(e) => setFormat(e.target.value as typeof format)}>
            <option value="markdown">Markdown (.md)</option><option value="docx">Word (.docx)</option><option value="txt">Plain text (.txt)</option>
          </select></label>
          <button className="btn" disabled={busy} onClick={() => void run(async () => { await saveFirst(); await exportTicket(ticket, format); })}>Export</button>
          {shareable && <button className="btn" disabled={busy} onClick={() => void run(async () => { await saveFirst(); await exportTicket(ticket, format, true); })}>Share…</button>}
        </div>
      </section>

      <section className="ticket-section" aria-label="Bring it back">
        <h3>Bring it back</h3>
        <p>Attach what you made — PDF, Word, Markdown or text. It is added to Sources and linked here.</p>
        <input ref={file} type="file" accept={RETURN_TYPES} hidden aria-label="Choose returned file" onChange={(e) => {
          const chosen = e.target.files?.[0];
          e.target.value = '';
          if (chosen) void run(() => attachReturn(ticket, chosen));
        }} />
        <button className="btn" disabled={busy} onClick={() => file.current?.click()}>Attach returned file…</button>
        {ticket.returns.length > 0 && <ul className="ticket-returns" aria-label="Returned files">
          {ticket.returns.map((r) => <li key={r.sourceId}><span>{r.title}</span><small>{new Date(r.attachedAt).toLocaleDateString()}</small>
            <button className="linkish" disabled={busy} onClick={() => void run(() => detachReturn(ticket, r.sourceId))} aria-label={`Unlink ${r.title}`}>Unlink</button></li>)}
        </ul>}
      </section>

      {ticket.log.length > 0 && <details className="ticket-section ticket-log">
        <summary>Muse on this ticket ({ticket.log.length})</summary>
        {ticket.log.slice().reverse().map((entry) => <div key={entry.at}><p className="ticket-log-q">{entry.question}</p><p>{entry.answer}</p></div>)}
      </details>}

      <footer className="ticket-footer">
        <label className="ticket-format">Status<select aria-label="Ticket status" value={ticket.status} disabled={busy} onChange={(e) => void run(() => updateTicket(ticket.id, { status: e.target.value as TicketStatus }))}>
          {TICKET_STATUSES.map((status) => <option key={status} value={status}>{TICKET_STATUS_LABELS[status]}</option>)}
        </select></label>
        <button className="linkish ticket-delete" disabled={busy} onClick={() => {
          const held = heldNotes.length;
          if (!window.confirm(`Delete the ticket “${ticket.title}”?${held ? ` Its ${held === 1 ? 'note goes' : `${held} notes go`} to the Notes Board trash.` : ''} Returned files stay in Sources.`)) return;
          void run(async () => { await deleteTicket(ticket.id); onBack(); });
        }}>Delete ticket…</button>
      </footer>
    </div>
  );
}

/** The notes this ticket holds. Read-only; while the ticket is Open each can go back to the Board. */
function TicketNotes({ ticket, busy, run }: { ticket: Ticket; busy: boolean; run: (work: () => Promise<unknown>) => Promise<void> }) {
  const projectId = useStore((s) => s.project?.id);
  const all = useThreads((s) => s.threads);
  const held = useMemo(() => all.filter((n) => n.ticketId === ticket.id && !n.trashedAt).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)), [all, ticket.id]);
  const [tags, setTags] = useState<StoryTag[]>([]);
  const [recordsReady, setRecordsReady] = useState(false);
  useEffect(() => { void loadStoryRecords().then(() => setRecordsReady(true)); }, [projectId]);
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    void api.connections(projectId).then((r) => { if (live) setTags(r.connections.tags); }).catch(() => undefined);
    return () => { live = false; };
  }, [projectId]);
  const records = recordsReady ? storyRecords() : [];
  const tagName = (id: string) => tags.find((tag) => tag.id === id)?.label;
  const combined = [...new Set(held.flatMap((n) => n.tagIds ?? []))].flatMap((id) => tagName(id) ?? []);
  const label = (note: Thread) => (recordsReady ? cardLabel(records, note.target)?.label : undefined) ?? '…';
  return (
    <section className="ticket-section ticket-notes" aria-label="Notes in this ticket">
      <h3>Notes ({held.length})</h3>
      {combined.length > 0 && <p className="board-chips">{combined.map((tag) => <span key={tag}>#{tag}</span>)}</p>}
      {held.length === 0 ? <p>No notes yet. Select notes on the Notes Board and add them to this ticket.</p> : (
        <ul className="ticket-note-list">
          {held.map((note) => (
            <li key={note.id} className="board-note">
              <header><b>{label(note)}</b></header>
              {note.anchor && <blockquote className="thread-quote">{note.anchor.quote}</blockquote>}
              <ul className="board-messages">{note.messages.filter((m) => m.state !== 'failed').map((m) => <li key={m.id} className={`board-message ${m.author.kind === 'user' ? 'is-user' : 'is-muse'}`}><b>{m.author.kind === 'user' ? 'You' : 'Muse'}</b><p>{m.text}</p></li>)}</ul>
              {(note.tagIds ?? []).length > 0 && <div className="board-chips">{(note.tagIds ?? []).map((id) => <span key={id}>#{tagName(id) ?? 'Missing tag'}</span>)}</div>}
              {ticket.status === 'open' && <footer><button type="button" className="linkish" disabled={busy} onClick={() => void run(() => releaseNote(ticket.id, note.id))}>Back to Board</button></footer>}
            </li>
          ))}
        </ul>
      )}
      {held.length > 0 && ticket.status !== 'open' && <p className="ticket-notes-locked">This ticket has gone out, so its notes stay with it.</p>}
    </section>
  );
}
