import type { Page } from '@playwright/test';
import { LONGEST_NOTE } from './dialog-lifecycle.js';
import { expect, test } from './harness.js';

type BoxReport = {
  name: string;
  missing: boolean;
  inside: boolean;
  left: number;
  top: number;
  right: number;
  bottom: number;
};

async function expectInBounds(page: Page, primary: string): Promise<void> {
  const report = await page.evaluate((primarySelector) => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const scrollHeight = document.documentElement.scrollHeight;
    const cancel = [...document.querySelectorAll('button')].find((el) => (el.textContent || '').trim() === 'Cancel') ?? null;
    const nodes: Array<[string, Element | null]> = [
      ['heading', document.querySelector('h1')],
      ['note', document.querySelector('#note')],
      ['primary', document.querySelector(primarySelector)],
      ['cancel', cancel],
    ];
    for (const input of document.querySelectorAll('input')) nodes.push(['input', input]);
    const boxes = nodes.map(([name, el]) => {
      if (!el) return { name, missing: true, inside: false, left: 0, top: 0, right: 0, bottom: 0 };
      const rect = el.getBoundingClientRect();
      const inside = rect.width > 0
        && rect.height > 0
        && rect.left >= -0.5
        && rect.top >= -0.5
        && rect.right <= width + 0.5
        && rect.bottom <= height + 0.5;
      return { name, missing: false, inside, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
    });
    return { width, height, scrollHeight, boxes };
  }, primary);

  expect(report.scrollHeight, `scrollHeight ${report.scrollHeight} is greater than innerHeight ${report.height}`).toBeLessThanOrEqual(report.height);
  for (const box of report.boxes as BoxReport[]) {
    expect(box.missing, `${box.name} is missing`).toBe(false);
    expect(box.inside, `${box.name} is outside ${report.width}x${report.height} (${box.left},${box.top},${box.right},${box.bottom})`).toBe(true);
  }
}

test('bug-dialog-in-bounds', async ({ app }) => {
  test.setTimeout(150_000);

  const pin = await app.openMenu('Security', 'Set / Change Staff PIN');
  await expect(pin.getByTestId('pin-heading')).toBeVisible({ timeout: 5000 });
  await expectInBounds(pin, '[data-testid="pin-save"]');
  await pin.locator('#entry').fill('1234');
  await pin.locator('#confirm').fill('1234');
  await pin.getByRole('button', { name: 'Save PIN' }).click();
  await expect(pin.locator('#note')).toHaveText(LONGEST_NOTE.pin);
  await expectInBounds(pin, '[data-testid="pin-save"]');
  await pin.close();

  const reset = await app.openMenu('Security', 'Reset Write Lock');
  await expect(reset.getByTestId('reset-heading')).toBeVisible({ timeout: 5000 });
  await expectInBounds(reset, '[data-testid="reset-clear"]');
  await reset.locator('#note').evaluate((el, text) => {
    el.textContent = text;
  }, LONGEST_NOTE.reset);
  await expectInBounds(reset, '[data-testid="reset-clear"]');
  await reset.close();

  const tunnel = await app.openMenu('Security', 'Tunnel Setup');
  await expect(tunnel.getByTestId('tunnel-heading')).toBeVisible({ timeout: 5000 });
  await expect(tunnel.locator('#note')).toHaveText('Token is not set.');
  await expectInBounds(tunnel, '[data-testid="tunnel-save"]');
  await tunnel.locator('#note').evaluate((el, text) => {
    el.textContent = text;
    el.classList.add('warn');
  }, LONGEST_NOTE.tunnel);
  await expectInBounds(tunnel, '[data-testid="tunnel-save"]');
});
