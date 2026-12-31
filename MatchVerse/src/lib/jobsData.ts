import { cleanPosting } from '@/components/mv/cleanPosting';
import { resolveApplyTarget, safeVerifiedContactUrl, type ApplyUrlKind } from '@/lib/directApply';
import { getSupabaseClient, isSupabaseConfigured } from '@/lib/supabase';

export interface LiveJob {
  id: string;
  minYears?: number;
  title: string;
  companyId: string | null;
  companyName: string;
  company?: { logo_url?: string | null; website?: string | null; careers_url?: string | null } | null;
  location: string | null;
  country: string | null;
  remote: boolean;
  employmentType: string | null;
  experienceLevel: string | null;
  salaryText: string | null;
  descriptionText: string | null;
  applyUrl: string;
  applyUrlKind?: ApplyUrlKind;
  jobDetailsUrl?: string | null;
  companyWebsiteUrl?: string | null;
  companyCareersUrl?: string | null;
  sourceId: string | null;
  sources: { sourceId?: string; applyUrl?: string; jobDetailsUrl?: string; companyWebsiteUrl?: string; companyCareersUrl?: string; applyUrlKind?: ApplyUrlKind }[];
  skills: string[];
  postedAt: string | null;
  firstDiscoveredAt?: string | null;
  postedDateSource?: 'employer' | 'discovered';
  freshnessBucket?: 'today' | '24h' | '7d' | '30d' | 'stale';
  addedLabel?: string | null;
  expiresAt: string | null;
  recruitmentEmail?: string | null;
  recruitmentPhone?: string | null;
}

export interface LiveCompany {
  id: string;
  slug: string;
  name: string;
  website: string | null;
  careersUrl: string | null;
  logoUrl: string | null;
  industry: string | null;
  location: string | null;
}

const CARD_COLS =
  'id, min_years, title, company_id, company_name, company:companies(logo_url,website,careers_url), location, country, remote, employment_type, experience_level, salary_text, apply_url, apply_url_kind, source_id, sources, skills, posted_at, expires_at';

const JOBS_CACHE_TTL_MS = 15_000;
const JOBS_CACHE_MAX = 20;
const jobsCache = new Map<string, { value: { items: LiveJob[]; total: number; nextCursor?: string | null }; expiresAt: number }>();
const jobsInflight = new Map<string, Promise<{ items: LiveJob[]; total: number; nextCursor?: string | null }>>();
let countsCache: { value: { jobs: number; companies: number }; expiresAt: number } | null = null;
let countsInflight: Promise<{ jobs: number; companies: number }> | null = null;

export function invalidateJobsListCache(): void {
  jobsCache.clear();
  countsCache = null;
}

const API_BASE = (process.env.EXPO_PUBLIC_API_BASE_URL ?? process.env.EXPO_PUBLIC_ADMIN_API ?? '').trim().replace(/\/+$/, '');
const API_TIMEOUT_MS = 8_000;

function mapApiJob(r: Record<string, unknown>): LiveJob {
  const rawSources = Array.isArray(r.sources) ? (r.sources as LiveJob['sources']) : [];
  const companyObj = r.company && typeof r.company === 'object' ? (r.company as LiveJob['company']) : null;
  const logoFallback =
    typeof r.companyLogoUrl === 'string'
      ? r.companyLogoUrl
      : typeof r.company_logo_url === 'string'
        ? r.company_logo_url
        : null;
  const company = companyObj ?? (logoFallback ? { logo_url: logoFallback, website: (typeof r.companyWebsiteUrl === 'string' ? r.companyWebsiteUrl : null), careers_url: (typeof r.companyCareersUrl === 'string' ? r.companyCareersUrl : null) } : null);
  return mapJob({
    id: r.id,
    min_years: r.minYears,
    title: r.title,
    company_id: r.companyId,
    company_name: r.companyName,
    company,
    location: r.location,
    country: r.country,
    remote: r.remote,
    employment_type: r.employmentType,
    experience_level: r.experienceLevel,
    salary_text: r.salary ?? r.salaryText,
    description_text: r.description ?? r.descriptionText,
    apply_url: r.applyUrl,
    apply_url_kind: r.applyUrlKind,
    job_details_url: r.jobDetailsUrl,
    company_website_url: r.companyWebsiteUrl,
    company_careers_url: r.companyCareersUrl,
    source_id: r.source ?? r.sourceId,
    sources: rawSources,
    skills: r.skills,
    posted_at: r.postedAt,
    first_discovered_at: r.firstDiscoveredAt,
    posted_date_source: r.postedDateSource,
    freshness_bucket: r.freshnessBucket,
    added_label: r.addedLabel,
    expires_at: r.deadline ?? r.expiresAt,
    recruitment_email: r.recruitmentEmail,
    recruitment_phone: r.recruitmentPhone,
  });
}

async function fetchCatalogApi<T>(path: string): Promise<T | null> {
  if (!API_BASE) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), API_TIMEOUT_MS);
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, '\\$&');
}

export function clearJobsDataCache(): void {
  jobsCache.clear();
  countsCache = null;
}

function decodeField(v: unknown): string {
  return typeof v === 'string' && v.includes('&') ? cleanPosting(v) : String(v ?? '');
}

function mapJob(r: Record<string, unknown>): LiveJob {
  const sources = Array.isArray(r.sources) ? (r.sources as LiveJob['sources']) : [];
  const primaryRef = sources[0];
  const company = r.company as LiveJob['company'];
  const rawApplyUrl = String(r.apply_url ?? '');
  const resolved = resolveApplyTarget({
    applyUrl: rawApplyUrl,
    jobDetailsUrl:
      (typeof r.job_details_url === 'string' ? r.job_details_url : null) ??
      primaryRef?.jobDetailsUrl ??
      null,
    companyWebsiteUrl:
      (typeof r.company_website_url === 'string' ? r.company_website_url : null) ??
      primaryRef?.companyWebsiteUrl ??
      company?.website ??
      null,
    companyCareersUrl:
      (typeof r.company_careers_url === 'string' ? r.company_careers_url : null) ??
      primaryRef?.companyCareersUrl ??
      company?.careers_url ??
      null,
    applyUrlKind:
      (r.apply_url_kind === 'direct' || r.apply_url_kind === 'listing' || r.apply_url_kind === 'unavailable' ? r.apply_url_kind : null) ??
      primaryRef?.applyUrlKind ??
      null,
    expiresAt: typeof r.expires_at === 'string' ? r.expires_at : null,
    company,
  });
  return {
    id: String(r.id),
    minYears: Number(r.min_years) || 0,
    title: decodeField(r.title),
    companyId: typeof r.company_id === 'string' ? r.company_id : null,
    companyName: decodeField(r.company_name),
    company,
    location: typeof r.location === 'string' ? decodeField(r.location) : null,
    country: typeof r.country === 'string' ? decodeField(r.country) : null,
    remote: Boolean(r.remote),
    employmentType: typeof r.employment_type === 'string' ? decodeField(r.employment_type) : null,
    experienceLevel: typeof r.experience_level === 'string' ? decodeField(r.experience_level) : null,
    salaryText: typeof r.salary_text === 'string' ? decodeField(r.salary_text) : null,
    descriptionText: typeof r.description_text === 'string' ? r.description_text : null,
    applyUrl: resolved.url ?? rawApplyUrl,
    applyUrlKind: resolved.kind,
    jobDetailsUrl: resolved.jobDetailsUrl,
    companyWebsiteUrl: resolved.companyWebsiteUrl,
    companyCareersUrl: resolved.companyCareersUrl,
    sourceId: typeof r.source_id === 'string' ? r.source_id : null,
    sources,
    skills: Array.isArray(r.skills) ? r.skills.map(String) : [],
    postedAt: typeof r.posted_at === 'string' ? r.posted_at : null,
    firstDiscoveredAt:
      typeof r.first_discovered_at === 'string'
        ? r.first_discovered_at
        : typeof r.created_at === 'string'
          ? r.created_at
          : null,
    postedDateSource:
      r.posted_date_source === 'employer' || r.posted_date_source === 'discovered'
        ? r.posted_date_source
        : typeof r.posted_at === 'string' && r.posted_at
          ? 'employer'
          : 'discovered',
    freshnessBucket:
      r.freshness_bucket === 'today' ||
      r.freshness_bucket === '24h' ||
      r.freshness_bucket === '7d' ||
      r.freshness_bucket === '30d' ||
      r.freshness_bucket === 'stale'
        ? r.freshness_bucket
        : undefined,
    addedLabel: typeof r.added_label === 'string' ? r.added_label : null,
    expiresAt: typeof r.expires_at === 'string' ? r.expires_at : null,
    recruitmentEmail:
      typeof r.recruitment_email === 'string' && r.recruitment_email.includes('@')
        ? r.recruitment_email.trim()
        : resolved.url && resolved.url.toLowerCase().startsWith('mailto:')
          ? resolved.url.slice(7).split('?')[0].trim()
          : null,
    recruitmentPhone:
      typeof r.recruitment_phone === 'string' && r.recruitment_phone.trim()
        ? r.recruitment_phone.trim()
        : resolved.url && resolved.url.toLowerCase().startsWith('tel:')
          ? resolved.url.slice(4).trim()
          : null,
  };
}

export function formatRelativeDate(iso: string | null): string {
  if (!iso) return '';
  const diffMs = Date.now() - Date.parse(iso);
  if (Number.isNaN(diffMs) || diffMs < 0) return '';
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'Just now';
  const hrs = Math.floor(diffMs / 3_600_000);
  if (hrs < 1) return `${mins} min ago`;
  if (hrs === 1) return '1 hour ago';
  if (hrs < 24) return `${hrs} hours ago`;
  const days = Math.floor(hrs / 24);
  if (days === 1) return '1 day ago';
  if (days < 30) return `${days} days ago`;
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

export function formatAddedLabel(job: Pick<LiveJob, 'addedLabel' | 'firstDiscoveredAt' | 'postedAt'>): string {
  // Always compute from real immutable firstDiscoveredAt (or original employer postedAt)
  // so cached cards never show stale "Added just now" or fake/dummy dates.
  const iso = job.firstDiscoveredAt ?? job.postedAt;
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const prefix = job.firstDiscoveredAt ? 'Added' : 'Posted';
  const diffMs = Math.max(0, Date.now() - ms);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return `${prefix} just now`;
  if (mins < 60) return `${prefix} ${mins} min ago`;
  const hrs = Math.floor(diffMs / 3_600_000);
  if (hrs === 1) return `${prefix} 1 hour ago`;
  if (hrs < 24) return `${prefix} ${hrs} hours ago`;
  const d = new Date(ms);
  const days = Math.floor(diffMs / 86_400_000);
  if (days <= 1) return `${prefix} 1 day ago`;
  if (days < 30) return `${prefix} ${days} days ago`;
  return `${prefix} ${d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`;
}

export function formatOriginalPostedDate(job: Pick<LiveJob, 'postedAt' | 'firstDiscoveredAt' | 'postedDateSource'>): string {
  if (job.postedAt && !Number.isNaN(Date.parse(job.postedAt))) {
    return `Posted by employer: ${new Date(job.postedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}`;
  }
  if (job.firstDiscoveredAt && !Number.isNaN(Date.parse(job.firstDiscoveredAt))) {
    return `Posting date unavailable · Discovered: ${new Date(job.firstDiscoveredAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}`;
  }
  return 'Posting date unavailable';
}

/**
 * Fetches newly discovered published jobs from the dedicated `/jobs/recently-added`
 * endpoint ordered strictly by immutable `first_discovered_at DESC` across Firebase
 * and Supabase. Never derives from the Home 50 slice.
 */
export async function fetchRecentlyAddedJobs(params?: {
  page?: number;
  limit?: number;
  region?: 'all' | 'india' | 'international' | 'remote';
}): Promise<{ items: LiveJob[]; total: number; nextCursor: string | null }> {
  const limit = Math.min(50, Math.max(1, params?.limit ?? 10));
  const page = Math.max(1, params?.page ?? 1);
  const market = params?.region === 'all' ? 'all' : 'india';
  if (API_BASE) {
    const apiData = await fetchCatalogApi<{
      items?: Record<string, unknown>[];
      total?: number;
      nextCursor?: string | null;
    }>(`/api/v1/recruitment/jobs/recently-added?market=${encodeURIComponent(market)}&page=${page}&limit=${limit}`);
    if (apiData && Array.isArray(apiData.items)) {
      const items = apiData.items.map(mapApiJob);
      return {
        items,
        total: typeof apiData.total === 'number' ? apiData.total : items.length,
        nextCursor: apiData.nextCursor ?? null,
      };
    }
  }
  const fallback = await fetchPublishedJobs({
    region: params?.region ?? 'india',
    sort: 'Newest',
    offset: (page - 1) * limit,
    limit,
  });
  return {
    items: fallback.items,
    total: fallback.total,
    nextCursor: (page - 1) * limit + fallback.items.length < fallback.total ? String(page + 1) : null,
  };
}

export async function fetchPublishedJobs(params?: {
  category?: string;
  company?: string;
  sort?: string;
  pay?: boolean;
  kind?: string;
  q?: string;
  remote?: boolean;
  region?: 'all' | 'india' | 'international' | 'remote';
  location?: string;
  companyId?: string;
  limit?: number;
  offset?: number;
  page?: number;
}): Promise<{ items: LiveJob[]; total: number; nextCursor?: string | null }> {
  if (!isSupabaseConfigured) {
    throw new Error('Supabase is not configured.');
  }
  const supabase = getSupabaseClient();
  const limit = Math.min(50, Math.max(1, params?.limit ?? 20));
  const page = Math.max(1, params?.page ?? Math.floor(Math.max(0, params?.offset ?? 0) / limit) + 1);
  const offset = params?.page ? (page - 1) * limit : Math.max(0, params?.offset ?? 0);
  const canCache = offset === 0 && !params?.companyId;
  const cacheKey = canCache
    ? JSON.stringify({
        c: params?.category ?? '',
        co: params?.company ?? '',
        s: params?.sort ?? '',
        p: Boolean(params?.pay),
        k: params?.kind ?? '',
        q: params?.q ?? '',
        r: params?.remote ?? null,
        rg: params?.region ?? '',
        l: params?.location ?? '',
        lm: limit,
      })
    : '';
  let staleHit: { value: { items: LiveJob[]; total: number; nextCursor?: string | null }; expiresAt: number } | undefined;
  if (canCache) {
    const hit = jobsCache.get(cacheKey);
    const nowMs = Date.now();
    if (
      hit &&
      hit.expiresAt > nowMs &&
      !hit.value.items.some((j) => j.expiresAt && Date.parse(j.expiresAt) <= nowMs)
    ) {
      return hit.value;
    }
    if (hit && hit.value.items.length > 0 && !hit.value.items.some((j) => j.expiresAt && Date.parse(j.expiresAt) <= nowMs)) {
      staleHit = hit;
    }
    const pending = jobsInflight.get(cacheKey);
    if (pending) return pending;
  }

  let query = supabase
    .from('jobs')
    .select(CARD_COLS, { count: 'estimated' })
    .eq('status', 'published')
    .or('expires_at.is.null,expires_at.gt.' + new Date().toISOString())
    .order(
      params?.sort === 'Company' ? 'company_name' : params?.sort === 'Salary' ? 'salary_min' : 'posted_at',
      { ascending: params?.sort === 'Company', nullsFirst: false },
    )
    .order('id')
    .range(offset, offset + limit - 1);

  if (params?.company?.trim()) query = query.ilike('company_name', '%' + escapeLike(params.company.trim()) + '%');
  if (params?.pay) query = query.not('salary_text', 'is', null);
  if (params?.kind) query = query.ilike('employment_type', '%' + escapeLike(params.kind) + '%');
  switch (params?.category) {
    case 'Freshers':
      query = query
        .or(
          'min_years.eq.0,min_years.is.null,title.ilike.*junior*,title.ilike.*new grad*,title.ilike.*graduate*,title.ilike.*fresher*,title.ilike.*entry level*,experience_level.ilike.*entry*',
        )
        .not('title', 'imatch', 'senior|manager|principal|director|lead|staff|architect');
      break;
    case 'Internships':
      query = query.or('title.imatch."(^| )intern(ship|s)?( |$)",employment_type.ilike.*intern*');
      break;
    case 'Experienced':
      query = query.or(
        'min_years.gt.0,title.ilike.*senior*,title.ilike.*manager*,title.ilike.*staff*,title.ilike.*lead*,experience_level.ilike.*senior*',
      );
      break;
    case 'Remote':
      query = query.eq('remote', true);
      break;
    case 'Campus':
      query = query.ilike('title', '%campus%').not('title', 'ilike', '%off%campus%');
      break;
    case 'Off-Campus':
      query = query.ilike('title', '%off%campus%');
      break;
    case 'Tech':
      query = query.or(
        'skills.cs.{Tech},title.ilike.*software*,title.ilike.*developer*,title.ilike.*engineer*,title.ilike.*data *,title.ilike.*devops*,title.ilike.*cloud*,title.ilike.*security*,title.ilike.*frontend*,title.ilike.*backend*,title.ilike.*full stack*,title.ilike.*ai/ml*,title.ilike.*machine learning*,title.ilike.*qa *',
      );
      break;
    case 'Non-Tech':
      query = query.or(
        'skills.cs.{Non-Tech},title.ilike.*sales*,title.ilike.*marketing*,title.ilike.*human resource*,title.ilike.*recruiter*,title.ilike.*talent acquisition*,title.ilike.*finance*,title.ilike.*accountant*,title.ilike.*business development*,title.ilike.*operations*,title.ilike.*customer support*,title.ilike.*customer success*,title.ilike.*content writer*,title.ilike.*copywriter*,title.ilike.*supply chain*,title.ilike.*logistics*,title.ilike.*procurement*,title.ilike.*legal*,title.ilike.*compliance*,title.ilike.*hr *',
      );
      break;
    case 'Latest Hiring':
      query = query.gte('posted_at', new Date(Date.now() - 14 * 86400000).toISOString());
      break;
  }
  if (params?.q?.trim()) {
    const cleanQ = escapeLike(params.q.trim());
    query = query.or(`company_name.ilike.%${cleanQ}%,title.ilike.%${cleanQ}%`);
  }
  if (params?.remote !== undefined) {
    query = query.eq('remote', params.remote);
  }
  if (params?.region === 'remote') {
    query = query.eq('remote', true);
  } else if (params?.region === 'india') {
    query = query.or(
      'country.ilike.%india%,country.eq.IN,location.ilike.%india%,location.ilike.%bangalore%,location.ilike.%bengaluru%,location.ilike.%hyderabad%,location.ilike.%pune%,location.ilike.%mumbai%,location.ilike.%delhi%,location.ilike.%noida%,location.ilike.%gurgaon%,location.ilike.%gurugram%,location.ilike.%chennai%,location.ilike.%kolkata%,location.ilike.%ahmedabad%,location.ilike.%jaipur%,location.ilike.%kochi%,location.ilike.%indore%,location.ilike.%chandigarh%,location.ilike.%maharashtra%,location.ilike.%karnataka%,location.ilike.%tamil nadu%,location.ilike.%telangana%,location.ilike.%gujarat%,location.ilike.%rajasthan%',
    );
  } else if (params?.region === 'international') {
    query = query.not('country', 'ilike', '%india%').neq('country', 'IN');
  }
  if (params?.region !== 'international') {
    // Keep default feeds in English (exclude non-English regional boards like Sweden/Brazil)
    query = query.not('source_id', 'in', '(jobtech_sweden,gupy)');
  }
  if (params?.location?.trim()) {
    query = query.ilike('location', `%${escapeLike(params.location.trim())}%`);
  }
  if (params?.companyId) {
    query = query.eq('company_id', params.companyId);
  }

  const NON_ENGLISH_RE =
    /\b(till|och|för|med|sverige|söker|vi\s+söker|tjänst|anställning|händig|tekniker|m\/w\/d|w\/m\/d|d\/m\/w|h\/f|f\/h|gesucht|für|und|desenvolvedor|analista\s+de|estágio|vaga\s+de|código\s+da\s+vaga|ingenieur|kaufmann|kauffrau|mitarbeiter)\b|[åäöÅÄÖ]/i;
  const run = (async () => {
    // Route catalog reads through the backend API first so JOB_CATALOG_PROVIDER (firebase/supabase/auto)
    // controls reads centrally with zero impact on Supabase Auth, saved jobs, applications, or billing.
    if (API_BASE) {
      const sp = new URLSearchParams();
      const page = Math.floor(offset / limit) + 1;
      sp.set('page', String(page));
      sp.set('limit', String(limit));
      if (params?.q?.trim()) sp.set('q', params.q.trim());
      if (params?.company?.trim()) sp.set('company', params.company.trim());
      if (params?.companyId) sp.set('companyId', params.companyId);
      if (params?.location?.trim()) sp.set('location', params.location.trim());
      if (params?.kind) sp.set('employmentType', params.kind);
      if (params?.pay) sp.set('hasSalary', 'true');
      if (params?.remote !== undefined) sp.set('remote', String(params.remote));
      if (params?.sort === 'Company') sp.set('sort', 'company');
      else if (params?.sort === 'Salary') sp.set('sort', 'salary');
      if (params?.region === 'india') sp.set('market', 'india');
      else if (params?.region === 'all') sp.set('market', 'all');
      else if (params?.region === 'remote') sp.set('remote', 'true');
      switch (params?.category) {
        case 'Freshers': sp.set('experience', 'fresher'); break;
        case 'Internships': sp.set('experience', 'intern'); break;
        case 'Experienced': sp.set('experience', 'experienced'); break;
        case 'Remote': sp.set('remote', 'true'); break;
        case 'Campus': sp.set('driveType', 'campus'); break;
        case 'Off-Campus': sp.set('driveType', 'off-campus'); break;
        case 'Tech': sp.set('category', 'tech'); break;
        case 'Non-Tech': sp.set('category', 'non-tech'); break;
        case 'Latest Hiring': sp.set('postedWithinDays', '14'); break;
      }
      const apiData = await fetchCatalogApi<{ items?: Record<string, unknown>[]; total?: number; nextCursor?: string | null }>(
        `/api/v1/recruitment/jobs?${sp.toString()}`,
      );
      if (apiData && Array.isArray(apiData.items)) {
        const mapped = apiData.items.map(mapApiJob);
        const items =
          params?.region === 'international'
            ? mapped
            : mapped.filter((j) => !NON_ENGLISH_RE.test(`${j.title} ${j.location ?? ''}`));
        const apiResult = {
          items,
          total: typeof apiData.total === 'number' ? apiData.total : items.length,
          nextCursor: apiData.nextCursor ?? null,
        };
        if (canCache) {
          if (jobsCache.size >= JOBS_CACHE_MAX) {
            const oldest = jobsCache.keys().next().value;
            if (oldest) jobsCache.delete(oldest);
          }
          jobsCache.set(cacheKey, { value: apiResult, expiresAt: Date.now() + JOBS_CACHE_TTL_MS });
        }
        return apiResult;
      }
    }

    const { data, count, error } = await query;
    if (error) {
      if (staleHit) return staleHit.value;
      throw new Error(error.message);
    }
    const mapped = (data ?? []).map((r) => mapJob(r as Record<string, unknown>));
    const items =
      params?.region === 'international'
        ? mapped
        : mapped.filter((j) => !NON_ENGLISH_RE.test(`${j.title} ${j.location ?? ''}`));
    const result = {
      items,
      total: count ?? 0,
      nextCursor: count && offset + limit < count ? String(page + 1) : null,
    };
    if (canCache) {
      if (jobsCache.size >= JOBS_CACHE_MAX) {
        const oldest = jobsCache.keys().next().value;
        if (oldest) jobsCache.delete(oldest);
      }
      jobsCache.set(cacheKey, { value: result, expiresAt: Date.now() + JOBS_CACHE_TTL_MS });
    }
    return result;
  })();

  if (canCache) {
    jobsInflight.set(cacheKey, run);
    run.finally(() => jobsInflight.delete(cacheKey)).catch(() => {});
  }
  return run;
}

export async function fetchPublishedJobById(jobId: string): Promise<LiveJob | null> {
  if (API_BASE) {
    const apiDoc = await fetchCatalogApi<Record<string, unknown>>(
      `/api/v1/recruitment/jobs/${encodeURIComponent(jobId)}`,
    );
    if (apiDoc && typeof apiDoc.id === 'string') {
      return mapApiJob(apiDoc);
    }
  }
  // Check local in-memory list cache so active jobs opened from Home/Jobs/Matches never
  // falsely show "expired" during transient backend 429/503/timeout responses.
  const nowMs = Date.now();
  for (const entry of jobsCache.values()) {
    const found = entry.value.items.find((j) => j.id === jobId);
    if (found && (!found.expiresAt || Date.parse(found.expiresAt) > nowMs)) {
      return found;
    }
  }
  if (!isSupabaseConfigured) throw new Error('Unable to load job right now. Please retry.');
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from('jobs')
    .select(`${CARD_COLS}, description_text`)
    .eq('id', jobId)
    .eq('status', 'published')
    .or('expires_at.is.null,expires_at.gt.' + new Date().toISOString())
    .maybeSingle();

  if (error) throw new Error('Unable to load job right now. Please retry.');
  return data ? mapJob(data as Record<string, unknown>) : null;
}

export async function fetchCompanies(params?: { q?: string; limit?: number }): Promise<LiveCompany[]> {
  if (API_BASE) {
    const sp = new URLSearchParams();
    sp.set('limit', String(Math.min(50, params?.limit ?? 20)));
    if (params?.q?.trim()) sp.set('q', params.q.trim());
    const apiRes = await fetchCatalogApi<{ items?: Record<string, unknown>[] }>(
      `/api/v1/recruitment/companies?${sp.toString()}`,
    );
    if (apiRes && Array.isArray(apiRes.items)) {
      return apiRes.items.map((c) => ({
        id: String(c.id),
        slug: String(c.slug ?? ''),
        name: String(c.name ?? ''),
        website: typeof c.website === 'string' ? c.website : null,
        careersUrl: typeof c.careersUrl === 'string' ? c.careersUrl : typeof c.careers_url === 'string' ? c.careers_url : null,
        logoUrl: typeof c.logoUrl === 'string' ? c.logoUrl : typeof c.logo_url === 'string' ? c.logo_url : null,
        industry: typeof c.industry === 'string' ? c.industry : null,
        location: typeof c.location === 'string' ? c.location : null,
      }));
    }
  }
  if (!isSupabaseConfigured) throw new Error('Supabase is not configured.');
  const supabase = getSupabaseClient();
  const cutoffIso = new Date(Date.now() - 30 * 86_400_000).toISOString();
  let query = supabase
    .from('companies')
    .select('id, slug, name, website, careers_url, logo_url, industry, location, jobs!inner(id)')
    .eq('jobs.status', 'published')
    .gte('jobs.posted_at', cutoffIso)
    .limit(1, { referencedTable: 'jobs' })
    .order('name', { ascending: true })
    .limit(Math.min(50, params?.limit ?? 20));

  if (params?.q?.trim()) {
    query = query.ilike('name', `%${params.q.trim()}%`);
  }
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return (data ?? []).map((c) => ({
    id: String(c.id),
    slug: String(c.slug),
    name: String(c.name),
    website: typeof c.website === 'string' ? c.website : null,
    careersUrl: typeof c.careers_url === 'string' ? c.careers_url : null,
    logoUrl: typeof c.logo_url === 'string' ? c.logo_url : null,
    industry: typeof c.industry === 'string' ? c.industry : null,
    location: typeof c.location === 'string' ? c.location : null,
  }));
}

export async function fetchCatalogCounts(): Promise<{ jobs: number; companies: number }> {
  if (countsCache && countsCache.expiresAt > Date.now()) return countsCache.value;
  if (countsInflight) return countsInflight;
  countsInflight = (async () => {
    if (API_BASE) {
      const ov = await fetchCatalogApi<{ publishedJobs?: number; totalJobs?: number; totalCompanies?: number; companies?: number }>(
        '/api/v1/recruitment/overview',
      );
      if (ov && (typeof ov.publishedJobs === 'number' || typeof ov.totalJobs === 'number')) {
        const val = {
          jobs: ov.publishedJobs ?? ov.totalJobs ?? 0,
          companies: ov.totalCompanies ?? ov.companies ?? 0,
        };
        countsCache = { value: val, expiresAt: Date.now() + 30_000 };
        return val;
      }
    }
    if (!isSupabaseConfigured) return { jobs: 0, companies: 0 };
    const supabase = getSupabaseClient();
    const [j, c] = await Promise.all([
      supabase
        .from('jobs')
        .select('id', { count: 'estimated', head: true })
        .eq('status', 'published')
        .or('expires_at.is.null,expires_at.gt.' + new Date().toISOString()),
      supabase
        .from('companies')
        .select('id,jobs!inner(id)', { count: 'exact', head: true })
        .eq('jobs.status', 'published'),
    ]);
    const val = { jobs: j.count ?? 0, companies: c.count ?? 0 };
    countsCache = { value: val, expiresAt: Date.now() + 30_000 };
    return val;
  })().finally(() => {
    countsInflight = null;
  });
  return countsInflight;
}

export const boards = [
  ['greenhouse', 'alphasense', 'AlphaSense'],
  ['greenhouse', 'anthropic', 'Anthropic'],
  ['greenhouse', 'yugabyte', 'Yugabyte'],
  ['greenhouse', 'newrelic', 'New Relic'],
  ['greenhouse', 'mixpanel', 'Mixpanel'],
  ['greenhouse', 'druva', 'Druva'],
  ['workable', 'trexquant', 'Trexquant Investment'],
  ['smartrecruiters', 'Freshworks', 'Freshworks'],
  ['greenhouse', 'gitlab', 'GitLab'],
  ['greenhouse', 'okta', 'Okta'],
  ['greenhouse', 'datadog', 'Datadog'],
  ['greenhouse', 'zscaler', 'Zscaler'],
  ['greenhouse', 'purestorage', 'Pure Storage'],
  ['ashby', 'notion', 'Notion'],
  ['ashby', 'atlan', 'Atlan'],
  ['ashby', 'openai', 'OpenAI'],
  ['greenhouse', 'airbnb', 'Airbnb'],
  ['greenhouse', 'stripe', 'Stripe'],
  ['greenhouse', 'rubrik', 'Rubrik'],
  ['greenhouse', 'mongodb', 'MongoDB'],
  ['lever', 'meesho', 'Meesho'],
  ['lever', 'paytm', 'Paytm'],
  ['ashby', 'sarvam', 'Sarvam AI'],
  ['greenhouse', 'razorpaysoftwareprivatelimited', 'Razorpay'],
  ['greenhouse', 'twilio', 'Twilio'],
  ['greenhouse', 'deliveroo', 'Deliveroo'],
  ['lever', 'cred', 'CRED'],
  ['greenhouse', 'groww', 'Groww'],
  ['lever', 'palantir', 'Palantir'],
  ['ashby', 'linear', 'Linear'],
  ['ashby', 'aiprise', 'AiPrise'],
] as const;
const hosts: Record<string, string[]> = {
  workable: ['apply.workable.com'],
  smartrecruiters: ['jobs.smartrecruiters.com'],
  lever: ['jobs.lever.co'],
  ashby: ['jobs.ashbyhq.com'],
  greenhouse: ['job-boards.eu.greenhouse.io', 'job-boards.greenhouse.io', 'boards.greenhouse.io'],
};
const norm = (v: string) => v.trim().toLowerCase().replace(/\s+/g, ' ');
export function boardFor(source: string, company: string, url: string) {
  try {
    const u = new URL(url);
    if (source === 'greenhouse' && /^\?gh_jid=\d+$/.test(u.search)) {
      const id = u.search.slice(8);
      const urls: Record<string, string> = {
        druva: 'https://www.druva.com/why-druva/explore/careers/jobs/' + id + '/',
        stripe: 'https://stripe.com/jobs/search',
        okta: 'https://www.okta.com/company/careers/job-listing/',
        datadog: 'https://careers.datadoghq.com/detail/' + id + '/',
        airbnb: 'https://careers.airbnb.com/positions/' + id,
        rubrik: 'https://www.rubrik.com/company/careers/departments/job.' + id,
        mongodb: 'https://www.mongodb.com/careers/job/',
      };
      return boards.find(
        ([type, slug, name]) =>
          type === source && norm(name) === norm(company) && urls[slug] && urls[slug] + u.search === url,
      );
    }
    if (
      u.protocol !== 'https:' ||
      u.username ||
      u.password ||
      u.port ||
      u.search ||
      u.hash ||
      !hosts[source]?.includes(u.hostname)
    )
      return;
    return boards.find(
      ([type, slug, name]) =>
        type === source &&
        norm(company) === norm(name) &&
        (type === 'workable'
          ? /^\/j\/[A-Z0-9]{10}$/.test(u.pathname)
          : new RegExp(
              '^/' +
                slug +
                (type === 'greenhouse'
                  ? '/jobs/[0-9]+'
                  : type === 'smartrecruiters'
                    ? '/[0-9]{12,20}'
                    : '/[a-f0-9-]{36}') +
                '$',
            ).test(u.pathname)),
    );
  } catch {
    return;
  }
}

const BLOCKED_APPLY_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  'example.com',
  'www.example.com',
]);

const AGGREGATOR_APPLY_HOST_RE =
  /(^|\.)(devsunite\.com|hiredoor\.in|jobgether\.com|arbeitnow\.|himalayas\.app|jobicy\.com|remotive\.com|remoteok\.com|weworkremotely\.com|workingnomads\.com|jobspresso\.co|nodesk\.co|cryptojobslist\.com|indeed\.com|naukri\.com|internshala\.com|unstop\.com|wellfound\.com|glassdoor\.com|glassdoor\.co\.in|foundit\.in)/i;

function isExactLinkedInVacancy(u: URL): boolean {
  const host = u.hostname.toLowerCase();
  if (host !== 'linkedin.com' && host !== 'www.linkedin.com') return false;
  return /^\/jobs\/view\/(?:[a-z0-9-]+-)?(\d{7,15})\/?$/i.test(u.pathname);
}

export function verifiedJobUrl(j: Pick<LiveJob, 'companyName' | 'sourceId' | 'applyUrl' | 'applyUrlKind' | 'expiresAt'>) {
  if (j.expiresAt && Date.parse(j.expiresAt) <= Date.now()) return false;
  if (!j.applyUrl || !j.applyUrl.trim()) return false;
  if (j.applyUrlKind === 'unavailable') return false;
  if (safeVerifiedContactUrl(j.applyUrl, j.applyUrlKind)) return true;
  try {
    const u = new URL(j.applyUrl.trim());
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return false;
    const host = u.hostname.toLowerCase();
    if (!host.includes('.') || BLOCKED_APPLY_HOSTS.has(host)) return false;
    if (AGGREGATOR_APPLY_HOST_RE.test(host) && !isExactLinkedInVacancy(u)) return false;
    const hasPathOrJid = u.pathname.length > 1 || /^\?gh_jid=\d+/.test(u.search);
    return hasPathOrJid;
  } catch {
    return false;
  }
}

export function isDirectApplyUrl(applyUrl: string | null | undefined): boolean {
  if (!applyUrl) return false;
  try {
    const host = new URL(applyUrl.trim()).hostname.toLowerCase();
    return !AGGREGATOR_APPLY_HOST_RE.test(host);
  } catch {
    return false;
  }
}

export async function resolveApplication(id: string) {
  const j = await fetchPublishedJobById(id);
  if (!j || !verifiedJobUrl(j)) return null;
  const target = resolveApplyTarget(j);
  if (!target.url) return null;
  if (j.sourceId !== 'lever' || !target.url.startsWith('https://')) return target.url;
  const c = new AbortController(),
    timer = setTimeout(() => c.abort(), 12000);
  try {
    const cleanPath = new URL(target.jobDetailsUrl || target.url).pathname.replace(/\/apply\/?$/i, '');
    const r = await fetch('https://api.lever.co/v0/postings' + cleanPath + '?mode=json', {
      signal: c.signal,
    });
    if ([404, 410].includes(r.status)) return null;
    if (!r.ok) throw Error('Employer verification unavailable. Please retry.');
    const d = await r.json();
    if (norm(d.text || '') !== norm(j.title)) return null;
    if (typeof d.applyUrl === 'string' && d.applyUrl.startsWith('https://')) return d.applyUrl;
    if (typeof d.hostedUrl === 'string' && d.hostedUrl.startsWith('https://')) {
      return d.hostedUrl.replace(/\/+$/, '') + '/apply';
    }
    return target.url;
  } finally {
    clearTimeout(timer);
  }
}
