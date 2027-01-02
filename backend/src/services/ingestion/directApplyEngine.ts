import { getApplicationUrlPriority } from '../catalog/feedRanking.js';
import {
  extractRecruitmentEmails,
  extractRecruitmentPhones,
  resolveApplicationChannel,
} from '../jobDiscovery/companyContactExtractor.js';
import { discoverExactJobUrl, getConfiguredSearchProviders } from './exactJobSearch.js';
import { isGeminiGroundingAvailable, searchJobUrlWithGeminiGrounding } from './geminiGroundingSearch.js';
import { isProviderAvailable, searchJobUrlWithGoogleJobs } from './googleJobsSearchProviders.js';
import { isGroqAvailable, validateCandidateUrlWithGroq } from './groqJobIntel.js';
import { resolveZeroCreditFirst } from './localAtsIndex.js';
import { extractExactLinkedInJob } from './universalResolver.js';

export type ResolutionMethod =
  | 'original_official'
  | 'local_ats_board'
  | 'career_page_jsonld'
  | 'gemini_grounding'
  | 'authorized_search_official'
  | 'authorized_search_ats'
  | 'linkedin_exact_job'
  | 'verified_form'
  | 'verified_public_contact'
  | 'unresolved';

export interface DirectApplyResolutionInput {
  companyName: string;
  title: string;
  location?: string | null;
  requisitionId?: string | null;
  skills?: string[];
  experienceLevel?: string | null;
  sourceId?: string | null;
  originalApplyUrl?: string | null;
  careersUrl?: string | null;
  descriptionText?: string | null;
  /** Set true to skip paid/quota-limited search APIs (zero-credit mode). */
  zeroCreditOnly?: boolean;
}

export interface DirectApplyResolutionResult {
  url: string | null;
  priority: number; // 1 = official, 2 = ATS, 4 = LinkedIn exact, 5 = form, 6 = contact, 99 = unresolved
  method: ResolutionMethod;
  publishable: boolean;
  cached: boolean;
  provider: string | null;
  reason: string;
}

const CACHE_TTL_HIT_MS = 24 * 60 * 60 * 1000;
const CACHE_TTL_MISS_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 5_000;

const resolutionCache = new Map<string, { result: DirectApplyResolutionResult; expiresAt: number }>();

function buildCacheKey(input: DirectApplyResolutionInput): string {
  return [
    input.companyName.trim().toLowerCase(),
    input.title.trim().toLowerCase(),
    (input.location ?? '').trim().toLowerCase().split(',')[0],
    (input.requisitionId ?? '').trim().toLowerCase(),
  ].join('|');
}

function setCached(key: string, result: DirectApplyResolutionResult): void {
  if (resolutionCache.size >= CACHE_MAX_ENTRIES) {
    const oldest = resolutionCache.keys().next().value;
    if (oldest) resolutionCache.delete(oldest);
  }
  const ttl = result.publishable ? CACHE_TTL_HIT_MS : CACHE_TTL_MISS_MS;
  resolutionCache.set(key, { result, expiresAt: Date.now() + ttl });
}

export function shouldUpgradeApplyUrl(
  currentUrl: string | null | undefined,
  candidateUrl: string | null | undefined,
): boolean {
  const curPrio = getApplicationUrlPriority({ applyUrl: currentUrl ?? '', applyUrlKind: 'direct' });
  const candPrio = getApplicationUrlPriority({ applyUrl: candidateUrl ?? '', applyUrlKind: 'direct' });
  return candPrio < curPrio && candPrio < 99;
}

export function getDirectApplyEngineStats() {
  return {
    cacheEntries: resolutionCache.size,
    maxCacheEntries: CACHE_MAX_ENTRIES,
    configuredSearchProviders: getConfiguredSearchProviders(),
  };
}

/**
 * Production-grade automatic Direct Apply URL Resolution Engine.
 * Strict deterministic priority across all existing and future MatchVerse sources:
 *   1. Original verified official employer direct application URL
 *   2. Local 718-board verified ATS index + official career-page JSON-LD JobPosting metadata
 *   3. Authorized Exa / Tavily API search (with automatic failover on 402/429/432)
 *   4. Exact canonical LinkedIn /jobs/view/<id> vacancy fallback
 *   5. Verified employer recruitment forms (Google Forms / forms.gle / Tally / Typeform)
 *   6. Verified public HR recruitment email / phone contact (mailto: / tel:)
 *   99. Unresolved -> skip from public feeds and retain privately for retry
 */
export async function resolveDirectApplyUrl(
  input: DirectApplyResolutionInput,
): Promise<DirectApplyResolutionResult> {
  const key = buildCacheKey(input);
  const now = Date.now();

  // Tier 1 / 5: Check if the provided originalApplyUrl is already a verified high-priority URL
  if (input.originalApplyUrl && input.originalApplyUrl.trim()) {
    const prio = getApplicationUrlPriority({ applyUrl: input.originalApplyUrl, applyUrlKind: 'direct' });
    if (prio === 1 || prio === 2) {
      const res: DirectApplyResolutionResult = {
        url: input.originalApplyUrl.trim(),
        priority: prio,
        method: prio === 1 ? 'original_official' : 'local_ats_board',
        publishable: true,
        cached: false,
        provider: prio === 1 ? 'official' : 'ats',
        reason: prio === 1 ? 'Verified official employer direct URL' : 'Verified official ATS direct URL',
      };
      setCached(key, res);
      return res;
    }
  }

  // Persistent in-process cache lookup
  const cached = resolutionCache.get(key);
  if (cached && cached.expiresAt > now) {
    return { ...cached.result, cached: true };
  }

  // Tier 2: Zero-credit local verified ATS board index + official career-page JSON-LD
  const localHit = await resolveZeroCreditFirst({
    companyName: input.companyName,
    title: input.title,
    location: input.location,
    requisitionId: input.requisitionId,
    careersUrl: input.careersUrl,
  });
  if (localHit?.url) {
    const prio = getApplicationUrlPriority({ applyUrl: localHit.url, applyUrlKind: 'direct' });
    if (prio < 99) {
      const res: DirectApplyResolutionResult = {
        url: localHit.url,
        priority: prio,
        method: localHit.method,
        publishable: true,
        cached: false,
        provider: localHit.provider,
        reason: `Resolved via zero-credit ${localHit.method} (${localHit.provider})`,
      };
      setCached(key, res);
      return res;
    }
  }

  // Tier 2.5: Gemini Google Search Grounding (grounded chunks ONLY, automatic 429 cooldown)
  if (!input.zeroCreditOnly && isGeminiGroundingAvailable()) {
    const gHit = await searchJobUrlWithGeminiGrounding({
      companyName: input.companyName,
      title: input.title,
      location: input.location,
      requisitionId: input.requisitionId,
    });
    if (gHit.status === 'matched' && gHit.url && gHit.priority < 99) {
      // Cross-verify Gemini grounding candidate with Groq when available (never accept mismatches)
      if (isGroqAvailable()) {
        const gVal = await validateCandidateUrlWithGroq({
          targetCompany: input.companyName,
          targetTitle: input.title,
          targetLocation: input.location,
          candidateUrl: gHit.url,
          candidateTitle: gHit.title ?? input.title,
        });
        if (gVal.confidence >= 60 && !gVal.match) {
          // Rejected by Groq semantic employer/role/seniority check — fall through cleanly
        } else {
          const res: DirectApplyResolutionResult = {
            url: gHit.url,
            priority: gHit.priority,
            method: gHit.priority === 4 ? 'linkedin_exact_job' : 'gemini_grounding',
            publishable: true,
            cached: false,
            provider: 'gemini_grounding+groq',
            reason: gHit.reason,
          };
          setCached(key, res);
          return res;
        }
      } else {
        const res: DirectApplyResolutionResult = {
          url: gHit.url,
          priority: gHit.priority,
          method: gHit.priority === 4 ? 'linkedin_exact_job' : 'gemini_grounding',
          publishable: true,
          cached: false,
          provider: 'gemini_grounding',
          reason: gHit.reason,
        };
        setCached(key, res);
        return res;
      }
    }
  }

  // Tier 2.7: SearchAPI.io -> SerpApi Google Jobs (automatic failover, cached 24h, Groq-validated)
  if (!input.zeroCreditOnly && (isProviderAvailable('searchapi') || isProviderAvailable('serpapi'))) {
    try {
      const gjHit = await searchJobUrlWithGoogleJobs({
        companyName: input.companyName,
        title: input.title,
        location: input.location,
      });
      if (gjHit && gjHit.url && gjHit.priority < 99) {
        let accepted = true;
        if (isGroqAvailable()) {
          const gVal = await validateCandidateUrlWithGroq({
            targetCompany: input.companyName,
            targetTitle: input.title,
            targetLocation: input.location,
            candidateUrl: gjHit.url,
            candidateTitle: gjHit.title,
          });
          if (gVal.confidence >= 60 && !gVal.match) accepted = false;
        }
        if (accepted) {
          const method: ResolutionMethod =
            gjHit.priority === 4
              ? 'linkedin_exact_job'
              : gjHit.priority === 2
                ? 'authorized_search_ats'
                : 'authorized_search_official';
          const res: DirectApplyResolutionResult = {
            url: gjHit.url,
            priority: gjHit.priority,
            method,
            publishable: true,
            cached: gjHit.cached,
            provider: isGroqAvailable() ? `${gjHit.provider}+groq` : gjHit.provider,
            reason: gjHit.reason,
          };
          setCached(key, res);
          return res;
        }
      }
    } catch {
      // Non-fatal: continue cleanly to Exa/Tavily & remaining fallback tiers
    }
  }

  // Tier 3 & 4: Authorized search APIs (Exa/Tavily failover) -> official / ATS / exact LinkedIn /jobs/view/<id>
  if (!input.zeroCreditOnly && getConfiguredSearchProviders().length > 0) {
    try {
      const searchHit = await discoverExactJobUrl({
        companyName: input.companyName,
        title: input.title,
        location: input.location,
        requisitionId: input.requisitionId,
        sourceId: input.sourceId,
        careersUrl: input.careersUrl,
        experienceLevel: input.experienceLevel,
      });
      if (searchHit.status === 'matched' && searchHit.url) {
        const isLi = Boolean(extractExactLinkedInJob(searchHit.url));
        const prio = getApplicationUrlPriority({ applyUrl: searchHit.url, applyUrlKind: 'direct' });
        if (prio < 99) {
          const method: ResolutionMethod = isLi
            ? 'linkedin_exact_job'
            : prio === 2
              ? 'authorized_search_ats'
              : 'authorized_search_official';
          const res: DirectApplyResolutionResult = {
            url: searchHit.url,
            priority: prio,
            method,
            publishable: true,
            cached: searchHit.cached,
            provider: searchHit.provider,
            reason: searchHit.reason,
          };
          setCached(key, res);
          return res;
        }
      }
    } catch {
      // fall through to lower verified tiers
    }
  }

  // Tier 4/5 fallback: Check if originalApplyUrl is an exact LinkedIn /jobs/view/<id> or verified employer form
  if (input.originalApplyUrl && input.originalApplyUrl.trim()) {
    const prio = getApplicationUrlPriority({ applyUrl: input.originalApplyUrl, applyUrlKind: 'direct' });
    if (prio === 4 || prio === 5) {
      const res: DirectApplyResolutionResult = {
        url: input.originalApplyUrl.trim(),
        priority: prio,
        method: prio === 4 ? 'linkedin_exact_job' : 'verified_form',
        publishable: true,
        cached: false,
        provider: prio === 4 ? 'linkedin' : 'form',
        reason: prio === 4 ? 'Verified exact LinkedIn job posting' : 'Verified employer recruitment form',
      };
      setCached(key, res);
      return res;
    }
  }

  // Tier 6: Verified public HR recruitment email / phone from description text
  if (input.descriptionText && input.descriptionText.trim()) {
    const emails = extractRecruitmentEmails(input.descriptionText);
    const phones = extractRecruitmentPhones(input.descriptionText);
    if (emails.length > 0 || phones.length > 0) {
      const ch = resolveApplicationChannel({
        recruitmentEmail: emails[0] ?? null,
        recruitmentPhone: phones[0] ?? null,
      });
      if (ch.shouldPublish && ch.url) {
        const res: DirectApplyResolutionResult = {
          url: ch.url,
          priority: 6,
          method: 'verified_public_contact',
          publishable: true,
          cached: false,
          provider: 'public_contact',
          reason: 'Verified publicly listed recruitment email/phone',
        };
        setCached(key, res);
        return res;
      }
    }
  }

  // Unresolved -> skip publicly and retain privately for automatic retry
  const miss: DirectApplyResolutionResult = {
    url: null,
    priority: 99,
    method: 'unresolved',
    publishable: false,
    cached: false,
    provider: null,
    reason: 'No verified official, ATS, LinkedIn exact job, form, or public HR contact found',
  };
  setCached(key, miss);
  return miss;
}

export function _clearDirectApplyEngineCacheForTest(): void {
  resolutionCache.clear();
}
