import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { test as base } from '@playwright/test';
import { assertNotBlank, descendantCommands, expect, firstRunSmokeProblems, lanClosed, launchPlain, releaseReviewShot, test } from './harness.js';

base('normal launch opens no DevTools listener', async () => {
  const plain = await launchPlain();
  expect(plain.output).not.toMatch(/DevTools listening/);
  expect(plain.output).toContain('controller window open');
  expect(plain.output).toContain('tv window open');
});

test('first launch shows the controller and the display', async ({ app }) => {
  const control = app.page('/control');
  const display = app.page('/display');
  await expect(control.locator('main.control-fit')).toBeVisible();
  await expect(control.locator('body')).toContainText(/Enter the staff PIN to use this phone\.|Hand/);
  await expect(display.locator('body')).toContainText(/No high hand scheduled|Tap to enable sound/);
  expect(app.logText.join('')).toContain('controller window open');
  expect(app.logText.join('')).toContain('tv window open');
  expect(existsSync(join(app.dataDir, 'theclockpoker.sqlite'))).toBe(true);
  expect(existsSync(join(app.dataDir, 'config.json'))).toBe(false);
  expect(await lanClosed(app.ports.lan)).toBe(true);
  const smoke = firstRunSmokeProblems({ output: app.logText.join(''), commands: descendantCommands(app.child.pid ?? 0) });
  expect(smoke.filter((item) => item !== 'controller window did not open' && item !== 'tv window did not open')).toEqual([]);
  assertNotBlank(await app.shoot(control), 'High Hand Control');
  await releaseReviewShot(control, '01-controller.png');
  assertNotBlank(await app.shoot(display), 'High Hand Display');
  await releaseReviewShot(display, '02-display.png');
});
