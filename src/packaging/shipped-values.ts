import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

function halTunnelName(): string {
  return ['t', 'h', 'e', 'c', 'l', 'o', 'c', 'k', 'p', 'o', 'k', 'e', 'r'].join('');
}

function halPublicHost(): string {
  return `${halTunnelName()}.com`;
}

const QUOTE = '[\'"`]';
const TEAM_DOMAIN_LITERAL = `(^|[^A-Za-z0-9_])(teamDomain|team_domain)${QUOTE}?[[:space:]]*[:=][[:space:]]*${QUOTE}[A-Za-z0-9][^'"\`]*${QUOTE}`;
const TEAM_DOMAIN_URL = 'https://[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.cloudflareaccess\\.com';
const AUDIENCE_LITERAL = `(^|[^A-Za-z0-9_])(audienceTag|audience)${QUOTE}?[[:space:]]*[:=][[:space:]]*${QUOTE}[^'"\`]+${QUOTE}`;
const PLACEHOLDER_LABELS = new Set(['example', '<team>', 'your-team']);

function tunnelNamePattern(): string {
  const name = halTunnelName();
  const assigned = `(tunnelName|tunnel_name)[[:space:]]*[:=][[:space:]]*${QUOTE}${name}${QUOTE}`;
  const arg = `['"]?${name}['"]?([^A-Za-z0-9._-]|$)`;
  return `${assigned}|tunnel[[:space:]]+run[[:space:]]+${arg}|--name[[:space:]=]+${arg}`;
}

export function shippedHalValueFailure(root: string): string | null {
  const checks: Array<{ category: string; pattern: string; fixed: boolean; ignoreCase?: boolean }> = [
    { category: 'public hostname', pattern: halPublicHost(), fixed: true },
    { category: 'tunnel name', pattern: tunnelNamePattern(), fixed: false },
    { category: 'team domain', pattern: TEAM_DOMAIN_LITERAL, fixed: false },
    { category: 'team domain', pattern: TEAM_DOMAIN_URL, fixed: false, ignoreCase: true },
    { category: 'audience', pattern: AUDIENCE_LITERAL, fixed: false },
  ];
  const lines: string[] = [];
  for (const check of checks) {
    for (const hit of gitGrep(root, check.pattern, check.fixed, check.ignoreCase === true)) {
      if (placeholderOnly(check.category, hit.text)) continue;
      lines.push(`${check.category} ${hit.file}:${hit.line}`);
    }
  }
  if (lines.length === 0) return null;
  return `Refusing to start electron-builder. Shipped file contains a deployment-specific value: ${lines.join('; ')}`;
}

function placeholderOnly(category: string, text: string): boolean {
  if (category !== 'team domain' && category !== 'audience') return false;
  const labels = labelsIn(text);
  return labels.length > 0 && labels.every((label) => PLACEHOLDER_LABELS.has(label.toLowerCase()));
}

function labelsIn(text: string): string[] {
  const labels: string[] = [];
  const assigned = /(?:teamDomain|team_domain|audienceTag|audience)['"`]?\s*[:=]\s*['"`]([^'"`]*)['"`]/g;
  for (const match of text.matchAll(assigned)) {
    if (match[1] !== undefined) labels.push(match[1]);
  }
  const url = /https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.cloudflareaccess\.com/gi;
  for (const match of text.matchAll(url)) {
    if (match[1]) labels.push(match[1]);
  }
  return labels;
}

export function assertShippedHalValues(root: string): void {
  const failure = shippedHalValueFailure(root);
  if (failure) {
    console.error(failure);
    process.exit(1);
  }
}

function shippedPaths(root: string): string[] {
  const paths: string[] = [];
  if (existsSync(join(root, 'package.json'))) paths.push('package.json');
  if (existsSync(join(root, 'dist'))) paths.push('dist');
  if (existsSync(join(root, 'electron'))) paths.push('electron');
  return paths;
}

function gitGrep(
  root: string,
  pattern: string,
  fixed: boolean,
  ignoreCase = false,
): Array<{ file: string; line: string; text: string }> {
  const paths = shippedPaths(root);
  if (paths.length === 0) return [];
  const args = ['grep', '--no-index', '-I', '-n', fixed ? '-F' : '-E'];
  if (ignoreCase) args.push('-i');
  args.push('-e', pattern, '--', ...paths);
  if (paths.includes('dist')) args.push(':!dist/test');
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (result.status === 1) return [];
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || 'git grep failed').trim();
    throw new Error(detail);
  }
  const hits: Array<{ file: string; line: string; text: string }> = [];
  for (const raw of result.stdout.split('\n')) {
    if (raw.length === 0) continue;
    const match = /^(.*?):(\d+):(.*)$/.exec(raw);
    if (!match?.[1] || !match[2]) continue;
    hits.push({ file: match[1], line: match[2], text: match[3] ?? '' });
  }
  return hits;
}
