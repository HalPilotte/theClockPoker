import type { Page } from '@playwright/test';
import { expect, test } from './harness.js';

const MAP = new Set([
  '/pin.html',
  '/reset.html',
  '/tunnel.html',
  '/pin.js',
  '/reset.js',
  '/tunnel.js',
  '/dialog.css',
  '/theme.css',
]);

async function pinDialog(session: { context: { pages(): Page[] } }): Promise<Page> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const found = session.context.pages().find((page) => page.url().includes('pin.html') && !page.isClosed());
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('PIN dialog did not open');
}

test('dialog boundary stays inside the map', async ({ app }) => {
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

  const seen: { url: string; status: number; body: string }[] = [];
  pin.on('response', async (response) => {
    if (!response.url().startsWith('clockdialog:')) return;
    const body = (await response.body().catch(() => Buffer.alloc(0))).toString('utf8');
    seen.push({ url: response.url(), status: response.status(), body });
  });
  pin.on('requestfailed', (request) => {
    if (!request.url().startsWith('clockdialog:')) return;
    seen.push({ url: request.url(), status: 0, body: '' });
  });
  await pin.evaluate(() => {
    const urls = [
      'clockdialog://app/pin.html/../reset.html',
      'clockdialog://app/%2e%2e/reset.html',
      'clockdialog://app/pin.html\\../reset.html',
      'clockdialog://app/pin%2ehtml',
    ];
    for (const url of urls) {
      const image = document.createElement('img');
      image.src = url;
      document.body.append(image);
    }
  });
  await expect.poll(() => seen.some((hit) => hit.url.includes('reset.html') || hit.url.toLowerCase().includes('%2ehtml')), { timeout: 3000 }).toBe(true);

  expect(seen.length).toBeGreaterThan(0);
  for (const hit of seen) {
    const path = new URL(hit.url).pathname;
    expect(hit.body.includes('root:')).toBe(false);
    if (hit.status === 200) expect(MAP.has(path)).toBe(true);
    else expect(hit.body).toBe('');
  }

  await pin.evaluate(() => {
    window.location.assign('clockdialog://app/reset.html');
  });
  await pin.waitForTimeout(500);
  expect(pin.url()).toBe('clockdialog://app/pin.html');
  await pin.evaluate(() => {
    window.location.assign('clockdialog://app/pin.html/../reset.html');
  });
  await pin.waitForTimeout(500);
  expect(pin.url()).toBe('clockdialog://app/pin.html');
  const heading = await pin.evaluate(() => document.querySelector('[data-testid="pin-heading"]')?.textContent ?? '');
  expect(heading).toBe('Set / Change Staff PIN');
});
