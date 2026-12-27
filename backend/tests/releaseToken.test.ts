import assert from 'node:assert/strict';
import test from 'node:test';

import { createApp } from '../src/app.js';
import { isValidReleaseToken } from '../src/routes/admin.routes.js';

const VALID_TOKEN = 'mv_rel_test_token_0123456789abcdef0123456789abcdef';

test('isValidReleaseToken enforces >=32 char length and exact Bearer match', () => {
  const prev = process.env.ADMIN_RELEASE_TOKEN;
  try {
    delete process.env.ADMIN_RELEASE_TOKEN;
    assert.equal(isValidReleaseToken(`Bearer ${VALID_TOKEN}`), false);

    process.env.ADMIN_RELEASE_TOKEN = 'short-token';
    assert.equal(isValidReleaseToken('Bearer short-token'), false);

    process.env.ADMIN_RELEASE_TOKEN = VALID_TOKEN;
    assert.equal(isValidReleaseToken(`Bearer ${VALID_TOKEN}`), true);
    assert.equal(isValidReleaseToken(`Bearer ${VALID_TOKEN}x`), false);
    assert.equal(isValidReleaseToken(VALID_TOKEN), false);
    assert.equal(isValidReleaseToken(undefined), false);
  } finally {
    if (prev === undefined) delete process.env.ADMIN_RELEASE_TOKEN;
    else process.env.ADMIN_RELEASE_TOKEN = prev;
  }
});

test('ADMIN_RELEASE_TOKEN cannot access any other admin route or publish releases', async () => {
  const prev = process.env.ADMIN_RELEASE_TOKEN;
  process.env.ADMIN_RELEASE_TOKEN = VALID_TOKEN;
  const app = createApp({ tokenVerifier: async () => null });
  const server = app.listen(0);
  try {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;
    const H = { Authorization: `Bearer ${VALID_TOKEN}`, 'Content-Type': 'application/json' };

    for (const [method, path] of [
      ['GET', '/api/v1/admin/overview'],
      ['GET', '/api/v1/admin/users'],
      ['GET', '/api/v1/admin/billing'],
      ['PATCH', '/api/v1/admin/releases/18'],
      ['GET', '/api/v1/admin/releases'],
    ]) {
      const r = await fetch(`${base}${path}`, {
        method,
        headers: H,
        ...(method === 'PATCH' ? { body: JSON.stringify({ enabled: true }) } : {}),
      });
      assert.equal(r.status, 401, `${method} ${path} must reject ADMIN_RELEASE_TOKEN with 401`);
    }

    // Invalid payload on POST /releases returns 400 (proves token reached draft-only handler & cannot pass enabled:true)
    const bad = await fetch(`${base}/api/v1/admin/releases`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        version: '1.0.0',
        code: 999999,
        minimum: 1,
        url: 'https://example.com/app.apk',
        sha256: 'a'.repeat(64),
        notes: 'test',
        enabled: true, // strict schema rejects attempting to force enabled:true!
      }),
    });
    assert.equal(bad.status, 400);
  } finally {
    server.close();
    if (prev === undefined) delete process.env.ADMIN_RELEASE_TOKEN;
    else process.env.ADMIN_RELEASE_TOKEN = prev;
  }
});
