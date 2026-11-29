export const ENTITLEMENTS_CODESIGN_ARGS = ['-d', '--entitlements', '-', '--xml'] as const;

export function plistKeys(xml: string): string[] {
  return [...xml.matchAll(/<key>([^<]+)<\/key>/g)].map((match) => match[1] ?? '');
}

export function entitlementsMismatch(dump: string, source: string): string | null {
  const keys = plistKeys(dump);
  const expected = plistKeys(source);
  if (keys.length !== 1 || keys[0] !== 'com.apple.security.cs.allow-jit' || expected.length !== 1 || expected[0] !== keys[0]) {
    return 'entitlements do not match the one-key plist';
  }
  for (const forbidden of ['disable-library-validation', 'allow-unsigned-executable-memory', 'allow-dyld-environment-variables']) {
    if (dump.includes(forbidden)) return `entitlements grant ${forbidden}`;
  }
  return null;
}
