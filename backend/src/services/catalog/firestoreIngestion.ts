import {
  firestoreQuota,
  isFirestoreConfigured,
} from '../../lib/firestore.js';
import {
  extractRecruitmentEmails,
  extractRecruitmentPhones,
  resolveApplicationChannel,
} from '../jobDiscovery/companyContactExtractor.js';
import { findMatchingAtsApplyLink, tokenizeTitle, type AlloteMeAtsCompany } from '../jobDiscovery/atsMatcher.js';
import { extractDirectApplyLinkFromHtml } from '../jobDiscovery/directApplyExtractor.js';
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
  isSafePublicFetchUrl,
  resolveUniversalDestination,
} from '../ingestion/universalResolver.js';
import {
  computeTitleSimilarity,
  normalizeCompanyName,
  resolveLeadWithEvidence,
  type VerifiedCatalogJob,
} from '../ingestion/leadResolver.js';
import { boards } from '../ingestion/urlVerifier.js';
import { discoverCompanyIntelligence, needsCompanyIntelligence } from './companyIntelligence.js';
import {
  flushPersistentCatalogCacheToSupabase,
  recordRecentlySavedFirebaseJobs,
} from './persistentCatalogCache.js';
import { fetchAtsBoard, type SupportedAtsType } from '../ingestion/adapters/ats.js';

const boardsByNormName = new Map<string, Array<{ type: SupportedAtsType; slug: string; name: string }>>();
for (const [type, slug, name] of boards) {
  const k = normalizeCompanyName(name);
  if (!k) continue;
  const list = boardsByNormName.get(k) ?? [];
  list.push({ type: type as SupportedAtsType, slug, name });
  boardsByNormName.set(k, list);
}
const liveAtsCache = new Map<string, { jobs: VerifiedCatalogJob[]; expiresAt: number }>();
const LIVE_ATS_CACHE_TTL_MS = 15 * 60_000;

async function fetchLiveCompanyAtsPoolCached(companyName: string): Promise<VerifiedCatalogJob[]> {
  const norm = normalizeCompanyName(companyName);
  if (!norm) return [];
  const cached = liveAtsCache.get(norm);
  if (cached && cached.expiresAt > Date.now()) return cached.jobs;
  const matchedBoards = (boardsByNormName.get(norm) ?? []).slice(0, 2);
  const out: VerifiedCatalogJob[] = [];
  for (const b of matchedBoards) {
    try {
      const liveJobs = await fetchAtsBoard({ atsType: b.type, identifier: b.slug, companyName: b.name });
      for (const j of liveJobs) {
        if (!j.applyUrl) continue;
        try {
          if (isAggregatorListingHost(new URL(j.applyUrl).hostname)) continue;
        } catch {
          continue;
        }
        out.push({
          companyName: j.companyName || b.name,
          title: j.title,
          location: j.location,
          applyUrl: j.applyUrl,
          sourceId: b.type,
          postedAt: j.postedAt,
        });
      }
    } catch {
      // non-fatal transient board error
    }
  }
  liveAtsCache.set(norm, { jobs: out, expiresAt: Date.now() + LIVE_ATS_CACHE_TTL_MS });
  return out;
}

const jsonLdPageCache = new Map<string, { candidates: Array<{ url: string; title: string }>; expiresAt: number }>();
const JSONLD_CACHE_TTL_MS = 15 * 60_000;

async function fetchJsonLdCandidatesCached(careersUrl: string): Promise<Array<{ url: string; title: string }>> {
  const cached = jsonLdPageCache.get(careersUrl);
  if (cached && cached.expiresAt > Date.now()) return cached.candidates;
  if (!isSafePublicFetchUrl(careersUrl)) return [];
  try {
    const res = await fetch(careersUrl, {
      redirect: 'follow',
      headers: {
        Accept: 'text/html',
        'User-Agent': 'MatchVerse-Ingestion/1.0 (+https://matchverse-ai-android.onrender.com)',
      },
      signal: AbortSignal.timeout(3_500),
    });
    if (!res.ok || !(res.headers.get('content-type') || '').toLowerCase().includes('text/html')) return [];
    const html = (await res.text()).slice(0, 150_000);
    const blocks = html.match(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) ?? [];
    const candidates: Array<{ url: string; title: string }> = [];
    const visit = (node: unknown) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
        return;
      }
      const obj = node as Record<string, unknown>;
      if (obj['@graph']) visit(obj['@graph']);
      if (String(obj['@type'] ?? '').toLowerCase() === 'jobposting' && typeof obj.url === 'string' && typeof obj.title === 'string') {
        candidates.push({ url: obj.url, title: obj.title });
      }
    };
    for (const block of blocks) {
      try {
        visit(JSON.parse(block.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '').trim()));
      } catch {
        continue;
      }
    }
    jsonLdPageCache.set(careersUrl, { candidates, expiresAt: Date.now() + JSONLD_CACHE_TTL_MS });
    return candidates;
  } catch {
    return [];
  }
}

/**
 * Runs the full free URL discovery pipeline (ATS pool matching + cached official careers JSON-LD)
 * with bounded concurrency and timeouts before saving newly scraped jobs to Firestore.
 */
export async function enrichJobsWithFreeUrlDiscovery(
  jobs: NormalizedJob[],
  externalVerifiedPool: VerifiedCatalogJob[] = [],
  options?: { concurrency?: number; fetchJsonLd?: (url: string) => Promise<Array<{ url: string; title: string }>> },
): Promise<NormalizedJob[]> {
  const pool: VerifiedCatalogJob[] = [
    ...externalVerifiedPool,
    ...jobs
      .filter((j) => {
        try {
          return !isAggregatorListingHost(new URL(j.applyUrl).hostname);
        } catch {
          return false;
        }
      })
      .map((j) => ({
        companyName: j.companyName,
        title: j.title,
        location: j.location,
        applyUrl: j.applyUrl,
        sourceId: j.sourceId,
        postedAt: j.postedAt,
      })),
  ];

  const concurrency = Math.max(1, Math.min(4, options?.concurrency ?? 3));
  const loader = options?.fetchJsonLd ?? fetchJsonLdCandidatesCached;
  const out = [...jobs];
  const unresolvedIndices: number[] = [];

  for (let i = 0; i < out.length; i++) {
    const j = out[i];
    const isAgg = (() => {
      try {
        return isAggregatorListingHost(new URL(j.applyUrl).hostname);
      } catch {
        return true;
      }
    })();
    if (!isAgg) continue;

    // Stage 2: Verified ATS pool match (zero network cost)
    const matched = resolveLeadWithEvidence(
      { companyName: j.companyName, title: j.title, location: j.location, postedAt: j.postedAt },
      pool,
    );
    if (matched.matched && matched.applyUrl) {
      out[i] = { ...j, jobDetailsUrl: j.jobDetailsUrl ?? j.applyUrl, applyUrl: matched.applyUrl };
      continue;
    }

    unresolvedIndices.push(i);
  }

  // Stage 3: Bounded per-company live ATS board fetch + official careers JSON-LD (cached + timeout)
  for (let i = 0; i < unresolvedIndices.length; i += concurrency) {
    const batch = unresolvedIndices.slice(i, i + concurrency);
    await Promise.all(
      batch.map(async (idx) => {
        const j = out[idx];
        // 3a. Live authorized ATS board API (cached per company for 15 min)
        if (!options?.fetchJsonLd) {
          const livePool = await fetchLiveCompanyAtsPoolCached(j.companyName);
          if (livePool.length) {
            const normCo = normalizeCompanyName(j.companyName);
            const platform = livePool[0]?.sourceId || 'greenhouse';
            const normTarget = tokenizeTitle(j.title).join(' ');
            const cacheKey = `jobs:${normCo}:${platform === 'workday' ? normTarget : 'all'}`;
            const alloteCache = new Map<string, unknown>([
              [`co:${j.companyName.toLowerCase().replace(/[^a-z0-9]/g, '')}`, [{ _id: normCo, name: j.companyName, slug: normCo, platform } satisfies AlloteMeAtsCompany]],
              [cacheKey, livePool.map((p) => ({
                externalId: p.applyUrl ?? '',
                title: p.title,
                postedAt: new Date(),
                applyLink: p.applyUrl ?? '',
                location: p.location ?? '',
                workMode: /remote/i.test(p.location ?? '') ? 'Remote' : 'On-site',
                jobType: 'Full-time',
                department: '',
                description: '',
              }))],
            ]);
            const alloteMatch = await findMatchingAtsApplyLink(j.companyName, j.title, j.location ?? '', alloteCache, async () => []);
            if (alloteMatch?.applyLink && !isAggregatorListingHost(new URL(alloteMatch.applyLink).hostname)) {
              console.log(`[jobDiscovery.atsMatcher] (firestore) ${j.companyName} - ${j.title} -> ${alloteMatch.applyLink}`);
              out[idx] = { ...j, jobDetailsUrl: j.jobDetailsUrl ?? j.applyUrl, applyUrl: alloteMatch.applyLink };
              return;
            }
            const liveMatch = resolveLeadWithEvidence(
              { companyName: j.companyName, title: j.title, location: j.location, postedAt: j.postedAt },
              livePool,
            );
            if (liveMatch.matched && liveMatch.applyUrl) {
              out[idx] = { ...j, jobDetailsUrl: j.jobDetailsUrl ?? j.applyUrl, applyUrl: liveMatch.applyUrl };
              return;
            }
          }
        }
        // 3b. Official careers-page JobPosting JSON-LD discovery
        const careersUrl = j.companyCareersUrl;
        if (!careersUrl) return;
        const cands = await loader(careersUrl);
        let bestUrl: string | null = null;
        let bestSim = 0;
        for (const c of cands) {
          const clean = sanitizeHttpUrl(c.url);
          if (!clean) continue;
          const dest = resolveUniversalDestination({ officialEmployerUrl: clean, atsUrl: clean, sourceId: j.sourceId });
          if (dest.destinationType !== 'official_direct_apply' && dest.destinationType !== 'official_ats_apply') continue;
          const sim = computeTitleSimilarity(j.title, c.title);
          if (sim >= 0.6 && sim > bestSim && dest.selectedUrl) {
            bestSim = sim;
            bestUrl = dest.selectedUrl;
          }
        }
        if (bestUrl) {
          out[idx] = { ...j, jobDetailsUrl: j.jobDetailsUrl ?? j.applyUrl, applyUrl: bestUrl };
        }
      }),
    );
  }

  return out;
}
import {
  recordFirestoreScanRun,
  getFirestoreCompanyById,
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
  // Strict Firebase-only ingestion: NEVER fall back to Supabase for new catalog writes in firebase mode.
  // Historical Supabase catalog remains preserved read-only; explicit supabase/dual mode is required to write.
  return mode === 'supabase' || mode === 'dual';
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
        const extracted = extractDirectApplyLinkFromHtml(job.descriptionText);
        if (extracted) {
          const cleanExtracted = sanitizeHttpUrl(extracted);
          if (cleanExtracted) {
            try {
              if (!isAggregatorListingHost(new URL(cleanExtracted).hostname)) {
                const dest = resolveUniversalDestination({ atsUrl: cleanExtracted, sourceId: job.sourceId });
                if (dest.selectedUrl && (dest.destinationType === 'official_direct_apply' || dest.destinationType === 'official_ats_apply')) {
                  foundDirect = dest.selectedUrl;
                  console.log(`[jobDiscovery.directApplyExtractor] (firestore) ${job.companyName} - ${job.title} -> ${foundDirect}`);
                }
              }
            } catch {
              // fall through to URL scan
            }
          }
        }
        if (!foundDirect) {
          const decodedDesc = job.descriptionText
            .replace(/&quot;/gi, '"')
            .replace(/&#(?:34|x22);/gi, '"')
            .replace(/&#(?:39|x27);/gi, "'")
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/&amp;/gi, '&');
          const urls = decodedDesc.match(/https?:\/\/[^\s"'<>)\]]+/gi) ?? [];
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
          // Exact canonical LinkedIn vacancy URL is allowed as Apply Now fallback when no official URL exists.
          resolvedApplyUrl = fallbackDest.selectedUrl;
          resolvedKind = 'direct';
        } else {
          // Always extract BOTH HR email AND phone number when present (never skip phone if email exists).
          const contactEmails = extractRecruitmentEmails(job.descriptionText);
          const contactPhones = extractRecruitmentPhones(job.descriptionText);
          const channel = resolveApplicationChannel({
            recruitmentEmail: contactEmails[0] ?? null,
            recruitmentPhone: contactPhones[0] ?? null,
          });
          if (channel.shouldPublish && channel.url) {
            resolvedApplyUrl = channel.url;
            resolvedKind = 'direct';
          } else {
            resolvedKind = 'unavailable';
          }
        }
        // Keep enqueued so scheduled URL resolution upgrades to an official employer/ATS URL whenever available.
        sharedDiscoveryQueue.enqueue(`direct_url:${job.fingerprint}`, 'application_url', { companyName: job.companyName });
      }
    }

    // Keep unresolved jobs (no official, ATS, vacancy page, or exact LinkedIn URL) as 'draft'
    // so they are excluded from public 'published' listings while staying queued for automatic resolution
    // and preserving any existing user references.
    const resolvedStatus: 'published' | 'draft' = resolvedKind === 'unavailable' ? 'draft' : 'published';

    const syncedSources = Array.isArray(job.sources)
      ? job.sources.map((src) => {
          if (!src || typeof src !== 'object') return src;
          const prevUrl = typeof src.applyUrl === 'string' ? src.applyUrl : null;
          let prevIsAgg = false;
          if (prevUrl) {
            try {
              prevIsAgg = isAggregatorListingHost(new URL(prevUrl).hostname);
            } catch {
              prevIsAgg = true;
            }
          }
          if (resolvedKind === 'direct' && resolvedApplyUrl && (!prevUrl || prevIsAgg || prevUrl !== resolvedApplyUrl)) {
            return {
              ...src,
              applyUrl: resolvedApplyUrl,
              jobDetailsUrl: resolvedDetailsUrl ?? (typeof src.jobDetailsUrl === 'string' ? src.jobDetailsUrl : null),
            };
          }
          return src;
        })
      : job.sources;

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
      sources: syncedSources,
      skills: job.skills,
      status: resolvedStatus,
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
    verifiedPool?: VerifiedCatalogJob[];
    fetchJsonLd?: (url: string) => Promise<Array<{ url: string; title: string }>>;
    adapter?: CatalogWriteAdapter;
  },
): Promise<FirestorePrimaryPersistResult> {
  const enriched = await enrichJobsWithFreeUrlDiscovery(jobs, options?.verifiedPool, {
    fetchJsonLd: options?.fetchJsonLd,
  });
  const mapped = mapNormalizedJobsToFirestore(
    enriched,
    options?.existingIdByFingerprint,
    options?.existingCompanyIdBySlug,
  );
  // Fresh companies are eligible immediately; bound network work in the live ingestion
  // path and leave the remainder for the recurring full-company sweep.
  if (!options?.adapter && isFirestoreConfigured()) {
    const maxInline = Math.max(0, Math.min(8, Number(process.env.COMPANY_INLINE_ENRICH_LIMIT ?? 2) || 0));
    let attempted = 0;
    for (const company of mapped.companies) {
      if (attempted >= maxInline || firestoreQuota.snapshot().throttled) break;
      const stored = await getFirestoreCompanyById(company.id).catch(() => null);
      const base = stored ?? company;
      if (!needsCompanyIntelligence(base)) continue;
      attempted++;
      const { patch } = await discoverCompanyIntelligence(base);
      Object.assign(company, patch);
      company.content_hash = computeContentHash(company as unknown as Record<string, unknown>);
    }
  }
  const companies = await upsertCompaniesIncremental(mapped.companies, options?.adapter);
  const jobsRes = await upsertJobsIncremental(mapped.jobs, options?.adapter);
  const hasDurableWrites =
    (!jobsRes.quotaBlocked && (jobsRes.inserted > 0 || jobsRes.updated > 0)) ||
    jobsRes.queuedPending > 0;
  if (!options?.adapter && hasDurableWrites) {
    const companyById = new Map(mapped.companies.map((c) => [c.id, c]));
    const publishedCards = mapped.jobs
      .filter((j) => j.status === 'published' && (j.apply_url_kind === 'direct' || !j.apply_url_kind))
      .map((j) => {
        const comp = j.company_id ? companyById.get(j.company_id) : undefined;
        return {
          id: j.id,
          title: j.title,
          companyId: j.company_id,
          companyName: j.company_name,
          companyLogoUrl: comp?.logo_url ?? null,
          companyWebsiteUrl: comp?.website ?? null,
          companyCareersUrl: comp?.careers_url ?? null,
          location: j.location,
          country: j.country,
          remote: j.remote,
          employmentType: j.employment_type,
          experienceLevel: j.experience_level,
          salaryText: j.salary_text,
          descriptionText: j.description_text ?? null,
          applyUrl: j.apply_url,
          applyUrlKind: j.apply_url_kind,
          jobDetailsUrl: j.job_details_url,
          source: j.source_id,
          sourceId: j.source_id,
          skills: j.skills,
          postedAt: j.posted_at,
          firstDiscoveredAt: j.first_discovered_at,
          expiresAt: j.expires_at,
        };
      });
    recordRecentlySavedFirebaseJobs(publishedCards);
    void flushPersistentCatalogCacheToSupabase().catch(() => {});
  }
  return {
    companies,
    jobs: jobsRes,
    quotaSnapshot: firestoreQuota.snapshot(),
  };
}

export async function recordIngestionScanRunToFirestore(run: Record<string, unknown>): Promise<void> {
  if (!shouldWriteToFirestoreIngestion()) return;
  await recordFirestoreScanRun(run).catch(() => { });
}
