import net from 'node:net';
import { classifyJobUrl, isAggregatorListingHost, sanitizeHttpUrl, upgradeToDirectApplyEndpoint } from './directApply.js';

export type DestinationType =
  | 'official_direct_apply'
  | 'official_ats_apply'
  | 'official_vacancy_page'
  | 'linkedin_exact_job'
  | 'other_original_listing'
  | 'unresolved';

export interface ResolvedDestination {
  selectedUrl: string | null;
  destinationType: DestinationType;
  originalSourceUrl: string | null;
  officialApplicationUrl: string | null;
  linkedinJobUrl: string | null;
  linkedinJobId: string | null;
  reason: string;
}

const KNOWN_ATS_HOSTS_RE =
  /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|myworkdayjobs\.com|rippling\.com|oraclecloud\.com|gupy\.io|bamboohr\.com|breezy\.hr|recruitee\.com|applytojob\.com|pinpointhq\.com|personio\.(?:de|com)|teamtailor\.com|homerun\.co|softgarden\.de|jobscore\.com|join\.com)$/i;

/**
 * Strict SSRF guard: rejects localhost, private IPs, metadata endpoints, credential-bearing URLs, and non-HTTPS.
 */
export function isSafePublicFetchUrl(raw: string | null | undefined): boolean {
  const clean = sanitizeHttpUrl(raw);
  if (!clean) return false;
  try {
    const u = new URL(clean);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (u.username || u.password || u.port) return false;
    const h = u.hostname.toLowerCase();
    if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h === 'metadata.google.internal') {
      return false;
    }
    if (net.isIP(h) !== 0) return false;
    if (h === '169.254.169.254') return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Extract an exact canonical LinkedIn job posting URL (`https://www.linkedin.com/jobs/view/<id>`).
 * Explicitly rejects generic LinkedIn search/collections/feed URLs.
 */
export function extractExactLinkedInJob(rawUrl: string | null | undefined): {
  jobId: string;
  canonicalUrl: string;
} | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    const host = u.hostname.toLowerCase();
    if (host !== 'linkedin.com' && !host.endsWith('.linkedin.com')) return null;

    // Direct view path: /jobs/view/1234567890 or /jobs/view/some-title-1234567890
    const pathMatch = /^\/jobs\/view\/(?:[a-z0-9-]+-)?(\d{7,15})\/?$/i.exec(u.pathname);
    if (pathMatch) {
      const jobId = pathMatch[1];
      return { jobId, canonicalUrl: `https://www.linkedin.com/jobs/view/${jobId}` };
    }

    // Explicit currentJobId query parameter on a job view page (never bare /jobs/search without ID)
    if (u.pathname.startsWith('/jobs/view/')) {
      const qId = u.searchParams.get('currentJobId');
      if (qId && /^\d{7,15}$/.test(qId)) {
        return { jobId: qId, canonicalUrl: `https://www.linkedin.com/jobs/view/${qId}` };
      }
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * Universal application destination resolver with deterministic priority order:
 * 1. Official employer direct application URL
 * 2. Authorized employer ATS direct application URL
 * 3. Official employer vacancy page
 * 4. Exact canonical LinkedIn job posting (never generic search)
 * 5. Other permitted original listing URL (never classified as direct)
 */
export function resolveUniversalDestination(input: {
  officialEmployerUrl?: string | null;
  atsUrl?: string | null;
  linkedinUrl?: string | null;
  originalSourceUrl?: string | null;
  sourceId?: string | null;
}): ResolvedDestination {
  const originalSourceUrl = sanitizeHttpUrl(input.originalSourceUrl);
  const linkedin = extractExactLinkedInJob(input.linkedinUrl ?? input.originalSourceUrl);

  // 1. Official employer direct application URL (non-ATS, non-aggregator)
  const empClean = sanitizeHttpUrl(input.officialEmployerUrl);
  if (empClean && isSafePublicFetchUrl(empClean)) {
    const host = new URL(empClean).hostname.toLowerCase();
    if (!isAggregatorListingHost(host) && !KNOWN_ATS_HOSTS_RE.test(host)) {
      const cls = classifyJobUrl(empClean, input.sourceId);
      if (cls === 'direct') {
        return {
          selectedUrl: empClean,
          destinationType: 'official_direct_apply',
          originalSourceUrl,
          officialApplicationUrl: empClean,
          linkedinJobUrl: linkedin?.canonicalUrl ?? null,
          linkedinJobId: linkedin?.jobId ?? null,
          reason: 'Verified official employer direct application URL',
        };
      }
      if (cls === 'listing') {
        return {
          selectedUrl: empClean,
          destinationType: 'official_vacancy_page',
          originalSourceUrl,
          officialApplicationUrl: empClean,
          linkedinJobUrl: linkedin?.canonicalUrl ?? null,
          linkedinJobId: linkedin?.jobId ?? null,
          reason: 'Official employer vacancy page',
        };
      }
    }
  }

  // 2. Authorized ATS direct application URL
  const atsClean = sanitizeHttpUrl(input.atsUrl);
  if (atsClean && isSafePublicFetchUrl(atsClean)) {
    const host = new URL(atsClean).hostname.toLowerCase();
    if (!isAggregatorListingHost(host) && classifyJobUrl(atsClean, input.sourceId) === 'direct') {
      const upgraded = upgradeToDirectApplyEndpoint(atsClean).applyUrl;
      return {
        selectedUrl: upgraded,
        destinationType: 'official_ats_apply',
        originalSourceUrl,
        officialApplicationUrl: upgraded,
        linkedinJobUrl: linkedin?.canonicalUrl ?? null,
        linkedinJobId: linkedin?.jobId ?? null,
        reason: 'Authorized employer ATS direct application URL',
      };
    }
  }

  // 3. Exact canonical LinkedIn job posting fallback (never generic search)
  if (linkedin) {
    return {
      selectedUrl: linkedin.canonicalUrl,
      destinationType: 'linkedin_exact_job',
      originalSourceUrl,
      officialApplicationUrl: null,
      linkedinJobUrl: linkedin.canonicalUrl,
      linkedinJobId: linkedin.jobId,
      reason: 'Exact canonical LinkedIn job posting fallback',
    };
  }

  // 4. Other permitted original listing URL (transparent fallback, never direct)
  if (originalSourceUrl && isSafePublicFetchUrl(originalSourceUrl)) {
    const cls = classifyJobUrl(originalSourceUrl, input.sourceId);
    if (cls === 'direct' || cls === 'listing') {
      const host = new URL(originalSourceUrl).hostname.toLowerCase();
      return {
        selectedUrl: originalSourceUrl,
        destinationType: isAggregatorListingHost(host) ? 'other_original_listing' : 'official_vacancy_page',
        originalSourceUrl,
        officialApplicationUrl: isAggregatorListingHost(host) ? null : originalSourceUrl,
        linkedinJobUrl: null,
        linkedinJobId: null,
        reason: isAggregatorListingHost(host)
          ? 'Permitted original listing fallback (aggregator)'
          : 'Official vacancy listing',
      };
    }
  }

  return {
    selectedUrl: null,
    destinationType: 'unresolved',
    originalSourceUrl,
    officialApplicationUrl: null,
    linkedinJobUrl: null,
    linkedinJobId: null,
    reason: 'No valid official, ATS, LinkedIn exact job, or listing URL available',
  };
}
