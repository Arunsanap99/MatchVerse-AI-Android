import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';

import { createApp } from '../src/app.js';
import type { TokenVerifier } from '../src/middleware/auth.js';

const mockVerifier: TokenVerifier = async (token) => {
  if (token === 'admin-token') {
    return { id: '11111111-1111-1111-1111-111111111111', email: 'admin@matchverse.test', role: 'admin', fullName: 'Admin User' };
  }
  if (token === 'candidate-token') {
    return { id: '22222222-2222-2222-2222-222222222222', email: 'user@matchverse.test', role: 'candidate', fullName: 'Candidate User' };
  }
  return null;
};

let server: http.Server;
let baseUrl = '';

before(async () => {
  const app = createApp({ tokenVerifier: mockVerifier });
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('MatchVerse Backend Phase 2 Batch 1', () => {
  it('GET /health returns ok status', async () => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { status: string; service: string };
    assert.equal(body.status, 'ok');
    assert.equal(body.service, 'matchverse-backend');
  });

  it('GET /api/v1/recruitment/overview returns valid counts object', async () => {
    const res = await fetch(`${baseUrl}/api/v1/recruitment/overview`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { totalJobs: number; totalCompanies: number };
    assert.equal(typeof body.totalJobs, 'number');
    assert.equal(typeof body.totalCompanies, 'number');
  });

  it('GET /api/v1/admin/me rejects missing token with 401', async () => {
    const res = await fetch(`${baseUrl}/api/v1/admin/me`);
    assert.equal(res.status, 401);
  });

  it('GET /api/v1/admin/me rejects invalid token with 401', async () => {
    const res = await fetch(`${baseUrl}/api/v1/admin/me`, {
      headers: { Authorization: 'Bearer bad-token' },
    });
    assert.equal(res.status, 401);
  });

  it('GET /api/v1/admin/me rejects candidate role with 403', async () => {
    const res = await fetch(`${baseUrl}/api/v1/admin/me`, {
      headers: { Authorization: 'Bearer candidate-token' },
    });
    assert.equal(res.status, 403);
  });

  it('GET /api/v1/admin/me allows admin role with 200', async () => {
    const res = await fetch(`${baseUrl}/api/v1/admin/me`, {
      headers: { Authorization: 'Bearer admin-token' },
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { user: { role: string } };
    assert.equal(body.user.role, 'admin');
  });

  it('GET /api/v1/admin/overview allows admin role with 200', async () => {
    const res = await fetch(`${baseUrl}/api/v1/admin/overview`, {
      headers: { Authorization: 'Bearer admin-token' },
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { totalJobs: number; serviceRoleConfigured: boolean };
    assert.equal(typeof body.totalJobs, 'number');
    assert.equal(typeof body.serviceRoleConfigured, 'boolean');
  });
});
