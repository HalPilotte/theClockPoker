import { dismissDialog, finishSuccess, successNote } from './dialog-lifecycle.js';
import { assertNotBlank, bridge, expect, test } from './harness.js';

async function savePin(page: import('@playwright/test').Page, first: string, second: string): Promise<void> {
  await page.locator('#entry').fill(first);
  await page.locator('#confirm').fill(second);
  await page.getByRole('button', { name: 'Save PIN' }).click();
}

test('security pin set change and login', async ({ app }) => {
  const pin = await app.openMenu('Security', 'Set / Change Staff PIN');
  await expect(pin.getByRole('heading', { name: 'Set / Change Staff PIN' })).toBeVisible({ timeout: 5000 });
  await expect(pin.locator('#entry')).toBeVisible();
  await expect(pin.locator('#confirm')).toBeVisible();
  expect((await bridge(pin)).pinSet).toBe('function');
  await savePin(pin, '1357', '1357');
  await expect(pin.locator('#note')).toHaveText(successNote('pin'));
  await expect(pin.locator('#entry')).toHaveValue('');
  assertNotBlank(await app.shoot(pin), 'Set / Change Staff PIN');
  await finishSuccess(pin, successNote('pin'), 'click');

  const changed = await app.openMenu('Security', 'Set / Change Staff PIN');
  await savePin(changed, '2468', '2468');
  await finishSuccess(changed, successNote('pin'), 'click');

  const mismatch = await app.openMenu('Security', 'Set / Change Staff PIN');
  await savePin(mismatch, '2468', '2469');
  await expect(mismatch.locator('#note')).toHaveText('Those entries do not match.');
  await dismissDialog(mismatch, 'cancel');

  const trivial = await app.openMenu('Security', 'Set / Change Staff PIN');
  await savePin(trivial, '1234', '1234');
  await expect(trivial.locator('#note')).toHaveText('Use 4 to 12 digits that are not all the same or a straight run.');
  await dismissDialog(trivial, 'cancel');

  const control = app.page('/control');
  await control.goto(`http://127.0.0.1:${app.ports.local}/control`);
  await control.locator('#pin').fill('1357');
  await control.getByRole('button', { name: 'Unlock' }).click();
  await expect(control.locator('#pin-error')).toHaveText('Wrong PIN');
  await expect(control.locator('#app')).toBeHidden();
  await control.locator('#pin').fill('2468');
  await control.getByRole('button', { name: 'Unlock' }).click();
  await expect(control.locator('#confirm')).toBeVisible();
  expect((await bridge(control)).getTunnelStatus).toBe('function');
});
