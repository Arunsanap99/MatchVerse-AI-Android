import type { RawJobCandidate } from './types.js';

export interface JobLead {
  companyName: string;
  title: string;
  location?: string | null;
  postedAt?: string | null;
}

export interface VerifiedCatalogJob {
  companyName?: string | null;
  title?: string | null;
  location?: string | null;
  applyUrl?: string | null;
  sourceId?: string | null;
  postedAt?: string | null;
}

export interface LeadResolutionResult {
  matched: boolean;
  applyUrl: string;
  confidence: number;
  reason: string;
  matchedCompany?: string;
  matchedTitle?: string;
  matchedSourceId?: string | null;
}

const AGGREGATOR_BLOCK_RE =
  /hiredoor\.in|linkedin\.com|naukri\.com|indeed\.com|internshala\.com|foundit\.in|wellfound\.com|unstop\.com|whatsapp\.com|wa\.me|t\.me/i;

const COMPANY_SUFFIX_RE =
  /\b(private|pvt|limited|ltd|incorporated|inc|llc|llp|corp|corporation|technologies|technology|tech|services|solutions|systems|software|labs|lab|group|global|india|holdings|enterprises|studio|studios|digital|analytics|consulting)\b/g;

const TITLE_STOPWORDS = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'for', 'in', 'at', 'to', 'with', 'on']);

const COMPANY_ALIASES: Record<string, string> = {
  aws: 'amazon',
  amzn: 'amazon',
  alphabet: 'google',
  msft: 'microsoft',
  fb: 'meta',
  salesforcecom: 'salesforce',
  hpes: 'hewlettpackard',
  tcs: 'tataconsultancy',
  hcltech: 'hcl',
  freechargebiz: 'freecharge',
  gleanwork: 'glean',
  boschg: 'bosch',
};

const LOCATION_SYNONYMS: Record<string, string[]> = {
  bengaluru: ['bangalore', 'blr'],
  bangalore: ['bengaluru', 'blr'],
  gurugram: ['gurgaon'],
  gurgaon: ['gurugram'],
  mumbai: ['bombay', 'navi mumbai'],
  delhi: ['new delhi', 'ncr', 'noida', 'gurugram', 'gurgaon'],
};

export function normalizeCompanyName(value: string | null | undefined): string {
  const base = String(value ?? '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const stripped = base.replace(COMPANY_SUFFIX_RE, ' ').replace(/[^a-z0-9]/g, '');
  const compact = base.replace(/[^a-z0-9]/g, '');
  const key = stripped.length >= 2 ? stripped : compact;
  return COMPANY_ALIASES[key] ?? key;
}

function titleTokens(value: string | null | undefined): Set<string> {
  const normalized = String(value ?? '')
    .toLowerCase()
    .replace(/engineering/g, 'engineer')
    .replace(/development/g, 'developer')
    .replace(/sde/g, 'software engineer')
    .replace(/swe/g, 'software engineer')
    .replace(/ml/g, 'machine learning')
    .replace(/ui\/ux|ux\/ui/g, 'product design')
    .replace(/[^a-z0-9\s]/g, ' ');
  return new Set(
    normalized
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2 && !TITLE_STOPWORDS.has(t)),
  );
}

export function computeTitleSimilarity(a: string | null | undefined, b: string | null | undefined): number {
  const setA = titleTokens(a);
  const setB = titleTokens(b);
  if (setA.size === 0 || setB.size === 0) return 0;
  let intersection = 0;
  for (const tok of setA) {
    if (setB.has(tok)) intersection += 1;
  }
  const union = setA.size + setB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

export function isLocationCompatible(leadLoc: string | null | undefined, jobLoc: string | null | undefined): boolean {
  const a = String(leadLoc ?? '').toLowerCase().trim();
  const b = String(jobLoc ?? '').toLowerCase().trim();
  if (a === 'india') return /\b(india|ind|bengaluru|bangalore|pune|mumbai|delhi|noida|gurugram|gurgaon|chennai|hyderabad|kolkata|ahmedabad|kochi)\b/i.test(b) || /,\s*in$/.test(b);
  if (!a || !b || b.includes('remote') || a.includes('remote')) return true;
  if (a.includes(b) || b.includes(a)) return true;
  const tokA = a.split(/[\s,/-]+/).filter((t) => t.length >= 3);
  return tokA.some((t) => b.includes(t) || (LOCATION_SYNONYMS[t] ?? []).some((syn) => b.includes(syn)));
}

export const AUTO_PUBLISH_CONFIDENCE_THRESHOLD = Math.max(
  60,
  Math.min(100, Number(process.env.HIRED_RESOLVER_MIN_CONFIDENCE || 75)),
);

/**
 * Evidence-based resolver matching a public discovery lead against already-verified
 * official ATS / direct employer jobs. Never returns aggregator URLs.
 */
export function resolveLeadWithEvidence(
  lead: JobLead,
  verifiedJobs: VerifiedCatalogJob[],
  minConfidence = AUTO_PUBLISH_CONFIDENCE_THRESHOLD,
): LeadResolutionResult {
  const leadComp = normalizeCompanyName(lead.companyName);
  const leadTitle = String(lead.title ?? '').trim();
  if (!leadComp || leadTitle.length < 3) {
    return { matched: false, applyUrl: '', confidence: 0, reason: 'invalid_lead_fields' };
  }

  let best: LeadResolutionResult | null = null;

  for (const job of verifiedJobs) {
    if (!job?.applyUrl || AGGREGATOR_BLOCK_RE.test(job.applyUrl)) continue;
    const jobComp = normalizeCompanyName(job.companyName);
    if (!jobComp) continue;

    // Strict company match: exact normalized match or strong containment (min 4 chars)
    const exactCompany = jobComp === leadComp;
    const partialCompany =
      !exactCompany &&
      Math.min(jobComp.length, leadComp.length) >= 4 &&
      (jobComp.includes(leadComp) || leadComp.includes(jobComp));
    if (!exactCompany && !partialCompany) continue;

    const apprenticeship = /\bapprentice(?:ship)?s?\b/i;
    if (apprenticeship.test(leadTitle) !== apprenticeship.test(job.title ?? String())) continue;
    const companyScore = exactCompany ? 40 : 28;
    const sim = computeTitleSimilarity(leadTitle, job.title);
    if (sim < 0.45) continue;

    const titleScore = Math.round(sim * 45);
    const locOk = isLocationCompatible(lead.location, job.location);
    if (!locOk) continue;
    const locScore = 10;

    let dateScore = 0;
    if (lead.postedAt && job.postedAt) {
      const diffDays = Math.abs(Date.parse(lead.postedAt) - Date.parse(job.postedAt)) / 86_400_000;
      if (!Number.isNaN(diffDays) && diffDays <= 30) dateScore = 5;
    }

    const confidence = Math.min(100, companyScore + titleScore + locScore + dateScore);
    if (!best || confidence > best.confidence) {
      best = {
        matched: confidence >= minConfidence,
        applyUrl: confidence >= minConfidence ? job.applyUrl : '',
        confidence,
        reason: confidence >= minConfidence ? 'verified_official_ats_match' : 'low_confidence_match',
        matchedCompany: job.companyName ?? undefined,
        matchedTitle: job.title ?? undefined,
        matchedSourceId: job.sourceId ?? null,
      };
    }
  }

  return best ?? { matched: false, applyUrl: '', confidence: 0, reason: 'no_matching_ats_board' };
}

/**
 * Backwards-compatible helper returning only a verified official apply URL (or empty string).
 */
export function resolveOfficialApplyUrlFromAtsJobs(
  lead: JobLead,
  verifiedJobs: VerifiedCatalogJob[],
): string {
  const result = resolveLeadWithEvidence(lead, verifiedJobs);
  return result.matched ? result.applyUrl : '';
}

/**
 * Converts relative timestamps such as "9h ago", "2d ago", "3w ago" into ISO timestamps.
 */
export function parseRelativePostedAt(text: string | null | undefined, nowMs = Date.now()): string | null {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  if (/just now|today/i.test(raw)) return new Date(nowMs).toISOString();
  if (/yesterday/i.test(raw)) return new Date(nowMs - 86_400_000).toISOString();
  const match = raw.match(/(\d+)\s*([mhdw])\s*ago/i);
  if (!match) return null;
  const n = Number(match[1]) || 0;
  const unit = match[2].toLowerCase();
  const mult = unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : unit === 'd' ? 86_400_000 : 7 * 86_400_000;
  return new Date(nowMs - n * mult).toISOString();
}

/**
 * Lightweight classification helper for fresher, internship, remote, hybrid, and employment type.
 */
export function classifyJobMetadata(
  candidate: Pick<RawJobCandidate, 'title' | 'location' | 'descriptionText' | 'remote' | 'employmentType' | 'experienceLevel'>,
) {
  const combined = `${candidate.title ?? ''} ${candidate.location ?? ''} ${candidate.employmentType ?? ''} ${candidate.experienceLevel ?? ''}`.toLowerCase();
  const employmentType =
    candidate.employmentType ||
    (combined.includes('intern') ? 'internship' : combined.includes('contract') ? 'contract' : 'full-time');
  const workMode: 'remote' | 'hybrid' | 'onsite' =
    candidate.remote || combined.includes('remote') || combined.includes('work from home')
      ? 'remote'
      : combined.includes('hybrid')
        ? 'hybrid'
        : 'onsite';
  const experienceLevel =
    candidate.experienceLevel ||
    (combined.includes('intern')
      ? 'internship'
      : /fresher|graduate|entry[\s-]level|0[\s–-]+1|0[\s–-]+2/.test(combined)
        ? 'fresher'
        : /junior|1[\s–-]+3/.test(combined)
          ? 'junior'
          : 'experienced');
  return { employmentType, workMode, experienceLevel };
}
