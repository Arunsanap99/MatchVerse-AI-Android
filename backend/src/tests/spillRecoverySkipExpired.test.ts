import assert from 'node:assert/strict';
import test from 'node:test';

import { computeAdaptiveSpillPlan, isSpillJobExpired } from '../services/catalog/spillRecovery.js';

test('isSpillJobExpired skips expired deadlines and >30d stale rows without deleting', () => {
  const now = Date.parse('2027-01-02T10:00:00.000Z');
  assert.equal(isSpillJobExpired({ expires_at: '2027-01-01T00:00:00.000Z', first_discovered_at: '2027-01-01T00:00:00.000Z' }, now), true);
  assert.equal(isSpillJobExpired({ first_discovered_at: '2026-11-20T00:00:00.000Z', posted_at: '2026-11-20T00:00:00.000Z' }, now), true);
  assert.equal(isSpillJobExpired({ first_discovered_at: '2027-01-02T08:00:00.000Z', posted_at: '2027-01-01T00:00:00.000Z' }, now), false);
});

test('computeAdaptiveSpillPlan pauses Firestore writes on 429 and scales batch sizes safely', () => {
  const blocked = computeAdaptiveSpillPlan({ writesUsed: 5000, remoteQuotaExhausted: true });
  assert.equal(blocked.shouldRun, false);
  assert.equal(blocked.batchSize, 0);
  assert.equal(blocked.reason, 'remote_quota_429');

  const high = computeAdaptiveSpillPlan({ writesUsed: 2000, writeLimit: 19500, discoveryReserve: 3900 });
  assert.equal(high.shouldRun, true);
  assert.equal(high.batchSize, 200);
  assert.equal(high.reason, 'high_headroom');
});
