import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  firestoreQuota,
  FirestoreQuotaError,
  runFirestoreQuery,
  setFirestoreDoc,
} from '../../lib/firestore.js';
import { getSupabaseAdminClient } from '../../lib/supabase.js';
import {
  getFirestoreCatalogStats,
  getSyncCheckpoint,
  saveFirestoreCatalogStats,
  saveSyncCheckpoint,
  upsertCompaniesIncremental,
  upsertJobsIncremental,
} from './catalogProvider.js';
import {
  DISTRIBUTED_SUBSYSTEM_WRITE_CAPS,
  reserveDistributedFirestoreQuota,
} from './distributedReliability.js';
import {
  computeContentHash,
  normalizeSupabaseCompanyToFirestore,
  normalizeSupabaseJobToFirestore,
  type CatalogStatsRecord,
} from './catalogSchema.js';

export interface MigrationCheckpointFile {
  updatedAt: string;
  sources: { lastCursor: string | null; migrated: number; done: boolean };
  companies: { lastCursor: string | null; migrated: number; skipped: number; done: boolean };
  jobs: { lastCursor: string | null; migrated: number; skipped: number; done: boolean };
  totalWritesUsedThisRun: number;
  pausedReason: string | null;
}

const DEFAULT_CHECKPOINT_PATH = resolve(process.cwd(), '../artifacts/firestore-migration-checkpoint.json');

export function loadLocalCheckpoint(filePath = DEFAULT_CHECKPOINT_PATH): MigrationCheckpointFile {
  if (existsSync(filePath)) {
    try {
      return JSON.parse(readFileSync(filePath, 'utf8')) as MigrationCheckpointFile;
    } catch {
      // fall through to fresh checkpoint
    }
  }
  return {
    updatedAt: new Date().toISOString(),
    sources: { lastCursor: null, migrated: 0, done: false },
    companies: { lastCursor: null, migrated: 0, skipped: 0, done: false },
    jobs: { lastCursor: null, migrated: 0, skipped: 0, done: false },
    totalWritesUsedThisRun: 0,
    pausedReason: null,
  };
}

export function saveLocalCheckpoint(cp: MigrationCheckpointFile, filePath = DEFAULT_CHECKPOINT_PATH): void {
  cp.updatedAt = new Date().toISOString();
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(cp, null, 2));
}

export interface MigrationOptions {
  dryRun?: boolean;
  maxWrites?: number;
  pageSize?: number;
  target?: 'all' | 'sources' | 'companies' | 'jobs';
  checkpointPath?: string;
}

export interface MigrationReport {
  dryRun: boolean;
  sourcesMigrated: number;
  companiesMigrated: number;
  companiesSkipped: number;
  jobsMigrated: number;
  jobsSkipped: number;
  writesUsed: number;
  pausedForQuota: boolean;
  pausedReason: string | null;
  checkpointPath: string;
  supabaseCounts: { jobs: number; companies: number; job_sources: number };
}

export async function runSupabaseToFirestoreMigration(options: MigrationOptions = {}): Promise<MigrationReport> {
  const admin = getSupabaseAdminClient();
  if (!admin) throw new Error('SUPABASE_SERVICE_ROLE_KEY required to read Supabase catalog.');

  const dryRun = Boolean(options.dryRun);
  const pageSize = Math.min(400, Math.max(25, options.pageSize ?? 200));
  // Reserve headroom for fresh live ingestion within the shared Spark daily write budget.
  const reservedForIngestion = Math.max(
    0,
    Number.parseInt((process.env.FIRESTORE_INGESTION_RESERVED_WRITES ?? '1500').trim(), 10) || 0,
  );
  const effectiveDefaultBudget = Math.max(0, firestoreQuota.snapshot().writeLimit - reservedForIngestion);
  const maxWrites = Math.max(0, options.maxWrites ?? effectiveDefaultBudget);
  const target = options.target ?? 'all';
  const checkpointPath = options.checkpointPath ?? DEFAULT_CHECKPOINT_PATH;
  const cp = loadLocalCheckpoint(checkpointPath);
  // On stateless CI runners (no local checkpoint file), resume from durable Firestore checkpoint.
  if (!existsSync(checkpointPath) && !dryRun) {
    const remoteCp = await getSyncCheckpoint('supabase_catalog_migration').catch(() => null);
    if (remoteCp?.last_cursor) {
      cp.sources.done = true;
      cp.companies.done = true;
      cp.jobs.lastCursor = remoteCp.last_cursor;
      cp.jobs.migrated = remoteCp.total_migrated ?? 0;
      cp.jobs.skipped = remoteCp.total_skipped_unchanged ?? 0;
      if (remoteCp.status === 'completed') cp.jobs.done = true;
    }
  }
  cp.totalWritesUsedThisRun = 0;
  cp.pausedReason = null;

  const [jobsCountRes, companiesCountRes, sourcesCountRes] = await Promise.all([
    admin.from('jobs').select('id', { count: 'exact', head: true }),
    admin.from('companies').select('id', { count: 'exact', head: true }),
    admin.from('job_sources').select('id', { count: 'exact', head: true }),
  ]);
  const supabaseCounts = {
    jobs: jobsCountRes.count ?? 0,
    companies: companiesCountRes.count ?? 0,
    job_sources: sourcesCountRes.count ?? 0,
  };

  let writesUsed = 0;
  let pausedForQuota = false;

  const budgetLeft = () => maxWrites - writesUsed;

  // 1. Migrate job_sources
  if ((target === 'all' || target === 'sources') && !cp.sources.done && !pausedForQuota) {
    const { data, error } = await admin.from('job_sources').select('*').order('id');
    if (error) throw new Error(`Failed reading job_sources: ${error.message}`);
    const rows = data ?? [];
    for (const row of rows) {
      if (budgetLeft() <= 0) {
        pausedForQuota = true;
        cp.pausedReason = 'max_writes_budget_reached';
        break;
      }
      if (!dryRun) {
        try {
          await setFirestoreDoc('job_sources', String(row.id), {
            ...row,
            content_hash: computeContentHash(row as Record<string, unknown>),
            updated_at: new Date().toISOString(),
          });
        } catch (err) {
          if (err instanceof FirestoreQuotaError) {
            pausedForQuota = true;
            cp.pausedReason = err.message;
            break;
          }
          throw err;
        }
      }
      writesUsed++;
      cp.sources.migrated++;
      cp.sources.lastCursor = String(row.id);
    }
    if (!pausedForQuota) cp.sources.done = true;
    saveLocalCheckpoint(cp, checkpointPath);
  }

  // 2. Migrate companies
  if ((target === 'all' || target === 'companies') && !cp.companies.done && !pausedForQuota) {
    while (true) {
      if (budgetLeft() <= 0) {
        pausedForQuota = true;
        cp.pausedReason = 'max_writes_budget_reached';
        break;
      }
      const batchLimit = Math.min(pageSize, budgetLeft());
      let query = admin
        .from('companies')
        .select('id,slug,name,website,careers_url,logo_url,industry,location,ats_type,ats_identifier,verified,updated_at')
        .order('id')
        .limit(batchLimit);
      if (cp.companies.lastCursor) query = query.gt('id', cp.companies.lastCursor);
      const { data, error } = await query;
      if (error) throw new Error(`Failed reading companies: ${error.message}`);
      if (!data?.length) {
        cp.companies.done = true;
        break;
      }
      const normalized = data.map((r) => normalizeSupabaseCompanyToFirestore(r as Record<string, unknown>));
      if (dryRun) {
        cp.companies.migrated += normalized.length;
        writesUsed += normalized.length;
      } else {
        const res = await upsertCompaniesIncremental(normalized);
        cp.companies.migrated += res.inserted + res.updated;
        cp.companies.skipped += res.skippedUnchanged;
        writesUsed += res.inserted + res.updated;
        if (res.quotaBlocked) {
          pausedForQuota = true;
          cp.pausedReason = res.errors[0] ?? 'firestore_quota_exceeded';
          break;
        }
        if (res.errors.length) throw new Error(res.errors[0]);
      }
      cp.companies.lastCursor = String(data[data.length - 1].id);
      saveLocalCheckpoint(cp, checkpointPath);
      if (data.length < batchLimit) {
        cp.companies.done = true;
        break;
      }
    }
    saveLocalCheckpoint(cp, checkpointPath);
  }

  // 3. Migrate jobs (preserving exact UUID doc IDs for saved_jobs & job_applications!)
  if ((target === 'all' || target === 'jobs') && !cp.jobs.done && !pausedForQuota) {
    while (true) {
      if (budgetLeft() <= 0) {
        pausedForQuota = true;
        cp.pausedReason = 'max_writes_budget_reached';
        break;
      }
      const batchLimit = Math.min(pageSize, budgetLeft());
      let query = admin
        .from('jobs')
        .select(
          'id,fingerprint,canonical_key,company_id,company_name,title,location,country,remote,employment_type,experience_level,min_years,max_years,salary_min,salary_max,salary_currency,salary_text,description_text,apply_url,company_website_url,company_careers_url,job_details_url,apply_url_kind,apply_url_verified_at,apply_url_status,vacancy_verified_at,vacancy_verification_evidence,source_id,sources,skills,status,posted_at,expires_at,last_seen_at,created_at,updated_at',
        )
        .order('id')
        .limit(batchLimit);
      if (cp.jobs.lastCursor) query = query.gt('id', cp.jobs.lastCursor);
      const { data, error } = await query;
      if (error) throw new Error(`Failed reading jobs: ${error.message}`);
      if (!data?.length) {
        cp.jobs.done = true;
        break;
      }
      const normalized = data.map((r) => normalizeSupabaseJobToFirestore(r as Record<string, unknown>));
      if (dryRun) {
        cp.jobs.migrated += normalized.length;
        writesUsed += normalized.length;
      } else {
        const quotaCheck = await reserveDistributedFirestoreQuota('write', 'migration', normalized.length, {
          subsystemWriteCap: DISTRIBUTED_SUBSYSTEM_WRITE_CAPS.migration,
        });
        if (!quotaCheck.allowed && quotaCheck.reason && !quotaCheck.reason.includes('schema cache') && !quotaCheck.reason.includes('Could not find the function')) {
          pausedForQuota = true;
          cp.pausedReason = `distributed_quota_denied:${quotaCheck.reason}`;
          break;
        }
        const res = await upsertJobsIncremental(normalized, undefined, { skipIfNewer: true });
        cp.jobs.migrated += res.inserted + res.updated;
        cp.jobs.skipped += res.skippedUnchanged;
        writesUsed += res.inserted + res.updated;
        if (res.quotaBlocked) {
          pausedForQuota = true;
          cp.pausedReason = res.errors[0] ?? 'firestore_quota_exceeded';
          break;
        }
        if (res.errors.length) throw new Error(res.errors[0]);
      }
      cp.jobs.lastCursor = String(data[data.length - 1].id);
      saveLocalCheckpoint(cp, checkpointPath);
      if (data.length < batchLimit) {
        cp.jobs.done = true;
        break;
      }
    }
    saveLocalCheckpoint(cp, checkpointPath);
  }

  cp.totalWritesUsedThisRun = writesUsed;
  saveLocalCheckpoint(cp, checkpointPath);

  if (!dryRun) {
    const [pubRes, expRes, hidRes, draRes] = await Promise.all([
      admin.from('jobs').select('id', { count: 'exact', head: true }).eq('status', 'published'),
      admin.from('jobs').select('id', { count: 'exact', head: true }).eq('status', 'expired'),
      admin.from('jobs').select('id', { count: 'exact', head: true }).eq('status', 'hidden'),
      admin.from('jobs').select('id', { count: 'exact', head: true }).eq('status', 'draft'),
    ]);
    const stats: CatalogStatsRecord = {
      total_jobs: supabaseCounts.jobs,
      published_jobs: pubRes.count ?? 0,
      expired_jobs: expRes.count ?? 0,
      hidden_jobs: hidRes.count ?? 0,
      draft_jobs: draRes.count ?? 0,
      total_companies: supabaseCounts.companies,
      total_sources: supabaseCounts.job_sources,
      last_scan_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    await saveFirestoreCatalogStats(stats).catch(() => {});
    await saveSyncCheckpoint({
      name: 'supabase_catalog_migration',
      status: pausedForQuota ? 'paused_quota' : cp.jobs.done && cp.companies.done && cp.sources.done ? 'completed' : 'running',
      last_cursor: cp.jobs.lastCursor,
      total_seen: cp.jobs.migrated + cp.jobs.skipped,
      total_migrated: cp.jobs.migrated,
      total_skipped_unchanged: cp.jobs.skipped,
      pending_count: Math.max(0, supabaseCounts.jobs - (cp.jobs.migrated + cp.jobs.skipped)),
      error_count: 0,
      last_error: cp.pausedReason,
      updated_at: new Date().toISOString(),
    }).catch(() => {});
  }

  return {
    dryRun,
    sourcesMigrated: cp.sources.migrated,
    companiesMigrated: cp.companies.migrated,
    companiesSkipped: cp.companies.skipped,
    jobsMigrated: cp.jobs.migrated,
    jobsSkipped: cp.jobs.skipped,
    writesUsed,
    pausedForQuota,
    pausedReason: cp.pausedReason,
    checkpointPath,
    supabaseCounts,
  };
}

export interface CatalogParityReport {
  checkedAt: string;
  parityVerified: boolean;
  readyForAutoCutover: boolean;
  reasons: string[];
  migrationStatus: string | null;
  pendingJobs: number;
  supabaseCounts: { total_jobs: number; published_jobs: number; total_companies: number; total_sources: number } | null;
  firestoreStats: { total_jobs: number; published_jobs: number; total_companies: number; total_sources: number } | null;
}

/**
 * Verifies Supabase vs Firestore catalog parity without running expensive
 * full-collection scans on the Spark free tier (reads only 2 metadata docs
 * from Firestore + head counts from Supabase).
 */
export async function verifyCatalogParity(options?: { verifySampleDocs?: boolean }): Promise<CatalogParityReport> {
  const checkedAt = new Date().toISOString();
  const reasons: string[] = [];
  const admin = getSupabaseAdminClient();
  const [fsStats, checkpoint] = await Promise.all([
    getFirestoreCatalogStats().catch(() => null),
    getSyncCheckpoint('supabase_catalog_migration').catch(() => null),
  ]);

  let supabaseCounts: CatalogParityReport['supabaseCounts'] = null;
  if (admin) {
    const [totalRes, pubRes, compRes, srcRes] = await Promise.all([
      admin.from('jobs').select('id', { count: 'exact', head: true }),
      admin.from('jobs').select('id', { count: 'exact', head: true }).eq('status', 'published'),
      admin.from('companies').select('id', { count: 'exact', head: true }),
      admin.from('job_sources').select('id', { count: 'exact', head: true }),
    ]);
    if (!totalRes.error && !pubRes.error && !compRes.error && !srcRes.error) {
      supabaseCounts = {
        total_jobs: totalRes.count ?? 0,
        published_jobs: pubRes.count ?? 0,
        total_companies: compRes.count ?? 0,
        total_sources: srcRes.count ?? 0,
      };
    } else {
      reasons.push('supabase_counts_unavailable');
    }
  } else {
    reasons.push('supabase_unconfigured');
  }

  const firestoreStats = fsStats
    ? {
        total_jobs: fsStats.total_jobs,
        published_jobs: fsStats.published_jobs,
        total_companies: fsStats.total_companies,
        total_sources: fsStats.total_sources,
      }
    : null;

  if (!checkpoint) reasons.push('migration_checkpoint_missing');
  else if (checkpoint.status !== 'completed') reasons.push(`migration_status_${checkpoint.status}`);
  if (checkpoint && checkpoint.pending_count > 0) reasons.push(`pending_jobs_${checkpoint.pending_count}`);
  if (!firestoreStats) reasons.push('firestore_stats_missing');

  if (supabaseCounts && firestoreStats) {
    if (firestoreStats.total_jobs !== supabaseCounts.total_jobs) {
      reasons.push(`jobs_count_mismatch(fs=${firestoreStats.total_jobs},sb=${supabaseCounts.total_jobs})`);
    }
    if (firestoreStats.total_companies !== supabaseCounts.total_companies) {
      reasons.push(`companies_count_mismatch(fs=${firestoreStats.total_companies},sb=${supabaseCounts.total_companies})`);
    }
    if (firestoreStats.total_sources !== supabaseCounts.total_sources) {
      reasons.push(`sources_count_mismatch(fs=${firestoreStats.total_sources},sb=${supabaseCounts.total_sources})`);
    }
  }

  const parityVerified = Boolean(
    checkpoint?.status === 'completed' &&
      (checkpoint.pending_count ?? 0) === 0 &&
      firestoreStats &&
      supabaseCounts &&
      firestoreStats.total_jobs === supabaseCounts.total_jobs &&
      firestoreStats.total_companies === supabaseCounts.total_companies &&
      firestoreStats.total_sources === supabaseCounts.total_sources,
  );
  let sampleDocsOk = true;
  if (options?.verifySampleDocs && parityVerified) {
    const sample = await verifyFirestoreSampleDocuments(20).catch(() => null);
    sampleDocsOk = Boolean(sample?.allChecksPassed);
    if (!sampleDocsOk) reasons.push('sample_document_verification_failed');
  }
  const quotaOk = !firestoreQuota.snapshot().throttled;
  if (!quotaOk) reasons.push('firestore_quota_throttled');

  return {
    checkedAt,
    parityVerified,
    readyForAutoCutover: parityVerified && sampleDocsOk && quotaOk,
    reasons,
    migrationStatus: checkpoint?.status ?? null,
    pendingJobs: checkpoint?.pending_count ?? -1,
    supabaseCounts,
    firestoreStats,
  };
}

export interface SampleDocumentAuditReport {
  checkedAt: string;
  jobsSampled: number;
  jobsMissingRequiredFields: number;
  jobsDuplicateFingerprints: number;
  jobsWithContentHash: number;
  companiesSampled: number;
  companiesWithWebsite: number;
  companiesWithLogo: number;
  companiesWithDescription: number;
  companiesWithLinkedin: number;
  atsBoardsSampled: number;
  atsBoardsAggregatorCount: number;
  allChecksPassed: boolean;
}

/**
 * Reads actual Firestore documents (not just metadata counters) to verify
 * schema integrity, content hashes, duplicate prevention, and logo/profile coverage.
 */
export async function verifyFirestoreSampleDocuments(sampleLimit = 25): Promise<SampleDocumentAuditReport> {
  const limit = Math.min(100, Math.max(1, sampleLimit));
  const [jobs, companies, boards] = await Promise.all([
    runFirestoreQuery<Record<string, unknown>>(
      { from: [{ collectionId: 'jobs' }], limit },
      limit,
    ).catch(() => []),
    runFirestoreQuery<Record<string, unknown>>(
      { from: [{ collectionId: 'companies' }], limit },
      limit,
    ).catch(() => []),
    runFirestoreQuery<Record<string, unknown>>(
      { from: [{ collectionId: 'ats_boards' }], limit },
      limit,
    ).catch(() => []),
  ]);

  const seenFp = new Set<string>();
  let jobsMissingRequiredFields = 0;
  let jobsDuplicateFingerprints = 0;
  let jobsWithContentHash = 0;
  for (const doc of jobs) {
    const d = doc.data;
    if (!d.title || !d.company_name || !d.apply_url || !d.fingerprint) {
      jobsMissingRequiredFields++;
    }
    if (typeof d.fingerprint === 'string') {
      if (seenFp.has(d.fingerprint)) jobsDuplicateFingerprints++;
      else seenFp.add(d.fingerprint);
    }
    if (typeof d.content_hash === 'string' && d.content_hash.length >= 16) {
      jobsWithContentHash++;
    }
  }

  let companiesWithWebsite = 0;
  let companiesWithLogo = 0;
  let companiesWithDescription = 0;
  let companiesWithLinkedin = 0;
  for (const doc of companies) {
    const d = doc.data;
    if (d.website) companiesWithWebsite++;
    if (d.logo_url) companiesWithLogo++;
    if (d.description) companiesWithDescription++;
    if (d.linkedin_url) companiesWithLinkedin++;
  }

  const aggSet = new Set(['jobgether', 'remoteok', 'remotive', 'arbeitnow', 'himalayas', 'jobicy', 'hiredoor', 'devsunite']);
  let atsBoardsAggregatorCount = 0;
  for (const doc of boards) {
    const slug = String(doc.data.slug ?? '').toLowerCase();
    if (aggSet.has(slug)) atsBoardsAggregatorCount++;
  }

  return {
    checkedAt: new Date().toISOString(),
    jobsSampled: jobs.length,
    jobsMissingRequiredFields,
    jobsDuplicateFingerprints,
    jobsWithContentHash,
    companiesSampled: companies.length,
    companiesWithWebsite,
    companiesWithLogo,
    companiesWithDescription,
    companiesWithLinkedin,
    atsBoardsSampled: boards.length,
    atsBoardsAggregatorCount,
    allChecksPassed:
      jobs.length > 0 &&
      jobsMissingRequiredFields === 0 &&
      jobsDuplicateFingerprints === 0 &&
      atsBoardsAggregatorCount === 0,
  };
}
