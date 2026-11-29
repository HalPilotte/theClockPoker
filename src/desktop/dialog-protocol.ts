import { join } from 'node:path';
import type { DialogKind } from './dialogs.js';

export const DIALOG_SCHEME = 'clockdialog';
export const DIALOG_HOST = 'app';
/** In-memory session. A `persist:` prefix would write the partition to disk. */
export const DIALOG_PARTITION = 'clockdialog';

export function dialogPartitionIsMemoryOnly(partition: string): boolean {
  return partition.length > 0 && !partition.startsWith('persist:');
}

const HTML = 'text/html; charset=utf-8';
const CSS = 'text/css; charset=utf-8';
const JS = 'text/javascript; charset=utf-8';

const ASSET_MAP = {
  '/pin.html': { relativePath: 'electron/dialogs/pin.html', contentType: HTML },
  '/reset.html': { relativePath: 'electron/dialogs/reset.html', contentType: HTML },
  '/tunnel.html': { relativePath: 'electron/dialogs/tunnel.html', contentType: HTML },
  '/pin.js': { relativePath: 'electron/dialogs/pin.js', contentType: JS },
  '/reset.js': { relativePath: 'electron/dialogs/reset.js', contentType: JS },
  '/tunnel.js': { relativePath: 'electron/dialogs/tunnel.js', contentType: JS },
  '/dialog.css': { relativePath: 'electron/dialogs/dialog.css', contentType: CSS },
  '/theme.css': { relativePath: 'dist/public/theme.css', contentType: CSS },
} as const;

export type DialogAssetPath = (typeof ASSET_MAP)[keyof typeof ASSET_MAP]['relativePath'];

export type DialogDecision =
  | { ok: false }
  | { ok: true; relativePath: DialogAssetPath; contentType: string };

export function dialogPageUrl(kind: DialogKind): string {
  const file = kind === 'pin' ? 'pin.html' : kind === 'reset' ? 'reset.html' : 'tunnel.html';
  return `${DIALOG_SCHEME}://${DIALOG_HOST}/${file}`;
}

/** Exact key. The pathname is not a filesystem path. */
export function lookupDialogPath(pathname: string): DialogDecision {
  if (pathname.includes('%') || pathname.includes('\\')) return { ok: false };
  const asset = ASSET_MAP[pathname as keyof typeof ASSET_MAP];
  if (!asset) return { ok: false };
  return { ok: true, relativePath: asset.relativePath, contentType: asset.contentType };
}

/**
 * Pure lookup. The handler calls this with the URL it was given.
 * `new URL` resolves `..` and `%2e` and leaves a raw `\` in the pathname.
 * Node does not lowercase the host of this scheme; Chromium does. Compare
 * the host in lower case so `App` and `app` are the same key.
 */
export function classifyDialogRequest(method: string, rawUrl: string): DialogDecision {
  if (method !== 'GET') return { ok: false };
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false };
  }
  if (url.protocol !== `${DIALOG_SCHEME}:` || url.hostname.toLowerCase() !== DIALOG_HOST) return { ok: false };
  if (url.search !== '' || url.hash !== '') return { ok: false };
  return lookupDialogPath(url.pathname);
}

export function dialogAssetPath(appPath: string, relativePath: DialogAssetPath): string {
  return join(appPath, relativePath);
}
