import type { Page } from '@playwright/test';
import {
  dismissDialog,
  expectControllerFocused,
  expectUnlock,
  finishSuccess,
  PIN,
  PIN2,
  type SuccessHow,
  successNote,
} from './dialog-lifecycle.js';
import { expect, test, type AppSession } from './harness.js';

async function savePin(page: Page, first: string, second: string): Promise<void> {
  await page.locator('#entry').fill(first);
  await page.locator('#confirm').fill(second);
  await page.getByRole('button', { name: 'Save PIN' }).click();
}

test('bug-dialog-close-after-success', async ({ app }) => {
  test.setTimeout(180_000);

  let pin = await app.openMenu('Security', 'Set / Change Staff PIN');
  await savePin(pin, PIN, PIN);
  await finishSuccess(pin, successNote('pin'), 'click');
  await expectUnlock(app, PIN);

  pin = await app.openMenu('Security', 'Set / Change Staff PIN');
  await savePin(pin, PIN2, PIN2);
  await finishSuccess(pin, successNote('pin'), 'enter');
  await expectUnlock(app, PIN2);

  pin = await app.openMenu('Security', 'Set / Change Staff PIN');
  await savePin(pin, PIN2, '2469');
  await expect(pin.locator('#note')).toHaveText('Those entries do not match.');
  expect(pin.isClosed()).toBe(false);
  await dismissDialog(pin, 'cancel');

  pin = await app.openMenu('Security', 'Set / Change Staff PIN');
  await savePin(pin, PIN, PIN);
  await finishSuccess(pin, successNote('pin'), 'escape');
  await expectUnlock(app, PIN);

  for (const how of ['click', 'enter', 'escape'] as const) {
    await clearAndClose(app, how);
  }
  for (const how of ['click', 'enter', 'escape'] as const) {
    await saveTunnelAndClose(app, how);
  }
});

async function clearAndClose(app: AppSession, how: SuccessHow): Promise<void> {
  const reset = await app.openMenu('Security', 'Reset Write Lock');
  await reset.getByRole('button', { name: 'Clear the write lock' }).click();
  await finishSuccess(reset, successNote('reset'), how);
  await expectControllerFocused(app);
}

async function saveTunnelAndClose(app: AppSession, how: SuccessHow): Promise<void> {
  const tunnel = await app.openMenu('Security', 'Tunnel Setup');
  await tunnel.locator('#team').fill('clockteam');
  await tunnel.locator('#audience').fill('audience-tag');
  await tunnel.getByRole('button', { name: 'Save', exact: true }).click();
  await finishSuccess(tunnel, successNote('tunnel'), how);
  await expectControllerFocused(app);
}
