export function isAllowedNavigation(target: string, allowed: string): boolean {
  try {
    const parsed = new URL(target);
    const rule = new URL(allowed);
    if (rule.pathname !== '/' && rule.pathname !== '') {
      return parsed.origin === rule.origin
        && parsed.pathname === rule.pathname
        && parsed.search === ''
        && parsed.hash === ''
        && parsed.username === ''
        && parsed.password === '';
    }
    return parsed.origin === allowed;
  } catch {
    return false;
  }
}
