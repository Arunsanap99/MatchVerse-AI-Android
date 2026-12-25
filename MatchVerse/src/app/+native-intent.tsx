// Preserve the previous callback path for sign-ins started before the redirect change.
export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
  try {
    const url = new URL(path, 'matchverse://app');
    if (
      url.protocol === 'matchverse:' &&
      url.host === 'auth' &&
      url.pathname === '/callback' &&
      !url.username &&
      !url.password &&
      !url.hash
    )
      return '/auth' + url.search;
    return path;
  } catch {
    return '/auth';
  }
}
