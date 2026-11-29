import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { HOST, ORIGIN, inject, makeApp } from './helpers.js';

const root = join(import.meta.dirname, '..', '..');
const controlHtml = readFileSync(join(root, 'public/control.html'), 'utf8');
const historyHtml = readFileSync(join(root, 'public/control-history.html'), 'utf8');
const controlJs = readFileSync(join(root, 'public/control.js'), 'utf8');
const css = readFileSync(join(root, 'public/app.css'), 'utf8');

test('control has no flush checkbox and confirm sends flush false', () => {
  assert.doesNotMatch(controlHtml, /id="flush"|type="checkbox"|Flush/);
  assert.doesNotMatch(controlJs, /flushInput|getElementById\('flush'\)|querySelector\('#flush'\)/);
  assert.match(controlJs, /flush:\s*false/);
  assert.match(controlJs, /confirmPayload\(entry\)/);
});

test('control drops the countdown, session label, and history table', () => {
  assert.doesNotMatch(controlHtml, /id="countdown"|id="session-name"|id="session-kicker"|id="period"|class="big-time"/);
  assert.doesNotMatch(controlHtml, /class="history"|id="history-body"|id="history-head"/);
  assert.match(controlHtml, /href="\/control\/history"/);
  assert.match(controlHtml, /id="slots"/);
  assert.match(controlHtml, /id="live-now"/);
  assert.match(controlHtml, /id="ranks"/);
  assert.match(controlHtml, /id="table"/);
  assert.match(controlHtml, /id="confirm"/);
  assert.match(controlJs, /scrollRestoration = 'manual'/);
  assert.match(controlJs, /scrollTo\(0, 0\)/);
  assert.match(controlJs, /pageshow/);
  assert.match(controlJs, /event\.persisted/);
});

test('control and history link to Setup and not to the display', () => {
  for (const html of [controlHtml, historyHtml]) {
    assert.match(html, /href="\/setup"/);
    assert.doesNotMatch(html, /href="\/display"/);
    assert.doesNotMatch(html, />\s*Display\s*</);
  }
  assert.match(historyHtml, /href="\/control"/);
  assert.match(historyHtml, /Back to controller/);
  assert.match(historyHtml, /class="history"/);
});

test('control and history are installable and do not register a service worker', () => {
  for (const html of [controlHtml, historyHtml]) {
    assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/);
    assert.match(html, /rel="apple-touch-icon" href="\/apple-touch-icon\.png"/);
    assert.match(html, /name="apple-mobile-web-app-capable" content="yes"/);
    assert.match(html, /name="mobile-web-app-capable" content="yes"/);
    assert.match(html, /viewport-fit=cover/);
  }
  assert.match(css, /overscroll-behavior:\s*none/);
  assert.match(css, /overscroll-behavior:\s*contain/);
  assert.match(css, /height:\s*100vh;/);
  assert.match(css, /height:\s*100dvh;/);
  assert.match(css, /env\(safe-area-inset-top\)/);
  const files = walk(join(root, 'public'));
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /serviceWorker/);
  }
});

test('history page matches control without a session and sends ruling-7 headers with one', async () => {
  const fx = makeApp({ lan: true });
  try {
    fx.app.setPin('135790');
    const openControl = await inject(fx.app, { method: 'GET', url: '/control' });
    const openHistory = await inject(fx.app, { method: 'GET', url: '/control/history' });
    assert.equal(openHistory.statusCode, openControl.statusCode);
    assert.equal(openControl.statusCode, 200);
    const loggedIn = await fx.app.fastify.inject({
      method: 'POST',
      url: '/api/login',
      headers: { host: HOST, origin: ORIGIN, 'content-type': 'application/json' },
      payload: { pin: '135790' },
    });
    assert.equal(loggedIn.statusCode, 200);
    const cookie = String(loggedIn.headers['set-cookie']).split(';')[0];
    const page = await inject(fx.app, { method: 'GET', url: '/control/history', headers: { cookie } });
    assert.equal(page.statusCode, 200);
    assert.equal(page.headers['x-frame-options'], 'DENY');
    assert.match(String(page.headers['content-security-policy']), /frame-ancestors 'none'/);
    assert.match(String(page.headers['content-security-policy']), /manifest-src 'self'/);
    assert.match(String(page.headers['content-security-policy']), /img-src 'self'/);
    assert.match(String(page.headers['cache-control']), /no-store/);
  } finally {
    await fx.cleanup();
  }
});

test('the manifest and home-screen icons are public static files', async () => {
  const fx = makeApp({ lan: true });
  try {
    fx.app.setPin('135790');
    const manifest = await inject(fx.app, { method: 'GET', url: '/manifest.webmanifest' });
    assert.equal(manifest.statusCode, 200);
    assert.match(String(manifest.headers['content-type']), /application\/manifest\+json/);
    const body = manifest.json() as {
      name: string;
      short_name: string;
      start_url: string;
      scope: string;
      display: string;
      background_color: string;
      theme_color: string;
      icons: { src: string; sizes: string; type: string }[];
    };
    assert.equal(body.name, 'theClockPoker High Hand Clock');
    assert.equal(body.short_name, 'High Hand');
    assert.equal(body.start_url, '/control');
    assert.equal(body.scope, '/control');
    assert.equal(body.display, 'standalone');
    const theme = readFileSync(join(root, 'public/theme.css'), 'utf8');
    const token = (name: string) => {
      const found = theme.match(new RegExp(`${name}:\\s*(#[0-9A-Fa-f]{6})`));
      assert.ok(found);
      return found[1];
    };
    assert.equal(body.background_color, token('--bg'));
    assert.equal(body.theme_color, token('--panel'));
    assert.deepEqual(body.icons.map((icon) => icon.sizes), ['192x192', '512x512']);
    for (const icon of body.icons) {
      assert.equal(icon.type, 'image/png');
      const res = await inject(fx.app, { method: 'GET', url: icon.src });
      assert.equal(res.statusCode, 200);
      assert.match(String(res.headers['content-type']), /^image\/png/);
    }
    const apple = await inject(fx.app, { method: 'GET', url: '/apple-touch-icon.png' });
    assert.equal(apple.statusCode, 200);
    assert.match(String(apple.headers['content-type']), /^image\/png/);
  } finally {
    await fx.cleanup();
  }
});

test('disabled Confirm clears WCAG AA and enabled Confirm stays gold', () => {
  const theme = readFileSync(join(root, 'public/theme.css'), 'utf8');
  const tokens = themeTokens(theme);
  const disabled = lastRule(css, (selector) => selector.includes('#confirm') && selector.includes(':disabled'));
  assert.equal(disabled.get('opacity'), '1');
  const background = resolveToken(disabled.get('background'), tokens);
  const label = resolveToken(disabled.get('color'), tokens);
  assert.equal(background.name, '--panel');
  assert.equal(background.hex, '1C242D');
  assert.equal(label.name, '--steel');
  assert.equal(label.hex, '828B93');
  assert.ok(wcagContrast(label.hex, background.hex) >= 4.5);

  const enabled = lastRule(css, (selector) => selector === '.button.gold' || selector === 'button.gold');
  assert.equal(enabled.get('background'), 'var(--gold)');
  assert.equal(enabled.get('border-color'), 'var(--gold)');
  assert.equal(tokens.get('--gold'), 'E0A24A');
  assert.match(controlHtml, /class="button gold"[^>]*id="confirm"/);
});

test('a commented-out Confirm color cannot satisfy the contrast check', () => {
  const passing = 'F4F7FA';
  const failing = '111111';
  const black = '000000';
  const theme = `:root { --panel: #${failing}; --steel: #${failing}; --gold: #${'E0A24A'}; }`;
  const sheet = `/* #confirm:disabled { opacity: 1; color: #${passing}; background: #${black}; } */\n#confirm:disabled { opacity: 1; color: var(--steel); background: var(--panel); }`;
  const tokens = themeTokens(theme);
  const disabled = lastRule(sheet, (selector) => selector.includes('#confirm') && selector.includes(':disabled'));
  const background = resolveToken(disabled.get('background'), tokens);
  const label = resolveToken(disabled.get('color'), tokens);
  assert.ok(wcagContrast(label.hex, background.hex) < 4.5);
});

test('the controller action row pads above the bottom safe area', () => {
  const actions = lastRule(css, (selector) => selector === '.control-lock .actions');
  const padding = actions.get('padding-bottom') ?? '';
  assert.match(padding, /max\(\s*16px\b/);
  assert.match(padding, /env\(\s*safe-area-inset-bottom\s*\)/);
  const fitBottom = winningDecl(css, '.control-fit', 'padding-bottom');
  assert.equal(fitBottom.includes('safe-area-inset-bottom'), false);
  const commented = `/* .control-lock .actions { padding-bottom: max(16px, env(safe-area-inset-bottom)); } */\n.control-lock .actions { gap: 8px; }`;
  const hidden = lastRule(commented, (selector) => selector === '.control-lock .actions');
  assert.equal(hidden.has('padding-bottom'), false);
});

function themeTokens(sheet: string): Map<string, string> {
  const tokens = new Map<string, string>();
  const stripped = sheet.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const match of stripped.matchAll(/(--[A-Za-z0-9-]+):\s*#([0-9A-Fa-f]{6})\b/g)) {
    tokens.set(match[1] ?? '', (match[2] ?? '').toUpperCase());
  }
  return tokens;
}

function winningDecl(sheet: string, selectorExact: string, prop: string): string {
  const stripped = sheet.replace(/\/\*[\s\S]*?\*\//g, '');
  let value = '';
  for (const match of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? '').split(',').map((part) => part.replace(/\s+/g, ' ').trim());
    if (!selectors.includes(selectorExact)) continue;
    for (const part of (match[2] ?? '').split(';')) {
      const index = part.indexOf(':');
      if (index < 0) continue;
      if (part.slice(0, index).trim() !== prop) continue;
      value = part.slice(index + 1).trim();
    }
  }
  return value;
}

function lastRule(sheet: string, matches: (selector: string) => boolean): Map<string, string> {
  const stripped = sheet.replace(/\/\*[\s\S]*?\*\//g, '');
  let found: Map<string, string> | null = null;
  for (const match of stripped.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? '').split(',').map((part) => part.replace(/\s+/g, ' ').trim());
    if (!selectors.some(matches)) continue;
    found = new Map<string, string>();
    for (const part of (match[2] ?? '').split(';')) {
      const index = part.indexOf(':');
      if (index < 0) continue;
      const prop = part.slice(0, index).trim();
      const value = part.slice(index + 1).trim();
      if (prop) found.set(prop, value);
    }
  }
  assert.ok(found);
  return found;
}

function resolveToken(value: string | undefined, tokens: Map<string, string>): { name: string; hex: string } {
  const name = value?.match(/^var\(\s*(--[A-Za-z0-9-]+)\s*\)$/)?.[1];
  assert.ok(name);
  const hex = tokens.get(name);
  assert.ok(hex);
  return { name, hex };
}

function wcagContrast(foreground: string, background: string): number {
  const luminance = (hex: string) => {
    const channel = (pair: string) => {
      const value = parseInt(pair, 16) / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    };
    const red = channel(hex.slice(0, 2));
    const green = channel(hex.slice(2, 4));
    const blue = channel(hex.slice(4, 6));
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const lighter = Math.max(luminance(foreground), luminance(background));
  const darker = Math.min(luminance(foreground), luminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (/\.(js|html|css)$/.test(name)) out.push(path);
  }
  return out;
}
