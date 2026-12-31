import { isAggregatorListingHost, sanitizeHttpUrl } from './directApply.js';
import { computeTitleSimilarity, normalizeCompanyName } from './leadResolver.js';
import { sharedDiscoveryQueue } from './discoveryQueue.js';
import { extractExactLinkedInJob, resolveUniversalDestination } from './universalResolver.js';
import { compareJobUrlCandidate, providers as aiProviders } from '../matching/providers.js';

export type AuthorizedSearchProvider = 'tavily' | 'exa' | 'brave' | 'google_cse' | 'serper';

export interface ExactJobSearchInput {
  companyName: string;
  title: string;
  location?: string | null;
  requisitionId?: string | null;
  sourceId?: string | null;
  companyDomain?: string | null;
  careersUrl?: string | null;
  minYears?: number | null;
  maxYears?: number | null;
  experienceLevel?: string | null;
}

export interface ExactJobSearchCandidate {
  url: string;
  title: string;
  snippet?: string;
}

export interface ExactJobSearchResult {
  status: 'matched' | 'not_found' | 'no_authorized_search_provider' | 'cached_miss' | 'error';
  provider: AuthorizedSearchProvider | null;
  destinationType: 'official_direct_apply' | 'official_ats_apply' | 'linkedin_exact_job' | null;
  url: string | null;
  linkedinJobId: string | null;
  query: string;
  confidence: number;
  cached: boolean;
  reason: string;
}

export function getConfiguredSearchProvider(): AuthorizedSearchProvider | null {
  if (process.env.TAVILY_API_KEY?.trim()) return 'tavily';
  if (process.env.EXA_API_KEY?.trim()) return 'exa';
  if (process.env.BRAVE_SEARCH_API_KEY?.trim()) return 'brave';
  if (process.env.GOOGLE_CSE_API_KEY?.trim() && process.env.GOOGLE_CSE_CX?.trim()) return 'google_cse';
  if (process.env.SERPER_API_KEY?.trim()) return 'serper';
  return null;
}

export function getConfiguredSearchProviders(): AuthorizedSearchProvider[] {
  const out: AuthorizedSearchProvider[] = [];
  if (process.env.EXA_API_KEY?.trim()) out.push('exa');
  if (process.env.TAVILY_API_KEY?.trim()) out.push('tavily');
  if (process.env.BRAVE_SEARCH_API_KEY?.trim()) out.push('brave');
  if (process.env.GOOGLE_CSE_API_KEY?.trim() && process.env.GOOGLE_CSE_CX?.trim()) out.push('google_cse');
  if (process.env.SERPER_API_KEY?.trim()) out.push('serper');
  return out;
}

export function buildExactJobSearchQuery(input: ExactJobSearchInput): string {
  const parts = [`"${input.companyName.trim()}"`, `"${input.title.trim()}"`];
  if (input.requisitionId?.trim()) parts.push(`"${input.requisitionId.trim()}"`);
  if (input.location?.trim()) parts.push(input.location.trim().split(',')[0].trim());
  return parts.join(' ');
}

type RoleCategory =
  | 'engineering'
  | 'product'
  | 'design'
  | 'data'
  | 'sales'
  | 'marketing'
  | 'hr'
  | 'finance'
  | 'operations'
  | 'security'
  | 'legal';

const ROLE_CATEGORY_PATTERNS: Array<[RoleCategory, RegExp]> = [
  ['product', /\b(product\s+(?:owner|manager|management|lead|director)|po\b|pm\b|scrum\s+master|agile\s+coach)\b/i],
  ['engineering', /\b(software\s+engineer|developer|programmer|sde\b|swe\b|backend|frontend|full[\s-]?stack|devops|sre\b|firmware|embedded|qa\s+engineer|test\s+engineer|architect)\b/i],
  ['design', /\b(ux\b|ui\b|product\s+designer|graphic\s+designer|visual\s+designer|interaction\s+designer)\b/i],
  ['data', /\b(data\s+(?:scientist|analyst|engineer)|machine\s+learning|ml\s+engineer|ai\s+engineer|analytics\s+engineer)\b/i],
  ['security', /\b(cyber\s*security|security\s+engineer|infosec|pentest|soc\s+analyst|appsec)\b/i],
  ['sales', /\b(sales|account\s+executive|sdr\b|bdr\b|business\s+development|revenue)\b/i],
  ['marketing', /\b(marketing|seo\b|growth\s+manager|content\s+writer|brand\s+manager|social\s+media)\b/i],
  ['hr', /\b(human\s+resources|hr\b|recruiter|talent\s+acquisition|people\s+partner|people\s+ops)\b/i],
  ['finance', /\b(accountant|finance|financial\s+analyst|audit|controller|treasury|tax\b)\b/i],
  ['operations', /\b(supply\s+chain|logistics|warehouse|operations\s+manager|procurement)\b/i],
  ['legal', /\b(counsel|attorney|lawyer|legal\b|paralegal|compliance\s+officer)\b/i],
];

export function classifyRoleCategories(text: string): Set<RoleCategory> {
  const normalized = text.replace(/[-_/]+/g, ' ');
  const out = new Set<RoleCategory>();
  for (const [cat, re] of ROLE_CATEGORY_PATTERNS) {
    if (re.test(normalized)) out.add(cat);
  }
  return out;
}

export function hasRoleCategoryConflict(targetTitle: string, candidateText: string): boolean {
  const targetCats = classifyRoleCategories(targetTitle);
  const candCats = classifyRoleCategories(candidateText);
  if (!targetCats.size || !candCats.size) return false;
  for (const c of targetCats) {
    if (candCats.has(c)) return false;
  }
  return true;
}

function extractUrlPathText(url: string): string {
  try {
    const u = new URL(url);
    return decodeURIComponent(u.pathname).replace(/[-_/]+/g, ' ');
  } catch {
    return '';
  }
}

const TITLE_NOISE_TOKENS = new Set([
  'job', 'jobs', 'details', 'detail', 'career', 'careers', 'apply', 'now', 'hiring',
  'india', 'remote', 'hybrid', 'onsite', 'full', 'time', 'part', 'contract',
  '2024', '2025', '2026', '2027', 'bank', 'corp', 'corporation', 'inc', 'ltd', 'pvt',
  'the', 'and', 'for', 'with', 'at', 'in', 'of', 'to', 'a', 'an', 'en', 'gb', 'us',
]);

function stemTitleToken(tok: string): string {
  const t = tok.toLowerCase().trim();
  if (t.length > 4 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
  return t;
}

function meaningfulTitleTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .map(stemTitleToken)
    .filter((t) => t.length >= 2 && !TITLE_NOISE_TOKENS.has(t));
}

function computeTargetTitleCoverage(targetTitle: string, candidateText: string): number {
  const targetTokens = Array.from(new Set(meaningfulTitleTokens(targetTitle)));
  if (targetTokens.length < 2) return 0;
  const candSet = new Set(meaningfulTitleTokens(candidateText));
  if (!candSet.size) return 0;
  let hits = 0;
  for (const t of targetTokens) {
    if (candSet.has(t)) hits++;
  }
  return hits / targetTokens.length;
}

const KNOWN_SEARCH_AGGREGATOR_RE =
  /(^|\.)(openingsfirst\.com|jobstore\.com|getjobme\.com|hirecept\.com|careerinsight\.co|warwicktracker\.com|tal\.club|glassdoor\.[a-z.]+|indeed\.[a-z.]+|naukri\.com|foundit\.in|internshala\.com|unstop\.com|wellfound\.com|shine\.com|timesjobs\.com|apna\.co|workindia\.in|cutshort\.io|instahyre\.com|hirist\.tech|jobrapido\.com|jooble\.org|adzuna\.[a-z.]+|careerjet\.[a-z.]+|ziprecruiter\.com|simplyhired\.com|talent\.com|grabjobs\.co|beBee\.com|freshersworld\.com|freshershunt\.in|freshersvoice\.com|talentd\.in|weekday\.works|jobgether\.com|offcampusjobs\d*\.com|prepinsta\.com|mycareersfuture\.gov\.sg)$/i;

export interface ExperienceRange {
  minYears: number;
  maxYears: number | null;
}

export function extractExperienceRange(text: string): ExperienceRange | null {
  const s = String(text || '');
  // Match ranges like "1-3 yrs", "5–7 YOE", "0 to 2 years", "(5-7) YOE"
  const rangeMatch = s.match(/\(?\s*(\d{1,2})\s*\)?\s*(?:-|–|—|to)\s*\(?\s*(\d{1,2})\s*\)?\s*(?:\+?\s*)?(?:yrs?|years?|yoe)\b/i);
  if (rangeMatch) {
    const min = Number(rangeMatch[1]);
    const max = Number(rangeMatch[2]);
    if (Number.isFinite(min) && Number.isFinite(max) && max >= min && max <= 30) {
      return { minYears: min, maxYears: max };
    }
  }
  const plusMatch = s.match(/\b(\d{1,2})\s*\+\s*(?:yrs?|years?|yoe)\b/i);
  if (plusMatch) {
    const min = Number(plusMatch[1]);
    if (Number.isFinite(min) && min <= 30) {
      return { minYears: min, maxYears: null };
    }
  }
  const singleMatch = s.match(/\b(\d{1,2})\s*(?:yrs?|years?|yoe)\b/i);
  if (singleMatch) {
    const v = Number(singleMatch[1]);
    if (Number.isFinite(v) && v <= 30) {
      return { minYears: v, maxYears: v };
    }
  }
  return null;
}

export type SeniorityBucket = 'intern' | 'entry' | 'senior' | 'executive';

export function extractSeniorityBucket(text: string): SeniorityBucket | null {
  const s = String(text || '');
  if (/\b(intern(?:ship)?|co[\s-]?op|summer\s+trainee|winter\s+trainee|apprentice)\b/i.test(s)) return 'intern';
  if (/\b(fresher|entry[\s-]?level|graduate\s+(?:engineer|trainee)|junior|jr\.?|associate)\b/i.test(s) && !/\bsenior|staff|principal|lead\b/i.test(s)) {
    return 'entry';
  }
  if (/\b(vp|vice\s+president|director|head\s+of|chief)\b/i.test(s)) return 'executive';
  if (/\b(senior|sr\.?|staff|principal|distinguished|architect|lead|engineering\s+manager)\b/i.test(s)) return 'senior';
  return null;
}

export function hasExperienceOrSeniorityConflict(input: ExactJobSearchInput, candidateText: string): boolean {
  const candRange = extractExperienceRange(candidateText);
  const targetMin =
    typeof input.minYears === 'number'
      ? input.minYears
      : extractExperienceRange(input.title)?.minYears ?? null;
  const targetMax =
    typeof input.maxYears === 'number'
      ? input.maxYears
      : extractExperienceRange(input.title)?.maxYears ?? null;

  // Reject non-overlapping explicit YOE ranges (e.g. target 1-3 yrs vs candidate 5-7 YOE)
  if (targetMin !== null && candRange) {
    const tMax = targetMax ?? targetMin + 2;
    const cMax = candRange.maxYears ?? candRange.minYears + 5;
    if (tMax < candRange.minYears || cMax < targetMin) return true;
  }

  const targetSeniority =
    (input.experienceLevel === 'intern' || input.experienceLevel === 'entry' || input.experienceLevel === 'senior'
      ? input.experienceLevel
      : null) ?? extractSeniorityBucket(input.title);
  const candSeniority = extractSeniorityBucket(candidateText);

  if (targetSeniority === 'intern' || targetSeniority === 'entry') {
    if (candSeniority === 'senior' || candSeniority === 'executive') return true;
    if (candRange && candRange.minYears >= 4) return true;
  }
  if (targetSeniority === 'senior' || targetSeniority === 'executive') {
    if (candSeniority === 'intern' || candSeniority === 'entry') return true;
    if (candRange && candRange.maxYears !== null && candRange.maxYears <= 1) return true;
  }
  return false;
}

const NON_INDIA_COUNTRY_RE =
  /\b(united\s+states|usa|u\.s\.a\.?|california|new\s+york|seattle|austin|boston|chicago|texas|london|united\s+kingdom|uk|toronto|canada|berlin|germany|munich|paris|france|sydney|australia|tokyo|japan|dublin|ireland|amsterdam|netherlands)\b/i;
const INDIA_LOC_RE =
  /\b(india|bengaluru|bangalore|mumbai|navi\s+mumbai|pune|hyderabad|delhi|new\s+delhi|ncr|noida|greater\s+noida|gurugram|gurgaon|chennai|kolkata|ahmedabad|jaipur|kochi|trivandrum|thiruvananthapuram|indore|chandigarh|coimbatore|nagpur|surat|vadodara|bhubaneswar|lucknow|mohali|mysuru|visakhapatnam)\b/i;

export function hasLocationConflict(targetLocation: string | null | undefined, candidateText: string): boolean {
  if (!targetLocation) return false;
  const targetIsIndia = INDIA_LOC_RE.test(targetLocation);
  if (!targetIsIndia) return false;
  const candHasIndia = INDIA_LOC_RE.test(candidateText);
  const candHasRemote = /\bremote\b/i.test(candidateText);
  const candHasForeign = NON_INDIA_COUNTRY_RE.test(candidateText);
  return candHasForeign && !candHasIndia && !candHasRemote;
}

function scoreSearchCandidate(input: ExactJobSearchInput, cand: ExactJobSearchCandidate): number {
  const targetComp = normalizeCompanyName(input.companyName);
  const hay = normalizeCompanyName(`${cand.title} ${cand.snippet ?? ''}`);
  const urlPathText = extractUrlPathText(cand.url);
  let candHost = '';
  try {
    candHost = new URL(cand.url).hostname.toLowerCase();
  } catch {
    return 0;
  }
  if (KNOWN_SEARCH_AGGREGATOR_RE.test(candHost)) return 0;

  const compactHost = candHost.replace(/[^a-z0-9]/g, '');
  const compactComp = targetComp.replace(/[^a-z0-9]/g, '');
  const isOfficialCompanyDomain = compactComp.length >= 3 && compactHost.includes(compactComp);
  const isKnownAtsOrLinkedIn = SHARED_ATS_HOST_RE.test(candHost);
  const companyHit = (targetComp.length >= 3 && hay.includes(targetComp)) || isOfficialCompanyDomain;

  const titleSim = computeTitleSimilarity(input.title, cand.title);
  const slugSim = urlPathText ? computeTitleSimilarity(input.title, urlPathText) : 0;
  const titleCov = computeTargetTitleCoverage(input.title, cand.title);
  const slugCov = urlPathText ? computeTargetTitleCoverage(input.title, urlPathText) : 0;
  const bestSim = Math.max(titleSim, slugSim);
  const bestCov = Math.max(titleCov, slugCov);

  // 1. Never upgrade solely on company identity or snippet keywords.
  if (!companyHit) return 0;

  // 2. Require strong job-title compatibility (either Jaccard >= 0.65 OR >= 85% stemmed target token coverage).
  if (bestSim < 0.65 && bestCov < 0.85) return 0;

  // 3. Reject conflicting role categories in either the candidate title or its URL path slug.
  if (hasRoleCategoryConflict(input.title, cand.title)) return 0;
  if (urlPathText && hasRoleCategoryConflict(input.title, urlPathText)) return 0;

  // 4. Reject experience, seniority, and location conflicts (e.g. 1-3 yrs vs 5-7 YOE, intern vs senior, India vs US).
  const candidateDetailText = `${cand.title} ${urlPathText} ${cand.snippet ?? ''}`;
  if (hasExperienceOrSeniorityConflict(input, candidateDetailText)) return 0;
  if (hasLocationConflict(input.location, `${cand.title} ${urlPathText}`)) return 0;

  // 5. Reject mismatched requisition IDs when the target provides one.
  const reqId = input.requisitionId?.trim();
  const reqBonus = reqId && (`${cand.url} ${cand.title} ${cand.snippet ?? ''}`).includes(reqId) ? 10 : 0;
  if (reqId) {
    const candReqMatches = `${cand.url} ${cand.title}`.match(/\b(?:R|REQ|JR|JB)[-_]?\d{4,10}\b/gi) ?? [];
    if (candReqMatches.length > 0 && !candReqMatches.some((m) => m.toUpperCase().includes(reqId.toUpperCase()))) {
      return 0;
    }
  }

  // 6. Require either an exact LinkedIn job, a known ATS host, or a company-owned domain (blocks unknown third-party job boards).
  if (!isOfficialCompanyDomain && !isKnownAtsOrLinkedIn) return 0;

  const officialDomainBonus = 15;
  const effectiveScore = Math.max(bestSim, bestCov * 0.9);
  return Math.min(100, 40 + Math.round(effectiveScore * 50) + reqBonus + officialDomainBonus);
}

export function selectVerifiedSearchDestination(
  input: ExactJobSearchInput,
  candidates: ExactJobSearchCandidate[],
  provider: AuthorizedSearchProvider,
  query: string,
): ExactJobSearchResult {
  let bestOfficial: { url: string; type: 'official_direct_apply' | 'official_ats_apply'; confidence: number } | null = null;
  let bestLinkedIn: { url: string; jobId: string; confidence: number } | null = null;

  for (const cand of candidates) {
    const clean = sanitizeHttpUrl(cand.url);
    if (!clean) continue;
    const score = scoreSearchCandidate(input, cand);
    if (score < 72) continue;

    // 1. Exact canonical LinkedIn job URL (never generic search/collections/feed)
    const li = extractExactLinkedInJob(clean);
    if (li) {
      if (!bestLinkedIn || score > bestLinkedIn.confidence) {
        bestLinkedIn = { url: li.canonicalUrl, jobId: li.jobId, confidence: score };
      }
      continue;
    }

    // 2. Official employer / ATS direct application URL (strictly reject aggregators and image/CDN assets)
    try {
      const parsed = new URL(clean);
      const host = parsed.hostname.toLowerCase();
      if (isAggregatorListingHost(host)) continue;
      if (/(^|\.)(media\.licdn\.com|static\.licdn\.com|cdn\.|images\.)/i.test(host)) continue;
      if (/\.(png|jpe?g|webp|gif|svg|ico)(\?|#|$)/i.test(parsed.pathname)) continue;
      const dest = resolveUniversalDestination({ atsUrl: clean, sourceId: input.sourceId });
      if (dest.selectedUrl && (dest.destinationType === 'official_direct_apply' || dest.destinationType === 'official_ats_apply')) {
        if (!bestOfficial || score > bestOfficial.confidence) {
          bestOfficial = { url: dest.selectedUrl, type: dest.destinationType, confidence: score };
        }
      }
    } catch {
      continue;
    }
  }

  if (bestOfficial) {
    return {
      status: 'matched',
      provider,
      destinationType: bestOfficial.type,
      url: bestOfficial.url,
      linkedinJobId: bestLinkedIn?.jobId ?? null,
      query,
      confidence: bestOfficial.confidence,
      cached: false,
      reason: 'Verified official employer or ATS application URL via authorized search API',
    };
  }
  if (bestLinkedIn) {
    return {
      status: 'matched',
      provider,
      destinationType: 'linkedin_exact_job',
      url: bestLinkedIn.url,
      linkedinJobId: bestLinkedIn.jobId,
      query,
      confidence: bestLinkedIn.confidence,
      cached: false,
      reason: 'Verified exact LinkedIn job posting via authorized search API',
    };
  }
  return {
    status: 'not_found',
    provider,
    destinationType: null,
    url: null,
    linkedinJobId: null,
    query,
    confidence: 0,
    cached: false,
    reason: 'No verified official direct or exact LinkedIn job URL found in authorized search results',
  };
}

const VERIFIED_JOB_DOMAINS = [
  'boards.greenhouse.io',
  'job-boards.greenhouse.io',
  'jobs.lever.co',
  'jobs.ashbyhq.com',
  'myworkdayjobs.com',
  'jobs.smartrecruiters.com',
  'apply.workable.com',
  'bamboohr.com',
  'recruitee.com',
  'ats.rippling.com',
  'breezy.hr',
  'pinpointhq.com',
  'zohorecruit.com',
  'zohorecruit.in',
  'darwinbox.in',
  'keka.com',
  'freshteam.com',
  'csod.com',
  'oraclecloud.com',
  'icims.com',
  'taleo.net',
  'successfactors.com',
  'successfactors.eu',
  'dayforcehcm.com',
  'linkedin.com',
];

const SHARED_ATS_HOST_RE = /(greenhouse\.io|lever\.co|ashbyhq\.com|workdayjobs\.com|smartrecruiters\.com|workable\.com|bamboohr\.com|recruitee\.com|rippling\.com|breezy\.hr|pinpointhq\.com|zohorecruit\.(com|in)|darwinbox\.in|keka\.com|freshteam\.com|csod\.com|oraclecloud\.com|icims\.com|taleo\.net|successfactors\.(com|eu)|dayforcehcm\.com|linkedin\.com)$/i;

const EXCLUDED_SPAM_DOMAINS = ['youtube.com', 'medium.com', 'substack.com', 'reddit.com', 'quora.com', 'facebook.com', 'instagram.com'];

function extractSafeHost(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const u = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
    const h = u.hostname.toLowerCase().replace(/^www\./, '');
    if (!h.includes('.') || isAggregatorListingHost(h)) return null;
    return h;
  } catch {
    return null;
  }
}

function buildIncludeDomains(input?: ExactJobSearchInput): string[] {
  const domains = new Set(VERIFIED_JOB_DOMAINS);
  const compHost = extractSafeHost(input?.companyDomain);
  const careersHost = extractSafeHost(input?.careersUrl);
  if (compHost) domains.add(compHost);
  if (careersHost) domains.add(careersHost);
  if (input?.companyName) {
    const norm = normalizeCompanyName(input.companyName);
    if (norm.length >= 3) {
      const cachedDom = sharedDiscoveryQueue.getCached(`company_domain:${norm}`);
      if (cachedDom.hit && cachedDom.value && !cachedDom.negative) {
        domains.add(cachedDom.value);
      }
    }
  }
  return Array.from(domains);
}

async function queryAuthorizedSearchApi(
  provider: AuthorizedSearchProvider,
  query: string,
  extraDomains?: string[],
): Promise<ExactJobSearchCandidate[]> {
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
        max_results: 8,
        ...(extraDomains === undefined
          ? { include_domains: VERIFIED_JOB_DOMAINS }
          : extraDomains.length > 0
            ? { include_domains: extraDomains }
            : {}),
        exclude_domains: EXCLUDED_SPAM_DOMAINS,
        include_answer: false,
        include_raw_content: false,
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (r.status === 429) throw new Error('Tavily HTTP 429 rate limited');
    if (!r.ok) throw new Error(`Tavily Search HTTP ${r.status}`);
    const data = (await r.json()) as {
      results?: Array<{ url?: string; title?: string; content?: string }>;
    };
    return (data.results ?? [])
      .filter((x) => x.url && x.title)
      .map((x) => ({ url: x.url!, title: x.title!, snippet: x.content }));
  }

  if (provider === 'exa') {
    const key = process.env.EXA_API_KEY?.trim();
    if (!key) return [];
    const r = await fetch('https://api.exa.ai/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'x-api-key': key,
      },
      body: JSON.stringify({
        query,
        type: 'lite',
        numResults: 8,
        ...(extraDomains === undefined
          ? { includeDomains: VERIFIED_JOB_DOMAINS }
          : extraDomains.length > 0
            ? { includeDomains: extraDomains }
            : {}),
        excludeDomains: EXCLUDED_SPAM_DOMAINS,
        contents: {
          highlights: { numSentences: 2 },
        },
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (r.status === 429) throw new Error('Exa HTTP 429 rate limited');
    if (!r.ok) throw new Error(`Exa Search HTTP ${r.status}`);
    const data = (await r.json()) as {
      results?: Array<{ url?: string; title?: string; highlights?: string[]; text?: string }>;
    };
    return (data.results ?? [])
      .filter((x) => x.url && x.title)
      .map((x) => ({
        url: x.url!,
        title: x.title!,
        snippet: Array.isArray(x.highlights) && x.highlights.length ? x.highlights.join(' ') : x.text,
      }));
  }

  if (provider === 'brave') {
    const key = process.env.BRAVE_SEARCH_API_KEY?.trim();
    if (!key) return [];
    const u = new URL('https://api.search.brave.com/res/v1/web/search');
    u.searchParams.set('q', query);
    u.searchParams.set('count', '8');
    const r = await fetch(u.toString(), {
      headers: { Accept: 'application/json', 'X-Subscription-Token': key },
      signal: AbortSignal.timeout(6000),
    });
    if (!r.ok) throw new Error(`Brave Search HTTP ${r.status}`);
    const data = (await r.json()) as { web?: { results?: Array<{ url?: string; title?: string; description?: string }> } };
    return (data.web?.results ?? [])
      .filter((x) => x.url && x.title)
      .map((x) => ({ url: x.url!, title: x.title!, snippet: x.description }));
  }

  if (provider === 'google_cse') {
    const key = process.env.GOOGLE_CSE_API_KEY?.trim();
    const cx = process.env.GOOGLE_CSE_CX?.trim();
    if (!key || !cx) return [];
    const u = new URL('https://www.googleapis.com/customsearch/v1');
    u.searchParams.set('key', key);
    u.searchParams.set('cx', cx);
    u.searchParams.set('q', query);
    u.searchParams.set('num', '8');
    const r = await fetch(u.toString(), { signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error(`Google CSE HTTP ${r.status}`);
    const data = (await r.json()) as { items?: Array<{ link?: string; title?: string; snippet?: string }> };
    return (data.items ?? [])
      .filter((x) => x.link && x.title)
      .map((x) => ({ url: x.link!, title: x.title!, snippet: x.snippet }));
  }

  const key = process.env.SERPER_API_KEY?.trim();
  if (!key) return [];
  const r = await fetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: { 'X-API-KEY': key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ q: query, num: 8 }),
    signal: AbortSignal.timeout(6000),
  });
  if (!r.ok) throw new Error(`Serper HTTP ${r.status}`);
  const data = (await r.json()) as { organic?: Array<{ link?: string; title?: string; snippet?: string }> };
  return (data.organic ?? [])
    .filter((x) => x.link && x.title)
    .map((x) => ({ url: x.link!, title: x.title!, snippet: x.snippet }));
}

export async function discoverExactJobUrl(
  input: ExactJobSearchInput,
  options?: {
    provider?: AuthorizedSearchProvider | null;
    providers?: AuthorizedSearchProvider[];
    fetchCandidates?: (provider: AuthorizedSearchProvider, query: string, extraDomains?: string[]) => Promise<ExactJobSearchCandidate[]>;
    skipCache?: boolean;
  },
): Promise<ExactJobSearchResult> {
  const query = buildExactJobSearchQuery(input);
  const providerList: AuthorizedSearchProvider[] = options?.providers
    ? options.providers
    : options?.provider !== undefined
      ? options.provider
        ? [options.provider]
        : []
      : getConfiguredSearchProviders();
  if (!providerList.length) {
    return {
      status: 'no_authorized_search_provider',
      provider: null,
      destinationType: null,
      url: null,
      linkedinJobId: null,
      query,
      confidence: 0,
      cached: false,
      reason: 'Configure TAVILY_API_KEY, EXA_API_KEY, BRAVE_SEARCH_API_KEY, GOOGLE_CSE_API_KEY+GOOGLE_CSE_CX, or SERPER_API_KEY to enable independent search discovery.',
    };
  }

  const cacheKey = `exact_job_search:${providerList.join('+')}:${query.toLowerCase()}`;
  if (!options?.skipCache) {
    const cached = sharedDiscoveryQueue.getCached(cacheKey);
    if (cached.hit) {
      if (cached.value && !cached.negative) {
        const li = extractExactLinkedInJob(cached.value);
        return {
          status: 'matched',
          provider: providerList[0],
          destinationType: li ? 'linkedin_exact_job' : 'official_ats_apply',
          url: li ? li.canonicalUrl : cached.value,
          linkedinJobId: li?.jobId ?? null,
          query,
          confidence: 90,
          cached: true,
          reason: 'Returned from persistent discovery cache',
        };
      }
      return {
        status: 'cached_miss',
        provider: providerList[0],
        destinationType: null,
        url: null,
        linkedinJobId: null,
        query,
        confidence: 0,
        cached: true,
        reason: 'Recent negative cache entry',
      };
    }
  }

  const fetcher = options?.fetchCandidates ?? queryAuthorizedSearchApi;
  const includeDomains = buildIncludeDomains(input);
  let lastResult: ExactJobSearchResult | null = null;
  let lastError: string | null = null;

  const PROVIDER_HOST: Partial<Record<AuthorizedSearchProvider, string>> = {
    tavily: 'api.tavily.com',
    exa: 'api.exa.ai',
    brave: 'api.search.brave.com',
    google_cse: 'www.googleapis.com',
    serper: 'google.serper.dev',
  };

  for (const activeProvider of providerList) {
    const pHost = PROVIDER_HOST[activeProvider];
    if (pHost && !options?.fetchCandidates && sharedDiscoveryQueue.isDomainCoolingDown(pHost)) {
      continue;
    }
    try {
      let candidates = await fetcher(activeProvider, query, includeDomains);
      let result = selectVerifiedSearchDestination(input, candidates, activeProvider, query);

      // Targeted open-web official employer careers pass (discovers company-owned domains like jobs.company.com / careers.company.com)
      if (result.status === 'not_found' && (activeProvider === 'tavily' || activeProvider === 'exa') && !options?.fetchCandidates) {
        const cleanTitle = input.title
          .replace(/\(\s*\+?ppo\s*\)/gi, '')
          .replace(/\([^)]*\)/g, '')
          .replace(/\b(?:fresh\s+graduates?|202\d\s*batch|hiring|urgent|immediate)\b/gi, '')
          .replace(/\s+[–—-]\s+[^–—-]{2,40}$/g, '')
          .replace(/\s+/g, ' ')
          .trim();
        const locHint = input.location
          ? input.location.split(/[\/,]/)[0].replace(/\bremote\b/gi, '').trim()
          : '';
        const openQuery = `${input.companyName.trim()} ${cleanTitle || input.title.trim()} ${locHint} careers apply`.replace(/\s+/g, ' ').trim();
        const openCandidates = await fetcher(activeProvider, openQuery, []);
        candidates = [...candidates, ...openCandidates];
        result = selectVerifiedSearchDestination(input, candidates, activeProvider, openQuery);
      }

      // Targeted second pass strictly for canonical LinkedIn /jobs/view/ listings (excludes /posts/ & blogs)
      if (result.status === 'not_found' && (activeProvider === 'tavily' || activeProvider === 'exa') && !options?.fetchCandidates) {
        const relaxedTitle = input.title
          .replace(/\(\s*\+?ppo\s*\)/gi, '')
          .replace(/\([^)]*\)/g, '')
          .replace(/\s+/g, ' ')
          .trim();
        const locHint = input.location
          ? input.location.split(/[\/,]/)[0].replace(/\bremote\b/gi, '').trim()
          : '';
        const liQuery = `${input.companyName.trim()} ${relaxedTitle || input.title.trim()} ${locHint} site:linkedin.com/jobs/view`.replace(/\s+/g, ' ').trim();
        const liCandidates = await fetcher(activeProvider, liQuery, ['linkedin.com']);
        candidates = [...candidates, ...liCandidates.filter((c) => /\/jobs\/view\/\d+/i.test(c.url))];
        result = selectVerifiedSearchDestination(input, candidates, activeProvider, liQuery);
      }

      // Optional Groq/Gemini semantic check for borderline matches (never fabricates URLs)
      if (result.status === 'matched' && result.url && result.confidence < 90 && aiProviders().length > 0) {
        const matchedCand = candidates.find((c) => c.url === result.url || result.url!.includes(c.url.split('?')[0]));
        if (matchedCand) {
          const ai = await compareJobUrlCandidate({
            targetCompany: input.companyName,
            targetTitle: input.title,
            targetLocation: input.location,
            candidateTitle: matchedCand.title,
            candidateSnippet: matchedCand.snippet,
          }).catch(() => null);
          if (ai?.data && (!ai.data.isSameJob || ai.data.confidence < 60)) {
            result = {
              ...result,
              status: 'not_found',
              destinationType: null,
              url: null,
              confidence: 0,
              reason: `Rejected by AI semantic check (${ai.provider}): ${ai.data.reason}`,
            };
          }
        }
      }

      lastResult = result;
      if (result.status === 'matched' && result.url) {
        if (!options?.skipCache) {
          sharedDiscoveryQueue.markResolved(cacheKey, result.url);
        }
        // Cache verified employer domain for future searches on the same company
        if (result.destinationType === 'official_direct_apply' || result.destinationType === 'official_ats_apply') {
          const matchedHost = extractSafeHost(result.url);
          const norm = normalizeCompanyName(input.companyName);
          if (matchedHost && norm.length >= 3 && !SHARED_ATS_HOST_RE.test(matchedHost)) {
            sharedDiscoveryQueue.setPositiveCache(`company_domain:${norm}`, matchedHost);
          }
        }
        return result;
      }
      // Otherwise continue to next configured provider (e.g. Tavily -> Exa)
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      // Put quota-exhausted / rate-limited providers into cooldown so subsequent lookups skip straight to fallback
      if (pHost && /HTTP\s+(402|429|432)\b/i.test(lastError)) {
        const cooldownMs = /432|402/.test(lastError) ? 6 * 60 * 60 * 1000 : 5 * 60 * 1000;
        sharedDiscoveryQueue.setDomainCooldown(pHost, cooldownMs);
      }
      // Graceful fallback to next provider on timeout / HTTP 429 / HTTP 432 / transient error
    }
  }

  if (lastResult) {
    if (!options?.skipCache) {
      sharedDiscoveryQueue.setNegativeCache(cacheKey, 24 * 60 * 60 * 1000);
    }
    return lastResult;
  }

  return {
    status: 'error',
    provider: providerList[providerList.length - 1],
    destinationType: null,
    url: null,
    linkedinJobId: null,
    query,
    confidence: 0,
    cached: false,
    reason: lastError ?? 'All configured search providers failed',
  };
}
