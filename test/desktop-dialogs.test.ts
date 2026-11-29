import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { savePin, verifyPin, readPin } from '../src/pin.js';
import { applyRestrictiveAcl, restrictiveAclGrantArgs, restrictiveAclRemoveArgs } from '../src/desktop/acl.js';
import { DialogService, resolveDialogHtml } from '../src/desktop/dialogs.js';
import { securityMenu } from '../src/desktop/layout.js';
import { audienceOk, readTunnelFields, teamDomainOk, tunnelTokenPaths } from '../src/desktop/tunnel-config.js';
import { PLAINTEXT_TUNNEL_WARNING, tunnelStatusForWindow } from '../src/desktop/tunnel-status.js';
import { attachContentsGuards, attachSessionGuards, contentWebPreferences, type GuardContents, type Preventable } from '../src/desktop/window-policy.js';
import { DOCUMENT_CSP } from '../src/desktop/tunnel-policy.js';
import { classifyDialogRequest, dialogAssetPath, dialogPageUrl, dialogPartitionIsMemoryOnly, DIALOG_PARTITION } from '../src/desktop/dialog-protocol.js';
import { decidePinDialogOpen } from '../src/desktop/pin-dialog-open.js';
import { APP_ROUTES, createDesktopServers, type DesktopHandle, type Log } from '../src/server.js';

const root = join(import.meta.dirname, '..', '..');
const TOKEN = 'T202-TOKEN-8f3c1d9e7b6a';
const PIN = '135790';
const NEXT = '2468135790';
const PIN_ID = 11;
const RESET_ID = 12;
const TUNNEL_ID = 13;
const CONTROLLER_ID = 1;
const TV_ID = 2;

test('dialog preloads expose only their own channels', () => {
  const read = (name: string) => readFileSync(join(root, name), 'utf8');
  const pin = read('electron/preload-pin.cjs');
  const reset = read('electron/preload-reset.cjs');
  const tunnel = read('electron/preload-tunnel.cjs');
  const controller = read('electron/preload-control.cjs');
  const tv = read('electron/preload-display.cjs');
  assert.deepEqual(invoked(pin), ['pin:set']);
  assert.deepEqual(invoked(reset), ['pin:reset']);
  assert.deepEqual(invoked(tunnel), ['tunnel:settings', 'tunnel:set', 'tunnel:clear', 'display:setPublicBypass']);
  assert.deepEqual(invoked(controller), ['tunnel:status', 'pin-dialog:open']);
  assert.deepEqual(invoked(tv), []);
  for (const name of ['pin:reset', 'tunnel:set', 'tunnel:clear', 'display:setPublicBypass', 'tunnel:settings']) {
    assert.equal(pin.includes(name), false, name);
  }
  for (const name of ['pin:set', 'tunnel:set', 'tunnel:clear', 'display:setPublicBypass']) {
    assert.equal(reset.includes(name), false, name);
  }
  for (const name of ['pin:set', 'pin:reset']) {
    assert.equal(tunnel.includes(name), false, name);
  }
  for (const name of ['pin:set', 'pin:reset', 'tunnel:set', 'tunnel:clear', 'display:setPublicBypass', 'tunnel:settings']) {
    assert.equal(controller.includes(name), false, name);
    assert.equal(tv.includes(name), false, name);
  }
  assert.doesNotMatch(tv, /contextBridge|ipcRenderer|exposeInMainWorld/);
  const controlJs = read('public/control.js');
  for (const name of ['pin:set', 'pin:reset', 'tunnel:set', 'tunnel:clear', 'display:setPublicBypass']) {
    assert.equal(controlJs.includes(name), false, name);
  }
  assert.match(controlJs, /getTunnelStatus/);
  assert.match(read('public/control.html'), /id="tunnel-warning"/);
});

test('dialogs load from the app bundle and cancel every navigation', () => {
  const moduleUrl = pathToFileURL(join(root, 'dist/src/desktop/main.js')).href;
  for (const kind of ['pin', 'reset', 'tunnel'] as const) {
    const file = resolveDialogHtml(moduleUrl, kind);
    assert.equal(file.includes('127.0.0.1'), false);
    assert.equal(/^https?:/i.test(file), false);
    assert.match(file, new RegExp(`electron/dialogs/${kind}\\.html$`));
    assert.equal(existsSync(join(root, 'electron/dialogs', `${kind}.html`)), true);
    const html = readFileSync(join(root, 'electron/dialogs', `${kind}.html`), 'utf8');
    assert.equal(html.includes('127.0.0.1'), false);
    assert.equal(/https?:/i.test(html), false);
    assert.match(html, /http-equiv="Content-Security-Policy"/);
    assert.equal(html.includes(DOCUMENT_CSP), true);
    assert.match(html, /href="theme\.css"/);
  }
  const css = readFileSync(join(root, 'electron/dialogs/dialog.css'), 'utf8');
  assert.match(css, /var\(--bg\)/);
  assert.match(css, /var\(--gold\)/);
  assert.match(readFileSync(join(root, 'electron/dialogs/pin.html'), 'utf8'), /theme\.css/);
  const main = readFileSync(join(root, 'src/desktop/main.ts'), 'utf8');
  assert.match(main, /loadURL\(dialogPageUrl/);
  assert.equal(dialogPageUrl('pin'), 'clockdialog://app/pin.html');
  const scheme = main.slice(main.indexOf('registerSchemesAsPrivileged'), main.indexOf(']);'));
  assert.match(scheme, /standard: true/);
  assert.match(scheme, /secure: true/);
  for (const extra of ['bypassCSP', 'corsEnabled', 'supportFetchAPI', 'allowServiceWorkers', 'stream', 'codeCache']) {
    assert.equal(scheme.includes(extra), false, extra);
  }
  assert.equal(main.split('protocol.handle').length, 2);
  assert.match(main, /dialogSession\.protocol\.handle\(DIALOG_SCHEME/);
  assert.match(main, /session: dialogSession/);
  assert.match(main, /'content-security-policy': DOCUMENT_CSP/);
  assert.match(DOCUMENT_CSP, /frame-ancestors 'none'/);
  assert.doesNotMatch(main, /setFullScreen\(!/);
  assert.doesNotMatch(main, /senderFrame|sender\.getURL/);
  assert.match(main, /fromWebContents\(event\.sender\)/);
  assert.match(main, /Set \/ Change Staff PIN/);
  assert.match(main, /Reset Write Lock/);
  assert.match(main, /Tunnel Setup/);
  assert.match(main, /toggleFullscreen\(process\.platform\)/);
  assert.equal(securityMenu()[0]?.label, 'Set / Change Staff PIN');
  const prefs = contentWebPreferences('/opt/preload-pin.cjs', false);
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.webviewTag, false);
  assert.equal(prefs.allowRunningInsecureContent, false);
  assert.equal(prefs.webSecurity, true);
  assert.equal(prefs.devTools, false);
  const handlers: Record<string, (event: Preventable, target?: unknown) => void> = {};
  let popup: { action: string } | null = null;
  const contents: GuardContents = {
    setWindowOpenHandler(handler) {
      popup = handler({});
    },
    on(event, handler) {
      handlers[event] = handler;
    },
  };
  attachContentsGuards(contents, '');
  assert.deepEqual(popup, { action: 'deny' });
  for (const event of ['will-navigate', 'will-redirect', 'will-frame-navigate']) {
    for (const url of ['https://example.com', 'http://127.0.0.1:8080/control', 'file:///etc/passwd', '::', 'clockdialog://app/pin.html']) {
      const attempt = preventable();
      handlers[event]?.(attempt, url);
      assert.equal(attempt.prevented, true, `${event} ${url}`);
    }
  }
  const pinHandlers: Record<string, (event: Preventable, target?: unknown) => void> = {};
  const opened: { action: string }[] = [];
  attachContentsGuards({
    setWindowOpenHandler(handler) {
      opened.push(handler({}));
      opened.push(handler({ url: 'clockdialog://app/pin.html' }));
      opened.push(handler({ url: 'clockdialog://app/reset.html' }));
      opened.push(handler({ url: 'clockdialog://app/pin.html/../reset.html' }));
    },
    on(event, handler) {
      pinHandlers[event] = handler;
    },
  }, 'clockdialog://app/pin.html');
  assert.deepEqual(opened, [
    { action: 'deny' },
    { action: 'deny' },
    { action: 'deny' },
    { action: 'deny' },
  ]);
  const own = preventable();
  pinHandlers['will-navigate']?.(own, 'clockdialog://app/pin.html');
  assert.equal(own.prevented, false);
  assert.equal(new URL('clockdialog://App/pin.html').hostname, 'App');
  const mixedCase = preventable();
  pinHandlers['will-navigate']?.(mixedCase, 'clockdialog://App/pin.html');
  assert.equal(mixedCase.prevented, false);
  for (const url of ['clockdialog://app/reset.html', 'clockdialog://app/pin.html/../reset.html', 'clockdialog://evil/pin.html', 'clockdialog://app/pin.html?next=reset.html', 'clockdialog://app/tunnel.html', 'https://example.com']) {
    const attempt = preventable();
    pinHandlers['will-navigate']?.(attempt, url);
    assert.equal(attempt.prevented, true, url);
  }
  for (const file of [
    'src/desktop/dialogs.ts',
    'src/desktop/tunnel-config.ts',
    'electron/preload-pin.cjs',
    'electron/preload-reset.cjs',
    'electron/preload-tunnel.cjs',
    'electron/dialogs/pin.js',
    'electron/dialogs/reset.js',
    'electron/dialogs/tunnel.js',
  ]) {
    assert.doesNotMatch(readFileSync(join(root, file), 'utf8'), /console\./, file);
  }
});

test('dialog setWindowOpenHandler denies every URL', () => {
  const pin = dialogOpenDecisions('clockdialog://app/pin.html', [
    'clockdialog://app/pin.html',
    'clockdialog://app/reset.html',
    'https://example.com',
    'about:blank',
  ]);
  assert.deepEqual(pin, [
    { action: 'deny' },
    { action: 'deny' },
    { action: 'deny' },
    { action: 'deny' },
  ]);
  assert.deepEqual(dialogOpenDecisions('clockdialog://app/reset.html', ['clockdialog://app/reset.html']), [
    { action: 'deny' },
  ]);
  assert.deepEqual(dialogOpenDecisions('clockdialog://app/tunnel.html', ['clockdialog://app/tunnel.html']), [
    { action: 'deny' },
  ]);
});

test('SEC-18 canonical lookup misses return no file', () => {
  const pin = classifyDialogRequest('GET', 'clockdialog://app/pin.html');
  assert.equal(pin.ok, true);
  if (pin.ok) {
    assert.equal(pin.relativePath, 'electron/dialogs/pin.html');
    assert.equal(pin.contentType, 'text/html; charset=utf-8');
    assert.equal(dialogAssetPath('/opt/theClockPoker', pin.relativePath), join('/opt/theClockPoker', 'electron/dialogs/pin.html'));
  }
  const reset = classifyDialogRequest('GET', 'clockdialog://app/pin.html/../reset.html');
  assert.equal(reset.ok && reset.relativePath, 'electron/dialogs/reset.html');
  const encodedDot = classifyDialogRequest('GET', 'clockdialog://app/%2e%2e/pin.html');
  assert.equal(encodedDot.ok && encodedDot.relativePath, 'electron/dialogs/pin.html');
  const theme = classifyDialogRequest('GET', 'clockdialog://app/theme.css');
  assert.equal(theme.ok && theme.relativePath, 'dist/public/theme.css');
  assert.equal(new URL('clockdialog://App/pin.html').hostname, 'App');
  const mixedHost = classifyDialogRequest('GET', 'clockdialog://App/pin.html');
  assert.equal(mixedHost.ok && mixedHost.relativePath, 'electron/dialogs/pin.html');
  const rejected: Array<[string, string]> = [
    ['GET', 'clockdialog://localhost/pin.html'],
    ['GET', 'clockdialog://evil/pin.html'],
    ['POST', 'clockdialog://app/pin.html'],
    ['PUT', 'clockdialog://app/pin.html'],
    ['HEAD', 'clockdialog://app/pin.html'],
    ['GET', 'clockdialog://app/nope.html'],
    ['GET', 'clockdialog://app/pin%2ehtml'],
    ['GET', 'clockdialog://app/pin.html\\reset.html'],
    ['GET', 'clockdialog://app/pin.html?x=1'],
    ['GET', 'clockdialog://app/pin.html#note'],
    ['GET', 'http://127.0.0.1/pin.html'],
  ];
  for (const [method, url] of rejected) {
    const decision = classifyDialogRequest(method, url);
    assert.deepEqual(decision, { ok: false }, `${method} ${url}`);
    assert.equal('relativePath' in decision, false, `${method} ${url}`);
  }
  const main = readFileSync(join(root, 'src/desktop/main.ts'), 'utf8');
  const handler = main.slice(main.indexOf('dialogSession.protocol.handle'), main.indexOf('local listener'));
  assert.ok(handler.indexOf('if (!decision.ok) return') < handler.indexOf('readFileSync'));
  assert.match(handler, /classifyDialogRequest\(request\.method, request\.url\)/);
});

test('pure lookup function unit test, not the URL Chromium delivers', () => {
  const reset = classifyDialogRequest('GET', 'clockdialog://app/pin.html/../reset.html');
  assert.equal(reset.ok && reset.relativePath, 'electron/dialogs/reset.html');
  const pin = classifyDialogRequest('GET', 'clockdialog://app/%2e%2e/pin.html');
  assert.equal(pin.ok && pin.relativePath, 'electron/dialogs/pin.html');
  assert.deepEqual(classifyDialogRequest('GET', 'clockdialog://app/pin.html\\../reset.html'), { ok: false });
  assert.deepEqual(classifyDialogRequest('GET', 'clockdialog://app/%5creset.html'), { ok: false });
  assert.deepEqual(classifyDialogRequest('GET', 'clockdialog://app/pin.html#note'), { ok: false });
  assert.equal(new URL('clockdialog://App/pin.html').hostname, 'App');
  const mixedHost = classifyDialogRequest('GET', 'clockdialog://App/pin.html');
  assert.equal(mixedHost.ok && mixedHost.relativePath, 'electron/dialogs/pin.html');
});

test('SEC-18 the dialog partition is in memory and its handlers deny before the first load', () => {
  assert.equal(dialogPartitionIsMemoryOnly(DIALOG_PARTITION), true);
  assert.equal(dialogPartitionIsMemoryOnly(`persist:${DIALOG_PARTITION}`), false);
  const main = readFileSync(join(root, 'src/desktop/main.ts'), 'utf8');
  const sessionAt = main.indexOf('fromPartition(DIALOG_PARTITION)');
  const guardAt = main.indexOf('attachSessionGuards(dialogSession');
  const webviewAt = main.indexOf('contents.session !== dialogSession');
  const loadAt = main.indexOf('loadURL(dialogPageUrl');
  assert.ok(sessionAt >= 0 && guardAt > sessionAt && webviewAt > sessionAt && loadAt > guardAt && loadAt > webviewAt);
  assert.equal(main.includes('persist:clockdialog'), false);
  let allow: boolean | null = null;
  let checked: boolean | null = null;
  const guards = {
    setPermissionRequestHandler(handler: (webContents: unknown, permission: string, callback: (value: boolean) => void) => void) {
      handler(null, 'media', (value) => {
        allow = value;
      });
    },
    setPermissionCheckHandler(handler: (webContents: unknown, permission: string) => boolean) {
      checked = handler(null, 'geolocation');
    },
  };
  attachSessionGuards(guards);
  assert.equal(allow, false);
  assert.equal(checked, false);
});

test('SEC-18 a wrong sender, a set PIN, and a second call do not open another PIN dialog', () => {
  assert.deepEqual(decidePinDialogOpen({ senderId: 9, controllerId: 1, pinIsSet: false, pinDialogOpen: false }), { action: 'ignore' });
  assert.deepEqual(decidePinDialogOpen({ senderId: null, controllerId: 1, pinIsSet: false, pinDialogOpen: false }), { action: 'ignore' });
  assert.deepEqual(decidePinDialogOpen({ senderId: 1, controllerId: 1, pinIsSet: true, pinDialogOpen: false }), { action: 'ignore' });
  let windows = 0;
  const first = decidePinDialogOpen({ senderId: 1, controllerId: 1, pinIsSet: false, pinDialogOpen: false });
  assert.equal(first.action, 'open');
  if (first.action === 'open') windows += 1;
  const second = decidePinDialogOpen({ senderId: 1, controllerId: 1, pinIsSet: false, pinDialogOpen: windows === 1 });
  assert.equal(second.action, 'focus');
  assert.equal(windows, 1);
  const main = readFileSync(join(root, 'src/desktop/main.ts'), 'utf8');
  assert.match(main, /decidePinDialogOpen/);
  assert.match(main, /readPin\(/);
  assert.match(main, /fromWebContents\(event\.sender\)/);
});

test('a controller or TV window id cannot call a write channel', async () => {
  const fx = openFx();
  try {
    fx.service.open('pin', PIN_ID);
    fx.service.open('reset', RESET_ID);
    fx.service.open('tunnel', TUNNEL_ID);
    const pinReply = fx.service.setPin(CONTROLLER_ID, PIN, PIN);
    const tvPin = fx.service.setPin(TV_ID, PIN, PIN);
    const resetReply = fx.service.resetLock(CONTROLLER_ID);
    const tunnelReply = fx.service.setTunnel(CONTROLLER_ID, goodTunnel(true));
    const clearReply = fx.service.clearTunnel(TV_ID);
    const flagReply = fx.service.setPublicBypass(CONTROLLER_ID, true);
    assert.equal(pinReply.ok, false);
    assert.equal(tvPin.ok, false);
    assert.equal(resetReply.ok, false);
    assert.equal(tunnelReply.ok, false);
    assert.equal(clearReply.ok, false);
    assert.equal(flagReply.ok, false);
    assert.equal(existsSync(fx.config), false);
    assert.equal(existsSync(tunnelTokenPaths(fx.dir).blob), false);
    assert.equal(existsSync(tunnelTokenPaths(fx.dir).plain), false);
    assert.equal(fx.handle.getTunnelConfig().displayPublic, false);
    assert.equal(fx.stops(), 0);
    assert.equal(secretFree(pinReply, [PIN, TOKEN]), true);
    assert.equal(secretFree(tunnelReply, [PIN, TOKEN]), true);
  } finally {
    await fx.cleanup();
  }
});

test('a write channel registered outside its dialog handler fails', () => {
  const channels: Array<[string, string]> = [
    ['pin:set', 'setPin'],
    ['pin:reset', 'resetLock'],
    ['tunnel:set', 'setTunnel'],
    ['tunnel:clear', 'clearTunnel'],
    ['display:setPublicBypass', 'setPublicBypass'],
  ];
  const sources = walkSources(join(root, 'src'));
  const mainFile = join(root, 'src', 'desktop', 'main.ts');
  const main = readFileSync(mainFile, 'utf8');
  for (const [channel, method] of channels) {
    const hits = sources.filter((file) => {
      const text = readFileSync(file, 'utf8');
      return text.includes(`ipcMain.handle('${channel}'`) || text.includes(`ipcMain.on('${channel}'`);
    });
    assert.deepEqual(hits, [mainFile], channel);
    const body = handlerBody(main, channel);
    assert.match(body, new RegExp(`${method}\\(senderId\\(event\\)`));
    assert.doesNotMatch(body, /writeFileSync|safeStorage\.encryptString/);
  }
});

test('a closed dialog id matches nothing and writes nothing', async () => {
  const fx = openFx();
  try {
    fx.service.open('pin', PIN_ID);
    fx.service.open('tunnel', TUNNEL_ID);
    fx.service.close('pin');
    fx.service.close('tunnel');
    const pinReply = fx.service.setPin(PIN_ID, PIN, PIN);
    const tunnelReply = fx.service.setTunnel(TUNNEL_ID, goodTunnel(false));
    const flagReply = fx.service.setPublicBypass(TUNNEL_ID, true);
    assert.deepEqual(pinReply, { ok: false, error: 'forbidden' });
    assert.equal(tunnelReply.ok, false);
    assert.equal(flagReply.ok, false);
    assert.equal(existsSync(fx.config), false);
    assert.equal(existsSync(tunnelTokenPaths(fx.dir).blob), false);
    assert.equal(secretFree([pinReply, tunnelReply, flagReply, fx.logs], [PIN, TOKEN]), true);
  } finally {
    await fx.cleanup();
  }
});

test('the PIN dialog cannot call tunnel channels and the tunnel dialog cannot call PIN channels', async () => {
  const fx = openFx();
  try {
    fx.service.open('pin', PIN_ID);
    fx.service.open('reset', RESET_ID);
    fx.service.open('tunnel', TUNNEL_ID);
    assert.equal(fx.service.setTunnel(PIN_ID, goodTunnel(true)).ok, false);
    assert.equal(fx.service.clearTunnel(PIN_ID).ok, false);
    assert.equal(fx.service.setPublicBypass(PIN_ID, true).ok, false);
    assert.equal(fx.service.setPin(TUNNEL_ID, PIN, PIN).ok, false);
    assert.equal(fx.service.resetLock(TUNNEL_ID).ok, false);
    assert.equal(fx.service.setPin(RESET_ID, PIN, PIN).ok, false);
    assert.equal(fx.service.resetLock(PIN_ID).ok, false);
    assert.equal(existsSync(fx.config), false);
    assert.equal(existsSync(tunnelTokenPaths(fx.dir).blob), false);
    assert.equal(fx.stops(), 0);
  } finally {
    await fx.cleanup();
  }
});

test('pin:set writes a matching 4 to 12 digit PIN at mode 0600 and drops both session sets', async () => {
  const fx = openFx();
  try {
    fx.service.open('tunnel', TUNNEL_ID);
    const saved = fx.service.setTunnel(TUNNEL_ID, goodTunnel(false));
    assert.equal(saved.ok, true);
    fx.service.open('pin', PIN_ID);
    const first = fx.service.setPin(PIN_ID, PIN, PIN);
    assert.deepEqual(first, { ok: true });
    assert.equal(statSync(fx.config).mode & 0o777, 0o600);
    assert.equal(readFileSync(fx.config, 'utf8').includes(PIN), false);
    assert.equal(verifyPin(PIN, readPin(fx.config)!), true);
    const login = await postPin(fx.handle, PIN);
    assert.equal(login.statusCode, 200);
    const cookie = String(login.headers['set-cookie']).split(';')[0] ?? '';
    assert.equal(fx.handle.sessions.local.size, 1);
    fx.handle.sessions.tunnel.add('remote-session');
    const changed = fx.service.setPin(PIN_ID, NEXT, NEXT);
    assert.deepEqual(changed, { ok: true });
    assert.equal(fx.handle.sessions.local.size, 0);
    assert.equal(fx.handle.sessions.tunnel.size, 0);
    assert.equal(verifyPin(NEXT, readPin(fx.config)!), true);
    assert.equal(verifyPin(PIN, readPin(fx.config)!), false);
    const stale = await fx.handle.local.inject({
      method: 'GET',
      url: '/api/auth/status',
      headers: { host: hostOf(fx.handle), cookie },
    });
    assert.equal(stale.json().authed, false);
    assert.equal((await postPin(fx.handle, PIN)).statusCode, 401);
    assert.equal((await postPin(fx.handle, NEXT)).statusCode, 200);
    const twelve = fx.service.setPin(PIN_ID, '135792468013', '135792468013');
    assert.equal(twelve.ok, true);
    const parsed = JSON.parse(readFileSync(fx.config, 'utf8')) as { teamDomain?: string; token?: string };
    assert.equal(parsed.teamDomain, 'theclockpoker');
    assert.equal(parsed.token, undefined);
    assert.equal(readFileSync(fx.config, 'utf8').includes(TOKEN), false);
    assert.equal(secretFree([first, changed, twelve, fx.logs], [PIN, NEXT, TOKEN, '135792468013']), true);
  } finally {
    await fx.cleanup();
  }
});

test('pin:set accepts a 4-digit non-trivial PIN and rejects trivial and short PINs', async () => {
  const fx = openFx();
  try {
    fx.service.open('pin', PIN_ID);
    assert.deepEqual(fx.service.setPin(PIN_ID, '1357', '1357'), { ok: true });
    assert.equal(verifyPin('1357', readPin(fx.config)!), true);
    const before = readFileSync(fx.config);
    for (const pin of ['123', '0000', '1111', '1234', '9876', '0123', '6789', '3210', '012345', '123456', '1351234']) {
      const reply = fx.service.setPin(PIN_ID, pin, pin);
      assert.deepEqual(reply, { ok: false, error: 'invalid_pin' }, pin);
      assert.deepEqual(readFileSync(fx.config), before);
    }
    fx.handle.setPin('1234');
    assert.equal(verifyPin('1234', readPin(fx.config)!), true);
    assert.equal((await postPin(fx.handle, '1234')).statusCode, 200);
    assert.deepEqual(fx.service.setPin(PIN_ID, '1234', '1234'), { ok: false, error: 'invalid_pin' });
    assert.equal(verifyPin('1234', readPin(fx.config)!), true);
  } finally {
    await fx.cleanup();
  }
});

test('a mismatched or out-of-range PIN writes nothing', async () => {
  const fx = openFx();
  try {
    fx.service.open('pin', PIN_ID);
    assert.equal(fx.service.setPin(PIN_ID, PIN, PIN).ok, true);
    const before = readFileSync(fx.config);
    const cases: Array<[unknown, unknown, string]> = [
      [PIN, '135791', 'mismatch'],
      ['12345', '12345', 'invalid_pin'],
      ['1234567890123', '1234567890123', 'invalid_pin'],
      ['12345a', '12345a', 'invalid_pin'],
      ['123 456', '123 456', 'invalid_pin'],
      ['', '', 'invalid_pin'],
      [PIN, null, 'invalid_pin'],
      [null, PIN, 'invalid_pin'],
    ];
    for (const [entry, confirm, error] of cases) {
      const reply = fx.service.setPin(PIN_ID, entry, confirm);
      assert.deepEqual(reply, { ok: false, error });
      assert.deepEqual(readFileSync(fx.config), before);
      assert.equal(secretFree(reply, [PIN, '135791', '12345', '1234567890123']), true);
    }
  } finally {
    await fx.cleanup();
  }
});

test('closing reset without pin:reset leaves the write lock held', async () => {
  const fx = openFx();
  try {
    fx.service.open('pin', PIN_ID);
    assert.equal(fx.service.setPin(PIN_ID, '1357', '1357').ok, true);
    const now = Date.now();
    for (let i = 0; i < 100; i += 1) {
      fx.handle.lockouts.local.fail('127.0.0.1', now);
      fx.handle.lockouts.tunnel.fail('10.0.0.8', now);
    }
    fx.service.open('reset', RESET_ID);
    fx.service.close('reset');
    assert.equal(fx.handle.lockouts.local.isHard(), true);
    assert.equal(fx.handle.lockouts.tunnel.isHard(), true);
    assert.equal(verifyPin('1357', readPin(fx.config)!), true);
    const resetJs = readFileSync(join(root, 'electron/dialogs/reset.js'), 'utf8');
    assert.equal(resetJs.split('pin:reset').length - 1, 1);
    assert.match(resetJs, /querySelector\('#cancel'\)/);
    assert.match(resetJs, /window\.close\(\)/);
  } finally {
    await fx.cleanup();
  }
});

test('dialog windows are titled, non-modal, and content-sized', () => {
  const main = readFileSync(join(root, 'src/desktop/main.ts'), 'utf8');
  const open = main.slice(main.indexOf('const openDialog'), main.indexOf("ipcMain.handle('pin-dialog:open'"));
  assert.match(open, /parent,/);
  assert.match(open, /modal:\s*false/);
  assert.doesNotMatch(open, /modal:\s*parent/);
  assert.match(open, /useContentSize:\s*true/);
  assert.match(open, /resizable:\s*false/);
  assert.match(open, /closable:\s*true/);
  assert.match(open, /existing\.focus\(\)/);
  assert.match(main, /controllerClosing = true/);
  assert.doesNotMatch(main, /width:\s*440/);
  assert.doesNotMatch(main, /height:\s*360/);
  for (const name of ['pin', 'reset', 'tunnel'] as const) {
    const html = readFileSync(join(root, 'electron/dialogs', `${name}.html`), 'utf8');
    const js = readFileSync(join(root, 'electron/dialogs', `${name}.js`), 'utf8');
    assert.match(html, new RegExp(`data-testid="${name}-cancel"`));
    assert.match(html, new RegExp(`data-testid="${name}-close"`));
    assert.match(html, new RegExp(`data-testid="${name}-note"`));
    assert.match(html, />Cancel</);
    assert.match(html, />Close</);
    assert.match(js, /window\.close\(\)/);
    assert.match(js, /Escape/);
    assert.match(js, /closeButton\.focus\(\)|closeButton\.hidden = false/);
    assert.doesNotMatch(js, /ipcRenderer|dialog:close/);
  }
});

test('pin:reset clears the hard stop on both classes and leaves the hash and the five-minute lock', async () => {
  const fx = openFx();
  try {
    fx.service.open('pin', PIN_ID);
    assert.equal(fx.service.setPin(PIN_ID, PIN, PIN).ok, true);
    const now = Date.now();
    for (let i = 0; i < 100; i += 1) {
      fx.handle.lockouts.local.fail('127.0.0.1', now);
      fx.handle.lockouts.tunnel.fail('10.0.0.8', now);
    }
    assert.equal(fx.handle.lockouts.local.isHard(), true);
    assert.equal(fx.handle.lockouts.tunnel.isHard(), true);
    assert.equal(fx.handle.lockouts.local.isWindowLocked(now), true);
    assert.equal(fx.handle.lockouts.tunnel.isWindowLocked(now), true);
    const before = readFileSync(fx.config);
    fx.service.open('reset', RESET_ID);
    assert.deepEqual(fx.service.resetLock(RESET_ID), { ok: true });
    assert.equal(fx.handle.lockouts.local.isHard(), false);
    assert.equal(fx.handle.lockouts.tunnel.isHard(), false);
    assert.equal(fx.handle.lockouts.local.isWindowLocked(now), true);
    assert.equal(fx.handle.lockouts.tunnel.isWindowLocked(now), true);
    assert.deepEqual(readFileSync(fx.config), before);
    const locked = await postPin(fx.handle, '000000');
    assert.equal(locked.statusCode, 423);
    assert.equal(locked.json().error, 'locked');
    assert.equal(verifyPin(PIN, readPin(fx.config)!), true);
  } finally {
    await fx.cleanup();
  }
});

test('tunnel:set stores ciphertext and never the token in config, sqlite, logs, or the reply', async () => {
  const fx = openFx();
  try {
    fx.service.open('tunnel', TUNNEL_ID);
    const reply = fx.service.setTunnel(TUNNEL_ID, {
      token: TOKEN,
      teamDomain: 'theclockpoker',
      audience: 'audTag1',
    });
    assert.deepEqual(reply, { ok: true, plaintextFallback: false, warning: null });
    const paths = tunnelTokenPaths(fx.dir);
    assert.equal(existsSync(paths.blob), true);
    assert.equal(existsSync(paths.plain), false);
    const kept = fx.service.setTunnel(TUNNEL_ID, { teamDomain: 'theclockpoker2', audience: 'audTag1' });
    assert.equal(kept.ok, true);
    assert.equal(existsSync(paths.blob), true);
    assert.equal(readTunnelFields(fx.config).teamDomain, 'theclockpoker2');
    assert.equal(statSync(paths.blob).mode & 0o777, 0o600);
    assert.equal(readFileSync(paths.blob).includes(Buffer.from(TOKEN)), false);
    const config = JSON.parse(readFileSync(fx.config, 'utf8')) as Record<string, unknown>;
    assert.equal(config.teamDomain, 'theclockpoker2');
    assert.equal(config.audienceTag, 'audTag1');
    assert.equal(config.tunnel_display_public, false);
    assert.equal(JSON.stringify(config).includes(TOKEN), false);
    assert.equal(readFileSync(join(fx.dir, 'theclockpoker.sqlite')).includes(Buffer.from(TOKEN)), false);
    const settings = fx.service.tunnelSettings(TUNNEL_ID);
    assert.equal(settings.ok, true);
    if (settings.ok) {
      assert.equal(settings.tokenConfigured, true);
      assert.equal(settings.plaintextFallback, false);
      assert.equal(settings.warning, null);
      assert.equal(settings.displayPublic, false);
      assert.equal(Object.hasOwn(settings, 'token'), false);
    }
    const status = tunnelStatusForWindow(CONTROLLER_ID, CONTROLLER_ID, {
      plaintextFallback: existsSync(paths.plain),
    });
    assert.deepEqual(status, { remote: 'down' });
    assert.equal(tunnelStatusForWindow(TV_ID, CONTROLLER_ID), null);
    assert.equal(fx.stops(), 0);
    assert.equal(secretFree([reply, settings, status, fx.logs], [TOKEN]), true);
  } finally {
    await fx.cleanup();
  }
});

test('plaintext fallback is mode 0600 and the controller warning does not include the token', async () => {
  const fx = openFx({ encryption: false });
  try {
    fx.service.open('tunnel', TUNNEL_ID);
    const reply = fx.service.setTunnel(TUNNEL_ID, goodTunnel(false));
    assert.equal(reply.ok, true);
    if (reply.ok) {
      assert.equal(reply.plaintextFallback, true);
      assert.equal(reply.warning, PLAINTEXT_TUNNEL_WARNING);
    }
    const paths = tunnelTokenPaths(fx.dir);
    assert.equal(existsSync(paths.blob), false);
    assert.equal(readFileSync(paths.plain, 'utf8'), `${TOKEN}\n`);
    assert.equal(statSync(paths.plain).mode & 0o777, 0o600);
    const settings = fx.service.tunnelSettings(TUNNEL_ID);
    assert.equal(settings.ok, true);
    if (settings.ok) assert.equal(settings.warning, PLAINTEXT_TUNNEL_WARNING);
    const status = tunnelStatusForWindow(CONTROLLER_ID, CONTROLLER_ID, {
      plaintextFallback: existsSync(paths.plain),
    });
    assert.equal(status?.warning, PLAINTEXT_TUNNEL_WARNING);
    assert.equal(JSON.stringify(status).includes(TOKEN), false);
    assert.equal(readFileSync(fx.config, 'utf8').includes(TOKEN), false);
    assert.equal(secretFree([reply, settings, fx.logs], [TOKEN]), true);
  } finally {
    await fx.cleanup();
  }
});

test('team domain and audience tag are rejected without writing', async () => {
  const fx = openFx();
  try {
    fx.service.open('tunnel', TUNNEL_ID);
    assert.equal(fx.service.setTunnel(TUNNEL_ID, goodTunnel(false)).ok, true);
    const before = readFileSync(fx.config);
    const blob = readFileSync(tunnelTokenPaths(fx.dir).blob);
    const badDomains = ['', 'TheClockPoker', '-theclockpoker', 'theclockpoker-', 'bad.domain', 'theclockpoker_room', 'a'.repeat(64), 'https://theclockpoker.cloudflareaccess.com'];
    for (const teamDomain of badDomains) {
      const reply = fx.service.setTunnel(TUNNEL_ID, { ...goodTunnel(false), teamDomain });
      assert.equal(reply.ok, false);
      if (!reply.ok) assert.equal(reply.error, 'invalid_domain');
    }
    for (const audience of ['', 'a'.repeat(129), 'aud tag', 'aud\ttag', 'line\nbreak']) {
      const reply = fx.service.setTunnel(TUNNEL_ID, { ...goodTunnel(false), audience });
      assert.equal(reply.ok, false);
      if (!reply.ok) assert.equal(reply.error, 'invalid_audience');
    }
    const flagged = fx.service.setTunnel(TUNNEL_ID, { ...goodTunnel(false), displayPublic: 'true' });
    assert.equal(flagged.ok, false);
    const broken = fx.service.setTunnel(TUNNEL_ID, { ...goodTunnel(false), token: 'has\nnewline' });
    assert.equal(broken.ok, false);
    assert.deepEqual(readFileSync(fx.config), before);
    assert.deepEqual(readFileSync(tunnelTokenPaths(fx.dir).blob), blob);
    assert.equal(fx.stops(), 0);
    const accepted = fx.service.setTunnel(TUNNEL_ID, { ...goodTunnel(false), audience: 'a'.repeat(128) });
    assert.equal(accepted.ok, true);
    assert.equal(readTunnelFields(fx.config).audienceTag, 'a'.repeat(128));
    assert.equal(teamDomainOk('a'), true);
    assert.equal(teamDomainOk('a-b'), true);
    assert.equal(teamDomainOk('a'.repeat(63)), true);
    assert.equal(audienceOk('a'.repeat(128)), true);
    assert.equal(audienceOk('a'.repeat(129)), false);
  } finally {
    await fx.cleanup();
  }
});

test('tunnel:clear removes both token files and stops the child without touching the hash', async () => {
  const fx = openFx();
  try {
    fx.service.open('pin', PIN_ID);
    fx.service.open('tunnel', TUNNEL_ID);
    assert.equal(fx.service.setPin(PIN_ID, PIN, PIN).ok, true);
    assert.equal(fx.service.setTunnel(TUNNEL_ID, goodTunnel(false)).ok, true);
    writePlainNextToBlob(fx.dir);
    const hash = (JSON.parse(readFileSync(fx.config, 'utf8')) as { scrypt: { hash: string } }).scrypt.hash;
    const cleared = fx.service.clearTunnel(TUNNEL_ID);
    assert.deepEqual(cleared, { ok: true });
    assert.equal(existsSync(tunnelTokenPaths(fx.dir).blob), false);
    assert.equal(existsSync(tunnelTokenPaths(fx.dir).plain), false);
    assert.equal(fx.stops(), 1);
    const emptied = fx.service.setTunnel(TUNNEL_ID, { ...goodTunnel(false), token: '' });
    assert.equal(emptied.ok, true);
    assert.equal(fx.stops(), 2);
    const parsed = JSON.parse(readFileSync(fx.config, 'utf8')) as { scrypt: { hash: string }; token?: string };
    assert.equal(parsed.scrypt.hash, hash);
    assert.equal(parsed.token, undefined);
    assert.equal(secretFree([cleared, emptied, fx.logs], [PIN, TOKEN]), true);
  } finally {
    await fx.cleanup();
  }
});

test('display:setPublicBypass reloads the flag and no HTTP route can flip it', async () => {
  const fx = openFx();
  try {
    fx.service.open('tunnel', TUNNEL_ID);
    assert.equal(fx.service.setTunnel(TUNNEL_ID, goodTunnel(false)).ok, true);
    assert.equal(fx.handle.getTunnelConfig().displayPublic, false);
    assert.deepEqual(fx.service.setPublicBypass(CONTROLLER_ID, true), { ok: false, error: 'forbidden' });
    assert.equal(readTunnelFields(fx.config).displayPublic, false);
    assert.deepEqual(fx.service.setPublicBypass(TUNNEL_ID, true), { ok: true });
    assert.equal(fx.handle.getTunnelConfig().displayPublic, true);
    assert.equal(readTunnelFields(fx.config).displayPublic, true);
    assert.equal(statSync(fx.config).mode & 0o777, 0o600);
    const body = JSON.stringify({ tunnel_display_public: false, displayPublic: false, token: TOKEN });
    const localRoutes = fx.handle.local.printRoutes();
    const tunnelRoutes = fx.handle.tunnel.printRoutes();
    for (const path of ['/api/pin', '/api/tunnel', '/api/reset-writes', '/api/display/public']) {
      assert.equal(localRoutes.includes(path), false, path);
      assert.equal(tunnelRoutes.includes(path), false, path);
    }
    for (const route of APP_ROUTES) {
      if (route.url === '/events' || route.url === '/api/events') continue;
      await hit(fx.handle.local, route.method, route.url, body, `127.0.0.1:${fx.handle.localPort}`);
      await hit(fx.handle.tunnel, route.method, route.url, body, 'clock.example.com');
    }
    for (const path of ['/api/pin', '/api/tunnel', '/api/reset-writes', '/api/display/public']) {
      const denied = await hit(fx.handle.local, 'POST', path, body, `127.0.0.1:${fx.handle.localPort}`);
      assert.equal(denied.statusCode, 404, path);
      const remote = await hit(fx.handle.tunnel, 'POST', path, body, 'clock.example.com');
      assert.notEqual(remote.statusCode, 200, path);
    }
    assert.equal(readTunnelFields(fx.config).displayPublic, true);
    assert.equal(readFileSync(fx.config, 'utf8').includes(TOKEN), false);
    assert.equal(secretFree(fx.logs, [TOKEN]), true);
  } finally {
    await fx.cleanup();
  }
});

test('Windows ACL runs on the empty temp file and a failure writes no hash', async () => {
  const seen: string[] = [];
  const fx = openFx({
    platform: 'win32',
    acl(file) {
      seen.push(file);
      assert.equal(statSync(file).size, 0);
    },
  });
  try {
    fx.service.open('pin', PIN_ID);
    assert.equal(fx.service.setPin(PIN_ID, PIN, PIN).ok, true);
    assert.equal(seen.length > 0, true);
    assert.equal(readFileSync(fx.config, 'utf8').includes(PIN), false);
  } finally {
    await fx.cleanup();
  }

  const blocked = openFx({
    platform: 'win32',
    acl() {
      throw new Error('ACL grant failed');
    },
  });
  try {
    blocked.service.open('pin', PIN_ID);
    const reply = blocked.service.setPin(PIN_ID, PIN, PIN);
    assert.deepEqual(reply, { ok: false, error: 'io' });
    assert.equal(existsSync(blocked.config), false);
    assert.equal(secretFree(reply, [PIN]), true);
  } finally {
    await blocked.cleanup();
  }
});

test('the desktop ACL grants the user and Administrators and removes Everyone and Users', () => {
  const calls: string[][] = [];
  applyRestrictiveAcl('C:\\data\\config.json', {
    platform: 'win32',
    user: 'room-user',
    exec(_command, args) {
      calls.push([...args]);
      return { status: 0 };
    },
  });
  assert.deepEqual(calls[0], restrictiveAclGrantArgs('C:\\data\\config.json', 'room-user'));
  assert.deepEqual(calls[1], restrictiveAclRemoveArgs('C:\\data\\config.json'));
  assert.ok(calls[0]?.includes('/inheritance:r'));
  assert.ok(calls[0]?.includes('room-user:(F)'));
  assert.ok(calls[0]?.includes('*S-1-5-32-544:(F)'));
  assert.ok(calls[1]?.includes('*S-1-1-0'));
  assert.ok(calls[1]?.includes('*S-1-5-32-545'));
  assert.throws(() =>
    applyRestrictiveAcl('C:\\data\\config.json', {
      platform: 'win32',
      user: 'room-user',
      exec() {
        return { status: 1, stderr: 'access denied' };
      },
    }),
  );
  let linux = 0;
  applyRestrictiveAcl('/tmp/config.json', {
    platform: 'linux',
    exec() {
      linux += 1;
      return { status: 0 };
    },
  });
  assert.equal(linux, 0);
});

test('savePin keeps tunnel fields and drops a token key', () => {
  const dir = mkdtempSync(join(tmpdir(), 't202-pin-'));
  const config = join(dir, 'config.json');
  try {
    const previous = { token: TOKEN, teamDomain: 'theclockpoker', tunnel_display_public: true, audienceTag: 'audTag1' };
    writeConfig(config, previous);
    savePin(config, PIN);
    const text = readFileSync(config, 'utf8');
    assert.equal(text.includes(PIN), false);
    assert.equal(text.includes(TOKEN), false);
    const parsed = JSON.parse(text) as { token?: string; teamDomain?: string; tunnel_display_public?: boolean };
    assert.equal(parsed.token, undefined);
    assert.equal(parsed.teamDomain, 'theclockpoker');
    assert.equal(parsed.tunnel_display_public, true);
    assert.equal(verifyPin(PIN, readPin(config)!), true);
    assert.equal(statSync(config).mode & 0o777, 0o600);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function goodTunnel(displayPublic: boolean) {
  return { token: TOKEN, teamDomain: 'theclockpoker', audience: 'audTag1', displayPublic };
}

function writePlainNextToBlob(dir: string): void {
  writeFileSync(tunnelTokenPaths(dir).plain, 'placeholder\n', { mode: 0o600 });
}

function writeConfig(file: string, value: unknown): void {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value)}\n`, { mode: 0o600 });
}

type Fx = {
  dir: string;
  config: string;
  logs: string[];
  handle: DesktopHandle;
  service: DialogService;
  stops: () => number;
  cleanup: () => Promise<void>;
};

function openFx(options?: { platform?: NodeJS.Platform; encryption?: boolean; acl?: (file: string) => void }): Fx {
  const dir = mkdtempSync(join(tmpdir(), 't202-'));
  const logs: string[] = [];
  const log = trackingLog(logs);
  const handle = createDesktopServers({
    dataDir: dir,
    localPort: 8123,
    tunnelPort: 8124,
    publicHosts: ['clock.example.com'],
    sleep: async () => {},
    log,
  });
  let stops = 0;
  const service = new DialogService({
    platform: options?.platform ?? 'linux',
    dataDir: dir,
    configPath: join(dir, 'config.json'),
    safeStorage: {
      isEncryptionAvailable: () => options?.encryption !== false,
      encryptString(plain) {
        if (options?.encryption === false) throw new Error('encrypt should not be called');
        return Buffer.from(Buffer.from(plain, 'utf8').map((byte) => byte ^ 0x5a));
      },
    },
    applyAcl: options?.acl ?? (() => {}),
    stopChild() {
      stops += 1;
    },
    setPin: (pin, hooks) => handle.setPin(pin, hooks),
    clearHardStops: () => handle.clearHardStops(),
    reloadTunnelConfig: () => handle.reloadTunnelConfig(),
    getTunnelConfig: () => handle.getTunnelConfig(),
  });
  return {
    dir,
    config: join(dir, 'config.json'),
    logs,
    handle,
    service,
    stops: () => stops,
    async cleanup() {
      await handle.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function trackingLog(logs: string[]): Log {
  const push = (message: string) => {
    logs.push(message);
  };
  return { info: push, warn: push, error: push };
}

function hostOf(handle: DesktopHandle): string {
  return `127.0.0.1:${handle.localPort}`;
}

function postPin(handle: DesktopHandle, pin: string) {
  return handle.local.inject({
    method: 'POST',
    url: '/api/login',
    headers: { host: hostOf(handle), origin: `http://${hostOf(handle)}`, 'content-type': 'application/json' },
    payload: { pin },
  });
}

function hit(server: DesktopHandle['local'], method: string, url: string, body: string, host: string) {
  return server.inject({
    method: method as 'GET' | 'POST',
    url,
    headers: {
      host,
      origin: host === 'clock.example.com' ? 'https://clock.example.com' : `http://${host}`,
      'content-type': 'application/json',
    },
    payload: body,
  });
}

function invoked(source: string): string[] {
  return [...source.matchAll(/invoke\(\s*'([^']+)'/g)].map((match) => match[1] ?? '');
}

function secretFree(value: unknown, secrets: string[]): boolean {
  const text = JSON.stringify(value);
  return secrets.every((secret) => secret.length === 0 || !text.includes(secret));
}

function dialogOpenDecisions(page: string, urls: string[]): { action: string }[] {
  const decisions: { action: string }[] = [];
  attachContentsGuards({
    setWindowOpenHandler(handler) {
      for (const url of urls) decisions.push(handler({ url }));
    },
    on() {},
  }, page);
  return decisions;
}

function preventable(): Preventable & { prevented: boolean } {
  return {
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  };
}

function walkSources(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const file = join(dir, name);
    if (statSync(file).isDirectory()) walkSources(file, acc);
    else if (file.endsWith('.ts')) acc.push(file);
  }
  return acc;
}

function handlerBody(source: string, channel: string): string {
  const marker = `ipcMain.handle('${channel}'`;
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, channel);
  assert.equal(source.indexOf(marker, start + marker.length), -1, channel);
  const next = source.indexOf('ipcMain.handle(', start + marker.length);
  return source.slice(start, next === -1 ? source.length : next);
}
