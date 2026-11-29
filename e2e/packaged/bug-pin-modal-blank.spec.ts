import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { assertNotBlank, expect, releaseReviewShot, test } from './harness.js';

test('bug-pin-modal-blank', async ({ app }) => {
  const dialog = await app.openMenu('Security', 'Set / Change Staff PIN');
  const heading = dialog.getByRole('heading', { name: 'Set / Change Staff PIN' });
  await expect(heading).toBeVisible({ timeout: 5000 });
  const box = await heading.boundingBox();
  expect(box && box.width > 0 && box.height > 0).toBeTruthy();
  await expect(dialog.locator('#entry')).toBeVisible();
  await expect(dialog.locator('#confirm')).toBeVisible();
  const text = (await dialog.locator('body').innerText()).trim();
  expect(text.length).toBeGreaterThan(0);
  assertNotBlank(await app.shoot(dialog), 'Set / Change Staff PIN');
  await releaseReviewShot(dialog, '04-pin-modal.png');
  expect(existsSync(join(app.dataDir, 'config.json'))).toBe(false);
});
