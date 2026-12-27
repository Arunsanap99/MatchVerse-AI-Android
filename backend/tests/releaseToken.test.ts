import assert from 'node:assert/strict';
import test from 'node:test';

import { createApp } from '../src/app.js';
import { isReleaseTokenConfigured, isValidReleaseToken } from '../src/routes/admin.routes.js';
import { insertDraftRelease, type DraftReleaseRow, type ReleaseDbAdapter } from '../src/routes/releases.js';

const VALID_TOKEN = 'mv_rel_test_token_0123456789abcdef0123456789abcdef';

test('isValidReleaseToken enforces >=32 char length, quote trimming, and exact Bearer match', () => {
  const prev = process.env.ADMIN_RELEASE_TOKEN;
  try {
    delete process.env.ADMIN_RELEASE_TOKEN;
    assert.equal(isReleaseTokenConfigured(), false);
    assert.equal(isValidReleaseToken(`Bearer ${VALID_TOKEN}`), false);

    process.env.ADMIN_RELEASE_TOKEN = 'short-token';
    assert.equal(isReleaseTokenConfigured(), false);
    assert.equal(isValidReleaseToken('Bearer short-token'), false);

    process.env.ADMIN_RELEASE_TOKEN = `  "${VALID_TOKEN}"  `;
    assert.equal(isReleaseTokenConfigured(), true);
    assert.equal(isValidReleaseToken(`Bearer ${VALID_TOKEN}`), true);
    assert.equal(isValidReleaseToken(`Bearer ${VALID_TOKEN}x`), false);
    assert.equal(isValidReleaseToken(VALID_TOKEN), false);
    assert.equal(isValidReleaseToken(undefined), false);
  } finally {
    if (prev === undefined) delete process.env.ADMIN_RELEASE_TOKEN;
    else process.env.ADMIN_RELEASE_TOKEN = prev;
  }
});

test('auth-check and draft POST handle missing, invalid, and valid release tokens without leaking secrets', async () => {
  const prev = process.env.ADMIN_RELEASE_TOKEN;
  const app = createApp({ tokenVerifier: async () => null });
  const server = app.listen(0);
  try {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    // 1. Unconfigured on server -> 503 (never leaks token state beyond boolean)
    delete process.env.ADMIN_RELEASE_TOKEN;
    const unconf = await fetch(`${base}/api/v1/admin/releases/auth-check`, {
      headers: { Authorization: `Bearer ${VALID_TOKEN}` },
    });
    assert.equal(unconf.status, 503);
    const healthUnconf = await fetch(`${base}/health`).then((r) => r.json());
    assert.equal(healthUnconf.releaseAuthConfigured, false);
    assert.equal(JSON.stringify(healthUnconf).includes(VALID_TOKEN), false);

    // 2. Configured -> invalid returns 401 with crisp non-JWT message
    process.env.ADMIN_RELEASE_TOKEN = VALID_TOKEN;
    const healthConf = await fetch(`${base}/health`).then((r) => r.json());
    assert.equal(healthConf.releaseAuthConfigured, true);
    assert.equal(JSON.stringify(healthConf).includes(VALID_TOKEN), false);

    const invalidCheck = await fetch(`${base}/api/v1/admin/releases/auth-check`, {
      headers: { Authorization: 'Bearer wrong_token_value_that_is_not_real' },
    });
    assert.equal(invalidCheck.status, 401);
    assert.deepEqual(await invalidCheck.json(), { error: 'Invalid release token.' });

    const invalidPost = await fetch(`${base}/api/v1/admin/releases`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong_token_value_that_is_not_real', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(invalidPost.status, 401);
    assert.deepEqual(await invalidPost.json(), { error: 'Invalid release token.' });

    // 3. Valid token -> 200 on auth-check
    const H = { Authorization: `Bearer ${VALID_TOKEN}`, 'Content-Type': 'application/json' };
    const okCheck = await fetch(`${base}/api/v1/admin/releases/auth-check`, { headers: H });
    assert.equal(okCheck.status, 200);
    assert.deepEqual(await okCheck.json(), { ok: true, scope: 'releases:auto' });

    // 4. Valid CI token CANNOT access any other admin route or publish releases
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

    // 5. Missing Authorization header -> 401 Missing Bearer access token
    const missing = await fetch(`${base}/api/v1/admin/releases`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(missing.status, 401);
    assert.deepEqual(await missing.json(), { error: 'Missing Bearer access token.' });

    // 6. Strict schema rejects attempting to force enabled:true
    const bad = await fetch(`${base}/api/v1/admin/releases`, {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        version: '1.0.19',
        code: 31,
        minimum: 15,
        url: 'https://github.com/Arunsanap99/MatchVerse-AI-Android/releases/download/v1.0.19/MatchVerse-arm64.apk',
        sha256: 'a'.repeat(64),
        notes: 'test',
        enabled: true,
      }),
    });
    assert.equal(bad.status, 400);
  } finally {
    server.close();
    if (prev === undefined) delete process.env.ADMIN_RELEASE_TOKEN;
    else process.env.ADMIN_RELEASE_TOKEN = prev;
  }
});

test('insertDraftRelease is idempotent for identical retries and rejects conflicts', async () => {
  const rows: DraftReleaseRow[] = [];
  const adapter: ReleaseDbAdapter = {
    async insert(row) {
      if (rows.some((r) => r.code === row.code)) return { data: null, error: { code: '23505' } };
      rows.push(row);
      return { data: row, error: null };
    },
    async findByCode(code) {
      return rows.find((r) => r.code === code) ?? null;
    },
    async findByVersion(version) {
      return rows.filter((r) => r.version === version);
    },
  };

  const payload = {
    version: '1.0.19',
    code: 31,
    minimum: 15,
    url: 'https://github.com/Arunsanap99/MatchVerse-AI-Android/releases/download/v1.0.19/MatchVerse-arm64.apk',
    sha256: 'a4d13aec6362c857bf50a959d47849ed278f5f25a8f2d73260da255f39c49fc4',
    notes: 'Release v1.0.19',
  };

  const first = await insertDraftRelease(payload, adapter);
  assert.equal(first.status, 201);
  assert.equal(first.data?.enabled, false);

  // Identical retry -> 200 duplicate:true
  const retry = await insertDraftRelease(payload, adapter);
  assert.equal(retry.status, 200);
  assert.equal(retry.duplicate, true);
  assert.equal(rows.length, 1);

  // Same code with different SHA-256 -> 409 conflict
  const conflictSha = await insertDraftRelease({ ...payload, sha256: 'b'.repeat(64) }, adapter);
  assert.equal(conflictSha.status, 409);

  // Same version string under a different code -> 409 conflict
  const conflictVer = await insertDraftRelease({ ...payload, code: 32 }, adapter);
  assert.equal(conflictVer.status, 409);
});
