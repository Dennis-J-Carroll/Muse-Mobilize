# Notes become tickets

Date: 2026-11-14. Status: approach approved by the writer in conversation; this doc records it.

## Intent

The writer's drawing: every card feeds the manuscript; Notes and Tickets sit in the same ring;
#tags and #links are the glue; Tickets are the only door out (export) and back in (import).

The flow the writer settled:

```
anywhere ─► Note ─► Notes Board ─┬─► card edit ─► manuscript
                                 └─► Ticket (holds many notes) ─► export ─► … ─► import
                                                                              │
                      Sources ◄── returned file ◄─────────────────────────────┘
                         └─► new notes from it ─► Board
```

- A note can be made from anywhere and always lands on the Notes Board.
- Notes can become anything. Tickets never become notes: a ticket only goes out, comes back,
  and appends to or edits project files.
- Tickets are built on the Board by bundling notes: 23 notes make 2 tickets (13 + 10), not 23.

## Goals

1. On the Board, select notes and make a ticket from them, or add them to an open ticket.
2. Notes in a ticket leave the Board and appear inside the ticket (Tickets area), and in its export.
3. While a ticket is still Open (not gone out), a note can be pulled back to the Board.
4. Deleting a ticket sends its notes to the Board's trash (recoverable). Closing a ticket keeps its
   notes readable inside it.
5. A ticket shows the combined #tags of its notes (tickets get tags without a second tag system).
6. Muse's source suggestions drop a note on the Board instead of offering a ready ticket, so every
   ticket goes through the Board.
7. Sources can carry notes (needed for 6; first step of "a note from anywhere").

## Non-goals (this slice)

- Notes on Dialogue, Premise, conversation replies, or free-standing notes with no card. Later slice.
- Turning a returned file back into notes automatically. The writer makes notes from the Source.
- Workspace card docking and the four-square placement menu (separate approved design, next).

## Anti-goals

- Muse creating tickets on its own. Muse suggests; the writer bundles.
- A second copy of note text that can drift from the note.

## Approach (chosen: A)

**A. Notes stay notes; the ticket claims them.** A note gets `ticketId`. The ticket's notes are
`threads.filter(t => t.ticketId === ticket.id)`; the ticket stores no note ids, so there is one
source of truth. Reuses note storage, trash, tags and links.

B (rejected): copy note text into the ticket and delete the note. Two copies drift; pulling back
must rebuild notes and can lose tags/links; more code.

Internal rename: `Ticket.threads` (subjects like "House Lorne") becomes `Ticket.subjects` in
TypeScript, so it is not confused with notes (which the code calls threads). On disk the key stays
`threads`, so an older build reading the same project keeps it. The visible label stays
"Current threads".

## Design

### Data
- `Thread.ticketId?: string`.
- `Ticket.subjects: string[]` (was `threads`); `TicketDraft.subjects`, `TicketSuggestion.subjects`.
  Read from disk as `threads`, written to disk as `threads`. Model-facing protocol unchanged.
- **One definition of "claimed"** (shared): `ticketId` set AND that ticket exists. Server refusals,
  the Board, the card popover and the passage list all use it. A `ticketId` naming a deleted ticket
  (e.g. after an undo) is unclaimed everywhere.
- `ConnectionTarget.kind` gains `'source'`; `requireTarget` checks the source exists.

### Server
- `claimThreads(dir, ids, ticketId, liveTicketIds)`: every id exists, is not trashed, not
  claimed by another live ticket. Sets `ticketId`, touches `updatedAt`.
- `releaseThread(dir, id)`: clears `ticketId`.
- Routes (thread writes go through `threadWrite`, so they are undoable like other note edits):
  - `POST /tickets/from-notes {title, noteIds}`: creates the ticket, then claims; if the claim
    fails the new ticket is deleted and the error returned.
  - `POST /tickets/:id/notes {noteIds}`: ticket must be `open`.
  - `DELETE /tickets/:id/notes/:noteId`: ticket must be `open`.
  - `DELETE /tickets/:id`: trashes its notes and clears their `ticketId` first, then deletes.
- Note writes refused while claimed: trash, combine, edit, reply, connections ("Pull this note back
  to the Board first"). Reading is fine.
- Export and "Work on with Muse" share one renderer: `ticketToMarkdown` takes the ticket's notes
  and adds a "Notes" section (quoted passage if any, each message, #tags). `focus.ts` passes the
  claimed notes too, so Muse sees what the ticket holds.

### Web
- Board: claimed notes are hidden in every filter. A note whose `ticketId` names no existing ticket
  (e.g. after an undo) shows normally. Board loads tickets for this.
- Board toolbar: with notes selected, "Make ticket (N)" asks for the assignment and opens the new
  ticket; "Add to ticket ▾" lists Open tickets.
- Ticket page: "Notes (N)" section, each note read-only, card name, tags; "Back to Board" while
  Open. Header shows combined #tags.
- Card notes popover and passage list hide claimed notes and say "N notes on this card are in
  tickets". Claimed notes are read-only; to change one, pull it back to the Board.
- Tickets list: "+ New ticket" is removed (as agreed: tickets are built on the Board). Empty state
  points to the Board.
- Muse suggestion card: primary button "Add to Notes Board" creates one note on the source the run
  was asked with (from the run, not the live attachment; disabled if that source is gone). Text is
  assignment, wants, quotes, subjects and questions, trimmed to `THREAD_TEXT_MAX`. Edit/Dismiss stay.
- Source viewer gets the notes button; Board's "Open card" opens the source.

## Compatibility
- The Tester-09 checkout runs the older build against the same `~/MuseProjects`. Its note store
  rejects unknown target kinds, so a note on a Source would make its notes unreadable there. Update
  Tester-09 before using source notes in real projects. Tests use their own temp workspace.

## Builder's calls (marked)
- Adding notes to a ticket is allowed only while it is Open, matching pull-back.
- Delete-ticket confirm text: "Its N notes go to the Notes Board trash."
- Undo of a claim simply releases the notes; undo after a ticket delete can leave a dangling
  `ticketId`, which the Board treats as unclaimed.
