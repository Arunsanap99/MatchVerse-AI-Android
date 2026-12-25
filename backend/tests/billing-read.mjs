import { createApp } from '../dist/app.js';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
const key = randomUUID();
const server = createApp({
  tokenVerifier: async (t) =>
    t === key ? { id: randomUUID(), email: null, role: 'admin', fullName: null } : null,
}).listen(0, '127.0.0.1');
try {
  await new Promise((resolve) => server.once('listening', resolve));
  const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1/admin/billing', {
    headers: { Authorization: 'Bearer ' + key },
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.settings.monetization_enabled, false);
  assert.equal(data.settings.explicitActivation, false);
  assert.equal(data.settings.verifiedProvider, null);
  console.log(
    'PASS linked database free, no activation. Records',
    data.total,
    'subscriptions',
    data.subscriptionCount,
    'events',
    data.revenue.events,
    'audits',
    data.audit.length,
  );
} finally {
  server.close();
}
