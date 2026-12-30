import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeSpillRetryBackoffMs,
  DISTRIBUTED_SUBSYSTEM_WRITE_CAPS,
  DISTRIBUTED_SUBSYSTEM_WRITE_CAPS_MIGRATION_PAUSED,
  getEffectiveSubsystemWriteCap,
  reserveDistributedFirestoreQuota,
  type QuotaRpcClient,
} from '../src/services/catalog/distributedReliability.js';

test('DISTRIBUTED_SUBSYSTEM_WRITE_CAPS sums exactly to Spark soft write limit (19,500)', () => {
  const sum = Object.values(DISTRIBUTED_SUBSYSTEM_WRITE_CAPS).reduce((a, b) => a + b, 0);
  assert.equal(sum, 19_500);
  assert.equal(DISTRIBUTED_SUBSYSTEM_WRITE_CAPS.migration, 8_775);
});

test('paused migration dynamically redistributes unused quota across active subsystems summing to 19,500', () => {
  const pausedSum = Object.values(DISTRIBUTED_SUBSYSTEM_WRITE_CAPS_MIGRATION_PAUSED).reduce((a, b) => a + b, 0);
  assert.equal(pausedSum, 19_500);
  assert.equal(getEffectiveSubsystemWriteCap('migration', { migrationActive: false }), 0);
  assert.equal(getEffectiveSubsystemWriteCap('ingestion', { migrationActive: false }), 7_800);
  assert.equal(getEffectiveSubsystemWriteCap('enrichment', { migrationActive: false }), 4_875);
  assert.equal(getEffectiveSubsystemWriteCap('discovery', { migrationActive: false }), 3_900);
  assert.equal(getEffectiveSubsystemWriteCap('url_resolution', { migrationActive: false }), 2_925);
  // When migration is active, original shares apply.
  assert.equal(getEffectiveSubsystemWriteCap('migration', { migrationActive: true }), 8_775);
  assert.equal(getEffectiveSubsystemWriteCap('ingestion', { migrationActive: true }), 3_900);
});

test('computeSpillRetryBackoffMs grows exponentially and caps at 6 hours', () => {
  assert.equal(computeSpillRetryBackoffMs(1), 30_000);
  assert.equal(computeSpillRetryBackoffMs(2), 60_000);
  assert.equal(computeSpillRetryBackoffMs(3), 120_000);
  assert.equal(computeSpillRetryBackoffMs(20), 6 * 60 * 60_000);
});

test('reserveDistributedFirestoreQuota fails closed when admin client is unavailable (mocked, no live DB)', async () => {
  const res = await reserveDistributedFirestoreQuota('write', 'ingestion', 1, { adminClient: null });
  assert.equal(res.allowed, false);
  assert.equal(res.reason, 'supabase_admin_unavailable');
});

test('reserveDistributedFirestoreQuota fails closed when RPC returns error (mocked, no live DB)', async () => {
  const mockClient: QuotaRpcClient = {
    async rpc() {
      return { data: null, error: { message: 'rpc_down' } };
    },
  };
  const res = await reserveDistributedFirestoreQuota('write', 'discovery', 2, { adminClient: mockClient });
  assert.equal(res.allowed, false);
  assert.equal(res.reason, 'rpc_down');
});

test('reserveDistributedFirestoreQuota forwards 19,500 global cap and redistributed subsystem cap when migration is paused', async () => {
  let captured: Record<string, unknown> = {};
  const mockClient: QuotaRpcClient = {
    async rpc(_fn, params) {
      captured = params;
      return {
        data: { allowed: true, day_pt: '2026-12-30', reads: 10, writes: 25, deletes: 0, subsystem_writes: 25 },
        error: null,
      };
    },
  };
  const res = await reserveDistributedFirestoreQuota('write', 'ingestion', 5, {
    migrationActive: false,
    adminClient: mockClient,
  });
  assert.equal(res.allowed, true);
  assert.equal(captured.p_write_limit, 19_500);
  assert.equal(captured.p_subsystem_write_cap, 7_800);
  assert.equal(captured.p_count, 5);
});
