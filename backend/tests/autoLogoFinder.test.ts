import assert from 'node:assert/strict';
import test from 'node:test';

import { getAutoLogoFinderStatus, stopAutoLogoFinder } from '../src/services/ingestion/autoLogoFinder.js';

test('autoLogoFinder status and stop return safe defaults when idle', () => {
  const status = getAutoLogoFinderStatus();
  assert.equal(status.running, false);
  assert.equal(typeof status.scanned, 'number');
  assert.equal(typeof status.updated, 'number');
  assert.equal(typeof status.skippedNoDomain, 'number');
  assert.equal(typeof status.failed, 'number');
  assert.ok(Array.isArray(status.lastSamples));

  const stopped = stopAutoLogoFinder();
  assert.equal(stopped.stopped, false);
  assert.equal(stopped.status.running, false);
});
