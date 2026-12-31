import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  batchGetFirestoreDocs,
  commitFirestoreWrites,
  deleteFirestoreDoc,
  firestoreQuota,
  FirestoreApiError,
  FirestoreQuotaError,
  getFirestoreDoc,
  isFirestoreConfigured,
  probeFirestoreConnection,
  runFirestoreQuery,
  setFirestoreDoc,
  updateFirestoreDoc,
  type FirestoreWriteOp,
} from '../../lib/firestore.js';
import { enqueueSpillItemsSupabase } from './distributedReliability.js';
import {
  computeContentHash,
  mergeCompanyIntelligence,
  type CatalogStatsRecord,
  type FirestoreCompanyRecord,
  type FirestoreJobRecord,
  type SyncCheckpointRecord,
} from './catalogSchema.js';
import { preserveImmutableTimestamps } from './jobFreshness.js';

export type CatalogProviderMode = 'supabase' | 'firebase' | 'auto' | 'hybrid';

export function getCatalogProviderMode(): CatalogProviderMode {
  const raw = (process.env.JOB_CATALOG_PROVIDER ?? '').trim().toLowerCase();
  if (raw === 'firebase' || raw === 'firestore') return 'firebase';
  if (raw === 'hybrid') return 'hybrid';
  if (raw === 'auto') return 'auto';
  return 'supabase';
}

export function shouldUseHybridCatalog(): boolean {
  return getCatalogProviderMode() === 'hybrid' && isFirestoreConfigured();
}

export function shouldUseFirestoreForCatalog(): boolean {
  const mode = getCatalogProviderMode();
  if (mode === 'supabase') return false;
  if (!isFirestoreConfigured()) return false;
  if (mode === 'auto') {
    const snap = firestoreQuota.snapshot();
    if (snap.throttled) return false;
  }
  return true;
}

// ── Bounded in-memory caches (strict free-tier read protection) ───────────────
interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

function setBounded<T>(map: Map<string, CacheEntry<T>>, key: string, value: T, ttlMs: number, maxEntries: number) {
  if (map.size >= maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest) map.delete(oldest);
  }
  map.set(key, { value, expiresAt: Date.now() + ttlMs });
}

const STATS_TTL_MS = 5 * 60_000;
const LIST_TTL_MS = 2 * 60_000;
const DOC_TTL_MS = 10 * 60_000;
const SUGGEST_TTL_MS = 5 * 60_000;

let statsCache: CacheEntry<CatalogStatsRecord> | null = null;
const jobDocCache = new Map<string, CacheEntry<FirestoreJobRecord | null>>();
const listCache = new Map<string, CacheEntry<{ items: FirestoreJobRecord[]; total: number; nextCursor: string | null }>>();
const listInflight = new Map<string, Promise<{ items: FirestoreJobRecord[]; total: number; nextCursor: string | null }>>();
const suggestCache = new Map<string, CacheEntry<string[]>>();
const companyDocCache = new Map<string, CacheEntry<FirestoreCompanyRecord | null>>();

let catalogCacheVersion = 0;

export function getCatalogCacheVersion(): number {
  return catalogCacheVersion;
}

export function clearFirestoreCatalogCache(): void {
  catalogCacheVersion++;
  statsCache = null;
  jobDocCache.clear();
  listCache.clear();
  suggestCache.clear();
  companyDocCache.clear();
}

// ── Firestore Query Helpers ───────────────────────────────────────────────────
type FieldFilter = {
  fieldFilter: {
    field: { fieldPath: string };
    op: 'EQUAL' | 'NOT_EQUAL' | 'LESS_THAN' | 'LESS_THAN_OR_EQUAL' | 'GREATER_THAN' | 'GREATER_THAN_OR_EQUAL' | 'ARRAY_CONTAINS';
    value: Record<string, unknown>;
  };
};

function eqFilter(field: string, value: string | boolean | number): FieldFilter {
  const encoded =
    typeof value === 'boolean'
      ? { booleanValue: value }
      : typeof value === 'number'
        ? { integerValue: String(value) }
        : { stringValue: value };
  return { fieldFilter: { field: { fieldPath: field }, op: 'EQUAL', value: encoded } };
}

function opFilter(
  field: string,
  op: FieldFilter['fieldFilter']['op'],
  value: string | number,
): FieldFilter {
  const encoded = typeof value === 'number' ? { doubleValue: value } : { stringValue: value };
  return { fieldFilter: { field: { fieldPath: field }, op, value: encoded } };
}

function andWhere(filters: FieldFilter[]): Record<string, unknown> | undefined {
  if (!filters.length) return undefined;
  if (filters.length === 1) return filters[0];
  return { compositeFilter: { op: 'AND', filters } };
}

// ── Overview Stats (1 read + 5m cache) ────────────────────────────────────────
export async function getFirestoreCatalogStats(): Promise<CatalogStatsRecord | null> {
  if (statsCache && statsCache.expiresAt > Date.now()) return statsCache.value;
  const doc = await getFirestoreDoc<CatalogStatsRecord>('meta', 'catalog_stats');
  if (!doc) return null;
  statsCache = { value: doc.data, expiresAt: Date.now() + STATS_TTL_MS };
  return doc.data;
}

export async function saveFirestoreCatalogStats(stats: CatalogStatsRecord): Promise<void> {
  await setFirestoreDoc('meta', 'catalog_stats', stats as unknown as Record<string, unknown>);
  statsCache = { value: stats, expiresAt: Date.now() + STATS_TTL_MS };
}

// ── Job Reads (cached, indexed, paginated) ────────────────────────────────────
export interface JobListFilter {
  q?: string;
  location?: string;
  company?: string;
  source?: string;
  companyId?: string;
  workMode?: string;
  experience?: string;
  employmentType?: string;
  category?: string;
  driveType?: string;
  skill?: string;
  market?: string;
  postedWithinDays?: number;
  hasSalary?: boolean;
  salaryMin?: number;
  salaryMax?: number;
  sort?: string;
  remote?: boolean;
  page: number;
  limit: number;
}

const INDIANA_USA_RE = /\b(fort\s+wayne|indianapolis|south\s+bend|evansville|bloomington|lafayette|west\s+lafayette|muncie|terre\s+haute|carmel|fishers|noblesville|kokomo|elkhart|mishawaka|hammond|gary|anderson|columbus,\s*in|indiana)\b/i;
const INDIA_MATCH_RE =
  /\b(india|bengaluru|bangalore|mumbai|pune|hyderabad|delhi|ncr|noida|gurgaon|gurugram|chennai|kolkata|ahmedabad|jaipur|kochi|indore|chandigarh|nashik|aurangabad|nagpur|surat|vadodara|coimbatore|mysuru|bhubaneswar|lucknow|kanpur|maharashtra|karnataka|tamil\s+nadu|telangana|gujarat|rajasthan|worldwide|anywhere|global|apac)\b|\bin\s*$/i;
const FOREIGN_RESTRICTED_RE =
  /\b(remote\s+(?:within|in)\s+the\s+u\.?s\.?|u\.?s\.?\s*only|usa\s*only|united\s+states(?:\s+only)?|united\s+kingdom(?:\s+only)?|uk\s*only|london\b|manchester\b|edinburgh\b|europe\s*only|eu\s*only|emea\s*only|latam\s*only|canada(?:\s+only)?|toronto\b|vancouver\b|australia(?:\s+only)?|sydney\b|melbourne\b|germany(?:\s+only)?|berlin\b|munich\b|france(?:\s+only)?|paris\b|sweden\b|stockholm\b|brazil\b|netherlands\b|amsterdam\b|spain\b|madrid\b|barcelona\b|poland\b|ireland\b|dublin\b|singapore\s*only|japan\s*only|tokyo\b)\b/i;

const FOREIGN_COUNTRY_SET = new Set([
  'us', 'usa', 'u.s.', 'u.s.a.', 'united states', 'united states of america',
  'uk', 'gb', 'gbr', 'united kingdom', 'great britain', 'england', 'scotland',
  'ca', 'can', 'canada', 'au', 'aus', 'australia', 'de', 'deu', 'germany',
  'fr', 'fra', 'france', 'se', 'swe', 'sweden', 'br', 'bra', 'brazil',
  'nl', 'nld', 'netherlands', 'es', 'esp', 'spain', 'it', 'ita', 'italy',
  'pl', 'pol', 'poland', 'ie', 'irl', 'ireland', 'jp', 'jpn', 'japan',
]);

const EXPLICIT_INDIA_ELIGIBLE_GLOBAL_RE =
  /\b(india|worldwide|anywhere|global(?:ly)?|remote\s*-\s*global|apac|asia[\s-]pacific)\b/i;

export function isIndiaEligibleLocation(country?: string | null, location?: string | null): boolean {
  const c = (country ?? '').trim().toLowerCase();
  const loc = (location ?? '').trim();
  if (FOREIGN_COUNTRY_SET.has(c) && !INDIA_MATCH_RE.test(loc)) return false;
  if (INDIANA_USA_RE.test(loc)) return false;
  if (c === 'in' || c === 'ind' || c === 'india') return true;
  if (INDIA_MATCH_RE.test(loc)) return true;
  if (FOREIGN_RESTRICTED_RE.test(loc)) return false;
  if (EXPLICIT_INDIA_ELIGIBLE_GLOBAL_RE.test(loc)) return true;
  return false;
}
const NON_ENGLISH_BOARD_SET = new Set(['jobtech_sweden', 'gupy']);
const NON_ENGLISH_TEXT_RE =
  /\b(till|och|för|med|sverige|söker|vi\s+söker|tjänst|anställning|händig|tekniker|m\/w\/d|w\/m\/d|d\/m\/w|h\/f|f\/h|gesucht|für|und|desenvolvedor|analista\s+de|estágio|vaga\s+de|código\s+da\s+vaga|ingenieur|kaufmann|kauffrau|mitarbeiter|chargé|technicien|technicienne)\b|[åäöÅÄÖ]/i;

export interface FirestoreJobWithCompany extends FirestoreJobRecord {
  company_logo_url?: string | null;
}

async function hydrateCompanyLogos(records: FirestoreJobRecord[]): Promise<FirestoreJobWithCompany[]> {
  const missingIds: string[] = [];
  const now = Date.now();
  const seen = new Set<string>();
  for (const r of records) {
    if (!r.company_id || seen.has(r.company_id)) continue;
    seen.add(r.company_id);
    const hit = companyDocCache.get(r.company_id);
    if (!hit || hit.expiresAt <= now) missingIds.push(r.company_id);
  }
  if (missingIds.length) {
    const fetched = await batchGetFirestoreDocs<FirestoreCompanyRecord>('companies', missingIds.slice(0, 50)).catch(
      () => new Map<string, { id: string; data: FirestoreCompanyRecord }>(),
    );
    for (const id of missingIds.slice(0, 50)) {
      const d = fetched.get(id);
      const val = d ? { ...d.data, id: d.id } : null;
      setBounded(companyDocCache, id, val, DOC_TTL_MS, 500);
    }
  }
  return records.map((r) => {
    const comp = r.company_id ? companyDocCache.get(r.company_id)?.value : null;
    if (!comp) return r;
    return {
      ...r,
      company_logo_url: comp.logo_url ?? null,
      company_website_url: r.company_website_url ?? comp.website ?? null,
      company_careers_url: r.company_careers_url ?? comp.careers_url ?? null,
    };
  });
}

export async function listFirestoreJobs(
  filter: JobListFilter,
): Promise<{ items: FirestoreJobWithCompany[]; total: number; page: number; limit: number; nextCursor: string | null }> {
  const page = Math.min(200, Math.max(1, filter.page));
  const limit = Math.min(50, Math.max(1, filter.limit));
  const canCache = page <= 5 && !filter.companyId;
  const cacheKey = canCache ? JSON.stringify({ ...filter, page, limit }) : '';

  if (canCache) {
    const hit = listCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return { ...hit.value, page, limit };
    }
    if (hit) listCache.delete(cacheKey);
  }

  const execute = async () => {
    const filters: FieldFilter[] = [eqFilter('status', 'published')];
    if (filter.source) filters.push(eqFilter('source_id', filter.source));
    if (filter.companyId) filters.push(eqFilter('company_id', filter.companyId));
    if (filter.remote !== undefined) filters.push(eqFilter('remote', filter.remote));
    if (filter.category === 'tech') filters.push(eqFilter('category', 'tech'));
    else if (filter.category === 'non-tech' || filter.category === 'nontech') filters.push(eqFilter('category', 'non-tech'));
    if (filter.experience === 'intern' || filter.experience === 'internship') {
      filters.push(eqFilter('experience_bucket', 'intern'));
    } else if (filter.experience === 'fresher') {
      filters.push(eqFilter('experience_bucket', 'fresher'));
    } else if (filter.experience === 'experienced') {
      filters.push(eqFilter('experience_bucket', 'experienced'));
    }
    if (filter.skill) filters.push(opFilter('skills', 'ARRAY_CONTAINS', filter.skill));
    if (filter.postedWithinDays && filter.postedWithinDays > 0 && filter.postedWithinDays <= 365) {
      const cutoff = new Date(Date.now() - filter.postedWithinDays * 86_400_000).toISOString();
      filters.push(opFilter('posted_at', 'GREATER_THAN_OR_EQUAL', cutoff));
    }

    const orderField =
      filter.sort === 'company'
        ? 'company_name_lower'
        : filter.sort === 'title'
          ? 'title_lower'
          : 'posted_at';
    const direction =
      filter.sort === 'company' || filter.sort === 'title' || filter.sort === 'oldest'
        ? 'ASCENDING'
        : 'DESCENDING';

    const hasExplicitMarketScope = Boolean(
      filter.q || filter.location || filter.source || filter.company || filter.companyId || filter.market === 'all',
    );
    const applyIndiaDefault = filter.market === 'india' || (!hasExplicitMarketScope && !filter.market);

    // When text or India-first market filters require client-side refinement, fetch a bounded window
    // (<= 250 docs, cached 2m) to protect free-tier read quota while keeping results accurate.
    const needsPostFilter = Boolean(
      applyIndiaDefault ||
        filter.q ||
        filter.location ||
        filter.company ||
        filter.employmentType ||
        filter.workMode === 'hybrid' ||
        filter.driveType ||
        filter.hasSalary ||
        (filter.salaryMin && filter.salaryMin > 0) ||
        (filter.salaryMax && filter.salaryMax > 0),
    );
    const fetchLimit = needsPostFilter
      ? Math.min(filter.q ? 500 : 250, Math.max(120, page * limit * 6))
      : limit + 1;
    const offset = needsPostFilter ? 0 : (page - 1) * limit;

    const query: Record<string, unknown> = {
      from: [{ collectionId: 'jobs' }],
      where: andWhere(filters),
      orderBy: [{ field: { fieldPath: orderField }, direction }],
      limit: fetchLimit,
      ...(offset > 0 ? { offset } : {}),
    };

    const docs = await runFirestoreQuery<FirestoreJobRecord>(query, fetchLimit);
    const nowMs = Date.now();
    let records = docs.map((d) => ({ ...d.data, id: d.id }));

    // Filter out expired timestamps and non-direct/unresolved items defensively (Supabase/Firestore parity)
    records = records.filter(
      (j) =>
        j.apply_url_kind === 'direct' &&
        (!j.expires_at || Number.isNaN(Date.parse(j.expires_at)) || Date.parse(j.expires_at) > nowMs),
    );

    // Enforce India-first English parity on default / market=india feeds
    if (applyIndiaDefault) {
      records = records.filter((j) => {
        if (NON_ENGLISH_BOARD_SET.has(j.source_id)) return false;
        const hay = `${j.title ?? ''} ${j.location ?? ''}`;
        if (NON_ENGLISH_TEXT_RE.test(hay)) return false;
        return isIndiaEligibleLocation(j.country, j.location);
      });
    }

    if (filter.q) {
      const terms = filter.q.toLowerCase().split(/\s+/).filter(Boolean);
      records = records.filter((j) => {
        const hay = `${j.title_lower} ${j.company_name_lower} ${(j.location ?? '').toLowerCase()} ${j.skills.join(' ').toLowerCase()}`;
        return terms.every((t) => hay.includes(t));
      });
      // Prioritize India and India-eligible global remote jobs in default keyword searches
      // (without hiding international matches when explicitly searching).
      if (filter.market !== 'all' && !filter.location) {
        const rank = (j: FirestoreJobRecord) => {
          if (NON_ENGLISH_BOARD_SET.has(j.source_id)) return 3;
          if (isIndiaEligibleLocation(j.country, j.location)) return 0;
          if (j.remote && !NON_ENGLISH_TEXT_RE.test(`${j.title ?? ''} ${j.location ?? ''}`)) return 1;
          return 2;
        };
        records.sort((a, b) => rank(a) - rank(b) || (Date.parse(b.posted_at ?? '') || 0) - (Date.parse(a.posted_at ?? '') || 0));
      }
    }
    if (filter.location) {
      const loc = filter.location.toLowerCase();
      records = records.filter((j) => (j.location ?? '').toLowerCase().includes(loc));
    }
    if (filter.company) {
      const comp = filter.company.toLowerCase();
      records = records.filter((j) => j.company_name_lower.includes(comp));
    }
    if (filter.workMode === 'hybrid') {
      records = records.filter((j) => (j.location ?? '').toLowerCase().includes('hybrid'));
    }
    if (filter.employmentType) {
      const et = filter.employmentType.toLowerCase();
      records = records.filter((j) => (j.employment_type ?? '').toLowerCase().includes(et));
    }
    if (filter.driveType === 'campus') {
      records = records.filter(
        (j) => j.title_lower.includes('campus') || (j.description_text ?? '').toLowerCase().includes('on-campus'),
      );
    } else if (filter.driveType === 'off-campus') {
      records = records.filter(
        (j) =>
          j.title_lower.includes('off-campus') ||
          j.title_lower.includes('off campus') ||
          (j.description_text ?? '').toLowerCase().includes('off-campus'),
      );
    }
    if (filter.hasSalary) records = records.filter((j) => Boolean(j.salary_text));
    if (filter.salaryMin && filter.salaryMin > 0) {
      records = records.filter((j) => typeof j.salary_max === 'number' && j.salary_max >= filter.salaryMin!);
    }
    if (filter.salaryMax && filter.salaryMax > 0) {
      records = records.filter((j) => typeof j.salary_min === 'number' && j.salary_min <= filter.salaryMax!);
    }

    const hasMore = needsPostFilter ? records.length > page * limit : docs.length > limit;
    const rawSliced = needsPostFilter
      ? records.slice((page - 1) * limit, page * limit)
      : records.slice(0, limit);
    const sliced = await hydrateCompanyLogos(rawSliced);

    let total = sliced.length;
    if (
      !needsPostFilter &&
      !filter.source &&
      !filter.companyId &&
      filter.remote === undefined &&
      !filter.category &&
      !filter.experience &&
      !filter.skill &&
      !filter.postedWithinDays
    ) {
      const stats = await getFirestoreCatalogStats().catch(() => null);
      if (stats?.published_jobs) total = stats.published_jobs;
    } else if (needsPostFilter) {
      total = records.length;
    } else if (hasMore) {
      total = page * limit + limit;
    } else {
      total = (page - 1) * limit + sliced.length;
    }

    return {
      items: sliced,
      total,
      nextCursor: hasMore ? String(page + 1) : null,
    };
  };

  let res: { items: FirestoreJobRecord[]; total: number; nextCursor: string | null };
  if (canCache) {
    let inflight = listInflight.get(cacheKey);
    if (!inflight) {
      inflight = execute().finally(() => listInflight.delete(cacheKey));
      listInflight.set(cacheKey, inflight);
    }
    res = await inflight;
    setBounded(listCache, cacheKey, res, LIST_TTL_MS, 80);
  } else {
    res = await execute();
  }
  return { ...res, page, limit };
}

export async function getFirestoreJobById(id: string): Promise<FirestoreJobRecord | null> {
  const hit = jobDocCache.get(id);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  const doc = await getFirestoreDoc<FirestoreJobRecord>('jobs', id);
  const val = doc ? { ...doc.data, id: doc.id } : null;
  setBounded(jobDocCache, id, val, DOC_TTL_MS, 400);
  return val;
}

export async function getFirestoreJobsByIds(ids: string[]): Promise<Map<string, FirestoreJobRecord>> {
  const out = new Map<string, FirestoreJobRecord>();
  const missing: string[] = [];
  const now = Date.now();
  for (const id of new Set(ids.filter(Boolean))) {
    const hit = jobDocCache.get(id);
    if (hit && hit.expiresAt > now) {
      if (hit.value) out.set(id, hit.value);
    } else {
      missing.push(id);
    }
  }
  if (missing.length) {
    const docs = await batchGetFirestoreDocs<FirestoreJobRecord>('jobs', missing);
    for (const id of missing) {
      const d = docs.get(id);
      const val = d ? { ...d.data, id: d.id } : null;
      setBounded(jobDocCache, id, val, DOC_TTL_MS, 400);
      if (val) out.set(id, val);
    }
  }
  return out;
}

export async function getFirestoreSuggestions(q: string): Promise<string[]> {
  const key = q.trim().toLowerCase();
  if (!key) return [];
  const hit = suggestCache.get(key);
  if (hit && hit.expiresAt > Date.now()) return hit.value;

  const docs = await runFirestoreQuery<{ title: string; title_lower: string }>(
    {
      from: [{ collectionId: 'jobs' }],
      select: { fields: [{ fieldPath: 'title' }] },
      where: andWhere([
        eqFilter('status', 'published'),
        opFilter('title_lower', 'GREATER_THAN_OR_EQUAL', key),
        opFilter('title_lower', 'LESS_THAN', `${key}\uf8ff`),
      ]),
      orderBy: [{ field: { fieldPath: 'title_lower' }, direction: 'ASCENDING' }],
      limit: 12,
    },
    12,
  );
  const unique = Array.from(new Set(docs.map((d) => d.data.title).filter(Boolean))).slice(0, 10);
  setBounded(suggestCache, key, unique, SUGGEST_TTL_MS, 100);
  return unique;
}

// ── Company Reads ─────────────────────────────────────────────────────────────
export async function listFirestoreCompanies(
  q: string,
  page: number,
  limit: number,
): Promise<{ items: FirestoreCompanyRecord[]; total: number; page: number; limit: number; nextCursor: string | null }> {
  const safePage = Math.min(200, Math.max(1, page));
  const safeLimit = Math.min(50, Math.max(1, limit));
  const trimmed = q.trim().toLowerCase();
  const filters: FieldFilter[] = [];
  if (trimmed) {
    filters.push(opFilter('name_lower', 'GREATER_THAN_OR_EQUAL', trimmed));
    filters.push(opFilter('name_lower', 'LESS_THAN', `${trimmed}\uf8ff`));
  }
  const docs = await runFirestoreQuery<FirestoreCompanyRecord>(
    {
      from: [{ collectionId: 'companies' }],
      where: andWhere(filters),
      orderBy: [{ field: { fieldPath: 'name_lower' }, direction: 'ASCENDING' }],
      limit: safeLimit + 1,
      offset: (safePage - 1) * safeLimit,
    },
    safeLimit + 1,
  );
  const hasMore = docs.length > safeLimit;
  const items = docs.slice(0, safeLimit).map((d) => ({ ...d.data, id: d.id }));
  const stats = !trimmed ? await getFirestoreCatalogStats().catch(() => null) : null;
  const total = stats?.total_companies ?? (hasMore ? safePage * safeLimit + safeLimit : (safePage - 1) * safeLimit + items.length);
  return { items, total, page: safePage, limit: safeLimit, nextCursor: hasMore ? String(safePage + 1) : null };
}

export async function getFirestoreCompanyById(id: string): Promise<FirestoreCompanyRecord | null> {
  const hit = companyDocCache.get(id);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  const doc = await getFirestoreDoc<FirestoreCompanyRecord>('companies', id);
  const val = doc ? { ...doc.data, id: doc.id } : null;
  setBounded(companyDocCache, id, val, DOC_TTL_MS, 400);
  return val;
}

// ── Incremental Content-Hash Writes + Durable Queue Recovery ──────────────────
export interface IncrementalSyncResult {
  inserted: number;
  updated: number;
  skippedUnchanged: number;
  queuedPending: number;
  quotaBlocked: boolean;
  errors: string[];
}

export interface DiscoveryQueueItem {
  id: string;
  kind: 'job' | 'company' | 'source' | 'expiry';
  source_id: string;
  content_hash: string;
  payload: Record<string, unknown>;
  status: 'pending' | 'completed' | 'failed';
  attempts: number;
  next_try_at: string;
  last_error: string | null;
  updated_at: string;
}

export interface CatalogWriteAdapter {
  batchGetHashes: (collection: string, ids: string[]) => Promise<Map<string, string>>;
  batchGetMeta?: (
    collection: string,
    ids: string[],
  ) => Promise<
    Map<
      string,
      {
        content_hash?: string;
        updated_at?: string;
        posted_at?: string | null;
        first_discovered_at?: string | null;
        created_at?: string | null;
      }
    >
  >;
  batchGetCompanies?: (ids: string[]) => Promise<Map<string, FirestoreCompanyRecord>>;
  commit: (ops: FirestoreWriteOp[]) => Promise<number>;
  enqueuePending?: (items: DiscoveryQueueItem[]) => Promise<void>;
}

const SPILL_QUEUE_PATH = () =>
  resolve(process.env.FIRESTORE_SPILL_QUEUE_PATH?.trim() || resolve(process.cwd(), '../artifacts/firestore-pending-queue.jsonl'));

export function appendExternalSpillQueue(items: DiscoveryQueueItem[], filePath = SPILL_QUEUE_PATH()): void {
  if (!items.length) return;
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    const lines = items.map((i) => JSON.stringify(i)).join('\n') + '\n';
    appendFileSync(filePath, lines, 'utf8');
  } catch (err) {
    throw new Error('Cannot persist pending discovery work: ' + String(err));
  }
}

export function readExternalSpillQueue(filePath = SPILL_QUEUE_PATH()): DiscoveryQueueItem[] {
  if (!existsSync(filePath)) return [];
  try {
    return readFileSync(filePath, 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as DiscoveryQueueItem);
  } catch (err) {
    throw new Error('Pending discovery file unreadable; preserving it: ' + String(err));
  }
}

export function clearExternalSpillQueue(filePath = SPILL_QUEUE_PATH()): void {
  try {
    if (existsSync(filePath)) writeFileSync(filePath, '', 'utf8');
  } catch {
    // ignore
  }
}

const defaultWriteAdapter: CatalogWriteAdapter = {
  async batchGetHashes(collection, ids) {
    const docs = await batchGetFirestoreDocs<{ content_hash?: string }>(collection, ids, ['content_hash']);
    const out = new Map<string, string>();
    for (const [id, d] of docs) {
      if (typeof d.data.content_hash === 'string') out.set(id, d.data.content_hash);
    }
    return out;
  },
  async batchGetMeta(collection, ids) {
    const docs = await batchGetFirestoreDocs<{
      content_hash?: string;
      updated_at?: string;
      posted_at?: string | null;
      first_discovered_at?: string | null;
      created_at?: string | null;
    }>(collection, ids, ['content_hash', 'updated_at', 'posted_at', 'first_discovered_at', 'created_at']);
    const out = new Map<
      string,
      {
        content_hash?: string;
        updated_at?: string;
        posted_at?: string | null;
        first_discovered_at?: string | null;
        created_at?: string | null;
      }
    >();
    for (const [id, d] of docs) {
      out.set(id, {
        content_hash: d.data.content_hash,
        updated_at: d.data.updated_at,
        posted_at: d.data.posted_at ?? null,
        first_discovered_at: d.data.first_discovered_at ?? null,
        created_at: d.data.created_at ?? null,
      });
    }
    return out;
  },
  async batchGetCompanies(ids) {
    const docs = await batchGetFirestoreDocs<FirestoreCompanyRecord>('companies', ids);
    return new Map([...docs].map(([id, doc]) => [id, doc.data]));
  },
  commit: commitFirestoreWrites,
  async enqueuePending(items) {
    if (!items.length) return;
    // Always persist durably in Postgres `firestore_spill_queue` so items survive Render restarts
    // when Firebase Firestore quota is exhausted (never loses quota-blocked jobs).
    await enqueueSpillItemsSupabase(items).catch(() => {});
    // Keep local JSONL backup best-effort (ephemeral on Render, durable on local runs).
    try {
      appendExternalSpillQueue(items);
    } catch {
      // non-fatal when durable Postgres spill queue is primary
    }
    if (firestoreQuota.snapshot().throttled) return;
    const ops: FirestoreWriteOp[] = items.map((item) => ({
      type: 'set',
      collection: 'discovery_queue',
      id: item.id,
      data: item as unknown as Record<string, unknown>,
    }));
    await commitFirestoreWrites(ops).catch(() => {});
  },
};

export async function upsertJobsIncremental(
  jobs: FirestoreJobRecord[],
  adapter: CatalogWriteAdapter = defaultWriteAdapter,
  options?: { skipIfNewer?: boolean },
): Promise<IncrementalSyncResult> {
  const result: IncrementalSyncResult = {
    inserted: 0,
    updated: 0,
    skippedUnchanged: 0,
    queuedPending: 0,
    quotaBlocked: false,
    errors: [],
  };
  if (!jobs.length) return result;

  // In-batch deduplication by stable doc ID / fingerprint
  const deduped = new Map<string, FirestoreJobRecord>();
  for (const job of jobs) {
    deduped.set(job.id, job);
  }
  const uniqueJobs = Array.from(deduped.values());

  try {
    const ids = uniqueJobs.map((j) => j.id);
    const existingMeta = adapter.batchGetMeta
      ? await adapter.batchGetMeta('jobs', ids)
      : null;
    const existingHashes = existingMeta
      ? null
      : await adapter.batchGetHashes('jobs', ids);
    const ops: FirestoreWriteOp[] = [];
    for (const job of uniqueJobs) {
      const meta = existingMeta?.get(job.id);
      const existingHash = meta ? meta.content_hash : existingHashes?.get(job.id);
      if (existingHash && existingHash === job.content_hash) {
        result.skippedUnchanged++;
        continue;
      }
      // Prevent historical migration from overwriting newer live-scraped Firestore records
      if (options?.skipIfNewer && meta?.updated_at && job.updated_at) {
        const existingMs = Date.parse(meta.updated_at);
        const incomingMs = Date.parse(job.updated_at);
        if (!Number.isNaN(existingMs) && !Number.isNaN(incomingMs) && existingMs > incomingMs) {
          result.skippedUnchanged++;
          continue;
        }
      }
      // Enforce immutable first_discovered_at and original employer posted_at across updates.
      const immutable = preserveImmutableTimestamps(meta, job);
      const safeJob: FirestoreJobRecord = {
        ...job,
        posted_at: immutable.posted_at,
        first_discovered_at: immutable.first_discovered_at ?? job.created_at,
        created_at: meta?.created_at ?? job.created_at,
      };
      ops.push({
        type: 'set',
        collection: 'jobs',
        id: safeJob.id,
        data: safeJob as unknown as Record<string, unknown>,
      });
      if (existingHash) result.updated++;
      else result.inserted++;
    }

    if (ops.length) {
      await adapter.commit(ops);
      clearFirestoreCatalogCache();
    }
  } catch (err) {
    if (err instanceof FirestoreQuotaError || (err instanceof FirestoreApiError && err.status === 429)) {
      result.quotaBlocked = true;
      result.inserted = 0;
      result.updated = 0;
      result.queuedPending = uniqueJobs.length;
      result.errors.push(err.message);
      if (adapter.enqueuePending) {
        const nowIso = new Date().toISOString();
        const nextTry = new Date(Date.now() + 30 * 60_000).toISOString();
        await adapter.enqueuePending(
          uniqueJobs.map((j) => ({
            id: `job_${j.id}`,
            kind: 'job',
            source_id: j.source_id,
            content_hash: j.content_hash,
            payload: j as unknown as Record<string, unknown>,
            status: 'pending',
            attempts: 0,
            next_try_at: nextTry,
            last_error: err.message.slice(0, 300),
            updated_at: nowIso,
          })),
        );
      }
      return result;
    }
    result.inserted = 0;
    result.updated = 0;
    result.errors.push(err instanceof Error ? err.message : String(err));
  }
  return result;
}

export async function upsertCompaniesIncremental(
  companies: FirestoreCompanyRecord[],
  adapter: CatalogWriteAdapter = defaultWriteAdapter,
): Promise<IncrementalSyncResult> {
  const result: IncrementalSyncResult = {
    inserted: 0,
    updated: 0,
    skippedUnchanged: 0,
    queuedPending: 0,
    quotaBlocked: false,
    errors: [],
  };
  if (!companies.length) return result;
  const deduped = new Map<string, FirestoreCompanyRecord>();
  for (const c of companies) deduped.set(c.id, c);
  const unique = Array.from(deduped.values());

  try {
    const existingDocs = adapter.batchGetCompanies ? await adapter.batchGetCompanies(unique.map((c) => c.id)) : null;
    const existingHashes = existingDocs ? new Map([...existingDocs].map(([id, c]) => [id, c.content_hash])) : await adapter.batchGetHashes('companies', unique.map((c) => c.id));
    const ops: FirestoreWriteOp[] = [];
    for (const incoming of unique) {
      const c = mergeCompanyIntelligence(existingDocs?.get(incoming.id), incoming);
      if (existingDocs?.has(incoming.id)) c.content_hash = computeContentHash(c as unknown as Record<string, unknown>);
      const prev = existingHashes.get(c.id);
      if (prev && prev === c.content_hash) {
        result.skippedUnchanged++;
        continue;
      }
      ops.push({
        type: 'set',
        collection: 'companies',
        id: c.id,
        data: c as unknown as Record<string, unknown>,
      });
      if (prev) result.updated++;
      else result.inserted++;
    }
    if (ops.length) { await adapter.commit(ops); clearFirestoreCatalogCache(); }
  } catch (err) {
    if (err instanceof FirestoreQuotaError || (err instanceof FirestoreApiError && err.status === 429)) {
      result.quotaBlocked = true;
      result.inserted = 0;
      result.updated = 0;
      result.queuedPending = unique.length;
      if (adapter.enqueuePending) {
        await adapter.enqueuePending(unique.map((c) => ({
          id: `company_${c.id}`, kind: 'company', source_id: 'company_intelligence',
          content_hash: c.content_hash, payload: c as unknown as Record<string, unknown>,
          status: 'pending', attempts: 0, next_try_at: new Date(Date.now() + 30 * 60_000).toISOString(),
          last_error: err.message.slice(0, 300), updated_at: new Date().toISOString(),
        })));
      }
    }
    result.inserted = 0;
    result.updated = 0;
    result.errors.push(err instanceof Error ? err.message : String(err));
  }
  return result;
}

// ── Expiry, Scraping History, Sources & Checkpoints ───────────────────────────
export async function expireDueFirestoreJobs(nowIso = new Date().toISOString()): Promise<number> {
  const docs = await runFirestoreQuery<{ id: string }>(
    {
      from: [{ collectionId: 'jobs' }],
      select: { fields: [{ fieldPath: 'status' }] },
      where: andWhere([
        eqFilter('status', 'published'),
        opFilter('expires_at', 'LESS_THAN_OR_EQUAL', nowIso),
      ]),
      limit: 200,
    },
    200,
  );
  if (!docs.length) return 0;
  const ops: FirestoreWriteOp[] = docs.map((d) => ({
    type: 'update',
    collection: 'jobs',
    id: d.id,
    data: { status: 'expired', updated_at: nowIso },
    updateFields: ['status', 'updated_at'],
  }));
  await commitFirestoreWrites(ops);
  clearFirestoreCatalogCache();
  return ops.length;
}

export async function recordFirestoreScanRun(run: Record<string, unknown>): Promise<void> {
  const id = String(run.id ?? `${run.source_id ?? 'scan'}_${Date.now()}`);
  const payload = { ...run, id, content_hash: computeContentHash(run), updated_at: new Date().toISOString() };
  await setFirestoreDoc('scan_runs', id, payload);
}

const ATS_BOARDS_TTL_MS = 15 * 60_000;
let atsBoardsCache: CacheEntry<Array<{ id: string; type: string; slug: string; name: string; evidence: string }>> | null = null;

export async function listEnabledFirestoreAtsBoards(): Promise<
  Array<{ id: string; type: string; slug: string; name: string; evidence: string }>
> {
  if (atsBoardsCache && atsBoardsCache.expiresAt > Date.now()) {
    return atsBoardsCache.value;
  }
  const items: Array<{ id: string; type: string; slug: string; name: string; evidence: string }> = [];
  const probe = await probeFirestoreConnection();
  if (!probe.ok) throw new Error('ATS registry unavailable');
  let cursor: string | null = null;
  while (true) {
    const docs: Array<{ id: string; data: { type: string; slug: string; name: string; evidence: string; enabled?: boolean } }> = await runFirestoreQuery<{ type: string; slug: string; name: string; evidence: string; enabled?: boolean }>(
      {
        from: [{ collectionId: 'ats_boards' }],
        select: { fields: [{ fieldPath: 'type' }, { fieldPath: 'slug' }, { fieldPath: 'name' }, { fieldPath: 'evidence' }, { fieldPath: 'enabled' }] },
        ...(cursor ? { where: { fieldFilter: { field: { fieldPath: '__name__' }, op: 'GREATER_THAN', value: { referenceValue: `projects/${probe.projectId}/databases/${probe.databaseId}/documents/ats_boards/${cursor}` } } } } : {}),
        orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
        limit: 200,
      },
      200,
    );
    for (const d of docs) {
      if (d.data.enabled !== true || !d.data.type || !d.data.slug || !d.data.name || !d.data.evidence) continue;
      items.push({ id: d.id, type: d.data.type, slug: d.data.slug, name: d.data.name, evidence: d.data.evidence });
    }
    if (docs.length < 200) break;
    cursor = docs[docs.length - 1].id;
  }
  atsBoardsCache = { value: items, expiresAt: Date.now() + ATS_BOARDS_TTL_MS };
  return items;
}

export async function listFirestoreJobSources(): Promise<Array<Record<string, unknown>>> {
  const docs = await runFirestoreQuery<Record<string, unknown>>(
    {
      from: [{ collectionId: 'job_sources' }],
      limit: 200,
    },
    200,
  );
  return docs.map((d) => ({ ...d.data, id: d.id }));
}

export async function getSyncCheckpoint(name: string): Promise<SyncCheckpointRecord | null> {
  const doc = await getFirestoreDoc<SyncCheckpointRecord>('sync_checkpoints', name);
  return doc ? { ...doc.data, name: doc.id } : null;
}

export async function saveSyncCheckpoint(checkpoint: SyncCheckpointRecord): Promise<void> {
  await setFirestoreDoc(
    'sync_checkpoints',
    checkpoint.name,
    { ...checkpoint, updated_at: new Date().toISOString() } as unknown as Record<string, unknown>,
  );
}

export async function deleteDiscoveryQueueItem(id: string): Promise<void> {
  await deleteFirestoreDoc('discovery_queue', id);
}

export async function updateDiscoveryQueueItem(id: string, patch: Record<string, unknown>): Promise<void> {
  await updateFirestoreDoc('discovery_queue', id, { ...patch, updated_at: new Date().toISOString() });
}
