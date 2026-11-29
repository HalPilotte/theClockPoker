import { assertNotBlank, bridge, expect, test } from './harness.js';

test('every window and modal renders', async ({ app }) => {
  const control = app.page('/control');
  const display = app.page('/display');
  await expect(control.getByTestId('control-root')).toBeVisible();
  await expect(control.locator('body')).toContainText('Hand');
  assertNotBlank(await app.shoot(control), 'High Hand Control');
  await expect(display.locator('body')).toContainText(/No high hand scheduled|Tap to enable sound/);
  await expect(display.getByTestId('display-sound-unlock')).toBeVisible();
  assertNotBlank(await app.shoot(display), 'High Hand Display');
  expect((await bridge(control)).getTunnelStatus).toBe('function');
  expect((await bridge(display)).bridge).toBe('undefined');

  await control.locator('a[href="/setup"]').click();
  await expect(control.getByTestId('setup-heading')).toBeVisible();
  await expect(control.getByTestId('setup-save')).toBeVisible();
  const setupText = (await control.locator('body').innerText()).trim();
  expect(setupText.length).toBeGreaterThan(0);
  assertNotBlank(await app.shoot(control), 'High Hand Setup');

  await control.goto(`http://127.0.0.1:${app.ports.local}/control/history`);
  await expect(control.getByTestId('history-heading')).toBeVisible();
  assertNotBlank(await app.shoot(control), 'High Hand History');

  const pin = await app.openMenu('Security', 'Set / Change Staff PIN');
  await expect(pin.getByTestId('pin-heading')).toBeVisible({ timeout: 5000 });
  await expect(pin.getByTestId('pin-entry')).toBeVisible();
  await expect(pin.getByTestId('pin-confirm')).toBeVisible();
  expect((await pin.locator('body').innerText()).trim().length).toBeGreaterThan(0);
  assertNotBlank(await app.shoot(pin), 'Set / Change Staff PIN');
  expect((await bridge(pin)).pinSet).toBe('function');
  await expect(pin.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  await pin.close();

  const reset = await app.openMenu('Security', 'Reset Write Lock');
  await expect(reset.getByTestId('reset-heading')).toBeVisible({ timeout: 5000 });
  await expect(reset.getByRole('button', { name: 'Clear the write lock' })).toBeVisible();
  assertNotBlank(await app.shoot(reset), 'Reset Write Lock');
  expect((await bridge(reset)).pinReset).toBe('function');
  await expect(reset.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  await reset.close();

  const tunnel = await app.openMenu('Security', 'Tunnel Setup');
  await expect(tunnel.getByTestId('tunnel-heading')).toBeVisible({ timeout: 5000 });
  await expect(tunnel.getByTestId('tunnel-token')).toBeVisible();
  await expect(tunnel.getByTestId('tunnel-save')).toBeVisible();
  assertNotBlank(await app.shoot(tunnel), 'Tunnel Setup');
  expect((await bridge(tunnel)).getSettings).toBe('function');
  await expect(tunnel.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();

  const before = control.url();
  let loadedDialog = false;
  try {
    await control.goto('clockdialog://app/pin.html', { timeout: 3000 });
    loadedDialog = control.url().startsWith('clockdialog:');
  } catch {
    loadedDialog = control.url().startsWith('clockdialog:');
  }
  expect(loadedDialog).toBe(false);
  expect(control.url()).toBe(before);
});
