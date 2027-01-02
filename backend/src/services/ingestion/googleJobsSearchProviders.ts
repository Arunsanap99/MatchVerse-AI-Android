import { createHash } from 'node:crypto';
import { getSupabaseAdminClient } from '../../lib/supabase.js';
import { classifyApplicationMethod } from '../catalog/jobEligibility.js';
import { canonicalJobUrlForDedup } from '../catalog/feedRanking.js';
import { extractRecruitmentEmails } from '../jobDiscovery/companyContactExtractor.js';

const STATE_CACHE_TABLE = 'mv_catalog_cache';
const STATE_CACHE_KEY = 'google_jobs_provider_state:v1';
let stateHydrated = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

export type GoogleJobsProviderId = 'searchapi' | 'serpapi';

interface ProviderState {
  callsToday: number;
  hitsToday: number;
  cacheHits: number;
  errorsToday: number;
  lastStatus: number | null;
  lastError: string | null;
  cooldownUntilMs: number;
  dayKey: string;
}

export interface GoogleJobsDiscoveryItem {
  title: string;
  companyName: string;
  location: string | null;
  applyUrl: string;
  applyPriority: 1 | 2 | 4 | 5;
  provider: GoogleJobsProviderId;
  description: string | null;
  postedAtText: string | null;
  recruitmentEmails: string[];
  logoUrl: string | null;
}

export interface GoogleJobsUrlMatch {
  url: string;
  title: string;
  companyName: string;
  priority: 1 | 2 | 4 | 5;
  provider: GoogleJobsProviderId;
  cached: boolean;
  reason: string;
}

const CACHE_MAX = 2_000;
const HIT_TTL_MS = 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 6 * 60 * 60 * 1000;
const COOLDOWN_QUOTA_MS = 60 * 60 * 1000; // 1h cooldown on 429 / exhausted credits
const COOLDOWN_ERROR_MS = 5 * 60 * 1000; // 5m cooldown on transient failures

const cache = new Map<string, { value: GoogleJobsDiscoveryItem[]; expiresAt: number }>();

function todayKey(nowMs = Date.now()): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function makeState(nowMs = Date.now()): ProviderState {
  return {
    callsToday: 0,
    hitsToday: 0,
    cacheHits: 0,
    errorsToday: 0,
    lastStatus: null,
    lastError: null,
    cooldownUntilMs: 0,
    dayKey: todayKey(nowMs),
  };
}

const states: Record<GoogleJobsProviderId, ProviderState> = {
  searchapi: makeState(),
  serpapi: makeState(),
};

function rollProvider(id: GoogleJobsProviderId, nowMs = Date.now()): ProviderState {
  const s = states[id];
  const tk = todayKey(nowMs);
  if (s.dayKey !== tk) {
    states[id] = makeState(nowMs);
  }
  return states[id];
}

function getKey(id: GoogleJobsProviderId): string {
  return id === 'searchapi'
    ? (process.env.SEARCHAPI_API_KEY ?? '').trim()
    : (process.env.SERPAPI_API_KEY ?? '').trim();
}

export function isProviderConfigured(id: GoogleJobsProviderId): boolean {
  return getKey(id).length > 0;
}

export function isProviderAvailable(id: GoogleJobsProviderId, nowMs = Date.now()): boolean {
  if (!isProviderConfigured(id)) return false;
  const s = rollProvider(id, nowMs);
  return s.cooldownUntilMs <= nowMs;
}

export function getGoogleJobsProviderStatus(nowMs = Date.now()) {
  const summarize = (id: GoogleJobsProviderId) => {
    const s = rollProvider(id, nowMs);
    const configured = isProviderConfigured(id);
    const coolingDown = s.cooldownUntilMs > nowMs;
    return {
      configured,
      available: configured && !coolingDown,
      coolingDown,
      cooldownUntil: coolingDown ? new Date(s.cooldownUntilMs).toISOString() : null,
      callsToday: s.callsToday,
      hitsToday: s.hitsToday,
      cacheHits: s.cacheHits,
      errorsToday: s.errorsToday,
      lastStatus: s.lastStatus,
      lastError: s.lastError,
    };
  };
  return {
    cacheEntries: cache.size,
    searchapi: summarize('searchapi'),
    serpapi: summarize('serpapi'),
  };
}

export function _resetGoogleJobsProvidersForTest(): void {
  cache.clear();
  states.searchapi = makeState();
  states.serpapi = makeState();
  stateHydrated = false;
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}

/**
 * Hydrates persisted credit counters & cooldown timestamps from Supabase `mv_catalog_cache`
 * so Render restarts never lose provider quota tracking. Zero API keys are ever stored.
 */
export async function hydrateGoogleJobsProviderState(force = false): Promise<boolean> {
  if (stateHydrated && !force) return true;
  stateHydrated = true;
  const admin = getSupabaseAdminClient();
  if (!admin) return false;
  try {
    const { data, error } = await admin
      .from(STATE_CACHE_TABLE)
      .select('payload')
      .eq('cache_key', STATE_CACHE_KEY)
      .maybeSingle();
    if (error || !data?.payload || typeof data.payload !== 'object') return false;
    const saved = data.payload as Partial<Record<GoogleJobsProviderId, Partial<ProviderState>>>;
    const tk = todayKey();
    for (const id of ['searchapi', 'serpapi'] as const) {
      const s = saved[id];
      if (!s || s.dayKey !== tk) continue;
      states[id] = {
        dayKey: tk,
        callsToday: Math.max(states[id].callsToday, Number(s.callsToday) || 0),
        hitsToday: Math.max(states[id].hitsToday, Number(s.hitsToday) || 0),
        cacheHits: Math.max(states[id].cacheHits, Number(s.cacheHits) || 0),
        errorsToday: Math.max(states[id].errorsToday, Number(s.errorsToday) || 0),
        lastStatus: typeof s.lastStatus === 'number' ? s.lastStatus : states[id].lastStatus,
        lastError: typeof s.lastError === 'string' ? s.lastError : states[id].lastError,
        cooldownUntilMs: Math.max(states[id].cooldownUntilMs, Number(s.cooldownUntilMs) || 0),
      };
    }
    return true;
  } catch {
    return false;
  }
}

export async function persistGoogleJobsProviderStateNow(): Promise<boolean> {
  const admin = getSupabaseAdminClient();
  if (!admin) return false;
  try {
    const payload = {
      searchapi: { ...states.searchapi },
      serpapi: { ...states.serpapi },
      updatedAt: new Date().toISOString(),
    };
    const { error } = await admin
      .from(STATE_CACHE_TABLE)
      .upsert(
        {
          cache_key: STATE_CACHE_KEY,
          payload,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'cache_key' },
      );
    return !error;
  } catch {
    return false;
  }
}

function scheduleStatePersist(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void persistGoogleJobsProviderStateNow();
  }, 1_500);
  if (typeof persistTimer.unref === 'function') persistTimer.unref();
}

function cacheKey(query: string, location: string): string {
  return createHash('sha256')
    .update(`${query.trim().toLowerCase()}|${location.trim().toLowerCase()}`)
    .digest('hex')
    .slice(0, 24);
}

function isQuotaExhaustedPayload(status: number, errorText: string): boolean {
  if (status === 429 || status === 402 || status === 403) return true;
  return /\b(credit|quota|limit|exceeded|out of searches|insufficient|unauthorized|invalid api key)\b/i.test(errorText);
}

function stripTrackingParams(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim());
    for (const k of [...u.searchParams.keys()]) {
      if (/^utm_/i.test(k) || ['fbclid', 'gclid', 'ref', 'trk'].includes(k.toLowerCase())) {
        u.searchParams.delete(k);
      }
    }
    return u.href;
  } catch {
    return rawUrl.trim();
  }
}

export function extractBestDirectUrlFromOptions(
  rawJob: {
    title?: string;
    company_name?: string;
    apply_link?: string;
    apply_options?: Array<{ link?: string; title?: string }>;
    related_links?: Array<{ link?: string }>;
  },
): { url: string; priority: 1 | 2 | 4 | 5 } | null {
  const candidates: string[] = [];
  if (typeof rawJob.apply_link === 'string' && rawJob.apply_link.trim()) {
    candidates.push(rawJob.apply_link.trim());
  }
  if (Array.isArray(rawJob.apply_options)) {
    for (const opt of rawJob.apply_options) {
      if (typeof opt?.link === 'string' && opt.link.trim()) candidates.push(opt.link.trim());
    }
  }
  if (Array.isArray(rawJob.related_links)) {
    for (const rel of rawJob.related_links) {
      if (typeof rel?.link === 'string' && rel.link.trim()) candidates.push(rel.link.trim());
    }
  }

  let best: { url: string; priority: 1 | 2 | 4 | 5 } | null = null;
  for (const raw of candidates) {
    const cleaned = stripTrackingParams(raw);
    const verdict = classifyApplicationMethod({
      applyUrl: cleaned,
      applyUrlKind: 'direct',
      title: rawJob.title ?? '',
      companyName: rawJob.company_name ?? '',
    });
    if (verdict.priority === 99) continue;
    const prio: 1 | 2 | 4 | 5 = verdict.priority;
    if (!best || prio < best.priority) {
      best = { url: cleaned, priority: prio };
      if (prio === 1) break;
    }
  }
  return best;
}

function normalizeProviderJobs(
  provider: GoogleJobsProviderId,
  rawList: unknown,
): GoogleJobsDiscoveryItem[] {
  if (!Array.isArray(rawList)) return [];
  const seen = new Set<string>();
  const out: GoogleJobsDiscoveryItem[] = [];

  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    const j = entry as {
      title?: string;
      company_name?: string;
      location?: string;
      description?: string;
      thumbnail?: string;
      apply_link?: string;
      apply_options?: Array<{ link?: string; title?: string }>;
      related_links?: Array<{ link?: string }>;
      detected_extensions?: { posted_at?: string };
    };
    const title = typeof j.title === 'string' ? j.title.trim() : '';
    const companyName = typeof j.company_name === 'string' ? j.company_name.trim() : '';
    if (!title || !companyName) continue;

    const best = extractBestDirectUrlFromOptions(j);
    if (!best) continue;

    const dedup = canonicalJobUrlForDedup(best.url);
    if (!dedup || seen.has(dedup)) continue;
    seen.add(dedup);

    const description = typeof j.description === 'string' ? j.description.trim() : null;
    const logoUrl =
      typeof j.thumbnail === 'string' && /^https:\/\//i.test(j.thumbnail.trim()) && !/\.svg(\?|$)/i.test(j.thumbnail)
        ? j.thumbnail.trim()
        : null;

    out.push({
      title,
      companyName,
      location: typeof j.location === 'string' && j.location.trim() ? j.location.trim() : null,
      applyUrl: best.url,
      applyPriority: best.priority,
      provider,
      description,
      postedAtText: j.detected_extensions?.posted_at ?? null,
      recruitmentEmails: description ? extractRecruitmentEmails(description) : [],
      logoUrl,
    });
  }
  return out;
}

async function callSingleProvider(
  provider: GoogleJobsProviderId,
  query: string,
  location: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GoogleJobsDiscoveryItem[] | null> {
  const s = rollProvider(provider);
  const key = getKey(provider);
  if (!key || s.cooldownUntilMs > Date.now()) return null;

  const endpoint =
    provider === 'searchapi'
      ? `https://www.searchapi.io/api/v1/search?engine=google_jobs&q=${encodeURIComponent(query)}&location=${encodeURIComponent(location)}&api_key=${encodeURIComponent(key)}`
      : `https://serpapi.com/search.json?engine=google_jobs&q=${encodeURIComponent(query)}&location=${encodeURIComponent(location)}&api_key=${encodeURIComponent(key)}`;

  s.callsToday += 1;
  try {
    const res = await fetchImpl(endpoint, { signal: AbortSignal.timeout(12_000) });
    s.lastStatus = res.status;
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const errMsg = typeof body.error === 'string' ? body.error.slice(0, 160) : '';

    if (!res.ok || errMsg) {
      s.errorsToday += 1;
      s.lastError = errMsg || `HTTP ${res.status}`;
      if (isQuotaExhaustedPayload(res.status, errMsg)) {
        s.cooldownUntilMs = Date.now() + COOLDOWN_QUOTA_MS;
      } else {
        s.cooldownUntilMs = Date.now() + COOLDOWN_ERROR_MS;
      }
      scheduleStatePersist();
      return null;
    }

    const rawJobs = provider === 'searchapi' ? body.jobs : body.jobs_results;
    const items = normalizeProviderJobs(provider, rawJobs);
    if (items.length > 0) s.hitsToday += items.length;
    s.lastError = null;
    scheduleStatePersist();
    return items;
  } catch (err) {
    s.errorsToday += 1;
    s.lastStatus = null;
    s.lastError = err instanceof Error ? err.message.slice(0, 140) : 'network_error';
    s.cooldownUntilMs = Date.now() + COOLDOWN_ERROR_MS;
    scheduleStatePersist();
    return null;
  }
}

/**
 * Discovers fresh active jobs via SearchAPI.io -> SerpApi automatic failover.
 * Results are cached (24h hit / 6h miss) to minimize credit consumption.
 */
export async function discoverGoogleJobs(input: {
  query: string;
  location?: string;
  maxResults?: number;
  fetchImpl?: typeof fetch;
}): Promise<{ items: GoogleJobsDiscoveryItem[]; cached: boolean; provider: GoogleJobsProviderId | null }> {
  const query = input.query.trim();
  const location = (input.location ?? 'India').trim() || 'India';
  const maxResults = Math.max(1, Math.min(20, input.maxResults ?? 10));
  if (!query) return { items: [], cached: false, provider: null };
  await hydrateGoogleJobsProviderState();

  const ck = cacheKey(query, location);
  const hit = cache.get(ck);
  if (hit && hit.expiresAt > Date.now()) {
    const p = hit.value[0]?.provider ?? 'searchapi';
    rollProvider(p).cacheHits += 1;
    return { items: hit.value.slice(0, maxResults), cached: true, provider: hit.value[0]?.provider ?? null };
  }

  for (const provider of ['searchapi', 'serpapi'] as const) {
    if (!isProviderAvailable(provider)) continue;
    const items = await callSingleProvider(provider, query, location, input.fetchImpl);
    if (items !== null) {
      if (cache.size >= CACHE_MAX) {
        const oldest = cache.keys().next().value;
        if (oldest) cache.delete(oldest);
      }
      cache.set(ck, { value: items, expiresAt: Date.now() + (items.length ? HIT_TTL_MS : MISS_TTL_MS) });
      return { items: items.slice(0, maxResults), cached: false, provider };
    }
  }

  return { items: [], cached: false, provider: null };
}

function normToken(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * Resolves a missing direct application URL using SearchAPI.io / SerpApi Google Jobs.
 * Verifies company name + role overlap before accepting any candidate.
 */
export async function searchJobUrlWithGoogleJobs(input: {
  companyName: string;
  title: string;
  location?: string | null;
  fetchImpl?: typeof fetch;
}): Promise<GoogleJobsUrlMatch | null> {
  if (!isProviderAvailable('searchapi') && !isProviderAvailable('serpapi')) return null;

  const targetCompany = normToken(input.companyName);
  const targetTitleWords = normToken(input.title)
    .split(' ')
    .filter((w) => w.length >= 3);
  if (!targetCompany || !targetTitleWords.length) return null;

  const location = (input.location ?? 'India').split(',')[0].trim() || 'India';
  const query = `${input.companyName.trim()} ${input.title.trim()}`;
  const res = await discoverGoogleJobs({ query, location, maxResults: 10, fetchImpl: input.fetchImpl });
  if (!res.items.length) return null;

  let best: GoogleJobsUrlMatch | null = null;
  for (const item of res.items) {
    const itemCompany = normToken(item.companyName);
    if (!itemCompany.includes(targetCompany) && !targetCompany.includes(itemCompany)) continue;

    const itemTitle = normToken(item.title);
    const hits = targetTitleWords.filter((w) => itemTitle.includes(w)).length;
    const overlap = hits / targetTitleWords.length;
    if (overlap < 0.5) continue;

    if (!best || item.applyPriority < best.priority) {
      best = {
        url: item.applyUrl,
        title: item.title,
        companyName: item.companyName,
        priority: item.applyPriority,
        provider: item.provider,
        cached: res.cached,
        reason: `Matched ${item.provider} Google Jobs (${Math.round(overlap * 100)}% title match)`,
      };
      if (best.priority === 1) break;
    }
  }
  return best;
}
