/** LAN is opt-in from the CLI flag or the environment only. Nothing persisted is consulted. */
export function lanEnabled(argv: readonly string[], env: NodeJS.ProcessEnv): boolean {
  if (argv.includes('--lan')) return true;
  return env.LAN === '1';
}

export function bindHost(lan: boolean): string {
  return lan ? '0.0.0.0' : '127.0.0.1';
}

export function resolvePort(env: NodeJS.ProcessEnv): number {
  const raw = env.PORT ?? '8080';
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT ${raw}`);
  }
  if (port === 5000 || port === 7000) {
    throw new Error('Refusing port 5000 or 7000 (macOS AirPlay). Use 8080.');
  }
  return port;
}
