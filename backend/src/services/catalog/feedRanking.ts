import {
  freshnessBucketRank,
  getFreshnessBucket,
  isJobWithinFreshnessWindow,
} from './jobFreshness.js';
import { isIndiaEligibleLocation } from './catalogProvider.js';
import {
  allocateDiscoverySlots,
  classifyDiscoverySegment,
  discoveryPriorityRank,
} from '../ingestion/discoveryPriority.js';

export const DISCOVERY_FEED_SOURCES = [
  'hiredoor',
  'devsunite',
  'pan_india_discovery',
  'linkedin_public_search',
  'talentd',
  'freshershunt',
  'freshersvoice',
  'weekday',
] as const;

const TRACKING_QUERY_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'gh_src',
  'ref',
  'referrer',
  'source',
  'src',
  'trk',
  'trkinfo',
  'fbclid',
  'gclid',
  'mc_cid',
  'mc_eid',
]);

/**
 * Normalizes an apply URL for deduplication while PRESERVING job-identifying query
 * parameters (e.g. `?id=`, `?gh_jid=`, `?jobId=`, `?req=`, `?jk=`, `?ashby_jid=`).
 * Only strips known marketing/tracking params and fragments.
 */
export function canonicalJobUrlForDedup(rawUrl: string | null | undefined): string {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  try {
    const u = new URL(rawUrl.trim());
    const kept: Array<[string, string]> = [];
    for (const [k, v] of u.searchParams.entries()) {
      const kl = k.toLowerCase();
      if (kl.startsWith('utm_') || TRACKING_QUERY_PARAMS.has(kl)) continue;
      kept.push([kl, v.trim()]);
    }
    kept.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
    const qs = kept.length ? `?${kept.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')}` : '';
    return `${u.hostname.toLowerCase()}${u.pathname.replace(/\/+$/, '')}${qs}`;
  } catch {
    return rawUrl.split('#')[0].toLowerCase().trim();
  }
}

export function dedupKeyForJobCard(item: Record<string, unknown>): string {
  const apply = canonicalJobUrlForDedup(typeof item.applyUrl === 'string' ? item.applyUrl : '');
  if (apply) return `url::${apply}`;
  const company = typeof item.companyName === 'string' ? item.companyName.toLowerCase().trim() : '';
  const title = typeof item.title === 'string' ? item.title.toLowerCase().trim() : '';
  const loc = typeof item.location === 'string' ? item.location.toLowerCase().trim() : '';
  return `k::${company}::${title}::${loc}`;
}

export function indiaPriorityRank(item: Record<string, unknown>): number {
  if (isIndiaEligibleLocation(String(item.country ?? ''), String(item.location ?? ''))) return 0;
  if (item.remote === true) return 1;
  return 2;
}

/**
 * Prevents large ATS providers (e.g. Greenhouse/SmartRecruiters) from monopolizing
 * the first page while keeping freshness-first, India-first ordering intact.
 *
 * Pass 1: admit up to `maxPerSource` freshest items per source.
 * Pass 2: if `ensureSources` are present in the pool, admit up to `ensurePerSource`
 *         freshest India/remote items from each missing discovery source.
 * Pass 3: fill remaining slots up to `limit` with deferred items in rank order.
 */
export function balanceSourceDiversity(
  sorted: Record<string, unknown>[],
  limit: number,
  options?: {
    maxPerSource?: number;
    ensureSources?: readonly string[];
    ensurePerSource?: number;
  },
): Record<string, unknown>[] {
  if (sorted.length <= 1 || limit <= 0) return sorted.slice(0, Math.max(0, limit));
  const maxPerSource = options?.maxPerSource ?? Math.max(4, Math.ceil(limit * 0.2));
  const ensureSet = new Set(options?.ensureSources ?? []);
  const ensurePerSource = options?.ensurePerSource ?? 2;

  const picked: Record<string, unknown>[] = [];
  const pickedIds = new Set<number>();
  const sourceCounts = new Map<string, number>();

  const getSource = (item: Record<string, unknown>) =>
    typeof item.source === 'string' && item.source.trim() ? item.source.trim().toLowerCase() : 'unknown';

  // Pass 1: freshness-first with per-source cap
  for (let i = 0; i < sorted.length && picked.length < limit; i++) {
    const src = getSource(sorted[i]);
    const count = sourceCounts.get(src) ?? 0;
    if (count < maxPerSource) {
      picked.push(sorted[i]);
      pickedIds.add(i);
      sourceCounts.set(src, count + 1);
    }
  }

  // Pass 2: reserve modest representation for eligible discovery sources present in the pool
  if (ensureSet.size > 0) {
    const toSwapIn: Array<{ idx: number; item: Record<string, unknown> }> = [];
    for (const src of ensureSet) {
      const current = sourceCounts.get(src) ?? 0;
      if (current >= ensurePerSource) continue;
      let needed = ensurePerSource - current;
      for (let i = 0; i < sorted.length && needed > 0; i++) {
        if (pickedIds.has(i)) continue;
        if (getSource(sorted[i]) !== src) continue;
        if (indiaPriorityRank(sorted[i]) > 1) continue; // Only India or remote roles
        toSwapIn.push({ idx: i, item: sorted[i] });
        sourceCounts.set(src, (sourceCounts.get(src) ?? 0) + 1);
        needed--;
      }
    }
    for (const entry of toSwapIn) {
      if (picked.length < limit) {
        picked.push(entry.item);
        pickedIds.add(entry.idx);
        continue;
      }
      // Replace the last slot belonging to the most over-represented source (> ensurePerSource)
      let victimPos = -1;
      let victimCount = 0;
      for (let p = picked.length - 1; p >= 0; p--) {
        const pSrc = getSource(picked[p]);
        if (ensureSet.has(pSrc)) continue;
        const c = sourceCounts.get(pSrc) ?? 0;
        if (c > ensurePerSource && c > victimCount) {
          victimCount = c;
          victimPos = p;
        }
      }
      if (victimPos >= 0) {
        const removedSrc = getSource(picked[victimPos]);
        sourceCounts.set(removedSrc, Math.max(0, (sourceCounts.get(removedSrc) ?? 1) - 1));
        picked[victimPos] = entry.item;
        pickedIds.add(entry.idx);
      }
    }
  }

  // Pass 3: fill any remaining slots by fair round-robin in rank order so no single
  // large ATS provider monopolizes the tail of the first page.
  while (picked.length < limit) {
    let addedInRound = false;
    const roundSources = new Set<string>();
    for (let i = 0; i < sorted.length && picked.length < limit; i++) {
      if (pickedIds.has(i)) continue;
      const src = getSource(sorted[i]);
      if (roundSources.has(src)) continue;
      roundSources.add(src);
      picked.push(sorted[i]);
      pickedIds.add(i);
      sourceCounts.set(src, (sourceCounts.get(src) ?? 0) + 1);
      addedInRound = true;
    }
    if (!addedInRound) break;
  }

  return picked.slice(0, limit);
}

/**
 * Enforces the 80 / 10 / 10 Home recommendation mix while preserving freshness-first order
 * (Today -> 24h -> 7d -> 30d) inside each segment and filling unused slots gracefully.
 */
export function applyDiscoveryPriorityMix(
  sorted: Record<string, unknown>[],
  limit: number,
): Record<string, unknown>[] {
  if (sorted.length <= 1 || limit <= 0) return sorted.slice(0, Math.max(0, limit));
  const quotas = allocateDiscoverySlots(limit);
  const buckets: Record<'indian_tech' | 'indian_non_tech' | 'intl_remote_eligible' | 'other', Record<string, unknown>[]> = {
    indian_tech: [],
    indian_non_tech: [],
    intl_remote_eligible: [],
    other: [],
  };
  for (const item of sorted) {
    buckets[classifyDiscoverySegment(item)].push(item);
  }
  const picked: Record<string, unknown>[] = [];
  const pickedSet = new Set<Record<string, unknown>>();
  const take = (arr: Record<string, unknown>[], count: number) => {
    for (let i = 0; i < arr.length && count > 0 && picked.length < limit; i++) {
      const item = arr[i];
      if (pickedSet.has(item)) continue;
      picked.push(item);
      pickedSet.add(item);
      count--;
    }
  };
  take(buckets.indian_tech, quotas.indian_tech);
  take(buckets.indian_non_tech, quotas.indian_non_tech);
  take(buckets.intl_remote_eligible, quotas.intl_remote_eligible);
  // Fill any remaining slots with the freshest eligible items across segments (Indian tech first)
  if (picked.length < limit) {
    for (const seg of ['indian_tech', 'indian_non_tech', 'intl_remote_eligible', 'other'] as const) {
      take(buckets[seg], limit - picked.length);
      if (picked.length >= limit) break;
    }
  }
  return picked.slice(0, limit);
}

const KNOWN_ATS_HOST_RE =
  /(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|workable\.com|smartrecruiters\.com|myworkdayjobs\.com|rippling\.com|oraclecloud\.com|keka\.com|darwinbox\.(?:in|com)|zohorecruit\.(?:in|com)|turbohire\.co|gupy\.io|bamboohr\.com|breezy\.hr|recruitee\.com|applytojob\.com|pinpointhq\.com|personio\.(?:de|com)|teamtailor\.com|homerun\.co|softgarden\.de|jobscore\.com|join\.com)$/i;

const AGGREGATOR_BLOCK_RE =
  /(^|\.)(devsunite\.com|hiredoor\.in|jobgether\.com|arbeitnow\.|himalayas\.app|jobicy\.com|remotive\.com|remoteok\.com|weworkremotely\.com|workingnomads\.com|jobspresso\.co|nodesk\.co|cryptojobslist\.com|indeed\.com|naukri\.com|internshala\.com|unstop\.com|wellfound\.com|glassdoor\.com|glassdoor\.co\.in|foundit\.in)$/i;

const EXACT_LINKEDIN_RE = /^\/jobs\/view\/(?:[a-z0-9-]+-)?(\d{7,15})\/?$/i;

/**
 * Deterministic application URL priority across all MatchVerse public feeds:
 *   1 = Official employer direct URL
 *   2 = Official ATS URL
 *   4 = Exact canonical LinkedIn /jobs/view/<id> URL
 *   5 = Verified employer recruitment form (Google Forms / forms.gle / Tally / Typeform)
 *   6 = Verified public HR recruitment email/phone (mailto: / tel:)
 *  99 = Missing, unavailable, or aggregator URL (must NEVER appear in public feeds)
 */
const JUNK_TITLE_RE =
  /^(page[_\s-]?title|job[_\s-]?title|untitled|null|undefined|n\/a|none|test|loading\.{0,3}|error|404|not found|job description|careers?|apply now|home|index)$/i;

export function isValidPublicJobTitle(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const clean = raw.trim();
  if (clean.length < 2 || clean.length > 180) return false;
  if (JUNK_TITLE_RE.test(clean)) return false;
  return /[a-zA-Z]/.test(clean);
}

export function getApplicationUrlPriority(item: Record<string, unknown>): number {
  const kind = String(item.applyUrlKind ?? item.apply_url_kind ?? '').toLowerCase();
  if (kind === 'unavailable') return 99;
  const raw = String(item.applyUrl ?? item.apply_url ?? '').trim();
  if (!raw) return 99;
  if (/^(mailto:|tel:)/i.test(raw)) return 6;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return 99;
    if (u.username || u.password || u.port) return 99;
    const host = u.hostname.toLowerCase();
    if (!host.includes('.') || host === 'localhost' || host === 'example.com' || host === 'www.example.com') {
      return 99;
    }
    if ((host === 'linkedin.com' || host.endsWith('.linkedin.com')) && EXACT_LINKEDIN_RE.test(u.pathname)) {
      return 4;
    }
    if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) return 99;
    if (AGGREGATOR_BLOCK_RE.test(host)) return 99;
    if (
      (host === 'docs.google.com' && u.pathname.startsWith('/forms')) ||
      host === 'forms.gle' ||
      host === 'tally.so' ||
      host === 'typeform.com' ||
      host.endsWith('.typeform.com')
    ) {
      return 5;
    }
    if (KNOWN_ATS_HOST_RE.test(host)) return 2;
    return 1;
  } catch {
    return 99;
  }
}

export function mergeAndRankHybridJobs(
  primary: Record<string, unknown>[],
  secondary: Record<string, unknown>[],
  sort: string,
  limit: number,
  options?: {
    indiaFirst?: boolean;
    balanceSources?: boolean;
    applyPriorityMix?: boolean;
    maxPerSource?: number;
    ensureSources?: readonly string[];
    ensurePerSource?: number;
  },
): Record<string, unknown>[] {
  const idToIndex = new Map<string, number>();
  const keyToIndex = new Map<string, number>();
  const merged: Record<string, unknown>[] = [];
  for (const item of [...primary, ...secondary]) {
    if (
      !isJobWithinFreshnessWindow(
        typeof item.postedAt === 'string' ? item.postedAt : null,
        typeof item.firstDiscoveredAt === 'string' ? item.firstDiscoveredAt : null,
      )
    ) {
      continue;
    }
    if (!isValidPublicJobTitle(item.title)) continue;
    const prio = getApplicationUrlPriority(item);
    if (prio >= 99) continue; // Strictly exclude jobs with no valid application method

    const id = typeof item.id === 'string' ? item.id : '';
    const key = dedupKeyForJobCard(item);
    const existingIdx = (id && idToIndex.has(id) ? idToIndex.get(id) : undefined) ?? keyToIndex.get(key);
    if (existingIdx !== undefined) {
      // Automatically upgrade lower-priority application URLs when a better verified URL exists
      const existingPrio = getApplicationUrlPriority(merged[existingIdx]);
      if (prio < existingPrio) {
        merged[existingIdx] = {
          ...merged[existingIdx],
          applyUrl: item.applyUrl,
          applyUrlKind: item.applyUrlKind ?? 'direct',
          applyLabel: item.applyLabel ?? merged[existingIdx].applyLabel,
          jobDetailsUrl: item.jobDetailsUrl ?? merged[existingIdx].jobDetailsUrl,
        };
      }
      continue;
    }
    const nextIdx = merged.length;
    if (id) idToIndex.set(id, nextIdx);
    keyToIndex.set(key, nextIdx);
    merged.push(item);
  }
  merged.sort((a, b) => {
    if (sort === 'company') {
      return String(a.companyName ?? '').localeCompare(String(b.companyName ?? ''));
    }
    if (sort === 'title') {
      return String(a.title ?? '').localeCompare(String(b.title ?? ''));
    }
    if (sort === 'oldest') {
      return (Date.parse(String(a.postedAt ?? '')) || 0) - (Date.parse(String(b.postedAt ?? '')) || 0);
    }
    if (options?.indiaFirst) {
      const rankDiff = options.applyPriorityMix
        ? discoveryPriorityRank(a) - discoveryPriorityRank(b)
        : indiaPriorityRank(a) - indiaPriorityRank(b);
      if (rankDiff !== 0) return rankDiff;
    }
    const bucketA = freshnessBucketRank(
      getFreshnessBucket(
        typeof a.firstDiscoveredAt === 'string' ? a.firstDiscoveredAt : null,
        typeof a.postedAt === 'string' ? a.postedAt : null,
      ),
    );
    const bucketB = freshnessBucketRank(
      getFreshnessBucket(
        typeof b.firstDiscoveredAt === 'string' ? b.firstDiscoveredAt : null,
        typeof b.postedAt === 'string' ? b.postedAt : null,
      ),
    );
    if (bucketA !== bucketB) return bucketA - bucketB;
    const newestA = Date.parse(String(a.firstDiscoveredAt ?? a.postedAt ?? '')) || 0;
    const newestB = Date.parse(String(b.firstDiscoveredAt ?? b.postedAt ?? '')) || 0;
    if (newestA !== newestB) return newestB - newestA;
    return (Date.parse(String(b.postedAt ?? '')) || 0) - (Date.parse(String(a.postedAt ?? '')) || 0);
  });

  if (options?.applyPriorityMix && sort === 'newest') {
    const preBalanced = options.balanceSources
      ? balanceSourceDiversity(merged, merged.length, {
          maxPerSource: options.maxPerSource ?? Math.max(4, Math.ceil(limit * 0.2)),
          ensureSources: options.ensureSources,
          ensurePerSource: options.ensurePerSource,
        })
      : merged;
    return applyDiscoveryPriorityMix(preBalanced, limit);
  }

  if (options?.balanceSources && sort === 'newest') {
    return balanceSourceDiversity(merged, limit, {
      maxPerSource: options.maxPerSource,
      ensureSources: options.ensureSources,
      ensurePerSource: options.ensurePerSource,
    });
  }
  return merged.slice(0, limit);
}
