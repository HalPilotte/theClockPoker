'use strict';

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('node:path');

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-gpu');

const root = path.join(__dirname, '..');

function prefs(preload) {
  return {
    preload,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    devTools: false,
  };
}

app.whenReady().then(async () => {
  const report = { electron: process.versions.electron, windows: {} };
  ipcMain.handle('pin:set', (event) => {
    report.windows.pinSender = BrowserWindow.fromWebContents(event.sender)?.id ?? null;
    return { ok: false, error: 'mismatch' };
  });
  ipcMain.handle('pin:reset', (event) => {
    report.windows.resetSender = BrowserWindow.fromWebContents(event.sender)?.id ?? null;
    return { ok: true };
  });
  ipcMain.handle('tunnel:settings', () => ({
    ok: true,
    teamDomain: '',
    audienceTag: '',
    displayPublic: false,
    tokenConfigured: false,
    plaintextFallback: false,
    warning: null,
  }));
  ipcMain.handle('tunnel:set', (event) => {
    report.windows.tunnelSender = BrowserWindow.fromWebContents(event.sender)?.id ?? null;
    return { ok: false, error: 'invalid_domain' };
  });
  ipcMain.handle('tunnel:clear', () => ({ ok: true }));
  ipcMain.handle('display:setPublicBypass', (event) => {
    report.windows.bypassSender = BrowserWindow.fromWebContents(event.sender)?.id ?? null;
    return { ok: false, error: 'forbidden' };
  });
  ipcMain.handle('tunnel:status', () => ({ remote: 'down' }));

  const pin = await openDialog('pin.html', 'preload-pin.cjs');
  const reset = await openDialog('reset.html', 'preload-reset.cjs');
  const tunnel = await openDialog('tunnel.html', 'preload-tunnel.cjs');
  const controller = await openPage('preload-control.cjs');
  const tv = await openPage('preload-display.cjs');
  report.windows.pin = await describe(pin, 'pin');
  report.windows.reset = await describe(reset, 'reset');
  report.windows.tunnel = await describe(tunnel, 'tunnel');
  report.windows.controller = await describe(controller, 'controller');
  report.windows.tv = await describe(tv, 'tv');
  report.windows.pinCall = await pin.webContents.executeJavaScript(
    'window.theclockpoker["pin:set"]("111111","222222")',
    true,
  );
  report.windows.pinSenderMatches = report.windows.pinSender === pin.id;
  report.windows.controllerHasPin = await controller.webContents.executeJavaScript(
    'typeof window.theclockpoker["pin:set"]',
    true,
  );
  const stayed = pin.webContents.getURL();
  await pin.webContents.executeJavaScript('window.location.href = "https://example.com"', true).catch(() => {});
  report.windows.navigationStayed = pin.webContents.getURL() === stayed;
  process.stdout.write(`${JSON.stringify(report)}\n`);
  app.exit(0);
}).catch((error) => {
  process.stderr.write(`${error && error.stack ? error.stack : error}\n`);
  app.exit(1);
});

function openDialog(html, preload) {
  const win = new BrowserWindow({
    show: false,
    width: 420,
    height: 320,
    webPreferences: prefs(path.join(root, 'electron', preload)),
  });
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.webContents.on('will-redirect', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  return load(win, () => win.loadFile(path.join(root, 'electron/dialogs', html)));
}

function openPage(preload) {
  const win = new BrowserWindow({ show: false, webPreferences: prefs(path.join(root, 'electron', preload)) });
  return load(win, () => win.loadURL('data:text/html,<!doctype html><title>x</title>'));
}

function load(win, start) {
  const done = new Promise((resolve, reject) => {
    win.webContents.once('did-finish-load', () => resolve(win));
    win.webContents.once('did-fail-load', (_event, code, description) => {
      reject(new Error(`${description} (${code})`));
    });
  });
  void start();
  return done;
}

async function describe(win, kind) {
  const keys = await win.webContents.executeJavaScript(
    'window.theclockpoker ? Object.keys(window.theclockpoker) : []',
    true,
  );
  return {
    kind,
    id: win.id,
    url: win.webContents.getURL(),
    keys,
  };
}
