const forbiddenReference = ['secrets', 'APPLE_API_KEY'].join('.');

export function forbiddenSecretReferences(text: string): string[] {
  const escaped = forbiddenReference.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (new RegExp(`${escaped}(?!_)`).test(text)) return [forbiddenReference];
  return [];
}

export function workflowSecretPath(file: string): boolean {
  const normalized = file.replaceAll('\\', '/').replace(/^\.\//, '');
  return normalized.startsWith('.github/workflows/') && !normalized.includes('..');
}

export function releaseFileScanHits(
  file: string,
  text: string,
  secrets: ReadonlyArray<{ name: string; value: string }>,
): string[] {
  const names = workflowSecretPath(file) ? forbiddenSecretReferences(text) : [];
  return [...names, ...secretValueHits(text, secrets)];
}

export function forbiddenCommittedPaths(paths: readonly string[]): string[] {
  return paths.filter((file) => /\.(p12|p8)$/i.test(file));
}

export function secretValueHits(text: string, secrets: ReadonlyArray<{ name: string; value: string }>): string[] {
  const hits: string[] = [];
  for (const secret of secrets) {
    const value = secret.value.trim();
    if (value.length < 8) continue;
    if (valueAppears(text, value)) hits.push(secret.name);
  }
  return hits;
}

function valueAppears(text: string, value: string): boolean {
  if (value.length >= 24) return text.includes(value);
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^A-Za-z0-9])${escaped}(?:[^A-Za-z0-9]|$)`).test(text);
}

export function pullRequestAttachesRelease(yaml: string): boolean {
  if (!/(^|\n)\s*pull_request\s*:/.test(yaml)) return false;
  return /\benvironment:\s*['"]?release['"]?/.test(yaml);
}
