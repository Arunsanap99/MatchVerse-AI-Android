import { createHash } from 'node:crypto';
import { getFirestoreDoc, isFirestoreConfigured, setFirestoreDoc } from '../../../lib/firestore.js';
import { sharedDiscoveryQueue } from '../discoveryQueue.js';
import {
  discoverExactJobUrl,
  extractExperienceRange,
  extractSeniorityBucket,
  getConfiguredSearchProviders,
} from '../exactJobSearch.js';
import type { RawJobCandidate } from '../types.js';

export const INDEPENDENT_LEAD_SOURCE_IDS = [
  'talentd',
  'freshershunt',
  'freshersvoice',
  'weekday',
] as const;

export type IndependentLeadSourceId = (typeof INDEPENDENT_LEAD_SOURCE_IDS)[number];

const SOURCE_QUERIES: Record<IndependentLeadSourceId, string[]> = {
  talentd: [
    'site:talentd.in (software engineer OR full stack OR MERN OR java OR python) fresher OR intern India 2026',
    'site:talentd.in (AI OR data science OR devops OR cloud OR cybersecurity OR QA OR android) hiring India 2026',
    'site:talentd.in (UI UX OR IT support OR off campus drive) India 2026',
  ],
  freshershunt: [
    'site:freshershunt.in (software engineer OR developer OR full stack OR java OR python) off campus India 2026',
    'site:freshershunt.in (internship OR fresher OR graduate trainee) (AI OR data OR cloud OR QA OR android) India 2026',
    'site:freshershunt.in "apply now" (MERN OR devops OR cybersecurity OR UI UX OR IT support) India 2026',
    'site:freshershunt.in (careers OR workday OR greenhouse OR lever OR smartrecruiters) software hiring India',
  ],
  freshersvoice: [
    'site:freshersvoice.com (software engineer OR full stack OR java OR python) off campus India 2026',
    'site:freshersvoice.com (intern OR fresher OR graduate) (AI OR data OR cloud OR QA OR devops OR android) India 2026',
  ],
  weekday: [
    'site:jobs.weekday.works (software engineer OR full stack OR MERN OR backend OR frontend) India',
    'site:jobs.weekday.works (AI OR ML OR data science OR devops OR cloud OR cybersecurity OR android) India',
    'site:jobs.weekday.works (QA OR SDET OR UI UX OR python OR java) startup India',
  ],
};

const INTERNAL_ONLY_URL_RE = /\/(?:[a-z0-9_-]*internal[a-z0-9_-]*)\/job\/|\/internal[-_]careers?\//i;

const BLOCKED_AGGREGATOR_COMPANY_RE =
  /^(?:jobgether|weekday|talentd|freshershunt|freshersvoice|freshersworld|freshersnow|naukri|indeed|glassdoor|linkedin|foundit|internshala|unstop|wellfound|cutshort|instahyre|hirist|shine|timesjobs|apna|workindia|devsunite|hiredoor|off[\s-]?campus(?:\s+jobs?)?|companies|latest|top\s*\d*|best|all|today|free|how\s+to(?:\s+\w+)*|guide|tips|checklist|list)$/i;

const KNOWN_INDIA_CITIES = [
  'Navi Mumbai',
  'New Delhi',
  'Delhi NCR',
  'Bengaluru',
  'Bangalore',
  'Hyderabad',
  'Mumbai',
  'Pune',
  'Chennai',
  'Kolkata',
  'Noida',
  'Greater Noida',
  'Gurugram',
  'Gurgaon',
  'Delhi',
  'Ahmedabad',
  'Jaipur',
  'Kochi',
  'Trivandrum',
  'Thiruvananthapuram',
  'Indore',
  'Chandigarh',
  'Coimbatore',
  'Nagpur',
  'Surat',
  'Vadodara',
  'Bhubaneswar',
  'Lucknow',
  'Mohali',
  'Mysuru',
  'Visakhapatnam',
];

const TRAILING_COMPANY_GEO_RE = new RegExp(
  `\\s+(?:in\\s+)?(?:India|${KNOWN_INDIA_CITIES.map((c) => c.replace(/\s+/g, '\\s+')).join('|')})$`,
  'i',
);

const KNOWN_INDIA_CITY_RE = new RegExp(
  `\\b(${KNOWN_INDIA_CITIES.map((c) => c.replace(/\s+/g, '\\s+')).join('|')})\\b`,
  'i',
);

const LEAD_AGGREGATOR_HOSTS_RE =
  /(?:^|\.)(talentd\.in|freshershunt\.in|freshersvoice\.com|weekday\.works|jobgether\.com)$/i;

export function isInternalOnlyApplyUrl(rawUrl: string): boolean {
  return INTERNAL_ONLY_URL_RE.test(rawUrl);
}

export function isLeadAggregatorUrl(rawUrl: string): boolean {
  try {
    return LEAD_AGGREGATOR_HOSTS_RE.test(new URL(rawUrl).hostname.toLowerCase());
  } catch {
    return true;
  }
}

export function extractLeadCity(text: string): string | null {
  const m = KNOWN_INDIA_CITY_RE.exec(String(text || ''));
  if (!m) return null;
  const matched = KNOWN_INDIA_CITIES.find((c) => c.toLowerCase() === m[1].toLowerCase()) ?? m[1];
  return `${matched}, India`;
}

export interface ParsedIndependentLead {
  companyName: string;
  jobTitle: string;
  location: string | null;
  minYears?: number | null;
  maxYears?: number | null;
  experienceLevel?: string | null;
}

export function parseIndependentLeadTitle(title: string): ParsedIndependentLead | null {
  const clean = String(title || '')
    .replace(/\s*[|\-–—]\s*(Talentd|Freshershunt|FreshersVoice|Weekday).*$/i, '')
    .replace(/\s+—\s*Apply\s+Now.*$/i, '')
    .trim();
  if (!clean) return null;

  // Reject listicle/editorial pages such as "Companies Hiring Freshers..." or "Latest Off Campus Drives..."
  if (/^(?:latest|top\s+\d+|best|how\s+to|companies\s+hiring|off[\s-]?campus\s+drives?\b|freshers?\s+jobs?\b|202\d\s+batch\s+jobs?\b|software\s+engineer(?:ing)?\s+intern\s+jobs?\s*\|)/i.test(clean)) {
    return null;
  }

  let company = '';
  let role = '';
  const m1 = clean.match(
    /^([A-Za-z0-9&.\s'-]{2,45}?)\s+(?:is\s+)?(?:hiring|recruitment|off[\s-]?campus(?:\s+drives?)?(?:\s+20\d{2})?|(?:summer\s+|winter\s+)?internships?(?:\s+20\d{2})?)\b\s*[:|–—-]?\s*(.+?)(?:\s+in\s+.+|\s*\|.*|$)/i,
  );
  if (m1) {
    company = m1[1].trim();
    role = m1[2];
  } else {
    const m2 = clean.match(/^(.+?)\s+at\s+([A-Za-z0-9&.\s'-]{2,45}?)(?:\s+[|—–-]\s+.*|\s*\|\s*.*|\s*\(|$)/i);
    if (m2) {
      role = m2[1];
      company = m2[2].trim();
    }
  }
  if (!company || !role) return null;

  // Strip trailing geo qualifier from company name (e.g. "Siemens Noida" -> "Siemens", "Accenture in India" -> "Accenture")
  const cityHint = extractLeadCity(title);
  company = company.replace(TRAILING_COMPANY_GEO_RE, '').replace(/\s+/g, ' ').trim();
  if (!company || company.length < 2 || BLOCKED_AGGREGATOR_COMPANY_RE.test(company)) return null;
  if (/\b(?:jobs?|drives?|openings?|checklist|guide|hiring|recruitment|freshers?)\b/i.test(company)) return null;

  // Extract experience/seniority BEFORE stripping YOE hints from the role title
  const rawExpRange = extractExperienceRange(role);
  const rawSeniority = extractSeniorityBucket(`${clean} ${role}`);

  const escapedCompany = company.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const cleanedRole = role
    .replace(/^(?:for|to|of)\s+/i, '')
    .replace(new RegExp(`\\s+job\\s+at\\s+${escapedCompany}.*$`, 'i'), '')
    .replace(/\(\s*\d+\s*[-–]\s*\d+\s*(?:yrs?|years?|yoe)\s*\)/gi, '')
    .replace(/\(\s*(?:Bangalore|Bengaluru|Hyderabad|Mumbai|Pune|Noida|Gurgaon|Gurugram|Chennai|Kolkata|India|Trivandrum|Navi Mumbai|Remote|6\s*Months?|202\d\s*Batch)\s*\)/gi, '')
    .replace(/,\s*(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[–\s-]+\w*\s*20\d{2}/gi, '')
    .replace(/\b(202[4-7]|for freshers?|drive|drives|apply online|apply now|notification|jobs?)\b/gi, '')
    .replace(/\s*[:|–—-]+\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleanedRole.length < 3 || /^s\b/i.test(cleanedRole)) return null;
  if (/\b(?:career opportunities|updated daily|updated weekly|batch checklist)\b/i.test(cleanedRole)) return null;
  return {
    companyName: company,
    jobTitle: cleanedRole,
    location: cityHint,
    ...(rawExpRange ? { minYears: rawExpRange.minYears, maxYears: rawExpRange.maxYears } : {}),
    ...(rawSeniority === 'intern' || rawSeniority === 'entry' || rawSeniority === 'senior'
      ? { experienceLevel: rawSeniority }
      : {}),
  };
}

async function queryAuthorizedIndex(
  provider: 'tavily' | 'exa',
  query: string,
  maxResults = 8,
): Promise<Array<{ url: string; title: string; snippet?: string; publishedDate?: string }>> {
  if (provider === 'tavily') {
    const key = process.env.TAVILY_API_KEY?.trim();
    if (!key) return [];
    const r = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        api_key: key,
        query,
        search_depth: 'basic',
        max_results: maxResults,
        include_answer: false,
        include_raw_content: false,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error(`Tavily HTTP ${r.status}`);
    const data = (await r.json()) as {
      results?: Array<{ url?: string; title?: string; content?: string; published_date?: string }>;
    };
    return (data.results ?? [])
      .filter((x) => x.url && x.title)
      .map((x) => ({ url: x.url!, title: x.title!, snippet: x.content, publishedDate: x.published_date }));
  }
  const key = process.env.EXA_API_KEY?.trim();
  if (!key) return [];
  const r = await fetch('https://api.exa.ai/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'x-api-key': key },
    body: JSON.stringify({ query, type: 'lite', numResults: maxResults, contents: { highlights: { numSentences: 2 } } }),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`Exa HTTP ${r.status}`);
  const data = (await r.json()) as {
    results?: Array<{ url?: string; title?: string; highlights?: string[]; text?: string; publishedDate?: string }>;
  };
  return (data.results ?? []).filter((x) => x.url && x.title).map((x) => ({
    url: x.url!,
    title: x.title!,
    snippet: Array.isArray(x.highlights) && x.highlights.length ? x.highlights.join(' ') : x.text,
    publishedDate: x.publishedDate,
  }));
}

export type UrlLivenessClass = 'active' | 'dead' | 'temporarily_unverified';

/**
 * Classifies HTTP liveness without mislabeling bot/rate-limited responses as active or expired.
 * - HTTP 404 / 410 => 'dead'
 * - HTTP 403 / 429 / 5xx / timeout / network error => 'temporarily_unverified'
 * - HTTP 2xx / 3xx => 'active'
 */
export async function classifyUrlLiveness(url: string): Promise<UrlLivenessClass> {
  try {
    const r = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; MatchVerseVerifier/1.0)',
        Accept: 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(6000),
    });
    if (r.status === 404 || r.status === 410) return 'dead';
    if (r.status === 403 || r.status === 429 || r.status >= 500) return 'temporarily_unverified';
    return r.ok ? 'active' : 'temporarily_unverified';
  } catch {
    return 'temporarily_unverified';
  }
}

export async function isDefinitivelyDeadUrl(url: string): Promise<boolean> {
  return (await classifyUrlLiveness(url)) === 'dead';
}

export interface IndependentLeadScanStats {
  sourceId: IndependentLeadSourceId;
  providerUsed: 'tavily' | 'exa' | null;
  query: string;
  indexHits: number;
  parsedLeads: number;
  skippedTitles: number;
  resolvedExact: number;
  officialOrAtsCount: number;
  linkedinExactCount: number;
  unresolvedCount: number;
  internalRejected: number;
  aggregatorRejected: number;
  deadUrlRejected: number;
  temporarilyUnverifiedCount: number;
  duplicatesSkipped: number;
  providerErrors: string[];
  jobs: RawJobCandidate[];
}

export async function scanIndependentLeadSourceWithStats(
  sourceId: IndependentLeadSourceId,
  options?: {
    verifyLiveness?: (url: string) => Promise<boolean>;
    classifyLiveness?: (url: string) => Promise<UrlLivenessClass>;
  },
): Promise<IndependentLeadScanStats> {
  const providers = getConfiguredSearchProviders().filter((p): p is 'tavily' | 'exa' => p === 'tavily' || p === 'exa');
  const queries = SOURCE_QUERIES[sourceId];
  const cpDoc = isFirestoreConfigured()
    ? await getFirestoreDoc<{ cursor?: number }>('sync_checkpoints', `lead_${sourceId}`).catch(() => null)
    : null;
  const cursor = typeof cpDoc?.data?.cursor === 'number' && cpDoc.data.cursor >= 0 ? cpDoc.data.cursor % queries.length : 0;
  const query = queries[cursor];

  const stats: IndependentLeadScanStats = {
    sourceId,
    providerUsed: null,
    query,
    indexHits: 0,
    parsedLeads: 0,
    skippedTitles: 0,
    resolvedExact: 0,
    officialOrAtsCount: 0,
    linkedinExactCount: 0,
    unresolvedCount: 0,
    internalRejected: 0,
    aggregatorRejected: 0,
    deadUrlRejected: 0,
    temporarilyUnverifiedCount: 0,
    duplicatesSkipped: 0,
    providerErrors: [],
    jobs: [],
  };
  if (!providers.length) {
    stats.providerErrors.push('No Tavily/Exa search API key configured');
    return stats;
  }

  let hits: Array<{ url: string; title: string; snippet?: string; publishedDate?: string }> = [];
  const candidateQueries = queries.length > 1
    ? [query, queries[(cursor + 1) % queries.length]]
    : [query];
  for (const qAttempt of candidateQueries) {
    for (const p of providers) {
      const host = p === 'tavily' ? 'api.tavily.com' : 'api.exa.ai';
      if (sharedDiscoveryQueue.isDomainCoolingDown(host)) continue;
      try {
        const res = await queryAuthorizedIndex(p, qAttempt, 10);
        stats.providerUsed = p;
        if (res.length > 0) {
          hits = res;
          stats.query = qAttempt;
          break;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        stats.providerErrors.push(`${p}: ${msg}`);
        if (/HTTP\s+(402|429|432)\b/i.test(msg)) {
          sharedDiscoveryQueue.setDomainCooldown(host, /432|402/.test(msg) ? 6 * 60 * 60 * 1000 : 5 * 60 * 1000);
        }
      }
    }
    const parsedAny = hits.some((row) => parseIndependentLeadTitle(row.title) !== null);
    if (parsedAny) break;
  }
  stats.indexHits = hits.length;

  const jobs: RawJobCandidate[] = [];
  const seenUrls = new Set<string>();
  const seenLeads = new Set<string>();
  for (const row of hits) {
    const lead = parseIndependentLeadTitle(row.title);
    if (!lead) {
      stats.skippedTitles++;
      continue;
    }
    const leadKey = `${lead.companyName.toLowerCase()}::${lead.jobTitle.toLowerCase()}`;
    if (seenLeads.has(leadKey)) {
      stats.duplicatesSkipped++;
      continue;
    }
    seenLeads.add(leadKey);
    stats.parsedLeads++;

    const location = lead.location ?? extractLeadCity(row.snippet ?? '') ?? 'India';
    const resolved = await discoverExactJobUrl({
      companyName: lead.companyName,
      title: lead.jobTitle,
      location,
      sourceId,
      minYears: lead.minYears ?? null,
      maxYears: lead.maxYears ?? null,
      experienceLevel: lead.experienceLevel ?? null,
    }).catch(() => null);

    if (resolved?.url && isInternalOnlyApplyUrl(resolved.url)) {
      stats.internalRejected++;
      continue;
    }
    if (resolved?.url && isLeadAggregatorUrl(resolved.url)) {
      stats.aggregatorRejected++;
      continue;
    }

    if (!resolved || resolved.status !== 'matched' || !resolved.url) {
      stats.unresolvedCount++;
      if (isFirestoreConfigured()) {
        const key = `${sourceId}:${createHash('sha256').update(`${lead.companyName}|${lead.jobTitle}`.toLowerCase()).digest('hex').slice(0, 20)}`;
        await sharedDiscoveryQueue.enqueueDurable(key, 'application_url', {
          sourceId,
          companyName: lead.companyName,
          payload: {
            companyName: lead.companyName,
            title: lead.jobTitle,
            location,
            country: 'IN',
            descriptionText: row.snippet || `${lead.jobTitle} at ${lead.companyName} (${location})`,
          },
        }).catch(() => {});
      }
      continue;
    }

    if (seenUrls.has(resolved.url)) {
      stats.duplicatesSkipped++;
      continue;
    }
    const liveness: UrlLivenessClass = options?.classifyLiveness
      ? await options.classifyLiveness(resolved.url)
      : options?.verifyLiveness
        ? (await options.verifyLiveness(resolved.url))
          ? 'dead'
          : 'active'
        : await classifyUrlLiveness(resolved.url);
    if (liveness === 'dead') {
      stats.deadUrlRejected++;
      continue;
    }
    if (liveness === 'temporarily_unverified') {
      stats.temporarilyUnverifiedCount++;
    }
    seenUrls.add(resolved.url);
    stats.resolvedExact++;
    if (resolved.destinationType === 'linkedin_exact_job') stats.linkedinExactCount++;
    else stats.officialOrAtsCount++;

    const extId = resolved.linkedinJobId
      ? `li-${resolved.linkedinJobId}`
      : `${sourceId}-${createHash('sha256').update(resolved.url).digest('hex').slice(0, 20)}`;

    const isIntern = /\bintern(?:ship)?\b/i.test(lead.jobTitle);
    const isEntry = /\b(?:fresher|intern|graduate|trainee|apprentice|entry[\s-]?level)\b/i.test(lead.jobTitle);
    const parsedPublishedAt =
      row.publishedDate && !Number.isNaN(Date.parse(row.publishedDate))
        ? new Date(row.publishedDate).toISOString()
        : undefined;

    jobs.push({
      sourceId,
      externalId: extId,
      companyName: lead.companyName,
      title: lead.jobTitle,
      location,
      country: 'IN',
      remote: /\bremote\b/i.test(`${lead.jobTitle} ${row.snippet ?? ''}`),
      ...(isIntern ? { employmentType: 'internship' } : {}),
      ...(isEntry ? { experienceLevel: 'entry' } : {}),
      ...(parsedPublishedAt ? { postedAt: parsedPublishedAt } : {}),
      descriptionText: row.snippet || `${lead.jobTitle} at ${lead.companyName} in ${location}`,
      applyUrl: resolved.url,
      jobDetailsUrl: resolved.url,
    });
  }

  stats.jobs = jobs;

  if (isFirestoreConfigured()) {
    await setFirestoreDoc('sync_checkpoints', `lead_${sourceId}`, {
      sourceId,
      cursor: (cursor + 1) % queries.length,
      providerUsed: stats.providerUsed,
      indexHits: stats.indexHits,
      parsedLeads: stats.parsedLeads,
      verifiedJobs: jobs.length,
      lastRunAt: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }).catch(() => {});
  }

  return stats;
}

export async function fetchIndependentLeadSource(sourceId: IndependentLeadSourceId): Promise<RawJobCandidate[]> {
  const res = await scanIndependentLeadSourceWithStats(sourceId);
  return res.jobs;
}
