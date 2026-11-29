import assert from 'node:assert/strict';
import test from 'node:test';
import { boundsOverlap, layoutWindows, securityMenu, ShellModel, type DisplayInfo } from '../src/desktop/layout.js';

const primary: DisplayInfo = {
  id: 1,
  internal: true,
  bounds: { x: 0, y: 0, width: 1920, height: 1080 },
};
const hdmi: DisplayInfo = {
  id: 2,
  internal: false,
  bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
};
const internalSecond: DisplayInfo = {
  id: 3,
  internal: true,
  bounds: { x: 3840, y: 40, width: 1280, height: 800 },
};

test('two displays put the TV on the non-primary external screen', () => {
  const layout = layoutWindows([primary, internalSecond, hdmi], primary.id);
  assert.equal(layout.controller.displayId, primary.id);
  assert.equal(layout.controller.fullscreen, false);
  assert.equal(layout.tv.displayId, hdmi.id);
  assert.equal(layout.tv.fullscreen, true);
  assert.equal(layout.tv.frame, false);
  assert.equal(layout.tv.kiosk, false);
  assert.equal(layout.tv.x, hdmi.bounds.x);
  assert.equal(layout.tv.y, hdmi.bounds.y);
  assert.equal(layout.tv.width, hdmi.bounds.width);
  assert.equal(layout.tv.height, hdmi.bounds.height);
  assert.equal(layout.moveToHdmi, true);
});

test('a non-primary internal display is used when it is the only extra screen', () => {
  const layout = layoutWindows([primary, internalSecond], primary.id);
  assert.equal(layout.tv.displayId, internalSecond.id);
  assert.equal(layout.tv.fullscreen, true);
  assert.equal(layout.tv.kiosk, false);
});

test('one display keeps the TV windowed and clear of the Controller', () => {
  const layout = layoutWindows([primary], primary.id);
  assert.equal(layout.tv.fullscreen, false);
  assert.equal(layout.tv.kiosk, false);
  assert.equal(layout.tv.displayId, primary.id);
  assert.equal(layout.controller.fullscreen, false);
  assert.equal(boundsOverlap(layout.controller, layout.tv), false);
  assert.equal(layout.moveToHdmi, false);
});

test('the security menu names the three app-owned dialogs', () => {
  assert.deepEqual(
    securityMenu().map((item) => item.label),
    ['Set / Change Staff PIN', 'Reset Write Lock', 'Tunnel Setup'],
  );
  assert.deepEqual(
    securityMenu().map((item) => item.action),
    ['pin-set', 'pin-reset', 'tunnel-setup'],
  );
});

test('display-added enables Open/Move TV Display', () => {
  const shell = new ShellModel([primary], primary.id);
  const move = () => shell.menu().find((item) => item.label === 'Open/Move TV Display');
  const toggle = () => shell.menu().find((item) => item.label === 'Toggle TV Fullscreen');
  assert.equal(move()?.enabled, false);
  assert.equal(move()?.action, 'move-tv');
  assert.equal(toggle()?.enabled, true);
  assert.equal(toggle()?.action, 'toggle-tv-fullscreen');
  assert.equal(shell.layout().tv.fullscreen, false);
  shell.onDisplayAdded(hdmi);
  assert.equal(shell.canMoveToHdmi(), true);
  assert.equal(move()?.enabled, true);
  const placed = shell.moveToHdmi();
  assert.ok(placed);
  assert.equal(placed?.fullscreen, true);
  assert.equal(placed?.kiosk, false);
  assert.equal(placed?.frame, false);
  assert.equal(placed?.displayId, hdmi.id);
  assert.equal(placed?.x, hdmi.bounds.x);
  shell.onDisplayRemoved(hdmi.id);
  assert.equal(shell.canMoveToHdmi(), false);
  assert.equal(move()?.enabled, false);
  assert.equal(shell.moveToHdmi(), null);
});
