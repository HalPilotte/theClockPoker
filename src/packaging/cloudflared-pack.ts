import { CLOUDFLARED_PINS, CLOUDFLARED_TEAM_ID, type CloudflaredArch, sha256File } from '../desktop/cloudflared-pin.js';

export function expectedPackedDigest(arch: CloudflaredArch): string {
  return CLOUDFLARED_PINS[arch].binarySha256;
}

export function packedDigestFailure(actual: string, arch: CloudflaredArch): string | null {
  const expected = expectedPackedDigest(arch);
  if (actual === expected) return null;
  return `${arch} packed cloudflared digest does not match the ADR binary column`;
}

export function packedFileDigestFailure(file: string, arch: CloudflaredArch): string | null {
  let actual: string;
  try {
    actual = sha256File(file);
  } catch {
    return `${arch} packed cloudflared could not be read`;
  }
  return packedDigestFailure(actual, arch);
}

export function cloudflaredTeamMismatch(teamId: string | undefined): string | null {
  if (teamId === CLOUDFLARED_TEAM_ID) return null;
  return 'cloudflared Team ID is not Cloudflare 68WVV388M8';
}

export { CLOUDFLARED_TEAM_ID };
