import { spawnSync } from 'node:child_process';
import { userInfo } from 'node:os';

export type AclExecResult = { status: number | null; stdout?: string; stderr?: string };

export type AclExec = (command: string, args: readonly string[]) => AclExecResult;

export function restrictiveAclGrantArgs(file: string, user: string): string[] {
  return [file, '/inheritance:r', '/grant:r', `${user}:(F)`, '*S-1-5-32-544:(F)'];
}

export function restrictiveAclRemoveArgs(file: string): string[] {
  return [file, '/remove', 'Everyone', 'Users', 'BUILTIN\\Users', '*S-1-1-0', '*S-1-5-32-545'];
}

export function applyRestrictiveAcl(
  file: string,
  options?: { platform?: NodeJS.Platform; exec?: AclExec; user?: string },
): void {
  const platform = options?.platform ?? process.platform;
  if (platform !== 'win32') return;
  const user = options?.user ?? userInfo().username;
  const exec = options?.exec ?? defaultExec;
  const grant = exec('icacls', restrictiveAclGrantArgs(file, user));
  if (grant.status !== 0) throw new Error('ACL grant failed');
  const remove = exec('icacls', restrictiveAclRemoveArgs(file));
  if (remove.status !== 0 && !benignAclRemove(remove)) throw new Error('ACL remove failed');
}

function benignAclRemove(result: AclExecResult): boolean {
  const text = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  return text.includes('No mapping between account names and security IDs was done.');
}

function defaultExec(command: string, args: readonly string[]): AclExecResult {
  const result = spawnSync(command, [...args], { windowsHide: true, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}
