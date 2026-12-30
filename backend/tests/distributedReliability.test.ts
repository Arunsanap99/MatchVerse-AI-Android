import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeSpillRetryBackoffMs,
  DISTRIBUTED_SUBSYSTEM_WRITE_CAPS,
  reserveDistributedFirestoreQuota,
} from '../src/services/catalog/distributedReliability.js';

test('DISTRIBUTED_SUBSYSTEM_WRITE_CAPS sums exactly to Spark soft write limit (19,500)', () => {
  const sum = Object.values(DISTRIBUTED_SUBSYSTEM_WRITE_CAPS).reduce((a, b) => a + b, 0);
  assert.equal(sum, 19_500);
  assert.equal(DISTRIBUTED_SUBSYSTEM_WRITE_CAPS.migration, 8_775);
});

test('computeSpillRetryBackoffMs grows exponentially and caps at 6 hours', () => {
  assert.equal(computeSpillRetryBackoffMs(1), 30_000);
  assert.equal(computeSpillRetryBackoffMs(2), 60_000);
  assert.equal(computeSpillRetryBackoffMs(3), 120_000);
  assert.equal(computeSpillRetryBackoffMs(20), 6 * 60 * 60_000);
});

test('reserveDistributedFirestoreQuota fails closed when RPC is unavailable', async () => {
  const res = await reserveDistributedFirestoreQuota('write', 'migration', 1);
  assert.equal(res.allowed, false);
  assert.ok(typeof res.reason === 'string' && res.reason.length > 0);
});
