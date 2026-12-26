import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workerStatus, credentialBlocker } from '../src/services/ingestion/control.js';

test('worker status distinguishes an expired lease, an active host and Windows', () => {
  const lease_until = new Date(2000).toISOString();
  const win = { worker: '0043abcd-0000-4000-8000-000000000000', lease_until };
  assert.equal(workerStatus(win, 1000).workerKind, 'windows');
  assert.equal(workerStatus(win, 2000).leaseActive, false);
  assert.equal(workerStatus({ worker: null, lease_until }, 1000).leaseActive, false);
  assert.equal(workerStatus({ worker: 'other', lease_until }, 1000).workerKind, 'server');
});
test('credentials never authorize restricted sources', () => {
  assert.ok(credentialBlocker('hiredoor', new Set(['hiredoor'])));
  assert.ok(credentialBlocker('linkedin', new Set(['linkedin'])));
  assert.equal(credentialBlocker('ashby', new Set()), null);
  assert.equal(credentialBlocker('jooble', new Set(['jooble'])), null);
});
