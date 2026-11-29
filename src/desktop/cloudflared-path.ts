import { join, resolve } from 'node:path';

export function cloudflaredResourcePath(options: {
  platform: NodeJS.Platform;
  resourcesPath?: string;
  envPath?: string;
}): string {
  if (options.envPath && options.envPath.length > 0) return resolve(options.envPath);
  const name = options.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  if (options.resourcesPath && options.resourcesPath.length > 0) return join(options.resourcesPath, name);
  return join(process.cwd(), 'build', 'cloudflared', name);
}
