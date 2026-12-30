import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatAddedLabel,
  getFreshnessBucket,
  isJobWithinFreshnessWindow,
  preserveImmutableTimestamps,
  resolveFreshnessTimestamp,
} from '../src/services/catalog/jobFreshness.js';

const NOW = Date.parse('2026-12-31T12:00:00.000Z');

test('resolveFreshnessTimestamp prefers employer posted_at and falls back to first_discovered_at', () => {
  const r1 = resolveFreshnessTimestamp('2026-12-20T00:00:00.000Z', '2026-12-30T00:00:00.000Z');
  assert.equal(r1.source, 'employer');
  assert.equal(r1.iso, '2026-12-20T00:00:00.000Z');

  const r2 = resolveFreshnessTimestamp(null, '2026-12-30T00:00:00.000Z');
  assert.equal(r2.source, 'discovered');
  assert.equal(r2.iso, '2026-12-30T00:00:00.000Z');
});

test('isJobWithinFreshnessWindow excludes jobs older than 30 days using posted_at or discovery fallback', () => {
  // Old employer posted_at (40 days ago) excluded even if discovered today
  assert.equal(
    isJobWithinFreshnessWindow('2026-11-20T00:00:00.000Z', '2026-12-31T00:00:00.000Z', NOW),
    false,
  );
  // Fresh employer posted_at (5 days ago) included
  assert.equal(
    isJobWithinFreshnessWindow('2026-12-26T00:00:00.000Z', '2026-12-31T00:00:00.000Z', NOW),
    true,
  );
  // Missing posted_at falls back to discovery date
  assert.equal(
    isJobWithinFreshnessWindow(null, '2026-12-25T00:00:00.000Z', NOW),
    true,
  );
  assert.equal(
    isJobWithinFreshnessWindow(null, '2026-11-25T00:00:00.000Z', NOW),
    false,
  );
});

test('getFreshnessBucket orders today, 24h, 7d, 30d, and stale correctly', () => {
  assert.equal(getFreshnessBucket('2026-12-31T10:00:00.000Z', null, NOW), 'today');
  assert.equal(getFreshnessBucket('2026-12-30T15:00:00.000Z', null, NOW), '24h');
  assert.equal(getFreshnessBucket('2026-12-26T12:00:00.000Z', null, NOW), '7d');
  assert.equal(getFreshnessBucket('2026-12-10T12:00:00.000Z', null, NOW), '30d');
  assert.equal(getFreshnessBucket('2026-11-15T12:00:00.000Z', null, NOW), 'stale');
});

test('formatAddedLabel outputs Added just now, hours ago, and Added Today accurately', () => {
  assert.equal(formatAddedLabel('2026-12-31T11:58:00.000Z', null, NOW), 'Added just now');
  assert.equal(formatAddedLabel('2026-12-31T10:00:00.000Z', null, NOW), 'Added 2 hours ago');
  assert.equal(formatAddedLabel('2026-12-31T00:00:00.000Z', null, NOW), 'Added Today');
  assert.equal(formatAddedLabel('2026-12-28T12:00:00.000Z', null, NOW), 'Added 3 days ago');
  assert.equal(formatAddedLabel(null, '2026-12-31T10:00:00.000Z', NOW), 'Posted 2 hours ago');
});

test('preserveImmutableTimestamps never refreshes posted_at or first_discovered_at on duplicate scans', () => {
  const preserved = preserveImmutableTimestamps(
    { posted_at: '2026-12-10T00:00:00.000Z', first_discovered_at: '2026-12-11T00:00:00.000Z' },
    { posted_at: '2026-12-31T00:00:00.000Z', first_discovered_at: '2026-12-31T00:00:00.000Z' },
  );
  assert.equal(preserved.posted_at, '2026-12-10T00:00:00.000Z');
  assert.equal(preserved.first_discovered_at, '2026-12-11T00:00:00.000Z');
});
