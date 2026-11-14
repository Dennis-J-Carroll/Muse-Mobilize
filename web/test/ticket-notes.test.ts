import assert from 'node:assert/strict';
import test from 'node:test';
import { claimedOnCard, onBoard } from '../src/threadView.ts';
import { runSourceId, suggestionNoteText } from '../src/ticketNotes.ts';
import { THREAD_TEXT_MAX } from '../../shared/threads.ts';
import type { Thread } from '../../shared/threads.ts';

const T0 = '2026-11-14T10:00:00.000Z';
const make = (id: string, over: Partial<Thread> = {}): Thread => ({
  id, target: { kind: 'canon', id: 'mara' }, status: 'open', createdAt: T0, updatedAt: T0,
  messages: [{ id: `${id}-m`, author: { kind: 'user' }, text: id, createdAt: T0 }], ...over,
});

test('onBoard hides claimed notes but keeps dangling ones', () => {
  const list = [make('free'), make('held', { ticketId: 't1' }), make('dangling', { ticketId: 'gone' })];
  assert.deepEqual(onBoard(list, new Set(['t1'])).map((t) => t.id), ['free', 'dangling']);
});

test('claimedOnCard counts live-claimed notes on one card', () => {
  const list = [make('a', { ticketId: 't1' }), make('b', { ticketId: 'gone' }), make('c', { ticketId: 't1', target: { kind: 'scene', id: 's' } })];
  assert.equal(claimedOnCard(list, { kind: 'canon', id: 'mara' }, new Set(['t1'])), 1);
});

test('runSourceId reads the source the run was asked with', () => {
  assert.equal(runSourceId({ focusKey: 'src1|' } as any), 'src1');
  assert.equal(runSourceId({ focusKey: '|t1' } as any), null);
  assert.equal(runSourceId({} as any), null);
});

test('suggestion note text carries the assignment and stays under the note limit', () => {
  const text = suggestionNoteText({ title: 'Explore Lorne', wants: 'w'.repeat(4000), subjects: ['House Lorne'], questions: ['Why grey?'], quotes: [{ section: 'House Lorne', quote: 'q'.repeat(1500) }] });
  assert.ok(text.startsWith('Explore Lorne'));
  assert.ok(text.length <= THREAD_TEXT_MAX);
  const short = suggestionNoteText({ title: 'T', wants: 'W', subjects: ['S'], questions: ['Q?'], quotes: [{ quote: 'grey' }] });
  for (const part of ['W', 'S', 'Q?', '> grey']) assert.ok(short.includes(part), part);
});
