export const PLAINTEXT_TUNNEL_WARNING =
  'OS encryption is unavailable, so the tunnel token is stored in a plaintext file (mode 0600).';

export const OFFLINE_BADGE = 'Remote access offline — local clock active';

export function offlineBadge(remote: 'up' | 'down'): string {
  return remote === 'down' ? OFFLINE_BADGE : '';
}

export type TunnelStatus = { remote: 'up' | 'down'; warning?: string };

export function tunnelStatusStub(): TunnelStatus {
  return { remote: 'down' };
}

export function tunnelStatusForWindow(
  windowId: number | null,
  controllerId: number | null,
  extra?: { remote?: 'up' | 'down'; plaintextFallback?: boolean },
): TunnelStatus | null {
  if (windowId === null || controllerId === null || windowId !== controllerId) return null;
  const status: TunnelStatus = { remote: extra?.remote ?? 'down' };
  if (extra?.plaintextFallback) status.warning = PLAINTEXT_TUNNEL_WARNING;
  return status;
}
