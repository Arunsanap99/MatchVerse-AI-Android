import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../src/app.js';
import { clearAuthCache } from '../src/middleware/auth.js';

async function withServer(
  fn: (baseUrl: string) => Promise<void>,
  tokenVerifier?: Parameters<typeof createApp>[0] extends { tokenVerifier?: infer T } ? T : never,
) {
  const app = createApp({ tokenVerifier });
  assert.equal(app.get('trust proxy'), 1);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Failed to bind ephemeral test server');
  }
  try {
    await fn(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test('security headers, trust proxy, billing safety lock, and clearAuthCache', async () => {
  assert.equal(typeof clearAuthCache, 'function');
  clearAuthCache();

  await withServer(async (baseUrl) => {
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('x-powered-by'), null);
    assert.equal(health.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(health.headers.get('cross-origin-resource-policy'), 'cross-origin');
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');

    const billing = await fetch(`${baseUrl}/api/v1/billing/mode`);
    assert.equal(billing.status, 200);
    assert.equal(billing.headers.get('cache-control'), 'no-store');
    assert.ok(billing.headers.get('ratelimit-limit'));
    const body = (await billing.json()) as { mode: string; liveEnabled: boolean; monetizationEnabled: boolean };
    assert.equal(body.mode, 'test');
    assert.equal(body.liveEnabled, false);
    assert.equal(body.monetizationEnabled, false);
  });
});

test('CORS denies disallowed origins, malformed JSON sanitized, and 404 sanitized', async () => {
  await withServer(async (baseUrl) => {
    const badOrigin = await fetch(`${baseUrl}/health`, {
      headers: { Origin: 'https://malicious.example' },
    });
    assert.equal(badOrigin.status, 403);
    assert.deepEqual(await badOrigin.json(), { error: 'Origin denied' });

    const notFound = await fetch(`${baseUrl}/does-not-exist`);
    assert.equal(notFound.status, 404);
    assert.deepEqual(await notFound.json(), { error: 'Endpoint not found.' });

    const badJson = await fetch(`${baseUrl}/api/v1/candidate/questions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badJson.status, 400);
    assert.deepEqual(await badJson.json(), { error: 'Invalid request' });
  });
});

test('admin routes enforce RBAC and expensive candidate routes enforce 20/min rate limit', async () => {
  await withServer(
    async (baseUrl) => {
      const noAuth = await fetch(`${baseUrl}/api/v1/admin/cron`);
      assert.equal(noAuth.status, 401);

      const candidateAuth = await fetch(`${baseUrl}/api/v1/admin/cron`, {
        headers: { Authorization: 'Bearer candidate-token' },
      });
      assert.equal(candidateAuth.status, 403);

      let lastStatus = 0;
      for (let i = 0; i < 21; i += 1) {
        const res = await fetch(`${baseUrl}/api/v1/candidate/questions`, { method: 'POST' });
        lastStatus = res.status;
      }
      assert.equal(lastStatus, 429);
    },
    async (token) => {
      if (token === 'candidate-token') {
        return { id: '00000000-0000-0000-0000-000000000001', email: 'c@example.com', role: 'candidate', fullName: 'C' };
      }
      return null;
    },
  );
});

test('route files do not leak raw error.message in 500 JSON responses & nginx hardened', () => {
  const recSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../src/routes/recruitment.routes.ts'), 'utf8');
  const candSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../src/routes/candidate.routes.ts'), 'utf8');
  assert.doesNotMatch(recSrc, /status\(500\)\.json\(\{\s*error:\s*[a-zA-Z0-9_.]*error\.message/);
  assert.doesNotMatch(candSrc, /status\(500\)\.json\(\{\s*error:\s*[a-zA-Z0-9_.]*error\.message/);
  assert.match(recSrc, /escapeLike/);
  assert.match(recSrc, /JOBS_LIST_MAX_ENTRIES/);

  const nginx = fs.readFileSync(path.resolve(import.meta.dirname, '../../admin/nginx.conf'), 'utf8');
  assert.match(nginx, /server_tokens off;/);
  assert.match(nginx, /gzip on;/);
  assert.match(nginx, /Cross-Origin-Opener-Policy same-origin always;/);
  assert.match(nginx, /Cache-Control "public, immutable" always;/);
});
