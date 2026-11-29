import { join } from 'node:path';
import type { DialogKind } from './dialogs.js';

export const DIALOG_SCHEME = 'clockdialog';
export const DIALOG_HOST = 'app';

const HTML = 'text/html; charset=utf-8';
const CSS = 'text/css; charset=utf-8';
const JS = 'text/javascript; charset=utf-8';
const WOFF2 = 'font/woff2';
const WOFF = 'font/woff';

const ASSET_MAP = {
  '/pin.html': { relativePath: 'electron/dialogs/pin.html', contentType: HTML },
  '/reset.html': { relativePath: 'electron/dialogs/reset.html', contentType: HTML },
  '/tunnel.html': { relativePath: 'electron/dialogs/tunnel.html', contentType: HTML },
  '/pin.js': { relativePath: 'electron/dialogs/pin.js', contentType: JS },
  '/reset.js': { relativePath: 'electron/dialogs/reset.js', contentType: JS },
  '/tunnel.js': { relativePath: 'electron/dialogs/tunnel.js', contentType: JS },
  '/dialog.css': { relativePath: 'electron/dialogs/dialog.css', contentType: CSS },
  '/dist/public/theme.css': { relativePath: 'dist/public/theme.css', contentType: CSS },
  '/fonts/poppins-latin-300-normal.woff2': { relativePath: 'dist/public/fonts/poppins-latin-300-normal.woff2', contentType: WOFF2 },
  '/fonts/poppins-latin-300-normal.woff': { relativePath: 'dist/public/fonts/poppins-latin-300-normal.woff', contentType: WOFF },
  '/fonts/poppins-latin-500-normal.woff2': { relativePath: 'dist/public/fonts/poppins-latin-500-normal.woff2', contentType: WOFF2 },
  '/fonts/poppins-latin-500-normal.woff': { relativePath: 'dist/public/fonts/poppins-latin-500-normal.woff', contentType: WOFF },
  '/fonts/poppins-latin-700-normal.woff2': { relativePath: 'dist/public/fonts/poppins-latin-700-normal.woff2', contentType: WOFF2 },
  '/fonts/poppins-latin-700-normal.woff': { relativePath: 'dist/public/fonts/poppins-latin-700-normal.woff', contentType: WOFF },
} as const;

export type DialogAssetPath = (typeof ASSET_MAP)[keyof typeof ASSET_MAP]['relativePath'];

export type DialogDecision =
  | { ok: false }
  | { ok: true; relativePath: DialogAssetPath; contentType: string };

export function dialogPageUrl(kind: DialogKind): string {
  const file = kind === 'pin' ? 'pin.html' : kind === 'reset' ? 'reset.html' : 'tunnel.html';
  return `${DIALOG_SCHEME}://${DIALOG_HOST}/${file}`;
}

/** Lookup only. The returned path is a map constant, never a piece of the request. */
export function classifyDialogRequest(method: string, rawUrl: string): DialogDecision {
  if (method !== 'GET') return { ok: false };
  if (rawUrl.includes('..') || rawUrl.includes('\\') || rawUrl.includes('?')) return { ok: false };
  if (/%2e|%2f|%5c/i.test(rawUrl)) return { ok: false };
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false };
  }
  if (url.protocol !== `${DIALOG_SCHEME}:` || url.hostname !== DIALOG_HOST) return { ok: false };
  if (url.username || url.password || url.port || url.search || url.hash) return { ok: false };
  const path = url.pathname;
  if (path.includes('..') || path.includes('\\') || path.includes('%')) return { ok: false };
  const asset = ASSET_MAP[path as keyof typeof ASSET_MAP];
  if (!asset) return { ok: false };
  return { ok: true, relativePath: asset.relativePath, contentType: asset.contentType };
}

export function dialogAssetPath(appPath: string, relativePath: DialogAssetPath): string {
  return join(appPath, relativePath);
}
