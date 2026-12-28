import type { Page } from '@playwright/test';
import { test, expect, openTool, png } from './fixtures';

async function asBeta(page: Page) {
  await page.route('**/api/settings', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    Object.assign(body.settings, { trial: true, trialSetup: false, vortexEditor: false,
      beta: { feedbackUrl: 'https://feedback.example/form', privacyUrl: 'https://privacy.example/' } });
    await route.fulfill({ response, json: body });
  });
  await page.reload();
}

async function pinImage(page: Page) {
  await openTool(page, 'References');
  await page.getByRole('button', { name: '+ Pin reference', exact: true }).click();
  await page.getByLabel('Title', { exact: true }).fill('Harbour');
  await page.getByLabel('Choose images').setInputFiles(png);
  await page.getByRole('button', { name: 'Pin to board', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Harbour', exact: true })).toBeVisible();
}

test('a beta copy explains itself, links out, and hides the missing Vortex editor', async ({ page, projectId }) => {
  void projectId;
  await asBeta(page);
  await page.getByRole('button', { name: 'Model settings' }).click();
  const panel = page.getByRole('dialog', { name: 'MM-beta' });
  await expect(panel).toContainText('sends the relevant story text to Google');
  await expect(panel.getByRole('link', { name: 'Send feedback' })).toHaveAttribute('href', 'https://feedback.example/form');
  await expect(panel.getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', 'https://privacy.example/');
  await panel.getByRole('button', { name: 'Close settings' }).click();
  await pinImage(page);
  await expect(page.getByRole('link', { name: 'Edit Harbour in Vortex' })).toHaveCount(0);
});

test('an ordinary copy keeps normal settings', async ({ page, projectId }) => {
  void projectId;
  await page.getByRole('button', { name: 'Model settings' }).click();
  await expect(page.getByRole('dialog', { name: 'MM-beta' })).toHaveCount(0);
  await expect(page.locator('#settings-title')).toBeVisible();
});

test('a server with the Vortex editor still offers it', async ({ page, projectId }) => {
  void projectId;
  await page.route('**/api/settings', async (route) => {
    const response = await route.fetch(); const body = await response.json();
    body.settings.vortexEditor = true;
    await route.fulfill({ response, json: body });
  });
  await page.reload();
  await pinImage(page);
  await expect(page.getByRole('link', { name: 'Edit Harbour in Vortex' })).toBeVisible();
});
