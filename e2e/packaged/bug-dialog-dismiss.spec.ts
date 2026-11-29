import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import {
  armWriteLock,
  dismissDialog,
  expectUnlock,
  leaveAfterSave,
  PIN,
  type DismissHow,
  successNote,
  writeLockHeld,
} from './dialog-lifecycle.js';
import { expect, test, type AppSession } from './harness.js';

type Files = { config: Buffer | null; plain: Buffer | null; blob: Buffer | null };

function readBytes(path: string): Buffer | null {
  return existsSync(path) ? readFileSync(path) : null;
}

function snapshot(dataDir: string): Files {
  return {
    config: readBytes(join(dataDir, 'config.json')),
    plain: readBytes(join(dataDir, 'tunnel-token')),
    blob: readBytes(join(dataDir, 'tunnel-token.bin')),
  };
}

function same(a: Buffer | null, b: Buffer | null): boolean {
  if (a === null || b === null) return a === b;
  return a.equals(b);
}

function expectUnchanged(before: Files, after: Files): void {
  expect(same(before.config, after.config), 'config.json changed').toBe(true);
  expect(same(before.plain, after.plain), 'tunnel token file changed').toBe(true);
  expect(same(before.blob, after.blob), 'tunnel token blob changed').toBe(true);
}

async function dirty(page: Page, kind: 'pin' | 'reset' | 'tunnel'): Promise<void> {
  if (kind === 'pin') {
    await page.locator('#entry').fill('2468');
    await page.locator('#confirm').fill('2468');
    return;
  }
  if (kind === 'tunnel') {
    await page.locator('#token').fill('dismiss-token');
    await page.locator('#team').fill('othertaem');
    await page.locator('#audience').fill('other-aud');
  }
}

async function dismissKind(app: AppSession, kind: 'pin' | 'reset' | 'tunnel', how: DismissHow, before: Files): Promise<void> {
  const item = kind === 'pin' ? 'Set / Change Staff PIN' : kind === 'reset' ? 'Reset Write Lock' : 'Tunnel Setup';
  const page = await app.openMenu('Security', item);
  await dirty(page, kind);
  await dismissDialog(page, how);
  expectUnchanged(before, snapshot(app.dataDir));
}

test('bug-dialog-dismiss', async ({ app }) => {
  test.setTimeout(180_000);
  const pin = await app.openMenu('Security', 'Set / Change Staff PIN');
  await pin.locator('#entry').fill(PIN);
  await pin.locator('#confirm').fill(PIN);
  await pin.getByRole('button', { name: 'Save PIN' }).click();
  await expect(pin.locator('#note')).toHaveText(successNote('pin'));
  await leaveAfterSave(pin);

  const before = snapshot(app.dataDir);
  expect(before.config, 'PIN save did not write config.json').not.toBeNull();
  expect(before.plain).toBeNull();
  expect(before.blob).toBeNull();

  for (const how of ['escape', 'cancel', 'native'] as const) {
    await dismissKind(app, 'pin', how, before);
  }
  await expectUnlock(app, PIN);

  const arm = await armWriteLock(app.ports.local);
  if (!arm.held) {
    test.info().annotations.push({
      type: 'skip-assertion',
      description: 'write lock cannot arm: loopback aliases not routable on this runner',
    });
  }

  for (const how of ['escape', 'cancel', 'native'] as const) {
    await dismissKind(app, 'reset', how, before);
    if (arm.held) expect(await writeLockHeld(app.ports.local), 'write lock is still held').toBe(true);
  }
  for (const how of ['escape', 'cancel', 'native'] as const) {
    await dismissKind(app, 'tunnel', how, before);
    if (arm.held) expect(await writeLockHeld(app.ports.local), 'write lock is still held').toBe(true);
  }
});
