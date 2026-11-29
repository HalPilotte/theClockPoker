import type { Page } from '@playwright/test';
import { assertNotBlank, expect, releaseReviewShot, test } from './harness.js';

async function pinDialog(session: { context: { pages(): Page[] } }): Promise<Page> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const found = session.context.pages().find((page) => page.url().includes('pin.html') && !page.isClosed());
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('PIN dialog did not open');
}

test('bug-save-session', async ({ app }) => {
  const control = app.page('/control');
  await control.goto(`http://127.0.0.1:${app.ports.local}/setup`);
  await expect(control.getByTestId('setup-heading')).toBeVisible();
  await expect(control.locator('#list')).toBeEmpty();
  await control.locator('#name').fill('Synthetic Session');
  await control.locator('#start').fill('00:00');
  await control.locator('#end').fill('23:59');
  await control.locator('#interval').fill('60');
  await control.locator('#payout').fill('10');
  await control.getByRole('button', { name: 'Save session' }).click();
  await expect(control.locator('#error')).toHaveText('A staff PIN must be set.');
  await expect(control.getByRole('button', { name: 'Set staff PIN' })).toBeVisible();
  await expect(control.locator('#list')).toBeEmpty();

  await control.getByRole('button', { name: 'Set staff PIN' }).click();
  const dialog = await pinDialog(app);
  await expect(dialog.getByRole('heading', { name: 'Set / Change Staff PIN' })).toBeVisible({ timeout: 5000 });
  await dialog.locator('#entry').fill('1357');
  await dialog.locator('#confirm').fill('1357');
  await dialog.getByRole('button', { name: 'Save PIN' }).click();
  await expect(dialog.locator('#note')).toHaveText('PIN saved. Sign in again on the Controller.');
  assertNotBlank(await app.shoot(dialog), 'Set / Change Staff PIN');
  await dialog.close();

  await control.goto(`http://127.0.0.1:${app.ports.local}/control`);
  await control.locator('#pin').fill('1357');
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
  await expect(control.locator('#error')).toHaveText('');
  await expect(control.locator('#list')).toContainText('Synthetic Session');
  await expect(control.locator('#list')).toContainText('$10');
  await control.getByRole('button', { name: 'Edit', exact: true }).click();
  await control.locator('#payout').fill('11');
  await control.getByRole('button', { name: 'Save session' }).click();
  await expect(control.locator('#list')).toContainText('$11');

  await app.relaunch('bug-save-relaunch');
  const again = app.page('/control');
  await again.locator('#pin').fill('1357');
  await again.getByRole('button', { name: 'Unlock' }).click();
  await expect(again.locator('#confirm')).toBeVisible();
  await again.locator('a[href="/setup"]').click();
  await expect(again.locator('#name')).toBeVisible();
  await expect(again.locator('#list')).toContainText('Synthetic Session');
  await expect(again.locator('#list')).toContainText('$11');
  await releaseReviewShot(again, '03-high-hand-setup-saved.png');
});
