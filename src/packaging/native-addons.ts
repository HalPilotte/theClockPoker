export type DarwinPackArch = 'darwin-x64' | 'darwin-arm64';

export type UnpackedAddons = { sqlite: string | null; koffi: string | null };

/**
 * The packaged native addon is the prebuild `prebuilds/<platform>-<arch>.node`,
 * not a `better_sqlite3.node` built beside the sources. koffi ships the same
 * prebuild name, or `@koromix/koffi-<platform>-<arch>/.../koffi.node`.
 */
export function selectUnpackedAddons(files: readonly string[], arch: DarwinPackArch): UnpackedAddons {
  const normalized = files.map((file) => ({ file, path: file.replaceAll('\\', '/') }));
  const sqlite = normalized.find((item) =>
    item.path.includes('/better-sqlite3/prebuilds/') && item.path.endsWith(`/prebuilds/${arch}.node`),
  )?.file ?? null;
  const koffiPrebuild = normalized.find((item) =>
    item.path.includes('/koffi/prebuilds/') && item.path.endsWith(`/prebuilds/${arch}.node`),
  )?.file ?? null;
  const [platform, cpu] = arch.split('-');
  const koffiPacked = normalized.find((item) =>
    item.path.endsWith('.node') && (
      item.path.includes(`/koffi-${platform}-${cpu}/`)
      || item.path.includes(`/${platform}_${cpu}/koffi.node`)
    ),
  )?.file ?? null;
  return { sqlite, koffi: koffiPrebuild ?? koffiPacked ?? null };
}
