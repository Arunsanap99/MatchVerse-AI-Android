import assert from 'node:assert/strict';
import test from 'node:test';

import {
  EXPIRY_INTERVAL_MS,
  computeNextRunAt,
  getExpiryWorkerStatus,
} from '../src/services/ingestion/cronScheduler.js';
import { persistJobs } from '../src/services/ingestion/runner.js';
import { isExpiredJob, validateAndNormalizeJob } from '../src/services/ingestion/validator.js';

test('isExpiredJob enforces exact UTC boundary and timezone offsets without fabricating null expiry', () => {
  const now = new Date('2026-12-28T00:00:00.000Z');
  assert.equal(isExpiredJob(null, now), false);
  assert.equal(isExpiredJob(undefined, now), false);
  assert.equal(isExpiredJob('not-a-date', now), false);
  assert.equal(isExpiredJob('2026-12-28T00:00:00.000Z', now), true, 'exact UTC match must be expired');
  assert.equal(isExpiredJob('2026-12-27T23:59:59.999Z', now), true);
  assert.equal(isExpiredJob('2026-12-28T00:00:00.001Z', now), false);
  // IST (+05:30): 05:30:00+05:30 == 00:00:00Z -> expired
  assert.equal(isExpiredJob('2026-12-28T05:30:00+05:30', now), true);
  // PST (-08:00): 2026-12-27T16:00:01-08:00 == 2026-12-28T00:00:01Z -> still active
  assert.equal(isExpiredJob('2026-12-27T16:00:01-08:00', now), false);
});

test('validator rejects expired postings and preserves null expiresAt when source omits deadline', () => {
  const now = new Date('2026-12-28T00:00:00.000Z');
  const expired = validateAndNormalizeJob(
    {
      sourceId: 'greenhouse',
      companyName: 'Acme Corp',
      title: 'Software Engineer',
      applyUrl: 'https://boards.greenhouse.io/acme/jobs/1',
      expiresAt: '2026-12-28T00:00:00.000Z',
    },
    now,
  );
  assert.equal(expired, null);

  const openEnded = validateAndNormalizeJob(
    {
      sourceId: 'greenhouse',
      companyName: 'Acme Corp',
      title: 'Software Engineer',
      applyUrl: 'https://boards.greenhouse.io/acme/jobs/2',
    },
    now,
  );
  assert.ok(openEnded);
  assert.equal(openEnded.expiresAt, null);
});

test('5-minute automatic expiry worker interval and cron schedule bounds', () => {
  assert.equal(EXPIRY_INTERVAL_MS, 5 * 60_000);
  const now = new Date('2026-12-28T00:00:00.000Z');
  assert.equal(
    computeNextRunAt({ schedule_kind: 'interval', hour_ist: null, minute_ist: null, interval_minutes: 5 }, now),
    '2026-12-28T00:05:00.000Z',
  );
  assert.equal(
    computeNextRunAt({ schedule_kind: 'interval', hour_ist: null, minute_ist: null, interval_minutes: 1 }, now),
    '2026-12-28T00:05:00.000Z',
  );
  const status = getExpiryWorkerStatus();
  assert.equal(status.intervalMinutes, 5);
});

test('persistJobs never inserts expired incoming jobs or republishes existing expired/hidden rows', async () => {
  let inserts = 0;
  let updates = 0;
  const existingRows = [
    {
      id: 'job-exp',
      fingerprint: 'fp-expired',
      canonical_key: 'acme::software engineer::remote',
      sources: [{ sourceId: 'greenhouse', applyUrl: 'https://boards.greenhouse.io/acme/jobs/10', seenAt: '2026-12-01T00:00:00Z' }],
      skills: [],
      salary_text: null,
      last_seen_at: '2026-12-01T00:00:00Z',
      status: 'expired',
      expires_at: '2026-12-20T00:00:00Z',
    },
    {
      id: 'job-hid',
      fingerprint: 'fp-hidden',
      canonical_key: 'acme::backend engineer::remote',
      sources: [{ sourceId: 'greenhouse', applyUrl: 'https://boards.greenhouse.io/acme/jobs/11', seenAt: '2026-12-01T00:00:00Z' }],
      skills: [],
      salary_text: null,
      last_seen_at: '2026-12-01T00:00:00Z',
      status: 'hidden',
      expires_at: null,
    },
  ];
  const fakeAdmin = {
    from(table: string) {
      if (table === 'companies') {
        return {
          upsert: () => ({ select: async () => ({ data: [{ id: 'co-1', slug: 'acme-corp' }], error: null }) }),
          select: () => ({ in: async () => ({ data: [{ id: 'co-1', slug: 'acme-corp' }], error: null }) }),
        };
      }
      if (table === 'jobs') {
        return {
          select: () => ({ in: async () => ({ data: existingRows, error: null }) }),
          insert: () => {
            inserts++;
            return { select: async () => ({ data: [], error: null }) };
          },
          update: () => {
            updates++;
            return {
              eq: async () => ({ error: null }),
              in: () => ({ select: async () => ({ data: [], error: null }) }),
            };
          },
        };
      }
      return { upsert: async () => ({ error: null }) };
    },
  } as unknown as Parameters<typeof persistJobs>[0];

  const base = {
    companyName: 'Acme Corp',
    location: 'Remote',
    country: null,
    remote: true,
    employmentType: null,
    experienceLevel: null,
    salaryText: null,
    descriptionText: 'Build APIs',
    sourceId: 'greenhouse',
    skills: [],
    postedAt: null,
    lastSeenAt: new Date().toISOString(),
  };

  const res = await persistJobs(fakeAdmin, [
    {
      ...base,
      fingerprint: 'fp-expired',
      canonicalKey: 'acme::software engineer::remote',
      title: 'Software Engineer',
      applyUrl: 'https://boards.greenhouse.io/acme/jobs/10',
      sources: [{ sourceId: 'greenhouse', applyUrl: 'https://boards.greenhouse.io/acme/jobs/10', seenAt: base.lastSeenAt }],
      expiresAt: '2027-01-30T00:00:00Z',
    },
    {
      ...base,
      fingerprint: 'fp-hidden',
      canonicalKey: 'acme::backend engineer::remote',
      title: 'Backend Engineer',
      applyUrl: 'https://boards.greenhouse.io/acme/jobs/11',
      sources: [{ sourceId: 'greenhouse', applyUrl: 'https://boards.greenhouse.io/acme/jobs/11', seenAt: base.lastSeenAt }],
      expiresAt: null,
    },
    {
      ...base,
      fingerprint: 'fp-new-expired',
      canonicalKey: 'acme::expired role::remote',
      title: 'Expired Role',
      applyUrl: 'https://boards.greenhouse.io/acme/jobs/12',
      sources: [{ sourceId: 'greenhouse', applyUrl: 'https://boards.greenhouse.io/acme/jobs/12', seenAt: base.lastSeenAt }],
      expiresAt: '2020-01-01T00:00:00Z',
    },
  ]);

  assert.equal(inserts, 0);
  assert.equal(updates, 0);
  assert.equal(res.inserted, 0);
  assert.equal(res.updated, 0);
  assert.equal(res.skipped, 3);
});
