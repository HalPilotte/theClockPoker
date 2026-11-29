import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, Menu, dialog, ipcMain, powerSaveBlocker, protocol, safeStorage, screen, session, type Display, type IpcMainInvokeEvent } from 'electron';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { DesktopHandle } from '../server.js';
import { bootDesktopIpc } from '../config-file.js';
import { applyRestrictiveAcl } from './acl.js';
import { bindDesktopUserData } from './data-dir.js';
import { classifyDialogRequest, dialogAssetPath, dialogPageUrl, DIALOG_PARTITION, DIALOG_SCHEME } from './dialog-protocol.js';
import { DialogService, dialogKindForAction, type DialogKind } from './dialogs.js';
import { DOCUMENT_CSP } from './tunnel-policy.js';
import { TvKeepAwake } from './keep-awake.js';
import { securityMenu, ShellModel, type DisplayInfo, type WindowPlacement } from './layout.js';
import { cloudflaredResourcePath } from './cloudflared-path.js';
import { createCloudflaredSupervisor } from './cloudflared-supervisor.js';
import { startDesktop } from './runtime.js';
import { readTunnelToken, tunnelTokenPaths } from './tunnel-config.js';
import { tunnelStatusForWindow } from './tunnel-status.js';
import { TvPresenter } from './tv-window.js';
import { readPin } from '../pin.js';
import { decidePinDialogOpen } from './pin-dialog-open.js';
import { attachContentsGuards, attachSessionGuards, contentWebPreferences, type GuardContents, type GuardSession } from './window-policy.js';

protocol.registerSchemesAsPrivileged([
  {
    scheme: DIALOG_SCHEME,
    privileges: {
      standard: true,
      secure: true,
    },
  },
]);

function resolveOrExit(): string {
  try {
    return bindDesktopUserData(app, process.env, process.platform, homedir());
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Refusing to start');
    process.exit(1);
  }
}

const dataDir = resolveOrExit();

function preloadPath(name: string): string {
  return fileURLToPath(new URL(`../../../electron/${name}`, import.meta.url));
}

function toDisplay(display: Display): DisplayInfo {
  return {
    id: display.id,
    internal: display.internal,
    bounds: {
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
    },
  };
}

const DIALOG_UI: Record<DialogKind, { preload: string; title: string; width: number; height: number }> = {
  pin: { preload: 'preload-pin.cjs', title: 'Set / Change Staff PIN', width: 520, height: 700 },
  reset: { preload: 'preload-reset.cjs', title: 'Reset Write Lock', width: 560, height: 560 },
  tunnel: { preload: 'preload-tunnel.cjs', title: 'Tunnel Setup', width: 600, height: 860 },
};

void app.whenReady().then(async () => {
  let closing = false;
  let runtime: DesktopHandle;
  try {
    runtime = await startDesktop({ env: process.env });
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Failed to start');
    app.exit(1);
    return;
  }
  const origin = `http://127.0.0.1:${runtime.localPort}`;
  const dialogSession = session.fromPartition(DIALOG_PARTITION);
  attachSessionGuards(dialogSession as unknown as GuardSession);
  app.on('web-contents-created', (_event, contents) => {
    if (contents.session !== dialogSession) return;
    contents.on('will-attach-webview', (event) => {
      event.preventDefault();
    });
  });
  dialogSession.protocol.handle(DIALOG_SCHEME, (request) => {
    const decision = classifyDialogRequest(request.method, request.url);
    const headers = {
      'content-type': decision.ok ? decision.contentType : 'text/plain; charset=utf-8',
      'x-content-type-options': 'nosniff',
      'content-security-policy': DOCUMENT_CSP,
    };
    if (!decision.ok) return new Response(null, { status: 404, headers });
    try {
      const bytes = readFileSync(dialogAssetPath(app.getAppPath(), decision.relativePath));
      return new Response(new Uint8Array(bytes), { status: 200, headers });
    } catch {
      return new Response(null, { status: 404, headers });
    }
  });
  console.log(`local listener 127.0.0.1:${runtime.localPort}`);
  console.log(`tunnel listener 127.0.0.1:${runtime.tunnelPort}`);
  attachSessionGuards(session.defaultSession as unknown as GuardSession);
  const supervisor = createCloudflaredSupervisor({
    binaryPath: cloudflaredResourcePath({
      platform: process.platform,
      resourcesPath: process.resourcesPath,
      envPath: process.env.THECLOCKPOKER_CLOUDFLARED,
    }),
    dataDir,
    platform: process.platform,
    arch: process.arch,
    log: {
      info: (message) => console.log(message),
      warn: (message) => console.warn(message),
      error: (message) => console.error(message),
    },
    readToken: () =>
      readTunnelToken(dataDir, {
        isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
        decryptString: (buffer) => safeStorage.decryptString(buffer),
      }),
  });
  supervisor.sync();
  const dialogs = new DialogService({
    platform: process.platform,
    dataDir,
    configPath: join(dataDir, 'config.json'),
    safeStorage: {
      isEncryptionAvailable: () => safeStorage.isEncryptionAvailable(),
      encryptString: (plainText) => safeStorage.encryptString(plainText),
    },
    applyAcl: (file) => applyRestrictiveAcl(file),
    stopChild: () => supervisor.sync(),
    setPin: (pin, hooks) => runtime.setPin(pin, hooks),
    clearHardStops: () => runtime.clearHardStops(),
    reloadTunnelConfig: () => runtime.reloadTunnelConfig(),
    getTunnelConfig: () => runtime.getTunnelConfig(),
  });

  let controller: BrowserWindow | null = null;
  let controllerClosing = false;
  bootDesktopIpc(() => {
  ipcMain.handle('tunnel:status', (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    const controllerId = controller && !controller.isDestroyed() ? controller.id : null;
    return tunnelStatusForWindow(owner?.id ?? null, controllerId, {
      remote: supervisor.remote(),
      plaintextFallback: existsSync(tunnelTokenPaths(dataDir).plain),
    });
  });
  ipcMain.handle('pin:set', (event, entry: unknown, confirm: unknown) => dialogs.setPin(senderId(event), entry, confirm));
  ipcMain.handle('pin:reset', (event) => dialogs.resetLock(senderId(event)));
  ipcMain.handle('tunnel:set', (event, payload: unknown) => {
    const reply = dialogs.setTunnel(senderId(event), payload);
    if (reply.ok) supervisor.sync();
    return reply;
  });
  ipcMain.handle('tunnel:clear', (event) => {
    const reply = dialogs.clearTunnel(senderId(event));
    if (reply.ok) supervisor.sync();
    return reply;
  });
  ipcMain.handle('tunnel:settings', (event) => dialogs.tunnelSettings(senderId(event)));
  ipcMain.handle('display:setPublicBypass', (event, value: unknown) => dialogs.setPublicBypass(senderId(event), value));
  });

  const model = new ShellModel(screen.getAllDisplays().map(toDisplay), screen.getPrimaryDisplay().id);
  const keepAwake = new TvKeepAwake(powerSaveBlocker, (message) => {
    console.log(`message box: ${message}`);
    if (!controller || controller.isDestroyed()) return;
    void dialog.showMessageBox(controller, {
      type: 'warning',
      title: 'theClockPoker High Hand Clock',
      message,
    });
  });

  const createWindow = (placement: WindowPlacement, url: string, preload: string): BrowserWindow => {
    const win = new BrowserWindow({
      x: placement.x,
      y: placement.y,
      width: placement.width,
      height: placement.height,
      fullscreen: placement.fullscreen,
      frame: placement.frame,
      kiosk: false,
      autoHideMenuBar: placement.fullscreen,
      webPreferences: contentWebPreferences(preload, app.isPackaged),
    });
    attachSessionGuards(win.webContents.session as unknown as GuardSession);
    attachContentsGuards(win.webContents as unknown as GuardContents, origin);
    void win.loadURL(url);
    return win;
  };

  const tv = new TvPresenter(keepAwake, (placement) =>
    createWindow(placement, `${origin}/display`, preloadPath('preload-display.cjs')),
  );

  const openDialogs = new Map<DialogKind, BrowserWindow>();
  const openDialog = (kind: DialogKind) => {
    const existing = openDialogs.get(kind);
    if (existing && !existing.isDestroyed()) {
      existing.focus();
      return;
    }
    const spec = DIALOG_UI[kind];
    const parent = controller && !controller.isDestroyed() ? controller : undefined;
    const win = new BrowserWindow({
      parent,
      modal: false,
      width: spec.width,
      height: spec.height,
      useContentSize: true,
      show: false,
      autoHideMenuBar: true,
      closable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      resizable: false,
      title: spec.title,
      webPreferences: {
        ...contentWebPreferences(preloadPath(spec.preload), app.isPackaged),
        session: dialogSession,
      },
    });
    dialogs.open(kind, win.id);
    openDialogs.set(kind, win);
    win.on('closed', () => {
      dialogs.close(kind);
      if (openDialogs.get(kind) === win) openDialogs.delete(kind);
      if (controllerClosing || !controller || controller.isDestroyed()) return;
      controller.show();
      controller.focus();
      controller.webContents.focus();
    });
    attachSessionGuards(win.webContents.session as unknown as GuardSession);
    attachContentsGuards(win.webContents as unknown as GuardContents, dialogPageUrl(kind));
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.show();
    });
    void win.loadURL(dialogPageUrl(kind)).catch(() => {
      /* A dialog that does not render fails the packaged blank check. */
    });
  };

  ipcMain.handle('pin-dialog:open', (event) => {
    const owner = BrowserWindow.fromWebContents(event.sender);
    const controllerId = controller && !controller.isDestroyed() ? controller.id : null;
    const existing = openDialogs.get('pin');
    const decision = decidePinDialogOpen({
      senderId: owner?.id ?? null,
      controllerId,
      pinIsSet: readPin(join(dataDir, 'config.json')) !== null,
      pinDialogOpen: Boolean(existing && !existing.isDestroyed()),
    });
    if (decision.action === 'ignore') return;
    if (decision.action === 'focus' && existing && !existing.isDestroyed()) {
      existing.focus();
      return;
    }
    openDialog('pin');
  });

  const initial = model.layout();
  controller = createWindow(initial.controller, `${origin}/control`, preloadPath('preload-control.cjs'));
  console.log('controller window open');
  controller.on('close', () => {
    controllerClosing = true;
    for (const dialog of openDialogs.values()) {
      if (!dialog.isDestroyed()) dialog.close();
    }
  });
  controller.on('closed', () => {
    controller = null;
    if (!closing) app.quit();
  });
  tv.present(initial.tv);
  console.log('tv window open');

  const applyMenu = () => {
    const template: Electron.MenuItemConstructorOptions[] = [];
    if (process.platform === 'darwin') template.push({ role: 'appMenu' });
    template.push({
      label: 'Security',
      submenu: securityMenu().map((item) => ({
        label: item.label,
        enabled: item.enabled,
        click: () => {
          const kind = dialogKindForAction(item.action);
          if (kind) openDialog(kind);
        },
      })),
    });
    template.push({
      label: 'Display',
      submenu: model.menu().map((item) => ({
        label: item.label,
        enabled: item.enabled,
        click: () => {
          if (item.action === 'move-tv') {
            const placement = model.moveToHdmi();
            if (placement) tv.present(placement);
            return;
          }
          tv.toggleFullscreen(process.platform);
        },
      })),
    });
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  };
  applyMenu();

  screen.on('display-added', (_event, display) => {
    model.onDisplayAdded(toDisplay(display));
    applyMenu();
  });
  screen.on('display-removed', (_event, display) => {
    model.onDisplayRemoved(display.id);
    applyMenu();
  });

  app.on('before-quit', (event) => {
    keepAwake.onBeforeQuit();
    if (closing) return;
    event.preventDefault();
    closing = true;
    void supervisor.quit().finally(() => runtime.close().finally(() => app.quit()));
  });
});

function senderId(event: IpcMainInvokeEvent): number | null {
  return BrowserWindow.fromWebContents(event.sender)?.id ?? null;
}
