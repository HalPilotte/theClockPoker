import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { readFileSync, readlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve, win32 } from 'node:path';
import type { Log } from '../server.js';
import {
  CLOUDFLARED_METRICS_ARGV,
  CLOUDFLARED_TEAM_ID,
  binaryDigestMatches,
  pinnedBinaryDigest,
} from './cloudflared-pin.js';
import { createWindowsJob, type WindowsJob } from './windows-job.js';

const BACKOFF_START_MS = 1000;
const BACKOFF_CAP_MS = 60_000;
const STABLE_UPTIME_MS = 60_000;
const QUIT_GRACE_MS = 2000;
const CONNECTED = /regist(?:ered|ering) tunnel connection/i;
export const CODESIGN_BIN = '/usr/bin/codesign';
export const PS_BIN = '/bin/ps';

export type Timer = { cancel(): void };

export type CodesignRun = (args: readonly string[]) => { code: number; stdout: string; stderr: string };

export type CloudflaredChild = {
  pid?: number;
  stdout: { on(event: 'data', listener: (chunk: Buffer) => void): void } | null;
  stderr: { on(event: 'data', listener: (chunk: Buffer) => void): void } | null;
  kill(signal?: NodeJS.Signals): boolean;
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  once(event: 'close', listener: (code: number | null, signal: NodeJS.Signals | null) => void): void;
  once(event: 'error', listener: (error: Error) => void): void;
  exitCode?: number | null;
  signalCode?: NodeJS.Signals | null;
};

export type SpawnCloudflared = (
  command: string,
  args: readonly string[],
  options: {
    shell: false;
    env: NodeJS.ProcessEnv;
    stdio: ['ignore', 'pipe', 'pipe'];
    windowsHide: true;
  },
) => CloudflaredChild;

export type CloudflaredSupervisor = {
  sync(): void;
  quit(): Promise<void>;
  remote(): 'up' | 'down';
};

export function childEnvironment(
  platform: NodeJS.Platform,
  parent: NodeJS.ProcessEnv,
  token: string,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { TUNNEL_TOKEN: token };
  if (platform === 'win32') {
    if (parent.SYSTEMROOT) env.SYSTEMROOT = parent.SYSTEMROOT;
    if (parent.WINDIR) env.WINDIR = parent.WINDIR;
  }
  if (parent.TMPDIR) env.TMPDIR = parent.TMPDIR;
  return env;
}

export function cloudflaredArgv(): string[] {
  return ['tunnel', '--no-autoupdate', ...CLOUDFLARED_METRICS_ARGV, 'run'];
}

export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    out = out.split(secret).join('[redacted]');
  }
  return out;
}

/** Incomplete lines stay under this cap. A longer stream is truncated, not rescanned. */
export const LINE_BUFFER_MAX = 16 * 1024;

/**
 * Holds pipe chunks until a newline so a token split across reads is redacted whole.
 * Newlines are sought only in the chunk just received. Past the cap, complete secrets
 * are redacted and the tail that could still finish a secret is kept.
 */
export class LineBuffer {
  private pending = '';

  constructor(private readonly secrets: readonly string[] = []) {}

  push(chunk: string, emit: (line: string) => void): void {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf('\n', start);
      if (newline === -1) {
        this.pending += chunk.slice(start);
        this.enforceCap(emit);
        return;
      }
      emit(this.pending + chunk.slice(start, newline + 1));
      this.pending = '';
      start = newline + 1;
    }
  }

  flush(emit: (line: string) => void): void {
    if (this.pending.length === 0) return;
    const line = this.pending;
    this.pending = '';
    emit(line);
  }

  private enforceCap(emit: (line: string) => void): void {
    if (this.pending.length <= LINE_BUFFER_MAX) return;
    this.pending = redactSecrets(this.pending, this.secrets);
    while (this.pending.length > LINE_BUFFER_MAX) {
      const keep = Math.min(this.carryLength(), LINE_BUFFER_MAX - 1);
      const cut = this.pending.length - keep;
      const head = this.pending.slice(0, cut);
      this.pending = this.pending.slice(cut);
      emit(`${head}[truncated]\n`);
    }
  }

  private carryLength(): number {
    let max = 0;
    for (const secret of this.secrets) {
      if (secret.length > max) max = secret.length;
    }
    return max;
  }
}

export function codesignAccepts(text: string): boolean {
  const team = teamIdentifier(text);
  if (team !== CLOUDFLARED_TEAM_ID) return false;
  const flags = text.match(/flags=0x[0-9a-fA-F]+\(([^)]*)\)/);
  if (!flags?.[1]) return false;
  return flags[1].split(',').map((part) => part.trim()).includes('runtime');
}

export function teamIdentifier(text: string): string | null {
  return text.match(/TeamIdentifier=([A-Z0-9]+)/)?.[1] ?? null;
}

/** The app must be the signing Team ID. cloudflared must stay Cloudflare, not the signing team. */
export function teamSplitAllowsRun(appTeam: string | null, cloudflaredTeam: string | null): boolean {
  if (!appTeam || !cloudflaredTeam) return false;
  if (appTeam === CLOUDFLARED_TEAM_ID) return false;
  if (cloudflaredTeam === appTeam) return false;
  if (cloudflaredTeam !== CLOUDFLARED_TEAM_ID) return false;
  return true;
}

export function createCloudflaredSupervisor(options: {
  binaryPath: string;
  dataDir: string;
  platform: NodeJS.Platform;
  arch: string;
  log: Log;
  readToken: () => string | null;
  parentEnv?: NodeJS.ProcessEnv;
  expectedDigest?: string | null;
  spawnImpl?: SpawnCloudflared;
  now?: () => number;
  schedule?: (fn: () => void, ms: number) => Timer;
  imageOf?: (pid: number) => string | null;
  alive?: (pid: number) => boolean;
  killPid?: (pid: number, signal: NodeJS.Signals) => void;
  codesign?: CodesignRun;
  createJob?: () => WindowsJob | null;
  appBinary?: string;
}): CloudflaredSupervisor {
  const binaryPath = resolve(options.binaryPath);
  const pidFile = resolve(options.dataDir, 'cloudflared.pid');
  const now = options.now ?? (() => Date.now());
  const schedule = options.schedule ?? ((fn, ms) => {
    const timer = setTimeout(fn, ms);
    return { cancel() { clearTimeout(timer); } };
  });
  const spawnImpl = options.spawnImpl ?? ((command, args, opts) => spawn(command, args, opts) as unknown as CloudflaredChild);
  const imageOf = options.imageOf ?? defaultImage;
  const alive = options.alive ?? defaultAlive;
  const killPid = options.killPid ?? ((pid, signal) => {
    try {
      process.kill(pid, signal);
    } catch {
      /* already gone */
    }
  });
  const codesign = options.codesign ?? defaultCodesign;
  const appBinary = options.appBinary ?? process.execPath;
  const createJob = options.createJob ?? createWindowsJob;
  const parentEnv = options.parentEnv ?? process.env;
  const expectedDigest = options.expectedDigest === undefined
    ? pinnedBinaryDigest(options.platform, options.arch)
    : options.expectedDigest;

  let child: CloudflaredChild | null = null;
  let job: WindowsJob | null = null;
  let tokenInUse: string | null = null;
  let connected = false;
  let quitting = false;
  let backoffMs = BACKOFF_START_MS;
  let startedAt = 0;
  let restartTimer: Timer | null = null;
  let generation = 0;

  const clearRestart = () => {
    restartTimer?.cancel();
    restartTimer = null;
  };

  const emitLine = (line: string, token: string) => {
    if (CONNECTED.test(line)) connected = true;
    const redacted = redactSecrets(line, [token]);
    if (redacted.trim().length === 0) return;
    options.log.info(redacted.replace(/[\r\n]+$/g, ''));
  };

  const stopChild = (graceful: boolean) => {
    clearRestart();
    const current = child;
    child = null;
    tokenInUse = null;
    connected = false;
    if (!current) {
      job?.close();
      job = null;
      return;
    }
    try {
      current.kill('SIGTERM');
    } catch {
      /* already gone */
    }
    if (!graceful) {
      try {
        current.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }
    job?.close();
    job = null;
    removePid();
  };

  const scheduleRestart = () => {
    if (quitting) return;
    const uptime = startedAt === 0 ? 0 : now() - startedAt;
    if (uptime >= STABLE_UPTIME_MS) backoffMs = BACKOFF_START_MS;
    const wait = backoffMs;
    backoffMs = Math.min(backoffMs * 2, BACKOFF_CAP_MS);
    clearRestart();
    restartTimer = schedule(() => {
      restartTimer = null;
      launch();
    }, wait);
  };

  const launch = () => {
    if (quitting) return;
    const token = options.readToken();
    if (!token) {
      stopChild(false);
      return;
    }
    if (child && tokenInUse === token) return;
    if (!expectedDigest || !binaryDigestMatches(binaryPath, expectedDigest)) {
      stopChild(false);
      options.log.error('cloudflared binary digest does not match the pin');
      return;
    }
    if (options.platform === 'darwin' && !macosSignatureOk(binaryPath, appBinary, codesign)) {
      stopChild(false);
      options.log.error('cloudflared codesign check failed');
      return;
    }
    if (!reapStalePid()) return;
    stopChild(false);
    if (options.platform === 'win32') {
      job = createJob();
      if (!job) {
        options.log.error('cloudflared job object was not created');
        return;
      }
    }
    const args = cloudflaredArgv();
    const env = childEnvironment(options.platform, parentEnv, token);
    let spawned: CloudflaredChild;
    try {
      spawned = spawnImpl(binaryPath, args, {
        shell: false,
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch {
      job?.close();
      job = null;
      options.log.error('cloudflared spawn failed');
      return;
    }
    if (options.platform === 'win32') {
      if (!spawned.pid || !job?.assign(spawned.pid)) {
        try {
          spawned.kill('SIGKILL');
        } catch {
          /* already gone */
        }
        job?.close();
        job = null;
        options.log.error('cloudflared was not assigned to the job object');
        return;
      }
    }
    child = spawned;
    tokenInUse = token;
    connected = false;
    startedAt = now();
    const stamp = generation;
    const stdoutLines = new LineBuffer([token]);
    const stderrLines = new LineBuffer([token]);
    let settled = false;
    const finishChild = (restart: boolean) => {
      if (settled || generation !== stamp || quitting) return;
      settled = true;
      stdoutLines.flush((line) => emitLine(line, token));
      stderrLines.flush((line) => emitLine(line, token));
      if (child === spawned) child = null;
      tokenInUse = null;
      connected = false;
      job?.close();
      job = null;
      removePid();
      if (restart) scheduleRestart();
    };
    if (spawned.pid) writePid(spawned.pid);
    spawned.stdout?.on('data', (chunk) => {
      if (generation !== stamp || settled) return;
      stdoutLines.push(chunk.toString('utf8'), (line) => emitLine(line, token));
    });
    spawned.stderr?.on('data', (chunk) => {
      if (generation !== stamp || settled) return;
      stderrLines.push(chunk.toString('utf8'), (line) => emitLine(line, token));
    });
    spawned.once('error', (error) => {
      const message = error instanceof Error ? error.message : 'spawn failed';
      options.log.error(`cloudflared spawn error: ${message}`);
      finishChild(true);
    });
    // 'close' follows the last stdout/stderr chunk. 'exit' can drop that tail.
    spawned.once('close', () => {
      finishChild(true);
    });
  };

  function reapStalePid(): boolean {
    const pid = readPid(pidFile);
    if (pid === null) return true;
    if (!alive(pid)) {
      removePid();
      return true;
    }
    const image = imageOf(pid);
    if (image && sameExecutable(image, binaryPath, options.platform)) {
      killPid(pid, 'SIGTERM');
      removePid();
      return true;
    }
    if (image && isCloudflaredImage(image)) {
      options.log.error('another cloudflared is still running');
      scheduleRestart();
      return false;
    }
    removePid();
    return true;
  }

  function writePid(pid: number): void {
    try {
      writeFileSync(pidFile, `${pid}\n`, { mode: 0o600 });
    } catch {
      options.log.error('cloudflared pid file was not written');
    }
  }

  function removePid(): void {
    try {
      unlinkSync(pidFile);
    } catch {
      /* absent */
    }
  }

  return {
    sync() {
      if (quitting) return;
      const token = options.readToken();
      if (!token) {
        generation += 1;
        stopChild(false);
        return;
      }
      if (child && tokenInUse === token) return;
      generation += 1;
      clearRestart();
      backoffMs = BACKOFF_START_MS;
      launch();
    },
    async quit() {
      quitting = true;
      generation += 1;
      clearRestart();
      const current = child;
      child = null;
      tokenInUse = null;
      connected = false;
      if (!current) {
        job?.close();
        job = null;
        removePid();
        return;
      }
      try {
        current.kill('SIGTERM');
      } catch {
        /* already gone */
      }
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          try {
            if (current.exitCode == null && current.signalCode == null) current.kill('SIGKILL');
          } catch {
            /* already gone */
          }
          job?.close();
          job = null;
          removePid();
          resolve();
        };
        const timer = schedule(finish, QUIT_GRACE_MS);
        current.once('close', () => {
          timer.cancel();
          finish();
        });
      });
    },
    remote() {
      return connected && child ? 'up' : 'down';
    },
  };
}

function macosSignatureOk(binary: string, appBinary: string, run: CodesignRun): boolean {
  const appInfo = run(['-dv', '--verbose=4', appBinary]);
  const appTeam = teamIdentifier(`${appInfo.stdout}\n${appInfo.stderr}`);
  if (appTeam === CLOUDFLARED_TEAM_ID) return false;
  const verify = run(['--verify', '--strict', binary]);
  if (verify.code !== 0) return false;
  const info = run(['-dv', '--verbose=4', binary]);
  const text = `${info.stdout}\n${info.stderr}`;
  if (!codesignAccepts(text)) return false;
  return teamSplitAllowsRun(appTeam, teamIdentifier(text));
}

export function defaultCodesign(args: readonly string[]): { code: number; stdout: string; stderr: string } {
  const result = spawnSync(CODESIGN_BIN, [...args], { encoding: 'utf8', shell: false });
  return {
    code: typeof result.status === 'number' ? result.status : 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function defaultAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function linuxProcImage(pid: number, readlink: (path: string) => string = readlinkSync): string | null {
  try {
    return readlink(`/proc/${pid}/exe`);
  } catch {
    return null;
  }
}

export function sameExecutable(image: string, binaryPath: string, platform: NodeJS.Platform): boolean {
  const path = platform === 'win32' ? win32 : { resolve };
  const left = path.resolve(image);
  const right = path.resolve(binaryPath);
  if (platform === 'win32') return left.toLowerCase() === right.toLowerCase();
  return left === right;
}

export function defaultImage(pid: number): string | null {
  try {
    if (process.platform === 'linux') {
      const linked = linuxProcImage(pid);
      if (linked) return linked;
    }
    if (process.platform === 'win32') {
      const root = process.env.SYSTEMROOT;
      if (!root) return null;
      const out = execFileSync(
        `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
        ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${pid} -ErrorAction Stop).Path`],
        { encoding: 'utf8', shell: false, windowsHide: true },
      );
      const line = out.trim();
      return line.length > 0 ? line : null;
    }
    const out = execFileSync(PS_BIN, ['-p', String(pid), '-o', 'comm='], { encoding: 'utf8', shell: false });
    const line = out.trim();
    return line.length > 0 ? line : null;
  } catch {
    return null;
  }
}

function isCloudflaredImage(image: string): boolean {
  const base = image.split(/[/\\]/).pop()?.toLowerCase() ?? '';
  return base === 'cloudflared' || base === 'cloudflared.exe';
}

function readPid(file: string): number | null {
  try {
    const text = readFileSync(file, 'utf8').trim();
    if (!/^\d+$/.test(text)) return null;
    const pid = Number(text);
    if (!Number.isInteger(pid) || pid <= 0) return null;
    return pid;
  } catch {
    return null;
  }
}
