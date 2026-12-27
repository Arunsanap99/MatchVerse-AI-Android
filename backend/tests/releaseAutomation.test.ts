import assert from 'node:assert/strict';
import test from 'node:test';

import { createApp } from '../src/app.js';
import {
  disableRelease,
  insertDraftRelease,
  type DraftReleaseRow,
  type ReleaseDbAdapter,
} from '../src/routes/releases.js';
import {
  dispatchAppUpdatePush,
  type AppUpdateDeviceRow,
} from '../src/services/notifications/pushSender.js';
import {
  availableRelease,
  formatBytes,
  isUpdateRequired,
  shouldClearUpdateState,
} from '../../MatchVerse/src/lib/releases.js';

const VALID_TOKEN = 'mv_rel_auto_token_0123456789abcdef0123456789abcdef';

function createMemoryAdapter() {
  const rows: DraftReleaseRow[] = [];
  const adapter: ReleaseDbAdapter = {
    async insert(row) {
      if (rows.some((r) => r.code === row.code)) return { data: null, error: { code: '23505' } };
      rows.push({ ...row });
      return { data: { ...row }, error: null };
    },
    async findByCode(code) {
      const found = rows.find((r) => r.code === code);
      return found ? { ...found } : null;
    },
    async findByVersion(version) {
      return rows.filter((r) => r.version === version).map((r) => ({ ...r }));
    },
    async updateByCode(code, patch) {
      const idx = rows.findIndex((r) => r.code === code);
      if (idx === -1) return { data: null, error: null };
      rows[idx] = { ...rows[idx], ...patch };
      return { data: { ...rows[idx] }, error: null };
    },
  };
  return { rows, adapter };
}

test('register+activate is idempotent, rejects conflicts, and supports emergency disable', async () => {
  const { rows, adapter } = createMemoryAdapter();
  const payload = {
    version: '1.0.19',
    code: 31,
    minimum: 15,
    url: 'https://github.com/Arunsanap99/MatchVerse-AI-Android/releases/download/v1.0.19/MatchVerse-arm64.apk',
    sha256: 'a4d13aec6362c857bf50a959d47849ed278f5f25a8f2d73260da255f39c49fc4',
    notes: 'Automated v1.0.19 release',
    sizeBytes: 30346878,
    runtimeVersion: '4364634885457e41b1922ab7e8a40f55081ff7f7',
  };

  // First insert as draft
  const draft = await insertDraftRelease(payload, adapter, { activate: false });
  assert.equal(draft.status, 201);
  assert.equal(draft.data?.enabled, false);

  // Activate existing matching draft idempotently -> 200 activated:true
  const activated = await insertDraftRelease(payload, adapter, { activate: true });
  assert.equal(activated.status, 200);
  assert.equal(activated.duplicate, true);
  assert.equal(activated.activated, true);
  assert.equal(activated.data?.enabled, true);
  assert.equal(rows.length, 1);

  // Reject invalid / incomplete payload (never activates)
  const bad = await insertDraftRelease({ ...payload, sha256: 'not-a-hash' }, adapter, { activate: true });
  assert.equal(bad.status, 400);

  // Reject conflicting SHA under same code
  const conflict = await insertDraftRelease({ ...payload, sha256: 'b'.repeat(64) }, adapter, { activate: true });
  assert.equal(conflict.status, 409);

  // Emergency disable / rollback
  const disabled = await disableRelease(31, adapter);
  assert.equal(disabled.status, 200);
  assert.equal(disabled.data?.enabled, false);
});

test('dispatchAppUpdatePush filters eligible versions, deduplicates, disables unregistered, and retries', async () => {
  const sentKeys = new Set<string>();
  const disabledIds: string[] = [];
  const inAppUsers: string[] = [];
  const payloads: unknown[] = [];
  let transientCalls = 0;

  const devices: AppUpdateDeviceRow[] = [
    { id: 'd-old', user_id: 'u1', push_token: 'ExponentPushToken[old123]', platform: 'android', enabled: true, app_version_code: 18 },
    { id: 'd-unknown', user_id: 'u2', push_token: 'ExpoPushToken[unk123]', platform: 'android', enabled: true, app_version_code: null },
    { id: 'd-current', user_id: 'u3', push_token: 'ExponentPushToken[cur123]', platform: 'android', enabled: true, app_version_code: 31 },
    { id: 'd-newer', user_id: 'u4', push_token: 'ExponentPushToken[new123]', platform: 'android', enabled: true, app_version_code: 32 },
    { id: 'd-ios', user_id: 'u5', push_token: 'ExponentPushToken[ios123]', platform: 'ios', enabled: true, app_version_code: 10 },
    { id: 'd-bad', user_id: 'u6', push_token: 'not-a-valid-token', platform: 'android', enabled: true, app_version_code: 10 },
    { id: 'd-unreg', user_id: 'u7', push_token: 'ExponentPushToken[dead123]', platform: 'android', enabled: true, app_version_code: 10 },
    { id: 'd-flaky', user_id: 'u8', push_token: 'ExponentPushToken[flaky123]', platform: 'android', enabled: true, app_version_code: 10 },
  ];

  const rel = {
    code: 31,
    version: '1.0.19',
    minimum: 15,
    notes: 'Update test',
    url: 'https://github.com/Arunsanap99/MatchVerse-AI-Android/releases/download/v1.0.19/MatchVerse-arm64.apk',
    sha256: 'a4d13aec6362c857bf50a959d47849ed278f5f25a8f2d73260da255f39c49fc4',
  };

  const deps = {
    listAndroidDevices: async () => devices,
    hasBeenSent: async (code: number, deviceId: string) => sentKeys.has(`${code}:${deviceId}`),
    recordPush: async (code: number, d: AppUpdateDeviceRow, status: string) => {
      if (status !== 'failed') sentKeys.add(`${code}:${d.id}`);
    },
    disableDevice: async (id: string) => {
      disabledIds.push(id);
    },
    createInAppNotification: async (_r: typeof rel, userId: string) => {
      inAppUsers.push(userId);
      return true;
    },
    markNotified: async () => undefined,
    fetchFn: (async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as Array<{ to: string; data: Record<string, unknown> }>;
      const msg = body[0];
      payloads.push(msg);
      if (msg.to.includes('dead123')) {
        return new Response(JSON.stringify({ data: [{ status: 'error', details: { error: 'DeviceNotRegistered' } }] }), { status: 200 });
      }
      if (msg.to.includes('flaky123')) {
        transientCalls++;
        if (transientCalls < 2) throw new Error('network blip');
      }
      return new Response(JSON.stringify({ data: [{ status: 'ok', id: 't-1' }] }), { status: 200 });
    }) as typeof fetch,
  };

  const run1 = await dispatchAppUpdatePush(rel, deps);
  assert.equal(run1.eligible, 4); // d-old, d-unknown, d-unreg, d-flaky
  assert.equal(run1.sent, 3); // d-old, d-unknown, d-flaky (succeeded on retry #2!)
  assert.equal(run1.unregistered, 1);
  assert.equal(run1.failed, 0);
  assert.equal(transientCalls, 2);
  assert.deepEqual(disabledIds, ['d-unreg']);
  assert.deepEqual(inAppUsers, ['u1', 'u2', 'u7', 'u8']);
  // Verify deep-link payload points directly to /app-update
  assert.deepEqual((payloads[0] as { data: unknown }).data, {
    kind: 'app_update',
    releaseCode: 31,
    version: '1.0.19',
    url: '/app-update',
  });

  // Second run must skip ALL already-sent/unregistered devices (dedup!)
  const run2 = await dispatchAppUpdatePush(rel, deps);
  assert.equal(run2.sent, 0);
  assert.equal(run2.skippedDuplicate, 4);
});

test('Android update lifecycle helpers enforce version comparison and persistent state', () => {
  const rel = {
    code: 31,
    minimum: 20,
    version: '1.0.19',
    notes: 'Notes',
    url: 'https://github.com/Arunsanap99/MatchVerse-AI-Android/releases/download/v1.0.19/MatchVerse-arm64.apk',
    sha256: 'a4d13aec6362c857bf50a959d47849ed278f5f25a8f2d73260da255f39c49fc4',
    size_bytes: 30346878,
  };

  assert.equal(availableRelease(rel, 18), true);
  assert.equal(availableRelease(rel, 30), true);
  assert.equal(availableRelease(rel, 31), false);
  assert.equal(availableRelease(rel, 32), false);
  assert.equal(availableRelease({ ...rel, url: 'http://insecure.example/app.apk' }, 18), false);
  assert.equal(availableRelease({ ...rel, sha256: 'bad' }, 18), false);

  assert.equal(isUpdateRequired(rel, 18), true);
  assert.equal(isUpdateRequired(rel, 20), false);
  assert.equal(isUpdateRequired(rel, 30), false);

  // Never clear state until installed >= target
  assert.equal(shouldClearUpdateState(18, 31), false);
  assert.equal(shouldClearUpdateState(30, 31), false);
  assert.equal(shouldClearUpdateState(31, 31), true);
  assert.equal(shouldClearUpdateState(32, 31), true);

  assert.equal(formatBytes(30346878), '28.94 MB');
  assert.equal(formatBytes(2048), '2.0 KB');
  assert.equal(formatBytes(null), '');
});

test('/releases/publish and /releases/:code/disable enforce ADMIN_RELEASE_TOKEN strictly', async () => {
  const prev = process.env.ADMIN_RELEASE_TOKEN;
  process.env.ADMIN_RELEASE_TOKEN = VALID_TOKEN;
  const app = createApp({ tokenVerifier: async () => null });
  const server = app.listen(0);
  try {
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const base = `http://127.0.0.1:${port}`;

    const badPublish = await fetch(`${base}/api/v1/admin/releases/publish`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong_token_12345678901234567890123456', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal(badPublish.status, 401);

    const badDisable = await fetch(`${base}/api/v1/admin/releases/31/disable`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong_token_12345678901234567890123456' },
    });
    assert.equal(badDisable.status, 401);

    const invalidPayload = await fetch(`${base}/api/v1/admin/releases/publish?notify=false`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${VALID_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 31 }),
    });
    assert.equal(invalidPayload.status, 400);

    const authCheck = await fetch(`${base}/api/v1/admin/releases/auth-check`, {
      headers: { Authorization: `Bearer ${VALID_TOKEN}` },
    });
    assert.equal(authCheck.status, 200);
    assert.deepEqual(await authCheck.json(), { ok: true, scope: 'releases:auto' });
  } finally {
    server.close();
    if (prev === undefined) delete process.env.ADMIN_RELEASE_TOKEN;
    else process.env.ADMIN_RELEASE_TOKEN = prev;
  }
});
