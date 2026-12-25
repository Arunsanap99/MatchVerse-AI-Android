export function googleReturn(raw: string) {
  const u = new URL(raw);
  if (
    u.protocol !== 'matchverse:' ||
    u.host !== 'auth' ||
    u.username ||
    u.password ||
    !['', '/'].includes(u.pathname) ||
    u.hash ||
    u.searchParams.has('error') ||
    u.searchParams.has('error_code')
  )
    throw Error('Invalid sign-in callback');
  const codes = u.searchParams.getAll('code');
  if (codes.length !== 1 || !codes[0].trim()) throw Error('Missing or duplicate authorization code');
  return codes[0];
}

// Android may deliver the callback to both the router and browser listener.
export function oncePerCallback(exchange: (code: string) => Promise<boolean>) {
  let current: { code: string; pending: Promise<boolean> } | undefined;
  return (code: string) => {
    if (current?.code === code) return current.pending;
    const pending = Promise.resolve()
      .then(() => exchange(code))
      .catch(() => false);
    current = { code, pending };
    void pending.then(() => {
      setTimeout(() => {
        if (current?.pending === pending) current = undefined;
      }, 5000);
    });
    return pending;
  };
}
