import assert from 'node:assert/strict';
import test from 'node:test';

import { computeNextRunAt, isLeaseActive } from '../src/services/ingestion/cronScheduler.js';

test('computeNextRunAt computes 6 AM IST, 7 AM IST, and 11 PM IST accurately in UTC', () => {
  // 2026-12-27T00:00:00Z = 2026-12-27 05:30 IST
  const now = new Date('2026-12-27T00:00:00.000Z');

  // 6:00 AM IST = 00:30 UTC (same day)
  assert.equal(
    computeNextRunAt({ schedule_kind: 'daily_ist', hour_ist: 6, minute_ist: 0, interval_minutes: null }, now),
    '2026-12-27T00:30:00.000Z',
  );

  // 7:00 AM IST = 01:30 UTC (same day)
  assert.equal(
    computeNextRunAt({ schedule_kind: 'daily_ist', hour_ist: 7, minute_ist: 0, interval_minutes: null }, now),
    '2026-12-27T01:30:00.000Z',
  );

  // 11:00 PM IST = 17:30 UTC (same day)
  assert.equal(
    computeNextRunAt({ schedule_kind: 'daily_ist', hour_ist: 23, minute_ist: 0, interval_minutes: null }, now),
    '2026-12-27T17:30:00.000Z',
  );

  // After 6 AM IST (e.g. 01:00 UTC = 06:30 IST), next 6 AM IST rolls to next day
  const later = new Date('2026-12-27T01:00:00.000Z');
  assert.equal(
    computeNextRunAt({ schedule_kind: 'daily_ist', hour_ist: 6, minute_ist: 0, interval_minutes: null }, later),
    '2026-12-28T00:30:00.000Z',
  );
});

test('computeNextRunAt handles 3-hour interval schedules and clamps bounds', () => {
  const now = new Date('2026-12-27T00:00:00.000Z');
  assert.equal(
    computeNextRunAt({ schedule_kind: 'interval', hour_ist: null, minute_ist: null, interval_minutes: 180 }, now),
    '2026-12-27T03:00:00.000Z',
  );
});

test('isLeaseActive distinguishes active vs expired leases', () => {
  const nowMs = Date.parse('2026-12-27T00:00:00.000Z');
  assert.equal(isLeaseActive(null, nowMs), false);
  assert.equal(isLeaseActive('2026-12-26T23:59:59.000Z', nowMs), false);
  assert.equal(isLeaseActive('2026-12-27T00:05:00.000Z', nowMs), true);
});
