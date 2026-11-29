import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { connect, createServer, type Server } from 'node:net';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { PNG } from 'pngjs';
import { getCurrentFuseWire } from '@electron/fuses';
import { fusesMatchAdr } from '../../src/packaging/fuses.ts';
import { firstRunSmokeProblems } from '../../src/packaging/first-run-smoke.ts';

export { firstRunSmokeProblems };
import { chromium, type Browser, type BrowserContext, type Page, test as base, expect } from '@playwright/test';

const REFUSED = new Set([5000, 7000, 20241, 20242, 20243, 20244, 20245]);
const ARTIFACTS = join(process.cwd(), 'e2e/packaged/artifacts');
const RELEASE_REVIEW_DIR = join(ARTIFACTS, 'release-review');
const RELEASE_REVIEW_SHOTS = new Set([
  '01-controller.png',
  '02-display.png',
  '03-high-hand-setup-saved.png',
  '04-pin-modal.png',
]);
const ASSET_TYPES = new Set(['document', 'script', 'stylesheet', 'font', 'image', 'manifest']);
const STDERR_NEEDLES = [
  'Uncaught Exception',
  'UnhandledPromiseRejection',
  'unhandledRejection',
  'FATAL ERROR',
  'renderer process crashed',
  'Refusing to start',
  'Failed to start',
  'cloudflared',
];

type Allow = { source: string; pattern: string; reason: string };

export type Ports = { local: number; tunnel: number; lan: number };

export type DataSnapshot = { absent: boolean; mtimeMs: number | null; listing: string };

type Problem = { source: string; message: string };

export function snapshotPath(dir: string): string {
  return join(dir, 'theclockpoker-e2e-default-dir.json');
}

export function defaultDataDir(): string {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'theClockPoker');
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA?.trim();
    return local ? join(local, 'theClockPoker') : '';
  }
  const base = process.env.XDG_DATA_HOME?.trim() || join(homedir(), '.local', 'share');
  return join(base, 'theClockPoker');
}

export function defaultDataSnapshot(): DataSnapshot {
  const dir = defaultDataDir();
  if (!dir || !existsSync(dir)) return { absent: true, mtimeMs: null, listing: '' };
  const names = readdirSync(dir).sort();
  const listing = names.map((name) => `${name}:${lstatSync(join(dir, name)).mtimeMs}`).join('\n');
  return { absent: false, mtimeMs: lstatSync(dir).mtimeMs, listing };
}

export function packagedPaths(): { executable: string; fusePath: string; resources: string } {
  const override = process.env.THECLOCKPOKER_E2E_EXECUTABLE?.trim();
  if (override) {
    return { executable: override, fusePath: override, resources: join(dirname(override), 'resources') };
  }
  if (process.platform === 'darwin') {
    const app = join(process.cwd(), 'out/mac-arm64/theClockPoker.app');
    return {
      executable: join(app, 'Contents/MacOS/theClockPoker'),
      fusePath: app,
      resources: join(app, 'Contents/Resources'),
    };
  }
  if (process.platform === 'win32') {
    const executable = join(process.cwd(), 'out/win-unpacked/theClockPoker.exe');
    return { executable, fusePath: executable, resources: join(process.cwd(), 'out/win-unpacked/resources') };
  }
  const executable = join(process.cwd(), 'out/linux-unpacked/theClockPoker');
  return { executable, fusePath: executable, resources: join(process.cwd(), 'out/linux-unpacked/resources') };
}

export async function assertPack(): Promise<void> {
  const paths = packagedPaths();
  if (!existsSync(paths.executable)) throw new Error('packaged executable is missing');
  const asar = join(paths.resources, 'app.asar');
  if (!existsSync(asar)) throw new Error('app.asar is missing');
  if (!findFile(join(paths.resources, 'app.asar.unpacked/node_modules/better-sqlite3'), (name) => name.endsWith('.node'))) {
    throw new Error('better-sqlite3 was not unpacked');
  }
  if (!findFile(join(paths.resources, 'app.asar.unpacked/node_modules/koffi'), () => true)) {
    throw new Error('koffi was not unpacked');
  }
  const wire = await getCurrentFuseWire(paths.fusePath);
  if (!fusesMatchAdr(wire)) {
    console.error(JSON.stringify(wire));
    throw new Error('packaged fuses do not match the release wire');
  }
}

function findFile(dir: string, match: (name: string) => boolean): boolean {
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
      const file = join(current, name);
      try {
        if (lstatSync(file).isDirectory()) stack.push(file);
        else if (match(name)) return true;
      } catch {
        /* skip */
      }
    }
  }
  return false;
}

function allowlist(): Allow[] {
  const raw = JSON.parse(readFileSync(join(process.cwd(), 'e2e/packaged/allowlist.json'), 'utf8')) as unknown;
  if (!Array.isArray(raw)) throw new Error('allowlist must be an array');
  const sources = new Set(['console', 'pageerror', 'csp', 'requestfailed', 'main-stderr']);
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('allowlist entry is not an object');
    const record = entry as Record<string, unknown>;
    const keys = Object.keys(record).sort().join(',');
    if (keys !== 'pattern,reason,source') throw new Error('allowlist entry has unexpected fields');
    if (typeof record.source !== 'string' || !sources.has(record.source)) throw new Error('allowlist source is not allowed');
    if (typeof record.pattern !== 'string' || !record.pattern.startsWith('^') || !record.pattern.endsWith('$')) {
      throw new Error('allowlist pattern must match the whole message');
    }
    if (typeof record.reason !== 'string' || record.reason.length === 0) throw new Error('allowlist reason is empty');
    new RegExp(record.pattern);
  }
  return raw as Allow[];
}

function permitted(list: Allow[], source: string, message: string): boolean {
  return list.some((entry) => entry.source === source && new RegExp(entry.pattern).test(message));
}

async function reservePorts(): Promise<{ ports: Ports; release: () => Promise<void> }> {
  const servers: Server[] = [];
  const chosen: number[] = [];
  while (chosen.length < 3) {
    const server = createServer();
    const port = await new Promise<number>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        resolve(address && typeof address === 'object' ? address.port : 0);
      });
    });
    if (port < 1024 || port > 65535 || REFUSED.has(port) || chosen.includes(port)) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      continue;
    }
    servers.push(server);
    chosen.push(port);
  }
  return {
    ports: { local: chosen[0] ?? 0, tunnel: chosen[1] ?? 0, lan: chosen[2] ?? 0 },
    release: async () => {
      await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    },
  };
}

function lockDown(dir: string): void {
  if (process.platform === 'win32') {
    const user = process.env.USERNAME || '';
    execFileSync('icacls', [dir, '/inheritance:r', '/grant:r', `${user}:(OI)(CI)F`], { stdio: 'pipe' });
    return;
  }
  chmodSync(dir, 0o700);
}

function listeningPorts(pid: number): number[] {
  if (process.platform === 'linux') {
    const inodes = new Set<string>();
    for (const owner of [pid, ...descendantPids(pid)]) {
      let fds: string[] = [];
      try {
        fds = readdirSync(`/proc/${owner}/fd`);
      } catch {
        continue;
      }
      for (const fd of fds) {
        try {
          const link = readlinkSync(`/proc/${owner}/fd/${fd}`);
          const match = /^socket:\[(\d+)\]$/.exec(link);
          if (match?.[1]) inodes.add(match[1]);
        } catch {
          /* fd closed */
        }
      }
    }
    const ports: number[] = [];
    for (const name of ['tcp', 'tcp6']) {
      let text = '';
      try {
        text = readFileSync(`/proc/${pid}/net/${name}`, 'utf8');
      } catch {
        continue;
      }
      for (const line of text.split('\n').slice(1)) {
        const parts = line.trim().split(/\s+/);
        if (parts[3] !== '0A') continue;
        if (!inodes.has(parts[9] ?? '')) continue;
        const portHex = (parts[1] ?? '').split(':')[1];
        if (portHex) ports.push(Number.parseInt(portHex, 16));
      }
    }
    return ports;
  }
  if (process.platform === 'darwin') {
    const text = execFileSync('lsof', ['-nP', '-p', String(pid), '-iTCP', '-sTCP:LISTEN'], { encoding: 'utf8' });
    return [...text.matchAll(/:(\d+)\s+\(LISTEN\)/g)].map((match) => Number(match[1]));
  }
  const text = execFileSync(
    'powershell',
    ['-NoProfile', '-Command', `Get-NetTCPConnection -OwningProcess ${pid} -State Listen | ForEach-Object { $_.LocalPort }`],
    { encoding: 'utf8' },
  );
  return text.split(/\s+/).map((item) => Number(item)).filter((port) => Number.isInteger(port) && port > 0);
}

function descendantPids(rootPid: number): number[] {
  if (process.platform === 'win32') return [];
  const text = execFileSync('ps', ['-ax', '-o', 'pid=,ppid='], { encoding: 'utf8' });
  const rows = text.split('\n').map((line) => {
    const match = /^(\d+)\s+(\d+)$/.exec(line.trim());
    return match ? { pid: Number(match[1]), ppid: Number(match[2]) } : null;
  }).filter((row): row is { pid: number; ppid: number } => row !== null);
  const children = new Map<number, number[]>();
  for (const row of rows) {
    const list = children.get(row.ppid) ?? [];
    list.push(row.pid);
    children.set(row.ppid, list);
  }
  const out: number[] = [];
  const stack = [...(children.get(rootPid) ?? [])];
  const seen = new Set<number>();
  while (stack.length) {
    const current = stack.pop();
    if (current === undefined || seen.has(current)) continue;
    seen.add(current);
    out.push(current);
    stack.push(...(children.get(current) ?? []));
  }
  return out;
}

export function descendantCommands(rootPid: number): string[] {
  if (process.platform === 'win32') {
    const text = execFileSync(
      'powershell',
      ['-NoProfile', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress'],
      { encoding: 'utf8' },
    );
    const rows = JSON.parse(text) as Array<{ ProcessId: number; ParentProcessId: number; CommandLine: string | null }>;
    const children = new Map<number, Array<{ pid: number; command: string }>>();
    for (const row of rows) {
      const list = children.get(row.ParentProcessId) ?? [];
      list.push({ pid: row.ProcessId, command: row.CommandLine ?? '' });
      children.set(row.ParentProcessId, list);
    }
    const out: string[] = [];
    const stack = [rootPid];
    const seen = new Set<number>();
    while (stack.length) {
      const current = stack.pop();
      if (current === undefined || seen.has(current)) continue;
      seen.add(current);
      for (const child of children.get(current) ?? []) {
        out.push(child.command);
        stack.push(child.pid);
      }
    }
    return out;
  }
  const text = execFileSync('ps', ['-ax', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' });
  const rows = text.split('\n').map((line) => {
    const match = /^(\d+)\s+(\d+)\s+(.*)$/.exec(line.trim());
    return match ? { pid: Number(match[1]), ppid: Number(match[2]), command: match[3] ?? '' } : null;
  }).filter((row): row is { pid: number; ppid: number; command: string } => row !== null);
  const children = new Map<number, typeof rows>();
  for (const row of rows) {
    const list = children.get(row.ppid) ?? [];
    list.push(row);
    children.set(row.ppid, list);
  }
  const out: string[] = [];
  const stack = [rootPid];
  const seen = new Set<number>();
  while (stack.length) {
    const current = stack.pop();
    if (current === undefined || seen.has(current)) continue;
    seen.add(current);
    for (const child of children.get(current) ?? []) {
      out.push(child.command);
      stack.push(child.pid);
    }
  }
  return out;
}

function imageStats(png: Buffer): { colors: number; stdev: number } {
  const image = PNG.sync.read(png);
  const colors = new Set<string>();
  let count = 0;
  let sum = 0;
  let sumSquares = 0;
  for (let i = 0; i < image.data.length; i += 4) {
    const red = image.data[i] ?? 0;
    const green = image.data[i + 1] ?? 0;
    const blue = image.data[i + 2] ?? 0;
    colors.add(`${red >> 4},${green >> 4},${blue >> 4}`);
    const y = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    sum += y;
    sumSquares += y * y;
    count += 1;
  }
  const mean = count ? sum / count : 0;
  const variance = count ? sumSquares / count - mean * mean : 0;
  return { colors: colors.size, stdev: Math.sqrt(Math.max(0, variance)) };
}

export async function releaseReviewShot(page: Page, name: string): Promise<void> {
  if (process.env.THECLOCKPOKER_E2E_RELEASE_REVIEW !== '1') return;
  if (!RELEASE_REVIEW_SHOTS.has(name)) throw new Error(`release review screenshot is not one of the four: ${name}`);
  if (name === '03-high-hand-setup-saved.png') await page.locator('#list').scrollIntoViewIfNeeded();
  if (name === '04-pin-modal.png') {
    await page.getByRole('heading', { name: 'Set / Change Staff PIN' }).scrollIntoViewIfNeeded();
    await page.locator('#entry').scrollIntoViewIfNeeded();
  }
  mkdirSync(RELEASE_REVIEW_DIR, { recursive: true });
  const png = await page.screenshot();
  writeFileSync(join(RELEASE_REVIEW_DIR, name), png);
  const extras = readdirSync(RELEASE_REVIEW_DIR).filter((entry) => entry.toLowerCase().endsWith('.png') && !RELEASE_REVIEW_SHOTS.has(entry));
  if (extras.length) throw new Error(`release review wrote an unexpected png: ${extras.join(', ')}`);
}

export function assertReleaseReviewShots(): void {
  if (process.env.THECLOCKPOKER_E2E_RELEASE_REVIEW !== '1') return;
  if (!existsSync(RELEASE_REVIEW_DIR)) throw new Error('release review screenshots are missing');
  const pngs = readdirSync(RELEASE_REVIEW_DIR).filter((entry) => entry.toLowerCase().endsWith('.png')).sort();
  const want = [...RELEASE_REVIEW_SHOTS].sort();
  if (pngs.join('\n') !== want.join('\n')) throw new Error(`release review screenshots are ${pngs.join(', ') || 'absent'}`);
}

export function assertNotBlank(png: Buffer, label: string): void {
  const stats = imageStats(png);
  if (stats.colors < 8 || stats.stdev < 4) {
    throw new Error(`${label} is blank (${stats.colors} colours, stdev ${stats.stdev.toFixed(2)})`);
  }
}

async function clickMenu(pid: number, menu: string, item: string): Promise<void> {
  if (process.platform === 'darwin') {
    const script = `
      tell application "System Events"
        tell process "theClockPoker"
          click menu item ${JSON.stringify(item)} of menu ${JSON.stringify(menu)} of menu bar 1
        end tell
      end tell`;
    execFileSync('osascript', ['-e', script], { stdio: 'pipe' });
    return;
  }
  if (process.platform === 'win32') {
    const script = `
      $ErrorActionPreference = 'Stop'
      Add-Type -AssemblyName UIAutomationClient
      Add-Type -AssemblyName System.Windows.Forms
      Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class WinMenu {
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, IntPtr processId);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] public static extern void mouse_event(int dwFlags, int dx, int dy, int dwData, int dwExtraInfo);
  public static void Focus(IntPtr hwnd) {
    uint target = GetWindowThreadProcessId(hwnd, IntPtr.Zero);
    uint current = GetCurrentThreadId();
    AttachThreadInput(current, target, true);
    ShowWindow(hwnd, 9);
    SetForegroundWindow(hwnd);
    AttachThreadInput(current, target, false);
  }
  public static void Click(int x, int y) {
    System.Windows.Forms.Cursor.Position = new System.Drawing.Point(x, y);
    mouse_event(0x0002, 0, 0, 0, 0);
    mouse_event(0x0004, 0, 0, 0, 0);
  }
}
'@
      function Click-Element($el) {
        $rect = $el.Current.BoundingRectangle
        if ($rect.Width -lt 1 -or $rect.Height -lt 1) { throw 'accessibility: menu item was not found' }
        [WinMenu]::Click([int]($rect.X + $rect.Width / 2), [int]($rect.Y + $rect.Height / 2))
      }
      $root = [System.Windows.Automation.AutomationElement]::RootElement
      $pidCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ProcessIdProperty, ${pid})
      $win = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $pidCond)
      if (-not $win) { throw 'accessibility: window was not found' }
      try { [WinMenu]::Focus([IntPtr]$win.Current.NativeWindowHandle) } catch {}
      $menuCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, ${JSON.stringify(menu)})
      $menuItem = $win.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $menuCond)
      if (-not $menuItem) { throw 'accessibility: menu was not found' }
      $opened = $false
      try {
        $expand = $menuItem.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
        $expand.Expand()
        $opened = $true
      } catch {}
      if (-not $opened) {
        try { Click-Element $menuItem; $opened = $true } catch {}
      }
      if (-not $opened) { throw 'accessibility: menu expand was denied' }
      Start-Sleep -Milliseconds 300
      $itemCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, ${JSON.stringify(item)})
      $entry = $null
      $deadline = (Get-Date).AddSeconds(2)
      while ((Get-Date) -lt $deadline -and -not $entry) {
        $entry = $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $itemCond)
        if (-not $entry) { Start-Sleep -Milliseconds 100 }
      }
      if (-not $entry) { throw 'accessibility: menu item was not found' }
      try {
        $invoke = $entry.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
        $invoke.Invoke()
      } catch {
        Click-Element $entry
      }
    `;
    execFileSync('powershell', ['-NoProfile', '-Command', script], { stdio: 'pipe' });
    return;
  }
  const menus: Record<string, { key: string; items: string[] }> = {
    Security: { key: 'alt+s', items: ['Set / Change Staff PIN', 'Reset Write Lock', 'Tunnel Setup'] },
    Display: { key: 'alt+d', items: ['Open/Move TV Display', 'Toggle TV Fullscreen'] },
  };
  const spec = menus[menu];
  const index = spec ? spec.items.indexOf(item) : -1;
  if (!spec || index < 0) throw new Error(`accessibility: ${menu} > ${item} is not a known item`);
  let id = '';
  for (let attempt = 0; attempt < 5 && !id; attempt += 1) {
    for (const name of ['High Hand Control', 'High Hand Setup', 'High Hand History']) {
      try {
        const ids = execFileSync('xdotool', ['search', '--name', name], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }).trim().split('\n').filter(Boolean);
        if (ids.length) {
          id = ids[ids.length - 1] ?? '';
          break;
        }
      } catch {
        /* the window list can be stale for a moment after a dialog closes */
      }
    }
    if (!id) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!id) throw new Error('accessibility: controller window was not found');
  try {
    execFileSync('xdotool', ['windowraise', id], { stdio: 'pipe' });
    execFileSync('xdotool', ['windowfocus', '--sync', id], { stdio: 'pipe' });
  } catch {
    throw new Error('accessibility: window focus was denied');
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
  const sequence = [spec.key, ...Array.from({ length: index + 1 }, () => 'Down'), 'Return'];
  execFileSync('xdotool', ['key', '--window', id, '--delay', '250', ...sequence], { stdio: 'pipe' });
}

export class AppSession {
  problems: Problem[] = [];
  logText: string[] = [];
  private readonly allows = allowlist();
  private logPath = '';

  private constructor(
    readonly dataDir: string,
    public ports: Ports,
    public child: ChildProcess,
    public browser: Browser,
    public context: BrowserContext,
  ) {}

  static async launch(label: string, reuseDir?: string): Promise<AppSession> {
    mkdirSync(ARTIFACTS, { recursive: true });
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const held = await reservePorts();
      const dataDir = reuseDir ?? mkdtempSync(join(tmpdir(), 'theclockpoker-e2e-'));
      if (!reuseDir) lockDown(dataDir);
      const paths = packagedPaths();
      const args = ['--remote-debugging-port=0'];
      if (process.platform === 'linux') {
        args.push('--disable-gpu');
        console.log('passed --disable-gpu because this runner cannot paint without it');
      }
      const env = childEnv(dataDir, held.ports);
      await held.release();
      const child = spawn(paths.executable, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
      const session = new AppSession(dataDir, held.ports, child, null as unknown as Browser, null as unknown as BrowserContext);
      session.logPath = join(ARTIFACTS, `main-${label}-${Date.now()}.log`);
      session.capture(child);
      try {
        const ws = await session.waitFor(/DevTools listening on (ws:\/\/\S+)/, 20000);
        await session.waitFor(new RegExp(`local listener 127\\.0\\.0\\.1:${held.ports.local}`), 20000);
        const browser = await chromium.connectOverCDP(ws);
        const context = browser.contexts()[0];
        if (!context) throw new Error('CDP connected without a browser context');
        session.browser = browser;
        session.context = context;
        session.watchContext();
        for (const page of context.pages()) session.watch(page);
        context.on('page', (page) => session.watch(page));
        return session;
      } catch (error) {
        lastError = error;
        const output = session.logText.join('');
        child.kill('SIGTERM');
        if (!reuseDir) rmSync(dataDir, { recursive: true, force: true });
        const retry = output.includes('EADDRINUSE') || output.includes('must differ') || child.exitCode !== null;
        if (!retry || attempt === 1) break;
      }
    }
    throw lastError instanceof Error ? lastError : new Error('packaged app did not start');
  }

  page(pathname: string): Page {
    const found = this.context.pages().find((page) => {
      try {
        return new URL(page.url()).pathname === pathname;
      } catch {
        return false;
      }
    });
    if (!found) throw new Error(`no page for ${pathname}`);
    return found;
  }

  async openMenu(menu: string, item: string): Promise<Page> {
    const file = item.includes('PIN') ? 'pin.html' : item.includes('Reset') ? 'reset.html' : item.includes('Tunnel') ? 'tunnel.html' : '';
    let lastError = `accessibility: ${menu} > ${item} did not open a window`;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const already = file ? this.context.pages().find((page) => page.url().includes(file) && !page.isClosed()) : undefined;
      if (already) return already;
      const before = new Set(this.context.pages());
      try {
        await clickMenu(this.child.pid ?? 0, menu, item);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'accessibility: menu click failed';
        lastError = message.includes('accessibility:') ? message : `accessibility: ${message}`;
        continue;
      }
      const deadline = Date.now() + 2500;
      while (Date.now() < deadline) {
        const created = this.context.pages().find((page) => !before.has(page));
        if (created) return created;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      lastError = `accessibility: ${menu} > ${item} did not open a window`;
    }
    throw new Error(lastError);
  }

  async shoot(page: Page): Promise<Buffer> {
    const png = await page.screenshot();
    const title = (await page.title().catch(() => '')) || 'untitled';
    const safe = title.replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim() || 'untitled';
    writeFileSync(join(ARTIFACTS, `${safe}.png`), png);
    return png;
  }

  async relaunch(label: string): Promise<AppSession> {
    const code = await this.quit();
    if (code !== 0 && code !== null) throw new Error(`packaged app exited ${code}`);
    const next = await AppSession.launch(label, this.dataDir);
    this.child = next.child;
    this.browser = next.browser;
    this.context = next.context;
    this.ports = next.ports;
    this.logPath = next.logPath;
    this.logText = next.logText;
    this.problems = next.problems;
    return this;
  }

  async quit(): Promise<number | null> {
    const exit = new Promise<number | null>((resolve) => {
      if (this.child.exitCode !== null || this.child.signalCode) {
        resolve(this.child.exitCode);
        return;
      }
      this.child.once('exit', (code) => resolve(code));
    });
    const control = this.context.pages().find((page) => page.url().includes('/control') || page.url().includes('/setup') || page.url().includes('/history'));
    if (control) await control.close().catch(() => {});
    const code = await Promise.race([
      exit,
      new Promise<number | null>((resolve) => setTimeout(() => resolve(this.child.exitCode), 15000)),
    ]);
    if (this.child.exitCode === null && !this.child.signalCode) this.child.kill('SIGTERM');
    await this.browser.close().catch(() => {});
    return code;
  }

  async close(): Promise<void> {
    if (this.child.exitCode === null && !this.child.signalCode) await this.quit();
    rmSync(this.dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }

  async collectCsp(): Promise<void> {
    for (const page of this.context?.pages?.() ?? []) {
      const rows = await page.evaluate(() => {
        const host = window as unknown as { __cspViolations?: string[] };
        return host.__cspViolations ?? [];
      }).catch(() => [] as string[]);
      for (const row of rows) {
        if (!permitted(this.allows, 'csp', row)) this.problems.push({ source: 'csp', message: row });
      }
    }
  }

  drain(): string[] {
    const output = this.logText.join('');
    for (const line of output.split(/\r?\n/)) {
      if (!line) continue;
      if (STDERR_NEEDLES.some((needle) => line.includes(needle)) && !permitted(this.allows, 'main-stderr', line)) {
        this.problems.push({ source: 'main-stderr', message: line });
      }
    }
    const smoke = firstRunSmokeProblems({ output, commands: descendantCommands(this.child.pid ?? 0) });
    for (const problem of smoke) {
      if (problem === 'controller window did not open' || problem === 'tv window did not open') continue;
      this.problems.push({ source: 'main-stderr', message: problem });
    }
    return this.problems.filter((problem) => !permitted(this.allows, problem.source, problem.message)).map((problem) => `${problem.source}: ${problem.message}`);
  }

  private capture(child: ChildProcess): void {
    const write = (chunk: Buffer, stream: string) => {
      const text = chunk.toString('utf8');
      this.logText.push(text);
      mkdirSync(ARTIFACTS, { recursive: true });
      writeFileSync(this.logPath, this.logText.join(''), { flag: 'w' });
      if (stream === 'stderr' && text.includes('DevTools listening on')) {
        /* recorded for the CDP adapter */
      }
    };
    child.stdout?.on('data', (chunk: Buffer) => write(chunk, 'stdout'));
    child.stderr?.on('data', (chunk: Buffer) => write(chunk, 'stderr'));
  }

  private async waitFor(pattern: RegExp, timeoutMs: number): Promise<string> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.child.exitCode !== null) throw new Error('packaged app exited before it was ready');
      const match = pattern.exec(this.logText.join(''));
      if (match) return match[1] ?? match[0];
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('timed out waiting for the packaged app');
  }

  private watchContext(): void {
    const init = `(() => {
      const target = window;
      if (target.__cspBound) return;
      target.__cspBound = true;
      target.__cspViolations = target.__cspViolations || [];
      document.addEventListener('securitypolicyviolation', (event) => {
        target.__cspViolations.push(event.violatedDirective + ' ' + event.blockedURI);
      });
    })()`;
    void this.context.addInitScript(init);
    this.context.on('requestfailed', (request) => {
      const type = request.resourceType();
      if (!ASSET_TYPES.has(type)) return;
      const message = `${request.method()} ${request.url()} ${request.failure()?.errorText ?? 'failed'}`;
      if (!permitted(this.allows, 'requestfailed', message)) this.problems.push({ source: 'requestfailed', message });
    });
    this.context.on('response', (response) => {
      const status = response.status();
      if (status < 400) return;
      const url = new URL(response.url());
      if (response.request().method() === 'POST' && url.pathname === '/api/login' && status === 401) return;
      const type = response.request().resourceType();
      const api = url.pathname.startsWith('/api/');
      if (!api && !ASSET_TYPES.has(type)) return;
      const message = `${response.request().method()} ${response.url()} ${status}`;
      if (!permitted(this.allows, 'requestfailed', message)) this.problems.push({ source: 'requestfailed', message });
    });
  }

  private watch(page: Page): void {
    page.on('console', (message) => {
      const text = message.text();
      if (message.type() === 'error' && !permitted(this.allows, 'console', text)) {
        this.problems.push({ source: 'console', message: text });
      }
      if ((text.includes('Content Security Policy') || text.includes('Refused to')) && !permitted(this.allows, 'csp', text)) {
        this.problems.push({ source: 'csp', message: text });
      }
    });
    page.on('pageerror', (error) => {
      const text = error.message;
      if (!permitted(this.allows, 'pageerror', text)) this.problems.push({ source: 'pageerror', message: text });
    });
    page.on('crash', () => {
      this.problems.push({ source: 'pageerror', message: 'page crashed' });
    });
    void page.evaluate(`(() => {
      const target = window;
      if (target.__cspBound) return;
      target.__cspBound = true;
      target.__cspViolations = target.__cspViolations || [];
      document.addEventListener('securitypolicyviolation', (event) => {
        target.__cspViolations.push(event.violatedDirective + ' ' + event.blockedURI);
      });
    })()`).catch(() => {});
  }
}

function childEnv(dataDir: string, ports: Ports): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.LAN;
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  delete env.ELECTRON_DISABLE_SANDBOX;
  env.THECLOCKPOKER_DATA_DIR = dataDir;
  env.THECLOCKPOKER_LOCAL_PORT = String(ports.local);
  env.THECLOCKPOKER_TUNNEL_PORT = String(ports.tunnel);
  env.THECLOCKPOKER_LAN_PORT = String(ports.lan);
  return env;
}

export async function launchPlain(): Promise<{ output: string; ports: Ports; pid: number }> {
  const held = await reservePorts();
  const dataDir = mkdtempSync(join(tmpdir(), 'theclockpoker-e2e-'));
  lockDown(dataDir);
  const paths = packagedPaths();
  await held.release();
  const child = spawn(paths.executable, [], { env: childEnv(dataDir, held.ports), stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  child.stdout?.on('data', (chunk: Buffer) => {
    output += chunk.toString('utf8');
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    output += chunk.toString('utf8');
  });
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (output.includes(`local listener 127.0.0.1:${held.ports.local}`) && output.includes('controller window open')) break;
    if (child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const pid = child.pid ?? 0;
  const ports = listeningPorts(pid);
  child.kill('SIGTERM');
  await new Promise((resolve) => child.once('exit', resolve));
  rmSync(dataDir, { recursive: true, force: true });
  if (/DevTools listening/.test(output)) throw new Error('a normal launch printed DevTools listening');
  const extra = ports.filter((port) => port !== held.ports.local && port !== held.ports.tunnel);
  if (extra.length) throw new Error(`a normal launch listened on an unexpected port: ${extra.join(',')}`);
  if (!ports.includes(held.ports.local) || !ports.includes(held.ports.tunnel)) {
    throw new Error('a normal launch did not listen on the local and tunnel ports');
  }
  return { output, ports: held.ports, pid };
}

export function lanClosed(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(true);
    }, 500);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.end();
      resolve(false);
    });
    socket.once('error', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

export const test = base.extend<{ app: AppSession }>({
  app: async ({}, use, testInfo) => {
    const app = await AppSession.launch(testInfo.title.replace(/\s+/g, '-').slice(0, 40));
    let failed: string[] = [];
    try {
      await use(app);
    } finally {
      await app.collectCsp().catch(() => {});
      failed = app.drain();
      await app.close();
    }
    if (failed.length) throw new Error(failed.join('\n'));
  },
});

export { expect };

export async function bridge(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const host = window as unknown as { theclockpoker?: Record<string, unknown> };
    const api = host.theclockpoker;
    return {
      bridge: typeof host.theclockpoker,
      getTunnelStatus: typeof api?.getTunnelStatus,
      pinSet: typeof api?.['pin:set'],
      pinReset: typeof api?.['pin:reset'],
      getSettings: typeof api?.getSettings,
    };
  });
}
