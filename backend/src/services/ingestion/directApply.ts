import { extractEmployerDomainFromUrl } from './companyLogos.js';

export type ApplyUrlKind = 'direct' | 'listing' | 'unavailable';
export type RawUrlClass = 'direct' | 'listing' | 'homepage' | 'aggregator' | 'invalid';

export interface NormalizedApplicationUrls {
  companyWebsiteUrl: string | null;
  companyCareersUrl: string | null;
  jobDetailsUrl: string | null;
  applyUrl: string;
  applyUrlKind: ApplyUrlKind;
  applyLabel: 'Apply Now' | 'Unavailable';
}

const AGGREGATOR_LISTING_HOSTS = new Set([
  'himalayas.app',
  'www.himalayas.app',
  'arbeitnow.com',
  'www.arbeitnow.com',
  'arbeitnow.co.uk',
  'arbeitnow.de',
  'arbeitnow.nl',
  'www.arbeitnow.nl',
  'arbeitnow.fr',
  'www.arbeitnow.fr',
  'arbeitnow.ch',
  'www.arbeitnow.ch',
  'devsunite.com',
  'hiredoor.in',
  'hiredoor.com',
  'www.devsunite.com',
  'jobicy.com',
  'www.jobicy.com',
  'jobbank.gc.ca',
  'www.jobbank.gc.ca',
  'remoteok.com',
  'www.remoteok.com',
  'weworkremotely.com',
  'www.weworkremotely.com',
  'workingnomads.com',
  'www.workingnomads.com',
  'remotive.com',
  'www.remotive.com',
  'jobspresso.co',
  'www.jobspresso.co',
  'nodesk.co',
  'www.nodesk.co',
  'arbetsformedlingen.se',
  'www.arbetsformedlingen.se',
  'cutshort.io',
  'www.cutshort.io',
  'linkedin.com',
  'www.linkedin.com',
  'indeed.com',
  'www.indeed.com',
  'naukri.com',
  'www.naukri.com',
  'internshala.com',
  'unstop.com',
  'wellfound.com',
  'jobgether.com',
  'www.jobgether.com',
  'talentd.in',
  'www.talentd.in',
  'freshershunt.in',
  'www.freshershunt.in',
  'freshersvoice.com',
  'www.freshersvoice.com',
  'weekday.works',
  'jobs.weekday.works',
  'www.weekday.works',
  'foundit.in',
  'www.foundit.in',
  'glassdoor.com',
  'www.glassdoor.com',
  'glassdoor.co.in',
  'www.glassdoor.co.in',
]);

const BARE_CAREER_PATH_RE = /^\/(?:en\/?)?(?:careers?|jobs?|openings?|opportunities|positions|join-us|work-with-us)?\/?$/i;
const BLOCKED_HOST_RE = /(^|\.)(localhost|local|internal|example\.com|hiredoor\.in)$/i;

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'ref',
  'fbclid',
  'gclid',
]);

export function sanitizeHttpUrl(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    if (u.username || u.password || u.port) return null;
    const host = u.hostname.toLowerCase();
    if (!host.includes('.') || BLOCKED_HOST_RE.test(host)) return null;
    for (const k of Array.from(u.searchParams.keys())) {
      if (TRACKING_PARAMS.has(k.toLowerCase())) u.searchParams.delete(k);
    }
    u.hash = '';
    return u.href;
  } catch {
    return null;
  }
}

function isKnownAtsJobPath(host: string, pathname: string, search: string): boolean {
  if (host.endsWith('greenhouse.io')) return /\/jobs\/\d+/.test(pathname) || /gh_jid=\d+/.test(search);
  if (host === 'jobs.lever.co') return /^\/[^/]+\/[a-f0-9-]{8,}(?:\/apply)?\/?$/i.test(pathname);
  if (host === 'jobs.ashbyhq.com') return /^\/[^/]+\/[a-f0-9-]{8,}(?:\/application)?\/?$/i.test(pathname);
  if (host === 'apply.workable.com') return /^\/j\/[A-Z0-9]+/i.test(pathname) || /\/jobs\/\d+/.test(pathname);
  if (host === 'jobs.smartrecruiters.com') return /^\/[^/]+\/\d{6,}/.test(pathname);
  if (host.endsWith('.myworkdayjobs.com')) return /\/job\//i.test(pathname);
  if (host === 'ats.rippling.com') return /^\/[^/]+\/jobs\/[a-f0-9-]{8,}(?:\/apply)?\/?$/i.test(pathname);
  if (host.endsWith('.oraclecloud.com')) return /\/job\/\d+/i.test(pathname);
  if (host.endsWith('.gupy.io')) return /\/jobs\/\d+/i.test(pathname);
  if (host.endsWith('.bamboohr.com')) return /\/careers\/\d+/i.test(pathname);
  if (host.endsWith('.breezy.hr')) return /^\/p\/[^/]+/i.test(pathname);
  if (host.endsWith('.recruitee.com')) return /^\/o\/[^/]+/i.test(pathname);
  if (host.endsWith('.applytojob.com')) return /^\/apply\/[^/]+/i.test(pathname);
  if (host.endsWith('.pinpointhq.com')) return /\/postings\/[a-f0-9-]+/i.test(pathname);
  if (host.endsWith('.personio.de') || host.endsWith('.personio.com')) return /^\/job\/\d+/i.test(pathname);
  if (host.endsWith('.teamtailor.com')) return /\/jobs\/\d+/i.test(pathname);
  if (host.endsWith('.homerun.co')) return pathname.length > 2 && !BARE_CAREER_PATH_RE.test(pathname);
  if (host.endsWith('.career.softgarden.de')) return /\/jobs\/\d+/i.test(pathname);
  if (host === 'careers.jobscore.com') return /\/jobs\/[^/]+/i.test(pathname);
  if (host === 'join.com') return /^\/companies\/[^/]+\/\d+/i.test(pathname);
  if (host.endsWith('.careers-page.com') || host === 'www.careers-page.com') return /\/job\/[^/]+/i.test(pathname);
  if (host.endsWith('.turbohire.co')) return /\/job\/publicjobs\//i.test(pathname) || search.includes('jobId=');
  if (host.endsWith('.zohorecruit.in') || host.endsWith('.zohorecruit.com')) return /\/jobs\//i.test(pathname);
  if (host.endsWith('.keka.com') || host.endsWith('.darwinbox.in') || host.endsWith('.darwinbox.com')) return pathname.length > 2;
  if (host === 'docs.google.com') return pathname.startsWith('/forms/');
  if (host === 'forms.gle' || host === 'typeform.com' || host.endsWith('.typeform.com') || host === 'tally.so') {
    return pathname.length > 1;
  }
  return false;
}

export function isExactCanonicalLinkedInJobUrl(raw: string | null | undefined): boolean {
  const clean = sanitizeHttpUrl(raw);
  if (!clean) return false;
  try {
    const u = new URL(clean);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (host !== 'linkedin.com' && host !== 'www.linkedin.com') return false;
    return /^\/jobs\/view\/\d{7,15}\/?$/i.test(u.pathname);
  } catch {
    return false;
  }
}

export function isAggregatorListingHost(host: string): boolean {
  const h = host.toLowerCase();
  return [...AGGREGATOR_LISTING_HOSTS].some((blocked) => h === blocked || h.endsWith('.' + blocked)) || /(^|\.)arbeitnow\./i.test(h);
}

export function classifyJobUrl(raw: string | null | undefined, sourceId?: string | null): RawUrlClass {
  const clean = sanitizeHttpUrl(raw);
  if (!clean) return 'invalid';
  try {
    const u = new URL(clean);
    const host = u.hostname.toLowerCase();
    const path = u.pathname;
    if (isAggregatorListingHost(host)) {
      if (BARE_CAREER_PATH_RE.test(path) && !u.search) return 'aggregator';
      return 'listing';
    }
    if (isKnownAtsJobPath(host, path, u.search)) return 'direct';
    if (BARE_CAREER_PATH_RE.test(path) && !u.search) return 'homepage';
    // Job-specific employer careers / posting page (e.g. coinbase.com/careers/positions/8232211)
    if (
      /\/(job|jobs|position|positions|career|careers|apply|opening|openings|requisition|role|vacancy|job_posting)\//i.test(path) &&
      path.split('/').filter(Boolean).length >= 2
    ) {
      return 'direct';
    }
    if (
      u.searchParams.has('gh_jid') ||
      u.searchParams.has('jobId') ||
      u.searchParams.has('job_id') ||
      u.searchParams.has('jbID') ||
      u.searchParams.has('jbid') ||
      u.searchParams.has('reqId') ||
      u.searchParams.has('pid')
    ) {
      return 'direct';
    }
    // Fall back for known direct ATS source IDs whose custom domains host job pages
    if (
      sourceId &&
      ['successfactors', 'factorial', 'greenhouse', 'oracle_cloud', 'workday', 'lever', 'ashby'].includes(sourceId) &&
      path.length > 4
    ) {
      return 'direct';
    }
    return path.length > 2 ? 'listing' : 'homepage';
  } catch {
    return 'invalid';
  }
}

/**
 * Upgrades exact ATS job URLs to their official direct application form endpoint
 * where the provider deterministically serves one (Lever, Ashby, Rippling).
 * Never fabricates URLs for unknown hosts.
 */
export function upgradeToDirectApplyEndpoint(
  rawJobUrl: string,
): { applyUrl: string; jobDetailsUrl: string } {
  const clean = sanitizeHttpUrl(rawJobUrl) ?? rawJobUrl.trim();
  try {
    const u = new URL(clean);
    const host = u.hostname.toLowerCase();
    const path = u.pathname.replace(/\/+$/, '');

    // Lever: https://jobs.lever.co/<org>/<id> -> /apply
    if (host === 'jobs.lever.co' && /^\/[^/]+\/[a-f0-9-]{8,}$/i.test(path)) {
      return {
        jobDetailsUrl: `${u.origin}${path}`,
        applyUrl: `${u.origin}${path}/apply`,
      };
    }
    if (host === 'jobs.lever.co' && /^\/[^/]+\/[a-f0-9-]{8,}\/apply$/i.test(path)) {
      return {
        jobDetailsUrl: `${u.origin}${path.slice(0, -'/apply'.length)}`,
        applyUrl: `${u.origin}${path}`,
      };
    }

    // Ashby: https://jobs.ashbyhq.com/<org>/<id> -> /application
    if (host === 'jobs.ashbyhq.com' && /^\/[^/]+\/[a-f0-9-]{8,}$/i.test(path)) {
      return {
        jobDetailsUrl: `${u.origin}${path}`,
        applyUrl: `${u.origin}${path}/application`,
      };
    }
    if (host === 'jobs.ashbyhq.com' && /^\/[^/]+\/[a-f0-9-]{8,}\/application$/i.test(path)) {
      return {
        jobDetailsUrl: `${u.origin}${path.slice(0, -'/application'.length)}`,
        applyUrl: `${u.origin}${path}`,
      };
    }

    // Rippling: https://ats.rippling.com/<org>/jobs/<id> -> /apply
    if (host === 'ats.rippling.com' && /^\/[^/]+\/jobs\/[a-f0-9-]{8,}$/i.test(path)) {
      return {
        jobDetailsUrl: `${u.origin}${path}`,
        applyUrl: `${u.origin}${path}/apply`,
      };
    }
    if (host === 'ats.rippling.com' && /^\/[^/]+\/jobs\/[a-f0-9-]{8,}\/apply$/i.test(path)) {
      return {
        jobDetailsUrl: `${u.origin}${path.slice(0, -'/apply'.length)}`,
        applyUrl: `${u.origin}${path}`,
      };
    }

    return { jobDetailsUrl: clean, applyUrl: clean };
  } catch {
    return { jobDetailsUrl: clean, applyUrl: clean };
  }
}

export function deriveCompanyCareersUrl(rawUrl: string | null | undefined): string | null {
  const clean = sanitizeHttpUrl(rawUrl);
  if (!clean) return null;
  try {
    const u = new URL(clean);
    const host = u.hostname.toLowerCase();
    if (isAggregatorListingHost(host)) return null;

    if (host.endsWith('greenhouse.io')) {
      const m = /^\/([^/]+)\/jobs\//i.exec(u.pathname);
      if (m) return `${u.origin}/${m[1]}`;
    }
    if (host === 'jobs.lever.co' || host === 'jobs.ashbyhq.com' || host === 'jobs.smartrecruiters.com') {
      const m = /^\/([^/]+)\//i.exec(u.pathname);
      if (m) return `${u.origin}/${m[1]}`;
    }
    if (host === 'ats.rippling.com') {
      const m = /^\/([^/]+)\/jobs\//i.exec(u.pathname);
      if (m) return `${u.origin}/${m[1]}/jobs`;
    }
    if (host.endsWith('.myworkdayjobs.com')) {
      const m = /^\/(?:[a-z]{2}-[A-Z]{2}\/)?([^/]+)\/job\//i.exec(u.pathname);
      if (m) return `${u.origin}/${m[1]}`;
      return u.origin;
    }
    if (host.endsWith('.oraclecloud.com')) {
      const m = /^(\/hcmUI\/CandidateExperience\/en\/sites\/[^/]+)\//i.exec(u.pathname);
      if (m) return `${u.origin}${m[1]}/requisitions`;
    }
    if (host.endsWith('.gupy.io') || host.endsWith('.bamboohr.com') || host.endsWith('.recruitee.com') || host.endsWith('.breezy.hr') || host.endsWith('.pinpointhq.com') || host.endsWith('.applytojob.com')) {
      return u.origin;
    }
    if (host === 'careers.jobscore.com') {
      const m = /^\/careers\/([^/]+)\//i.exec(u.pathname);
      if (m) return `${u.origin}/careers/${m[1]}`;
    }
    if (host === 'join.com') {
      const m = /^\/companies\/([^/]+)\//i.exec(u.pathname);
      if (m) return `${u.origin}/companies/${m[1]}`;
    }
    if (/^(careers|jobs)\./i.test(host)) return u.origin;
    return null;
  } catch {
    return null;
  }
}

export function deriveCompanyWebsiteUrl(rawUrl: string | null | undefined): string | null {
  const domain = extractEmployerDomainFromUrl(rawUrl);
  const clean = sanitizeHttpUrl(rawUrl);
  if (!domain || !clean) return null;
  const host = new URL(clean).hostname.toLowerCase();
  if (host !== domain && !host.endsWith('.' + domain)) return null;
  if (/^[\d.]+$/.test(host) || /(^|\.)(facebook\.com|instagram\.com|twitter\.com|x\.com)$/.test(host)) return null;
  return `https://${domain}`;
}

export function normalizeJobApplicationUrls(input: {
  applyUrl?: string | null;
  jobDetailsUrl?: string | null;
  companyWebsiteUrl?: string | null;
  companyCareersUrl?: string | null;
  sourceId?: string | null;
}): NormalizedApplicationUrls {
  const rawApply = sanitizeHttpUrl(input.applyUrl);
  const rawDetails = sanitizeHttpUrl(input.jobDetailsUrl);
  const primary = rawApply || rawDetails || '';
  const upgraded = primary ? upgradeToDirectApplyEndpoint(primary) : { applyUrl: '', jobDetailsUrl: '' };

  const applyClass = classifyJobUrl(upgraded.applyUrl, input.sourceId);
  const detailsClass = classifyJobUrl(rawDetails || upgraded.jobDetailsUrl, input.sourceId);

  const companyCareersUrl =
    sanitizeHttpUrl(input.companyCareersUrl) ||
    deriveCompanyCareersUrl(upgraded.applyUrl) ||
    deriveCompanyCareersUrl(rawDetails);

  const companyWebsiteUrl =
    (deriveCompanyWebsiteUrl(input.companyWebsiteUrl) && sanitizeHttpUrl(input.companyWebsiteUrl)) ||
    deriveCompanyWebsiteUrl(upgraded.applyUrl) ||
    deriveCompanyWebsiteUrl(companyCareersUrl) ||
    deriveCompanyWebsiteUrl(rawDetails);

  const jobDetailsUrl =
    detailsClass === 'direct' || detailsClass === 'listing'
      ? rawDetails || upgraded.jobDetailsUrl
      : null;

  if (applyClass === 'direct') {
    return {
      companyWebsiteUrl,
      companyCareersUrl,
      jobDetailsUrl,
      applyUrl: upgraded.applyUrl,
      applyUrlKind: 'direct',
      applyLabel: 'Apply Now',
    };
  }
  if (applyClass === 'listing') {
    return {
      companyWebsiteUrl,
      companyCareersUrl,
      jobDetailsUrl: jobDetailsUrl || upgraded.applyUrl,
      applyUrl: upgraded.applyUrl,
      applyUrlKind: 'listing',
      applyLabel: 'Unavailable',
    };
  }
  if (jobDetailsUrl) {
    return {
      companyWebsiteUrl,
      companyCareersUrl,
      jobDetailsUrl,
      applyUrl: jobDetailsUrl,
      applyUrlKind: detailsClass === 'direct' ? 'direct' : 'listing',
      applyLabel: detailsClass === 'direct' ? 'Apply Now' : 'Unavailable',
    };
  }
  return {
    companyWebsiteUrl,
    companyCareersUrl,
    jobDetailsUrl: null,
    applyUrl: primary,
    applyUrlKind: 'unavailable',
    applyLabel: 'Unavailable',
  };
}

// â”€â”€ Cached, rate-limited permitted redirect resolution â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const redirectCache = new Map<string, { finalUrl: string; status: number; ok: boolean; expiresAt: number }>();
const REDIRECT_CACHE_TTL_MS = 15 * 60_000;
const REDIRECT_CACHE_MAX = 2_000;

export async function resolvePermittedRedirect(
  rawUrl: string,
  options?: { timeoutMs?: number; maxHops?: number },
): Promise<{ finalUrl: string; status: number; ok: boolean }> {
  const start = sanitizeHttpUrl(rawUrl);
  if (!start) return { finalUrl: rawUrl, status: 0, ok: false };

  const cached = redirectCache.get(start);
  if (cached && cached.expiresAt > Date.now()) {
    return { finalUrl: cached.finalUrl, status: cached.status, ok: cached.ok };
  }

  const timeoutMs = options?.timeoutMs ?? 6_000;
  const maxHops = options?.maxHops ?? 4;
  let current = start;
  let lastStatus = 0;
  let ok = false;

  for (let hop = 0; hop <= maxHops; hop++) {
    try {
      const res = await fetch(current, {
        method: hop === 0 ? 'HEAD' : 'GET',
        redirect: 'manual',
        headers: { 'User-Agent': 'MatchVerse-Bot/0.1 (+https://matchverse-ai-android.onrender.com)' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      lastStatus = res.status;
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) break;
        const next = sanitizeHttpUrl(new URL(loc, current).href);
        if (!next) {
          ok = false;
          break;
        }
        current = next;
        continue;
      }
      if (res.status === 405 && hop === 0) {
        const getRes = await fetch(current, {
          method: 'GET',
          redirect: 'manual',
          headers: { 'User-Agent': 'MatchVerse-Bot/0.1 (+https://matchverse-ai-android.onrender.com)' },
          signal: AbortSignal.timeout(timeoutMs),
        });
        lastStatus = getRes.status;
      }
      ok = lastStatus >= 200 && lastStatus < 400;
      break;
    } catch {
      ok = false;
      break;
    }
  }

  if (redirectCache.size >= REDIRECT_CACHE_MAX) {
    const oldest = redirectCache.keys().next().value;
    if (oldest) redirectCache.delete(oldest);
  }
  redirectCache.set(start, { finalUrl: current, status: lastStatus, ok, expiresAt: Date.now() + REDIRECT_CACHE_TTL_MS });
  return { finalUrl: current, status: lastStatus, ok };
}

function decodeSerializedJsonField(value: string): string {
  return value
    .replace(/\\u([0-9a-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
    .replace(/\\\//g, '/')
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\')
    .trim();
}

const NON_APPLICATION_PATH_RE =
  /\/(privacy|policy|benefits|notice|notices|terms|cookie|cookies|accessibility|eeo|diversity|inclusion|culture|blog|about|faq|life-at|applicant-privacy|candidate-privacy|candidate-notices|equal-opportunity)/i;

/**
 * Extracts a direct employer or ATS application URL from raw HTML or serialized
 * Next.js/React JSON payloads (applicationLink, applyUrl, externalApplyUrl,
 * directApplyUrl, externalUrl). Rejects aggregator hosts and policy/non-vacancy URLs.
 */
export function extractDirectApplyUrlFromHtml(html: string | null | undefined): string | null {
  if (!html || typeof html !== 'string') return null;
  const fieldRe =
    /\\*"(?:applicationLink|applyUrl|externalApplyUrl|directApplyUrl|externalUrl)\\*"\s*:\s*\\*"((?:\\.|[^"\\])*?)(?:\\*"|")/gi;
  let match: RegExpExecArray | null;
  while ((match = fieldRe.exec(html)) !== null) {
    const raw = decodeSerializedJsonField(match[1] ?? '');
    const clean = sanitizeHttpUrl(raw);
    if (!clean) continue;
    try {
      const u = new URL(clean);
      if (isAggregatorListingHost(u.hostname)) continue;
      if (NON_APPLICATION_PATH_RE.test(u.pathname)) continue;
      const cls = classifyJobUrl(clean);
      if (cls === 'direct') return upgradeToDirectApplyEndpoint(clean).applyUrl;
    } catch {
      continue;
    }
  }
  return null;
}
