import { hostname, networkInterfaces } from 'node:os';

export type Allowlist = {
  hosts: Set<string>;
  origins: Set<string>;
};

export function allowlistForPort(port: number): Allowlist {
  const names = new Set<string>(['localhost', '127.0.0.1']);
  const machine = hostname().trim();
  if (machine) names.add(machine);
  for (const list of Object.values(networkInterfaces())) {
    for (const net of list ?? []) {
      if (net.internal) continue;
      if (net.family !== 'IPv4') continue;
      names.add(net.address);
    }
  }
  const hosts = new Set<string>();
  const origins = new Set<string>();
  for (const name of names) {
    const host = `${name}:${port}`.toLowerCase();
    hosts.add(host);
    origins.add(`http://${host}`);
  }
  return { hosts, origins };
}

export function mergeAllowlist(into: Allowlist, extra: Allowlist): void {
  for (const host of extra.hosts) into.hosts.add(host);
  for (const origin of extra.origins) into.origins.add(origin);
}
