/**
 * Fixed ports for unit tests. A port in `boundFixedPorts` is listened on by
 * exactly one test file. Every value is below the ephemeral range.
 */
export const fixedPorts = {
  cliConfigWriter: 18131,
  cliSigint: 18141,
  cliRetiredEnv: 18151,
  desktopBindTunnel: 18081,
  desktopBindLan: 18162,
  desktopDataDirTunnel: 18091,
  desktopDataDirLan: 18092,
  sec1Tunnel: 18101,
  sec1Lan: 18102,
  desktopPortsTunnel: 18111,
  desktopPortsLan: 18112,
  desktopPortsConfiguredLocal: 18121,
  desktopPortsTokenTunnel: 18113,
  desktopPortsTokenLan: 18114,
  desktopPortsRefusedProgrammatic: 9090,
  desktopPortsRefuseLocal: 18080,
  desktopPortsRefuseLan: 18082,
  heartbeatAccessLocal: 18070,
  heartbeatAccessTunnel: 18071,
  heartbeatSecLocal: 18072,
  heartbeatSecTunnel: 18073,
} as const;

/** Ports a test actually listens on. */
export const boundFixedPorts = [
  fixedPorts.cliConfigWriter,
  fixedPorts.cliSigint,
  fixedPorts.cliRetiredEnv,
  fixedPorts.desktopBindTunnel,
  fixedPorts.desktopDataDirTunnel,
  fixedPorts.sec1Tunnel,
  fixedPorts.desktopPortsTunnel,
] as const;

export function fixedPortValues(): number[] {
  return Object.values(fixedPorts);
}

export function cliBindFailure(port: number, output: string): string {
  const detail = output.trim() || 'exited before Bound:';
  return `CLI failed to bind port ${port}: ${detail}`;
}
