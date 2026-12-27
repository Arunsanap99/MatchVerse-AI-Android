import { getSupabaseAdminClient } from '../../../lib/supabase.js';
import { deduplicateJobs } from '../dedup.js';
import { emitScanLog } from '../logStream.js';
import { persistJobs, runExpirySweep } from '../runner.js';
import { MASTER_SOURCE_CATALOG } from '../sourceCatalog.js';
import type { RawJobCandidate } from '../types.js';
import { stripHtml, validateAndNormalizeJobWithReason } from '../validator.js';

export const TURBOHIRE_SOURCE_ID = 'turbohire';
export const TURBOHIRE_SOURCE_NAME = 'TurboHire';
export const TURBOHIRE_API_BASE = 'https://thapi-stage0.azurewebsites.net';
export const BYTERIDGE_ORG_ID = '1c82f8f3-64fb-4912-9c5a-80143a12084c';
export const BYTERIDGE_SUBDOMAIN = 'byteridge';

const USER_AGENT = 'MatchVerse-Bot/0.1 (+https://matchverse-ai-android.onrender.com)';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUBDOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

export interface TurboHirePortal {
  orgId: string;
  subdomain: string;
  companyName: string;
  portalUrl: string;
  orgUrl?: string | null;
  enabled: boolean;
  pageType: string;
  discoveredAt: string;
  lastScanAt?: string | null;
  lastStatus?: 'ok' | 'failed' | 'pending';
  lastJobCount?: number;
  lastError?: string | null;
  robotsDisallowed?: boolean;
  robotsCrawlDelaySec?: number | null;
}

export interface TurboHireScanOptions {
  mode?: 'incremental' | 'full';
  orgIds?: string[];
  pageSize?: number;
  maxPagesPerPortal?: number;
  enrichDescriptions?: boolean;
  throttleMs?: number;
}

export interface TurboHireErrorEntry {
  timestamp: string;
  orgId?: string;
  companyName?: string;
  message: string;
}

export interface TurboHireScanState {
  status: 'idle' | 'running' | 'stopped' | 'completed' | 'failed';
  isActive: boolean;
  scanRunId: string | null;
  mode: 'incremental' | 'full';
  startedAt: string | null;
  endedAt: string | null;
  currentStep: string;
  message: string;
  currentPortal: string | null;
  portalsTotal: number;
  portalsScanned: number;
  portalsSucceeded: number;
  portalsFailed: number;
  jobsExtracted: number;
  savedCount: number;
  updatedCount: number;
  duplicateCount: number;
  expiredCount: number;
  errorsCount: number;
  successfulScans: number;
  failedScans: number;
  lastScanAt: string | null;
  durationMs: number;
  lastError: string | null;
  recentErrors: TurboHireErrorEntry[];
}

export interface TurboHireApiLocation {
  Address?: string;
  PlaceId?: string | null;
}

export interface TurboHireApiCtcInfo {
  Type?: string;
  MinCTC?: number | null;
  MaxCTC?: number | null;
  Currency?: string | null;
  Negotiable?: boolean;
  IsHidden?: boolean;
  Period?: string | null;
}

export interface TurboHireApiExperience {
  Min?: number | null;
  Max?: number | null;
  Minimum?: number | null;
  Maximum?: number | null;
  Text?: string | null;
}

export interface TurboHireApiJob {
  JobId: string;
  JobIdObfuscated?: string;
  JobCode?: string;
  JobTitle: string;
  Department?: string;
  UpdatedDate?: string;
  PublishedDate?: string;
  ExpiryDates?: { CAREERPAGE?: string; [k: string]: string | undefined };
  Location?: string | TurboHireApiLocation[];
  Type?: string;
  JobTypeV2?: string;
  CTCInfo?: TurboHireApiCtcInfo;
  Experience?: TurboHireApiExperience | string | null;
  ShowClientName?: boolean;
  ClientName?: string;
  Skills?: string[];
  OrgDetails?: {
    OrgID?: string;
    OrgName?: string;
  };
  JobDescV2?: string;
  NumberOfVacancy?: number;
  // Explicitly NOT typed/retained: CreatedByEmail, CreatedByName (no personal info)
}

export interface TurboHireJsonLdPosting {
  title?: string;
  description?: string;
  datePosted?: string;
  validThrough?: string;
  employmentType?: string | string[];
  skills?: string[] | string;
  workHours?: string;
  hiringOrganization?: { name?: string; sameAs?: string };
  jobLocation?: {
    address?: { addressLocality?: string; addressRegion?: string; addressCountry?: string };
  };
  baseSalary?: {
    currency?: string;
    value?: { minValue?: number; maxValue?: number; value?: number; unitText?: string } | number;
  };
  experienceRequirements?: string | { monthsOfExperience?: number };
}

export const DEFAULT_TURBOHIRE_PORTALS: TurboHirePortal[] = [
  {
    orgId: BYTERIDGE_ORG_ID,
    subdomain: BYTERIDGE_SUBDOMAIN,
    companyName: 'Byteridge Software Private Limited',
    portalUrl: `https://${BYTERIDGE_SUBDOMAIN}.turbohire.co/dashboardv2?orgId=${BYTERIDGE_ORG_ID}&type=0`,
    orgUrl: 'https://byteridge.com/',
    enabled: true,
    pageType: '0',
    discoveredAt: '2026-12-27T00:00:00.000Z',
    lastStatus: 'pending',
    robotsDisallowed: true,
    robotsCrawlDelaySec: 3600,
  },
];

export function getTurboHireConfig() {
  const pageSize = Math.min(100, Math.max(1, Number.parseInt(process.env.TURBOHIRE_PAGE_SIZE || '25', 10) || 25));
  const maxPagesPerPortal = Math.min(
    50,
    Math.max(1, Number.parseInt(process.env.TURBOHIRE_MAX_PAGES_PER_PORTAL || '20', 10) || 20),
  );
  const throttleMs = Math.min(
    10_000,
    Math.max(150, Number.parseInt(process.env.TURBOHIRE_THROTTLE_MS || '400', 10) || 400),
  );
  const detailThrottleMs = Math.min(
    10_000,
    Math.max(100, Number.parseInt(process.env.TURBOHIRE_DETAIL_THROTTLE_MS || '250', 10) || 250),
  );
  const timeoutMs = Math.min(
    30_000,
    Math.max(3_000, Number.parseInt(process.env.TURBOHIRE_TIMEOUT_MS || '15000', 10) || 15_000),
  );
  return { pageSize, maxPagesPerPortal, throttleMs, detailThrottleMs, timeoutMs };
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let activeRun: Promise<void> | null = null;
let stopRequested = false;

const scanState: TurboHireScanState = {
  status: 'idle',
  isActive: false,
  scanRunId: null,
  mode: 'incremental',
  startedAt: null,
  endedAt: null,
  currentStep: 'Idle',
  message: 'Ready to scan TurboHire portals.',
  currentPortal: null,
  portalsTotal: 0,
  portalsScanned: 0,
  portalsSucceeded: 0,
  portalsFailed: 0,
  jobsExtracted: 0,
  savedCount: 0,
  updatedCount: 0,
  duplicateCount: 0,
  expiredCount: 0,
  errorsCount: 0,
  successfulScans: 0,
  failedScans: 0,
  lastScanAt: null,
  durationMs: 0,
  lastError: null,
  recentErrors: [],
};

function pushError(message: string, portal?: Pick<TurboHirePortal, 'orgId' | 'companyName'>) {
  const safeMsg = message
    .replace(/\bBearer\s+\S+/gi, '[redacted]')
    .replace(/\S+@\S+/g, '[email]')
    .slice(0, 500);
  scanState.errorsCount++;
  scanState.lastError = safeMsg;
  scanState.recentErrors.unshift({
    timestamp: new Date().toISOString(),
    orgId: portal?.orgId,
    companyName: portal?.companyName,
    message: safeMsg,
  });
  if (scanState.recentErrors.length > 50) scanState.recentErrors.length = 50;
}

function log(level: 'info' | 'warn' | 'error', message: string, patch?: Partial<TurboHireScanState>) {
  if (patch) Object.assign(scanState, patch);
  emitScanLog({
    sourceId: TURBOHIRE_SOURCE_ID,
    sourceName: TURBOHIRE_SOURCE_NAME,
    scanRunId: scanState.scanRunId,
    level,
    message,
  });
}

function isRetryableError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  return (
    err.name === 'TimeoutError' ||
    err.name === 'AbortError' ||
    err.message === 'fetch failed' ||
    /HTTP (408|429|500|502|503|504)\b/i.test(err.message)
  );
}

async function withRetry<T>(fn: () => Promise<T>, retries = 2, baseDelayMs = 600): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < retries && isRetryableError(err)) {
        const delay = baseDelayMs * 2 ** attempt + Math.floor(Math.random() * 250);
        await sleep(delay);
      } else {
        throw err;
      }
    }
  }
  throw lastErr;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseTurboHirePortalUrl(input: string): { orgId?: string; subdomain?: string; pageType: string } | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (UUID_RE.test(trimmed)) return { orgId: trimmed.toLowerCase(), pageType: '0' };
  try {
    const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (!host.endsWith('.turbohire.co')) return null;
    const subdomain = host.slice(0, -'.turbohire.co'.length);
    if (!subdomain || !SUBDOMAIN_RE.test(subdomain)) return null;
    const qOrgId = parsed.searchParams.get('orgId')?.trim();
    const pathOrgMatch = /\/careerpage\/([0-9a-f-]{36})/i.exec(parsed.pathname);
    const orgId = qOrgId && UUID_RE.test(qOrgId)
      ? qOrgId.toLowerCase()
      : pathOrgMatch?.[1]?.toLowerCase();
    const pageType = parsed.searchParams.get('type') || parsed.searchParams.get('pageType') || '0';
    return { orgId, subdomain, pageType };
  } catch {
    return null;
  }
}

export function buildTurboHireJobUrl(subdomain: string, job: Pick<TurboHireApiJob, 'JobId' | 'JobIdObfuscated'>, orgId: string): string {
  const safeSubdomain = subdomain.toLowerCase().trim();
  if (job.JobIdObfuscated && job.JobIdObfuscated.trim().length > 0) {
    return `https://${safeSubdomain}.turbohire.co/job/publicjobs/${job.JobIdObfuscated.trim()}`;
  }
  return `https://${safeSubdomain}.turbohire.co/dashboardv2?orgId=${orgId}&jobId=${encodeURIComponent(job.JobId)}&type=0`;
}

export function parseTurboHireLocations(raw: TurboHireApiJob['Location']): { location: string | null; remote: boolean } {
  let items: TurboHireApiLocation[] = [];
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) items = parsed as TurboHireApiLocation[];
    } catch {
      const clean = raw.trim();
      return { location: clean || null, remote: /\bremote\b/i.test(clean) };
    }
  }
  const addresses = items
    .map((i) => (typeof i?.Address === 'string' ? i.Address.trim() : ''))
    .filter(Boolean);
  const remote = addresses.some((a) => /\bremote\b/i.test(a));
  const unique = Array.from(new Set(addresses));
  return {
    location: unique.length ? unique.join('; ') : null,
    remote,
  };
}

export function formatTurboHireEmploymentType(
  rawType?: string | null,
  rawTypeV2?: string | null,
  jsonLdType?: string | string[] | null,
): string | null {
  const candidates = [
    rawTypeV2,
    rawType,
    Array.isArray(jsonLdType) ? jsonLdType.join(', ') : jsonLdType,
  ];
  for (const c of candidates) {
    if (!c) continue;
    const norm = c.trim();
    if (!norm || norm.toUpperCase() === 'UNSPECIFIED') continue;
    const mapped: Record<string, string> = {
      FULL_TIME: 'Full-time',
      FULLTIME: 'Full-time',
      PART_TIME: 'Part-time',
      PARTTIME: 'Part-time',
      CONTRACT: 'Contract',
      CONTRACTOR: 'Contract',
      INTERN: 'Internship',
      INTERNSHIP: 'Internship',
      TEMPORARY: 'Temporary',
      FREELANCE: 'Freelance',
    };
    return mapped[norm.toUpperCase()] ?? norm;
  }
  return null;
}

export function formatTurboHireExperience(
  exp?: TurboHireApiJob['Experience'],
  jsonLdExp?: TurboHireJsonLdPosting['experienceRequirements'],
  title?: string,
): string | null {
  if (typeof exp === 'string' && exp.trim() && exp.trim().toUpperCase() !== 'UNSPECIFIED') {
    return exp.trim();
  }
  if (exp && typeof exp === 'object') {
    if (typeof exp.Text === 'string' && exp.Text.trim()) return exp.Text.trim();
    const min = exp.Min ?? exp.Minimum;
    const max = exp.Max ?? exp.Maximum;
    if (typeof min === 'number' && typeof max === 'number') {
      if (min === 0 && max === 0) return 'Fresher / 0 yrs';
      return `${min}-${max} yrs`;
    }
    if (typeof min === 'number') return `${min}+ yrs`;
    if (typeof max === 'number') return `Up to ${max} yrs`;
  }
  if (typeof jsonLdExp === 'string' && jsonLdExp.trim()) return jsonLdExp.trim();
  if (jsonLdExp && typeof jsonLdExp === 'object' && typeof jsonLdExp.monthsOfExperience === 'number') {
    const yrs = Math.round((jsonLdExp.monthsOfExperience / 12) * 10) / 10;
    return `${yrs}+ yrs`;
  }
  if (title && /\b(fresher|freshers|intern|internship|graduate|entry[\s-]level)\b/i.test(title)) {
    return 'Fresher / Entry-level';
  }
  return null;
}

export function formatTurboHireSalary(
  ctc?: TurboHireApiCtcInfo | null,
  baseSalary?: TurboHireJsonLdPosting['baseSalary'] | null,
): string | null {
  if (ctc && !ctc.IsHidden) {
    const currency = (ctc.Currency || '').trim();
    const hasMin = typeof ctc.MinCTC === 'number' && ctc.MinCTC > 0;
    const hasMax = typeof ctc.MaxCTC === 'number' && ctc.MaxCTC > 0;
    if (hasMin && hasMax) {
      return `${currency ? currency + ' ' : ''}${ctc.MinCTC} - ${ctc.MaxCTC}${ctc.Period ? ' ' + ctc.Period : ''}`.trim();
    }
    if (hasMin) return `${currency ? currency + ' ' : ''}${ctc.MinCTC}+${ctc.Period ? ' ' + ctc.Period : ''}`.trim();
    if (hasMax) return `${currency ? currency + ' ' : ''}Up to ${ctc.MaxCTC}${ctc.Period ? ' ' + ctc.Period : ''}`.trim();
  }
  if (baseSalary) {
    const cur = (baseSalary.currency || '').trim();
    if (typeof baseSalary.value === 'number' && baseSalary.value > 0) {
      return `${cur ? cur + ' ' : ''}${baseSalary.value}`.trim();
    }
    if (baseSalary.value && typeof baseSalary.value === 'object') {
      const { minValue, maxValue, value, unitText } = baseSalary.value;
      const unit = unitText ? ` / ${unitText.toLowerCase()}` : '';
      if (typeof minValue === 'number' && typeof maxValue === 'number' && maxValue > 0) {
        return `${cur ? cur + ' ' : ''}${minValue} - ${maxValue}${unit}`.trim();
      }
      if (typeof value === 'number' && value > 0) {
        return `${cur ? cur + ' ' : ''}${value}${unit}`.trim();
      }
    }
  }
  return null;
}

export function extractJobPostingJsonLd(html: string): TurboHireJsonLdPosting | null {
  if (!html) return null;
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const raw = (match[1] || '').trim();
    if (!raw || raw === '$GOOGLE_LD') continue;
    try {
      const parsed = JSON.parse(raw) as TurboHireJsonLdPosting & { '@type'?: string };
      if (parsed && parsed['@type'] === 'JobPosting') return parsed;
    } catch {
      // skip invalid JSON-LD blocks
    }
  }
  return null;
}

export function mapTurboHireJobToCandidate(
  job: TurboHireApiJob,
  portal: Pick<TurboHirePortal, 'orgId' | 'subdomain' | 'companyName'>,
  jsonLd?: TurboHireJsonLdPosting | null,
): RawJobCandidate {
  const companyName =
    (job.ShowClientName && job.ClientName?.trim()) ||
    job.OrgDetails?.OrgName?.trim() ||
    jsonLd?.hiringOrganization?.name?.trim() ||
    portal.companyName;

  const { location: apiLoc, remote: apiRemote } = parseTurboHireLocations(job.Location);
  const ldLoc = [
    jsonLd?.jobLocation?.address?.addressLocality,
    jsonLd?.jobLocation?.address?.addressRegion,
    jsonLd?.jobLocation?.address?.addressCountry,
  ]
    .filter(Boolean)
    .join(', ');
  const location = apiLoc || ldLoc || (apiRemote ? 'Remote' : null);

  const country =
    jsonLd?.jobLocation?.address?.addressCountry?.trim() ||
    (location && /\bindia\b/i.test(location) ? 'India' : null);

  const fullDesc = jsonLd?.description
    ? decodeHtmlEntities(stripHtml(jsonLd.description) || '')
    : stripHtml(job.JobDescV2);

  const ldSkills = Array.isArray(jsonLd?.skills)
    ? jsonLd.skills
    : typeof jsonLd?.skills === 'string'
      ? jsonLd.skills.split(',')
      : [];
  const skills = Array.from(
    new Set(
      [...(Array.isArray(job.Skills) ? job.Skills : []), ...ldSkills]
        .map((s) => String(s || '').trim())
        .filter(Boolean),
    ),
  ).slice(0, 30);

  const jobUrl = buildTurboHireJobUrl(portal.subdomain, job, portal.orgId);

  return {
    sourceId: TURBOHIRE_SOURCE_ID,
    externalId: job.JobId,
    companyName,
    title: (job.JobTitle || jsonLd?.title || '').trim(),
    location,
    country,
    remote: apiRemote || /\bremote\b/i.test(`${job.JobTitle} ${location ?? ''}`),
    employmentType: formatTurboHireEmploymentType(job.Type, job.JobTypeV2, jsonLd?.employmentType),
    experienceLevel: formatTurboHireExperience(job.Experience, jsonLd?.experienceRequirements, job.JobTitle),
    salaryText: formatTurboHireSalary(job.CTCInfo, jsonLd?.baseSalary),
    descriptionText: fullDesc ? fullDesc.slice(0, 12_000) : null,
    applyUrl: jobUrl,
    skills,
    postedAt: job.PublishedDate || jsonLd?.datePosted || null,
    expiresAt: job.ExpiryDates?.CAREERPAGE || jsonLd?.validThrough || null,
  };
}

export async function checkTurboHireRobots(subdomain: string): Promise<{ disallowedAll: boolean; crawlDelaySec: number | null }> {
  const safeSubdomain = subdomain.toLowerCase().trim();
  try {
    const res = await fetch(`https://${safeSubdomain}.turbohire.co/robots.txt`, {
      headers: { 'User-Agent': USER_AGENT },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return { disallowedAll: false, crawlDelaySec: null };
    const text = await res.text();
    const starBlock = /User-agent:\s*\*([\s\S]*?)(?=\nUser-agent:|$)/i.exec(text)?.[1] ?? '';
    const disallowedAll = /^Disallow:\s*\/\s*$/im.test(starBlock);
    const delayMatch = /^Crawl-delay:\s*(\d+)/im.exec(text);
    return {
      disallowedAll,
      crawlDelaySec: delayMatch ? Number.parseInt(delayMatch[1], 10) : null,
    };
  } catch {
    return { disallowedAll: false, crawlDelaySec: null };
  }
}

async function fetchNoAuthToken(subdomain: string, timeoutMs: number): Promise<string> {
  const origin = `https://${subdomain.toLowerCase().trim()}.turbohire.co`;
  const res = await fetch(`${TURBOHIRE_API_BASE}/api/token/noauth`, {
    headers: {
      Accept: 'application/json, text/plain, */*',
      Origin: origin,
      Referer: `${origin}/`,
      'User-Agent': USER_AGENT,
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`TurboHire token endpoint HTTP ${res.status}`);
  const data = (await res.json()) as { access_token?: string };
  if (!data?.access_token) throw new Error('TurboHire token endpoint returned empty access_token');
  return data.access_token;
}

export async function fetchTurboHireOrganization(
  orgId: string,
  subdomainHint = BYTERIDGE_SUBDOMAIN,
): Promise<{
  orgId: string;
  orgName: string;
  subdomain: string;
  orgUrl: string | null;
  isCareerPagePublished: boolean;
}> {
  if (!UUID_RE.test(orgId)) throw new Error('Invalid TurboHire organization ID (expected UUID).');
  const { timeoutMs } = getTurboHireConfig();
  const originSubdomain = SUBDOMAIN_RE.test(subdomainHint) ? subdomainHint.toLowerCase() : BYTERIDGE_SUBDOMAIN;
  const token = await withRetry(() => fetchNoAuthToken(originSubdomain, timeoutMs));
  const origin = `https://${originSubdomain}.turbohire.co`;
  const res = await withRetry(async () => {
    const r = await fetch(`${TURBOHIRE_API_BASE}/api/publicorganizations/${orgId}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json, text/plain, */*',
        Origin: origin,
        Referer: `${origin}/`,
        'User-Agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!r.ok) throw new Error(`TurboHire organization lookup HTTP ${r.status}`);
    return r;
  });
  const data = (await res.json()) as {
    OrgID?: string;
    OrgName?: string;
    CareerPageSubdomain?: string;
    OrgURL?: string;
    IsCareerPagePublished?: boolean;
  };
  const subdomain = (data.CareerPageSubdomain || originSubdomain).toLowerCase().trim();
  if (!data.OrgName) throw new Error(`No public TurboHire organization found for orgId ${orgId}.`);
  return {
    orgId: (data.OrgID || orgId).toLowerCase(),
    orgName: data.OrgName.trim(),
    subdomain,
    orgUrl: data.OrgURL?.trim() || null,
    isCareerPagePublished: Boolean(data.IsCareerPagePublished),
  };
}

export interface FetchPortalResult {
  portal: TurboHirePortal;
  jobs: RawJobCandidate[];
  totalAvailable: number;
  pagesFetched: number;
  duplicatesStopped: boolean;
  errors: string[];
}

export async function fetchTurboHirePortalJobs(
  portal: TurboHirePortal,
  options: {
    mode?: 'incremental' | 'full';
    existingIds?: Set<string>;
    pageSize?: number;
    maxPages?: number;
    enrichDescriptions?: boolean;
    throttleMs?: number;
    detailThrottleMs?: number;
    fetchFn?: typeof fetch;
  } = {},
): Promise<FetchPortalResult> {
  const cfg = getTurboHireConfig();
  const mode = options.mode ?? 'incremental';
  const pageSize = Math.min(100, Math.max(1, options.pageSize ?? cfg.pageSize));
  const maxPages = Math.min(50, Math.max(1, options.maxPages ?? cfg.maxPagesPerPortal));
  const enrichDescriptions = options.enrichDescriptions ?? true;
  const throttleMs = options.throttleMs ?? cfg.throttleMs;
  const detailThrottleMs = options.detailThrottleMs ?? cfg.detailThrottleMs;
  const doFetch = options.fetchFn ?? fetch;
  const existingIds = options.existingIds ?? new Set<string>();
  const origin = `https://${portal.subdomain.toLowerCase().trim()}.turbohire.co`;
  const errors: string[] = [];

  const token = await withRetry(async () => {
    const r = await doFetch(`${TURBOHIRE_API_BASE}/api/token/noauth`, {
      headers: {
        Accept: 'application/json, text/plain, */*',
        Origin: origin,
        Referer: `${origin}/`,
        'User-Agent': USER_AGENT,
      },
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status} fetching TurboHire token`);
    const body = (await r.json()) as { access_token?: string };
    if (!body?.access_token) throw new Error('Missing access_token from TurboHire');
    return body.access_token;
  });

  const apiHeaders = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/plain, */*',
    Origin: origin,
    Referer: `${origin}/`,
    'User-Agent': USER_AGENT,
  };

  const allIds: string[] = [];
  let totalAvailable = 0;
  let pagesFetched = 0;
  let duplicatesStopped = false;

  for (let page = 0; page < maxPages; page++) {
    if (stopRequested) break;
    const skip = page * pageSize;
    if (page > 0 && throttleMs > 0) await sleep(throttleMs);

    const idsData = await withRetry(async () => {
      const r = await doFetch(`${TURBOHIRE_API_BASE}/api/careerpagev2/jobids`, {
        method: 'POST',
        headers: apiHeaders,
        body: JSON.stringify({
          Filter: {
            SortByV2: { Key: 'PostedDate', Order: 2 },
            BunitIds: { Value: null, FilterType: 0 },
            Experience: { Value: null, FilterType: 0 },
            JobTypes: { Value: null, FilterType: 0 },
            JobTypeV2: { Value: null, FilterType: 0 },
            Locations: { Value: null, FilterType: 0 },
            CreatedDate: { Value: null, FilterType: 0 },
            Compensation: { Value: null, FilterType: 0 },
            Skills: { Value: null, FilterType: 0 },
            Keyword: '',
            ClientIds: { Value: null, FilterType: 0 },
            Department: '',
            CustomFields: {},
          },
          ResumeId: '00000000-0000-0000-0000-000000000000',
          OrgId: portal.orgId,
          PageType: portal.pageType || '0',
          Skip: skip,
          Top: pageSize,
          SortByScore: false,
          IsQnA: null,
          UseCache: true,
        }),
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status} listing TurboHire job IDs`);
      return (await r.json()) as { JobIds?: string[]; TotalCount?: number };
    });

    pagesFetched++;
    const pageIds = Array.isArray(idsData.JobIds) ? idsData.JobIds : [];
    totalAvailable = typeof idsData.TotalCount === 'number' ? idsData.TotalCount : totalAvailable;
    if (!pageIds.length) break;

    let addedOnPage = 0;
    for (const id of pageIds) {
      if (mode === 'incremental' && existingIds.has(id.toLowerCase())) {
        duplicatesStopped = true;
        break;
      }
      if (!allIds.includes(id)) {
        allIds.push(id);
        addedOnPage++;
      }
    }

    if (duplicatesStopped || addedOnPage === 0) break;
    if (skip + pageIds.length >= totalAvailable) break;
  }

  const jobs: RawJobCandidate[] = [];
  for (let i = 0; i < allIds.length; i += pageSize) {
    if (stopRequested) break;
    const chunk = allIds.slice(i, i + pageSize);
    if (throttleMs > 0) await sleep(throttleMs);

    const details = await withRetry(async () => {
      const r = await doFetch(
        `${TURBOHIRE_API_BASE}/api/careerpagev2/publicjobsbyids?orgId=${encodeURIComponent(portal.orgId)}&pageType=${encodeURIComponent(portal.pageType || '0')}`,
        {
          method: 'POST',
          headers: apiHeaders,
          body: JSON.stringify({ JobIds: chunk }),
          signal: AbortSignal.timeout(cfg.timeoutMs),
        },
      );
      if (!r.ok) throw new Error(`HTTP ${r.status} fetching TurboHire job details`);
      return (await r.json()) as { Total?: number; Result?: TurboHireApiJob[] };
    });

    const records = Array.isArray(details.Result) ? details.Result : [];
    for (const job of records) {
      if (stopRequested) break;
      let jsonLd: TurboHireJsonLdPosting | null = null;
      if (enrichDescriptions && job.JobIdObfuscated) {
        try {
          if (detailThrottleMs > 0) await sleep(detailThrottleMs);
          const pageUrl = buildTurboHireJobUrl(portal.subdomain, job, portal.orgId);
          const pageRes = await withRetry(
            () =>
              doFetch(pageUrl, {
                headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' },
                signal: AbortSignal.timeout(cfg.timeoutMs),
              }),
            1,
            400,
          );
          if (pageRes.ok) {
            const html = await pageRes.text();
            jsonLd = extractJobPostingJsonLd(html);
          }
        } catch (err) {
          errors.push(`detail/${job.JobId}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      jobs.push(mapTurboHireJobToCandidate(job, portal, jsonLd));
    }
  }

  return { portal, jobs, totalAvailable, pagesFetched, duplicatesStopped, errors };
}

async function ensureTurboHireSourceRegistered(): Promise<void> {
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  const entry = MASTER_SOURCE_CATALOG.find((s) => s.id === TURBOHIRE_SOURCE_ID);
  await admin.from('job_sources').upsert(
    {
      id: TURBOHIRE_SOURCE_ID,
      name: entry?.name || TURBOHIRE_SOURCE_NAME,
      kind: 'ats',
      enabled: true,
      requires_key: false,
      config: { portals: DEFAULT_TURBOHIRE_PORTALS },
    },
    { onConflict: 'id', ignoreDuplicates: true },
  );
}

export async function listTurboHirePortals(): Promise<TurboHirePortal[]> {
  const admin = getSupabaseAdminClient();
  if (!admin) return [...DEFAULT_TURBOHIRE_PORTALS];
  try {
    const { data, error } = await admin
      .from('job_sources')
      .select('config')
      .eq('id', TURBOHIRE_SOURCE_ID)
      .maybeSingle();
    if (error || !data) return [...DEFAULT_TURBOHIRE_PORTALS];
    const portals = (data.config as { portals?: unknown } | null)?.portals;
    if (Array.isArray(portals) && portals.length > 0) {
      return portals as TurboHirePortal[];
    }
    return [...DEFAULT_TURBOHIRE_PORTALS];
  } catch {
    return [...DEFAULT_TURBOHIRE_PORTALS];
  }
}

async function saveTurboHirePortals(portals: TurboHirePortal[]): Promise<void> {
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  await ensureTurboHireSourceRegistered();
  const { data } = await admin.from('job_sources').select('config').eq('id', TURBOHIRE_SOURCE_ID).maybeSingle();
  const existingConfig = (data?.config && typeof data.config === 'object' ? data.config : {}) as Record<string, unknown>;
  await admin
    .from('job_sources')
    .update({ config: { ...existingConfig, portals } })
    .eq('id', TURBOHIRE_SOURCE_ID);
}

export async function discoverAndRegisterTurboHirePortal(
  input: string,
  subdomainHint?: string,
): Promise<TurboHirePortal> {
  const parsed = parseTurboHirePortalUrl(input);
  if (!parsed?.orgId) {
    throw new Error(
      'Provide a TurboHire organization UUID or career portal URL containing ?orgId=<uuid> (e.g. https://company.turbohire.co/dashboardv2?orgId=...&type=0).',
    );
  }
  const org = await fetchTurboHireOrganization(parsed.orgId, parsed.subdomain || subdomainHint || BYTERIDGE_SUBDOMAIN);
  const robots = await checkTurboHireRobots(org.subdomain);

  const portal: TurboHirePortal = {
    orgId: org.orgId,
    subdomain: org.subdomain,
    companyName: org.orgName,
    portalUrl: `https://${org.subdomain}.turbohire.co/dashboardv2?orgId=${org.orgId}&type=${parsed.pageType || '0'}`,
    orgUrl: org.orgUrl,
    enabled: true,
    pageType: parsed.pageType || '0',
    discoveredAt: new Date().toISOString(),
    lastStatus: 'pending',
    robotsDisallowed: robots.disallowedAll,
    robotsCrawlDelaySec: robots.crawlDelaySec,
  };

  const existing = await listTurboHirePortals();
  const idx = existing.findIndex((p) => p.orgId.toLowerCase() === portal.orgId.toLowerCase());
  if (idx >= 0) {
    existing[idx] = { ...existing[idx], ...portal, discoveredAt: existing[idx].discoveredAt };
  } else {
    existing.push(portal);
  }
  await saveTurboHirePortals(existing);
  log('info', `Discovered TurboHire portal: ${portal.companyName} (${portal.subdomain}.turbohire.co, orgId=${portal.orgId})`);
  return portal;
}

export async function toggleTurboHirePortal(orgId: string, enabled: boolean): Promise<TurboHirePortal[]> {
  const portals = await listTurboHirePortals();
  const target = portals.find((p) => p.orgId.toLowerCase() === orgId.toLowerCase());
  if (!target) throw new Error(`TurboHire portal not found: ${orgId}`);
  target.enabled = enabled;
  await saveTurboHirePortals(portals);
  return portals;
}

async function fetchExistingTurboHireIds(): Promise<Set<string>> {
  const admin = getSupabaseAdminClient();
  const ids = new Set<string>();
  if (!admin) return ids;
  let offset = 0;
  const pageSize = 500;
  while (true) {
    const { data, error } = await admin
      .from('jobs')
      .select('sources, apply_url')
      .eq('source_id', TURBOHIRE_SOURCE_ID)
      .range(offset, offset + pageSize - 1);
    if (error || !data?.length) break;
    for (const row of data) {
      if (Array.isArray(row.sources)) {
        for (const ref of row.sources as Array<{ externalId?: string; applyUrl?: string }>) {
          if (ref.externalId) ids.add(ref.externalId.toLowerCase());
          if (ref.applyUrl) ids.add(ref.applyUrl.split('?')[0].toLowerCase());
        }
      }
      if (typeof row.apply_url === 'string') ids.add(row.apply_url.split('?')[0].toLowerCase());
    }
    if (data.length < pageSize) break;
    offset += pageSize;
  }
  return ids;
}

/**
 * Standard runner entry point used by MatchVerse's centralized `runSourceScan('turbohire')`.
 */
export async function fetchTurboHireJobs(config?: Record<string, unknown>): Promise<RawJobCandidate[]> {
  const configured = Array.isArray(config?.portals) && config.portals.length > 0
    ? (config.portals as TurboHirePortal[])
    : await listTurboHirePortals();
  const activePortals = configured.filter((p) => p && p.enabled && p.orgId && p.subdomain);
  const allJobs: RawJobCandidate[] = [];
  for (const portal of activePortals) {
    try {
      const res = await fetchTurboHirePortalJobs(portal, { mode: 'full', enrichDescriptions: true });
      allJobs.push(...res.jobs);
    } catch (err) {
      emitScanLog({
        sourceId: TURBOHIRE_SOURCE_ID,
        sourceName: TURBOHIRE_SOURCE_NAME,
        level: 'error',
        message: `Portal ${portal.companyName} (${portal.orgId}) failed: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }
  return allJobs;
}

async function runTurboHireScanInternal(options: TurboHireScanOptions): Promise<void> {
  const admin = getSupabaseAdminClient();
  const startedMs = Date.now();
  const mode = options.mode ?? 'incremental';
  stopRequested = false;

  await ensureTurboHireSourceRegistered();

  let scanRunId: string | null = null;
  if (admin) {
    const { data: runRow } = await admin
      .from('scan_runs')
      .insert({ source_id: TURBOHIRE_SOURCE_ID, status: 'running' })
      .select('id')
      .single();
    scanRunId = runRow?.id ? String(runRow.id) : null;
  }

  Object.assign(scanState, {
    status: 'running',
    isActive: true,
    scanRunId,
    mode,
    startedAt: new Date(startedMs).toISOString(),
    endedAt: null,
    currentStep: 'Loading portals',
    message: 'Loading registered TurboHire company portals...',
    currentPortal: null,
    portalsScanned: 0,
    portalsSucceeded: 0,
    portalsFailed: 0,
    jobsExtracted: 0,
    savedCount: 0,
    updatedCount: 0,
    duplicateCount: 0,
    expiredCount: 0,
    errorsCount: 0,
    lastError: null,
  });

  try {
    const allPortals = await listTurboHirePortals();
    const targets = allPortals.filter((p) => {
      if (!p.enabled) return false;
      if (options.orgIds?.length) return options.orgIds.map((x) => x.toLowerCase()).includes(p.orgId.toLowerCase());
      return true;
    });
    scanState.portalsTotal = targets.length;
    log('info', `TurboHire scan started (${mode}, ${targets.length} active portal(s))`);

    const existingIds = mode === 'incremental' ? await fetchExistingTurboHireIds() : new Set<string>();
    const portalErrors: string[] = [];

    for (const portal of targets) {
      if (stopRequested) break;
      scanState.currentPortal = portal.companyName;
      scanState.currentStep = `Scanning ${portal.companyName}`;
      try {
        const res = await fetchTurboHirePortalJobs(portal, {
          mode,
          existingIds,
          pageSize: options.pageSize,
          maxPages: options.maxPagesPerPortal,
          enrichDescriptions: options.enrichDescriptions ?? true,
          throttleMs: options.throttleMs,
        });
        scanState.portalsScanned++;
        scanState.portalsSucceeded++;
        scanState.jobsExtracted += res.jobs.length;
        portal.lastScanAt = new Date().toISOString();
        portal.lastStatus = 'ok';
        portal.lastJobCount = res.jobs.length;
        portal.lastError = null;

        for (const e of res.errors) {
          pushError(e, portal);
          portalErrors.push(`${portal.companyName}: ${e}`);
        }

        const normalized = [];
        for (const raw of res.jobs) {
          const check = validateAndNormalizeJobWithReason(raw);
          if (check.job) normalized.push(check.job);
        }
        const deduped = deduplicateJobs(normalized);
        scanState.duplicateCount += normalized.length - deduped.length;

        if (admin && deduped.length > 0) {
          const persisted = await persistJobs(admin, deduped);
          scanState.savedCount += persisted.inserted;
          scanState.updatedCount += persisted.updated;
          scanState.duplicateCount += persisted.skipped;
          for (const pe of persisted.errors) {
            pushError(pe, portal);
            portalErrors.push(pe);
          }
        }
        log(
          'info',
          `${portal.companyName}: extracted ${res.jobs.length}/${res.totalAvailable} jobs (pages: ${res.pagesFetched}, dup-stop: ${res.duplicatesStopped})`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        scanState.portalsScanned++;
        scanState.portalsFailed++;
        portal.lastScanAt = new Date().toISOString();
        portal.lastStatus = 'failed';
        portal.lastError = msg.slice(0, 300);
        pushError(msg, portal);
        portalErrors.push(`${portal.companyName}: ${msg}`);
        log('error', `Portal ${portal.companyName} failed: ${msg}`);
      }
    }

    await saveTurboHirePortals(allPortals);

    if (!stopRequested && admin && scanState.portalsFailed === 0 && scanState.jobsExtracted > 0) {
      scanState.expiredCount = await runExpirySweep(TURBOHIRE_SOURCE_ID).catch(() => 0);
    }

    const durationMs = Date.now() - startedMs;
    const finalStatus = stopRequested
      ? 'stopped'
      : scanState.portalsFailed > 0 && scanState.portalsSucceeded === 0
        ? 'failed'
        : 'completed';
    if (finalStatus === 'completed') scanState.successfulScans++;
    if (finalStatus === 'failed') scanState.failedScans++;
    scanState.lastScanAt = new Date().toISOString();
    scanState.durationMs = durationMs;
    scanState.status = finalStatus;
    scanState.endedAt = scanState.lastScanAt;
    scanState.currentStep = finalStatus === 'completed' ? 'Completed' : finalStatus === 'stopped' ? 'Stopped' : 'Failed';
    scanState.message = `Scanned ${scanState.portalsScanned}/${scanState.portalsTotal} portal(s): ${scanState.jobsExtracted} extracted, ${scanState.savedCount} saved, ${scanState.updatedCount} updated, ${scanState.duplicateCount} duplicates, ${scanState.errorsCount} errors.`;

    if (admin && scanRunId) {
      await admin
        .from('scan_runs')
        .update({
          status: finalStatus === 'failed' ? 'failed' : 'completed',
          jobs_fetched: scanState.jobsExtracted,
          jobs_inserted: scanState.savedCount,
          jobs_updated: scanState.updatedCount,
          jobs_expired: scanState.expiredCount,
          error_count: portalErrors.length,
          meta: {
            durationMs,
            portalsTotal: scanState.portalsTotal,
            portalsScanned: scanState.portalsScanned,
            portalsSucceeded: scanState.portalsSucceeded,
            portalsFailed: scanState.portalsFailed,
            duplicates: scanState.duplicateCount,
          },
          finished_at: scanState.endedAt,
        })
        .eq('id', scanRunId);
      if (portalErrors.length > 0) {
        await admin.from('scan_errors').insert(
          portalErrors.slice(0, 50).map((m) => ({
            scan_run_id: scanRunId,
            source_id: TURBOHIRE_SOURCE_ID,
            stage: 'fetch',
            message: m.slice(0, 1000),
          })),
        );
      }
      await admin
        .from('job_sources')
        .update({
          last_scan_at: scanState.lastScanAt,
          last_status: finalStatus === 'failed' ? 'failed' : 'completed',
          last_error: scanState.lastError,
        })
        .eq('id', TURBOHIRE_SOURCE_ID);
    }
    log(finalStatus === 'failed' ? 'error' : 'info', scanState.message);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    pushError(msg);
    scanState.status = 'failed';
    scanState.failedScans++;
    scanState.endedAt = new Date().toISOString();
    scanState.lastScanAt = scanState.endedAt;
    scanState.durationMs = Date.now() - startedMs;
    scanState.currentStep = 'Failed';
    scanState.message = `TurboHire scan failed: ${msg}`;
    log('error', scanState.message);
  } finally {
    scanState.isActive = false;
    activeRun = null;
  }
}

export function startTurboHireScan(options: TurboHireScanOptions = {}): TurboHireScanState {
  if (activeRun) throw new Error('A TurboHire scan is already running.');
  activeRun = runTurboHireScanInternal(options).catch(() => {});
  return { ...scanState, isActive: true, status: 'running' };
}

export function stopTurboHireScan(): TurboHireScanState {
  if (activeRun) {
    stopRequested = true;
    scanState.currentStep = 'Stopping...';
    scanState.message = 'Stop requested; finishing current request.';
  }
  return { ...scanState };
}

export async function getTurboHireStatus() {
  const portals = await listTurboHirePortals();
  let publishedJobs = 0;
  let sourceEnabled = true;
  let successfulScans = scanState.successfulScans;
  let failedScans = scanState.failedScans;
  let lastScanAt = scanState.lastScanAt;
  const dbErrors: TurboHireErrorEntry[] = [];

  const admin = getSupabaseAdminClient();
  if (admin) {
    const [jobsRes, srcRes, runsRes, errRes] = await Promise.all([
      admin.from('jobs').select('id', { count: 'exact', head: true }).eq('source_id', TURBOHIRE_SOURCE_ID).eq('status', 'published'),
      admin.from('job_sources').select('enabled, last_scan_at').eq('id', TURBOHIRE_SOURCE_ID).maybeSingle(),
      admin.from('scan_runs').select('status').eq('source_id', TURBOHIRE_SOURCE_ID),
      admin
        .from('scan_errors')
        .select('created_at, message')
        .eq('source_id', TURBOHIRE_SOURCE_ID)
        .order('created_at', { ascending: false })
        .limit(20),
    ]);
    publishedJobs = jobsRes.count ?? 0;
    if (srcRes.data) {
      sourceEnabled = Boolean(srcRes.data.enabled);
      if (srcRes.data.last_scan_at) lastScanAt = String(srcRes.data.last_scan_at);
    }
    if (Array.isArray(runsRes.data)) {
      successfulScans = runsRes.data.filter((r) => r.status === 'completed').length;
      failedScans = runsRes.data.filter((r) => r.status === 'failed').length;
    }
    if (Array.isArray(errRes.data)) {
      for (const row of errRes.data) {
        dbErrors.push({
          timestamp: String(row.created_at),
          message: String(row.message),
        });
      }
    }
  }

  return {
    sourceId: TURBOHIRE_SOURCE_ID,
    sourceName: TURBOHIRE_SOURCE_NAME,
    enabled: sourceEnabled,
    publishedJobs,
    companiesDiscovered: portals.length,
    companiesEnabled: portals.filter((p) => p.enabled).length,
    successfulScans,
    failedScans,
    lastScanAt,
    portals,
    robotsNote: 'TurboHire robots.txt disallows * with Crawl-delay: 3600 (Googlebot allowed on /job/publicjobs/). Use only for authorized portals.',
    recentErrors: [...scanState.recentErrors, ...dbErrors].slice(0, 30),
    state: {
      ...scanState,
      successfulScans,
      failedScans,
      lastScanAt,
    },
  };
}
