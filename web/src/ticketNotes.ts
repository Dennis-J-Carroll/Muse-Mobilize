import { THREAD_TEXT_MAX } from '../../shared/threads';
import type { TicketSuggestion } from '../../shared/tickets';

/** The source a Muse run was asked with (its focus key is "sourceId|ticketId"), not whatever is attached now. */
export function runSourceId(run: { focusKey?: string }): string | null {
  const id = run.focusKey?.split('|')[0];
  return id ? id : null;
}

/** One note for a Muse ticket suggestion, trimmed to fit a note. */
export function suggestionNoteText(suggestion: TicketSuggestion): string {
  const parts = [
    suggestion.title,
    suggestion.wants,
    ...suggestion.quotes.map((q) => `${q.quote.split('\n').map((line) => `> ${line}`).join('\n')}${q.section ? `\n— ${q.section}` : ''}`),
    suggestion.subjects.length ? `Threads: ${suggestion.subjects.join(', ')}` : '',
    ...suggestion.questions.map((question) => `? ${question}`),
  ].filter((part) => part.trim());
  const text = parts.join('\n\n');
  return text.length > THREAD_TEXT_MAX ? `${text.slice(0, THREAD_TEXT_MAX - 1)}…` : text;
}
