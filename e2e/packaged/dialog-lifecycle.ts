import { request } from 'node:http';
import type { Page } from '@playwright/test';
import { expect } from './harness.js';

export const PIN = '1357';
export const PIN2 = '2468';

export const LONGEST_NOTE = {
  pin: 'Use 4 to 12 digits that are not all the same or a straight run.',
  reset: 'This window cannot clear the write lock.',
  tunnel: 'OS encryption is unavailable, so the tunnel token is stored in a plaintext file (mode 0600).',
} as const;

const SUCCESS_NOTE = {
  pin: 'PIN saved. Sign in again on the Controller.',
  reset: 'Write lock cleared.',
  tunnel: 'Token is not set.',
} as const;

export type SuccessHow = 'click' | 'enter' | 'escape';
export type DismissHow = 'cancel' | 'escape' | 'native';

type App = {
  ports: { local: number };
  openMenu(menu: string, item: string): Promise<Page>;
  page(pathname: string): Page;
};

export async function closedWithin(page: Page, message: string): Promise<void> {
  await expect.poll(() => page.isClosed(), { timeout: 2000, message }).toBe(true);
}

async function settled(page: Page, action: Promise<unknown>): Promise<void> {
  await action.catch((error: unknown) => {
    if (page.isClosed()) return;
    throw error;
  });
}

/** Product Close after a successful save. Enter and Esc are pressed on that focused button. */
export async function finishSuccess(page: Page, note: string, how: SuccessHow): Promise<void> {
  const close = page.getByRole('button', { name: 'Close', exact: true });
  await expect(close).toBeVisible();
  await expect(close).toBeFocused();
  await expect(page.locator('#note')).toHaveText(note);
  if (how === 'click') await settled(page, close.click());
  else if (how === 'enter') await settled(page, close.press('Enter'));
  else await settled(page, close.press('Escape'));
  await closedWithin(page, `${how} left the dialog open past 2s`);
}

export async function dismissDialog(page: Page, how: DismissHow): Promise<void> {
  if (how === 'cancel') {
    const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
    await expect(cancel).toBeVisible();
    await settled(page, cancel.click());
    await closedWithin(page, 'Cancel left the dialog open past 2s');
    return;
  }
  if (how === 'escape') {
    await page.locator('h1').click();
    await settled(page, page.keyboard.press('Escape'));
    await closedWithin(page, 'Escape left the dialog open past 2s');
    return;
  }
  // Harness close path: Playwright page.close() drives BrowserWindow close, the same
  // path as the title-bar close button. It must not save.
  await page.close({ timeout: 2000 });
  expect(page.isClosed(), 'native close left the dialog open past 2s').toBe(true);
}

/** Setup helper. Uses the product Close when it exists, otherwise the harness close. */
export async function leaveAfterSave(page: Page): Promise<void> {
  const close = page.getByRole('button', { name: 'Close', exact: true });
  if (await close.isVisible().catch(() => false)) {
    await settled(page, close.click());
    await closedWithin(page, 'Close left the dialog open past 2s');
    return;
  }
  await page.close({ timeout: 2000 });
}

export async function expectControllerFocused(app: App): Promise<void> {
  const control = app.page('/control');
  await expect.poll(() => control.evaluate(() => document.hasFocus()), {
    timeout: 2000,
    message: 'controller was not focused',
  }).toBe(true);
}

export async function expectUnlock(app: App, pin: string): Promise<void> {
  await expectControllerFocused(app);
  const control = app.page('/control');
  await control.goto(`http://127.0.0.1:${app.ports.local}/control`);
  await control.locator('#pin').fill(pin);
  await control.getByRole('button', { name: 'Unlock' }).click();
  await expect(control.locator('#confirm')).toBeVisible();
}

export function successNote(kind: keyof typeof SUCCESS_NOTE): string {
  return SUCCESS_NOTE[kind];
}

type LoginResult = { status: number; error: string };

function postLogin(port: number, pin: string, localAddress?: string): Promise<LoginResult> {
  const body = JSON.stringify({ pin });
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        localAddress,
        method: 'POST',
        path: '/api/login',
        headers: {
          host: `127.0.0.1:${port}`,
          origin: `http://127.0.0.1:${port}`,
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(body),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          let error = '';
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { error?: string };
            error = parsed.error ?? '';
          } catch {
            error = '';
          }
          resolve({ status: res.statusCode ?? 0, error });
        });
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

export type ArmResult = { held: true } | { held: false; unavailable: true };

function errorCode(error: unknown): string {
  if (!error || typeof error !== 'object' || !('code' in error)) return '';
  return String((error as { code: unknown }).code);
}

/**
 * One hundred distinct loopback addresses each take a first failure (500ms) in parallel,
 * which is enough to reach the shared 100-failure hard stop.
 * Bind errors are not counted as HTTP statuses. On CI any bind error fails the arming.
 * Off CI, EADDRNOTAVAIL is the only case that returns held: false.
 */
export async function armWriteLock(port: number): Promise<ArmResult> {
  const settled = await Promise.allSettled(
    Array.from({ length: 120 }, (_, index) => postLogin(port, '0000', `127.0.0.${index + 2}`)),
  );
  const rejected = settled.filter((item): item is PromiseRejectedResult => item.status === 'rejected');
  if (rejected.length > 0) {
    const onlyUnavailable = rejected.every((item) => errorCode(item.reason) === 'EADDRNOTAVAIL');
    if (process.env.CI === 'true' || !onlyUnavailable) {
      const reason = rejected[0]?.reason;
      throw reason instanceof Error ? reason : new Error('write lock bind failed');
    }
    return { held: false, unavailable: true };
  }
  const counted = settled.filter(
    (item) => item.status === 'fulfilled' && (item.value.status === 401 || item.value.status === 423 || item.value.status === 503),
  ).length;
  console.log(`write lock arming counted ${counted} attempts`);
  const probe = await postLogin(port, PIN);
  console.log(`write lock probe ${probe.status} ${probe.error}`);
  if (counted < 100 || probe.status !== 503 || probe.error !== 'writes_locked') {
    throw new Error(`write lock was not armed (counted ${counted}, probe ${probe.status} ${probe.error})`);
  }
  return { held: true };
}

export async function writeLockHeld(port: number): Promise<boolean> {
  const probe = await postLogin(port, PIN);
  return probe.status === 503 && probe.error === 'writes_locked';
}
