import assert from 'node:assert/strict';
import test from 'node:test';

import { computeDynamicSubsystemWriteCap } from '../services/catalog/distributedReliability.js';

test('computeDynamicSubsystemWriteCap lets ingestion borrow unused headroom while preserving reserves', () => {
  const capIdle = computeDynamicSubsystemWriteCap(
    'ingestion',
    { ingestion: { writes: 7800 }, enrichment: { writes: 0 }, discovery: { writes: 0 }, url_resolution: { writes: 0 } },
    { migrationActive: false, writeLimit: 19_500 },
  );
  // Global 19,500 minus protected unused reserves (enrichment 1500 + discovery 1500 + url_resolution 1000 = 4000) = 15,500
  assert.equal(capIdle, 15_500);

  // Never exceeds global 19,500 even when every other subsystem has consumed its reserve
  const capFull = computeDynamicSubsystemWriteCap(
    'ingestion',
    { ingestion: { writes: 10000 }, enrichment: { writes: 2000 }, discovery: { writes: 2000 }, url_resolution: { writes: 1500 } },
    { migrationActive: false, writeLimit: 19_500 },
  );
  assert.equal(capFull, 14_000); // 10,000 used + 4,000 remaining
});

test('computeDynamicSubsystemWriteCap returns current usage when global budget is exhausted', () => {
  const capExhausted = computeDynamicSubsystemWriteCap(
    'enrichment',
    { ingestion: { writes: 19500 }, enrichment: { writes: 0 }, discovery: { writes: 0 }, url_resolution: { writes: 0 } },
    { migrationActive: false, writeLimit: 19_500 },
  );
  assert.equal(capExhausted, 0);
});
