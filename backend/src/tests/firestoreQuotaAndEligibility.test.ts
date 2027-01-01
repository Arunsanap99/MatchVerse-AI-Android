import assert from 'node:assert/strict';
import test from 'node:test';

import {
  computeQueryPreflightReads,
  FirestoreQuotaError,
  FirestoreQuotaGuard,
} from '../lib/firestore.js';

test('computeQueryPreflightReads never underestimates queries requesting > 100 docs', () => {
  assert.equal(computeQueryPreflightReads({ limit: 500 }, 25), 500);
  assert.equal(computeQueryPreflightReads({ limit: { value: 1000 } }, 50), 1000);
  assert.equal(computeQueryPreflightReads({ limit: 20 }, 250), 250);
  assert.equal(computeQueryPreflightReads({}, 10), 10);
});

test('FirestoreQuotaGuard blocks large reads accurately and records operation-wise counters', () => {
  const guard = new FirestoreQuotaGuard({ readLimit: 1000, writeLimit: 500, deleteLimit: 100 });
  guard.record('read', 800);
  guard.recordOp('runQuery', 750);
  guard.recordOp('getDoc', 50);

  // 800 + 500 > 1000 must throw FirestoreQuotaError instead of sneaking under a 100-doc cap
  assert.throws(() => guard.assertCan('read', 500), FirestoreQuotaError);
  // 800 + 150 <= 1000 is allowed
  assert.doesNotThrow(() => guard.assertCan('read', 150));

  const snap = guard.snapshot();
  assert.equal(snap.reads, 800);
  assert.deepEqual(snap.operations, { runQuery: 750, getDoc: 50 });
});
