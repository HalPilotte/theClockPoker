/** ADR 0002 heartbeat. The cap is a hard ceiling, not a default to raise. */
export const SSE_HEARTBEAT_MS = 15_000;
export const SSE_HEARTBEAT_CAP_MS = 30_000;

export function sseHeartbeatMs(configured: number = SSE_HEARTBEAT_MS): number {
  if (!Number.isInteger(configured) || configured < 1 || configured > SSE_HEARTBEAT_CAP_MS) {
    throw new Error('SSE heartbeat must be 30 seconds or less');
  }
  return configured;
}
