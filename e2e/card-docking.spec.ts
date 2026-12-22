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

  // A short drag snaps straight back: the right card slides under, so the drop lands on its left edge.
  const grip = await box(editor.getByRole('button', { name: /^Move / }));
  await page.mouse.move(grip.x + 20, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + 50, grip.y + grip.height / 2 + 30, { steps: 6 });
  await expect(page.locator('.dock-preview')).toBeVisible();
  await page.mouse.up();
  await expect(floating(editor)).not.toHaveClass(/is-floating/);
  expect((await box(editor)).x + 1).toBeLessThan((await box(notes)).x);

  // A keyboard nudge floats it (nudges never dock); Return puts it back on the left at its shape.
  await editor.getByRole('button', { name: /^Move / }).focus();
  await page.keyboard.press('ArrowRight');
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

test('the Arrange menu is on workspace cards but not in writing focus', async ({ page, projectId }, info) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  const editor = page.locator('.pane-editor');
  await expect(editor.getByRole('button', { name: /^Arrange / })).toBeVisible();
  // On the narrow Muse column the whole menu stays on screen.
  await page.locator('.pane-agent').getByRole('button', { name: /^Arrange / }).click();
  for (const item of await page.getByRole('menu', { name: 'Card placement' }).getByRole('menuitemradio').all()) await expect(item).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath('arrange-muse.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await page.locator('.pane-editor textarea.draft').focus();
  await page.keyboard.press('Alt+Shift+F');
  await expect(editor).toHaveClass(/is-writing-focus/);
  await expect(editor.getByRole('button', { name: /^Arrange / })).toHaveCount(0);
});

test('two floating side-by-side cards return in the video order and keep their places', async ({ page, projectId }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  const editor = page.locator('.pane-editor');
  const notes = page.locator('.pane-notes');
  const title = async (pane: Locator) => (await pane.getByRole('button', { name: /^Move / }).getAttribute('aria-label'))!.replace(/^Move /, '');
  await arrange(page, editor, await title(editor), 'Left half');
  await arrange(page, notes, await title(notes), 'Right half');
  for (const pane of [editor, notes]) {
    await pane.getByRole('button', { name: /^Move / }).focus();
    await page.keyboard.press('ArrowDown');
    await expect(floating(pane)).toHaveClass(/is-floating/);
  }
  await notes.getByRole('button', { name: 'Return to layout', exact: true }).click();
  await editor.getByRole('button', { name: 'Return to layout', exact: true }).click();
  await expect(floating(editor)).not.toHaveClass(/is-floating/);
  const left = await box(editor);
  const right = await box(notes);
  expect(Math.abs(left.y - right.y)).toBeLessThan(4);
  expect(left.x + left.width).toBeLessThanOrEqual(right.x);
});

test('a lone card that filled the desk still fills it after Return and a wider window', async ({ page, projectId }) => {
  await page.setViewportSize({ width: 1300, height: 900 });
  const editor = page.locator('.pane-editor');
  await page.locator('.pane-notes').getByRole('button', { name: 'Minimize' }).click();
  await editor.getByRole('button', { name: /^Move / }).focus();
  await page.keyboard.press('ArrowDown');
  await editor.getByRole('button', { name: 'Return to layout', exact: true }).click();
  await page.setViewportSize({ width: 1600, height: 900 });
  const main = (await page.locator('.region-main').boundingBox())!;
  await expect.poll(async () => Math.round((await box(editor)).width)).toBe(Math.round(main.width));
});

test('the Arrange menu opens above the card body (Plot Through-line toolbar)', async ({ page, projectId }) => {
  await page.setViewportSize({ width: 1500, height: 1000 });
  await page.getByRole('button', { name: /^Plot Outline / }).click();
  const plot = page.locator('.pane-plot');
  await plot.getByRole('button', { name: 'Restore Plot Through-line to workspace', exact: true }).click();
  await plot.getByRole('button', { name: /^Arrange / }).click();
  const menu = page.getByRole('menu', { name: 'Card placement' });
  for (const item of await menu.getByRole('menuitemradio').all()) {
    const b = (await item.boundingBox())!;
    const onTop = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('[role="menuitemradio"]') !== null, [b.x + b.width / 2, b.y + b.height / 2]);
    expect(onTop).toBe(true);
  }
});
