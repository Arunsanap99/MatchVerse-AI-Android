import { boards } from '../src/services/ingestion/urlVerifier.js';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';

import { createApp } from '../src/app.js';
import { redactText, redactValue } from '../src/lib/logger.js';
import { clearAuthCache, createAuthMiddleware, requireAdmin } from '../src/middleware/auth.js';
import { clearPublicJobsCache } from '../src/routes/recruitment.routes.js';

async function withServer(
  fn: (baseUrl: string) => Promise<void>,
  tokenVerifier?: Parameters<typeof createApp>[0] extends { tokenVerifier?: infer T } ? T : never,
) {
  const app = createApp({ tokenVerifier });
  const expectedTrustProxy =
    process.env.RENDER === 'true' || process.env.NODE_ENV === 'production' ? 1 : false;
  assert.equal(app.get('trust proxy'), expectedTrustProxy);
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

test('security headers, minimal health metadata, billing safety lock, and cache clearers', async () => {
  assert.equal(typeof clearAuthCache, 'function');
  assert.equal(typeof clearPublicJobsCache, 'function');
  clearAuthCache();
  clearPublicJobsCache();

  await withServer(async (baseUrl) => {
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('x-powered-by'), null);
    assert.equal(health.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(health.headers.get('cross-origin-resource-policy'), 'cross-origin');
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    const healthBody = (await health.json()) as Record<string, unknown>;
    assert.equal('pubKeyLen' in healthBody, false);
    assert.equal('secKeyLen' in healthBody, false);
    assert.equal(healthBody.boardsVersion, boards.length);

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

test('CORS denies disallowed origins, malformed JSON/UUID/404 sanitized', async () => {
  await withServer(async (baseUrl) => {
    const badOrigin = await fetch(`${baseUrl}/health`, {
      headers: { Origin: 'https://malicious.example' },
    });
    assert.equal(badOrigin.status, 403);
    assert.deepEqual(await badOrigin.json(), { error: 'Origin denied' });

    const notFound = await fetch(`${baseUrl}/does-not-exist`);
    assert.equal(notFound.status, 404);
    assert.deepEqual(await notFound.json(), { error: 'Endpoint not found.' });

    const badJobId = await fetch(`${baseUrl}/api/v1/recruitment/jobs/not-a-uuid`);
    assert.equal(badJobId.status, 404);
    assert.deepEqual(await badJobId.json(), { error: 'Job not found.' });

    const badCompanyId = await fetch(`${baseUrl}/api/v1/recruitment/companies/not-a-uuid`);
    assert.equal(badCompanyId.status, 404);
    assert.deepEqual(await badCompanyId.json(), { error: 'Company not found.' });

    const badJson = await fetch(`${baseUrl}/api/v1/candidate/questions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{invalid-json',
    });
    assert.equal(badJson.status, 400);
    assert.deepEqual(await badJson.json(), { error: 'Invalid request' });
  });
});

test('admin RBAC, saved-job UUID check, and expensive candidate rate limit (20/min)', async () => {
  assert.equal(typeof createAuthMiddleware, 'function');
  assert.equal(typeof requireAdmin, 'function');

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

test('structured logger redacts tokens, JWTs, API keys, emails, and sensitive keys', () => {
  const sample =
    'Bearer abc.def.ghi email=alice@example.com key=sb_secret_1234567890123 jwt=eyJhbGciOi.eyJzdWIiOi.sig12345';
  const redacted = redactText(sample);
  assert.doesNotMatch(redacted, /abc\.def\.ghi/);
  assert.doesNotMatch(redacted, /alice@example\.com/);
  assert.doesNotMatch(redacted, /sb_secret_1234567890123/);
  assert.doesNotMatch(redacted, /eyJhbGciOi/);

  const obj = redactValue({ password: 'secret', textContent: 'my resume', ok: 'fine' }) as Record<string, unknown>;
  assert.equal(obj.password, '[REDACTED]');
  assert.equal(obj.textContent, '[REDACTED]');
  assert.equal(obj.ok, 'fine');
});

test('route files sanitize all 500 JSON responses, validate saved-job UUID, and harden nginx', () => {
  const recSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../src/routes/recruitment.routes.ts'), 'utf8');
  const candSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../src/routes/candidate.routes.ts'), 'utf8');
  const adminSrc = fs.readFileSync(path.resolve(import.meta.dirname, '../src/routes/admin.routes.ts'), 'utf8');
  assert.doesNotMatch(recSrc, /status\(500\)\.json\(\{\s*error:\s*[a-zA-Z0-9_.]*error\.message/);
  assert.doesNotMatch(candSrc, /status\(500\)\.json\(\{\s*error:\s*[a-zA-Z0-9_.]*error\.message/);
  assert.doesNotMatch(adminSrc, /status\(500\)\.json\(\{\s*error:\s*(?:err\s+instanceof|[a-zA-Z0-9_.]*error\.message)/);
  assert.match(recSrc, /hasExpiredItem/);
  assert.match(recSrc, /escapeLike/);
  assert.match(recSrc, /JOBS_LIST_MAX_ENTRIES/);
  assert.equal((adminSrc.match(/clearPublicJobsCache\(\)/g) ?? []).length, 3);
  assert.match(candSrc, /router\.post\('\/saved-jobs\/:jobId'[\s\S]{0,120}z\.string\(\)\.uuid\(\)/);

  const nginx = fs.readFileSync(path.resolve(import.meta.dirname, '../../admin/nginx.conf'), 'utf8');
  assert.match(nginx, /server_tokens off;/);
  assert.match(nginx, /gzip on;/);
  assert.match(nginx, /Cross-Origin-Opener-Policy same-origin always;/);
  assert.match(nginx, /Cache-Control "public, immutable" always;/);
});
