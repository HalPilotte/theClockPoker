import { isAllowedNavigation } from './navigation.js';

export type WebPreferences = {
  contextIsolation: true;
  nodeIntegration: false;
  sandbox: true;
  webSecurity: true;
  allowRunningInsecureContent: false;
  webviewTag: false;
  devTools: boolean;
  preload: string;
};

export function contentWebPreferences(preload: string, isPackaged: boolean): WebPreferences {
  return {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    devTools: devtoolsAllowed(isPackaged),
    preload,
  };
}

export function devtoolsAllowed(isPackaged: boolean): boolean {
  if (isPackaged) return false;
  return false;
}

export type Preventable = { preventDefault(): void };

export type GuardSession = {
  setPermissionRequestHandler(
    handler: (webContents: unknown, permission: string, callback: (allow: boolean) => void) => void,
  ): void;
  setPermissionCheckHandler(handler: (webContents: unknown, permission: string) => boolean): void;
};

export type GuardContents = {
  setWindowOpenHandler(handler: (details: unknown) => { action: 'allow' | 'deny' }): void;
  on(event: string, handler: (event: Preventable, target?: unknown) => void): void;
};

export function attachSessionGuards(guardSession: GuardSession): void {
  guardSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
  guardSession.setPermissionCheckHandler(() => false);
}

function exactPageAllow(allowed: string): boolean {
  try {
    const rule = new URL(allowed);
    return rule.pathname !== '/' && rule.pathname !== '';
  } catch {
    return false;
  }
}

function openTarget(details: unknown): string {
  if (details && typeof details === 'object' && 'url' in details) return String((details as { url: unknown }).url);
  return '';
}

export function attachContentsGuards(contents: GuardContents, allowedOrigin: string): void {
  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  contents.setWindowOpenHandler((details) => {
    if (exactPageAllow(allowedOrigin) && isAllowedNavigation(openTarget(details), allowedOrigin)) {
      return { action: 'allow' };
    }
    return { action: 'deny' };
  });
  const guard = (event: Preventable, target?: unknown) => {
    if (!isAllowedNavigation(navigationTarget(target), allowedOrigin)) event.preventDefault();
  };
  contents.on('will-navigate', guard);
  contents.on('will-redirect', guard);
  contents.on('will-frame-navigate', guard);
}

export function attachWindowGuards(guardSession: GuardSession, contents: GuardContents, allowedOrigin: string): void {
  attachSessionGuards(guardSession);
  attachContentsGuards(contents, allowedOrigin);
}

function navigationTarget(target: unknown): string {
  if (typeof target === 'string') return target;
  if (target && typeof target === 'object' && 'url' in target) return String((target as { url: unknown }).url);
  return '';
}
