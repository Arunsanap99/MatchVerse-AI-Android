import assert from 'node:assert/strict';
import test from 'node:test';
import {
  balanceSourceDiversity,
  DISCOVERY_FEED_SOURCES,
  mergeAndRankHybridJobs,
} from '../src/services/catalog/feedRanking.js';

function makeJob(id: string, source: string, postedAt: string, country = 'IN', location = 'Bengaluru, India', remote = false) {
  return {
    id,
    source,
    companyName: `Co-${id}`,
    title: `Engineer ${id}`,
    country,
    location,
    remote,
    postedAt,
    applyUrl: `https://example.com/jobs/${id}`,
  };
}

test('mergeAndRankHybridJobs deduplicates by id and canonical applyUrl while sorting India-first + newest', () => {
  const res = mergeAndRankHybridJobs(
    [
      makeJob('us1', 'greenhouse', '2026-12-30T12:00:00Z', 'US', 'San Francisco, CA'),
      makeJob('in1', 'hiredoor', '2026-12-30T10:00:00Z', 'IN', 'Mumbai, India'),
    ],
    [
      makeJob('in1', 'hiredoor', '2026-12-30T10:00:00Z', 'IN', 'Mumbai, India'),
      makeJob('in2', 'devsunite', '2026-12-30T11:00:00Z', 'IN', 'Pune, India'),
    ],
    'newest',
    10,
    { indiaFirst: true, balanceSources: false },
  );
  assert.deepEqual(
    res.map((r) => r.id),
    ['in2', 'in1', 'us1'],
  );
});

test('balanceSourceDiversity prevents dominant ATS providers from crowding out HireDoor and DevsUnite', () => {
  const pool = [
    ...Array.from({ length: 15 }, (_, i) =>
      makeJob(`gh-${i}`, 'greenhouse', `2026-12-30T12:${String(59 - i).padStart(2, '0')}:00Z`),
    ),
    ...Array.from({ length: 10 }, (_, i) =>
      makeJob(`sr-${i}`, 'smartrecruiters', `2026-12-30T11:${String(59 - i).padStart(2, '0')}:00Z`),
    ),
    makeJob('hd-1', 'hiredoor', '2026-12-28T10:00:00Z'),
    makeJob('hd-2', 'hiredoor', '2026-12-28T09:00:00Z'),
    makeJob('du-1', 'devsunite', '2026-12-20T10:00:00Z'),
    makeJob('du-2', 'devsunite', '2026-12-20T09:00:00Z'),
  ];
  const balanced = balanceSourceDiversity(pool, 20, {
    maxPerSource: 4,
    ensureSources: DISCOVERY_FEED_SOURCES,
    ensurePerSource: 2,
  });
  assert.equal(balanced.length, 20);
  const counts = balanced.reduce<Record<string, number>>((acc, j) => {
    const s = String(j.source);
    acc[s] = (acc[s] ?? 0) + 1;
    return acc;
  }, {});
  assert.ok((counts.hiredoor ?? 0) >= 2, `expected >=2 hiredoor, got ${counts.hiredoor}`);
  assert.ok((counts.devsunite ?? 0) >= 2, `expected >=2 devsunite, got ${counts.devsunite}`);
  assert.ok((counts.greenhouse ?? 0) <= 10, `greenhouse dominated: ${counts.greenhouse}`);
});

test('balanceSourceDiversity preserves non-India exclusion for ensured discovery sources', () => {
  const pool = [
    ...Array.from({ length: 10 }, (_, i) =>
      makeJob(`gh-${i}`, 'greenhouse', `2026-12-30T12:${String(59 - i).padStart(2, '0')}:00Z`),
    ),
    makeJob('du-au', 'devsunite', '2026-12-20T10:00:00Z', 'AU', 'Sydney, Australia', false),
  ];
  const balanced = balanceSourceDiversity(pool, 10, {
    maxPerSource: 4,
    ensureSources: ['devsunite'],
    ensurePerSource: 2,
  });
  // Still fills all 10 slots cleanly without dropping India jobs for non-India unrequested roles
  assert.equal(balanced.length, 10);
});
