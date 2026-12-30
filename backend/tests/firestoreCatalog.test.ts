import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FirestoreQuotaGuard,
  FirestoreQuotaError,
  fromFirestoreFields,
  getSubsystemRemainingWrites,
  loadSharedQuotaLedger,
  recordSubsystemQuotaUsage,
  toFirestoreFields,
} from '../src/lib/firestore.js';
import {
  upsertJobsIncremental,
  type CatalogWriteAdapter,
  type DiscoveryQueueItem,
} from '../src/services/catalog/catalogProvider.js';
import {
  classifyCategory,
  classifyExperienceBucket,
  computeContentHash,
  deterministicUuidLikeId,
  MAX_DESCRIPTION_CHARS,
  normalizeSupabaseJobToFirestore,
} from '../src/services/catalog/catalogSchema.js';
import {
  enrichJobsWithFreeUrlDiscovery,
  getIngestionProviderMode,
  mapNormalizedJobsToFirestore,
  persistJobsToFirestorePrimary,
} from '../src/services/catalog/firestoreIngestion.js';
import {
  extractEmbeddedAtsLinks,
  isAggregatorBoardSlug,
  syncDiscoveredBoardsToFirestore,
} from '../src/services/catalog/firestoreDiscoverySync.js';
import { isValidDynamicAtsJobUrl, scanOnceFirestoreOnly } from '../src/services/ingestion/runner.js';
import type { NormalizedJob } from '../src/services/ingestion/types.js';

function makeJob(overrides: Record<string, unknown> = {}) {
  return normalizeSupabaseJobToFirestore({
    id: '11111111-2222-4333-a444-555555555555',
    fingerprint: 'fp-test-1',
    canonical_key: 'ck-test-1',
    company_id: 'aaaaaaaa-bbbb-4ccc-addd-eeeeeeeeeeee',
    company_name: 'Acme Corp',
    title: 'Software Engineer Intern',
    location: 'Bengaluru, India',
    country: 'India',
    remote: true,
    employment_type: 'Internship',
    salary_text: '₹50,000/month',
    description_text: 'Build awesome software.',
    apply_url: 'https://jobs.lever.co/acme/12345678-1234-1234-1234-1234567890ab',
    source_id: 'lever',
    sources: [{ sourceId: 'lever', applyUrl: 'https://jobs.lever.co/acme/12345678-1234-1234-1234-1234567890ab' }],
    skills: ['TypeScript', 'Node.js'],
    status: 'published',
    posted_at: '2026-12-28T00:00:00.000Z',
    ...overrides,
  });
}

test('Firestore value encode/decode roundtrip preserves types', () => {
  const input = {
    str: 'hello',
    int: 42,
    dbl: 3.14,
    bool: true,
    nil: null,
    arr: ['a', 1, { nested: true }],
    map: { x: 10, y: 'ok' },
  };
  const encoded = toFirestoreFields(input);
  const decoded = fromFirestoreFields(encoded);
  assert.deepEqual(decoded, input);
});

test('Job normalization caps description, upgrades direct apply URL, and precomputes buckets', () => {
  const hugeDesc = 'x'.repeat(MAX_DESCRIPTION_CHARS + 5000);
  const job = makeJob({ description_text: hugeDesc });
  assert.equal(job.description_text?.length, MAX_DESCRIPTION_CHARS);
  assert.equal(job.category, 'tech');
  assert.equal(job.experience_bucket, 'intern');
  assert.equal(job.apply_url_kind, 'direct');
  assert.ok(job.apply_url.endsWith('/apply'));
  assert.equal(classifyCategory('Account Executive', ['Sales']), 'non-tech');
  assert.equal(classifyExperienceBucket('Senior Staff Engineer'), 'experienced');
});

test('Content hash is deterministic and ignores updated_at/last_seen_at churn', () => {
  const h1 = computeContentHash({ title: 'SDE', updated_at: '2026-01-01', last_seen_at: '2026-01-01' });
  const h2 = computeContentHash({ title: 'SDE', updated_at: '2026-12-29', last_seen_at: '2026-12-29' });
  const h3 = computeContentHash({ title: 'Senior SDE', updated_at: '2026-12-29' });
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
});

test('Deterministic ID generation is stable and UUID-shaped', () => {
  const id1 = deterministicUuidLikeId('greenhouse:stripe:12345');
  const id2 = deterministicUuidLikeId('greenhouse:stripe:12345');
  assert.equal(id1, id2);
  assert.match(id1, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('Incremental upsert skips unchanged docs (0 writes) and updates changed docs', async () => {
  const store = new Map<string, string>();
  let commits = 0;
  const adapter: CatalogWriteAdapter = {
    async batchGetHashes(_col, ids) {
      const m = new Map<string, string>();
      for (const id of ids) {
        const h = store.get(id);
        if (h) m.set(id, h);
      }
      return m;
    },
    async commit(ops) {
      commits += ops.length;
      for (const op of ops) {
        store.set(op.id, String(op.data?.content_hash ?? ''));
      }
      return ops.length;
    },
  };

  const j1 = makeJob();
  const r1 = await upsertJobsIncremental([j1, j1], adapter); // duplicate in same batch
  assert.equal(r1.inserted, 1);
  assert.equal(r1.skippedUnchanged, 0);
  assert.equal(commits, 1);

  // Re-sync identical job -> 0 writes!
  const r2 = await upsertJobsIncremental([j1], adapter);
  assert.equal(r2.inserted, 0);
  assert.equal(r2.updated, 0);
  assert.equal(r2.skippedUnchanged, 1);
  assert.equal(commits, 1);

  // Change salary -> 1 update write!
  const j1Updated = makeJob({ salary_text: '₹75,000/month' });
  const r3 = await upsertJobsIncremental([j1Updated], adapter);
  assert.equal(r3.updated, 1);
  assert.equal(commits, 2);
});

test('Quota guard enforces free-tier caps and recovers cleanly on UTC day rollover', () => {
  const guard = new FirestoreQuotaGuard({ readLimit: 10, writeLimit: 5, deleteLimit: 5 });
  // Midnight America/Los_Angeles in PST (-08:00) is 08:00 UTC.
  const beforeReset = new Date('2026-12-29T07:55:00.000Z');
  const afterReset = new Date('2026-12-29T08:05:00.000Z');

  guard.record('write', 5, beforeReset);
  assert.equal(guard.snapshot(beforeReset).throttled, true);
  assert.throws(() => guard.assertCan('write', 1, beforeReset), FirestoreQuotaError);

  // Next Pacific day resets quota automatically (including PST/PDT DST)
  assert.doesNotThrow(() => guard.assertCan('write', 1, afterReset));
  assert.equal(guard.snapshot(afterReset).writes, 0);
  assert.equal(guard.snapshot(afterReset).throttled, false);

  // Verify DST transition in summer (PDT is -07:00, so midnight is 07:00 UTC)
  const beforePdt = new Date('2026-07-15T06:55:00.000Z');
  const afterPdt = new Date('2026-07-15T07:05:00.000Z');
  guard.record('write', 5, beforePdt);
  assert.equal(guard.snapshot(beforePdt).throttled, true);
  assert.equal(guard.snapshot(afterPdt).writes, 0);
  assert.equal(guard.snapshot(afterPdt).throttled, false);
});

test('Simulated quota restriction queues pending jobs durably and recovers on retry', async () => {
  const pendingQueue: DiscoveryQueueItem[] = [];
  const store = new Map<string, string>();
  let quotaExceeded = true;

  const guard = new FirestoreQuotaGuard({ readLimit: 100, writeLimit: 0, deleteLimit: 100 });

  const adapter: CatalogWriteAdapter = {
    async batchGetHashes(_col, ids) {
      const m = new Map<string, string>();
      for (const id of ids) {
        const h = store.get(id);
        if (h) m.set(id, h);
      }
      return m;
    },
    async commit(ops) {
      if (quotaExceeded) {
        throw new FirestoreQuotaError('write', 'Simulated free-tier quota exceeded', guard.snapshot());
      }
      for (const op of ops) store.set(op.id, String(op.data?.content_hash ?? ''));
      return ops.length;
    },
    async enqueuePending(items) {
      pendingQueue.push(...items);
    },
  };

  const batch = [
    makeJob({ id: '11111111-2222-4333-a444-555555555551', fingerprint: 'fp-1' }),
    makeJob({ id: '11111111-2222-4333-a444-555555555552', fingerprint: 'fp-2' }),
  ];

  // Attempt 1 under simulated quota restriction -> durably queued, 0 lost!
  const blocked = await upsertJobsIncremental(batch, adapter);
  assert.equal(blocked.quotaBlocked, true);
  assert.equal(blocked.queuedPending, 2);
  assert.equal(pendingQueue.length, 2);
  assert.equal(store.size, 0);

  // Simulate quota reset -> replay queued items -> 2 inserted!
  quotaExceeded = false;
  const recoveredJobs = pendingQueue.map((q) => q.payload as unknown as ReturnType<typeof makeJob>);
  const recovered = await upsertJobsIncremental(recoveredJobs, adapter);
  assert.equal(recovered.quotaBlocked, false);
  assert.equal(recovered.inserted, 2);
  assert.equal(store.size, 2);
});

test('Migration skipIfNewer never overwrites newer live-scraped Firestore records', async () => {
  const store = new Map<string, { content_hash: string; updated_at: string }>();
  const writes: string[] = [];
  const adapter: CatalogWriteAdapter = {
    async batchGetHashes() {
      return new Map();
    },
    async batchGetMeta(_col, ids) {
      const m = new Map<string, { content_hash?: string; updated_at?: string }>();
      for (const id of ids) {
        const entry = store.get(id);
        if (entry) m.set(id, entry);
      }
      return m;
    },
    async commit(ops) {
      for (const op of ops) {
        writes.push(op.id);
        store.set(op.id, {
          content_hash: String(op.data?.content_hash ?? ''),
          updated_at: String(op.data?.updated_at ?? ''),
        });
      }
      return ops.length;
    },
  };

  // Seed a newer Firestore doc (Dec 29)
  const newerJob = makeJob({
    salary_text: '₹90,000/month',
    updated_at: '2026-12-29T10:00:00.000Z',
  });
  store.set(newerJob.id, { content_hash: newerJob.content_hash, updated_at: newerJob.updated_at });

  // Attempt migration with older Supabase doc (Dec 20)
  const olderJob = makeJob({
    salary_text: '₹40,000/month',
    updated_at: '2026-12-20T10:00:00.000Z',
  });
  const res = await upsertJobsIncremental([olderJob], adapter, { skipIfNewer: true });
  assert.equal(res.inserted, 0);
  assert.equal(res.updated, 0);
  assert.equal(res.skippedUnchanged, 1);
  assert.equal(writes.length, 0);
});

test('Firebase-primary ingestion works independently when Supabase is unavailable', async () => {
  const prevProvider = process.env.JOB_INGESTION_PROVIDER;
  process.env.JOB_INGESTION_PROVIDER = 'firebase';
  assert.equal(getIngestionProviderMode(), 'firebase');

  const writtenDocs = new Map<string, Record<string, unknown>>();
  const adapter: CatalogWriteAdapter = {
    async batchGetHashes() {
      return new Map();
    },
    async commit(ops) {
      for (const op of ops) writtenDocs.set(`${op.collection}/${op.id}`, op.data ?? {});
      return ops.length;
    },
  };

  const sample: NormalizedJob = {
    sourceId: 'ashby',
    externalId: 'supabase:abc-123',
    companyName: 'Supabase',
    title: 'Backend Engineer',
    location: 'Remote',
    country: null,
    remote: true,
    employmentType: 'Full-time',
    experienceLevel: null,
    salaryText: '$160,000',
    descriptionText: 'Build postgres & realtime tools.',
    applyUrl: 'https://jobs.ashbyhq.com/supabase/12345678-1234-1234-1234-1234567890ab',
    skills: ['TypeScript', 'PostgreSQL'],
    postedAt: '2026-12-29T00:00:00.000Z',
    expiresAt: null,
    lastSeenAt: '2026-12-29T01:00:00.000Z',
    fingerprint: 'fp-supabase-eng-1',
    canonicalKey: 'ck-supabase-eng-1',
    sources: [{ sourceId: 'ashby', externalId: 'supabase:abc-123', applyUrl: 'https://jobs.ashbyhq.com/supabase/12345678-1234-1234-1234-1234567890ab' }],
  };

  // Persist with ZERO Supabase client calls
  const result = await persistJobsToFirestorePrimary([sample], { adapter });
  assert.equal(result.companies.inserted, 1);
  assert.equal(result.jobs.inserted, 1);
  assert.equal(writtenDocs.size, 2);

  if (prevProvider === undefined) delete process.env.JOB_INGESTION_PROVIDER;
  else process.env.JOB_INGESTION_PROVIDER = prevProvider;
});

test('Aggregator board denylist excludes Jobgether and known job boards', () => {
  assert.equal(isAggregatorBoardSlug('jobgether', 'Jobgether'), true);
  assert.equal(isAggregatorBoardSlug('remoteok', 'RemoteOK'), true);
  assert.equal(isAggregatorBoardSlug('hiredoor', 'HireDoor'), true);
  assert.equal(isAggregatorBoardSlug('linear', 'Linear'), false);
  assert.equal(isAggregatorBoardSlug('coder', 'Coder'), false);
});

test('extractEmbeddedAtsLinks discovers embedded ATS boards and ignores generic/aggregator slugs', () => {
  const html = `
    <a href="https://jobs.ashbyhq.com/acme-ai">Careers</a>
    <a href="https://boards.greenhouse.io/embed/job_board">Embed</a>
    <a href="https://jobs.lever.co/jobgether">Agg</a>
    <iframe src="https://apply.workable.com/globex"></iframe>
    <a href="https://ats.rippling.com/initech/jobs">Rippling</a>
    <a href="https://acme-labs.pinpointhq.com">Pinpoint</a>
    <a href="https://genpact.wd108.myworkdayjobs.com/External_Careers">Workday</a>
    <a href="https://acme.darwinbox.in/ms/candidate/careers">Darwinbox</a>
    <a href="https://arrise.zohorecruit.in/jobs/Careers">Zoho</a>
    <a href="https://careers-acme.icims.com/jobs">iCIMS</a>
    <a href="https://acme.eightfold.ai/careers">Eightfold</a>
  `;
  const found = extractEmbeddedAtsLinks(html);
  assert.deepEqual(
    found.map((f) => `${f.type}:${f.slug}`).sort(),
    [
      'ashby:acme-ai',
      'darwinbox:acme',
      'eightfold:acme',
      'icims:careers-acme',
      'pinpoint:acme-labs',
      'rippling:initech',
      'workable:globex',
      'workday:genpact.wd108.myworkdayjobs.com',
      'zohorecruit:arrise',
    ],
  );
});

test('isValidDynamicAtsJobUrl strictly validates dynamic Firestore ATS board URLs', () => {
  assert.equal(isValidDynamicAtsJobUrl('greenhouse', 'acme', 'https://job-boards.greenhouse.io/acme/jobs/1234567'), true);
  assert.equal(isValidDynamicAtsJobUrl('greenhouse', 'acme', 'https://evil.example.com/acme/jobs/1234567'), false);
  assert.equal(isValidDynamicAtsJobUrl('greenhouse', 'other', 'https://job-boards.greenhouse.io/acme/jobs/1234567'), false);
  assert.equal(isValidDynamicAtsJobUrl('lever', 'acme', 'https://jobs.lever.co/acme/12345678-1234-1234-1234-1234567890ab'), true);
  assert.equal(isValidDynamicAtsJobUrl('ashby', 'acme', 'https://jobs.ashbyhq.com/acme/12345678-1234-1234-1234-1234567890ab'), true);
  assert.equal(isValidDynamicAtsJobUrl('workable', 'acme', 'https://apply.workable.com/j/ABCDE12345'), true);
  assert.equal(isValidDynamicAtsJobUrl('smartrecruiters', 'acme', 'https://jobs.smartrecruiters.com/acme/743999999123456'), true);
  assert.equal(isValidDynamicAtsJobUrl('greenhouse', 'acme', 'http://job-boards.greenhouse.io/acme/jobs/1234567'), false);
});

test('syncDiscoveredBoardsToFirestore persists authentic company profile metadata and skips aggregators', async () => {
  const written = new Map<string, Record<string, unknown>>();
  const adapter: CatalogWriteAdapter = {
    async batchGetHashes() {
      return new Map();
    },
    async commit(ops) {
      for (const op of ops) written.set(`${op.collection}/${op.id}`, op.data ?? {});
      return ops.length;
    },
  };

  const res = await syncDiscoveredBoardsToFirestore(
    [
      {
        type: 'ashby',
        slug: 'acme-robotics',
        name: 'Acme Robotics',
        evidence: 'https://api.ashbyhq.com/posting-api/job-board/acme-robotics',
        boardUrl: 'https://jobs.ashbyhq.com/acme-robotics',
        activeVacancies: 5,
        companyWebsiteUrl: 'https://acmerobotics.example',
        companyCareersUrl: 'https://acmerobotics.example/careers',
        companyLogoUrl: 'https://acmerobotics.example/logo.png',
        companyDescription: 'Autonomous warehouse robotics.',
        companyHeadquarters: 'Bengaluru, India',
        companyIndustry: 'Robotics',
        companyLinkedinUrl: 'https://www.linkedin.com/company/acme-robotics',
      },
      {
        type: 'lever',
        slug: 'jobgether',
        name: 'Jobgether',
        evidence: 'https://api.lever.co/v0/postings/jobgether?mode=json',
      },
    ],
    adapter,
  );

  assert.equal(res.boardsInserted, 1);
  assert.equal(res.companiesInserted, 1);
  const compEntry = Array.from(written.entries()).find(([k]) => k.startsWith('companies/'))?.[1];
  assert.ok(compEntry);
  assert.equal(compEntry.description, 'Autonomous warehouse robotics.');
  assert.equal(compEntry.headquarters, 'Bengaluru, India');
  assert.equal(compEntry.industry, 'Robotics');
  assert.equal(compEntry.linkedin_url, 'https://www.linkedin.com/company/acme-robotics');
  assert.equal(compEntry.careers_url, 'https://acmerobotics.example/careers');
});

test('scanOnceFirestoreOnly completes full scan, dedup, and persistence with Supabase unavailable', async () => {
  const prevSbKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;

  const store = new Map<string, Record<string, unknown>>();
  const adapter: CatalogWriteAdapter = {
    async batchGetHashes(_col, ids) {
      const m = new Map<string, string>();
      for (const id of ids) {
        const d = store.get(`${_col}/${id}`);
        if (d && typeof d.content_hash === 'string') m.set(id, d.content_hash);
      }
      return m;
    },
    async commit(ops) {
      for (const op of ops) store.set(`${op.collection}/${op.id}`, op.data ?? {});
      return ops.length;
    },
  };

  try {
    const summary = await scanOnceFirestoreOnly('lever', {
      sourceConfig: {},
      skipMetadataWrites: true,
      adapter,
      fetchRows: async () => ({
        scanComplete: true,
        errors: [],
        jobs: [
          {
            sourceId: 'lever',
            externalId: 'acme-1',
            companyName: 'Acme Corp',
            title: 'Software Engineer Intern',
            location: 'Bengaluru, India',
            applyUrl: 'https://jobs.lever.co/acme/12345678-1234-1234-1234-1234567890ab',
            descriptionText: 'Build APIs and distributed services.',
          },
          {
            // Duplicate of acme-1
            sourceId: 'lever',
            externalId: 'acme-1',
            companyName: 'Acme Corp',
            title: 'Software Engineer Intern',
            location: 'Bengaluru, India',
            applyUrl: 'https://jobs.lever.co/acme/12345678-1234-1234-1234-1234567890ab',
            descriptionText: 'Build APIs and distributed services.',
          },
          {
            // Invalid row (bare URL / missing title)
            sourceId: 'lever',
            companyName: 'Bad Co',
            title: '',
            applyUrl: 'https://example.com',
          },
        ],
      }),
    });

    assert.equal(summary.status, 'completed');
    assert.equal(summary.jobsFetched, 3);
    assert.equal(summary.jobsInserted, 1);
    assert.equal(summary.errorCount, 0);
    assert.equal(Array.from(store.keys()).filter((k) => k.startsWith('jobs/')).length, 1);
    assert.equal(Array.from(store.keys()).filter((k) => k.startsWith('companies/')).length, 1);
  } finally {
    if (prevSbKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevSbKey;
  }
});

test('Shared quota ledger coordinates subsystem budgets across restarts and resets on Pacific day change', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const path = await import('node:path');
  const dir = mkdtempSync(path.join(tmpdir(), 'mv-quota-'));
  const ledgerPath = path.join(dir, 'ledger.json');
  const prevMigrationActive = process.env.FIRESTORE_MIGRATION_ACTIVE;
  try {
    const guard = new FirestoreQuotaGuard({ readLimit: 1000, writeLimit: 100, deleteLimit: 100 });
    const day1 = new Date('2026-12-28T20:00:00.000Z');
    const day2 = new Date('2026-12-29T09:00:00.000Z'); // Next Pacific day (PST reset at 08:00 UTC)

    // When migration is paused (default), unused migration share is redistributed: ingestion = 40%, migration = 0%
    delete process.env.FIRESTORE_MIGRATION_ACTIVE;
    assert.equal(getSubsystemRemainingWrites('migration', guard, ledgerPath, day1), 0);
    assert.equal(getSubsystemRemainingWrites('ingestion', guard, ledgerPath, day1), 40);

    // When migration is active, migration share (45%) = 45 writes, ingestion share (20%) = 20 writes
    process.env.FIRESTORE_MIGRATION_ACTIVE = 'true';
    assert.equal(getSubsystemRemainingWrites('migration', guard, ledgerPath, day1), 45);
    assert.equal(getSubsystemRemainingWrites('ingestion', guard, ledgerPath, day1), 20);

    recordSubsystemQuotaUsage('migration', { writes: 40, reads: 10 }, ledgerPath, day1);
    assert.equal(getSubsystemRemainingWrites('migration', guard, ledgerPath, day1), 5);
    // Ingestion still has its own full 20-write share preserved
    assert.equal(getSubsystemRemainingWrites('ingestion', guard, ledgerPath, day1), 20);

    // Reload from disk simulates separate process / restart
    const reloaded = loadSharedQuotaLedger(ledgerPath, day1);
    assert.equal(reloaded.writes, 40);
    assert.equal(reloaded.reads, 10);

    // Pacific day rollover resets shared ledger cleanly
    assert.equal(getSubsystemRemainingWrites('migration', guard, ledgerPath, day2), 45);
  } finally {
    if (prevMigrationActive === undefined) delete process.env.FIRESTORE_MIGRATION_ACTIVE;
    else process.env.FIRESTORE_MIGRATION_ACTIVE = prevMigrationActive;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('mapNormalizedJobsToFirestore upgrades embedded direct URLs and disables Apply Now on unresolved aggregators', () => {
  const base: Omit<NormalizedJob, 'applyUrl' | 'descriptionText' | 'fingerprint' | 'canonicalKey' | 'sourceId'> = {
    externalId: 'ext-1',
    companyName: 'Acme Corp',
    title: 'Software Engineer',
    location: 'Remote',
    country: null,
    remote: true,
    employmentType: 'Full-time',
    experienceLevel: null,
    salaryText: null,
    skills: ['TypeScript'],
    postedAt: '2026-12-29T00:00:00.000Z',
    expiresAt: null,
    lastSeenAt: '2026-12-29T01:00:00.000Z',
    sources: [],
  };

  const mapped = mapNormalizedJobsToFirestore([
    {
      ...base,
      sourceId: 'devsunite',
      applyUrl: 'https://devsunite.com/jobs/acme-swe',
      descriptionText: 'Apply directly at https://jobs.ashbyhq.com/acme/12345678-1234-1234-1234-1234567890ab&quot;&gt;here&lt;/a&gt;',
      fingerprint: 'fp-upgrade-1',
      canonicalKey: 'ck-upgrade-1',
    },
    {
      ...base,
      sourceId: 'himalayas',
      applyUrl: 'https://himalayas.app/companies/acme/jobs/swe-unresolved',
      descriptionText: 'No external link provided.',
      fingerprint: 'fp-unresolved-1',
      canonicalKey: 'ck-unresolved-1',
    },
  ]);

  const upgraded = mapped.jobs.find((j) => j.fingerprint === 'fp-upgrade-1')!;
  assert.equal(upgraded.apply_url_kind, 'direct');
  assert.equal(upgraded.apply_url, 'https://jobs.ashbyhq.com/acme/12345678-1234-1234-1234-1234567890ab/application');
  assert.equal(upgraded.job_details_url, 'https://devsunite.com/jobs/acme-swe');

  const unresolved = mapped.jobs.find((j) => j.fingerprint === 'fp-unresolved-1')!;
  assert.equal(unresolved.apply_url_kind, 'unavailable');
  assert.equal(unresolved.status, 'draft');
  assert.equal(unresolved.job_details_url, 'https://himalayas.app/companies/acme/jobs/swe-unresolved');
});

test('enrichJobsWithFreeUrlDiscovery matches ATS pool, discovers JSON-LD, and allows exact LinkedIn fallback', async () => {
  const base: Omit<NormalizedJob, 'applyUrl' | 'descriptionText' | 'fingerprint' | 'canonicalKey' | 'sourceId' | 'companyCareersUrl'> = {
    externalId: 'ext-2',
    companyName: 'Acme Corp',
    title: 'Backend Engineer',
    location: 'Bengaluru, India',
    country: null,
    remote: false,
    employmentType: 'Full-time',
    experienceLevel: null,
    salaryText: null,
    skills: ['Node.js'],
    postedAt: '2026-12-29T00:00:00.000Z',
    expiresAt: null,
    lastSeenAt: '2026-12-29T01:00:00.000Z',
    sources: [],
  };

  const enriched = await enrichJobsWithFreeUrlDiscovery(
    [
      {
        ...base,
        sourceId: 'devsunite',
        title: 'Backend Engineer',
        applyUrl: 'https://devsunite.com/jobs/acme-be',
        descriptionText: 'No link',
        fingerprint: 'fp-pool-1',
        canonicalKey: 'ck-pool-1',
      },
      {
        ...base,
        sourceId: 'himalayas',
        companyName: 'Globex',
        title: 'Data Engineer',
        applyUrl: 'https://himalayas.app/companies/globex/jobs/de',
        companyCareersUrl: 'https://globex.example/careers',
        descriptionText: 'No link',
        fingerprint: 'fp-jsonld-1',
        canonicalKey: 'ck-jsonld-1',
      },
      {
        ...base,
        sourceId: 'remotive',
        companyName: 'Initech',
        title: 'QA Engineer',
        applyUrl: 'https://remotive.com/remote-jobs/qa-1',
        descriptionText: 'View on https://www.linkedin.com/jobs/view/3999111222',
        fingerprint: 'fp-li-1',
        canonicalKey: 'ck-li-1',
      },
    ],
    [
      {
        companyName: 'Acme Corp',
        title: 'Backend Engineer',
        location: 'Bengaluru, India',
        applyUrl: 'https://jobs.lever.co/acme/12345678-1234-1234-1234-1234567890ab',
        sourceId: 'lever',
      },
    ],
    {
      fetchJsonLd: async () => [
        {
          title: 'Data Engineer',
          url: 'https://jobs.ashbyhq.com/globex/12345678-1234-1234-1234-1234567890ab',
        },
      ],
    },
  );

  const mapped = mapNormalizedJobsToFirestore(enriched);
  assert.equal(mapped.jobs.find((j) => j.fingerprint === 'fp-pool-1')!.apply_url_kind, 'direct');
  assert.equal(
    mapped.jobs.find((j) => j.fingerprint === 'fp-pool-1')!.apply_url,
    'https://jobs.lever.co/acme/12345678-1234-1234-1234-1234567890ab/apply',
  );
  assert.equal(
    mapped.jobs.find((j) => j.fingerprint === 'fp-jsonld-1')!.apply_url,
    'https://jobs.ashbyhq.com/globex/12345678-1234-1234-1234-1234567890ab/application',
  );
  assert.equal(
    mapped.jobs.find((j) => j.fingerprint === 'fp-li-1')!.apply_url,
    'https://www.linkedin.com/jobs/view/3999111222',
  );
});

test('Firestore migration preserves persisted direct recruitment contact channels', () => {
  for (const apply_url of ['mailto:careers@acme.com', 'tel:+919876543210']) {
    const value = makeJob({ apply_url, apply_url_kind: 'direct', job_details_url: 'https://devsunite.com/jobs/example', sources: [] });
    assert.equal(value.apply_url, apply_url);
    assert.equal(value.apply_url_kind, 'direct');
    assert.equal(value.status, 'published');
  }
});
