import { FuseV1Options, FuseVersion, type FuseV1Config } from '@electron/fuses';

const FUSE_DISABLE = 48;
const FUSE_ENABLE = 49;

/**
 * Ad-hoc `--deep` in @electron/fuses re-signs every nested binary, including
 * cloudflared. The Developer ID sign step runs after this hook and skips that
 * file via mac.signIgnore, so the fuse flip must not sign anything itself.
 */
export function fuseFlipConfig(): FuseV1Config {
  return {
    version: FuseVersion.V1,
    resetAdHocDarwinSignature: false,
    strictlyRequireAllFuses: false,
    [FuseV1Options.RunAsNode]: false,
    [FuseV1Options.EnableNodeCliInspectArguments]: false,
    [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
    [FuseV1Options.OnlyLoadAppFromAsar]: true,
    [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
    [FuseV1Options.EnableCookieEncryption]: true,
    [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
  };
}

const EXPECTED: ReadonlyArray<readonly [FuseV1Options, boolean]> = [
  [FuseV1Options.RunAsNode, false],
  [FuseV1Options.EnableNodeCliInspectArguments, false],
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable, false],
  [FuseV1Options.OnlyLoadAppFromAsar, true],
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation, true],
  [FuseV1Options.EnableCookieEncryption, true],
  [FuseV1Options.GrantFileProtocolExtraPrivileges, false],
];

export function fusesMatchAdr(wire: { [key: number]: number }): boolean {
  for (const [fuse, enabled] of EXPECTED) {
    const want = enabled ? FUSE_ENABLE : FUSE_DISABLE;
    if (wire[fuse] !== want) return false;
  }
  return true;
}

export type FusePackContext = {
  appOutDir: string;
  electronPlatformName: string;
  packager: {
    appInfo: { productFilename: string };
    executableName?: string;
    addElectronFuses?: (context: FusePackContext, fuses: FuseV1Config) => Promise<unknown>;
  };
};

export async function flipPackagedApp(context: FusePackContext): Promise<void> {
  const fuses = fuseFlipConfig();
  if (fuses.resetAdHocDarwinSignature) {
    throw new Error('resetAdHocDarwinSignature would re-sign cloudflared');
  }
  if (context.packager.addElectronFuses) {
    await context.packager.addElectronFuses(context, fuses);
    return;
  }
  const { flipFuses } = await import('@electron/fuses');
  await flipFuses(electronBinaryPath(context), fuses);
}

export function electronBinaryPath(context: FusePackContext): string {
  const ext = context.electronPlatformName === 'darwin' || context.electronPlatformName === 'mas'
    ? '.app'
    : context.electronPlatformName === 'win32'
      ? '.exe'
      : '';
  const name = context.electronPlatformName === 'linux'
    ? context.packager.executableName ?? context.packager.appInfo.productFilename
    : context.packager.appInfo.productFilename;
  return `${context.appOutDir}/${name}${ext}`;
}
