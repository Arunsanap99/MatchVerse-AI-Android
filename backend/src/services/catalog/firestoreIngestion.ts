import {
  firestoreQuota,
  isFirestoreConfigured,
} from '../../lib/firestore.js';
import type { NormalizedJob } from '../ingestion/types.js';
import { resolveJobCompanyLogoFallback } from '../ingestion/companyLogos.js';
import {
  recordFirestoreScanRun,
  upsertCompaniesIncremental,
  upsertJobsIncremental,
  type CatalogWriteAdapter,
  type IncrementalSyncResult,
} from './catalogProvider.js';
import {
  computeContentHash,
  deterministicUuidLikeId,
  normalizeSupabaseCompanyToFirestore,
  normalizeSupabaseJobToFirestore,
  type FirestoreCompanyRecord,
  type FirestoreJobRecord,
} from './catalogSchema.js';

export type IngestionProviderMode = 'firebase' | 'supabase' | 'dual';

export function getIngestionProviderMode(): IngestionProviderMode {
  const raw = (process.env.JOB_INGESTION_PROVIDER ?? '').trim().toLowerCase();
  if (raw === 'supabase') return 'supabase';
  if (raw === 'dual') return 'dual';
  if (raw === 'firebase' || raw === 'firestore') return 'firebase';
  // Default: activate Firebase as primary ingestion destination whenever configured
  return isFirestoreConfigured() ? 'firebase' : 'supabase';
}

export function shouldWriteToFirestoreIngestion(): boolean {
  const mode = getIngestionProviderMode();
  return (mode === 'firebase' || mode === 'dual') && isFirestoreConfigured();
}

export function shouldWriteToSupabaseTransition(): boolean {
  const mode = getIngestionProviderMode();
  if (mode === 'supabase' || mode === 'dual') return true;
  // In firebase-primary mode, keep best-effort Supabase transition sync unless explicitly disabled.
  return (process.env.SUPABASE_TRANSITION_SYNC ?? 'true').trim().toLowerCase() !== 'false';
}

function slugifyCompany(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'unknown-company'
  );
}

export interface NormalizedToFirestoreResult {
  companies: FirestoreCompanyRecord[];
  jobs: FirestoreJobRecord[];
}

export function mapNormalizedJobsToFirestore(
  jobs: NormalizedJob[],
  existingIdByFingerprint?: Map<string, string>,
  existingCompanyIdBySlug?: Map<string, string>,
): NormalizedToFirestoreResult {
  const nowIso = new Date().toISOString();
  const companyBySlug = new Map<string, FirestoreCompanyRecord>();
  const fsJobs: FirestoreJobRecord[] = [];

  for (const job of jobs) {
    const slug = slugifyCompany(job.companyName);
    const companyId = existingCompanyIdBySlug?.get(slug) ?? deterministicUuidLikeId(`company:${slug}`);
    const resolvedLogo = resolveJobCompanyLogoFallback(job.companyLogoUrl, job.applyUrl);

    if (!companyBySlug.has(slug)) {
      const comp = normalizeSupabaseCompanyToFirestore({
        id: companyId,
        slug,
        name: job.companyName,
        website: job.companyWebsiteUrl ?? null,
        careers_url: job.companyCareersUrl ?? null,
        logo_url: resolvedLogo ?? null,
        logo_source: resolvedLogo ? 'ingestion_verified' : null,
        location: job.location ?? null,
        verified: Boolean(resolvedLogo || job.companyWebsiteUrl),
        updated_at: nowIso,
      });
      companyBySlug.set(slug, comp);
    } else {
      const prev = companyBySlug.get(slug)!;
      if (!prev.logo_url && resolvedLogo) prev.logo_url = resolvedLogo;
      if (!prev.website && job.companyWebsiteUrl) prev.website = job.companyWebsiteUrl;
      if (!prev.careers_url && job.companyCareersUrl) prev.careers_url = job.companyCareersUrl;
      prev.content_hash = computeContentHash(prev as unknown as Record<string, unknown>);
    }

    const jobId = existingIdByFingerprint?.get(job.fingerprint) ?? deterministicUuidLikeId(`job:${job.fingerprint}`);
    const fsJob = normalizeSupabaseJobToFirestore({
      id: jobId,
      fingerprint: job.fingerprint,
      canonical_key: job.canonicalKey,
      company_id: companyId,
      company_name: job.companyName,
      title: job.title,
      location: job.location,
      country: job.country,
      remote: job.remote,
      employment_type: job.employmentType,
      experience_level: job.experienceLevel,
      salary_text: job.salaryText,
      description_text: job.descriptionText,
      apply_url: job.applyUrl,
      job_details_url: job.jobDetailsUrl ?? null,
      company_website_url: job.companyWebsiteUrl ?? null,
      company_careers_url: job.companyCareersUrl ?? null,
      source_id: job.sourceId,
      sources: job.sources,
      skills: job.skills,
      status: 'published',
      posted_at: job.postedAt,
      expires_at: job.expiresAt,
      last_seen_at: job.lastSeenAt,
      created_at: nowIso,
      updated_at: nowIso,
    });
    fsJobs.push(fsJob);
  }

  return {
    companies: Array.from(companyBySlug.values()),
    jobs: fsJobs,
  };
}

export interface FirestorePrimaryPersistResult {
  companies: IncrementalSyncResult;
  jobs: IncrementalSyncResult;
  quotaSnapshot: ReturnType<typeof firestoreQuota.snapshot>;
}

/**
 * Firebase-primary persistence for newly scraped jobs & discovered companies.
 * Works completely independently of Supabase availability.
 */
export async function persistJobsToFirestorePrimary(
  jobs: NormalizedJob[],
  options?: {
    existingIdByFingerprint?: Map<string, string>;
    existingCompanyIdBySlug?: Map<string, string>;
    adapter?: CatalogWriteAdapter;
  },
): Promise<FirestorePrimaryPersistResult> {
  const mapped = mapNormalizedJobsToFirestore(
    jobs,
    options?.existingIdByFingerprint,
    options?.existingCompanyIdBySlug,
  );
  const companies = await upsertCompaniesIncremental(mapped.companies, options?.adapter);
  const jobsRes = await upsertJobsIncremental(mapped.jobs, options?.adapter);
  return {
    companies,
    jobs: jobsRes,
    quotaSnapshot: firestoreQuota.snapshot(),
  };
}

export async function recordIngestionScanRunToFirestore(run: Record<string, unknown>): Promise<void> {
  if (!shouldWriteToFirestoreIngestion()) return;
  await recordFirestoreScanRun(run).catch(() => {});
}
