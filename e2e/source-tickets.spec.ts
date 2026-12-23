import { test, expect, openTool } from './fixtures';

async function openNotesBoard(page: import('@playwright/test').Page) {
  await page.locator('.cards').getByRole('button', { name: /^Story Idea\b/ }).click();
  await page.getByRole('menu').getByRole('button', { name: 'Notes Board' }).click();
}

const words = (n: number) => Array.from({ length: n }, () => 'lore').join(' ');
const COMPENDIUM = [
  'PART I: THE HOUSES', '',
  '1\\. House Varek — Full Lore Entry', '', words(300), '',
  '2\\. House Lorne', '', `Grey banners over the fen. ${words(20)}`, '',
  '3\\. House Akkar', '', words(260), '',
  '4\\. House Maren', '', words(240),
].join('\n');

test('source gate: Muse reads the whole source, suggests a ticket the writer accepts, and the ticket goes out and comes back', async ({ page, request, projectId }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1500, height: 1000 });
  const imported = await request.post(`/api/projects/${projectId}/sources`, { data: { name: 'compendium.md', data: Buffer.from(COMPENDIUM).toString('base64') } });
  expect(imported.ok()).toBeTruthy();

  // Gate: open the source and attach it to Muse.
  await openTool(page, 'Sources');
  await page.getByRole('button', { name: /^compendium/ }).click();
  const asks: any[] = [];
  page.on('request', (req) => { if (req.url().endsWith('/ask')) asks.push(req.postDataJSON()); });
  await page.getByRole('button', { name: 'Ask Muse about this source', exact: true }).click();
  const conversation = page.getByRole('region', { name: 'Muse conversation', exact: true });
  const attached = conversation.getByRole('region', { name: 'Attached to this conversation', exact: true });
  await expect(attached).toContainText('Source: compendium');
  await expect(attached).toContainText('Whole document sent to mock');

  // Empty Ask asks for ripe threads; the reply names the thin section.
  await conversation.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(conversation.locator('.run-text').getByText(/Muse \(mock\) on “House Lorne”/)).toBeVisible();
  expect(asks[0].focus.sourceId).toBeTruthy();
  expect(asks[0].question).toMatch(/thinnest subjects/);
  expect(asks[0].history).toEqual([]);

  // A suggestion is not saved until the writer adds it; it lands as a note on the source, not as a ticket.
  const suggestion = conversation.getByRole('region', { name: 'Suggested ticket: Explore House Lorne', exact: true });
  await expect(suggestion).toContainText('Suggested ticket · not saved');
  await suggestion.getByRole('button', { name: 'Edit', exact: true }).click();
  await suggestion.getByLabel('Assignment').fill('Explore House Lorne and the fen');
  await suggestion.getByRole('button', { name: 'Add to Notes Board', exact: true }).click();
  await expect(conversation.getByText('Added to the Notes Board: Explore House Lorne and the fen.')).toBeVisible();
  expect((await (await request.get(`/api/projects/${projectId}/tickets`)).json()).tickets).toEqual([]);
  const [sourceNote] = (await (await request.get(`/api/projects/${projectId}/threads`)).json()).threads;
  expect(sourceNote.target.kind).toBe('source');
  expect(sourceNote.messages[0].text).toMatch(/^Explore House Lorne and the fen/);
  expect(sourceNote.messages[0].text).toContain('House Lorne');

  // A follow-up carries the earlier exchange.
  await conversation.getByRole('textbox', { name: 'Ask Muse', exact: true }).fill('Dig into that one.');
  await conversation.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(conversation.locator('.run-text').getByText(/Picking up from what we said before/)).toBeVisible();
  expect(asks[1].history).toHaveLength(1);
  await conversation.getByRole('button', { name: 'Remove source compendium', exact: true }).click();
  await expect(attached).toBeHidden();
  await page.keyboard.press('Escape');

  // The Board bundles notes into a ticket; bundled notes leave the Board.
  await openNotesBoard(page);
  const board = page.locator('.threads-board');
  await board.getByRole('navigation', { name: 'Filter notes' }).getByRole('button', { name: 'All', exact: true }).click();
  await board.getByRole('list', { name: 'Notes' }).locator('.board-note').filter({ hasText: 'compendium' }).getByRole('button', { name: 'Open card', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Ask Muse about this source', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close notes', exact: true }).click();
  await openNotesBoard(page);
  await board.getByRole('navigation', { name: 'Filter notes' }).getByRole('button', { name: 'All', exact: true }).click();
  await board.getByRole('checkbox', { name: 'Select note on compendium' }).check();
  await board.getByRole('button', { name: 'Make ticket (1)', exact: true }).click();
  await board.getByLabel('Assignment').fill('Explore House Lorne and the fen');
  await board.getByRole('button', { name: 'Create ticket', exact: true }).click();
  await expect(board.getByRole('list', { name: 'Notes' })).toHaveCount(0);
  const saved = (await (await request.get(`/api/projects/${projectId}/tickets`)).json()).tickets;
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ title: 'Explore House Lorne and the fen', origin: 'writer', status: 'open' });

  // The ticket holds the note; Muse sees it when working on the ticket.
  await openTool(page, 'Tickets');
  await page.getByRole('button', { name: /Explore House Lorne and the fen/ }).click();
  const held = page.getByRole('region', { name: 'Notes in this ticket' });
  await expect(held).toContainText('Notes (1)');
  await expect(held).toContainText('compendium');

  // Out: export marks the ticket Out and carries the note; the note can no longer go back.
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('explore-house-lorne-and-the-fen.md');
  expect(await (await import('node:fs/promises')).readFile((await file.path())!, 'utf8')).toMatch(/## Notes[\s\S]*House Lorne/);
  await expect(page.locator('.ticket-editor .tickets-head .ticket-status')).toHaveText('Out');
  await expect(held.getByRole('button', { name: 'Back to Board' })).toHaveCount(0);

  // In: a returned file goes through Sources and marks the ticket Returned.
  await page.getByLabel('Choose returned file').setInputFiles({ name: 'lorne-notebook.md', mimeType: 'text/markdown', buffer: Buffer.from('# Lorne notebook\n\nThe grey banners hide a debt to House Varek.\n') });
  await expect(page.getByRole('list', { name: 'Returned files' })).toContainText('lorne-notebook');
  await expect(page.locator('.ticket-editor .tickets-head .ticket-status')).toHaveText('Returned');
  const sources = (await (await request.get(`/api/projects/${projectId}/sources`)).json()).sources;
  expect(sources.map((s: { title: string; classification: string }) => [s.title, s.classification])).toContainEqual(['lorne-notebook', 'notes']);

  // Back to Muse with the ticket: the reply responds to the returned file and the ticket remembers it.
  await page.getByRole('button', { name: 'Work on with Muse', exact: true }).click();
  await expect(attached).toContainText('Ticket: Explore House Lorne and the fen');
  await conversation.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(conversation.locator('.run-text').getByText(/Muse \(mock\) on your returned file “lorne-notebook”/)).toBeVisible();
  expect(asks[2].focus).toEqual({ ticketId: saved[0].id });
  await expect.poll(async () => (await (await request.get(`/api/projects/${projectId}/tickets`)).json()).tickets[0].log.length).toBe(1);

  // Ticket writes stay out of saved-change history; moving notes in or out is undoable like other note edits.
  await page.keyboard.press('Escape');
  await expect(conversation).toBeHidden();
  await page.getByRole('button', { name: 'Undo saved change', exact: true }).click();
  await expect.poll(async () => (await (await request.get(`/api/projects/${projectId}/sources`)).json()).sources.map((x: { title: string }) => x.title)).not.toContain('lorne-notebook');
  await expect(page.getByText(/changed elsewhere/)).toHaveCount(0);
  expect((await (await request.get(`/api/projects/${projectId}/tickets`)).json()).tickets[0].log).toHaveLength(1);
  // Undo once more reverses the bundling itself, even after the ticket went out: the note returns to the Board.
  await page.getByRole('button', { name: 'Undo saved change', exact: true }).click();
  await expect(page.getByText(/changed elsewhere/)).toHaveCount(0);
  await expect.poll(async () => (await (await request.get(`/api/projects/${projectId}/threads`)).json()).threads[0].ticketId).toBeUndefined();
});

test('a source note opens its source when the Sources pane is not mounted yet', async ({ page, request, projectId }) => {
  const imported = await request.post(`/api/projects/${projectId}/sources`, { data: { name: 'lonely-lantern.md', data: Buffer.from('# Lantern\n\nThe gate creaks.').toString('base64') } });
  expect(imported.ok()).toBeTruthy();
  const { source } = await imported.json();
  expect((await request.post(`/api/projects/${projectId}/threads`, { data: { target: { kind: 'source', id: source.id }, text: 'Light this lantern.' } })).ok()).toBeTruthy();
  // Load the source list, then close the pane: the note must open it again from the pending id.
  await openTool(page, 'Sources');
  await expect(page.getByRole('heading', { name: 'lonely-lantern', exact: true })).toBeVisible();
  await page.locator('.pane-sources .pane-close').click();
  await expect(page.locator('.pane-sources')).toHaveCount(0);
  await openNotesBoard(page);
  const board = page.locator('.threads-board');
  await board.getByRole('navigation', { name: 'Filter notes' }).getByRole('button', { name: 'All', exact: true }).click();
  await board.getByRole('list', { name: 'Notes' }).locator('.board-note').filter({ hasText: 'lonely-lantern' }).getByRole('button', { name: 'Open card', exact: true }).click();
  await expect(page.getByRole('button', { name: '← All sources', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'lonely-lantern', exact: true })).toBeVisible();
});

test('tickets: notes bundle on the Board, come back while open, and go to trash with a deleted ticket', async ({ page, request, projectId }) => {
  await page.setViewportSize({ width: 1300, height: 900 });
  const { project } = await (await request.get(`/api/projects/${projectId}`)).json();
  const target = { kind: 'document', id: project.documents[0].id };
  for (const text of ['Saras was fostered?', 'Moon rites and the family', 'Unrelated idea']) {
    expect((await request.post(`/api/projects/${projectId}/threads`, { data: { target, text } })).ok()).toBeTruthy();
  }
  await openTool(page, 'Tickets');
  await expect(page.getByText(/No tickets yet. Select notes on the Notes Board/)).toBeVisible();
  await expect(page.getByRole('button', { name: '+ New ticket' })).toHaveCount(0);

  await openNotesBoard(page);
  const board = page.locator('.threads-board');
  await board.getByRole('navigation', { name: 'Filter notes' }).getByRole('button', { name: 'All', exact: true }).click();
  const notes = board.getByRole('list', { name: 'Notes' });
  await expect(notes.locator('.board-note')).toHaveCount(3);
  await notes.locator('.board-note').filter({ hasText: 'Saras was fostered?' }).getByRole('checkbox').check();
  await notes.locator('.board-note').filter({ hasText: 'Moon rites' }).getByRole('checkbox').check();
  await board.getByRole('button', { name: 'Make ticket (2)', exact: true }).click();
  await board.getByLabel('Assignment').fill('Explore the Omorrii lore and Saras’s connection');
  await board.getByRole('button', { name: 'Create ticket', exact: true }).click();
  await expect(notes.locator('.board-note')).toHaveCount(1);
  await expect(notes).toContainText('Unrelated idea');

  await openTool(page, 'Tickets');
  await expect(page.getByRole('button', { name: /Explore the Omorrii lore/ })).toContainText('2 notes');
  await page.getByRole('button', { name: /Explore the Omorrii lore/ }).click();
  await page.getByLabel(/Current threads/).fill('Saras\nCheliaous moon rites');
  await page.getByRole('button', { name: 'Save ticket', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save ticket', exact: true })).toBeDisabled();
  const [ticket] = (await (await request.get(`/api/projects/${projectId}/tickets`)).json()).tickets;
  expect(ticket.subjects).toEqual(['Saras', 'Cheliaous moon rites']);

  // Pull one note back while the ticket is open.
  const held = page.getByRole('region', { name: 'Notes in this ticket' });
  await held.locator('.board-note').filter({ hasText: 'Moon rites' }).getByRole('button', { name: 'Back to Board' }).click();
  await expect(held).toContainText('Notes (1)');
  await openNotesBoard(page);
  await board.getByRole('navigation', { name: 'Filter notes' }).getByRole('button', { name: 'All', exact: true }).click();
  await expect(notes.locator('.board-note')).toHaveCount(2);

  // A returned file stays in Sources; deleting the ticket sends its note to the Board's trash.
  await openTool(page, 'Tickets');
  await page.getByLabel('Choose returned file').setInputFiles({ name: 'saras.txt', mimeType: 'text/plain', buffer: Buffer.from('Saras was fostered in the moon court.') });
  await expect(page.getByRole('list', { name: 'Returned files' })).toContainText('saras');
  page.once('dialog', (dialog) => { expect(dialog.message()).toContain('Its note goes to the Notes Board trash.'); void dialog.accept(); });
  await page.getByRole('button', { name: 'Delete ticket…', exact: true }).click();
  await expect(page.getByText(/No tickets yet/)).toBeVisible();
  const sources = (await (await request.get(`/api/projects/${projectId}/sources`)).json()).sources;
  expect(sources.map((s: { title: string }) => s.title)).toContain('saras');
  await openNotesBoard(page);
  await board.getByRole('navigation', { name: 'Filter notes' }).getByRole('button', { name: 'Trash', exact: true }).click();
  await expect(notes).toContainText('Saras was fostered?');

  // Undoing the delete brings the note back; its ticket is gone, so it is on the Board and editable again.
  await page.getByRole('button', { name: 'Undo saved change', exact: true }).click();
  await expect(page.getByText(/changed elsewhere/)).toHaveCount(0);
  await expect(board.getByText('Trash is empty.')).toBeVisible();
  await board.getByRole('navigation', { name: 'Filter notes' }).getByRole('button', { name: 'All', exact: true }).click();
  const back = notes.locator('.board-note').filter({ hasText: 'Saras was fostered?' });
  await back.getByRole('button', { name: 'Edit', exact: true }).click();
  await board.getByLabel('Edit note').fill('Saras was fostered, then returned.');
  await board.locator('.board-message.is-editing').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(notes).toContainText('Saras was fostered, then returned.');
});
