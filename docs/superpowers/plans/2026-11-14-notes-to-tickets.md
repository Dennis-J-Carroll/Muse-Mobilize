# Notes Become Tickets Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Notes on the Notes Board can be bundled into tickets, leave the Board while claimed, come back while the ticket is Open, and Muse source suggestions arrive as notes.

**Architecture:** A note carries `ticketId`; the ticket stores no note ids. One shared predicate decides "claimed" (`ticketId` names a live ticket). Thread writes stay in undo history; ticket writes stay out of it.

**Tech Stack:** TypeScript, Express server (node:test), React + zustand web (vitest), Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-11-14-notes-to-tickets-design.md`

## Global Constraints

- On disk, tickets keep the key `threads` for subjects; only TypeScript says `subjects`.
- Visible label for subjects stays "Current threads".
- Add or pull back notes only while ticket status is `open`.
- Claimed notes are read-only. Refusal copy: "Pull this note back to the Board first".
- Delete-ticket confirm: "Delete the ticket “<title>”? Its N notes go to the Notes Board trash. Returned files stay in Sources."
- Suggestion note text is trimmed to `THREAD_TEXT_MAX` (4000).
- Tests never touch `~/MuseProjects` (server tests and e2e use temp workspaces).

## Review Focus

1. Undo after a ticket delete leaves `ticketId` pointing at nothing: the note must be fully editable and re-bundleable (server and Board agree). Test in Task 2.
2. Claiming a note already in another live ticket, or a trashed note: refused, nothing claimed (all-or-nothing). Test in Task 2.
3. `from-notes` with one bad note id: no ticket left behind. Test in Task 2.
4. Legacy tickets file with `threads` key loads into `subjects` and is written back as `threads`. Test in Task 1.
5. Suggestion whose source was deleted: "Add to Notes Board" disabled, no request. Covered by Task 5 unit check of `runSourceId`.

---

### Task 1: Shared model

**Files:**
- Modify: `shared/tickets.ts`, `shared/threads.ts`, `shared/connections.ts`, `server/src/tickets.ts`, `server/src/protocol.ts`, `web/src/tickets.ts` (`suggestionDraft`), `web/src/panes/TicketsPane.tsx` (field rename only)
- Test: `server/test/ticket-notes.test.ts` (new)

**Interfaces — Produces:**
- `Ticket.subjects: string[]`, `TicketDraft.subjects?`, `TicketSuggestion.subjects` (replace `threads`).
- `Thread.ticketId?: string`.
- `ConnectionTarget.kind` includes `'source'`.
- `claimedBy(thread: Thread, liveTicketIds: ReadonlySet<string>): string | null` in `shared/threads.ts`.
- `ticketToMarkdown(ticket, notes?: TicketNote[])` where `TicketNote = { quote?: string; messages: { who: 'You' | 'Muse'; text: string }[]; tags: string[] }` exported from `shared/tickets.ts`; adds `## Notes` section, one `### Note n` each.

- [ ] Step 1: Tests `legacy threads key loads as subjects and is written back as threads`, `claimedBy ignores deleted tickets`, `ticket markdown lists its notes with tags`.
- [ ] Step 2: Run `npm -w server run test -- test/ticket-notes.test.ts` → FAIL.
- [ ] Step 3: Implement; `normalizeTicket` reads `input.subjects ?? input.threads`; `writeTickets` maps `subjects`→`threads`.
- [ ] Step 4: Run → PASS; `npx tsc -p server --noEmit && npx tsc -p web --noEmit`.
- [ ] Step 5: Commit.

### Task 2: Server claim, release, delete, export, focus

**Files:**
- Modify: `server/src/threads.ts`, `server/src/connections.ts` (`TARGET_KINDS`, `requireTarget` source case via `readSource`), `server/src/index.ts`, `server/src/focus.ts`
- Test: `server/test/ticket-notes.test.ts`

**Interfaces — Produces:**
- `claimThreads(dir, ids: string[], ticketId: string, live: ReadonlySet<string>): Promise<Thread[]>` (all-or-nothing).
- `releaseThread(dir, id: string, ticketId: string): Promise<Thread>`.
- `trashTicketNotes(dir, ticketId: string): Promise<number>` (trash + clear `ticketId`).
- `ticketNotes(dir, ticketId): Promise<TicketNote[]>` (resolves tag labels) used by export and focus.
- Existing mutators (`addMessage`, `editMessage`, `setConnections`, `setTrashed`, `mergeThreads`) take `live` and refuse claimed notes.
- Routes: `POST /api/projects/:id/tickets/from-notes {title, noteIds}` → `{ticket, threads}`; `POST /api/projects/:id/tickets/:ticketId/notes {noteIds}` → `{threads}`; `DELETE /api/projects/:id/tickets/:ticketId/notes/:noteId` → `{thread}`; `DELETE /tickets/:ticketId` → `{ticket, trashed}`. Thread writes via `threadWrite`.

- [ ] Step 1: Tests: `claim moves notes into an open ticket and refuses trashed or already-claimed notes (nothing claimed)`, `release only while open`, `claimed notes refuse edit, reply, trash, combine`, `dangling ticketId is editable and claimable`, `deleting a ticket trashes its notes`, `from-notes with a bad id leaves no ticket` (call route handler logic via exported `makeTicketFromNotes(dir, title, ids)` in `server/src/tickets.ts`), `focus and export include claimed notes`, `source notes require an existing source`.
- [ ] Step 2: Run → FAIL.
- [ ] Step 3: Implement.
- [ ] Step 4: `npm test` → all pass.
- [ ] Step 5: Commit.

### Task 3: Web data layer

**Files:**
- Modify: `web/src/api.ts`, `web/src/tickets.ts`, `web/src/threads.ts`, `web/src/threadView.ts`, `web/src/storyRecords.ts` (source records; open via existing Sources open)
- Test: `web/test/ticket-notes.test.ts` (new)

**Interfaces — Produces:**
- `makeTicketFromNotes(title: string, noteIds: string[]): Promise<Ticket | null>`, `addNotesToTicket(ticketId, noteIds)`, `releaseNote(ticketId, noteId)` in `web/src/tickets.ts`; each refreshes threads.
- `liveTicketIds(): Set<string>` from `useTickets`.
- `filterThreads(threads, filter, sessionStart, live)` and `threadsForTarget(..., live)` exclude claimed; `claimedCount(threads, target, live): number`.

- [ ] Step 1: Tests `board filters hide claimed notes but show dangling ones`, `threadsForTarget hides claimed notes`.
- [ ] Step 2: `npm -w web run test` → FAIL; Step 3 implement; Step 4 PASS; Step 5 commit.

### Task 4: Web UI — Board, Ticket page, popover, Sources

**Files:**
- Modify: `web/src/panes/ThreadsPane.tsx`, `web/src/panes/TicketsPane.tsx`, `web/src/components/CardThread.tsx`, Sources viewer pane (add `<ThreadButton target={{kind:'source', id}} />`)

Behavior:
- Board toolbar (when ≥1 picked): button "Make ticket (N)" opens inline form "Assignment" + "Create"; select "Add to ticket" listing Open tickets. After success, picked clears and claimed notes vanish.
- Tickets list: remove "+ New ticket"; empty state "No tickets yet. Select notes on the Notes Board and make a ticket from them." Row meta uses `subjects` and shows "N notes".
- Ticket editor: section `aria-label="Notes in this ticket"` listing notes (card name, quote, messages, #tags); "Back to Board" per note while open. Header shows combined #tags. Delete confirm per Global Constraints.
- Popover: hides claimed notes; line "N notes on this card are in tickets."

- [ ] Steps: implement, typecheck, unit tests pass, commit.

### Task 5: Muse suggestion becomes a note

**Files:** `web/src/panes/AgentPane.tsx`, `web/src/tickets.ts`

**Interfaces — Produces:** `runSourceId(run: AgentRun): string | null` (from `focusKey` `"sourceId|ticketId"`), `suggestionNoteText(s: TicketSuggestion): string` (≤ `THREAD_TEXT_MAX`).

- Primary button "Add to Notes Board"; done text "Added to the Notes Board." Disabled when the run's source is not in Sources.
- [ ] Steps: unit test for both helpers, implement, commit.

### Task 6: Browser tests and full check

**Files:** `e2e/source-tickets.spec.ts` (rewrite), test of Board→ticket→export→pull back→delete flow.

- [ ] Rewrite spec: suggestion → "Add to Notes Board" → Board shows source note → select 2 notes → Make ticket → notes leave Board, show in ticket → Back to Board → export marks Out, Back to Board gone → delete ticket → notes in Trash.
- [ ] Run `npm test`, `npm -w web run test`, typechecks, `npx playwright test` → all pass (writing-fonts flake noted if it recurs).
- [ ] Commit.
