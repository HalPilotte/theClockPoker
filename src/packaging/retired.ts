/** Four blocked tokens, assembled so no tracked file spells one as a single run. */
export function roomBrand(): string {
  return ['a', 'c', 'e', 's'].join('');
}

export function straightPossessive(): string {
  return `${roomBrand().slice(0, 3)}'s`;
}

export function curlyPossessive(): string {
  return `${roomBrand().slice(0, 3)}\u2019s`;
}

export function initialism(): string {
  return ['a', 'h', 'c'].join('');
}

export function thirdParty(): string {
  return ['m', 'a', 'v', 'e', 'r', 'i', 'c', 'k'].join('');
}

/** `<WORD>_` and `<INITIALISM>_`, not a possessive. Compared case-insensitively. */
export function envPrefixes(): string[] {
  return [`${roomBrand().toUpperCase()}_`, `${initialism().toUpperCase()}_`];
}

export function retiredEnvNames(env: NodeJS.ProcessEnv): string[] {
  const prefixes = envPrefixes();
  return Object.keys(env)
    .filter((name) => prefixes.some((prefix) => name.toUpperCase().startsWith(prefix)))
    .sort();
}

/** One warning per ignored variable. The message is the name, never the value. */
export function warnRetiredEnv(env: NodeJS.ProcessEnv, warn: (message: string) => void): void {
  for (const name of retiredEnvNames(env)) {
    warn(`Ignoring retired environment variable ${name}`);
  }
}
