export function isAllowedNavigation(target: string, allowedOrigin: string): boolean {
  try {
    const parsed = new URL(target);
    return parsed.origin === allowedOrigin;
  } catch {
    return false;
  }
}
