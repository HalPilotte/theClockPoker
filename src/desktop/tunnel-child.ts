/** T-204 connects cloudflared here. Until then, stop is a no-op. */
export type TunnelChildControl = {
  stop(): void;
};

export function createTunnelChildStub(): TunnelChildControl {
  return {
    stop() {},
  };
}
