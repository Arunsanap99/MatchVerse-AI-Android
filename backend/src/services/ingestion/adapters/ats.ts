import {atsSalary} from '../salary.js';
import type { RawJobCandidate } from '../types.js';

export type SupportedAtsType =
  | 'greenhouse'
  | 'lever'
  | 'ashby'
  | 'workable'
  | 'smartrecruiters'
  | 'workday'
  | 'recruitee'
  | 'personio'
  | 'breezy'
  | 'pinpoint'
  | 'jazzhr'
  | 'bamboohr'
  | 'dover'
  | 'rippling'
  | 'teamtailor'
  | 'manatal';

export interface ExpandedAtsTarget {
  atsType: SupportedAtsType;
  identifier: string;
  companyName?: string;
}

const DEFAULT_HEADERS = {
  'User-Agent': 'MatchVerse-JobIngest/0.1 (+https://matchverse.app)',
  Accept: 'application/json',
};

async function fetchJson<T>(url: string, init?: RequestInit, timeoutMs = 15_000): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, {
        ...init,
        headers: { ...DEFAULT_HEADERS, ...(init?.headers ?? {}) },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return (await res.json()) as T;
      lastErr = new Error(`HTTP ${res.status} fetching ${url}`);
      if (![429, 502, 503, 504].includes(res.status) || attempt === 1) throw lastErr;
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      const retryable = /timeout|abort|ECONNRESET|ETIMEDOUT|HTTP (?:429|502|503|504)/i.test(msg);
      if (!retryable || attempt === 1) throw err;
    }
    await new Promise((r) => setTimeout(r, 1_200));
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function fetchText(url: string, timeoutMs = 15_000): Promise<string> {
  const res = await fetch(url, {
    headers: { ...DEFAULT_HEADERS, Accept: 'application/xml, application/rss+xml, text/xml' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  return res.text();
}

function xmlTag(block: string, tag: string): string | null {
  const re = new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, 'i');
  const m = block.match(re);
  return m ? m[1].trim() : null;
}

export async function fetchGreenhouseBoard(boardToken: string, companyName?: string): Promise<RawJobCandidate[]> {
  const url = 'https://boards-api.greenhouse.io/v1/boards/' + encodeURIComponent(boardToken) + '/jobs?content=true';
  const data = process.env.MV_WINDOWS_BROWSER === 'true'
    ? await (await import('./chromiumBoard.js')).readGreenhouse(url)
    : await fetchJson<{jobs?: Record<string, unknown>[]}>(url);
  return (data.jobs ?? []).map((j) => {
    const locObj = j.location as { name?: string } | undefined;
    return {
      sourceId: 'greenhouse',
      salaryText: atsSalary(j),
      externalId: `${boardToken}:${String(j.id ?? '')}`,
      companyName: companyName || boardToken,
      title: String(j.title ?? ''),
      location: locObj?.name ?? null,
      descriptionText: typeof j.content === 'string' ? j.content : null,
      applyUrl: typeof j.absolute_url === 'string' ? j.absolute_url : null,
      jobDetailsUrl: typeof j.absolute_url === 'string' ? j.absolute_url : null,
      companyCareersUrl: `https://job-boards.greenhouse.io/${encodeURIComponent(boardToken)}`,
      postedAt: typeof j.updated_at === 'string' ? j.updated_at : null,
    };
  });
}

export async function fetchLeverBoard(slug: string, companyName?: string): Promise<RawJobCandidate[]> {
  const data = await fetchJson<Array<Record<string, unknown>>>(
    `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`
  );
  return (Array.isArray(data) ? data : []).map((j) => {
    const cats = j.categories as { location?: string; commitment?: string } | undefined;
    return {
      sourceId: 'lever',
      salaryText: atsSalary(j),
      externalId: `${slug}:${String(j.id ?? '')}`,
      companyName: companyName || slug,
      title: String(j.text ?? ''),
      location: cats?.location ?? null,
      employmentType: cats?.commitment ?? null,
      remote: j.workplaceType === 'remote',
      descriptionText: typeof j.descriptionPlain === 'string' ? j.descriptionPlain : null,
      applyUrl: typeof j.applyUrl === 'string' ? j.applyUrl : typeof j.hostedUrl === 'string' ? `${j.hostedUrl.replace(/\/+$/, '')}/apply` : null,
      jobDetailsUrl: typeof j.hostedUrl === 'string' ? j.hostedUrl : null,
      companyCareersUrl: `https://jobs.lever.co/${encodeURIComponent(slug)}`,
      postedAt: typeof j.createdAt === 'number' ? new Date(j.createdAt).toISOString() : null,
    };
  });
}

export async function fetchAshbyBoard(slug: string, companyName?: string): Promise<RawJobCandidate[]> {
  const data = await fetchJson<{ jobs?: Array<Record<string, unknown>> }>(
    `https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(slug)}?includeCompensation=true`
  );
  return (data.jobs ?? []).filter(j=>j.isListed!==false).map((j) => ({
    sourceId: 'ashby',
    salaryText: atsSalary(j),
    externalId: `${slug}:${String(j.id ?? '')}`,
    companyName: companyName || slug,
    title: String(j.title ?? ''),
    location: typeof j.location === 'string' ? j.location : null,
    remote: Boolean(j.isRemote),
    employmentType: typeof j.employmentType === 'string' ? j.employmentType : null,
    descriptionText: typeof j.descriptionPlain === 'string' ? j.descriptionPlain : null,
    applyUrl: typeof j.applyUrl === 'string' ? j.applyUrl : typeof j.jobUrl === 'string' ? `${j.jobUrl.replace(/\/+$/, '')}/application` : null,
    jobDetailsUrl: typeof j.jobUrl === 'string' ? j.jobUrl : null,
    companyCareersUrl: `https://jobs.ashbyhq.com/${encodeURIComponent(slug)}`,
    postedAt: typeof j.publishedAt === 'string' ? j.publishedAt : null,
  }));
}

export async function fetchWorkableBoard(slug: string, companyName?: string): Promise<RawJobCandidate[]> {
  const data = await fetchJson<{ jobs?: Array<Record<string, unknown>> }>(
    `https://apply.workable.com/api/v1/widget/accounts/${encodeURIComponent(slug)}`
  );
  return (data.jobs ?? []).filter(j => typeof j.shortcode === 'string' &&
    j.url === 'https://apply.workable.com/j/' + j.shortcode).map((j) => ({
    sourceId: 'workable',
    externalId: `${slug}:${String(j.shortcode ?? '')}`,
    companyName: companyName || slug,
    title: String(j.title ?? ''),
    location: [j.city, j.state, j.country].filter(Boolean).join(', ') || null,
    country: typeof j.country === 'string' ? j.country : null,
    remote: Boolean(j.telecommuting),
    employmentType: typeof j.employment_type === 'string' ? j.employment_type : null,
    applyUrl: typeof j.url === 'string' ? j.url : null,
    postedAt: typeof j.published_on === 'string' ? j.published_on : null,
  }));
}

export async function fetchSmartRecruitersBoard(companyId: string, companyName?: string): Promise<RawJobCandidate[]> {
  const rows: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  const maxPages = 100;
  let offset = 0;
  let emptyRetries = 0;
  for (let page = 0; page < maxPages; page++) {
    const url =
      'https://api.smartrecruiters.com/v1/companies/' + encodeURIComponent(companyId) +
      '/postings?limit=100&offset=' + offset;
    let data = await fetchJson<{content: Record<string,unknown>[]; totalFound:number}>(url);
    if (!Array.isArray(data.content) || !Number.isInteger(data.totalFound)) throw Error('Invalid postings feed');
    if (!data.content.length && offset < data.totalFound && emptyRetries < 2) {
      emptyRetries++;
      await new Promise((r) => setTimeout(r, 800 * emptyRetries));
      data = await fetchJson<{content: Record<string,unknown>[]; totalFound:number}>(url);
      if (!Array.isArray(data.content) || !Number.isInteger(data.totalFound)) throw Error('Invalid postings feed');
    }
    const pageCount = data.content.length;
    for (const item of data.content) {
      const itemCompanyId = String((item.company as { identifier?: string })?.identifier ?? '');
      const itemId = String(item.id ?? '');
      if (
        !itemId ||
        seen.has(itemId) ||
        !/^[0-9]{10,22}$/.test(itemId) ||
        (itemCompanyId && itemCompanyId.toLowerCase() !== companyId.toLowerCase())
      ) {
        continue;
      }
      seen.add(itemId);
      rows.push(item);
    }
    offset += pageCount;
    if (offset >= data.totalFound || rows.length >= data.totalFound) break;
    if (!pageCount) {
      const churnTolerance = Math.max(5, Math.ceil(data.totalFound * 0.02));
      if (rows.length > 0 && data.totalFound - rows.length <= churnTolerance) break;
      throw Error('Incomplete postings feed');
    }
    if (page === maxPages - 1) throw Error('Incomplete postings feed');
  }
  return rows.map((j) => {
    const loc = j.location as { city?: string; country?: string; remote?: boolean } | undefined;
    const typeObj = j.typeOfEmployment as { label?: string } | undefined;
    const id = String(j.id ?? '');
    return {
      sourceId: 'smartrecruiters',
      externalId: `${companyId}:${id}`,
      companyName: companyName || companyId,
      title: String(j.name ?? ''),
      location: [loc?.city, loc?.country].filter(Boolean).join(', ') || null,
      country: loc?.country ?? null,
      remote: Boolean(loc?.remote),
      employmentType: typeObj?.label ?? null,
      applyUrl: id ? `https://jobs.smartrecruiters.com/${encodeURIComponent(companyId)}/${encodeURIComponent(id)}` : null,
      jobDetailsUrl: id ? `https://jobs.smartrecruiters.com/${encodeURIComponent(companyId)}/${encodeURIComponent(id)}` : null,
      companyCareersUrl: `https://jobs.smartrecruiters.com/${encodeURIComponent(companyId)}`,
      postedAt: typeof j.releasedDate === 'string' ? j.releasedDate : null,
    };
  });
}

// Tenant-specific cooldown cache and resumable pagination cursors for Workday
const workdayCooldowns = new Map<string, number>();
const workdayCursors = new Map<string, number>();
const WORKDAY_COOLDOWN_MS = 15 * 60 * 1000;

export function getWorkdayTenantCooldownUntil(identifier: string): number | null {
  const until = workdayCooldowns.get(identifier);
  if (!until) return null;
  if (Date.now() >= until) {
    workdayCooldowns.delete(identifier);
    return null;
  }
  return until;
}

export function getWorkdayTenantCursor(identifier: string): number {
  return workdayCursors.get(identifier) ?? 0;
}

export interface WorkdayScanResult {
  jobs: RawJobCandidate[];
  nextPage: number;
  complete: boolean;
  rateLimited: boolean;
}

// identifier format: "company:wd1:site" e.g. "nvidia:wd5:NVIDIAExternalCareerSite"
export async function fetchWorkdayBoardResumable(
  identifier: string,
  companyName?: string,
  opts?: { maxPages?: number; maxDurationMs?: number; startPage?: number },
): Promise<WorkdayScanResult> {
  const [company, wd, site] = identifier.split(':');
  if (!company || !wd || !site) return { jobs: [], nextPage: 0, complete: true, rateLimited: false };

  if (getWorkdayTenantCooldownUntil(identifier)) {
    return { jobs: [], nextPage: getWorkdayTenantCursor(identifier), complete: false, rateLimited: true };
  }

  const endpoint = `https://${company}.${wd}.myworkdayjobs.com/wday/cxs/${company}/${site}/jobs`;
  const collected: RawJobCandidate[] = [];
  const pageSize = 20;
  const maxPages = opts?.maxPages ?? 50; // bounded per-run chunk (resumes via cursor on next cycle)
  const maxDurationMs = opts?.maxDurationMs ?? 45_000; // hard wall-clock budget per tenant
  const startPage = opts?.startPage ?? getWorkdayTenantCursor(identifier);
  const startedAt = Date.now();
  let nextPage = startPage;
  let complete = false;
  let rateLimited = false;

  async function postWorkdayPage(offset: number): Promise<{ total?: number; jobPostings?: Array<Record<string, unknown>> } | null> {
    const maxRetries = 2;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (Date.now() - startedAt >= maxDurationMs) return null;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { ...DEFAULT_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ appliedFacets: {}, limit: pageSize, offset, searchText: '' }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        return (await res.json()) as { total?: number; jobPostings?: Array<Record<string, unknown>> };
      }
      if (res.status === 429 || res.status === 503 || res.status === 502) {
        if (attempt < maxRetries && Date.now() - startedAt < maxDurationMs - 2_000) {
          const retryAfter = Number(res.headers.get('retry-after'));
          const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(4_000, retryAfter * 1000)
            : Math.min(3_000, 800 * 2 ** attempt + Math.floor(Math.random() * 250));
          await new Promise((r) => setTimeout(r, delayMs));
          continue;
        }
        rateLimited = true;
        const retryAfter = Number(res.headers.get('retry-after'));
        const cooldownMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(60 * 60 * 1000, retryAfter * 1000)
          : WORKDAY_COOLDOWN_MS;
        workdayCooldowns.set(identifier, Date.now() + cooldownMs);
        return null;
      }
      throw new Error(`HTTP ${res.status} fetching ${endpoint}`);
    }
    return null;
  }

  for (let i = 0; i < maxPages; i++) {
    if (Date.now() - startedAt >= maxDurationMs) break;
    if (i > 0) await new Promise((r) => setTimeout(r, 150));
    const page = startPage + i;
    const offset = page * pageSize;
    const data = await postWorkdayPage(offset);
    if (!data) break;
    const batch = data.jobPostings ?? [];
    if (!batch.length) {
      complete = true;
      break;
    }
    for (const j of batch) {
      const externalPath = typeof j.externalPath === 'string' ? j.externalPath : '';
      collected.push({
        sourceId: 'workday',
        externalId: `${identifier}:${externalPath}`,
        companyName: companyName || company,
        title: String(j.title ?? ''),
        location: typeof j.locationsText === 'string' ? j.locationsText : null,
        applyUrl: externalPath ? `https://${company}.${wd}.myworkdayjobs.com/${site}${externalPath}` : null,
        jobDetailsUrl: externalPath ? `https://${company}.${wd}.myworkdayjobs.com/${site}${externalPath}` : null,
        companyCareersUrl: `https://${company}.${wd}.myworkdayjobs.com/${site}`,
      });
    }
    nextPage = page + 1;
    if (batch.length < pageSize) {
      complete = true;
      break;
    }
    if (typeof data.total === 'number' && offset + batch.length >= data.total) {
      complete = true;
      break;
    }
  }

  if (complete) workdayCursors.delete(identifier);
  else workdayCursors.set(identifier, nextPage);

  return { jobs: collected, nextPage: complete ? 0 : nextPage, complete, rateLimited };
}

export async function fetchWorkdayBoard(
  identifier: string,
  companyName?: string,
  opts?: { maxPages?: number; maxDurationMs?: number },
): Promise<RawJobCandidate[]> {
  const res = await fetchWorkdayBoardResumable(identifier, companyName, opts);
  return res.jobs;
}

export async function fetchRecruiteeBoard(slug: string, companyName?: string): Promise<RawJobCandidate[]> {
  const data = await fetchJson<{ offers?: Array<Record<string, unknown>> }>(
    `https://${encodeURIComponent(slug)}.recruitee.com/api/offers/`
  );
  return (data.offers ?? []).map((j) => ({
    sourceId: 'recruitee',
    externalId: `${slug}:${String(j.id ?? '')}`,
    companyName: companyName || slug,
    title: String(j.title ?? ''),
    location: typeof j.location === 'string' ? j.location : null,
    remote: Boolean(j.remote),
    descriptionText: typeof j.description === 'string' ? j.description : null,
    applyUrl: typeof j.careers_url === 'string' ? j.careers_url : null,
    postedAt: typeof j.published_at === 'string' ? j.published_at : null,
  }));
}

export async function fetchPersonioBoard(slug: string, companyName?: string): Promise<RawJobCandidate[]> {
  const xml = await fetchText(`https://${encodeURIComponent(slug)}.jobs.personio.de/xml`);
  const positions = xml.match(/<position>[\s\S]*?<\/position>/gi) ?? [];
  return positions.map((p) => {
    const id = xmlTag(p, 'id') ?? '';
    return {
      sourceId: 'personio',
      externalId: `${slug}:${id}`,
      companyName: companyName || slug,
      title: xmlTag(p, 'name') ?? '',
      location: xmlTag(p, 'office'),
      employmentType: xmlTag(p, 'employmentType'),
      applyUrl: id ? `https://${encodeURIComponent(slug)}.jobs.personio.de/job/${encodeURIComponent(id)}` : null,
      postedAt: xmlTag(p, 'createdAt'),
    };
  });
}

export async function fetchBreezyBoard(slug: string, companyName?: string): Promise<RawJobCandidate[]> {
  const data = await fetchJson<Array<Record<string, unknown>>>(
    `https://${encodeURIComponent(slug)}.breezy.hr/json`
  );
  return (Array.isArray(data) ? data : []).map((j) => {
    const loc = j.location as { name?: string; is_remote?: boolean } | undefined;
    return {
      sourceId: 'breezy',
      externalId: `${slug}:${String(j.id ?? '')}`,
      companyName: companyName || slug,
      title: String(j.name ?? ''),
      location: loc?.name ?? null,
      remote: Boolean(loc?.is_remote),
      applyUrl: typeof j.url === 'string' ? j.url : null,
      postedAt: typeof j.published_date === 'string' ? j.published_date : null,
    };
  });
}

export async function fetchPinpointBoard(slug: string, companyName?: string): Promise<RawJobCandidate[]> {
  const data = await fetchJson<{ data?: Array<Record<string, unknown>> }>(
    `https://${encodeURIComponent(slug)}.pinpointhq.com/postings.json`
  );
  return (data.data ?? []).map((j) => ({
    sourceId: 'pinpoint',
    externalId: `${slug}:${String(j.id ?? '')}`,
    companyName: companyName || slug,
    title: String(j.title ?? ''),
    location: typeof j.location === 'object' && j.location ? String((j.location as { name?: string }).name ?? '') : null,
    descriptionText: typeof j.description === 'string' ? j.description : null,
    applyUrl: typeof j.url === 'string' ? j.url : null,
    postedAt: typeof j.deadline_at === 'string' ? null : null,
    expiresAt: typeof j.deadline_at === 'string' ? j.deadline_at : null,
  }));
}

export function parseJazzBoard(html: string, slug: string, companyName: string): RawJobCandidate[] {
  const jobs: RawJobCandidate[] = [];
  for (const block of html.split(/<li\b[^>]*class=["']list-group-item["']/i).slice(1)) {
    const link = /href=["'](https:\/\/[a-z0-9-]+\.applytojob\.com\/apply\/([a-z0-9]+)\/[\w%-]+)["'][^>]*>\s*([^<]+)<\/a>/i.exec(block);
    if (!link || !link[1].startsWith('https://' + slug + '.applytojob.com/')) continue;
    const location = /fa-map-marker[^>]*><\/i>\s*([^<]+)/i.exec(block)?.[1]?.trim();
    jobs.push({sourceId:'jazzhr', externalId:slug+':'+link[2], companyName,
      title:link[3].trim().replace(/&amp;/g,'&'), location, applyUrl:link[1]});
  }
  if (!jobs.length) throw Error('JazzHR board empty or schema changed');
  return jobs;
}
export async function fetchJazzHrBoard(slug: string, companyName?: string): Promise<RawJobCandidate[]> {
  if (!/^[a-z0-9-]{1,63}$/.test(slug)) throw Error('Invalid JazzHR tenant');
  const response = await fetch('https://'+slug+'.applytojob.com/apply', {
    redirect:'error', headers:{...DEFAULT_HEADERS,Accept:'text/html'},signal:AbortSignal.timeout(20000),
  });
  if (!response.ok) throw Error('HTTP '+response.status+' fetching JazzHR');
  return parseJazzBoard(await response.text(),slug,companyName||slug);
}

export async function fetchBambooHrBoard(slug: string, companyName?: string): Promise<RawJobCandidate[]> {
  const url = `https://${encodeURIComponent(slug)}.bamboohr.com/careers/list`;
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'MatchVerse-Bot/1.0' },
    redirect: 'manual',
    signal: AbortSignal.timeout(12_000),
  });
  if (res.status === 404) {
    throw new Error(`bamboohr/${slug}: Invalid tenant (HTTP 404)`);
  }
  if (res.status === 401 || res.status === 403 || (res.status >= 300 && res.status < 400)) {
    throw new Error(`bamboohr/${slug}: Blocked or login-gated (HTTP ${res.status})`);
  }
  if (!res.ok) {
    throw new Error(`bamboohr/${slug}: HTTP ${res.status}`);
  }
  const ctype = (res.headers.get('content-type') || '').toLowerCase();
  const bodyText = await res.text();
  if (!ctype.includes('json') && /^\s*</.test(bodyText)) {
    const isLogin = /<input[^>]+type=["']password["']|sign\s*in|log\s*in/i.test(bodyText);
    const isNotFound = /page not found|404/i.test(bodyText);
    if (isNotFound) throw new Error(`bamboohr/${slug}: Invalid tenant (HTML 404 page)`);
    if (isLogin) throw new Error(`bamboohr/${slug}: Blocked / login page returned`);
    throw new Error(`bamboohr/${slug}: Non-JSON HTML response returned`);
  }
  const data = JSON.parse(bodyText) as { result?: Array<Record<string, unknown>> };
  if (!Array.isArray(data?.result)) return [];
  return data.result.map((j) => {
    const loc = j.location as { city?: string; state?: string } | undefined;
    const id = String(j.id ?? '');
    return {
      sourceId: 'bamboohr',
      externalId: `${slug}:${id}`,
      companyName: companyName || slug,
      title: String(j.jobOpeningName ?? ''),
      location: [loc?.city, loc?.state].filter(Boolean).join(', ') || null,
      employmentType: typeof j.employmentStatusLabel === 'string' ? j.employmentStatusLabel : null,
      applyUrl: id ? `https://${encodeURIComponent(slug)}.bamboohr.com/careers/${encodeURIComponent(id)}` : null,
    };
  });
}

export async function fetchDoverBoard(slug: string, companyName?: string): Promise<RawJobCandidate[]> {
  const data = await fetchJson<{ results?: Array<Record<string, unknown>> }>(
    `https://app.dover.com/api/v1/jobs?company_id=${encodeURIComponent(slug)}`
  );
  return (data.results ?? []).map((j) => ({
    sourceId: 'dover',
    externalId: `${slug}:${String(j.id ?? '')}`,
    companyName: companyName || slug,
    title: String(j.title ?? ''),
    applyUrl: typeof j.url === 'string' ? j.url : null,
  }));
}

export async function fetchRipplingBoard(slug: string, companyName?: string): Promise<RawJobCandidate[]> {
  const data = await fetchJson<Array<Record<string, unknown>>>(
    `https://api.rippling.com/platform/api/ats/v1/board/${encodeURIComponent(slug)}/jobs`
  );
  // Rippling returns one entry per office location for the same uuid; merge locations cleanly.
  const byUuid = new Map<string, { job: RawJobCandidate; locations: Set<string> }>();
  for (const j of Array.isArray(data) ? data : []) {
    const uuid = String(j.uuid ?? '').trim();
    const key = uuid || String(j.url ?? j.name ?? '');
    if (!key) continue;
    const loc =
      typeof j.workLocation === 'object' && j.workLocation
        ? String((j.workLocation as { label?: string }).label ?? '').trim()
        : '';
    const existing = byUuid.get(key);
    if (existing) {
      if (loc) existing.locations.add(loc);
      continue;
    }
    const locations = new Set<string>();
    if (loc) locations.add(loc);
    byUuid.set(key, {
      locations,
      job: {
        sourceId: 'rippling',
        externalId: `${slug}:${uuid}`,
        companyName: companyName || slug,
        title: String(j.name ?? ''),
        location: loc || null,
        applyUrl: typeof j.url === 'string' ? j.url : null,
      },
    });
  }
  return Array.from(byUuid.values()).map(({ job, locations }) => ({
    ...job,
    location: locations.size > 0 ? Array.from(locations).slice(0, 6).join(', ') : null,
  }));
}

export async function fetchTeamtailorBoard(slug: string, companyName?: string): Promise<RawJobCandidate[]> {
  const host = slug.includes('.') ? slug : `${encodeURIComponent(slug)}.teamtailor.com`;
  const xml = await fetchText(`https://${host}/jobs.rss`);
  const items = xml.match(/<item>[\s\S]*?<\/item>/gi) ?? [];
  return items.map((item) => ({
    sourceId: 'teamtailor',
    externalId: `${slug}:${xmlTag(item, 'guid') ?? xmlTag(item, 'link') ?? ''}`,
    companyName: companyName || slug,
    title: xmlTag(item, 'title') ?? '',
    descriptionText: xmlTag(item, 'description'),
    applyUrl: xmlTag(item, 'link'),
    postedAt: xmlTag(item, 'pubDate'),
  }));
}

export async function fetchManatalBoard(slug: string, companyName?: string): Promise<RawJobCandidate[]> {
  const collected: RawJobCandidate[] = [];
  let nextUrl: string | null = `https://api.manatal.com/open/v3/career-page/${encodeURIComponent(slug)}/jobs/`;
  for (let page = 0; page < 10 && nextUrl; page += 1) {
    const data: {
      next?: string | null;
      results?: Array<Record<string, unknown>>;
    } = await fetchJson<{
      next?: string | null;
      results?: Array<Record<string, unknown>>;
    }>(nextUrl);
    const batch = Array.isArray(data.results) ? data.results : [];
    for (const j of batch) {
      const hash = typeof j.hash === 'string' ? j.hash.trim() : '';
      if (!hash) continue;
      const locDisplay =
        typeof j.location_display === 'string' && j.location_display.trim()
          ? j.location_display.trim()
          : [j.city, j.state, j.country].filter((x) => typeof x === 'string' && x.trim()).join(', ') || null;
      collected.push({
        sourceId: 'manatal',
        externalId: `${slug}:${String(j.id ?? hash)}`,
        companyName: companyName || slug,
        title: String(j.position_name ?? ''),
        location: locDisplay,
        country: typeof j.country === 'string' ? j.country : null,
        remote: Boolean(j.is_remote),
        employmentType: typeof j.contract_details === 'string' ? j.contract_details : null,
        descriptionText: typeof j.description === 'string' ? j.description : null,
        applyUrl: `https://www.careers-page.com/${encodeURIComponent(slug)}/job/${encodeURIComponent(hash)}`,
      });
    }
    nextUrl = typeof data.next === 'string' && data.next.startsWith('https://') ? data.next : null;
  }
  return collected;
}

export async function fetchAtsBoard(target: ExpandedAtsTarget): Promise<RawJobCandidate[]> {
  switch (target.atsType) {
    case 'greenhouse': return fetchGreenhouseBoard(target.identifier, target.companyName);
    case 'lever': return fetchLeverBoard(target.identifier, target.companyName);
    case 'ashby': return fetchAshbyBoard(target.identifier, target.companyName);
    case 'workable': return fetchWorkableBoard(target.identifier, target.companyName);
    case 'smartrecruiters': return fetchSmartRecruitersBoard(target.identifier, target.companyName);
    case 'workday': return fetchWorkdayBoard(target.identifier, target.companyName);
    case 'recruitee': return fetchRecruiteeBoard(target.identifier, target.companyName);
    case 'personio': return fetchPersonioBoard(target.identifier, target.companyName);
    case 'breezy': return fetchBreezyBoard(target.identifier, target.companyName);
    case 'pinpoint': return fetchPinpointBoard(target.identifier, target.companyName);
    case 'jazzhr': return fetchJazzHrBoard(target.identifier, target.companyName);
    case 'bamboohr': return fetchBambooHrBoard(target.identifier, target.companyName);
    case 'dover': return fetchDoverBoard(target.identifier, target.companyName);
    case 'rippling': return fetchRipplingBoard(target.identifier, target.companyName);
    case 'teamtailor': return fetchTeamtailorBoard(target.identifier, target.companyName);
    case 'manatal': return fetchManatalBoard(target.identifier, target.companyName);
  }
}
