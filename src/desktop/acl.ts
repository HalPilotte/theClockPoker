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

function windowsUser(explicit?: string): string {
  if (explicit && explicit.trim()) return explicit.trim();
  try {
    const name = userInfo().username.trim();
    if (name) return name;
  } catch {
    /* A packaged Electron process can fail uv_os_get_passwd. */
  }
  const fromEnv = process.env.USERNAME?.trim() || process.env.USER?.trim() || '';
  if (!fromEnv) throw new Error('ACL grant failed');
  return fromEnv;
}

export function applyRestrictiveAcl(
  file: string,
  options?: { platform?: NodeJS.Platform; exec?: AclExec; user?: string },
): void {
  const platform = options?.platform ?? process.platform;
  if (platform !== 'win32') return;
  const user = windowsUser(options?.user);
  const exec = options?.exec ?? defaultExec;
  let grant = exec('icacls', restrictiveAclGrantArgs(file, user));
  if (grant.status !== 0) {
    const inheritance = exec('icacls', [file, '/inheritance:r']);
    grant = exec('icacls', [file, '/grant:r', `${user}:(F)`, 'BUILTIN\\Administrators:(F)']);
    if (inheritance.status !== 0 || grant.status !== 0) {
      const detail = `${inheritance.stderr ?? ''} ${grant.stderr ?? ''} ${grant.stdout ?? ''}`.trim();
      console.error(detail ? `ACL grant failed: ${detail}` : 'ACL grant failed');
      throw new Error(detail ? `ACL grant failed: ${detail}` : 'ACL grant failed');
    }
  }
  const remove = exec('icacls', restrictiveAclRemoveArgs(file));
  if (remove.status !== 0 && !benignAclRemove(remove)) {
    for (const name of ['Everyone', 'Users', 'BUILTIN\\Users', '*S-1-1-0', '*S-1-5-32-545']) {
      const one = exec('icacls', [file, '/remove', name]);
      if (one.status !== 0 && !benignAclRemove(one)) {
        const detail = `${one.stderr ?? ''} ${one.stdout ?? ''}`.trim();
        console.error(detail ? `ACL remove failed: ${detail}` : 'ACL remove failed');
        throw new Error(detail ? `ACL remove failed: ${detail}` : 'ACL remove failed');
      }
    }
  }
}

function benignAclRemove(result: AclExecResult): boolean {
  const text = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  return text.includes('No mapping between account names and security IDs was done.');
}

function defaultExec(command: string, args: readonly string[]): AclExecResult {
  const result = spawnSync(command, [...args], { windowsHide: true, encoding: 'utf8' });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}
