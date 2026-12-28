import { isAggregatorListingHost, sanitizeHttpUrl } from './directApply.js';
import { sourceBlocker } from './control.js';

export type VacancyState =
  | 'verified_active'
  | 'verified_closed'
  | 'unresolved'
  | 'temporarily_unavailable'
  | 'ambiguous_match'
  | 'stale_verification'
  | 'restricted_source'
  | 'verification_pending';

export interface VacancyVerificationEvidence {
  state: VacancyState;
  reason: string;
  checkedAt: string;
  httpStatus?: number | null;
  finalUrl?: string | null;
  evidenceSource:
    | 'ats_feed'
    | 'provider_api'
    | 'json_ld'
    | 'http_probe'
    | 'deadline'
    | 'source_policy'
    | 'matcher';
}

const SOFT_404_CLOSED_RE =
  /\b(no longer accepting applications|position has been filled|job (?:has )?expired|this (?:job|role|position|opening) is (?:closed|no longer available|unavailable)|listing (?:has been )?removed|sorry, this job is closed|posting is no longer active)\b/i;

const BARE_CAREER_PATH_RE = /^\/(?:en\/?)?(?:careers?|jobs?|openings?|opportunities|positions|join-us)?\/?$/i;

export const DEFAULT_VERIFICATION_FRESHNESS_MS = 7 * 24 * 60 * 60 * 1000;

export function isVerificationStale(
  verifiedAt: string | null | undefined,
  nowMs = Date.now(),
  freshnessMs = DEFAULT_VERIFICATION_FRESHNESS_MS,
): boolean {
  if (!verifiedAt) return true;
  const ts = Date.parse(verifiedAt);
  if (Number.isNaN(ts)) return true;
  return nowMs - ts > freshnessMs;
}

export function classifyVacancyFromSignals(input: {
  sourceId?: string | null;
  applyUrl?: string | null;
  expiresAt?: string | null;
  presentInCompleteAtsFeed?: boolean;
  feedWasComplete?: boolean;
  httpStatus?: number | null;
  finalUrl?: string | null;
  bodyText?: string | null;
  ambiguousMatch?: boolean;
  verifiedAt?: string | null;
  nowMs?: number;
}): VacancyVerificationEvidence {
  const nowMs = input.nowMs ?? Date.now();
  const checkedAt = new Date(nowMs).toISOString();

  // 1. Restricted source check
  if (input.sourceId) {
    const blocker = sourceBlocker(input.sourceId);
    if (blocker) {
      return {
        state: 'restricted_source',
        reason: blocker,
        checkedAt,
        evidenceSource: 'source_policy',
      };
    }
  }

  // 2. Explicit expired deadline
  if (input.expiresAt) {
    const expTs = Date.parse(input.expiresAt);
    if (!Number.isNaN(expTs) && expTs <= nowMs) {
      return {
        state: 'verified_closed',
        reason: 'Application deadline has passed',
        checkedAt,
        evidenceSource: 'deadline',
      };
    }
  }

  // 3. Ambiguous employer/title match must never be published as verified
  if (input.ambiguousMatch) {
    return {
      state: 'ambiguous_match',
      reason: 'Multiple candidate vacancies matched without unique identifier',
      checkedAt,
      evidenceSource: 'matcher',
    };
  }

  // 4. Authoritative complete ATS feed presence / absence
  if (input.presentInCompleteAtsFeed === true && input.feedWasComplete !== false) {
    return {
      state: 'verified_active',
      reason: 'Exact vacancy confirmed present in current authorized ATS feed',
      checkedAt,
      finalUrl: input.applyUrl ?? null,
      evidenceSource: 'ats_feed',
    };
  }
  if (input.presentInCompleteAtsFeed === false && input.feedWasComplete === true) {
    return {
      state: 'verified_closed',
      reason: 'Exact vacancy absent from complete authorized ATS feed retrieval',
      checkedAt,
      evidenceSource: 'ats_feed',
    };
  }

  // 5. HTTP status & redirect evaluation (never treat HTTP 200 alone as active!)
  if (typeof input.httpStatus === 'number') {
    if (input.httpStatus === 404 || input.httpStatus === 410) {
      return {
        state: 'verified_closed',
        reason: `Employer endpoint returned HTTP ${input.httpStatus}`,
        checkedAt,
        httpStatus: input.httpStatus,
        finalUrl: input.finalUrl ?? null,
        evidenceSource: 'http_probe',
      };
    }
    if (input.httpStatus === 403 || input.httpStatus === 429 || input.httpStatus >= 500 || input.httpStatus === 0) {
      return {
        state: 'temporarily_unavailable',
        reason: `Temporary upstream status HTTP ${input.httpStatus}`,
        checkedAt,
        httpStatus: input.httpStatus,
        finalUrl: input.finalUrl ?? null,
        evidenceSource: 'http_probe',
      };
    }
  }

  // 6. Soft-404 / closed-application copy check
  if (input.bodyText && SOFT_404_CLOSED_RE.test(input.bodyText.slice(0, 6000))) {
    return {
      state: 'verified_closed',
      reason: 'Page text indicates job is closed or no longer accepting applications',
      checkedAt,
      httpStatus: input.httpStatus ?? null,
      finalUrl: input.finalUrl ?? null,
      evidenceSource: 'http_probe',
    };
  }

  // 7. Redirect to generic career page / homepage / aggregator
  const finalClean = sanitizeHttpUrl(input.finalUrl ?? input.applyUrl);
  if (finalClean) {
    try {
      const u = new URL(finalClean);
      if (isAggregatorListingHost(u.hostname)) {
        return {
          state: 'unresolved',
          reason: 'Destination is an aggregator listing, not an official employer vacancy',
          checkedAt,
          httpStatus: input.httpStatus ?? null,
          finalUrl: finalClean,
          evidenceSource: 'http_probe',
        };
      }
      if (BARE_CAREER_PATH_RE.test(u.pathname) && !u.search) {
        return {
          state: 'unresolved',
          reason: 'Destination redirected to a generic homepage or careers portal',
          checkedAt,
          httpStatus: input.httpStatus ?? null,
          finalUrl: finalClean,
          evidenceSource: 'http_probe',
        };
      }
    } catch {
      return {
        state: 'unresolved',
        reason: 'Malformed destination URL',
        checkedAt,
        evidenceSource: 'http_probe',
      };
    }
  }

  // 8. Staleness check on prior verification
  if (input.verifiedAt && isVerificationStale(input.verifiedAt, nowMs)) {
    return {
      state: 'stale_verification',
      reason: 'Previous verification exceeded freshness policy window',
      checkedAt,
      evidenceSource: 'http_probe',
    };
  }

  return {
    state: 'verification_pending',
    reason: 'Insufficient authoritative evidence to confirm active vacancy',
    checkedAt,
    httpStatus: input.httpStatus ?? null,
    finalUrl: finalClean,
    evidenceSource: 'http_probe',
  };
}
