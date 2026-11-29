import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { isAllowedNavigation } from '../src/desktop/navigation.js';
import { attachWindowGuards, contentWebPreferences, type GuardContents, type GuardSession, type Preventable } from '../src/desktop/window-policy.js';
import { printerConfig } from '../src/desktop/print.js';
import { ASAR_UNPACK, createBuilderConfig } from '../src/packaging/builder-config.js';
import { tunnelStatusForWindow } from '../src/desktop/tunnel-status.js';

const root = join(import.meta.dirname, '..', '..');
const forbidden = ['pin:set', 'pin:reset', 'tunnel:set', 'tunnel:clear', 'display:setPublicBypass'];

test('Controller preload exposes getTunnelStatus and the TV preload exposes nothing', () => {
  const controller = readFileSync(join(root, 'electron/preload-control.cjs'), 'utf8');
  const tv = readFileSync(join(root, 'electron/preload-display.cjs'), 'utf8');
  assert.match(controller, /getTunnelStatus/);
  assert.match(controller, /tunnel:status/);
  for (const name of forbidden) {
    assert.equal(controller.includes(name), false, name);
    assert.equal(tv.includes(name), false, name);
  }
  assert.doesNotMatch(tv, /contextBridge|ipcRenderer|exposeInMainWorld/);
  const exposed = controller.slice(controller.indexOf('exposeInMainWorld'));
  assert.match(exposed, /getTunnelStatus\s*\(/);
  assert.match(exposed, /openPinDialog\s*\(/);
  assert.match(controller, /pin-dialog:open/);
  assert.equal(exposed.match(/:\s*function|\)\s*\{/g)?.length ?? 0, 2);
  assert.deepEqual(tunnelStatusForWindow(4, 4), { remote: 'down' });
  assert.equal(tunnelStatusForWindow(9, 4), null);
  assert.equal(tunnelStatusForWindow(4, null), null);
  assert.equal(tunnelStatusForWindow(1, 4), null);
  assert.equal(tunnelStatusForWindow(null, 4), null);
});

test('navigation allows one origin and denies prefix tricks and malformed URLs', () => {
  const origin = 'http://127.0.0.1:8080';
  assert.equal(isAllowedNavigation('http://127.0.0.1:8080/control', origin), true);
  assert.equal(isAllowedNavigation('http://127.0.0.1:8080/display', origin), true);
  assert.equal(isAllowedNavigation('http://127.0.0.1:8080.evil.example', origin), false);
  assert.equal(isAllowedNavigation('http://127.0.0.1:8080.evil.example/control', origin), false);
  assert.equal(isAllowedNavigation('http://127.0.0.1:8080@evil.example', origin), false);
  assert.equal(isAllowedNavigation('http://127.0.0.1:8080@evil.example/control', origin), false);
  assert.equal(isAllowedNavigation('https://example.com', origin), false);
  assert.equal(isAllowedNavigation('not a url', origin), false);
  assert.equal(isAllowedNavigation('http://[', origin), false);
  assert.equal('http://127.0.0.1:8080.evil.example'.startsWith(origin), true);
  assert.equal(isAllowedNavigation('http://127.0.0.1:8080.evil.example', origin), false);

  const packaged = contentWebPreferences('/opt/preload-control.cjs', true);
  const unpackaged = contentWebPreferences('/opt/preload-display.cjs', false);
  for (const prefs of [packaged, unpackaged]) {
    assert.equal(prefs.contextIsolation, true);
    assert.equal(prefs.nodeIntegration, false);
    assert.equal(prefs.sandbox, true);
    assert.equal(prefs.webSecurity, true);
    assert.equal(prefs.allowRunningInsecureContent, false);
    assert.equal(prefs.webviewTag, false);
    assert.equal(prefs.devTools, false);
  }

  let requestAllow: boolean | null = null;
  let checkResult: boolean | null = null;
  const guardSession: GuardSession = {
    setPermissionRequestHandler(handler) {
      handler(null, 'media', (allow) => {
        requestAllow = allow;
      });
    },
    setPermissionCheckHandler(handler) {
      checkResult = handler(null, 'geolocation');
    },
  };
  const contentHandlers: Record<string, (event: Preventable, target?: unknown) => void> = {};
  let popup: { action: string } | null = null;
  const contents: GuardContents = {
    setWindowOpenHandler(handler) {
      popup = handler({});
    },
    on(event, handler) {
      contentHandlers[event] = handler;
    },
  };
  attachWindowGuards(guardSession, contents, origin);
  assert.equal(requestAllow, false);
  assert.equal(checkResult, false);
  assert.deepEqual(popup, { action: 'deny' });
  assert.equal(typeof contentHandlers['will-attach-webview'], 'function');
  const frameWebview = preventable();
  contentHandlers['will-attach-webview']?.(frameWebview);
  assert.equal(frameWebview.prevented, true);
  for (const event of ['will-navigate', 'will-redirect', 'will-frame-navigate']) {
    for (const url of ['https://example.com', 'http://127.0.0.1:8080.evil.example', 'http://127.0.0.1:8080@evil.example', '::']) {
      const attempt = preventable();
      contentHandlers[event]?.(attempt, url);
      assert.equal(attempt.prevented, true, `${event} ${url}`);
    }
    const allowed = preventable();
    contentHandlers[event]?.(allowed, 'http://127.0.0.1:8080/display');
    assert.equal(allowed.prevented, false, event);
  }
});

test('main.ts does not give the Controller or TV window a write channel', () => {
  const main = readFileSync(join(root, 'src/desktop/main.ts'), 'utf8');
  const start = main.indexOf('const createWindow');
  const end = main.indexOf('const openDialogs');
  assert.ok(start >= 0 && end > start);
  const content = main.slice(start, end);
  for (const name of forbidden) assert.equal(content.includes(name), false, name);
  assert.match(main, /preloadPath\('preload-control\.cjs'\)/);
  assert.match(main, /preloadPath\('preload-display\.cjs'\)/);
  assert.doesNotMatch(content, /preload-pin|preload-reset|preload-tunnel/);
  assert.doesNotMatch(content, /loadFile\(/);
  for (const name of forbidden) {
    const marker = `ipcMain.handle('${name}'`;
    const bodyStart = main.indexOf(marker);
    assert.notEqual(bodyStart, -1, name);
    const bodyEnd = main.indexOf('ipcMain.handle(', bodyStart + marker.length);
    const body = main.slice(bodyStart, bodyEnd === -1 ? main.length : bodyEnd);
    assert.match(body, /senderId\(event\)/, name);
  }
});

test('the shell keeps the none transport and does not call the window print API', () => {
  assert.deepEqual(printerConfig(), { transport: 'none', port: 9100 });
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    engines: { node: string };
    main: string;
    scripts: Record<string, string>;
  };
  assert.equal(pkg.engines.node, '22.x');
  assert.match(pkg.scripts.start, /node dist\/src\/server\.js --lan/);
  assert.equal(pkg.main, 'dist/src/desktop/main.js');
  assert.deepEqual(createBuilderConfig({}).asarUnpack, [...ASAR_UNPACK]);
  assert.deepEqual(ASAR_UNPACK, ['**/node_modules/better-sqlite3/**', '**/node_modules/koffi/**']);
  assert.doesNotMatch(pkg.scripts['electron:dev'] ?? '', /--lan|LAN=1/);
  assert.equal(printerConfig().transport, 'none');
});

function preventable(): Preventable & { prevented: boolean } {
  return {
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  };
}
