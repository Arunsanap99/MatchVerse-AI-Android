import { DAY_MS, MAX_JOB_AGE_DAYS } from './jobFreshness.js';
import { isIndiaEligibleLocation } from './catalogProvider.js';
import { isTechJob } from '../ingestion/discoveryPriority.js';

export type EligibilityRejectReason =
  | 'eligible'
  | 'invalid_title'
  | 'missing_company'
  | 'inactive_status'
  | 'missing_first_added_timestamp'
  | 'expired_deadline'
  | 'expired_30d_first_added'
  | 'expired_30d_original_posted'
  | 'unavailable_application'
  | 'missing_application_method'
  | 'phone_only_rejected'
  | 'generic_email_rejected'
  | 'aggregator_redirect'
  | 'bare_homepage_or_careers_url'
  | 'linkedin_non_vacancy'
  | 'invalid_url';

export type ApplicationMethodKind =
  | 'official_url'
  | 'ats_url'
  | 'linkedin_vacancy'
  | 'verified_email'
  | 'none';

export interface JobEligibilityResult {
  eligible: boolean;
  reason: EligibilityRejectReason;
  applicationPriority: 1 | 2 | 4 | 5 | 99;
  applicationMethod: ApplicationMethodKind;
  firstAddedAt: string | null;
  originalPostedAt: string | null;
  expiresAt: string | null;
}

export interface SharedJobFilterInput {
  q?: string;
  location?: string;
  company?: string;
  source?: string;
  companyId?: string;
  workMode?: string;
  experience?: string;
  employmentType?: string;
  category?: string;
  skill?: string;
  market?: string;
  remote?: boolean;
  postedWithinDays?: number;
}

const KNOWN_ATS_HOST_RE =
  /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|myworkdayjobs\.com|rippling\.com|oraclecloud\.com|successfactors\.(?:com|eu)|keka\.com|darwinbox\.(?:in|com)|zohorecruit\.(?:in|com)|turbohire\.co|gupy\.io|bamboohr\.com|breezy\.hr|recruitee\.com|applytojob\.com|pinpointhq\.com|personio\.(?:de|com)|teamtailor\.com|homerun\.co|softgarden\.de|jobscore\.com|join\.com|careers-page\.com|icims\.com)$/i;

const AGGREGATOR_HOST_RE =
  /(^|\.)(devsunite\.com|hiredoor\.in|jobgether\.com|arbeitnow\.|himalayas\.app|jobicy\.com|remotive\.com|remoteok\.com|weworkremotely\.com|workingnomads\.com|jobspresso\.co|nodesk\.co|cryptojobslist\.com|indeed\.com|naukri\.com|internshala\.com|unstop\.com|wellfound\.com|glassdoor\.com|glassdoor\.co\.in|foundit\.in|cutshort\.io)$/i;

const EXACT_LINKEDIN_JOB_RE = /^\/jobs\/view\/(?:[a-z0-9-]+-)?(\d{7,15})\/?$/i;

const BARE_CAREER_PATH_RE =
  /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/?)?(?:careers?|jobs?|openings?|opportunities|positions|join-us|work-with-us|home|index)?\/?$/i;

const VACANCY_QUERY_PARAM_RE = /^(?:id|jobid|job_id|gh_jid|ashby_jid|req|reqid|requisition|pid|jk|jid|opening|posting)$/i;

const JUNK_TITLE_RE =
  /^(page[_\s-]?title|job[_\s-]?title|untitled|null|undefined|n\/a|none|test|loading\.{0,3}|error|404|not found|job description|careers?|apply now|home|index)$/i;

const JUNK_COMPANY_RE = /^(company|employer|unknown|null|undefined|n\/a|none|test|careers?|hiring)$/i;

const GENERIC_EMAIL_LOCAL_RE =
  /^(?:support|help|helpdesk|billing|sales|info|contact|noreply|no-reply|donotreply|do-not-reply|privacy|legal|admin|webmaster|marketing|security|abuse|press|media|hello|office|team|enquiries|inquiries|customerservice)$/i;

function parseMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function isValidTitle(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const clean = raw.trim();
  if (clean.length < 2 || clean.length > 180) return false;
  if (JUNK_TITLE_RE.test(clean)) return false;
  return /[a-zA-Z]/.test(clean);
}

export function isValidCompanyName(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const clean = raw.trim();
  if (clean.length < 2 || clean.length > 140) return false;
  if (JUNK_COMPANY_RE.test(clean)) return false;
  return /[a-zA-Z0-9]/.test(clean);
}

export function isGenericOrBlockedEmail(emailRaw: string): boolean {
  const email = emailRaw.trim().toLowerCase();
  const m = /^([a-z0-9._+-]+)@([a-z0-9.-]+\.[a-z]{2,})$/.exec(email);
  if (!m) return true;
  const [, local, domain] = m;
  if (AGGREGATOR_HOST_RE.test(domain)) return true;
  if (domain === 'example.com' || domain === 'localhost' || domain.endsWith('.local')) return true;
  if (GENERIC_EMAIL_LOCAL_RE.test(local)) return true;
  return false;
}

export function isBareHomepageOrCareersUrl(url: URL): boolean {
  if (!BARE_CAREER_PATH_RE.test(url.pathname)) return false;
  for (const [k, v] of url.searchParams.entries()) {
    if (VACANCY_QUERY_PARAM_RE.test(k) && v.trim().length >= 2) return false;
  }
  return true;
}

export function classifyApplicationMethod(item: Record<string, unknown>): {
  priority: 1 | 2 | 4 | 5 | 99;
  method: ApplicationMethodKind;
  reason: EligibilityRejectReason;
} {
  const kind = String(item.applyUrlKind ?? item.apply_url_kind ?? '').trim().toLowerCase();
  if (kind === 'unavailable') {
    return { priority: 99, method: 'none', reason: 'unavailable_application' };
  }

  const raw = String(item.applyUrl ?? item.apply_url ?? '').trim();
  if (!raw) {
    // Allow verified vacancy-specific recruitmentEmail if explicitly marked & non-generic
    const recEmail = String(item.recruitmentEmail ?? item.recruitment_email ?? '').trim();
    if (recEmail && item.emailApplyAllowed === true && !isGenericOrBlockedEmail(recEmail)) {
      return { priority: 5, method: 'verified_email', reason: 'eligible' };
    }
    return { priority: 99, method: 'none', reason: 'missing_application_method' };
  }

  // Phone-only application records are STRICTLY rejected.
  if (/^tel:/i.test(raw)) {
    return { priority: 99, method: 'none', reason: 'phone_only_rejected' };
  }

  if (/^mailto:/i.test(raw)) {
    const email = raw.slice('mailto:'.length).split('?')[0].trim();
    if (isGenericOrBlockedEmail(email)) {
      return { priority: 99, method: 'none', reason: 'generic_email_rejected' };
    }
    return { priority: 5, method: 'verified_email', reason: 'eligible' };
  }

  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { priority: 99, method: 'none', reason: 'invalid_url' };
  }

  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    return { priority: 99, method: 'none', reason: 'invalid_url' };
  }
  if (u.username || u.password || u.port) {
    return { priority: 99, method: 'none', reason: 'invalid_url' };
  }

  const host = u.hostname.toLowerCase();
  if (!host.includes('.') || host === 'localhost' || host === 'example.com' || host === 'www.example.com') {
    return { priority: 99, method: 'none', reason: 'invalid_url' };
  }

  // Exact LinkedIn /jobs/view/<id> vacancy only; reject search/login/feed walls.
  if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) {
    if (EXACT_LINKEDIN_JOB_RE.test(u.pathname)) {
      return { priority: 4, method: 'linkedin_vacancy', reason: 'eligible' };
    }
    return { priority: 99, method: 'none', reason: 'linkedin_non_vacancy' };
  }

  // Reject aggregator redirects including DevsUnite & HireDoor.
  if (AGGREGATOR_HOST_RE.test(host)) {
    return { priority: 99, method: 'none', reason: 'aggregator_redirect' };
  }

  // Reject bare company homepages & bare /careers listing pages without vacancy ID.
  if (isBareHomepageOrCareersUrl(u)) {
    return { priority: 99, method: 'none', reason: 'bare_homepage_or_careers_url' };
  }

  // Verified ATS vacancy URLs (Priority 2)
  if (KNOWN_ATS_HOST_RE.test(host)) {
    return { priority: 2, method: 'ats_url', reason: 'eligible' };
  }

  // Verified employer recruitment forms / direct employer vacancy URLs (Priority 1)
  return { priority: 1, method: 'official_url', reason: 'eligible' };
}

/**
 * Single centralized server-side job eligibility check shared across ALL public APIs,
 * cache readers, ranking, and publication gates.
 */
export function evaluateJobEligibility(
  item: Record<string, unknown>,
  nowMs = Date.now(),
  maxAgeDays = MAX_JOB_AGE_DAYS,
): JobEligibilityResult {
  const firstAddedAt =
    (typeof item.firstAddedAt === 'string' && item.firstAddedAt.trim()) ||
    (typeof item.firstDiscoveredAt === 'string' && item.firstDiscoveredAt.trim()) ||
    (typeof item.first_discovered_at === 'string' && item.first_discovered_at.trim()) ||
    null;

  const originalPostedAt =
    (typeof item.originalPostedAt === 'string' && item.originalPostedAt.trim()) ||
    (typeof item.postedAt === 'string' && item.postedAt.trim()) ||
    (typeof item.posted_at === 'string' && item.posted_at.trim()) ||
    null;

  const expiresAt =
    (typeof item.expiresAt === 'string' && item.expiresAt.trim()) ||
    (typeof item.expires_at === 'string' && item.expires_at.trim()) ||
    (typeof item.deadline === 'string' && item.deadline.trim()) ||
    null;

  const fail = (reason: EligibilityRejectReason): JobEligibilityResult => ({
    eligible: false,
    reason,
    applicationPriority: 99,
    applicationMethod: 'none',
    firstAddedAt,
    originalPostedAt,
    expiresAt,
  });

  // 1. Valid title & company
  if (!isValidTitle(item.title)) return fail('invalid_title');
  const companyName = item.companyName ?? item.company_name;
  if (!isValidCompanyName(companyName)) return fail('missing_company');

  // 2. Active vacancy status (when status is provided on record)
  if (typeof item.status === 'string' && item.status.trim()) {
    const status = item.status.trim().toLowerCase();
    if (status !== 'published' && status !== 'active') {
      return fail('inactive_status');
    }
  }

  // 3. Valid immutable first-added timestamp (fallback to postedAt only for legacy rows)
  const firstAddedMs = parseMs(firstAddedAt);
  const postedMs = parseMs(originalPostedAt);
  if (firstAddedMs === null && postedMs === null) {
    return fail('missing_first_added_timestamp');
  }

  // 4. Automatic expiry:
  //    - Earlier verified deadline / company closure always expires immediately.
  //    - Otherwise expire 30 days after immutable firstAddedAt (falling back to
  //      originalPostedAt only for legacy rows missing firstAddedAt).
  const expiresMs = parseMs(expiresAt);
  if (expiresMs !== null && expiresMs <= nowMs) {
    return fail('expired_deadline');
  }
  const cutoffMs = nowMs - maxAgeDays * DAY_MS;
  if (firstAddedMs !== null) {
    if (firstAddedMs < cutoffMs) {
      return fail('expired_30d_first_added');
    }
  } else if (postedMs !== null && postedMs < cutoffMs) {
    return fail('expired_30d_original_posted');
  }

  // 5. Verified application method (strict priority, rejects phone-only/generic/bare/aggregator)
  const app = classifyApplicationMethod(item);
  if (app.priority >= 99) {
    return fail(app.reason);
  }

  return {
    eligible: true,
    reason: 'eligible',
    applicationPriority: app.priority,
    applicationMethod: app.method,
    firstAddedAt,
    originalPostedAt,
    expiresAt,
  };
}

/**
 * Shared strict AND-combined filter evaluator. Unknown fields never falsely match strict filters.
 */
export function matchesSharedJobFilters(
  item: Record<string, unknown>,
  filter: SharedJobFilterInput,
  nowMs = Date.now(),
): boolean {
  const source = (filter.source ?? '').trim().toLowerCase();
  if (source && String(item.source ?? item.sourceId ?? item.source_id ?? '').trim().toLowerCase() !== source) {
    return false;
  }

  const companyId = (filter.companyId ?? '').trim();
  if (companyId && String(item.companyId ?? item.company_id ?? '').trim() !== companyId) {
    return false;
  }

  const company = (filter.company ?? '').trim().toLowerCase();
  if (company && !String(item.companyName ?? item.company_name ?? '').toLowerCase().includes(company)) {
    return false;
  }

  const location = (filter.location ?? '').trim().toLowerCase();
  if (location) {
    const loc = String(item.location ?? '').trim().toLowerCase();
    if (!loc || !loc.includes(location)) return false;
  }

  const market = (filter.market ?? '').trim().toLowerCase();
  if (market === 'india' && !isIndiaEligibleLocation(String(item.country ?? ''), String(item.location ?? ''))) {
    return false;
  }
  if (market === 'international' && isIndiaEligibleLocation(String(item.country ?? ''), String(item.location ?? ''))) {
    return false;
  }

  if (filter.remote !== undefined) {
    if (Boolean(item.remote) !== filter.remote) return false;
  }

  const workMode = (filter.workMode ?? '').trim().toLowerCase();
  if (workMode === 'remote' && item.remote !== true) return false;
  if (workMode === 'hybrid') {
    const text = `${String(item.workMode ?? '')} ${String(item.location ?? '')}`.toLowerCase();
    if (!/\bhybrid\b/.test(text)) return false;
  }
  if (workMode === 'onsite' || workMode === 'on-site') {
    if (item.remote === true) return false;
    const text = `${String(item.workMode ?? '')} ${String(item.location ?? '')}`.toLowerCase();
    if (/\bhybrid\b/.test(text)) return false;
    if (!String(item.location ?? '').trim()) return false;
  }

  const category = (filter.category ?? '').trim().toLowerCase();
  if (category === 'tech' && !isTechJob(item)) return false;
  if ((category === 'non-tech' || category === 'nontech') && isTechJob(item)) return false;

  const experience = (filter.experience ?? '').trim().toLowerCase();
  if (experience === 'fresher') {
    const text = `${String(item.title ?? '')} ${String(item.experienceLevel ?? item.experience_level ?? '')}`.toLowerCase();
    if (!/\b(fresher|graduate|entry|junior|trainee|0[-–]1|0[-–]2)\b/.test(text)) return false;
  } else if (experience === 'intern' || experience === 'internship') {
    const text = `${String(item.title ?? '')} ${String(item.employmentType ?? item.employment_type ?? '')}`.toLowerCase();
    if (!/\bintern(?:ship)?\b/.test(text)) return false;
  } else if (experience === 'experienced') {
    const text = `${String(item.title ?? '')} ${String(item.experienceLevel ?? item.experience_level ?? '')}`.toLowerCase();
    if (!/\b(senior|staff|lead|principal|manager|architect|mid|experienced|3\+|4\+|5\+)\b/.test(text)) return false;
  }

  const empType = (filter.employmentType ?? '').trim().toLowerCase();
  if (empType) {
    const actual = String(item.employmentType ?? item.employment_type ?? '').trim().toLowerCase();
    if (!actual || !actual.includes(empType)) return false;
  }

  const skill = (filter.skill ?? '').trim().toLowerCase();
  if (skill) {
    const skills = Array.isArray(item.skills) ? item.skills.map((s) => String(s).toLowerCase()) : [];
    if (!skills.some((s) => s.includes(skill))) return false;
  }

  if (typeof filter.postedWithinDays === 'number' && Number.isFinite(filter.postedWithinDays) && filter.postedWithinDays > 0) {
    const ts =
      parseMs(item.firstDiscoveredAt ?? item.first_discovered_at ?? item.firstAddedAt) ??
      parseMs(item.postedAt ?? item.posted_at);
    if (ts === null || ts < nowMs - filter.postedWithinDays * DAY_MS) return false;
  }

  const q = (filter.q ?? '').trim().toLowerCase();
  if (q) {
    const hay = `${String(item.title ?? '')} ${String(item.companyName ?? item.company_name ?? '')} ${String(item.location ?? '')} ${(Array.isArray(item.skills) ? item.skills.join(' ') : '')}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }

  return true;
}

/**
 * Stable newest-first comparator using immutable firstAddedAt DESC,
 * then unique job ID ASC so pagination never drifts or repeats items.
 */
export function compareByFirstAddedDesc(a: Record<string, unknown>, b: Record<string, unknown>): number {
  const ta =
    parseMs(a.firstAddedAt ?? a.firstDiscoveredAt ?? a.first_discovered_at) ??
    parseMs(a.postedAt ?? a.posted_at) ??
    0;
  const tb =
    parseMs(b.firstAddedAt ?? b.firstDiscoveredAt ?? b.first_discovered_at) ??
    parseMs(b.postedAt ?? b.posted_at) ??
    0;
  if (ta !== tb) return tb - ta;
  return String(a.id ?? '').localeCompare(String(b.id ?? ''));
}
