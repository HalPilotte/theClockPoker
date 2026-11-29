import type { Page } from '@playwright/test';
import { expect, test } from './harness.js';

function windowCount(pages: Page[]): number {
  return pages.filter((page) => !page.isClosed()).length;
}

async function pinDialog(session: { context: { pages(): Page[] } }): Promise<Page> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const found = session.context.pages().find((page) => page.url().includes('pin.html') && !page.isClosed());
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('PIN dialog did not open');
}

test('dialog window.open creates no BrowserWindow', async ({ app }) => {
  const control = app.page('/control');
  await control.goto(`http://127.0.0.1:${app.ports.local}/setup`);
  await expect(control.getByTestId('setup-heading')).toBeVisible();
  await control.locator('#name').fill('Synthetic Session');
  await control.locator('#start').fill('00:00');
  await control.locator('#end').fill('23:59');
  await control.locator('#interval').fill('60');
  await control.locator('#payout').fill('10');
  await control.getByRole('button', { name: 'Save session' }).click();
  await expect(control.locator('#error')).toHaveText('A staff PIN must be set.');
  await control.getByRole('button', { name: 'Set staff PIN' }).click();
  const pin = await pinDialog(app);
  await expect(pin.getByTestId('pin-heading')).toBeVisible({ timeout: 5000 });

  const before = windowCount(app.context.pages());
  const client = await pin.context().newCDPSession(pin);
  const opened = await client.send('Runtime.evaluate', {
    expression: 'window.open(location.href) !== null',
    userGesture: true,
    returnByValue: true,
  });
  await client.detach();

  const deadline = Date.now() + 1500;
  let after = before;
  while (Date.now() < deadline) {
    after = windowCount(app.context.pages());
    if (after !== before) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  expect(opened.result.value).toBe(false);
  expect(after).toBe(before);
});
