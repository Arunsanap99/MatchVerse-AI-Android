import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  _resetPersistentCatalogCacheForTest,
  getPersistentListSnapshot,
  getPersistentRecentFirebaseJobs,
  PERSISTENT_SNAPSHOT_MAX_AGE_MS,
  recordRecentlySavedFirebaseJobs,
  savePersistentListSnapshot,
} from '../services/catalog/persistentCatalogCache.js';

describe('persistentCatalogCache', () => {
  it('retains recently saved Firebase jobs and filters expired/stale entries', () => {
    _resetPersistentCatalogCacheForTest();
    const nowMs = Date.now();
    const freshIso = new Date(nowMs - 10 * 60_000).toISOString();
    const oldIso = new Date(nowMs - 45 * 86_400_000).toISOString();
    const pastDeadline = new Date(nowMs - 60_000).toISOString();

    recordRecentlySavedFirebaseJobs([
      {
        id: 'fb-tech-1',
        title: 'Backend Engineer - Node.js',
        companyName: 'Acme India',
        location: 'Pune, India',
        country: 'IN',
        remote: false,
        source: 'pan_india_discovery',
        applyUrl: 'https://careers.acme-india.in/jobs/backend-1',
        applyUrlKind: 'direct',
        postedAt: freshIso,
        firstDiscoveredAt: freshIso,
      },
      {
        id: 'fb-nontech-1',
        title: 'HR Executive',
        companyName: 'PeopleCo',
        location: 'Mumbai, India',
        country: 'IN',
        remote: false,
        source: 'hiredoor',
        applyUrl: 'https://careers.peopleco.in/jobs/hr-1',
        applyUrlKind: 'direct',
        postedAt: freshIso,
        firstDiscoveredAt: freshIso,
      },
      {
        id: 'fb-stale-1',
        title: 'Java Developer',
        companyName: 'OldCo',
        location: 'Bengaluru, India',
        country: 'IN',
        source: 'weekday',
        applyUrl: 'https://careers.oldco.in/jobs/java-1',
        applyUrlKind: 'direct',
        postedAt: oldIso,
        firstDiscoveredAt: oldIso,
      },
      {
        id: 'fb-expired-1',
        title: 'DevOps Engineer',
        companyName: 'ClosedCo',
        location: 'Hyderabad, India',
        country: 'IN',
        source: 'talentd',
        applyUrl: 'https://careers.closedco.in/jobs/devops-1',
        applyUrlKind: 'direct',
        postedAt: freshIso,
        firstDiscoveredAt: freshIso,
        expiresAt: pastDeadline,
      },
    ]);

    const all = getPersistentRecentFirebaseJobs({}, nowMs);
    assert.deepEqual(
      all.map((j) => j.id).sort(),
      ['fb-nontech-1', 'fb-tech-1'],
    );
    assert.deepEqual(
      getPersistentRecentFirebaseJobs({ category: 'tech' }, nowMs).map((j) => j.id),
      ['fb-tech-1'],
    );
    assert.deepEqual(
      getPersistentRecentFirebaseJobs({ source: 'hiredoor' }, nowMs).map((j) => j.id),
      ['fb-nontech-1'],
    );
    assert.deepEqual(
      getPersistentRecentFirebaseJobs({ q: 'node.js' }, nowMs).map((j) => j.id),
      ['fb-tech-1'],
    );
  });

  it('serves bounded-staleness snapshots and drops expired snapshots/items', () => {
    _resetPersistentCatalogCacheForTest();
    const nowMs = Date.now();
    const freshIso = new Date(nowMs - 5 * 60_000).toISOString();
    const expiredIso = new Date(nowMs - 5 * 60_000).toISOString();
    savePersistentListSnapshot(
      'home:default',
      {
        items: [
          {
            id: 'ok-1',
            title: 'SDE 1',
            companyName: 'Acme India',
            applyUrl: 'https://careers.acme-india.in/jobs/sde-1',
            applyUrlKind: 'direct',
            postedAt: freshIso,
            firstDiscoveredAt: freshIso,
          },
          {
            id: 'exp-1',
            title: 'SDE 2',
            companyName: 'Acme India',
            applyUrl: 'https://careers.acme-india.in/jobs/sde-2',
            applyUrlKind: 'direct',
            postedAt: expiredIso,
            firstDiscoveredAt: expiredIso,
            expiresAt: new Date(nowMs - 1000).toISOString(),
          },
        ],
        total: 2,
      },
      nowMs,
    );

    const warm = getPersistentListSnapshot('home:default', nowMs + 60_000);
    assert.ok(warm);
    assert.deepEqual((warm.items as Array<{ id: string }>).map((x) => x.id), ['ok-1']);

    const tooOld = getPersistentListSnapshot('home:default', nowMs + PERSISTENT_SNAPSHOT_MAX_AGE_MS + 1000);
    assert.equal(tooOld, null);
  });
});
