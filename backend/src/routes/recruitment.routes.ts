import { Router, type Response } from 'express';
import { z } from 'zod';

import { env } from '../config/env.js';
import { firestoreQuota, getFirestoreDoc } from '../lib/firestore.js';
import { logError } from '../lib/logger.js';
import { getSupabaseAdminClient, getSupabasePublicClient } from '../lib/supabase.js';
import { batchResolveCompanyBrands, resolveCompanyOverview } from '../services/companyBrand.js';
import { loadFxRates } from '../services/fxRates.js';
import { translateToEnglishCached } from '../services/translation.js';
import {
  clearFirestoreCatalogCache,
  getCatalogCacheVersion,
  getFirestoreCatalogStats,
  getFirestoreCompanyById,
  getFirestoreJobById,
  getFirestoreSuggestions,
  isIndiaEligibleLocation,
  listFirestoreCompanies,
  listFirestoreJobs,
  shouldUseFirestoreForCatalog,
  shouldUseHybridCatalog,
} from '../services/catalog/catalogProvider.js';
import { resolveJobCompanyLogoFallback } from '../services/ingestion/companyLogos.js';
import {
  canonicalJobUrlForDedup,
  DISCOVERY_FEED_SOURCES,
  getApplicationUrlPriority,
  isValidPublicJobTitle,
  mergeAndRankHybridJobs,
} from '../services/catalog/feedRanking.js';
import {
  compareByFirstAddedDesc,
  evaluateJobEligibility,
} from '../services/catalog/jobEligibility.js';
import {
  flushPersistentCatalogCacheToSupabase,
  getPersistentFilterTotal,
  getPersistentJobById,
  getPersistentListSnapshot,
  getPersistentRecentFirebaseJobs,
  hydratePersistentCatalogCacheFromSupabase,
  hydratePersistentFilterTotals,
  recordRecentlySavedFirebaseJobs,
  savePersistentFilterTotal,
  savePersistentListSnapshot,
} from '../services/catalog/persistentCatalogCache.js';
import {
  DAY_MS,
  formatAddedLabel,
  getFreshnessBucket,
  MAX_JOB_AGE_DAYS,
  resolveFreshnessTimestamp,
} from '../services/catalog/jobFreshness.js';
import { normalizeSkillsList } from '../services/catalog/skillsFormatter.js';
import {
  cleanJobTitle,
  normalizeCompanyDisplayName,
  normalizeCountryDisplay,
  normalizeLocationDisplay,
} from '../services/catalog/titleCompanyNormalizer.js';
import {
  extractRecruitmentEmails,
  extractRecruitmentPhones,
  resolveApplicationChannel,
} from '../services/jobDiscovery/companyContactExtractor.js';
import { isExactCanonicalLinkedInJobUrl, normalizeJobApplicationUrls } from '../services/ingestion/directApply.js';

export function buildJobsListCacheKey(params: { sort: string; market: string; page: number; limit: number }): string {
  return JSON.stringify({
    q: '',
    location: '',
    company: '',
    source: '',
    workMode: '',
    experience: '',
    employmentType: '',
    category: '',
    driveType: '',
    skill: '',
    postedWithinDays: null,
    hasSalary: false,
    salaryMin: null,
    salaryMax: null,
    sort: params.sort,
    market: params.market,
    remote: undefined,
    page: params.page,
    limit: params.limit,
  });
}

let prewarmRunning = false;

/**
 * Automatic startup & periodic prewarmer for the default Home feed (`limit=50` & `limit=20`).
 * Hydrates durable snapshots from Supabase `mv_catalog_cache`, executes one bounded indexed
 * RPC call (no parallel 8-source fanout), merges persistent Firebase-only jobs with zero
 * extra Firestore reads, and persists the fresh verified snapshot back to `mv_catalog_cache`.
 */
/**
 * Batch-enriches job cards with real verified `companies.logo_url`, `website`, and
 * `careers_url` from Supabase in a single `.in('id', ids)` query. Never guesses logos
 * from shared ATS domains and never adds extra Firestore reads.
 */
async function enrichJobCardsWithCompanyLogos(cards: Array<Record<string, unknown>>): Promise<Array<Record<string, unknown>>> {
  if (!cards.length || !env.hasSupabasePublic) return cards;
  const missingIds = Array.from(
    new Set(
      cards
        .filter((c) => {
          const hasLogo =
            (typeof c.companyLogoUrl === 'string' && c.companyLogoUrl.trim()) ||
            (c.company && typeof c.company === 'object' && typeof (c.company as { logo_url?: unknown }).logo_url === 'string' && (c.company as { logo_url: string }).logo_url.trim());
          return !hasLogo && typeof c.companyId === 'string' && c.companyId.trim();
        })
        .map((c) => String(c.companyId).trim()),
    ),
  ).slice(0, 80);
  if (!missingIds.length) return cards;
  try {
    const supabase = getSupabasePublicClient();
    const { data, error } = await Promise.race([
      supabase.from('companies').select('id, logo_url, website, careers_url').in('id', missingIds),
      new Promise<{ data: null; error: { message: string } }>((resolve) =>
        setTimeout(() => resolve({ data: null, error: { message: 'logo_enrich_timeout' } }), 4_000),
      ),
    ]);
    if (error || !Array.isArray(data) || !data.length) return cards;
    const byId = new Map<string, { logo_url?: string | null; website?: string | null; careers_url?: string | null }>();
    for (const row of data as Array<{ id: string; logo_url?: string | null; website?: string | null; careers_url?: string | null }>) {
      if (row?.id) byId.set(String(row.id), row);
    }
    return cards.map((c) => {
      const cid = typeof c.companyId === 'string' ? c.companyId.trim() : '';
      const co = cid ? byId.get(cid) : undefined;
      if (!co) return c;
      const rawCoLogo = typeof co.logo_url === 'string' ? co.logo_url.trim() : '';
      const usableCoLogo =
        rawCoLogo &&
        !/\.(svg)(\?|#|$)/i.test(rawCoLogo) &&
        !/(logos-world\.net|svgbrand\.com|YouTube-Logo)/i.test(rawCoLogo)
          ? rawCoLogo
          : null;
      const verifiedLogo =
        usableCoLogo ||
        resolveJobCompanyLogoFallback(null, co.website || co.careers_url || null) ||
        null;
      const rawExisting = typeof c.companyLogoUrl === 'string' ? c.companyLogoUrl.trim() : '';
      const existingLogo =
        rawExisting &&
        !/\.(svg)(\?|#|$)/i.test(rawExisting) &&
        !/(logos-world\.net|svgbrand\.com|YouTube-Logo)/i.test(rawExisting)
          ? rawExisting
          : null;
      const finalLogo = existingLogo || verifiedLogo;
      return {
        ...c,
        ...(finalLogo ? { companyLogoUrl: finalLogo } : {}),
        ...(co.website ? { companyWebsiteUrl: c.companyWebsiteUrl ?? co.website } : {}),
        ...(co.careers_url ? { companyCareersUrl: c.companyCareersUrl ?? co.careers_url } : {}),
        company: {
          logo_url: finalLogo,
          website: co.website ?? (c.companyWebsiteUrl as string | null) ?? null,
          careers_url: co.careers_url ?? (c.companyCareersUrl as string | null) ?? null,
        },
      };
    });
  } catch {
    return cards;
  }
}

export async function prewarmHomeCatalogSnapshot(): Promise<{ warmed: boolean; total: number; itemsCount: number }> {
  if (prewarmRunning || !env.hasSupabasePublic) return { warmed: false, total: 0, itemsCount: 0 };
  prewarmRunning = true;
  try {
    await hydratePersistentCatalogCacheFromSupabase();
    const supabase = getSupabasePublicClient();
    let rpcRes: { data: unknown; error: { message?: string } | null } = { data: null, error: { message: 'not_started' } };
    for (let attempt = 0; attempt < 2; attempt++) {
      rpcRes = await Promise.race([
        supabase.rpc('list_fresh_jobs_page', {
          p_market: 'india',
          p_category: '',
          p_experience: '',
          p_remote: null,
          p_sort: 'newest',
          p_limit: 50,
          p_offset: 0,
          p_max_age_days: MAX_JOB_AGE_DAYS,
        }),
        new Promise<{ data: null; error: { message: string } }>((resolve) =>
          setTimeout(() => resolve({ data: null, error: { message: 'prewarm_timeout' } }), 12_000),
        ),
      ]);
      if (!rpcRes.error && Array.isArray(rpcRes.data) && rpcRes.data.length > 0) break;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 1500));
    }
    if (rpcRes.error || !Array.isArray(rpcRes.data) || rpcRes.data.length === 0) {
      return { warmed: false, total: 0, itemsCount: 0 };
    }
    const rows = rpcRes.data as Array<Record<string, unknown>>;
    const sbItems = rows.map((r) => mapJobCard(r));
    const persistentFb = getPersistentRecentFirebaseJobs({ market: 'india' });
    const sbTotal = Number(rows[0].total_count ?? rows.length);
    const merged50Raw = mergeAndRankHybridJobs(persistentFb, sbItems, 'newest', 50, {
      strictFirstAdded: true,
    });
    const merged50 = await enrichJobCardsWithCompanyLogos(merged50Raw);
    const nowMs = Date.now();
    for (const [market, lim] of [['', 50], ['india', 50], ['', 20], ['india', 20]] as const) {
      const items = lim === 50 ? merged50 : merged50.slice(0, lim);
      const payload = {
        items,
        total: Math.max(sbTotal, items.length),
        page: 1,
        limit: lim,
        nextCursor: items.length >= lim ? '2' : null,
      };
      const key = buildJobsListCacheKey({ sort: 'newest', market, page: 1, limit: lim });
      jobsListCache.set(key, { value: payload, expiresAt: nowMs + JOBS_LIST_TTL_MS });
      savePersistentListSnapshot(key, payload, nowMs);
      if (lim === 50 && payload.total > 0) {
        savePersistentFilterTotal(
          JSON.stringify({ q: '', location: '', company: '', source: '', companyId: undefined, workMode: '', experience: '', employmentType: '', category: '', driveType: '', skill: '', market, remote: undefined }),
          payload.total,
          nowMs,
        );
      }
    }
    await flushPersistentCatalogCacheToSupabase().catch(() => false);
    return { warmed: true, total: sbTotal, itemsCount: merged50.length };
  } catch {
    return { warmed: false, total: 0, itemsCount: 0 };
  } finally {
    prewarmRunning = false;
  }
}

export const recruitmentRouter = Router();

const CARD_COLUMNS =
  'id, title, company_id, company_name, location, country, remote, employment_type, experience_level, min_years, max_years, salary_min, salary_max, salary_currency, salary_text, apply_url, apply_url_kind, source_id, sources, skills, posted_at, expires_at, created_at';

function mapJobCard(row: Record<string, unknown>) {
  const sources = Array.isArray(row.sources) ? (row.sources as Array<Record<string, unknown>>) : [];
  const primaryRef = sources[0];
  const urls = normalizeJobApplicationUrls({
    applyUrl: typeof row.apply_url === 'string' ? row.apply_url : null,
    jobDetailsUrl:
      (typeof row.job_details_url === 'string' ? row.job_details_url : null) ??
      (typeof primaryRef?.jobDetailsUrl === 'string' ? primaryRef.jobDetailsUrl : null),
    companyWebsiteUrl:
      (typeof row.company_website_url === 'string' ? row.company_website_url : null) ??
      (typeof primaryRef?.companyWebsiteUrl === 'string' ? primaryRef.companyWebsiteUrl : null),
    companyCareersUrl:
      (typeof row.company_careers_url === 'string' ? row.company_careers_url : null) ??
      (typeof primaryRef?.companyCareersUrl === 'string' ? primaryRef.companyCareersUrl : null),
    sourceId: typeof row.source_id === 'string' ? row.source_id : null,
  });
  const rawApplyStr = typeof row.apply_url === 'string' ? row.apply_url : '';
  const channel = resolveApplicationChannel({
    officialOrAtsUrl: row.apply_url_kind !== 'unavailable' && urls.applyUrlKind === 'direct' ? urls.applyUrl : null,
    linkedinJobUrl: row.apply_url_kind === 'direct' && isExactCanonicalLinkedInJobUrl(urls.applyUrl) ? urls.applyUrl : null,
    recruitmentEmail: row.apply_url_kind === 'direct' && /^mailto:[^?]+$/i.test(rawApplyStr) ? rawApplyStr.slice(7) : null,
    recruitmentPhone: row.apply_url_kind === 'direct' && /^tel:\+?\d{7,15}$/i.test(rawApplyStr) ? rawApplyStr.slice(4) : null,
  });
  const postedAt = typeof row.posted_at === 'string' ? row.posted_at : null;
  const firstDiscoveredAt =
    typeof row.first_discovered_at === 'string'
      ? row.first_discovered_at
      : typeof row.created_at === 'string'
        ? row.created_at
        : null;
  const freshnessMeta = resolveFreshnessTimestamp(postedAt, firstDiscoveredAt);
  const existingLogo =
    (typeof row.company_logo_url === 'string' && row.company_logo_url) ||
    (row.company && typeof row.company === 'object' && typeof (row.company as { logo_url?: unknown }).logo_url === 'string'
      ? String((row.company as { logo_url: string }).logo_url)
      : '') ||
    '';
  const fallbackLogo =
    existingLogo ||
    resolveJobCompanyLogoFallback(
      existingLogo || null,
      urls.companyWebsiteUrl ||
        urls.companyCareersUrl ||
        channel.url ||
        (typeof row.apply_url === 'string' ? row.apply_url : null),
    ) ||
    null;
  return {
    id: row.id,
    title: cleanJobTitle(row.title, row.company_name) ?? row.title,
    companyId: row.company_id ?? undefined,
    companyName: normalizeCompanyDisplayName(row.company_name) || row.company_name,
    companyLogoUrl: fallbackLogo ?? undefined,
    company:
      fallbackLogo ||
      urls.companyWebsiteUrl ||
      urls.companyCareersUrl
        ? {
            logo_url: fallbackLogo,
            website: urls.companyWebsiteUrl ?? null,
            careers_url: urls.companyCareersUrl ?? null,
          }
        : row.company && typeof row.company === 'object'
          ? row.company
          : undefined,
    location: normalizeLocationDisplay(row.location) ?? row.location ?? undefined,
    country: normalizeCountryDisplay(row.country) ?? row.country ?? undefined,
    remote: Boolean(row.remote),
    employmentType: row.employment_type ?? undefined,
    experienceLevel: row.experience_level ?? undefined,
    minYears: typeof row.min_years === 'number' ? row.min_years : undefined,
    maxYears: typeof row.max_years === 'number' ? row.max_years : undefined,
    salaryMin: typeof row.salary_min === 'number' ? row.salary_min : undefined,
    salaryMax: typeof row.salary_max === 'number' ? row.salary_max : undefined,
    salaryCurrency: typeof row.salary_currency === 'string' ? row.salary_currency : undefined,
    salary: row.salary_text ?? undefined,
    applyUrl: channel.url,
    applyUrlKind: channel.shouldPublish ? 'direct' : 'unavailable',
    applyLabel: channel.label,
    jobDetailsUrl: urls.jobDetailsUrl ?? undefined,
    companyWebsiteUrl: urls.companyWebsiteUrl ?? undefined,
    companyCareersUrl: urls.companyCareersUrl ?? undefined,
    source: row.source_id ?? undefined,
    sources,
    skills: normalizeSkillsList(row.skills),
    postedAt: postedAt ?? undefined,
    firstDiscoveredAt: firstDiscoveredAt ?? undefined,
    postedDateSource: freshnessMeta.source,
    freshnessBucket: getFreshnessBucket(postedAt, firstDiscoveredAt),
    addedLabel: formatAddedLabel(firstDiscoveredAt, postedAt),
    deadline: row.expires_at ?? null,
    description: typeof row.description_text === 'string' ? row.description_text : undefined,
    recruitmentEmail:
      (channel.url && channel.url.toLowerCase().startsWith('mailto:')
        ? channel.url.slice(7).split('?')[0].trim()
        : null) ||
      (typeof row.description_text === 'string' ? extractRecruitmentEmails(row.description_text)[0] ?? null : null) ||
      undefined,
    recruitmentPhone:
      (channel.url && channel.url.toLowerCase().startsWith('tel:')
        ? channel.url.slice(4).trim()
        : null) ||
      (typeof row.description_text === 'string' ? extractRecruitmentPhones(row.description_text)[0] ?? null : null) ||
      undefined,
  };
}

let overviewCache: { value: Record<string, unknown>; expiresAt: number } | null = null;
let overviewInflight: Promise<Record<string, unknown>> | null = null;
const OVERVIEW_TTL_MS = 30_000;

const suggestionsCache = new Map<string, { value: string[]; expiresAt: number }>();
const SUGGESTIONS_TTL_MS = 20_000;
const SUGGESTIONS_MAX_ENTRIES = 100;

const jobsListCache = new Map<string, { value: Record<string, unknown>; expiresAt: number }>();
const JOBS_LIST_TTL_MS = 120_000;
const JOBS_LIST_MAX_ENTRIES = 100;
const jobsListInflight = new Map<string, Promise<Record<string, unknown>>>();

let discoveryPoolCache: { value: Record<string, unknown>[]; expiresAt: number } | null = null;
let discoveryPoolInflight: Promise<Record<string, unknown>[]> | null = null;
const DISCOVERY_POOL_TTL_MS = 120_000;

const companiesListCache = new Map<string, { value: Record<string, unknown>; expiresAt: number }>();
const COMPANIES_LIST_TTL_MS = 120_000;
const lastKnownCatalogTotals = new Map<string, { total: number; updatedAt: number }>();
const COMPANIES_LIST_MAX_ENTRIES = 60;

const UUID_SCHEMA = z.string().uuid();

let lastSeenCatalogVersion = getCatalogCacheVersion();

function syncCacheWithCatalogVersion(): void {
  const current = getCatalogCacheVersion();
  if (current !== lastSeenCatalogVersion) {
    lastSeenCatalogVersion = current;
    overviewCache = null;
    jobsListCache.clear();
  recentlyAddedCache.clear();
    suggestionsCache.clear();
    discoveryPoolCache = null;
    companiesListCache.clear();
  }
}

export function clearPublicJobsCache(): void {
  overviewCache = null;
  jobsListCache.clear();
  recentlyAddedCache.clear();
  suggestionsCache.clear();
  discoveryPoolCache = null;
  companiesListCache.clear();
  clearFirestoreCatalogCache();
  lastSeenCatalogVersion = getCatalogCacheVersion();
}

function hasExpiredItem(payload: Record<string, unknown>, nowMs: number): boolean {
  const items = payload.items;
  if (!Array.isArray(items)) return false;
  return items.some((item) => {
    const d = (item as { deadline?: unknown })?.deadline;
    return typeof d === 'string' && !Number.isNaN(Date.parse(d)) && Date.parse(d) <= nowMs;
  });
}

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, '\\$&');
}

let latestScanCache: { value: string | null; expiresAt: number } | null = null;
async function resolveLatestScanAt(baseLastScan: string | null): Promise<string | null> {
  if (latestScanCache && latestScanCache.expiresAt > Date.now()) {
    const baseMs = baseLastScan ? Date.parse(baseLastScan) : 0;
    const cachedMs = latestScanCache.value ? Date.parse(latestScanCache.value) : 0;
    return baseMs >= cachedMs ? baseLastScan : latestScanCache.value;
  }
  const candidates = [baseLastScan].filter((x): x is string => Boolean(x));
  const [panCp, liCp] = await Promise.all([
    getFirestoreDoc<{ lastRunAt?: string }>('sync_checkpoints', 'pan_india_discovery').catch(() => null),
    getFirestoreDoc<{ lastRunAt?: string }>('sync_checkpoints', 'linkedin_public_search').catch(() => null),
  ]);
  if (panCp?.data?.lastRunAt) candidates.push(panCp.data.lastRunAt);
  if (liCp?.data?.lastRunAt) candidates.push(liCp.data.lastRunAt);
  const best = candidates
    .map((ts) => ({ ts, ms: Date.parse(ts) }))
    .filter((x) => Number.isFinite(x.ms))
    .sort((a, b) => b.ms - a.ms)[0]?.ts ?? null;
  latestScanCache = { value: best, expiresAt: Date.now() + 60_000 };
  return best;
}

recruitmentRouter.get('/overview', async (_req, res) => {
  if (shouldUseFirestoreForCatalog()) {
    try {
      const stats = await getFirestoreCatalogStats();
      if (stats) {
        const lastScanAt = await resolveLatestScanAt(stats.last_scan_at ?? null);
        res.setHeader('X-Catalog-Provider', 'firebase');
        res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=180');
        res.json({
          totalJobs: stats.published_jobs,
          totalCompanies: stats.total_companies,
          totalSources: stats.total_sources,
          lastScanAt,
        });
        return;
      }
    } catch (err) {
      logError('recruitment.overview.firestore', err);
    }
  }
  if (!env.hasSupabasePublic) {
    res.json({ totalJobs: 0, totalCompanies: 0, totalSources: 0, lastScanAt: null, configured: false });
    return;
  }
  syncCacheWithCatalogVersion();
  if (overviewCache && overviewCache.expiresAt > Date.now()) {
    res.setHeader('X-Cache', 'HIT');
    res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
    res.json(overviewCache.value);
    return;
  }
  if (!overviewInflight) {
    const supabase = getSupabasePublicClient();
    const countsClient = getSupabaseAdminClient() ?? supabase;
    overviewInflight = Promise.all([
      supabase
        .from('jobs')
        .select('id', { count: 'estimated', head: true })
        .eq('status', 'published'),
      supabase
        .from('jobs')
        .select('id', { count: 'estimated', head: true })
        .eq('status', 'expired'),
      supabase.from('companies').select('id', { count: 'exact', head: true }),
      countsClient.from('job_sources').select('id', { count: 'exact', head: true }).eq('enabled', true),
      countsClient
        .from('scan_runs')
        .select('finished_at')
        .eq('status', 'completed')
        .order('finished_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ])
      .then(([jobsRes, expiredRes, companiesRes, sourcesRes, lastScanRes]) => {
        if (jobsRes.error) throw jobsRes.error;
        if (companiesRes.error) throw companiesRes.error;
        const activeJobs = jobsRes.count ?? overviewCache?.value.totalJobs ?? null;
        if (activeJobs === null) throw new Error('JOBS_COUNT_UNAVAILABLE');
        const payload = {
          totalJobs: activeJobs,
          activeJobs,
          expiredJobs: expiredRes.error ? (overviewCache?.value.expiredJobs ?? null) : (expiredRes.count ?? 0),
          totalCompanies: companiesRes.count ?? (overviewCache?.value.totalCompanies ?? 0),
          totalSources: sourcesRes.count ?? (overviewCache?.value.totalSources ?? 0),
          countBasis: 'estimated',
          lastScanAt: lastScanRes.data?.finished_at ?? (overviewCache?.value.lastScanAt ?? null),
        };
        overviewCache = { value: payload, expiresAt: Date.now() + OVERVIEW_TTL_MS };
        return payload;
      })
      .finally(() => {
        overviewInflight = null;
      });
  }
  try {
    const payload = await overviewInflight;
    res.setHeader('X-Cache', 'MISS');
    res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
    res.json(payload);
  } catch (err) {
    logError('recruitment.overview', err);
    res.status(500).json({ error: 'Unable to load overview.' });
  }
});

recruitmentRouter.get('/jobs', async (req, res) => {
  if (!env.hasSupabasePublic) {
    res.json({ items: [], total: 0, page: 1, limit: 20, nextCursor: null });
    return;
  }
  const supabase = getSupabasePublicClient();
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
  const location = typeof req.query.location === 'string' ? req.query.location.trim().slice(0, 80) : '';
  const company = typeof req.query.company === 'string' ? req.query.company.trim().slice(0, 80) : '';
  const source = typeof req.query.source === 'string' ? req.query.source.trim().slice(0, 40) : '';
  const companyId = typeof req.query.companyId === 'string' ? req.query.companyId.trim().slice(0, 64) : '';
  const workMode = typeof req.query.workMode === 'string' ? req.query.workMode.trim().toLowerCase() : '';
  const experience = typeof req.query.experience === 'string' ? req.query.experience.trim().toLowerCase() : '';
  const employmentType = typeof req.query.employmentType === 'string' ? req.query.employmentType.trim().slice(0, 40) : '';
  const category = typeof req.query.category === 'string' ? req.query.category.trim().toLowerCase() : '';
  const driveType = typeof req.query.driveType === 'string' ? req.query.driveType.trim().toLowerCase() : '';
  const skill = typeof req.query.skill === 'string' ? req.query.skill.trim().slice(0, 60) : '';
  const postedWithinDays = Number.parseInt(String(req.query.postedWithinDays ?? ''), 10);
  const hasSalary = req.query.hasSalary === 'true';
  const salaryMin = Number(req.query.salaryMin);
  const salaryMax = Number(req.query.salaryMax);
  const sort = typeof req.query.sort === 'string' ? req.query.sort.trim().toLowerCase() : 'newest';
  const market = typeof req.query.market === 'string' ? req.query.market.trim().toLowerCase() : '';
  const remote =
    req.query.remote === 'true' || workMode === 'remote'
      ? true
      : req.query.remote === 'false' || workMode === 'onsite'
        ? false
        : undefined;
  const page = Math.min(200, Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1));
  const limit = Math.min(50, Math.max(1, Number.parseInt(String(req.query.limit ?? '20'), 10) || 20));
  const from = (page - 1) * limit;
  const to = from + limit - 1;

function mergeHybridJobItems(
  primary: Record<string, unknown>[],
  secondary: Record<string, unknown>[],
  sort: string,
  limit: number,
  indiaFirst = false,
  balanceSources = false,
  applyPriorityMix = false,
): Record<string, unknown>[] {
  return mergeAndRankHybridJobs(primary, secondary, sort, limit, {
    strictFirstAdded: sort === 'newest',
    indiaFirst,
    balanceSources: sort === 'newest' ? false : balanceSources,
    applyPriorityMix: sort === 'newest' ? false : applyPriorityMix,
    ensureSources: balanceSources ? DISCOVERY_FEED_SOURCES : undefined,
    ensurePerSource: 2,
  });
}

  if (shouldUseFirestoreForCatalog() && !shouldUseHybridCatalog()) {
    try {
      const fb = await listFirestoreJobs({
        q,
        location,
        company,
        source,
        companyId,
        workMode,
        experience,
        employmentType,
        category,
        driveType,
        skill,
        market,
        postedWithinDays: Number.isNaN(postedWithinDays) ? undefined : postedWithinDays,
        hasSalary,
        salaryMin: Number.isFinite(salaryMin) ? salaryMin : undefined,
        salaryMax: Number.isFinite(salaryMax) ? salaryMax : undefined,
        sort,
        remote,
        page,
        limit,
      });
      res.setHeader('X-Catalog-Provider', 'firebase');
      res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=90');
      res.json({
        items: fb.items.map((r) => mapJobCard(r as unknown as Record<string, unknown>)),
        total: fb.total,
        page: fb.page,
        limit: fb.limit,
        nextCursor: fb.nextCursor,
      });
      return;
    } catch (err) {
      logError('recruitment.jobs.list.firestore', err);
    }
  }

  const canCache = page <= 3 && !companyId;
  const cacheKey = canCache
    ? JSON.stringify({ q, location, company, source, workMode, experience, employmentType, category, driveType, skill, postedWithinDays, hasSalary, salaryMin: Number.isFinite(salaryMin) ? salaryMin : null, salaryMax: Number.isFinite(salaryMax) ? salaryMax : null, sort, market, remote, page, limit })
    : '';
  syncCacheWithCatalogVersion();
  if (canCache) {
    const hit = jobsListCache.get(cacheKey);
    const nowMs = Date.now();
    if (hit && hit.expiresAt > nowMs && !hasExpiredItem(hit.value, nowMs)) {
      res.setHeader('X-Cache', 'HIT');
      res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=45');
      res.json(hit.value);
      return;
    }
    // Keep expired entry temporarily for stale-while-revalidate fallback on transient Supabase timeout.
  }

  const runQuery = async (overrideOffset?: number, overrideLimit?: number) => {
    const qFrom = overrideOffset !== undefined ? overrideOffset : from;
    const qLimit = overrideLimit !== undefined ? overrideLimit : limit;
    const qTo = qFrom + qLimit - 1;
    const orderCol = sort === 'company' ? 'company_name' : sort === 'title' ? 'title' : sort === 'salary' ? 'salary_text' : 'posted_at';
    const ascending = sort === 'company' || sort === 'title' || sort === 'oldest';
    const nowIso = new Date().toISOString();
    const freshnessCutoffIso = new Date(Date.now() - MAX_JOB_AGE_DAYS * DAY_MS).toISOString();
    const hasSelectiveFilter = Boolean(
      q || location || company || source || companyId || remote !== undefined ||
      workMode === 'hybrid' || employmentType || category || experience ||
      driveType || skill || hasSalary ||
      (Number.isFinite(salaryMin) && salaryMin > 0) ||
      (Number.isFinite(salaryMax) && salaryMax > 0) ||
      (!Number.isNaN(postedWithinDays) && postedWithinDays > 0 && postedWithinDays <= 365),
    );
    let query = supabase
      .from('jobs')
      .select(CARD_COLUMNS, { count: hasSelectiveFilter ? 'exact' : 'estimated' })
      .eq('status', 'published')
      .or('apply_url_kind.eq.direct,apply_url_kind.is.null')
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
      .gte('posted_at', freshnessCutoffIso)
      .order(orderCol, { ascending, nullsFirst: false })
      .order('id')
      .range(qFrom, qTo);

    if (q) query = query.textSearch('fts', q, { type: 'websearch' });
    if (location) query = query.ilike('location', `%${escapeLike(location)}%`);
    if (company) query = query.ilike('company_name', `%${escapeLike(company)}%`);
    if (source) query = query.eq('source_id', source);
    if (companyId) query = query.eq('company_id', companyId);

    // Default to India + globally-eligible remote roles on unfiltered feeds so non-English
    // regional boards (Sweden's Platsbanken) and country-locked foreign remote postings (e.g.
    // "Remote, us", "Europe - Remote") never crowd out Latest Hiring. International jobs
    // remain accessible via explicit filters (location, source, company, q, or market=all).
    const hasExplicitMarketScope = Boolean(q || location || source || company || companyId || market === 'all');
    if (market === 'india' || (!hasExplicitMarketScope && !market)) {
      query = query
        .neq('source_id', 'jobtech_sweden')
        .or('country.ilike.%india%,location.ilike.%india%');
    }
    if (remote !== undefined) query = query.eq('remote', remote);
    if (workMode === 'hybrid') query = query.ilike('location', '%hybrid%');
    if (employmentType) query = query.ilike('employment_type', `%${escapeLike(employmentType)}%`);
    if (category === 'non-tech' || category === 'nontech') {
      query = query.or(
        'skills.cs.{Non-Tech},title.ilike.%sales%,title.ilike.%marketing%,title.ilike.%human resource%,title.ilike.%recruiter%,title.ilike.%talent acquisition%,title.ilike.%finance%,title.ilike.%accountant%,title.ilike.%business development%,title.ilike.%operations%,title.ilike.%customer support%,title.ilike.%customer success%,title.ilike.%content writer%,title.ilike.%copywriter%,title.ilike.%supply chain%,title.ilike.%logistics%,title.ilike.%procurement%,title.ilike.%legal%,title.ilike.%compliance%,title.ilike.%hr %',
      );
    } else if (category === 'tech') {
      query = query.or(
        'skills.cs.{Tech},title.ilike.%software%,title.ilike.%developer%,title.ilike.%engineer%,title.ilike.%data %,title.ilike.%devops%,title.ilike.%cloud%,title.ilike.%security%,title.ilike.%frontend%,title.ilike.%backend%,title.ilike.%full stack%,title.ilike.%ai/ml%,title.ilike.%machine learning%,title.ilike.%qa %',
      );
    }
    if (experience === 'fresher') {
      query = query.or('title.ilike.%fresher%,title.ilike.%graduate%,title.ilike.%entry%,title.ilike.%junior%,experience_level.ilike.%entry%');
    } else if (experience === 'intern' || experience === 'internship') {
      query = query.or('title.ilike.%intern%,employment_type.ilike.%intern%');
    } else if (experience === 'experienced') {
      query = query.or('title.ilike.%senior%,title.ilike.%staff%,title.ilike.%lead%,title.ilike.%principal%,title.ilike.%manager%');
    }
    if (driveType === 'campus') {
      query = query.or('title.ilike.%campus%,description_text.ilike.%on-campus%');
    } else if (driveType === 'off-campus') {
      query = query.or('title.ilike.%off-campus%,title.ilike.%off campus%,description_text.ilike.%off-campus%');
    }
    if (skill) query = query.contains('skills', [skill]);
    if (hasSalary) query = query.not('salary_text', 'is', null);
    if (Number.isFinite(salaryMin) && salaryMin > 0) query = query.gte('salary_max', salaryMin);
    if (Number.isFinite(salaryMax) && salaryMax > 0) query = query.lte('salary_min', salaryMax);
    if (!Number.isNaN(postedWithinDays) && postedWithinDays > 0 && postedWithinDays <= 365) {
      const cutoff = new Date(Date.now() - postedWithinDays * 86_400_000).toISOString();
      query = query.gte('posted_at', cutoff);
    }

    const canUseFastRpc =
      page === 1 &&
      !q && !location && !company && !source && !companyId &&
      workMode !== 'hybrid' && !employmentType && !driveType && !skill &&
      !hasSalary && !Number.isFinite(salaryMin) && !Number.isFinite(salaryMax) &&
      (Number.isNaN(postedWithinDays) || postedWithinDays <= 0);
    if (canUseFastRpc) {
      const rpcRes = await Promise.race([
        supabase.rpc('list_fresh_jobs_page', {
          p_market: market === 'all' ? 'all' : 'india',
          p_category: category || '',
          p_experience: experience || '',
          p_remote: remote ?? null,
          p_sort: sort || 'newest',
          p_limit: qLimit,
          p_offset: qFrom,
          p_max_age_days: MAX_JOB_AGE_DAYS,
        }),
        new Promise<{ data: null; error: { code: string; message: string } }>((resolve) =>
          setTimeout(() => resolve({ data: null, error: { code: 'RPC_TIMEOUT', message: 'rpc_timeout' } }), 4_500),
        ),
      ]);
      if (!rpcRes.error && Array.isArray(rpcRes.data)) {
        const rows = rpcRes.data as Array<Record<string, unknown>>;
        const items = await enrichJobCardsWithCompanyLogos(rows.map((r) => mapJobCard(r)));
        const total = rows.length > 0 ? Number(rows[0].total_count ?? rows.length) : 0;
        return {
          items,
          total,
          page,
          limit: qLimit,
          nextCursor: qTo + 1 < total ? String(page + 1) : null,
        };
      }
      // Always fall through to the direct indexed REST query on RPC timeout (57014 / RPC_TIMEOUT)
      // or transient RPC error instead of failing pagination with HTTP 503.
    }

    const { data, count, error } = await query;
    if (error) {
      throw new Error(`JOBS_QUERY_FAILED:${error.code || 'UNKNOWN'}:${error.message || 'query_error'}`);
    }
    let rawRows = (data ?? []) as Array<Record<string, unknown>>;
    // Include recently discovered valid jobs that lack an employer posted_at timestamp
    // using a separate index-friendly query (preserves 30-day freshness without nested OR timeouts).
    if (page === 1 && !hasSelectiveFilter && rawRows.length < limit) {
      const missingRes = await supabase
        .from('jobs')
        .select(CARD_COLUMNS)
        .eq('status', 'published')
        .is('posted_at', null)
        .gte('created_at', freshnessCutoffIso)
        .or('apply_url_kind.eq.direct,apply_url_kind.is.null')
        .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
        .order('created_at', { ascending: false })
        .limit(Math.max(5, limit - rawRows.length));
      if (!missingRes.error && Array.isArray(missingRes.data)) {
        rawRows = [...rawRows, ...(missingRes.data as Array<Record<string, unknown>>)];
      }
    }
    const items = rawRows.map((r) => mapJobCard(r));
    // Translate non-English job titles on demand with bounded LRU cache + 200/day free-tier cap.
    const toTranslate = items.slice(0, 10);
    await Promise.all(
      toTranslate.map(async (item) => {
        if (typeof item.title !== 'string') return;
        const tr = await translateToEnglishCached(item.title);
        if (tr.translated) {
          (item as Record<string, unknown>).originalTitle = tr.originalText;
          item.title = tr.text;
        }
      }),
    );
    return {
      items,
      total: count ?? 0,
      page,
      limit: qLimit,
      nextCursor: count && qTo + 1 < count ? String(page + 1) : null,
    };
  };

  try {
    let payload: Record<string, unknown>;
    if (shouldUseHybridCatalog()) {
      const isDefaultHomeFeed =
        page === 1 &&
        sort === 'newest' &&
        !q &&
        !location &&
        !source &&
        !company &&
        !companyId &&
        !employmentType &&
        !category &&
        !experience &&
        !driveType &&
        !skill &&
        !hasSalary &&
        remote === undefined &&
        market !== 'all';

      const fetchDiscoveryPool = async (): Promise<Record<string, unknown>[]> => {
        // Skip redundant 8-way parallel Supabase fan-out because default feeds now
        // sort strictly by immutable firstAddedAt DESC across persistentFb + primary query.
        // This cuts Supabase DB load by ~8x and eliminates cold-start 503 timeouts.
        return [];
      };

      const runHybrid = async (): Promise<{ payload: Record<string, unknown>; cacheable: boolean; partialCacheable?: boolean }> => {
        const discoveryWithTimeout = Promise.race([
          fetchDiscoveryPool(),
          new Promise<Record<string, unknown>[]>((resolve) => setTimeout(() => resolve([]), 1_500)),
        ]);

        // Hydrate & rank persistent Firebase-only jobs deterministically for offset-aware pagination.
        const hydrateCardFreshness = (card: Record<string, unknown>): Record<string, unknown> => {
          const postedAt = typeof card.postedAt === 'string' ? card.postedAt : null;
          const firstDiscoveredAt =
            typeof card.firstDiscoveredAt === 'string' ? card.firstDiscoveredAt : null;
          const resolved = resolveFreshnessTimestamp(postedAt, firstDiscoveredAt);
          const companyName = normalizeCompanyDisplayName(card.companyName);
          const title = cleanJobTitle(card.title, companyName) ?? card.title;
          return {
            ...card,
            title,
            companyName: companyName || card.companyName,
            location: normalizeLocationDisplay(card.location) ?? card.location,
            country: normalizeCountryDisplay(card.country) ?? card.country,
            skills: normalizeSkillsList(card.skills),
            postedDateSource: resolved.source,
            freshnessBucket: getFreshnessBucket(postedAt, firstDiscoveredAt),
            addedLabel: formatAddedLabel(firstDiscoveredAt, postedAt),
          };
        };

        // For page > 1, paginate the persistent Firebase prefix independently so pages 4+
        // NEVER repeat the exact same top-25 cached Firebase jobs forever.
        const allPersistentFb = getPersistentRecentFirebaseJobs({
          q,
          location,
          company,
          source,
          companyId,
          workMode,
          experience,
          category,
          market,
          remote,
        })
          .filter((item) =>
            market !== 'india'
              ? true
              : isIndiaEligibleLocation(String(item.country ?? ''), String(item.location ?? '')),
          )
          .map(hydrateCardFreshness);
        const persistentFbCount = page === 1 ? allPersistentFb.length : allPersistentFb.length;
        const pagePersistentFb =
          page === 1
            ? allPersistentFb
            : from < persistentFbCount
              ? allPersistentFb.slice(from, from + limit)
              : [];
        const sbOffset = page === 1 ? 0 : Math.max(0, from - persistentFbCount);
        const persistentFbIdSet = new Set(allPersistentFb.map((x) => String(x.id ?? '')));

        const sbTimeoutMs = pagePersistentFb.length > 0 ? 4_500 : 7_500;
        const sbWithTimeout = Promise.race([
          runQuery(sbOffset, limit),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('supabase_timeout')), sbTimeoutMs)),
        ]);

        // Skip Firestore roundtrip when remote HTTP 429 cooldown is active OR daily reads >= 80%
        // so remaining free-tier reads stay reserved for dedup, writes, and spill recovery.
        const qSnap = firestoreQuota.snapshot();
        const skipFirestoreReads =
          firestoreQuota.isRemoteExhausted() ||
          qSnap.throttled ||
          (qSnap.readLimit > 0 && qSnap.reads / qSnap.readLimit >= 0.8);
        const fbPromise = skipFirestoreReads
          ? Promise.resolve({ items: [], total: 0, page, limit, nextCursor: null })
          : listFirestoreJobs({
              q,
              location,
              company,
              source,
              companyId,
              workMode,
              experience,
              employmentType,
              category,
              driveType,
              skill,
              market,
              postedWithinDays: Number.isNaN(postedWithinDays) ? undefined : postedWithinDays,
              hasSalary,
              salaryMin: Number.isFinite(salaryMin) ? salaryMin : undefined,
              salaryMax: Number.isFinite(salaryMax) ? salaryMax : undefined,
              sort,
              remote,
              page,
              limit,
            });

        const [fbRes, sbRes, discoveryItems] = await Promise.allSettled([
          fbPromise,
          sbWithTimeout,
          discoveryWithTimeout,
        ]);
        const fbItems =
          fbRes.status === 'fulfilled'
            ? fbRes.value.items.map((r) => mapJobCard(r as unknown as Record<string, unknown>))
            : [];
        if (fbItems.length > 0) recordRecentlySavedFirebaseJobs(fbItems);
        const rawSbItems =
          sbRes.status === 'fulfilled' ? (sbRes.value.items as Record<string, unknown>[]) : [];
        // Deduplicate Supabase rows that already appeared in the persistent Firebase prefix
        // on pages > 1 so scrolling never emits repeated IDs across page boundaries.
        const sbItems =
          page > 1
            ? rawSbItems.filter((it) => !persistentFbIdSet.has(String(it.id ?? '')))
            : rawSbItems;
        const extraDiscovery = discoveryItems.status === 'fulfilled' ? discoveryItems.value : [];
        if (fbRes.status === 'rejected') logError('recruitment.jobs.hybrid.firestore', fbRes.reason);
        if (sbRes.status === 'rejected') logError('recruitment.jobs.hybrid.supabase', sbRes.reason);
        const indiaFirst =
          market === 'india' ||
          Boolean(!location && !source && !company && !companyId && market !== 'all');
        const merged = mergeHybridJobItems(
          [...fbItems, ...pagePersistentFb],
          [...sbItems, ...extraDiscovery],
          sort,
          limit,
          indiaFirst,
          isDefaultHomeFeed,
          isDefaultHomeFeed,
        )
          .filter((item) =>
            market !== 'india'
              ? true
              : isIndiaEligibleLocation(String(item.country ?? ''), String(item.location ?? '')),
          )
          .map(hydrateCardFreshness);
        const fbTotal = fbRes.status === 'fulfilled' ? fbRes.value.total : 0;
        const sbTotal = sbRes.status === 'fulfilled' ? sbRes.value.total : 0;
        // Avoid double-counting jobs that are synced to BOTH Supabase public.jobs and persistentFb cache.
        // Page 1, page 2, and subsequent pages now derive total consistently from the unified catalog count.
        const combinedTotal = Math.max(fbTotal, sbTotal, persistentFbCount, merged.length);
        const sbHasMore =
          sbRes.status === 'fulfilled' &&
          (sbRes.value.nextCursor !== null || sbOffset + rawSbItems.length < sbTotal);
        // Never cache empty/degraded responses caused by upstream timeouts or errors.
        const anyFailed = fbRes.status === 'rejected' || sbRes.status === 'rejected';
        // Gracefully serve verified eligible persistent/Firestore jobs when Supabase times out
        // instead of crashing with HTTP 503; only fail if zero eligible results exist.
        if (merged.length === 0 && anyFailed) {
          throw new Error('HYBRID_UPSTREAM_UNAVAILABLE');
        }
        const filterTotalKey = JSON.stringify({ q, location, company, source, companyId, workMode, experience, employmentType, category, driveType, skill, market, remote });
        await hydratePersistentFilterTotals();
        if (sbRes.status === 'fulfilled' && combinedTotal > 0) {
          lastKnownCatalogTotals.set(filterTotalKey, { total: combinedTotal, updatedAt: Date.now() });
          savePersistentFilterTotal(filterTotalKey, combinedTotal);
        }
        const rememberedTotal = lastKnownCatalogTotals.get(filterTotalKey);
        const rememberedFresh =
          (rememberedTotal && Date.now() - rememberedTotal.updatedAt < 10 * 60_000 ? rememberedTotal.total : 0) ||
          getPersistentFilterTotal(filterTotalKey);
        const effectiveTotal =
          sbRes.status === 'rejected'
            ? Math.max(rememberedFresh, persistentFbCount, merged.length)
            : combinedTotal;
        return {
          payload: {
            items: merged,
            total: effectiveTotal,
            page,
            limit,
            ...(sbRes.status === 'rejected' ? { partial: true } : {}),
            nextCursor: sbHasMore || from + limit < effectiveTotal ? String(page + 1) : null,
          },
          cacheable: !anyFailed && merged.length > 0,
          partialCacheable: anyFailed && merged.length > 0,
        };
      };

      if (canCache) {
        const staleEntry = jobsListCache.get(cacheKey);
        let inflight = jobsListInflight.get(cacheKey);
        if (!inflight) {
          inflight = runHybrid()
            .then((r) => {
              if (r.cacheable) {
                if (jobsListCache.size >= JOBS_LIST_MAX_ENTRIES) {
                  const oldest = jobsListCache.keys().next().value;
                  if (oldest) jobsListCache.delete(oldest);
                }
                jobsListCache.set(cacheKey, { value: r.payload, expiresAt: Date.now() + JOBS_LIST_TTL_MS });
                savePersistentListSnapshot(cacheKey, r.payload);
              } else if (r.partialCacheable) {
                // Short 15s circuit-breaker cache prevents repeated 12s timeout storms
                // without overwriting durable persistent snapshots.
                jobsListCache.set(cacheKey, { value: r.payload, expiresAt: Date.now() + 15_000 });
              }
              return r.payload;
            })
            .finally(() => jobsListInflight.delete(cacheKey));
          jobsListInflight.set(cacheKey, inflight);
        }
        try {
          payload = await inflight;
          res.setHeader('X-Cache', 'MISS');
        } catch (hybridErr) {
          if (staleEntry && staleEntry.value && !hasExpiredItem(staleEntry.value, Date.now())) {
            res.setHeader('X-Cache', 'STALE');
            res.setHeader('X-Catalog-Provider', 'hybrid');
            res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=60');
            res.json(staleEntry.value);
            return;
          }
          await hydratePersistentCatalogCacheFromSupabase();
          const diskSnap = getPersistentListSnapshot(cacheKey);
          if (diskSnap) {
            res.setHeader('X-Cache', 'PERSISTENT_STALE');
            res.setHeader('X-Catalog-Provider', 'hybrid');
            res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=60');
            res.json(diskSnap);
            return;
          }
          throw hybridErr;
        }
      } else {
        payload = (await runHybrid()).payload;
      }
      res.setHeader('X-Catalog-Provider', 'hybrid');
      res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=180');
      res.json(payload);
      return;
    }
    if (canCache) {
      let inflight = jobsListInflight.get(cacheKey);
      if (!inflight) {
        inflight = runQuery().finally(() => jobsListInflight.delete(cacheKey));
        jobsListInflight.set(cacheKey, inflight);
      }
      payload = await inflight;
      if (jobsListCache.size >= JOBS_LIST_MAX_ENTRIES) {
        const oldest = jobsListCache.keys().next().value;
        if (oldest) jobsListCache.delete(oldest);
      }
      jobsListCache.set(cacheKey, { value: payload, expiresAt: Date.now() + JOBS_LIST_TTL_MS });
      res.setHeader('X-Cache', 'MISS');
    } else {
      payload = await runQuery();
    }
    res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=45');
    res.json(payload);
  } catch (err) {
    logError('recruitment.jobs.list', err);
    const status = err instanceof Error && err.message === 'HYBRID_UPSTREAM_UNAVAILABLE' ? 503 : 500;
    res.status(status).json({ error: 'Unable to load jobs right now. Please retry.' });
  }
});

const recentlyAddedCache = new Map<string, { value: Record<string, unknown>; expiresAt: number }>();

/**
 * Dedicated endpoint returning newly discovered published jobs across Firebase (via
 * persistent durable cache + live reads when budget allows) and Supabase, ordered strictly
 * by immutable `first_discovered_at DESC` within the 30-day freshness window.
 * Never derives from the Home 50 slice.
 */
recruitmentRouter.get('/jobs/recently-added', async (req, res) => {
  const page = Math.min(200, Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1));
  const limit = Math.min(50, Math.max(1, Number.parseInt(String(req.query.limit ?? '10'), 10) || 10));
  const market = typeof req.query.market === 'string' ? req.query.market.trim().toLowerCase() : 'india';
  const offset = (page - 1) * limit;
  const cacheKey = `${market}:${page}:${limit}`;
  syncCacheWithCatalogVersion();
  const hit = recentlyAddedCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now() && !hasExpiredItem(hit.value, Date.now())) {
    res.setHeader('X-Cache', 'HIT');
    res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=45');
    res.json(hit.value);
    return;
  }

  try {
    await hydratePersistentCatalogCacheFromSupabase();
    const nowIso = new Date().toISOString();
    const cutoffIso = new Date(Date.now() - MAX_JOB_AGE_DAYS * DAY_MS).toISOString();

    const fbItems = getPersistentRecentFirebaseJobs({ market: market === 'all' ? '' : market }).map(
      (card) => {
        const postedAt = typeof card.postedAt === 'string' ? card.postedAt : null;
        const firstDiscoveredAt =
          typeof card.firstDiscoveredAt === 'string' ? card.firstDiscoveredAt : null;
        const resolved = resolveFreshnessTimestamp(postedAt, firstDiscoveredAt);
        const companyName = normalizeCompanyDisplayName(card.companyName);
        const title = cleanJobTitle(card.title, companyName) ?? card.title;
        return {
          ...card,
          title,
          companyName: companyName || card.companyName,
          location: normalizeLocationDisplay(card.location) ?? card.location,
          country: normalizeCountryDisplay(card.country) ?? card.country,
          skills: normalizeSkillsList(card.skills),
          postedDateSource: resolved.source,
          freshnessBucket: getFreshnessBucket(postedAt, firstDiscoveredAt),
          addedLabel: formatAddedLabel(firstDiscoveredAt, postedAt),
        };
      },
    );

    let sbItems: Array<Record<string, unknown>> = [];
    let sbTotal = 0;
    let sbFailed = false;
    if (env.hasSupabasePublic) {
      try {
        const supabase = getSupabasePublicClient();
        // Fetch a slightly wider prefix window on page 1+ so combined Firebase + Supabase
        // sorting by `first_discovered_at DESC` stays accurate across ALL pagination pages.
        const sbRangeEnd = Math.min(offset + limit + Math.min(fbItems.length, 50) - 1, 999);
        let query = supabase
          .from('jobs')
          .select(CARD_COLUMNS, { count: 'estimated' })
          .eq('status', 'published')
          .or('apply_url_kind.eq.direct,apply_url_kind.is.null')
          .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
          .gte('first_discovered_at', cutoffIso)
          .order('first_discovered_at', { ascending: false, nullsFirst: false })
          .order('id')
          .range(Math.max(0, offset - Math.min(fbItems.length, offset)), sbRangeEnd);
        if (market === 'india') {
          query = query
            .neq('source_id', 'jobtech_sweden')
            .or('country.ilike.%india%,location.ilike.%india%');
        }
        const sbTimeoutMs = fbItems.length > 0 ? 2_500 : 6_000;
        const sbRes = await Promise.race([
          query,
          new Promise<{ data: null; count: null; error: { message: string } }>((resolve) =>
            setTimeout(() => resolve({ data: null, count: null, error: { message: 'sb_recent_timeout' } }), sbTimeoutMs),
          ),
        ]);
        if (!sbRes.error && Array.isArray(sbRes.data)) {
          sbItems = (sbRes.data as Array<Record<string, unknown>>).map((r) => mapJobCard(r));
          sbTotal = sbRes.count ?? sbItems.length;
        } else {
          sbFailed = true;
        }
      } catch (err) {
        sbFailed = true;
        logError('recruitment.jobs.recentlyAdded.supabase', err);
      }
    }

    // Deduplicate across Firebase-only persistent cache + Supabase rows preserving
    // job-identifying query parameters (`?id=`, `?gh_jid=`, `?jobId=`, etc.).
    const idToIdx = new Map<string, number>();
    const urlToIdx = new Map<string, number>();
    const combined: Array<Record<string, unknown>> = [];
    const pushUnique = (item: Record<string, unknown>) => {
      const verdict = evaluateJobEligibility(item);
      if (!verdict.eligible) return;
      const prio = verdict.applicationPriority;
      const id = String(item.id ?? '').trim();
      const url = canonicalJobUrlForDedup(typeof item.applyUrl === 'string' ? item.applyUrl : '');
      if (!id) return;
      const existingIdx = idToIdx.get(id) ?? (url ? urlToIdx.get(url) : undefined);
      if (existingIdx !== undefined) {
        if (prio < getApplicationUrlPriority(combined[existingIdx])) {
          combined[existingIdx] = {
            ...combined[existingIdx],
            applyUrl: item.applyUrl,
            applyUrlKind: item.applyUrlKind ?? 'direct',
            applyLabel: item.applyLabel ?? combined[existingIdx].applyLabel,
            jobDetailsUrl: item.jobDetailsUrl ?? combined[existingIdx].jobDetailsUrl,
          };
        }
        return;
      }
      const nextIdx = combined.length;
      idToIdx.set(id, nextIdx);
      if (url) urlToIdx.set(url, nextIdx);
      combined.push(item);
    };
    for (const item of [...fbItems, ...sbItems]) pushUnique(item);
    combined.sort(compareByFirstAddedDesc);

    const pageStart = page === 1 ? 0 : Math.min(combined.length, Math.min(offset, fbItems.length));
    const pageItems = combined.slice(pageStart, pageStart + limit);
    const enriched = await enrichJobCardsWithCompanyLogos(pageItems);
    const total = Math.max(sbTotal + fbItems.length, combined.length);
    const hasMore = sbFailed ? page === 1 : offset + enriched.length < total && enriched.length > 0;
    const payload = {
      items: enriched,
      total,
      page,
      limit,
      partial: sbFailed || undefined,
      nextCursor: hasMore ? String(page + 1) : null,
      orderedBy: 'first_discovered_at_desc',
    };
    if (enriched.length > 0) {
      if (recentlyAddedCache.size >= 30) {
        const oldest = recentlyAddedCache.keys().next().value;
        if (oldest) recentlyAddedCache.delete(oldest);
      }
      recentlyAddedCache.set(cacheKey, { value: payload, expiresAt: Date.now() + JOBS_LIST_TTL_MS });
    }
    res.setHeader('X-Cache', 'MISS');
    res.setHeader('X-Catalog-Provider', 'hybrid');
    res.setHeader('Cache-Control', 'public, max-age=15, stale-while-revalidate=45');
    res.json(payload);
  } catch (err) {
    logError('recruitment.jobs.recentlyAdded', err);
    res.status(503).json({ error: 'Unable to load recently added jobs right now. Please retry.' });
  }
});

recruitmentRouter.get('/jobs/:jobId', async (req, res) => {
  const jobId = req.params.jobId;
  if (!UUID_SCHEMA.safeParse(jobId).success) {
    res.status(404).json({ error: 'Job not found.' });
    return;
  }
  let upstreamTransientFailure = false;
  const qSnap = firestoreQuota.snapshot();
  const skipFirestoreDetail =
    firestoreQuota.isRemoteExhausted() ||
    qSnap.throttled ||
    (qSnap.readLimit > 0 && qSnap.reads / qSnap.readLimit >= 0.95);
  if (shouldUseFirestoreForCatalog()) {
    if (skipFirestoreDetail) {
      upstreamTransientFailure = true;
    } else {
      try {
        const doc = await getFirestoreJobById(jobId);
        if (doc && doc.status === 'published') {
          const expMs = doc.expires_at ? Date.parse(doc.expires_at) : NaN;
          if (!Number.isNaN(expMs) && expMs <= Date.now()) {
            res.status(404).json({ error: 'Job not found.' });
            return;
          }
          const card = mapJobCard(doc as unknown as Record<string, unknown>);
          recordRecentlySavedFirebaseJobs([card]);
          res.setHeader('X-Catalog-Provider', 'firebase');
          res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
          res.json(card);
          return;
        }
        if (doc && doc.status !== 'published') {
          res.status(404).json({ error: 'Job not found.' });
          return;
        }
      } catch (err) {
        upstreamTransientFailure = true;
        logError('recruitment.jobs.detail.firestore', err);
      }
    }
  }
  if (env.hasSupabasePublic) {
    try {
      const supabase = getSupabasePublicClient();
      const { data, error } = await supabase
        .from('jobs')
        .select(`${CARD_COLUMNS}, description_text`)
        .eq('id', jobId)
        .eq('status', 'published')
        .or(`expires_at.is.null,expires_at.gt.${new Date().toISOString()}`)
        .maybeSingle();
      if (error) {
        upstreamTransientFailure = true;
      } else if (data) {
        const card = mapJobCard(data as Record<string, unknown>);
        res.setHeader('X-Catalog-Provider', 'supabase');
        res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=300');
        res.json(card);
        return;
      }
    } catch (err) {
      upstreamTransientFailure = true;
      logError('recruitment.jobs.detail.supabase', err);
    }
  }
  // Resolve Firebase-only jobs durably from `mv_catalog_cache` when Firestore is quota-restricted
  // or Supabase does not hold the record — never misclassify active jobs as 404/expired.
  await hydratePersistentCatalogCacheFromSupabase();
  const cached = getPersistentJobById(jobId);
  if (cached) {
    const companyName = normalizeCompanyDisplayName(cached.companyName);
    const title = cleanJobTitle(cached.title, companyName) ?? cached.title;
    res.setHeader('X-Catalog-Provider', 'hybrid');
    res.setHeader('X-Cache', 'PERSISTENT_DETAIL');
    res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=120');
    res.json({
      ...cached,
      title,
      companyName: companyName || cached.companyName,
      location: normalizeLocationDisplay(cached.location) ?? cached.location,
      country: normalizeCountryDisplay(cached.country) ?? cached.country,
      skills: normalizeSkillsList(cached.skills),
      addedLabel: formatAddedLabel(
        typeof cached.firstDiscoveredAt === 'string' ? cached.firstDiscoveredAt : null,
        typeof cached.postedAt === 'string' ? cached.postedAt : null,
      ),
    });
    return;
  }
  if (upstreamTransientFailure) {
    res.status(503).json({ error: 'Job details are temporarily unavailable. Please retry.' });
    return;
  }
  res.status(404).json({ error: 'Job not found.' });
  return;
  if (!env.hasSupabasePublic) {
    res.status(503).json({ error: 'Supabase is not configured.' });
    return;
  }
  const supabase = getSupabasePublicClient();
  const nowIso = new Date().toISOString();
  const { data, error } = await supabase
    .from('jobs')
    .select(`${CARD_COLUMNS}, description_text`)
    .eq('id', req.params.jobId)
    .eq('status', 'published')
    .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
    .maybeSingle();

  if (error) {
    res.status(500).json({ error: 'Unable to load job details.' });
    return;
  }
  if (!data) {
    res.status(404).json({ error: 'Job not found.' });
    return;
  }
  res.json(mapJobCard(data as Record<string, unknown>));
});

recruitmentRouter.get('/companies', async (req, res) => {
  syncCacheWithCatalogVersion();
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
  const page = Math.min(200, Math.max(1, Number.parseInt(String(req.query.page ?? '1'), 10) || 1));
  const limit = Math.min(50, Math.max(1, Number.parseInt(String(req.query.limit ?? '20'), 10) || 20));
  const includeInactive = req.query.includeInactive === 'true';
  const cacheKey = JSON.stringify({ q, page, limit, includeInactive });
  const cached = companiesListCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    res.setHeader('X-Cache', 'HIT');
    res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=180');
    res.json(cached.value);
    return;
  }

  if (shouldUseFirestoreForCatalog() && !firestoreQuota.isRemoteExhausted()) {
    try {
      const fb = await listFirestoreCompanies(q, page, limit);
      const payload = {
        items: fb.items.map((c) => ({
          id: c.id,
          name: c.name,
          website: c.website ?? undefined,
          careersUrl: c.careers_url ?? undefined,
          logoUrl: c.logo_url ?? null,
          logo_url: c.logo_url ?? null,
          industry: c.industry ?? undefined,
          location: c.location ?? undefined,
        })),
        total: fb.total,
        page: fb.page,
        limit: fb.limit,
        nextCursor: fb.nextCursor,
      };
      if (payload.items.length > 0) {
        if (companiesListCache.size >= COMPANIES_LIST_MAX_ENTRIES) {
          const oldest = companiesListCache.keys().next().value;
          if (oldest) companiesListCache.delete(oldest);
        }
        companiesListCache.set(cacheKey, { value: payload, expiresAt: Date.now() + COMPANIES_LIST_TTL_MS });
      }
      res.setHeader('X-Catalog-Provider', 'firebase');
      res.setHeader('X-Cache', 'MISS');
      res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=180');
      res.json(payload);
      return;
    } catch (err) {
      logError('recruitment.companies.list.firestore', err);
    }
  }
  if (!env.hasSupabasePublic) {
    res.json({ items: [], total: 0, page: 1, limit: 20, nextCursor: null });
    return;
  }
  const supabase = getSupabasePublicClient();
  const from = (page - 1) * limit;
  const to = from + limit - 1;

  if (includeInactive) {
    let allQuery = supabase
      .from('companies')
      .select('id, slug, name, website, careers_url, logo_url, industry, location', { count: 'exact' })
      .order('name', { ascending: true })
      .range(from, to);
    if (q) allQuery = allQuery.ilike('name', `%${escapeLike(q)}%`);
    const { data, count, error } = await allQuery;
    if (error) {
      res.status(503).json({ error: 'Unable to load companies right now. Please retry.' });
      return;
    }
    const payload = {
      items: (data ?? []).map((c) => ({
        id: String(c.id),
        name: c.name,
        website: c.website ?? undefined,
        careersUrl: c.careers_url ?? undefined,
        logoUrl: c.logo_url ?? undefined,
        industry: c.industry ?? undefined,
        location: c.location ?? undefined,
      })),
      total: count ?? 0,
      page,
      limit,
      nextCursor: count && to + 1 < count ? String(page + 1) : null,
    };
    res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=180');
    res.json(payload);
    return;
  }

  // Path 1: Fast indexed EXISTS RPC (zero sampling limit) when migration 0037 is applied.
  const rpcRes = await supabase.rpc('list_active_companies', {
    p_search: q,
    p_limit: limit,
    p_offset: from,
    p_max_age_days: MAX_JOB_AGE_DAYS,
  });

  let items: Array<Record<string, unknown>> = [];
  let total = 0;

  if (!rpcRes.error && Array.isArray(rpcRes.data)) {
    const rows = rpcRes.data as Array<Record<string, unknown>>;
    items = rows.map((c) => ({
      id: String(c.id),
      name: c.name,
      website: c.website ?? undefined,
      careersUrl: c.careers_url ?? undefined,
      logoUrl: c.logo_url ?? undefined,
      industry: c.industry ?? undefined,
      location: c.location ?? undefined,
    }));
    total = rows.length > 0 ? Number(rows[0].total_active ?? rows.length) : 0;
  } else {
    // Path 2: Full-table PostgREST INNER JOIN fallback (ZERO 1,000-row sampling limit).
    const nowMs = Date.now();
    const cutoffIso = new Date(nowMs - MAX_JOB_AGE_DAYS * DAY_MS).toISOString();
    const nowIso = new Date(nowMs).toISOString();
    let joinQuery = supabase
      .from('companies')
      .select('id, slug, name, website, careers_url, logo_url, industry, location, jobs!inner(id)', { count: 'exact' })
      .eq('jobs.status', 'published')
      .or('apply_url_kind.eq.direct,apply_url_kind.is.null', { referencedTable: 'jobs' })
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`, { referencedTable: 'jobs' })
      .gte('jobs.posted_at', cutoffIso)
      .limit(1, { referencedTable: 'jobs' })
      .order('name', { ascending: true })
      .range(from, to);
    if (q) joinQuery = joinQuery.ilike('name', `%${escapeLike(q)}%`);
    const { data, count, error } = await joinQuery;
    if (error) {
      logError('recruitment.companies.active_join', error);
      res.status(503).json({ error: 'Unable to load active companies right now. Please retry.' });
      return;
    }
    items = (data ?? []).map((c) => ({
      id: String(c.id),
      name: c.name,
      website: c.website ?? undefined,
      careersUrl: c.careers_url ?? undefined,
      logoUrl: c.logo_url ?? undefined,
      industry: c.industry ?? undefined,
      location: c.location ?? undefined,
    }));
    total = count ?? items.length;
  }

  const payload = {
    items,
    total,
    activeCount: total,
    page,
    limit,
    nextCursor: to + 1 < total ? String(page + 1) : null,
  };
  if (items.length > 0) {
    if (companiesListCache.size >= COMPANIES_LIST_MAX_ENTRIES) {
      const oldest = companiesListCache.keys().next().value;
      if (oldest) companiesListCache.delete(oldest);
    }
    companiesListCache.set(cacheKey, { value: payload, expiresAt: Date.now() + COMPANIES_LIST_TTL_MS });
  }
  res.setHeader('X-Cache', 'MISS');
  res.setHeader('Cache-Control', 'public, max-age=60, stale-while-revalidate=180');
  res.json(payload);
});

const BATCH_BRAND_SCHEMA = z.object({
  items: z
    .array(
      z.object({
        key: z.string().min(1).max(160),
        companyId: z.string().uuid().nullable().optional(),
        companyName: z.string().max(160).nullable().optional(),
        applyUrl: z.string().max(1024).nullable().optional(),
      }),
    )
    .max(50),
});

async function handleCompanyOverview(
  params: { companyId?: string | null; companyName?: string | null; applyUrl?: string | null; excludeJobId?: string | null },
  res: Response,
) {
  if (!env.hasSupabasePublic) {
    res.status(503).json({ error: 'Supabase is not configured.' });
    return;
  }
  try {
    const overview = await resolveCompanyOverview({
      companyId: params.companyId ?? null,
      companyName: params.companyName ?? null,
      applyUrl: params.applyUrl ?? null,
    });

    const db = getSupabasePublicClient();
    const nowIso = new Date().toISOString();
    let otherQuery = db
      .from('jobs')
      .select(CARD_COLUMNS, { count: 'estimated' })
      .eq('status', 'published')
      .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
      .order('posted_at', { ascending: false, nullsFirst: false })
      .limit(6);

    if (overview.id) {
      otherQuery = otherQuery.eq('company_id', overview.id);
    } else if (overview.name && overview.name !== 'Company') {
      otherQuery = otherQuery.ilike('company_name', escapeLike(overview.name));
    } else {
      res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
      res.json({ company: overview, otherJobs: [], activeJobsCount: 0 });
      return;
    }
    if (params.excludeJobId && UUID_SCHEMA.safeParse(params.excludeJobId).success) {
      otherQuery = otherQuery.neq('id', params.excludeJobId);
    }

    const { data: jobsData, count } = await otherQuery;
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
    res.json({
      company: overview,
      otherJobs: (jobsData ?? []).map((r) => mapJobCard(r as Record<string, unknown>)),
      activeJobsCount: typeof count === 'number' ? count : (jobsData?.length ?? 0),
    });
  } catch (err) {
    logError('recruitment.company.overview', err);
    res.status(500).json({ error: 'Unable to load company overview.' });
  }
}

recruitmentRouter.get('/fx-rates', async (_req, res) => {
  try {
    const snapshot = await loadFxRates();
    res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=43200');
    res.json(snapshot);
  } catch (err) {
    logError('recruitment.fxRates', err);
    res.status(503).json({ error: 'Exchange rates temporarily unavailable.' });
  }
});

recruitmentRouter.post('/companies/batch', async (req, res) => {
  const parsed = BATCH_BRAND_SCHEMA.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid company batch request.' });
    return;
  }
  if (!env.hasSupabasePublic) {
    res.json({ items: {} });
    return;
  }
  try {
    const items = await batchResolveCompanyBrands(parsed.data.items);
    res.setHeader('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600');
    res.json({ items });
  } catch (err) {
    logError('recruitment.companies.batch', err);
    res.status(500).json({ error: 'Unable to resolve company brands.' });
  }
});

recruitmentRouter.get('/company-overview', async (req, res) => {
  const rawId = typeof req.query.companyId === 'string' ? req.query.companyId.trim() : '';
  const companyId = UUID_SCHEMA.safeParse(rawId).success ? rawId : null;
  const companyName = typeof req.query.companyName === 'string' ? req.query.companyName.trim().slice(0, 160) : '';
  const applyUrl = typeof req.query.applyUrl === 'string' ? req.query.applyUrl.trim().slice(0, 1024) : '';
  const excludeJobId = typeof req.query.excludeJobId === 'string' ? req.query.excludeJobId.trim() : '';

  if (!companyId && !companyName && !applyUrl) {
    res.status(400).json({ error: 'Provide companyId, companyName, or applyUrl.' });
    return;
  }
  await handleCompanyOverview({ companyId, companyName, applyUrl, excludeJobId }, res);
});

recruitmentRouter.get('/companies/:companyId/overview', async (req, res) => {
  if (!UUID_SCHEMA.safeParse(req.params.companyId).success) {
    res.status(404).json({ error: 'Company not found.' });
    return;
  }
  const applyUrl = typeof req.query.applyUrl === 'string' ? req.query.applyUrl.trim().slice(0, 1024) : '';
  const excludeJobId = typeof req.query.excludeJobId === 'string' ? req.query.excludeJobId.trim() : '';
  await handleCompanyOverview({ companyId: req.params.companyId, applyUrl, excludeJobId }, res);
});

recruitmentRouter.get('/companies/:companyId', async (req, res) => {
  if (!UUID_SCHEMA.safeParse(req.params.companyId).success) {
    res.status(404).json({ error: 'Company not found.' });
    return;
  }
  if (shouldUseFirestoreForCatalog()) {
    try {
      const c = await getFirestoreCompanyById(req.params.companyId);
      if (c) {
        res.setHeader('X-Catalog-Provider', 'firebase');
        res.json({
          id: c.id,
          slug: c.slug,
          name: c.name,
          website: c.website,
          careers_url: c.careers_url,
          logo_url: c.logo_url,
          industry: c.industry,
          location: c.location,
        });
        return;
      }
    } catch (err) {
      logError('recruitment.companies.detail.firestore', err);
    }
  }
  if (!env.hasSupabasePublic) {
    res.status(503).json({ error: 'Supabase is not configured.' });
    return;
  }
  const supabase = getSupabasePublicClient();
  const { data, error } = await supabase
    .from('companies')
    .select('id, slug, name, website, careers_url, logo_url, industry, location')
    .eq('id', req.params.companyId)
    .maybeSingle();

  if (error) {
    res.status(500).json({ error: 'Unable to load company details.' });
    return;
  }
  if (!data) {
    res.status(404).json({ error: 'Company not found.' });
    return;
  }
  res.json(data);
});

recruitmentRouter.get('/suggestions', async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
  if (!q) {
    res.json([]);
    return;
  }
  if (shouldUseFirestoreForCatalog()) {
    try {
      const items = await getFirestoreSuggestions(q);
      res.setHeader('X-Catalog-Provider', 'firebase');
      res.json(items);
      return;
    } catch (err) {
      logError('recruitment.suggestions.firestore', err);
    }
  }
  if (!env.hasSupabasePublic) {
    res.json([]);
    return;
  }
  const key = q.toLowerCase();
  const cached = suggestionsCache.get(key);
  if (cached && cached.expiresAt > Date.now()) {
    res.setHeader('X-Cache', 'HIT');
    res.json(cached.value);
    return;
  }
  const supabase = getSupabasePublicClient();
  const nowIso = new Date().toISOString();
  const { data } = await supabase
    .from('jobs')
    .select('title')
    .eq('status', 'published')
    .or(`expires_at.is.null,expires_at.gt.${nowIso}`)
    .ilike('title', `%${escapeLike(q)}%`)
    .limit(10);

  const unique = Array.from(new Set((data ?? []).map((r) => String(r.title))));
  if (suggestionsCache.size >= SUGGESTIONS_MAX_ENTRIES) {
    const oldest = suggestionsCache.keys().next().value;
    if (oldest) suggestionsCache.delete(oldest);
  }
  suggestionsCache.set(key, { value: unique, expiresAt: Date.now() + SUGGESTIONS_TTL_MS });
  res.setHeader('X-Cache', 'MISS');
  res.json(unique);
});
