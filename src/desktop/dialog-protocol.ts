import { fileURLToPath } from 'node:url';
import type { DialogKind } from './dialogs.js';

export const DIALOG_SCHEME = 'clockdialog';

const HTML = 'text/html; charset=utf-8';
const CSS = 'text/css; charset=utf-8';
const JS = 'text/javascript; charset=utf-8';

const PAGES: Record<string, { relativePath: string; contentType: string }> = {
  '/pin.html': { relativePath: 'electron/dialogs/pin.html', contentType: HTML },
  '/reset.html': { relativePath: 'electron/dialogs/reset.html', contentType: HTML },
  '/tunnel.html': { relativePath: 'electron/dialogs/tunnel.html', contentType: HTML },
  '/pin.js': { relativePath: 'electron/dialogs/pin.js', contentType: JS },
  '/reset.js': { relativePath: 'electron/dialogs/reset.js', contentType: JS },
  '/tunnel.js': { relativePath: 'electron/dialogs/tunnel.js', contentType: JS },
  '/dialog.css': { relativePath: 'electron/dialogs/dialog.css', contentType: CSS },
  '/dist/public/theme.css': { relativePath: 'dist/public/theme.css', contentType: CSS },
};

const FONTS = new Set([
  'poppins-latin-300-normal.woff2',
  'poppins-latin-300-normal.woff',
  'poppins-latin-500-normal.woff2',
  'poppins-latin-500-normal.woff',
  'poppins-latin-700-normal.woff2',
  'poppins-latin-700-normal.woff',
]);

export function dialogPageUrl(kind: DialogKind): string {
  const file = kind === 'pin' ? 'pin.html' : kind === 'reset' ? 'reset.html' : 'tunnel.html';
  return `${DIALOG_SCHEME}://dialog/${file}`;
}

export function resolveDialogRequest(raw: string): { relativePath: string; contentType: string } | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== `${DIALOG_SCHEME}:`) return null;
  if (url.hostname !== 'dialog') return null;
  if (url.username || url.password || url.port || url.search || url.hash) return null;
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }
  if (path.includes('\\') || path.includes('\0') || path.includes('..')) return null;
  const page = PAGES[path];
  if (page) return page;
  const prefix = '/fonts/';
  if (!path.startsWith(prefix)) return null;
  const name = path.slice(prefix.length);
  if (!FONTS.has(name)) return null;
  return {
    relativePath: `dist/public/fonts/${name}`,
    contentType: name.endsWith('.woff2') ? 'font/woff2' : 'font/woff',
  };
}

export function dialogAssetFile(relativePath: string): string {
  if (!/^(electron\/dialogs\/[a-z0-9.-]+|dist\/public\/theme\.css|dist\/public\/fonts\/[a-z0-9.-]+)$/.test(relativePath)) {
    throw new Error('bad dialog asset');
  }
  return fileURLToPath(new URL(`../../../${relativePath}`, import.meta.url));
}
