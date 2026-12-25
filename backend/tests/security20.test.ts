import { it } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';
import { allowedOrigins } from '../src/config/env.js';
it('production origins require an exact secure origin', () => {
  assert.deepEqual(
    allowedOrigins(
      'http://localhost:5173,*,https://admin.example.org,https://bad.example.org/path,https://u:p@test.org',
      'production',
    ),
    ['https://admin.example.org'],
  );
});
it('health, origin denial, redacted invalid JSON, rate limit and proxy spoofing', async () => {
  const server = createApp().listen(0, '127.0.0.1');
  try {
    await new Promise((r) => server.once('listening', r));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw Error();
    const url = 'http://127.0.0.1:' + addr.port;
    assert.equal((await fetch(url + '/health')).status, 200);
    const blocked = await fetch(url + '/health', { headers: { Origin: 'https://invalid.example.org' } });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.headers.has('Access-Control-Allow-Origin'), false);
    const invalid = await fetch(url + '/api/invalid', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: 'secret-test-body',
    });
    assert.equal(invalid.status, 400);
    assert.ok(!(await invalid.text()).includes('secret-test-body'));
    for (let i = 1; i <= 120; i++) {
      const r = await fetch(url + '/api/invalid', { headers: { 'X-Forwarded-For': '192.0.2.' + i } });
      assert.equal(r.status, i === 120 ? 429 : 404);
      await r.text();
    }
  } finally {
    server.close();
  }
});
