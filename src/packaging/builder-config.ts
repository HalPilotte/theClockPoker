import { isDeveloperIdIdentity } from './release-preflight.js';

export const APP_ID = 'com.theclockpoker.highhandclock';
export const PRODUCT_NAME = 'theClockPoker';
export const ENTITLEMENTS_PLIST = 'packaging/macos/entitlements.mac.plist';
/** Bundle-name agnostic. Matches cloudflared inside Contents/Resources and nothing else. */
export const SIGN_IGNORE = ['/Contents/Resources/cloudflared$'] as const;
export const ASAR_UNPACK = [
  '**/node_modules/better-sqlite3/**',
  '**/node_modules/koffi/**',
] as const;
export const AFTER_PACK = 'packaging/after-pack.cjs';

export type MacArch = 'x64' | 'arm64';

export type ExtraResource = { from: string; to: string };

export type BuilderConfig = {
  appId: string;
  productName: string;
  asar: true;
  asarUnpack: string[];
  afterPack: string;
  npmRebuild: false;
  buildDependenciesFromSource: false;
  forceCodeSigning: boolean;
  extraResources: ExtraResource[];
  publish: null;
  mac: {
    hardenedRuntime: true;
    identity?: string;
    entitlements: string;
    entitlementsInherit: string;
    signIgnore: string[];
    gatekeeperAssess: false;
    notarize: boolean;
    target: Array<{ target: 'dmg'; arch: MacArch[] }>;
    artifactName: string;
    icon: string;
  };
  win: {
    signAndEditExecutable: false;
    target: Array<{ target: 'nsis'; arch: ['x64'] }>;
    artifactName: string;
    icon: string;
  };
  nsis: {
    perMachine: false;
    artifactName: string;
  };
  linux: {
    target: Array<'dir'>;
    executableName: string;
    icon: string;
  };
  files: string[];
  directories: { output: string };
};

export function macTargets(env: NodeJS.ProcessEnv): Array<{ target: 'dmg'; arch: MacArch[] }> {
  if (env.BUILD_ARCH === 'x64') return [{ target: 'dmg', arch: ['x64'] }];
  if (env.BUILD_ARCH === 'arm64') return [{ target: 'dmg', arch: ['arm64'] }];
  return [
    { target: 'dmg', arch: ['x64'] },
    { target: 'dmg', arch: ['arm64'] },
  ];
}

export function cloudflaredExtraResources(env: NodeJS.ProcessEnv): ExtraResource[] {
  if (env.BUILD_TARGET === 'win32') {
    return [{ from: 'build/cloudflared/cloudflared.exe', to: 'cloudflared.exe' }];
  }
  if (env.BUILD_TARGET === 'darwin') {
    return [{ from: 'build/cloudflared/cloudflared', to: 'cloudflared' }];
  }
  return [];
}

export function createBuilderConfig(env: NodeJS.ProcessEnv = process.env): BuilderConfig {
  const release = env.THECLOCKPOKER_RELEASE === '1';
  const mac: BuilderConfig['mac'] = {
    hardenedRuntime: true,
    entitlements: ENTITLEMENTS_PLIST,
    entitlementsInherit: ENTITLEMENTS_PLIST,
    signIgnore: [...SIGN_IGNORE],
    gatekeeperAssess: false,
    notarize: release,
    target: macTargets(env),
    artifactName: '${productName}-${version}-${arch}.${ext}',
    icon: 'build/icon.icns',
  };
  if (release) {
    if (!isDeveloperIdIdentity(env.CSC_NAME)) {
      throw new Error('Release mac.identity must be the bare identity <Team Name> (<TEAMID>)');
    }
    mac.identity = env.CSC_NAME.trim();
  }
  return {
    appId: APP_ID,
    productName: PRODUCT_NAME,
    asar: true,
    asarUnpack: [...ASAR_UNPACK],
    afterPack: AFTER_PACK,
    npmRebuild: false,
    buildDependenciesFromSource: false,
    forceCodeSigning: release,
    extraResources: cloudflaredExtraResources(env),
    publish: null,
    mac,
    win: {
      signAndEditExecutable: false,
      target: [{ target: 'nsis', arch: ['x64'] }],
      artifactName: '${productName}-${version}-${arch}.${ext}',
      icon: 'build/icon.ico',
    },
    nsis: {
      perMachine: false,
      artifactName: '${productName}-${version}-${arch}.${ext}',
    },
    linux: {
      target: ['dir'],
      executableName: PRODUCT_NAME,
      icon: 'build/icon.png',
    },
    files: [
      'package.json',
      'dist/**/*',
      'electron/**/*',
      '!dist/test/**',
      '!electron-builder.js',
      '!packaging/**',
      '!scripts/**',
      '!docs/**',
      '!test/**',
      '!build/**',
      '!build/icon-source.svg',
    ],
    directories: { output: 'out' },
  };
}

export function signIgnoreMatches(file: string, patterns: readonly string[] = SIGN_IGNORE): boolean {
  return patterns.some((pattern) => new RegExp(pattern).test(file));
}
