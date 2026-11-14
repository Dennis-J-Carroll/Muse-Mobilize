import { test, expect } from './fixtures';
import type { Locator, Page } from '@playwright/test';

const box = async (locator: Locator) => (await locator.boundingBox())!;
const floating = (pane: Locator) => pane.locator('..');

async function arrange(page: Page, pane: Locator, title: string, choice: string) {
  await pane.getByRole('button', { name: `Arrange ${title}`, exact: true }).click();
  await page.getByRole('menu', { name: 'Card placement' }).getByRole('menuitemradio', { name: choice, exact: true }).click();
}

test('Arrange docks workspace cards side by side; Return to layout keeps them there (screencast case)', async ({ page, projectId }, info) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  const editor = page.locator('.pane-editor');
  const notes = page.locator('.pane-notes');
  const editorTitle = (await editor.getByRole('button', { name: /^Move / }).getAttribute('aria-label'))!.replace(/^Move /, '');
  const notesTitle = (await notes.getByRole('button', { name: /^Move / }).getAttribute('aria-label'))!.replace(/^Move /, '');
  await arrange(page, editor, editorTitle, 'Left half');
  await arrange(page, notes, notesTitle, 'Right half');
  const left = await box(editor);
  const right = await box(notes);
  expect(Math.abs(left.y - right.y)).toBeLessThan(4);
  expect(left.x + left.width).toBeLessThanOrEqual(right.x);

  // Float the left card by dragging it to open desk below the row, then Return: it clicks back at its shape, beside the other.
  const grip = await box(editor.getByRole('button', { name: /^Move / }));
  await page.mouse.move(grip.x + 20, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x - 300, left.y + left.height + 60, { steps: 6 });
  await page.mouse.up();
  await expect(floating(editor)).toHaveClass(/is-floating/);
  await editor.getByRole('button', { name: 'Return to layout', exact: true }).click();
  await expect(floating(editor)).not.toHaveClass(/is-floating/);
  const back = await box(editor);
  expect(Math.abs(back.width - left.width)).toBeLessThan(2);
  expect(Math.abs(back.y - right.y)).toBeLessThan(4);
  expect(back.x + back.width).toBeLessThanOrEqual((await box(notes)).x);
  await page.screenshot({ path: info.outputPath('side-by-side.png'), animations: 'disabled' });
});

test('a card dropped on the edge of a docked card docks beside it; the neighbour grows back when it leaves', async ({ page, projectId }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  const editor = page.locator('.pane-editor');
  const notes = page.locator('.pane-notes');
  // Float Notes with a keyboard nudge (nudges never dock), then drag it onto Chapter One's right edge.
  await notes.getByRole('button', { name: /^Move / }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(floating(notes)).toHaveClass(/is-floating/);
  const full = await box(editor);
  const grip = await box(notes.getByRole('button', { name: /^Move / }));
  await page.mouse.move(grip.x + 20, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(full.x + full.width - 30, full.y + 200, { steps: 10 });
  await expect(page.locator('.dock-preview')).toBeVisible();
  await page.mouse.up();
  await expect(page.locator('.dock-preview')).toHaveCount(0);
  await expect(floating(notes)).not.toHaveClass(/is-floating/);
  const shared = await box(editor);
  const beside = await box(notes);
  expect(shared.width).toBeLessThan(full.width - 300);
  expect(Math.abs(shared.y - beside.y)).toBeLessThan(4);
  expect(beside.x).toBeGreaterThan(shared.x);

  // Park Notes in Tools: Chapter One takes the whole row again (its shared width was never stored).
  await notes.getByRole('button', { name: 'Minimize' }).click();
  await expect.poll(async () => Math.round((await box(editor)).width)).toBe(Math.round(full.width));

  // The middle of a card is not a dock zone: dropping there leaves the card floating.
  await page.getByRole('button', { name: 'Open tool drawer', exact: true }).click();
  await page.getByRole('button', { name: /^Restore .* to workspace$/ }).first().click();
  await notes.getByRole('button', { name: /^Move / }).focus();
  await page.keyboard.press('ArrowDown');
  const grip2 = await box(notes.getByRole('button', { name: /^Move / }));
  const middle = await box(editor);
  await page.mouse.move(grip2.x + 20, grip2.y + grip2.height / 2);
  await page.mouse.down();
  await page.mouse.move(middle.x + middle.width / 2, middle.y + 150, { steps: 8 });
  await expect(page.locator('.dock-preview')).toHaveCount(0);
  await page.mouse.up();
  await expect(floating(notes)).toHaveClass(/is-floating/);
});

test('the Arrange menu is on workspace cards but not in writing focus', async ({ page, projectId }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  const editor = page.locator('.pane-editor');
  await expect(editor.getByRole('button', { name: /^Arrange / })).toBeVisible();
  await page.locator('.pane-editor textarea.draft').focus();
  await page.keyboard.press('Alt+Shift+F');
  await expect(editor).toHaveClass(/is-writing-focus/);
  await expect(editor.getByRole('button', { name: /^Arrange / })).toHaveCount(0);
});
