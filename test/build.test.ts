import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';
import test from 'node:test';
import { makeApp } from './helpers.js';

const root = join(import.meta.dirname, '..', '..');

test('start script serves the Fastify build and no dev server is configured', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
    engines: { node: string };
    scripts: Record<string, string>;
  };
  assert.equal(readFileSync(join(root, '.nvmrc'), 'utf8').trim(), '22');
  assert.equal(pkg.engines.node, '22.x');
  assert.match(pkg.scripts.start, /node dist\/src\/server\.js --lan/);
  assert.doesNotMatch(pkg.scripts.start, /react-scripts|vite|webpack/);
  for (const script of Object.values(pkg.scripts)) {
    assert.doesNotMatch(script, /react-scripts|vite|webpack-dev-server|webpack/);
    assert.doesNotMatch(script, /(^|&&\s*)[A-Za-z_][A-Za-z0-9_]*=\S/);
  }
  const ignore = readFileSync(join(root, '.gitignore'), 'utf8');
  for (const line of ['.env', 'config.json', '*.db', '*.db-wal', '*.db-shm']) {
    assert.ok(ignore.includes(line), line);
  }
});

test('build output has no source maps and the server has no HMR routes', async () => {
  const marker = 'sourceMapping' + 'URL=';
  const maps: string[] = [];
  for (const file of walkList(join(root, 'dist'))) {
    if (file.endsWith('.map')) maps.push(file);
    if (!file.endsWith('.js') || file.includes(`${join('dist', 'test')}`)) continue;
    if (readFileSync(file, 'utf8').includes(marker)) maps.push(file);
  }
  assert.deepEqual(maps, []);
  const fx = makeApp();
  try {
    const routes = fx.app.fastify.printRoutes();
    assert.doesNotMatch(routes, /hmr|vite|webpack|sockjs/i);
    for (const path of ['/__vite_ping', '/webpack-hmr', '/sockjs-node']) {
      const res = await fx.app.fastify.inject({ method: 'GET', url: path, headers: { host: '127.0.0.1:8080' } });
      assert.equal(res.statusCode, 404);
    }
  } finally {
    await fx.cleanup();
  }
});

test('color hex literals live only in the theme file', () => {
  const theme = readFileSync(join(root, 'public/theme.css'), 'utf8');
  for (const name of ['--bg', '--panel', '--divider', '--white', '--card-rank', '--steel', '--gold', '--gold-light', '--steel-soft', '--card-hairline']) {
    assert.match(theme, new RegExp(`${name}:\\s*#[0-9A-Fa-f]{6}`));
  }
  assert.match(theme, /font-family:\s*Poppins/);
  assert.doesNotMatch(theme, /fonts\.google|fonts\.gstatic/i);
  const tokens = new Map<string, string>();
  for (const match of theme.matchAll(/(--[A-Za-z0-9-]+)\s*:\s*(#[0-9A-Fa-f]{6})\b/g)) {
    tokens.set(match[1] ?? '', (match[2] ?? '').toLowerCase());
  }
  const siteCss = readFileSync(join(root, 'site/site.css'), 'utf8');
  for (const [name, hex] of tokens) {
    assert.match(siteCss, new RegExp(`${name}:\\s*${hex}`, 'i'), name);
  }
  const siteRoot = `${join(root, 'site')}${sep}`;
  const offenders: string[] = [];
  walk(root, (file) => {
    if (file.endsWith(`${join('public', 'theme.css')}`)) return;
    const text = readFileSync(file, 'utf8').replace(/<meta name="theme-color"[^>]*>/g, '');
    if (file.startsWith(siteRoot)) {
      for (const match of text.matchAll(/(--[A-Za-z0-9-]+)\s*:\s*(#[0-9A-Fa-f]{6})\b/g)) {
        const name = match[1] ?? '';
        const hex = (match[2] ?? '').toLowerCase();
        if (tokens.get(name) !== hex) offenders.push(`${file} ${name}`);
      }
      const rest = text.replace(/(--[A-Za-z0-9-]+)\s*:\s*#[0-9A-Fa-f]{6}\b/g, '');
      if (/#[0-9A-Fa-f]{3,8}\b/.test(rest)) offenders.push(file);
      return;
    }
    if (/#[0-9A-Fa-f]{3,8}\b/.test(text)) offenders.push(file);
  });
  assert.deepEqual(offenders, []);
});

test('display layout v2 is in the stylesheet', () => {
  const css = readFileSync(join(root, 'public/app.css'), 'utf8');
  assert.match(css, /grid-template-rows:\s*minmax\(200px,\s*24vh\)\s+1fr\s+minmax\(240px,\s*29vh\)/);
  assert.match(css, /font-size:\s*62cqh/);
  assert.match(css, /container-type:\s*size/);
  assert.match(css, /\.footer-value\s*\{[^}]*color:\s*var\(--white\)/);
  assert.match(css, /\.kicker\s*\{[^}]*color:\s*var\(--gold-light\)/);
  assert.match(css, /\.session-name::after\s*\{[^}]*background:\s*var\(--gold\)/);
  assert.match(css, /@media \(max-width:\s*480px\)/);
  const html = readFileSync(join(root, 'public/display.html'), 'utf8');
  assert.match(html, /id="logo-top-left"/);
  assert.match(html, /id="logo-top-right"/);
  assert.match(html, /id="session-name"/);
  assert.match(html, /id="countdown"/);
  assert.doesNotMatch(html, /Current Session/i);
  assert.doesNotMatch(html, /logo-left\.png|logo-right\.png|<img/);
  const setupHtml = readFileSync(join(root, 'public/setup.html'), 'utf8');
  assert.match(setupHtml, /id="logo-top-left-upload"/);
  assert.match(setupHtml, /id="logo-top-right-upload"/);
  assert.match(setupHtml, /id="logo-top-left-clear"/);
  assert.match(setupHtml, /id="logo-top-right-clear"/);
  const setupJs = readFileSync(join(root, 'public/setup.js'), 'utf8');
  assert.match(setupJs, /method: 'PUT'/);
  assert.match(setupJs, /method: 'DELETE'/);
  assert.match(readFileSync(join(root, 'public/control.html'), 'utf8'), /hand-entry\.js|confirm/);
  assert.doesNotMatch(readFileSync(join(root, 'public/display.js'), 'utf8'), /innerHTML/);
  assert.doesNotMatch(readFileSync(join(root, 'public/control.js'), 'utf8'), /innerHTML/);
  assert.doesNotMatch(readFileSync(join(root, 'public/setup.js'), 'utf8'), /innerHTML/);
});

function walk(dir: string, visit: (file: string) => void): void {
  for (const file of walkList(dir)) visit(file);
}

function walkList(dir: string): string[] {
  const skip = new Set(['node_modules', 'dist', '.git', 'fonts']);
  const allow = /\.(css|html|js|ts|md|mjs|sql|yml|yaml|json)$/;
  const out: string[] = [];
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    if (!current) continue;
    let entries: string[] = [];
    try {
      entries = readdirSync(current);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (skip.has(name) || name === 'package-lock.json') continue;
      const path = join(current, name);
      let info;
      try {
        info = statSync(path);
      } catch {
        continue;
      }
      if (info.isDirectory()) {
        if (name !== 'dist' || dir.endsWith('dist') || current.includes(`${join('', 'dist')}`)) stack.push(path);
        else stack.push(path);
      } else if (allow.test(name) && !path.includes(`${join('node_modules')}`)) {
        if (path.includes(`${join('dist', '')}`) && dir !== join(root, 'dist') && !path.startsWith(join(root, 'dist'))) {
          /* keep */
        }
        if (dir === root && path.startsWith(join(root, 'dist'))) continue;
        out.push(path);
      }
    }
  }
  return out;
}
