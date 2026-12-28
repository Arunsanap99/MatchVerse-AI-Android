import {
  firestoreQuota,
  isFirestoreConfigured,
} from '../../lib/firestore.js';
import type { NormalizedJob } from '../ingestion/types.js';
import { resolveJobCompanyLogoFallback } from '../ingestion/companyLogos.js';
import {
  isAggregatorListingHost,
  normalizeJobApplicationUrls,
  sanitizeHttpUrl,
} from '../ingestion/directApply.js';
import { sharedDiscoveryQueue } from '../ingestion/discoveryQueue.js';
import {
  extractExactLinkedInJob,
  resolveUniversalDestination,
} from '../ingestion/universalResolver.js';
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

    const norm = normalizeJobApplicationUrls({
      applyUrl: job.applyUrl,
      jobDetailsUrl: job.jobDetailsUrl ?? null,
      companyWebsiteUrl: job.companyWebsiteUrl ?? null,
      companyCareersUrl: job.companyCareersUrl ?? null,
      sourceId: job.sourceId,
    });

    // Free direct URL discovery prior to Firestore persistence (official/ATS > exact LinkedIn > unavailable)
    let resolvedApplyUrl = norm.applyUrl;
    let resolvedKind: 'direct' | 'listing' | 'unavailable' = norm.applyUrlKind;
    let resolvedDetailsUrl = norm.jobDetailsUrl ?? job.jobDetailsUrl ?? null;

    const isAggHost = (() => {
      try {
        return isAggregatorListingHost(new URL(resolvedApplyUrl).hostname);
      } catch {
        return true;
      }
    })();

    if (resolvedKind !== 'direct' || isAggHost) {
      let foundDirect: string | null = null;
      let foundLinkedin: string | null = null;
      if (job.descriptionText) {
        const urls = job.descriptionText.match(/https?:\/\/[^\s"'<>)\]]+/gi) ?? [];
        for (const raw of urls) {
          const clean = sanitizeHttpUrl(raw.replace(/[.,;]+$/, ''));
          if (!clean) continue;
          const li = extractExactLinkedInJob(clean);
          if (li && !foundLinkedin) {
            foundLinkedin = li.canonicalUrl;
            continue;
          }
          try {
            if (isAggregatorListingHost(new URL(clean).hostname)) continue;
          } catch {
            continue;
          }
          const dest = resolveUniversalDestination({ atsUrl: clean, sourceId: job.sourceId });
          if (dest.selectedUrl && (dest.destinationType === 'official_direct_apply' || dest.destinationType === 'official_ats_apply')) {
            foundDirect = dest.selectedUrl;
            break;
          }
        }
      }

      if (foundDirect) {
        resolvedDetailsUrl = resolvedDetailsUrl ?? job.applyUrl;
        resolvedApplyUrl = foundDirect;
        resolvedKind = 'direct';
      } else {
        const fallbackDest = resolveUniversalDestination({
          linkedinUrl: foundLinkedin,
          originalSourceUrl: job.applyUrl,
          sourceId: job.sourceId,
        });
        resolvedDetailsUrl = resolvedDetailsUrl ?? job.applyUrl;
        if (fallbackDest.destinationType === 'linkedin_exact_job' && fallbackDest.selectedUrl) {
          resolvedApplyUrl = fallbackDest.selectedUrl;
          resolvedKind = 'unavailable'; // Keep Apply Now disabled until official direct URL exists
        } else {
          resolvedKind = 'unavailable';
        }
        sharedDiscoveryQueue.enqueue(`direct_url:${job.fingerprint}`, 'application_url', { companyName: job.companyName });
      }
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
      apply_url: resolvedApplyUrl,
      apply_url_kind: resolvedKind,
      job_details_url: resolvedDetailsUrl,
      company_website_url: norm.companyWebsiteUrl ?? job.companyWebsiteUrl ?? null,
      company_careers_url: norm.companyCareersUrl ?? job.companyCareersUrl ?? null,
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
