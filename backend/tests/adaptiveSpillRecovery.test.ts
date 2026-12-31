import assert from 'node:assert/strict';
import test from 'node:test';
import { computeAdaptiveSpillPlan } from '../src/services/catalog/spillRecovery.js';

test('computeAdaptiveSpillPlan pauses completely during remote 429 exhaustion', () => {
  const plan = computeAdaptiveSpillPlan({ writesUsed: 500, writeLimit: 19_500, remoteQuotaExhausted: true });
  assert.equal(plan.shouldRun, false);
  assert.equal(plan.batchSize, 0);
  assert.equal(plan.nextIntervalMs, 15 * 60_000);
  assert.equal(plan.reason, 'remote_quota_429');
});

test('computeAdaptiveSpillPlan reserves 3,900 writes for regular automatic discovery', () => {
  const plan = computeAdaptiveSpillPlan({ writesUsed: 15_700, writeLimit: 19_500 });
  assert.equal(plan.shouldRun, false);
  assert.equal(plan.spillBudget, 0);
  assert.equal(plan.globalRemaining, 3_800);
  assert.equal(plan.reason, 'reserved_for_discovery');
});

test('computeAdaptiveSpillPlan scales batch size and frequency smoothly as quota is consumed', () => {
  const high = computeAdaptiveSpillPlan({ writesUsed: 1_000, writeLimit: 19_500 });
  assert.equal(high.shouldRun, true);
  assert.equal(high.batchSize, 200);
  assert.equal(high.nextIntervalMs, 2 * 60_000);

  const med = computeAdaptiveSpillPlan({ writesUsed: 10_000, writeLimit: 19_500 });
  assert.equal(med.shouldRun, true);
  assert.equal(med.batchSize, 100);
  assert.equal(med.nextIntervalMs, 5 * 60_000);

  const low = computeAdaptiveSpillPlan({ writesUsed: 14_000, writeLimit: 19_500 });
  assert.equal(low.shouldRun, true);
  assert.equal(low.batchSize, 50);
  assert.equal(low.nextIntervalMs, 10 * 60_000);

  const trickle = computeAdaptiveSpillPlan({ writesUsed: 15_590, writeLimit: 19_500 });
  assert.equal(trickle.shouldRun, true);
  assert.equal(trickle.batchSize, 10);
  assert.equal(trickle.nextIntervalMs, 15 * 60_000);
});
