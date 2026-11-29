import { existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { AtomicHooks } from '../atomic.js';
import { PLAINTEXT_TUNNEL_WARNING } from './tunnel-status.js';
import { pinSetAllowed } from './pin-rule.js';
import {
  audienceOk,
  clearTunnelToken,
  readTunnelFields,
  storeTunnelToken,
  teamDomainOk,
  tunnelTokenPaths,
  writeTunnelFields,
  type TunnelPublicSettings,
  type TunnelSafeStorage,
} from './tunnel-config.js';

export type DialogKind = 'pin' | 'reset' | 'tunnel';

export type PinSetReply =
  | { ok: true }
  | { ok: false; error: 'invalid_pin' | 'mismatch' | 'io' | 'forbidden' };

export type ResetReply = { ok: true } | { ok: false; error: 'forbidden' | 'io' };

export type TunnelSetReply =
  | { ok: true; plaintextFallback: boolean; warning: string | null }
  | {
      ok: false;
      error: 'forbidden' | 'invalid_domain' | 'invalid_audience' | 'invalid_flag' | 'invalid_token' | 'io';
    };

export type TunnelSettingsReply =
  | {
      ok: true;
      teamDomain: string;
      audienceTag: string;
      displayPublic: boolean;
      tokenConfigured: boolean;
      plaintextFallback: boolean;
      warning: string | null;
    }
  | { ok: false; error: 'forbidden' };

export type PublicBypassReply =
  | { ok: true }
  | { ok: false; error: 'forbidden' | 'invalid_flag' | 'io' };

export type DialogDeps = {
  platform: NodeJS.Platform;
  dataDir: string;
  configPath: string;
  safeStorage: TunnelSafeStorage;
  applyAcl: (file: string) => void;
  stopChild: () => void;
  setPin: (pin: string, hooks?: AtomicHooks) => void;
  clearHardStops: () => void;
  reloadTunnelConfig: () => void;
  getTunnelConfig: () => TunnelPublicSettings;
};

export class DialogService {
  private readonly openIds = new Map<DialogKind, number>();

  constructor(private readonly deps: DialogDeps) {}

  open(kind: DialogKind, windowId: number): void {
    this.openIds.set(kind, windowId);
  }

  close(kind: DialogKind): void {
    this.openIds.delete(kind);
  }

  allows(kind: DialogKind, windowId: number | null): boolean {
    if (windowId === null) return false;
    return this.openIds.get(kind) === windowId;
  }

  setPin(windowId: number | null, entry: unknown, confirm: unknown): PinSetReply {
    if (!this.allows('pin', windowId)) return { ok: false, error: 'forbidden' };
    if (typeof entry !== 'string' || typeof confirm !== 'string') return { ok: false, error: 'invalid_pin' };
    if (!pinSetAllowed(entry)) return { ok: false, error: 'invalid_pin' };
    if (entry !== confirm) return { ok: false, error: 'mismatch' };
    try {
      this.deps.setPin(entry, this.aclHooks());
    } catch (error) {
      const message = error instanceof Error ? error.message : 'io';
      process.stderr.write(`pin:set failed: ${message}\n`);
      return { ok: false, error: 'io' };
    }
    return { ok: true };
  }

  resetLock(windowId: number | null): ResetReply {
    if (!this.allows('reset', windowId)) return { ok: false, error: 'forbidden' };
    try {
      this.deps.clearHardStops();
    } catch {
      return { ok: false, error: 'io' };
    }
    return { ok: true };
  }

  setTunnel(windowId: number | null, payload: unknown): TunnelSetReply {
    if (!this.allows('tunnel', windowId)) return { ok: false, error: 'forbidden' };
    const body = record(payload);
    if (!body) return { ok: false, error: 'invalid_domain' };
    if (typeof body.teamDomain !== 'string' || !teamDomainOk(body.teamDomain)) {
      return { ok: false, error: 'invalid_domain' };
    }
    if (typeof body.audience !== 'string' || !audienceOk(body.audience)) {
      return { ok: false, error: 'invalid_audience' };
    }
    let displayPublic = false;
    if ('displayPublic' in body && body.displayPublic !== undefined) {
      if (typeof body.displayPublic !== 'boolean') return { ok: false, error: 'invalid_flag' };
      displayPublic = body.displayPublic;
    }
    if ('token' in body && body.token !== undefined && typeof body.token !== 'string') {
      return { ok: false, error: 'invalid_token' };
    }
    const token = typeof body.token === 'string' ? body.token : undefined;
    if (token !== undefined && /[\r\n]/.test(token)) return { ok: false, error: 'invalid_token' };
    try {
      let plaintextFallback = plaintextFileActive(this.deps.dataDir);
      if (token !== undefined) {
        if (token.length === 0) {
          clearTunnelToken(this.deps.dataDir);
          this.deps.stopChild();
          plaintextFallback = false;
        } else {
          const stored = storeTunnelToken({
            dataDir: this.deps.dataDir,
            token,
            safeStorage: this.deps.safeStorage,
            hooks: this.aclHooks(),
          });
          plaintextFallback = stored.plaintextFallback;
        }
      }
      writeTunnelFields(
        this.deps.configPath,
        { teamDomain: body.teamDomain, audienceTag: body.audience, displayPublic },
        this.aclHooks(),
      );
      this.deps.reloadTunnelConfig();
      return { ok: true, plaintextFallback, warning: plaintextFallback ? PLAINTEXT_TUNNEL_WARNING : null };
    } catch {
      return { ok: false, error: 'io' };
    }
  }

  clearTunnel(windowId: number | null): ResetReply {
    if (!this.allows('tunnel', windowId)) return { ok: false, error: 'forbidden' };
    try {
      clearTunnelToken(this.deps.dataDir);
      this.deps.stopChild();
    } catch {
      return { ok: false, error: 'io' };
    }
    return { ok: true };
  }

  setPublicBypass(windowId: number | null, value: unknown): PublicBypassReply {
    if (!this.allows('tunnel', windowId)) return { ok: false, error: 'forbidden' };
    if (typeof value !== 'boolean') return { ok: false, error: 'invalid_flag' };
    try {
      const current = readTunnelFields(this.deps.configPath);
      writeTunnelFields(this.deps.configPath, { ...current, displayPublic: value }, this.aclHooks());
      this.deps.reloadTunnelConfig();
    } catch {
      return { ok: false, error: 'io' };
    }
    return { ok: true };
  }

  tunnelSettings(windowId: number | null): TunnelSettingsReply {
    if (!this.allows('tunnel', windowId)) return { ok: false, error: 'forbidden' };
    const current = this.deps.getTunnelConfig();
    const paths = tunnelTokenPaths(this.deps.dataDir);
    const plaintextFallback = existsSync(paths.plain);
    const tokenConfigured = plaintextFallback || existsSync(paths.blob);
    return {
      ok: true,
      teamDomain: current.teamDomain,
      audienceTag: current.audienceTag,
      displayPublic: current.displayPublic,
      tokenConfigured,
      plaintextFallback,
      warning: plaintextFallback ? PLAINTEXT_TUNNEL_WARNING : null,
    };
  }

  private aclHooks(): AtomicHooks | undefined {
    if (this.deps.platform !== 'win32') return undefined;
    return {
      onTemp: (tmp) => {
        if (statSync(tmp).size !== 0) throw new Error('ACL ran after bytes were written');
        this.deps.applyAcl(tmp);
      },
    };
  }
}

export function dialogKindForAction(action: string): DialogKind | null {
  if (action === 'pin-set') return 'pin';
  if (action === 'pin-reset') return 'reset';
  if (action === 'tunnel-setup') return 'tunnel';
  return null;
}

export function resolveDialogHtml(fromModule: string, kind: DialogKind): string {
  const name = kind === 'pin' ? 'pin.html' : kind === 'reset' ? 'reset.html' : 'tunnel.html';
  const file = fileURLToPath(new URL(`../../../electron/dialogs/${name}`, fromModule));
  if (/^https?:/i.test(file) || file.includes('127.0.0.1')) throw new Error('refusing a network dialog');
  return file;
}

function plaintextFileActive(dataDir: string): boolean {
  return existsSync(tunnelTokenPaths(dataDir).plain);
}

function record(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}
