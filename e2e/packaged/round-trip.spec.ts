import { chromium } from '@playwright/test';
import { expect, test } from './harness.js';

test('controller round trip updates the display', async ({ app }) => {
  const pin = await app.openMenu('Security', 'Set / Change Staff PIN');
  await pin.locator('#entry').fill('2468');
  await pin.locator('#confirm').fill('2468');
  await pin.getByRole('button', { name: 'Save PIN' }).click();
  await expect(pin.locator('#note')).toHaveText('PIN saved. Sign in again on the Controller.');
  await pin.close();

  const control = app.page('/control');
  await control.goto(`http://127.0.0.1:${app.ports.local}/control`);
  await control.locator('#pin').fill('2468');
  await control.getByRole('button', { name: 'Unlock' }).click();
  await expect(control.locator('#confirm')).toBeVisible();
  await control.locator('a[href="/setup"]').click();
  await expect(control.locator('#name')).toBeVisible();
  await control.locator('#name').fill('Synthetic Session');
  await control.locator('#start').fill('00:00');
  await control.locator('#end').fill('23:59');
  await control.locator('#interval').fill('60');
  await control.locator('#payout').fill('10');
  await control.getByRole('button', { name: 'Save session' }).click();
  await expect(control.locator('#list')).toContainText('Synthetic Session');

  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.route('**/*', (route) => {
    const host = new URL(route.request().url()).hostname;
    if (host !== '127.0.0.1') return route.abort();
    return route.continue();
  });
  try {
    await page.goto(`http://127.0.0.1:${app.ports.local}/control`);
    await page.locator('#pin').fill('2468');
    await page.getByRole('button', { name: 'Unlock' }).click();
    for (const rank of ['A', 'K', 'Q', 'J', 'T']) {
      await page.getByRole('button', { name: rank, exact: true }).click();
    }
    await page.locator('#table').fill('12');
    await page.locator('#confirm').click();
    const display = app.page('/display');
    await expect(display.locator('#hand .rank')).toHaveText(['A', 'K', 'Q', 'J', 'T']);
    await expect(display.locator('#table')).toHaveText('12');
  } finally {
    await browser.close();
  }
});
