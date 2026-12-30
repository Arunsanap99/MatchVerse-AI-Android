const ALLOWED_AUTH_PARAMS = new Set([
  'code',
  'token_hash',
  'type',
  'access_token',
  'refresh_token',
  'error',
  'error_code',
  'error_description',
]);

function buildCleanParams(search: string, hash: string): string {
  const merged = new URLSearchParams();
  const fromSearch = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const fromHash = new URLSearchParams(hash.startsWith('#') ? hash.slice(1) : hash);
  for (const [key, value] of fromSearch.entries()) {
    if (ALLOWED_AUTH_PARAMS.has(key) && value) merged.set(key, value);
  }
  for (const [key, value] of fromHash.entries()) {
    if (ALLOWED_AUTH_PARAMS.has(key) && value && !merged.has(key)) merged.set(key, value);
  }
  const qs = merged.toString();
  return qs ? `?${qs}` : '';
}

/**
 * Normalizes Android deep links for Expo Router so auth callbacks, email confirmation links
 * (PKCE ?code=, ?token_hash=, or implicit #access_token=), and password recovery links
 * never hit an unmatched route or black screen.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
  try {
    const url = new URL(path, 'matchverse://app');
    if (url.username || url.password) return '/auth';

    if (url.protocol === 'matchverse:') {
      if (url.host === 'auth' && (url.pathname === '' || url.pathname === '/' || url.pathname === '/callback')) {
        return '/auth' + buildCleanParams(url.search, url.hash);
      }
      if (url.host === 'forgot-password' && (url.pathname === '' || url.pathname === '/')) {
        return '/forgot-password' + buildCleanParams(url.search, url.hash);
      }
      if (url.host === 'home' && (url.pathname === '' || url.pathname === '/')) {
        return '/home';
      }
    }

    if (url.pathname === '/auth/callback') {
      return '/auth' + buildCleanParams(url.search, url.hash);
    }
    if (url.pathname === '/auth' && url.hash) {
      return '/auth' + buildCleanParams(url.search, url.hash);
    }
    if (url.pathname === '/forgot-password' && url.hash) {
      return '/forgot-password' + buildCleanParams(url.search, url.hash);
    }

    return path;
  } catch {
    return '/home';
  }
}
