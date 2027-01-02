import { createHash, randomUUID } from 'node:crypto';
import {payColumns} from './salary.js';
import { keys } from './credentials.js';
import { boards, boardFor, revalidatePublishedJobs, verifier } from './urlVerifier.js';
import { emitScanLog } from './logStream.js';
import { MASTER_SOURCE_CATALOG } from './sourceCatalog.js';
import type { SupabaseClient } from '@supabase/supabase-js';

import { clearPublicJobsCache } from '../../routes/recruitment.routes.js';
import { getSupabaseAdminClient } from '../../lib/supabase.js';
import {
  fetchAtsBoard,
  fetchWorkdayBoardResumable,
  getWorkdayTenantCooldownUntil,
  type SupportedAtsType,
} from './adapters/ats.js';
import { sharedDiscoveryQueue } from './discoveryQueue.js';
import {
  API_KEY_SOURCE_IDS,
  fetchApiKeySource,
  type ApiKeySourceId,
} from './adapters/apiKeySources.js';
import {
  fetchCanadaAtom,
  fetchArbeitnow,
  fetchCryptoJobsList,
  fetchHackerNewsWhoIsHiring,
  fetchHimalayas,
  fetchHimalayasSearch,
  fetchJobicy,
  fetchJobspresso,
  fetchJobTechSweden,
  fetchNoDesk,
  fetchRemoteOk,
  fetchRemotive,
  fetchWeWorkRemotely,
  fetchWorkingNomads,
} from './adapters/zeroKey.js';
import { fetchDevsUnite } from './adapters/devsunite.js';
import {
  fetchIndependentLeadSource,
  INDEPENDENT_LEAD_SOURCE_IDS,
  type IndependentLeadSourceId,
} from './adapters/independentLeadSearch.js';
import { fetchLinkedInPublicJobs } from './adapters/linkedinPublicSearch.js';
import { fetchPanIndiaJobs } from './adapters/panIndiaDiscovery.js';
import {
  EXPANDED_NEW_ATS_BOARDS,
  EXPANDED_NEW_ATS_IDS,
  fetchExpandedNewAtsBoard,
  type ExpandedNewAtsType,
} from './adapters/expandedAts.js';
import { deduplicateJobs } from './dedup.js';
import {
  persistJobsToFirestorePrimary,
  shouldWriteToFirestoreIngestion,
  shouldWriteToSupabaseTransition,
} from '../catalog/firestoreIngestion.js';
import { flushFirestoreQuotaToLedger } from '../catalog/spillRecovery.js';
import {
  clearFirestoreCatalogCache,
  expireDueFirestoreJobs,
  listEnabledFirestoreAtsBoards,
  listFirestoreJobSources,
  recordFirestoreScanRun,
  shouldUseFirestoreForCatalog,
  type CatalogWriteAdapter,
} from '../catalog/catalogProvider.js';
import { firestoreQuota, getFirestoreDoc, setFirestoreDoc } from '../../lib/firestore.js';
import { runPlaywrightAdapter } from './playwrightWorker.js';
import type { NormalizedJob, RawJobCandidate } from './types.js';
import { validateAndNormalizeJobWithReason } from './validator.js';
import {
  extractRecruitmentEmails,
  extractRecruitmentPhones,
  resolveApplicationChannel,
} from '../jobDiscovery/companyContactExtractor.js';
import { extractDirectApplyLinkFromHtml } from '../jobDiscovery/directApplyExtractor.js';
import { resolveJobCompanyLogoFallback } from './companyLogos.js';
import { normalizeJobApplicationUrls } from './directApply.js';
import { resolveUniversalDestination } from './universalResolver.js';
import { resolveDirectApplyUrl } from './directApplyEngine.js';
import { classifyVacancyFromSignals } from './activeVacancyVerifier.js';

export interface ScanSummary {
  scanRunId: string | null;
  sourceId: string;
  status: 'completed' | 'failed';
  jobsFetched: number;
  jobsVerified?: number;
  jobsPublished?: number;
  jobsInserted: number;
  jobsUpdated: number;
  jobsExpired: number;
  jobsQueuedPending?: number;
  jobsFailed?: number;
  quotaBlocked?: boolean;
  errorCount: number;
  errors: string[];
}

const ZERO_KEY_FETCHERS: Record<string, () => Promise<RawJobCandidate[]>> = {
  jobbank_canada: fetchCanadaAtom,
  remotive: fetchRemotive,
  arbeitnow: fetchArbeitnow,
  himalayas: fetchHimalayas,
  himalayas_search: fetchHimalayasSearch,
  jobicy: fetchJobicy,
  remoteok: fetchRemoteOk,
  weworkremotely: fetchWeWorkRemotely,
  workingnomads: fetchWorkingNomads,
  hackernews: fetchHackerNewsWhoIsHiring,
  jobspresso: fetchJobspresso,
  nodesk: fetchNoDesk,
  devsunite: fetchDevsUnite,
  linkedin_public_search: async () => (await fetchLinkedInPublicJobs()).jobs,
  pan_india_discovery: async () => (await fetchPanIndiaJobs()).jobs,
  talentd: () => fetchIndependentLeadSource('talentd'),
  freshershunt: () => fetchIndependentLeadSource('freshershunt'),
  freshersvoice: () => fetchIndependentLeadSource('freshersvoice'),
  weekday: () => fetchIndependentLeadSource('weekday'),
  cryptojobslist: fetchCryptoJobsList,
  jobtech_sweden: fetchJobTechSweden,
};

export function supportedSource(id: string) {
  return (
    (id === 'jsearch' && process.env.APPROVED_API_SOURCES?.split(',').includes(id) === true) ||
    Object.hasOwn(ZERO_KEY_FETCHERS, id) ||
    API_KEY_SOURCE_IDS.includes(id as ApiKeySourceId) ||
    boards.some(([type]) => type === id) ||
    EXPANDED_NEW_ATS_IDS.has(id as ExpandedNewAtsType) ||
    id === 'company_careers_jsonld'
  );
}
const ATS_TYPES = new Set<SupportedAtsType>([
  'greenhouse',
  'lever',
  'ashby',
  'workable',
  'smartrecruiters',
  'workday',
  'recruitee',
  'personio',
  'breezy',
  'pinpoint',
  'jazzhr',
  'bamboohr',
  'dover',
  'rippling',
  'teamtailor',
  'manatal',
]);

function isRetryableError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === 'TimeoutError' ||
    err.name === 'AbortError' ||
    err.message === 'fetch failed' ||
    /HTTP (408|429|500|502|503|504)\b/i.test(err.message)
  );
}

async function withRetry<T>(
  fn: () => Promise<T>,
  retries = 2,
  baseDelayMs = 500,
  onRetry?: (attempt: number, delayMs: number, reason: string) => void,
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < retries && isRetryableError(err)) {
        const jitter = Math.floor(Math.random() * 250);
        const delayMs = baseDelayMs * 2 ** attempt + jitter;
        const reason = err instanceof Error ? err.message.slice(0, 80) : 'transient error';
        onRetry?.(attempt + 1, delayMs, reason);
        await new Promise((r) => setTimeout(r, delayMs));
      } else {
        throw err;
      }
    }
  }
  throw lastErr;
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'unknown-company'
  );
}

const priority = (j: RawJobCandidate) => {
  const postedMs = j.postedAt ? Date.parse(String(j.postedAt)) : NaN;
  const ageDays = Number.isFinite(postedMs) ? (Date.now() - postedMs) / 86_400_000 : Infinity;
  const freshness = ageDays <= 7 ? 2 : ageDays <= 30 ? 1 : 0;
  return (
    freshness +
    Number(j.remote || /remote/i.test(j.location || '')) +
    Number(/software|developer|data|cloud|devops|frontend|backend|cybersecurity/i.test(j.title || '')) +
    3 * Number(/india|bengaluru|bangalore|pune|mumbai|noida|gurugram|hyderabad|chennai|delhi|kolkata|, in$/i.test(j.location || '')) +
    2 * Number(/intern|entry.level|junior|off.campus|graduate|fresher/i.test(j.title || ''))
  );
};

export function isValidDynamicAtsJobUrl(sourceId: string, identifier: string, url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
    const slug = identifier.trim().toLowerCase();
    const host = u.hostname.toLowerCase();
    const p = u.pathname;
    switch (sourceId) {
      case 'greenhouse':
        return (
          (host === 'job-boards.greenhouse.io' || host === 'job-boards.eu.greenhouse.io' || host === 'boards.greenhouse.io') &&
          new RegExp(`^/${slug}/jobs/[0-9]+$`, 'i').test(p)
        );
      case 'lever':
        return host === 'jobs.lever.co' && new RegExp(`^/${slug}/[a-f0-9-]{36}(?:/apply)?$`, 'i').test(p);
      case 'ashby':
        return host === 'jobs.ashbyhq.com' && new RegExp(`^/${slug}/[a-f0-9-]{36}(?:/application)?$`, 'i').test(p);
      case 'workable':
        return host === 'apply.workable.com' && /^\/j\/[A-Z0-9]{10}$/i.test(p);
      case 'smartrecruiters':
        return host === 'jobs.smartrecruiters.com' && new RegExp(`^/${slug}/[0-9]{12,20}$`, 'i').test(p);
      case 'recruitee':
        return host === `${slug}.recruitee.com` && /^\/o\/[a-z0-9-]+$/i.test(p);
      case 'rippling':
        return host === 'ats.rippling.com' && new RegExp(`^/${slug}/jobs/[a-f0-9-]{36}$`, 'i').test(p);
      case 'breezy':
        return host === `${slug}.breezy.hr` && /^\/p\/[a-f0-9]+-[a-z0-9-]+$/i.test(p);
      case 'pinpoint':
        return host === `${slug}.pinpointhq.com` && /^\/en\/postings\/[a-f0-9-]{36}$/i.test(p);
      default:
        return false;
    }
  } catch {
    return false;
  }
}

export async function fetchRawFromSource(
  sourceId: string,
  config?: Record<string, unknown>,
  pageDone: (rows: number, rejected?: number) => Promise<void> = async () => {},
  consumeBoard?: (rows:RawJobCandidate[])=>Promise<void>,
): Promise<{ jobs: RawJobCandidate[]; errors: string[]; scanComplete?: boolean }> {
  if (!supportedSource(sourceId)) throw Error('Source has no authorized adapter');
  if(sourceId==='company_careers_jsonld'&&!process.env.APPROVED_EMPLOYER_ORIGINS?.trim())throw Error('Employer allowlist missing');
  if (sourceId === 'jsearch') {
    const { RAPIDAPI_KEY: credential } = await keys(sourceId);
    if (!credential) throw Error('Configure JSearch credentials');
    const jobs: RawJobCandidate[] = [];
    for (let page = 1; page <= Math.min(5, Number(config?.maxPages || 1)); page++) {
      const url = new URL('https://jsearch.p.rapidapi.com/search');
      url.search = new URLSearchParams({
        query: 'intern OR fresher OR graduate OR off-campus in India',
        country: 'in',
        page: String(page),
        num_pages: '1',
        date_posted: 'week',
      }).toString();
      const r = await fetch(url, {
        redirect: 'error',
        headers: { 'x-rapidapi-key': credential, 'x-rapidapi-host': 'jsearch.p.rapidapi.com' },
        signal: AbortSignal.timeout(15000),
      });
      if (!r.ok) throw Error('Partner job search HTTP ' + r.status);
      const rows = ((await r.json()) as { data?: Record<string, string>[] }).data;
      await pageDone(rows?.length || 0);
      if (!rows?.length) break;
      for (const row of rows)
        jobs.push({
          sourceId,
          companyName: row.employer_name,
          externalId: row.job_id,
          title: row.job_title,
          location: row.job_city,
          applyUrl: row.job_apply_link,
          descriptionText: row.job_description,
        });
    }
    return { jobs, errors: [] };
  }
  const zeroKey = ZERO_KEY_FETCHERS[sourceId];
  if (zeroKey) {
    const jobs = await withRetry(zeroKey);
    await pageDone(jobs.length);
    return { jobs, errors: [] };
  }

  if (API_KEY_SOURCE_IDS.includes(sourceId as ApiKeySourceId)) {
    const jobs = await withRetry(() => fetchApiKeySource(sourceId as ApiKeySourceId));
    await pageDone(jobs.length);
    return { jobs, errors: [] };
  }

  if (EXPANDED_NEW_ATS_IDS.has(sourceId as ExpandedNewAtsType)) {
    const rawBoards = Array.isArray(config?.boards) ? config.boards : [];
    const defaultBoards = EXPANDED_NEW_ATS_BOARDS.filter((b) => b.sourceId === sourceId);
    const merged = new Map<string, { sourceId: ExpandedNewAtsType; identifier: string; companyName: string }>();
    for (const b of defaultBoards) merged.set(b.identifier, { ...b });
    for (const entry of rawBoards) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as { identifier?: unknown; companyName?: unknown };
      const identifier = typeof obj.identifier === 'string' ? obj.identifier.trim() : '';
      const approved = defaultBoards.find((b) => b.identifier === identifier);
      if (approved) merged.set(approved.identifier, approved);
    }
    const jobs: RawJobCandidate[] = [];
    const errors: string[] = [];
    for (const target of merged.values()) {
      try {
        const boardJobs = await withRetry(() => fetchExpandedNewAtsBoard(target));
        jobs.push(...boardJobs);
        await pageDone(boardJobs.length);
      } catch (err) {
        errors.push(`${sourceId}/${target.identifier}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return { jobs, errors };
  }

  if (ATS_TYPES.has(sourceId as SupportedAtsType)) {
    const rawBoards = [...(Array.isArray(config?.boards) ? config.boards : [])];
    for (const [type, identifier, companyName] of boards)
      if (type === sourceId && !rawBoards.some((b) => b?.identifier === identifier))
        rawBoards.push({ identifier, companyName });
    // Dynamically include newly discovered & verified ATS boards from Firestore (no redeploy needed)
    const dynamicBoards = await loadDynamicAtsBoards(sourceId);
    for (const dbBoard of dynamicBoards) {
      if (!rawBoards.some((b) => b?.identifier === dbBoard.identifier)) {
        rawBoards.push(dbBoard);
      }
    }
    const jobs: RawJobCandidate[] = [];
    const errors: string[] = [];
    const validTargets: Array<{ identifier: string; companyName: string }> = [];

    for (const entry of rawBoards) {
      if (!entry || typeof entry !== 'object') continue;
      const obj = entry as { identifier?: unknown; companyName?: unknown };
      const identifier = typeof obj.identifier === 'string' ? obj.identifier.trim() : '';
      const verifiedBoard = boards.find(([type, slug]) => type === sourceId && slug === identifier);
      if (verifiedBoard) {
        validTargets.push({ identifier, companyName: verifiedBoard[2] });
        continue;
      }
      const dynamicMatch = dynamicBoards.find((d) => d.identifier === identifier);
      if (dynamicMatch) {
        validTargets.push(dynamicMatch);
      }
    }

    // On Render Free Tier, rotate large ATS registries (e.g. 390 Greenhouse boards) in resumable
    // batches with a persistent Firestore checkpoint so RSS stays well under 512MB.
    let activeTargets = validTargets;
    let partialBatch = false;
    const isRender = Boolean(process.env.RENDER_GIT_COMMIT || process.env.RENDER);
    const maxBoardsPerRun = Number.parseInt(process.env.ATS_MAX_BOARDS_PER_RUN ?? '', 10) || (isRender ? 25 : 0);
    if (maxBoardsPerRun > 0 && validTargets.length > maxBoardsPerRun) {
      const cpDoc = await getFirestoreDoc<{ cursor?: number }>('sync_checkpoints', `ats_${sourceId}`).catch(() => null);
      const start =
        typeof cpDoc?.data?.cursor === 'number' && cpDoc.data.cursor >= 0 && cpDoc.data.cursor < validTargets.length
          ? cpDoc.data.cursor
          : 0;
      activeTargets = validTargets.slice(start, start + maxBoardsPerRun);
      const nextCursor = start + activeTargets.length >= validTargets.length ? 0 : start + activeTargets.length;
      partialBatch = true;
      await setFirestoreDoc('sync_checkpoints', `ats_${sourceId}`, {
        sourceId,
        cursor: nextCursor,
        totalBoards: validTargets.length,
        batchSize: activeTargets.length,
        lastRunAt: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }).catch(() => {});
    }

    // Adaptive parallel ATS board fetching. Keep workday & jazzhr sequential to avoid HTTP 429s.
    const envConcurrency = Number.parseInt(process.env.ATS_BOARD_CONCURRENCY ?? '', 10);
    const defaultConcurrency = isRender ? 3 : 10;
    const baseConcurrency =
      sourceId === 'jazzhr' || sourceId === 'workday'
        ? 1
        : Number.isFinite(envConcurrency) && envConcurrency >= 1
          ? Math.min(20, envConcurrency)
          : defaultConcurrency;
    const qSnap = firestoreQuota.snapshot();
    const pressureHigh = qSnap.readPct >= 80 || qSnap.writePct >= 80;
    const BOARD_CONCURRENCY = pressureHigh ? Math.max(1, Math.floor(baseConcurrency / 2)) : baseConcurrency;
    const BATCH_GAP_MS = sourceId === 'workday' ? 500 : pressureHigh ? 250 : 40;
    let scanComplete = !partialBatch;
    for (let i = 0; i < activeTargets.length; i += BOARD_CONCURRENCY) {
      if (i) await new Promise((resolve) => setTimeout(resolve, BATCH_GAP_MS));
      const batch = activeTargets.slice(i, i + BOARD_CONCURRENCY);
      await Promise.all(
        batch.map(async ({ identifier, companyName }) => {
          try {
            let boardJobs: RawJobCandidate[];
            if (sourceId === 'workday') {
              const cdKey = `workday:${identifier}`;
              if (getWorkdayTenantCooldownUntil(identifier) || sharedDiscoveryQueue.isDomainCoolingDown(cdKey)) {
                scanComplete = false;
                return;
              }
              const wdRes = await fetchWorkdayBoardResumable(identifier, companyName);
              boardJobs = wdRes.jobs;
              if (!wdRes.complete) scanComplete = false;
              if (wdRes.rateLimited) {
                sharedDiscoveryQueue.setDomainCooldown(cdKey, 15 * 60 * 1000);
              }
            } else {
              boardJobs = await withRetry(
                () =>
                  fetchAtsBoard({
                    atsType: sourceId as SupportedAtsType,
                    identifier,
                    companyName,
                  }),
                2,
                500,
              );
            }
            let invalid = 0;
            const isDynamicTarget =
              !boards.some(([type, slug]) => type === sourceId && slug === identifier) &&
              dynamicBoards.some((d) => d.identifier === identifier);
            const accepted = boardJobs.filter((j) => {
                const verified = boardFor(sourceId, j.companyName || '', j.applyUrl || '');
                if (verified?.[1] === identifier) return true;
                if (isDynamicTarget && isValidDynamicAtsJobUrl(sourceId, identifier, j.applyUrl || '')) return true;
                invalid++;
                return false;
              });
            if(consumeBoard) await consumeBoard(accepted.sort((a,b)=>priority(b)-priority(a)));
            else jobs.push(...accepted);
            await pageDone(boardJobs.length, invalid);
          } catch (err) {
            scanComplete = false;
            errors.push(`${sourceId}/${identifier}: ${err instanceof Error ? err.message : String(err)}`);
          }
        }),
      );
    }
    jobs.sort((a, b) => priority(b) - priority(a));
    sharedDiscoveryQueue.flush();
    return { jobs, errors, scanComplete };
  }
  if (sourceId === 'company_careers_jsonld') {
    const rawUrls = Array.isArray(config?.urls) ? config.urls : [];
    const jobs: RawJobCandidate[] = [];
    const errors: string[] = [];
    if(!rawUrls.length)throw Error('Configure an authorized employer URL first');
    for (const entry of rawUrls.slice(0, 5)) {
      const targetUrl = typeof entry === 'string' ? entry.trim() : '';
      if (!targetUrl) continue;
      try {
        jobs.push(
          ...(await runPlaywrightAdapter({
            sourceId,
            targetUrl,
            onPage: count => pageDone(count),
            maxPages: Number(config?.maxPages || 5),
          })),
        );
      } catch (err) {
        errors.push(err instanceof Error && err.name==='PortalError' ? err.message : 'Employer browser failed. Check approved origin, session and Chromium installation.');
      }
    }
    return { jobs, errors };
  }

  throw new Error(`Unsupported source adapter: ${sourceId}`);
}

async function upsertCompany(admin: SupabaseClient, job: NormalizedJob): Promise<string | null> {
  const slug = slugify(job.companyName);
  const { data, error } = await admin
    .from('companies')
    .upsert(
      {
        slug,
        name: job.companyName,
        location: job.location,
      },
      { onConflict: 'slug', ignoreDuplicates: false },
    )
    .select('id')
    .single();
  if (error || !data) return null;
  return String(data.id);
}

export async function refreshInBatches(ids:string[], write:(ids:string[])=>Promise<{error:{code:string;message:string}|null;count:number}>,depth=0):Promise<{updated:number;errors:string[]}>{
  if(!ids.length)return {updated:0,errors:[]};
  const result=await write(ids);
  if(!result.error)return {updated:result.count,errors:[]};
  if(['57014','55P03','40001','40P01'].includes(result.error.code)){
    if(ids.length===1){
      if(depth<3){
        await new Promise(resolve=>setTimeout(resolve,400*(depth+1)));
        return refreshInBatches(ids,write,depth+1);
      }
    }else if(depth<6){
      await new Promise(resolve=>setTimeout(resolve,250*(depth+1)));
      const mid=Math.ceil(ids.length/2);
      const left=await refreshInBatches(ids.slice(0,mid),write,depth+1);
      const right=await refreshInBatches(ids.slice(mid),write,depth+1);
      return {updated:left.updated+right.updated,errors:[...left.errors,...right.errors]};
    }
  }
  return {updated:0,errors:['Batch refresh: '+result.error.message]};
}

export async function persistJobs(
  admin: SupabaseClient,
  jobs: NormalizedJob[],
): Promise<{ inserted: number; updated: number; skipped: number; errors: string[] }> {
  let skipped = 0;
  let inserted = 0;
  let updated = 0;
  const errors: string[] = [];

  if (jobs.length === 0) return { inserted, updated, skipped, errors };

  // 1. Batch-upsert unique companies in one roundtrip (preserving existing logo_url/website/careers_url when already set)
  const uniqueCompanies = new Map<
    string,
    { slug: string; name: string; location: string | null; logo_url?: string; website?: string; careers_url?: string }
  >();
  for (const job of jobs) {
    const slug = slugify(job.companyName);
    const resolvedLogo = resolveJobCompanyLogoFallback(job.companyLogoUrl, job.applyUrl);
    const existingEntry = uniqueCompanies.get(slug);
    if (!existingEntry) {
      uniqueCompanies.set(slug, {
        slug,
        name: job.companyName,
        location: job.location,
        ...(resolvedLogo ? { logo_url: resolvedLogo } : {}),
        ...(job.companyWebsiteUrl ? { website: job.companyWebsiteUrl } : {}),
        ...(job.companyCareersUrl ? { careers_url: job.companyCareersUrl } : {}),
      });
    } else {
      if (!existingEntry.logo_url && resolvedLogo) existingEntry.logo_url = resolvedLogo;
      if (!existingEntry.website && job.companyWebsiteUrl) existingEntry.website = job.companyWebsiteUrl;
      if (!existingEntry.careers_url && job.companyCareersUrl) existingEntry.careers_url = job.companyCareersUrl;
    }
  }
  const companyMap = new Map<string, string>();
  const companyRows = Array.from(uniqueCompanies.values());
  for (let i = 0; i < companyRows.length; i += 100) {
    const chunk = companyRows.slice(i, i + 100);
    const { data, error } = await admin
      .from('companies')
      .upsert(chunk, { onConflict: 'slug', ignoreDuplicates: true })
      .select('id, slug');
    if (error) {
      errors.push(`companies batch: ${error.message}`);
    } else {
      for (const row of data ?? []) companyMap.set(String(row.slug), String(row.id));
      const missing=chunk.filter(row=>!companyMap.has(row.slug)).map(row=>row.slug);
      if(missing.length){
        const existing=await admin.from('companies').select('id,slug,logo_url,website,careers_url').in('slug',missing);
        if(existing.error)throw Error('Company lookup failed');
        const backfills: Array<{ id: string; patch: Record<string, string> }> = [];
        for(const row of existing.data){
          companyMap.set(row.slug,row.id);
          const candidate = uniqueCompanies.get(row.slug);
          const patch: Record<string, string> = {};
          if((!row.logo_url || !String(row.logo_url).trim()) && candidate?.logo_url) patch.logo_url = candidate.logo_url;
          if((!row.website || !String(row.website).trim()) && candidate?.website) patch.website = candidate.website;
          if((!row.careers_url || !String(row.careers_url).trim()) && candidate?.careers_url) patch.careers_url = candidate.careers_url;
          if(Object.keys(patch).length) backfills.push({ id: String(row.id), patch });
        }
        for (let b = 0; b < backfills.length; b += 10) {
          await Promise.all(
            backfills.slice(b, b + 10).map((item) =>
              admin.from('companies').update(item.patch).eq('id', item.id),
            ),
          );
        }
      }
    }
  }

  // 2. Bulk-load existing jobs matching incoming fingerprints or canonical_keys
  type ExistingEntry = {
    id: string;
    sources: unknown[];
    skills: string[];
    salary: string | null;
    seen: string;
    status: string | null;
    expiresAt: string | null;
  };
  const existingByFp = new Map<string, ExistingEntry>();
  const existingByCanonical = new Map<string, ExistingEntry>();

  const fps = jobs.map((j) => j.fingerprint);
  const cks = Array.from(new Set(jobs.map((j) => j.canonicalKey)));

  for (let i = 0; i < fps.length; i += 200) {
    const { data, error } = await admin
      .from('jobs')
      .select('id, fingerprint, canonical_key, sources, skills,salary_text,last_seen_at,status,expires_at')
      .in('fingerprint', fps.slice(i, i + 200));
    if (error) throw Error('Posting lookup failed. Retry before inserting.');
    for (const r of data ?? []) {
      const entry: ExistingEntry = {
        id: String(r.id),
        seen: r.last_seen_at,
        salary: r.salary_text,
        status: typeof r.status === 'string' ? r.status : null,
        expiresAt: typeof r.expires_at === 'string' ? r.expires_at : null,
        sources: Array.isArray(r.sources) ? r.sources : [],
        skills: Array.isArray(r.skills) ? r.skills : [],
      };
      existingByFp.set(String(r.fingerprint), entry);
      existingByCanonical.set(String(r.canonical_key), entry);
    }
  }

  for (let i = 0; i < cks.length; i += 200) {
    const { data, error } = await admin
      .from('jobs')
      .select('id, fingerprint, canonical_key, sources, skills,salary_text,last_seen_at,status,expires_at')
      .in('canonical_key', cks.slice(i, i + 200));
    if (error) throw Error('Posting lookup failed. Retry before inserting.');
    for (const r of data ?? []) {
      const entry: ExistingEntry = {
        id: String(r.id),
        seen: r.last_seen_at,
        salary: r.salary_text,
        status: typeof r.status === 'string' ? r.status : null,
        expiresAt: typeof r.expires_at === 'string' ? r.expires_at : null,
        sources: Array.isArray(r.sources) ? r.sources : [],
        skills: Array.isArray(r.skills) ? r.skills : [],
      };
      existingByCanonical.set(String(r.canonical_key), entry);
    }
  }

  // 3. Separate inserts vs updates
  // Refresh unchanged postings in bounded groups without rewriting user-curated fields.
  const touches=new Set<string>();
  const toInsert: Record<string, unknown>[] = [];
  const seenInsertFp = new Set<string>();
  const toUpdate: Array<{ id: string; patch: Record<string, unknown> }> = [];
  const intelQueue: Array<{ fingerprint: string; skills: string[]; postedAt: string | null }> = [];

  const nowMs = Date.now();
  for (const job of jobs) {
    // Never insert or republish jobs whose verified UTC expiry timestamp has passed.
    if (job.expiresAt && !Number.isNaN(Date.parse(job.expiresAt)) && Date.parse(job.expiresAt) <= nowMs) {
      skipped++;
      continue;
    }
    const existing = existingByFp.get(job.fingerprint) ?? existingByCanonical.get(job.canonicalKey);
    if (existing) {
      // Never republish or refresh last_seen_at on already-expired or hidden rows.
      if (
        existing.status === 'expired' ||
        existing.status === 'hidden' ||
        (existing.expiresAt && !Number.isNaN(Date.parse(existing.expiresAt)) && Date.parse(existing.expiresAt) <= nowMs)
      ) {
        skipped++;
        continue;
      }
      const pay=existing.salary ? {salary_text:null} : payColumns(job);
      // Skip redundant last_seen_at churn for unchanged published rows seen within 24h
      // (cuts ashby/smartrecruiters write volume by ~10x without dropping new fields or expiry updates).
      if (!pay.salary_text &&
        !job.expiresAt &&
        Date.parse(existing.seen) > Date.now() - 24 * 3600000 &&
        existing.sources.some((x) => (x as { applyUrl: string }).applyUrl === job.applyUrl)
      ) {
        skipped++;
        continue;
      }
      const seen = new Set(
        existing.sources.map((s) => ((s as { applyUrl?: string }).applyUrl ?? '').toLowerCase()),
      );
      const mergedSources = [...existing.sources];
      for (const ref of job.sources) {
        if (!seen.has(ref.applyUrl.toLowerCase())) {
          mergedSources.push(ref);
          seen.add(ref.applyUrl.toLowerCase());
        }
      }
      const mergedSkills = Array.from(new Set([...existing.skills, ...job.skills])).slice(0, 30);
      if(mergedSources.length===existing.sources.length && mergedSkills.length===existing.skills.length && !job.expiresAt && !pay.salary_text){
        touches.add(existing.id);
        continue;
      }
      toUpdate.push({
        id: existing.id,
        patch: {
          last_seen_at: job.lastSeenAt,
          sources: mergedSources,
          skills: mergedSkills,
          ...(job.expiresAt ? {expires_at:job.expiresAt} : {}),
          ...(pay.salary_text ? pay : {}),
        },
      });
    } else {
      if (seenInsertFp.has(job.fingerprint)) {
        skipped++;
        continue;
      }
      seenInsertFp.add(job.fingerprint);
      const normUrls = normalizeJobApplicationUrls({
        applyUrl: job.applyUrl,
        jobDetailsUrl: job.jobDetailsUrl,
        companyWebsiteUrl: job.companyWebsiteUrl,
        companyCareersUrl: job.companyCareersUrl,
        sourceId: job.sourceId,
      });
      const extractedFromDesc =
        normUrls.applyUrlKind !== 'direct' && job.descriptionText
          ? extractDirectApplyLinkFromHtml(job.descriptionText)
          : null;
      const candidateApplyUrl = extractedFromDesc ?? normUrls.applyUrl;
      const candidateDirect =
        normUrls.applyUrlKind === 'direct' ||
        Boolean(extractedFromDesc && /^https?:\/\//i.test(extractedFromDesc));
      const resolvedDest = resolveUniversalDestination({
        officialEmployerUrl: candidateDirect ? candidateApplyUrl : null,
        atsUrl: candidateDirect ? candidateApplyUrl : null,
        originalSourceUrl: job.applyUrl,
        sourceId: job.sourceId,
      });
      const verifiedDirect =
        Boolean(resolvedDest.selectedUrl) &&
        (resolvedDest.destinationType === 'official_direct_apply' ||
          resolvedDest.destinationType === 'official_ats_apply');
      if (extractedFromDesc && verifiedDirect) {
        console.log(`[jobDiscovery.directApplyExtractor] ${job.companyName} - ${job.title} -> ${resolvedDest.selectedUrl}`);
      }
      const isAtsFeed =
        ATS_TYPES.has(job.sourceId as SupportedAtsType) ||
        EXPANDED_NEW_ATS_IDS.has(job.sourceId as ExpandedNewAtsType);
      const contactEmails = !verifiedDirect ? extractRecruitmentEmails(job.descriptionText) : [];
      const contactPhones = !verifiedDirect && !contactEmails.length ? extractRecruitmentPhones(job.descriptionText) : [];
      let upgradedUrl = verifiedDirect ? resolvedDest.selectedUrl : null;
      let upgradedLiUrl = resolvedDest.destinationType === 'linkedin_exact_job' ? resolvedDest.selectedUrl : null;
      // Automatically invoke unified 6-tier engine (local ATS index -> Gemini grounding -> Exa/Tavily -> LinkedIn -> forms/HR, Groq-validated)
      // when a non-ATS job lacks a verified direct URL.
      if (!upgradedUrl && !isAtsFeed && !contactEmails.length && !contactPhones.length) {
        const autoRes = await resolveDirectApplyUrl({
          companyName: job.companyName,
          title: job.title,
          location: job.location,
          skills: job.skills,
          experienceLevel: job.experienceLevel,
          sourceId: job.sourceId,
          originalApplyUrl: job.applyUrl,
          careersUrl: job.companyCareersUrl,
          descriptionText: job.descriptionText,
        }).catch(() => null);
        if (autoRes?.publishable && autoRes.url) {
          if (autoRes.priority === 4) upgradedLiUrl = autoRes.url;
          else upgradedUrl = autoRes.url;
        }
      }
      const appChannel = resolveApplicationChannel({
        officialOrAtsUrl: upgradedUrl,
        linkedinJobUrl: upgradedLiUrl,
        recruitmentEmail: contactEmails[0] ?? null,
        recruitmentPhone: contactPhones[0] ?? null,
      });
      if (!appChannel.shouldPublish) {
        console.log(`[resolveApplicationChannel] draft_retry: ${job.companyName} - ${job.title}`);
      }
      const vacancyEvidence = classifyVacancyFromSignals({
        sourceId: job.sourceId,
        applyUrl: appChannel.url ?? normUrls.applyUrl,
        expiresAt: job.expiresAt,
        presentInCompleteAtsFeed: isAtsFeed ? true : undefined,
        feedWasComplete: isAtsFeed ? true : undefined,
        nowMs,
      });
      toInsert.push({
        fingerprint: job.fingerprint,
        canonical_key: job.canonicalKey,
        company_id: companyMap.get(slugify(job.companyName)) ?? null,
        company_name: job.companyName,
        title: job.title,
        location: job.location,
        country: job.country,
        remote: job.remote,
        employment_type: job.employmentType,
        experience_level: job.experienceLevel,
        ...payColumns(job),
        // Lightweight hybrid architecture: keep full description_text solely in Firestore
        // when dual/transition syncing so Supabase stays ~87% smaller within Free Tier limits.
        description_text: shouldWriteToFirestoreIngestion() ? null : job.descriptionText,
        apply_url: appChannel.url ?? job.applyUrl,
        company_website_url: normUrls.companyWebsiteUrl,
        company_careers_url: normUrls.companyCareersUrl,
        job_details_url: normUrls.jobDetailsUrl ?? (verifiedDirect && resolvedDest.selectedUrl !== job.applyUrl ? job.applyUrl : null),
        apply_url_kind: appChannel.shouldPublish ? 'direct' : 'unavailable',
        vacancy_verification_evidence: vacancyEvidence,
        source_id: job.sourceId,
        sources: job.sources,
        skills: job.skills,
        status: appChannel.shouldPublish ? 'published' : 'draft',
        posted_at: job.postedAt,
        expires_at: job.expiresAt,
        last_seen_at: job.lastSeenAt,
      });
      intelQueue.push({ fingerprint: job.fingerprint, skills: job.skills, postedAt: job.postedAt });
    }
  }

  // 4. Batch insert new jobs + job_intelligence
  const intelByFp = new Map(intelQueue.map((i) => [i.fingerprint, i]));
  async function insertChunk(chunk: Record<string, unknown>[], depth = 0): Promise<void> {
    const { data, error } = await admin.from('jobs').insert(chunk).select('id, fingerprint, status');
    if ((error?.code === '57014' || error?.code === '23514') && chunk.length > 1 && depth < 10) {
      // On statement timeout (57014) or row-level check constraint violation (23514),
      // bisect the batch so a single invalid row never fails valid sibling rows.
      const middle = Math.ceil(chunk.length / 2);
      if (error.code === '57014') await new Promise(resolve => setTimeout(resolve, 400 * Math.min(depth + 1, 3)));
      await insertChunk(chunk.slice(0, middle), depth + 1);
      await insertChunk(chunk.slice(middle), depth + 1);
      return;
    }
    if (error?.code === '23514' && chunk.length === 1) {
      const bad = chunk[0];
      skipped++;
      errors.push(`jobs insert skipped (${String(bad.source_id ?? 'unknown')}/${String(bad.company_name ?? '')}): ${error.message}`);
      return;
    }
    if (error) {
      errors.push(`jobs insert batch: ${error.message}`);
    } else {
      const rows = data ?? [];
      inserted += rows.filter(r => r.status === 'published').length;
      skipped += rows.filter(r => r.status !== 'published').length;
      if ((shouldUseFirestoreForCatalog() || shouldWriteToFirestoreIngestion()) && rows.length > 0) {
        const byFp = new Map(chunk.map((c) => [String(c.fingerprint), c]));
        const idByFp = new Map<string, string>();
        for (const r of rows) {
          if (r.status === 'published') idByFp.set(String(r.fingerprint), String(r.id));
        }
        const rawJobs = Array.from(idByFp.keys())
          .map((fp) => byFp.get(fp))
          .filter((x): x is Record<string, unknown> => Boolean(x))
          .map((src) => ({
            sourceId: String(src.source_id ?? 'unknown'),
            companyName: String(src.company_name ?? ''),
            title: String(src.title ?? ''),
            location: typeof src.location === 'string' ? src.location : null,
            country: typeof src.country === 'string' ? src.country : null,
            remote: Boolean(src.remote),
            employmentType: typeof src.employment_type === 'string' ? src.employment_type : null,
            experienceLevel: typeof src.experience_level === 'string' ? src.experience_level : null,
            salaryText: typeof src.salary_text === 'string' ? src.salary_text : null,
            descriptionText: typeof src.description_text === 'string' ? src.description_text : null,
            applyUrl: String(src.apply_url ?? ''),
            jobDetailsUrl: typeof src.job_details_url === 'string' ? src.job_details_url : null,
            companyWebsiteUrl: typeof src.company_website_url === 'string' ? src.company_website_url : null,
            companyCareersUrl: typeof src.company_careers_url === 'string' ? src.company_careers_url : null,
            skills: Array.isArray(src.skills) ? src.skills.map(String) : [],
            postedAt: typeof src.posted_at === 'string' ? src.posted_at : null,
            expiresAt: typeof src.expires_at === 'string' ? src.expires_at : null,
            lastSeenAt: String(src.last_seen_at ?? new Date().toISOString()),
            fingerprint: String(src.fingerprint),
            canonicalKey: String(src.canonical_key ?? src.fingerprint),
            sources: Array.isArray(src.sources) ? (src.sources as NormalizedJob['sources']) : [],
          })) as NormalizedJob[];
        if (rawJobs.length) {
          void persistJobsToFirestorePrimary(rawJobs, { existingIdByFingerprint: idByFp }).catch((fsErr) => {
            console.warn('[firestore-ingestion] batch sync skipped:', fsErr instanceof Error ? fsErr.message : String(fsErr));
          });
        }
      }
      const intelRows = rows.map((r) => {
        const meta = intelByFp.get(String(r.fingerprint));
        return {
          job_id: r.id,
          normalized_skills: (meta?.skills ?? []).map((s) => s.toLowerCase()),
          freshness_score: meta?.postedAt ? 1.0 : 0.7,
        };
      });
      if (intelRows.length > 0) {
        const { error: iErr } = await admin
          .from('job_intelligence')
          .upsert(intelRows, { onConflict: 'job_id' });
        if (iErr) errors.push(`intelligence batch: ${iErr.message}`);
      }
    }
  }

  for (let i = 0; i < toInsert.length; i += 25) {
    await insertChunk(toInsert.slice(i, i + 25));
  }

  // Collapse repeated IDs before writing to avoid concurrent row locks.
  const unique = new Map<string, Record<string, unknown>>();
  for (const { id, patch } of toUpdate) {
    const prev = unique.get(id);
    if (prev) {
      const refs = [...(prev.sources as { applyUrl: string }[]), ...(patch.sources as { applyUrl: string }[])];
      patch.sources = [...new Map(refs.map(ref => [ref.applyUrl.toLowerCase(), ref])).values()];
      patch.skills = [...new Set([...(prev.skills as string[]), ...(patch.skills as string[])])].slice(0, 30);
    }
    unique.set(id, patch);
  }
  const onlyTouch=[...touches].filter(id=>!unique.has(id));
  const seenAt=new Date().toISOString();
  for(let i=0;i<onlyTouch.length;i+=50){
    const result=await refreshInBatches(onlyTouch.slice(i,i+50),async ids=>{
      const {data,error}=await admin.from('jobs').update({last_seen_at:seenAt}).in('id',ids).select('id');
      return {error,count:data?.length||0};
    });
    updated+=result.updated;
    errors.push(...result.errors);
  }
  const writes = [...unique];
  // Lower concurrency (3 instead of 8) and add backoff retries to avoid free-tier Postgres 57014 timeouts
  // during large batch updates (e.g. Himalayas ~400 rows).
  for (let i = 0; i < writes.length; i += 3) {
    await Promise.all(writes.slice(i, i + 3).map(async ([id, patch]) => {
      for (let attempt = 0; ; attempt++) {
        const { error } = await admin.from('jobs').update(patch).eq('id', id);
        if (!error) { updated++; return; }
        if (attempt >= 4 || !['57014', '40001', '40P01', '55P03'].includes(error.code)) {
          errors.push('job update: ' + error.message);
          return;
        }
        await new Promise(resolve => setTimeout(resolve, 600 * 2 ** attempt + Math.random() * 300));
      }
    }));
  }

  return { inserted, updated, skipped, errors };
}

export async function runExpirySweep(sourceId?: string): Promise<number> {
  let firestoreExpired = 0;
  if (shouldWriteToFirestoreIngestion()) {
    try {
      firestoreExpired = await expireDueFirestoreJobs();
    } catch {
      // Non-fatal: continue to transition sweep if available
    }
  }
  const admin = getSupabaseAdminClient();
  if (!admin) return firestoreExpired;

  const nowIso = new Date().toISOString();
  const staleCutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

  const queryDate = admin
    .from('jobs')
    .update({ status: 'expired' })
    .eq('status', 'published')
    .lte('expires_at', nowIso);

  const queryStale = admin
    .from('jobs')
    .update({ status: 'expired' })
    .eq('status', 'published')
    .lt('last_seen_at', staleCutoff);

  const expire = async (q: typeof queryDate) => {
    const { data, error } = await (sourceId ? q.eq('source_id', sourceId) : q).select('id');
    if (error) throw Error('Expiry check unavailable');
    return data;
  };
  try {
    const expiredByDate = await expire(queryDate);
    const expiredByStale = await expire(queryStale);
    return firestoreExpired + (expiredByDate?.length ?? 0) + (expiredByStale?.length ?? 0);
  } catch (err) {
    if (shouldWriteToFirestoreIngestion()) return firestoreExpired;
    throw err;
  }
}

export async function scanOnceFirestoreOnly(
  sourceId: string,
  options?: {
    sourceConfig?: Record<string, unknown>;
    fetchRows?: () => Promise<{ jobs: RawJobCandidate[]; errors: string[]; scanComplete?: boolean }>;
    adapter?: CatalogWriteAdapter;
    skipMetadataWrites?: boolean;
    recordSupabaseMeta?: boolean;
  },
): Promise<ScanSummary> {
  const admin = options?.recordSupabaseMeta ? getSupabaseAdminClient() : null;
  let sourceConfig = options?.sourceConfig;
  if (!sourceConfig) {
    if (admin) {
      const { data: sbRow } = await admin
        .from('job_sources')
        .select('id, enabled, config')
        .eq('id', sourceId)
        .maybeSingle();
      if (sbRow) {
        if (sbRow.enabled === false) throw new Error('Source disabled');
        sourceConfig = (sbRow.config ?? {}) as Record<string, unknown>;
      }
    }
    if (!sourceConfig) {
      const doc = await getFirestoreDoc<{ enabled?: boolean; config?: Record<string, unknown> }>('job_sources', sourceId);
      if (!doc) throw new Error(`Source not found in Firestore: ${sourceId}`);
      if (doc.data.enabled === false) throw new Error('Source disabled');
      sourceConfig = (doc.data.config ?? {}) as Record<string, unknown>;
    }
  }

  let scanRunId: string = randomUUID();
  const started = Date.now();
  const errors: string[] = [];
  let jobsFetched = 0;
  let jobsVerified = 0;
  let jobsInserted = 0;
  let jobsUpdated = 0;
  let jobsExpired = 0;
  let jobsQueuedPending = 0;
  let quotaBlocked = false;
  let status: 'completed' | 'failed' = 'completed';

  if (!options?.skipMetadataWrites && admin) {
    const { data: runRow } = await admin
      .from('scan_runs')
      .insert({ source_id: sourceId, status: 'running' })
      .select('id')
      .maybeSingle();
    if (runRow?.id) scanRunId = String(runRow.id);
  }

  if (!options?.skipMetadataWrites) {
    await recordFirestoreScanRun({
      id: scanRunId,
      source_id: sourceId,
      status: 'running',
      started_at: new Date(started).toISOString(),
    }).catch(() => {});
  }

  try {
    const fetched = options?.fetchRows
      ? await options.fetchRows()
      : await fetchRawFromSource(sourceId, sourceConfig);
    jobsFetched = fetched.jobs.length;
    errors.push(...fetched.errors);

    const normalized: NormalizedJob[] = [];
    const rejects: Array<{ key: string; reason: string; candidate: RawJobCandidate }> = [];
    for (const raw of fetched.jobs) {
      const result = validateAndNormalizeJobWithReason(raw);
      if (result.job) normalized.push(result.job);
      else {
        const identity = raw.externalId || JSON.stringify([raw.companyName, raw.title, raw.location, raw.applyUrl]);
        const key = createHash('sha256').update(identity).digest('hex');
        rejects.push({ key, reason: result.reason ?? 'invalid_row', candidate: raw });
      }
    }

    if (!options?.skipMetadataWrites && rejects.length > 0) {
      const BATCH_SIZE = 10;
      const retryableRejects = rejects.filter(
        (rej) =>
          /url|apply|link|redirect|unresolved|aggregator|listing/i.test(rej.reason) &&
          !/expired|spam|invalid_title|missing_company|missing_title/i.test(rej.reason) &&
          Boolean(rej.candidate.companyName?.trim() && rej.candidate.title?.trim()),
      );
      // Persist audit records in safe batches without dropping entries past 50.
      for (let i = 0; i < rejects.length; i += BATCH_SIZE) {
        if (firestoreQuota.isRemoteExhausted() || firestoreQuota.snapshot().throttled) break;
        const slice = rejects.slice(i, i + BATCH_SIZE);
        await Promise.all(
          slice.map((rej) =>
            setFirestoreDoc('ingestion_unresolved', `${sourceId}_${rej.key}`, {
              source_id: sourceId,
              evidence_key: rej.key,
              reason: rej.reason,
              candidate: rej.candidate,
              last_seen_at: new Date().toISOString(),
            }).catch(() => {}),
          ),
        );
      }
      // Enqueue EVERY eligible URL-unresolved job into the durable retry queue using
      // quota-safe resumable batching (no 15/scan cap). If Firestore quota throttles,
      // remaining items stay queued in-memory/local file via enqueue() so zero jobs are lost.
      for (let i = 0; i < retryableRejects.length; i += BATCH_SIZE) {
        const quotaPaused = firestoreQuota.isRemoteExhausted() || firestoreQuota.snapshot().throttled;
        const slice = retryableRejects.slice(i, i + BATCH_SIZE);
        await Promise.all(
          slice.map((rej) => {
            const companyName = String(rej.candidate.companyName ?? '').trim();
            const title = String(rej.candidate.title ?? '').trim();
            const qKey = `${sourceId}:${rej.key.slice(0, 24)}`;
            const qOpts = {
              sourceId,
              companyName,
              payload: {
                externalId: rej.candidate.externalId ?? null,
                jobDetailsUrl: rej.candidate.jobDetailsUrl ?? rej.candidate.applyUrl ?? null,
                companyName,
                companyLogoUrl: rej.candidate.companyLogoUrl ?? null,
                title,
                location: rej.candidate.location ?? null,
                country: rej.candidate.country ?? null,
                remote: Boolean(rej.candidate.remote),
                employmentType: rej.candidate.employmentType ?? null,
                experienceLevel: rej.candidate.experienceLevel ?? null,
                salaryText: rej.candidate.salaryText ?? null,
                descriptionText: rej.candidate.descriptionText ?? null,
                skills: Array.isArray(rej.candidate.skills) ? rej.candidate.skills : [],
                postedAt: rej.candidate.postedAt ?? null,
                lastError: rej.reason,
              },
            };
            if (quotaPaused) {
              return sharedDiscoveryQueue.enqueueSharedOverflow(qKey, 'application_url', qOpts).catch(() => {});
            }
            return sharedDiscoveryQueue.enqueueDurable(qKey, 'application_url', qOpts).catch(() => {});
          }),
        );
      }
    }

    const deduped = deduplicateJobs(normalized);
    if (deduped.length > 0) {
      const persisted = await persistJobsToFirestorePrimary(deduped, { adapter: options?.adapter });
      jobsVerified = deduped.length;
      jobsInserted = persisted.jobs.inserted;
      jobsUpdated = persisted.jobs.updated;
      jobsQueuedPending = persisted.jobs.queuedPending;
      quotaBlocked = persisted.jobs.quotaBlocked || persisted.companies.quotaBlocked;
      errors.push(...persisted.companies.errors, ...persisted.jobs.errors);
    }

    if (!options?.skipMetadataWrites && !errors.length && !quotaBlocked && deduped.length && fetched.scanComplete !== false) {
      jobsExpired = await expireDueFirestoreJobs().catch(() => 0);
    }
    if (jobsInserted > 0 || jobsUpdated > 0 || jobsExpired > 0 || jobsQueuedPending > 0) {
      clearFirestoreCatalogCache();
      clearPublicJobsCache();
    }
    const onlyQuotaErrors = errors.every((e) => /429|RESOURCE_EXHAUSTED|quota/i.test(e));
    // Do NOT mark a healthy scraping source as `failed` when Firestore enters a temporary
    // 429 cooldown and all fetched jobs were durably queued in Supabase spill storage.
    if (errors.length > 0 && !(quotaBlocked && jobsQueuedPending > 0 && onlyQuotaErrors)) {
      status = 'failed';
    } else if (quotaBlocked && jobsQueuedPending === 0 && errors.length > 0) {
      status = 'failed';
    }
  } catch (err) {
    status = 'failed';
    const msg = err instanceof Error ? err.message : String(err);
    if (/429|RESOURCE_EXHAUSTED|quota/i.test(msg)) quotaBlocked = true;
    errors.push(msg);
  } finally {
    if (!options?.adapter) {
      await flushFirestoreQuotaToLedger('ingestion').catch(() => {});
    }
  }

  for (let i = 0; i < errors.length; i++) errors[i] = scanMessage(errors[i]);
  const finishedAt = new Date().toISOString();
  const jobsPublished = jobsInserted + jobsUpdated;
  const jobsFailed = errors.length;
  const meta = {
    durationMs: Date.now() - started,
    provider: 'firebase_only',
    verified: jobsVerified,
    published: jobsPublished,
    queuedPending: jobsQueuedPending,
    failed: jobsFailed,
    quotaBlocked,
  };

  if (!options?.skipMetadataWrites) {
    await recordFirestoreScanRun({
      id: scanRunId,
      source_id: sourceId,
      status,
      jobs_fetched: jobsFetched,
      jobs_inserted: jobsInserted,
      jobs_updated: jobsUpdated,
      jobs_expired: jobsExpired,
      error_count: errors.length,
      meta,
      finished_at: finishedAt,
    }).catch(() => {});

    if (admin) {
      if (errors.length > 0) {
        await admin.from('scan_errors').insert(
          errors.slice(0, 20).map((message) => ({
            scan_run_id: scanRunId,
            source_id: sourceId,
            stage: quotaBlocked ? 'quota' : 'persist',
            message: message.slice(0, 1000),
          })),
        );
      }
      await admin
        .from('scan_runs')
        .update({
          status,
          jobs_fetched: jobsFetched,
          jobs_inserted: jobsInserted,
          jobs_updated: jobsUpdated,
          jobs_expired: jobsExpired,
          meta,
          error_count: errors.length,
          finished_at: finishedAt,
        })
        .eq('id', scanRunId);
      await admin
        .from('job_sources')
        .update({
          last_scan_at: finishedAt,
          last_status: status,
          last_error: errors[0]?.slice(0, 500) ?? null,
        })
        .eq('id', sourceId);
    }
  }

  emitScanLog({
    sourceId,
    sourceName: MASTER_SOURCE_CATALOG.find((s) => s.id === sourceId)?.name || sourceId,
    scanRunId,
    level: status === 'failed' ? 'error' : 'info',
    message: `Fetched: ${jobsFetched} | Verified: ${jobsVerified} | Published: ${jobsPublished} (Inserted: ${jobsInserted}, Updated: ${jobsUpdated}) | Queued: ${jobsQueuedPending} | Failed: ${jobsFailed}${quotaBlocked ? ' | QUOTA BLOCKED (HTTP 429)' : ''}`,
    meta: { ...meta, status, jobsFetched, jobsVerified, jobsPublished, jobsInserted, jobsUpdated, jobsExpired, jobsQueuedPending, jobsFailed },
  });

  return {
    scanRunId,
    sourceId,
    status,
    jobsFetched,
    jobsVerified,
    jobsPublished,
    jobsInserted,
    jobsUpdated,
    jobsExpired,
    jobsQueuedPending,
    jobsFailed,
    quotaBlocked,
    errorCount: errors.length,
    errors: errors.slice(0, 10),
  };
}

export function scanMessage(message:string){
 return message.replace(/https?:\/\/[^\s]+/gi,'[url]').replace(/\bBearer\s+\S+/gi,'[redacted]').replace(/\b[\w-]*(?:key|token|secret|password|authorization)\s*[:=]\s*[^\s,]+/gi,'[redacted]').replace(/\S+@\S+/g,'[email]').slice(0,500);
}
async function scanOnce(sourceId: string): Promise<ScanSummary> {
  const admin = getSupabaseAdminClient();
  const fsPrimary = shouldWriteToFirestoreIngestion();
  // Strict Firebase-only ingestion: NEVER fall back to Supabase for new catalog writes.
  // Metadata (scan_runs/scan_errors/job_sources) may still be recorded in Supabase for dashboards.
  if (fsPrimary && (!admin || !shouldWriteToSupabaseTransition())) {
    return scanOnceFirestoreOnly(sourceId, { recordSupabaseMeta: Boolean(admin) });
  }
  if (!admin) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY is required on the backend to persist scans.');
  }

  const { data: sourceRow, error: sourceErr } = await admin
    .from('job_sources')
    .select('id, enabled, config')
    .eq('id', sourceId)
    .maybeSingle();

  if (sourceRow && !sourceRow.enabled) throw Error('Source disabled');
  if (sourceErr || !sourceRow) {
    if (fsPrimary) return scanOnceFirestoreOnly(sourceId);
    throw new Error(`Source not found: ${sourceId}`);
  }

  const { data: runRow } = await admin
    .from('scan_runs')
    .insert({ source_id: sourceId, status: 'running' })
    .select('id')
    .single();
  const scanRunId = runRow?.id ? String(runRow.id) : null;

  if (!scanRunId) throw Error('Unable to record scan');
  const started = Date.now();
  const sourceName = MASTER_SOURCE_CATALOG.find((s) => s.id === sourceId)?.name || sourceId;
  const authMode = Object.hasOwn(ZERO_KEY_FETCHERS, sourceId)
    ? 'public_api'
    : ATS_TYPES.has(sourceId as SupportedAtsType)
      ? 'official_ats'
      : sourceId === 'company_careers_jsonld'
        ? 'browser_session'
        : 'api_key';
  const rejectionReasons: Record<string, number> = {};
  const addRejection = (reason: string) => {
    rejectionReasons[reason] = (rejectionReasons[reason] ?? 0) + 1;
  };
  const meta: {
    pages: number;
    duplicates: number;
    rejectedUrls: number;
    invalidRows: number;
    excludedExpired: number;
    rawRows: number;
    rejectionReasons: Record<string, number>;
    durationMs?: number;
  } = {
    pages: 0,
    duplicates: 0,
    rejectedUrls: 0,
    invalidRows: 0,
    excludedExpired: 0,
    rawRows: 0,
    rejectionReasons,
  };
  emitScanLog({
    sourceId,
    sourceName,
    scanRunId,
    message: `Scan started (auth: ${authMode})`,
  });
  const pageDone = async (rows: number, rejected = 0) => {
    meta.pages++;
    meta.rawRows += rows;
    meta.rejectedUrls += rejected;
    if (rejected > 0) addRejection('board_mismatch');
    emitScanLog({
      sourceId,
      sourceName,
      scanRunId,
      message: `Page ${meta.pages} processed (raw: ${rows}${rejected > 0 ? `, filtered: ${rejected}` : ''})`,
    });
    await admin.from('scan_runs').update({ meta, jobs_fetched: 0 }).eq('id', scanRunId);
  };
  const errors: string[] = [];
  let jobsFetched = 0;
  let jobsInserted = 0;
  let jobsUpdated = 0;
  let jobsExpired = 0;
  let status: 'completed' | 'failed' = 'completed';

  try {
    let acceptedCount=0;
    const ingest=async(rows:RawJobCandidate[])=>{
      jobsFetched+=rows.length;
      const normalized: NormalizedJob[] = [];
      const rejects = new Map<string, Record<string, unknown>>();
      for (const raw of rows) {
        const result = validateAndNormalizeJobWithReason(raw);
        if (result.job) normalized.push(result.job);
        else {
          const reason = result.reason ?? 'invalid_row';
          addRejection(reason);
          const identity = raw.externalId || JSON.stringify([raw.companyName, raw.title, raw.location, raw.applyUrl]);
          const key = createHash('sha256').update(identity).digest('hex');
          rejects.set(key, {source_id: sourceId, evidence_key: key, reason, candidate: raw, last_seen_at: new Date().toISOString()});
        }
      }
      const retained = [...rejects.values()];
      for (let i = 0; i < retained.length; i += 50) {
        const res = await admin.from('ingestion_unresolved').upsert(retained.slice(i, i + 50), {onConflict:'source_id,evidence_key'});
        if (res.error) throw res.error;
      }
      const isAtsBoardSource = boards.some((b) => b[0] === sourceId);
      const isZeroKeySource =
        Object.hasOwn(ZERO_KEY_FETCHERS, sourceId) ||
        EXPANDED_NEW_ATS_IDS.has(sourceId as ExpandedNewAtsType);

      // For ATS sources require exact verified board URL.
      // For authorized zero-key public API/RSS sources accept official source or direct ATS HTTPS URLs.
      if (!isAtsBoardSource && !isZeroKeySource) {
        const check = verifier();
        const keys = [...new Set(normalized.map((j) => j.canonicalKey))];
        for (let offset = 0; offset < keys.length; offset += 25) {
          const catalog = await admin
            .from('jobs')
            .select('id,canonical_key,source_id,company_name,apply_url,title,expires_at')
            .eq('status', 'published')
            .in('canonical_key', keys.slice(offset, offset + 25));
          if (catalog.error) throw catalog.error;
          for (const row of catalog.data) {
            if (catalog.data.filter((r) => r.canonical_key === row.canonical_key).length !== 1) continue;
            if ((await check(row)) === 'ok') {
              const updated = await admin
                .from('jobs')
                .update({ last_seen_at: new Date().toISOString() })
                .eq('id', row.id)
                .eq('status', 'published')
                .select('id');
              if (updated.error) errors.push('Unable to refresh verified posting');
              else jobsUpdated += updated.data.length;
            }
          }
        }
      }
      meta.invalidRows += rows.length - normalized.length;
      // All normalized sources enter the same database-backed verification queue.
      const eligible = normalized;
      acceptedCount+=eligible.length;
      const deduped = deduplicateJobs(eligible);
      const inBatchDuplicates = eligible.length - deduped.length;
      meta.duplicates += inBatchDuplicates;
      if (inBatchDuplicates > 0) {
        rejectionReasons.duplicate_in_batch = (rejectionReasons.duplicate_in_batch ?? 0) + inBatchDuplicates;
      }
      const persisted = await persistJobs(admin, deduped);
      meta.duplicates += persisted.skipped;
      if (persisted.skipped > 0) {
        rejectionReasons.duplicate_existing_unchanged =
          (rejectionReasons.duplicate_existing_unchanged ?? 0) + persisted.skipped;
      }
      jobsInserted += persisted.inserted;
      jobsUpdated += persisted.updated;
      errors.push(...persisted.errors);
      if (persisted.inserted > 0) {
        const sample = deduped
          .slice(0, 3)
          .map((j) => `${j.companyName} â€” ${j.title}`)
          .join(' | ');
        emitScanLog({
          sourceId,
          sourceName,
          scanRunId,
          message: `New jobs (+${persisted.inserted}): ${sample}`,
        });
      }
    };
    const fetched = await fetchRawFromSource(
      sourceId,
      (sourceRow.config ?? {}) as Record<string, unknown>,
      pageDone,
      process.env.RENDER_GIT_COMMIT ? ingest : undefined,
    );
    if(fetched.jobs.length)await ingest(fetched.jobs.sort((a,b)=>priority(b)-priority(a)));
    errors.push(...fetched.errors);

    // Never expire jobs based on incomplete or rate-limited scans
    if (!errors.length && acceptedCount && fetched.scanComplete !== false) {
      jobsExpired = await runExpirySweep(sourceId);
    }

    if (errors.length > 0) status = 'failed';
  } catch (err) {
    status = 'failed';
    errors.push(err instanceof Error ? err.message : String(err));
  }

  for (let i = 0; i < errors.length; i++) errors[i] = scanMessage(errors[i]);
  meta.durationMs = Date.now() - started;

  if (scanRunId && errors.length > 0) {
    await admin.from('scan_errors').insert(
      errors.slice(0, 50).map((message) => ({
        scan_run_id: scanRunId,
        source_id: sourceId,
        stage: status === 'failed' ? 'fetch' : 'persist',
        message: message.slice(0, 1000),
      })),
    );
  }

  if (scanRunId) {
    const finishedAt = new Date().toISOString();
    await admin
      .from('scan_runs')
      .update({
        status,
        jobs_fetched: jobsFetched,
        jobs_inserted: jobsInserted,
        jobs_updated: jobsUpdated,
        jobs_expired: jobsExpired,
        meta,
        error_count: errors.length,
        finished_at: finishedAt,
      })
      .eq('id', scanRunId);
    if (shouldWriteToFirestoreIngestion() || shouldUseFirestoreForCatalog()) {
      void recordFirestoreScanRun({
        id: scanRunId,
        source_id: sourceId,
        status,
        jobs_fetched: jobsFetched,
        jobs_inserted: jobsInserted,
        jobs_updated: jobsUpdated,
        jobs_expired: jobsExpired,
        error_count: errors.length,
        meta,
        finished_at: finishedAt,
      }).catch(() => {});
    }
  }

  await admin
    .from('job_sources')
    .update({
      last_scan_at: new Date().toISOString(),
      last_status: status,
      last_error: errors[0]?.slice(0, 500) ?? null,
    })
    .eq('id', sourceId);

  const reasonsSummary = Object.entries(rejectionReasons)
    .filter(([k]) => !k.startsWith('duplicate_'))
    .map(([k, v]) => `${k}=${v}`)
    .join(', ');
  emitScanLog({
    sourceId,
    sourceName,
    scanRunId,
    level: status === 'failed' ? 'error' : 'info',
    message: `Fetched: ${jobsFetched} | Inserted: ${jobsInserted} | Updated: ${jobsUpdated} | Duplicates: ${meta.duplicates} | Rejected: ${meta.rejectedUrls + meta.invalidRows} | Expired: ${jobsExpired}${reasonsSummary ? ` | Reasons: ${reasonsSummary}` : ''}`,
    meta: { ...meta, status, jobsFetched, jobsInserted, jobsUpdated, jobsExpired },
  });
  emitScanLog({
    sourceId,
    sourceName,
    scanRunId,
    level: status === 'failed' ? 'error' : 'info',
    message: `Scan ${status} (${((meta.durationMs ?? 0) / 1000).toFixed(1)}s)${errors.length ? ` | Errors: ${errors.length}` : ''}`,
  });
  return {
    scanRunId,
    sourceId,
    status,
    jobsFetched,
    jobsInserted,
    jobsUpdated,
    jobsExpired,
    errorCount: errors.length,
    errors: errors.slice(0, 10),
  };
}

export async function loadDynamicAtsBoards(sourceId: string): Promise<Array<{ identifier: string; companyName: string }>> {
  if (!shouldWriteToFirestoreIngestion() && !shouldUseFirestoreForCatalog()) return [];
  try {
    const dynamic = await listEnabledFirestoreAtsBoards();
    return dynamic
      .filter((b) => b.type === sourceId)
      .map((b) => ({ identifier: b.slug, companyName: b.name }));
  } catch {
    return [];
  }
}

const active = new Map<string, Promise<ScanSummary>>();
export function runSourceScan(id: string) {
  const previous = active.get(id);
  if (previous) return previous;
  const task = scanOnce(id).finally(() => active.delete(id));
  active.set(id, task);
  return task;
}
export async function runAllEnabledScans(): Promise<ScanSummary[]> {
  const admin = getSupabaseAdminClient();
  const fsPrimary = shouldWriteToFirestoreIngestion();
  let sourceIds: string[] = [];

  if (admin && shouldWriteToSupabaseTransition()) {
    const { data: sources, error: sourceQueryError } = await admin
      .from('job_sources')
      .select('id')
      .eq('enabled', true)
      .order('id');
    if (!sourceQueryError && sources) {
      sourceIds = sources.map((s) => String(s.id));
    } else if (!fsPrimary) {
      throw sourceQueryError;
    }
  }

  if (!sourceIds.length && fsPrimary) {
    const fsSources = await listFirestoreJobSources();
    sourceIds = fsSources
      .filter((s) => s.enabled !== false && typeof s.id === 'string')
      .map((s) => String(s.id))
      .sort();
  }

  if (!sourceIds.length && !admin && !fsPrimary) {
    throw new Error('Either Firestore or SUPABASE_SERVICE_ROLE_KEY is required to run scans.');
  }

  const results: ScanSummary[] = [];
  for (const id of sourceIds) {
    try {
      results.push(await runSourceScan(id));
    } catch {
      results.push({
        sourceId: id,
        status: 'failed',
        scanRunId: null,
        jobsFetched: 0,
        jobsInserted: 0,
        jobsUpdated: 0,
        jobsExpired: 0,
        errorCount: 1,
        errors: ['Scan failed'],
      });
    }
  }
  await runExpirySweep();
  return results;
}
