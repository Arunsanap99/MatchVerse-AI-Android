export const MAX_JOB_AGE_DAYS = 30;
export const DAY_MS = 86_400_000;
export const MAX_JOB_AGE_MS = MAX_JOB_AGE_DAYS * DAY_MS;

export type FreshnessBucket = 'today' | '24h' | '7d' | '30d' | 'stale';
export type PostedDateSource = 'employer' | 'discovered';

function parseTs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Resolves the authoritative age date for the 30-day freshness window:
 * uses original employer `posted_at` when available, otherwise falls back
 * to immutable `first_discovered_at` and labels the source honestly.
 */
export function resolveFreshnessTimestamp(
  postedAt: string | null | undefined,
  firstDiscoveredAt: string | null | undefined,
): { timestampMs: number | null; iso: string | null; source: PostedDateSource } {
  const postedMs = parseTs(postedAt);
  if (postedMs !== null) {
    return { timestampMs: postedMs, iso: postedAt ?? null, source: 'employer' };
  }
  const discMs = parseTs(firstDiscoveredAt);
  if (discMs !== null) {
    return { timestampMs: discMs, iso: firstDiscoveredAt ?? null, source: 'discovered' };
  }
  return { timestampMs: null, iso: null, source: 'discovered' };
}

export function isJobWithinFreshnessWindow(
  postedAt: string | null | undefined,
  firstDiscoveredAt: string | null | undefined,
  nowMs = Date.now(),
  maxAgeDays = MAX_JOB_AGE_DAYS,
): boolean {
  const { timestampMs } = resolveFreshnessTimestamp(postedAt, firstDiscoveredAt);
  if (timestampMs === null) return false;
  return timestampMs >= nowMs - maxAgeDays * DAY_MS;
}

export function getFreshnessBucket(
  postedAt: string | null | undefined,
  firstDiscoveredAt: string | null | undefined,
  nowMs = Date.now(),
): FreshnessBucket {
  const { timestampMs } = resolveFreshnessTimestamp(postedAt, firstDiscoveredAt);
  if (timestampMs === null) return 'stale';
  const ageMs = nowMs - timestampMs;
  if (ageMs > MAX_JOB_AGE_MS) return 'stale';

  const dNow = new Date(nowMs);
  const dJob = new Date(timestampMs);
  const sameUtcDay =
    dNow.getUTCFullYear() === dJob.getUTCFullYear() &&
    dNow.getUTCMonth() === dJob.getUTCMonth() &&
    dNow.getUTCDate() === dJob.getUTCDate();
  if (sameUtcDay || ageMs <= 6 * 3_600_000) return 'today';
  if (ageMs <= DAY_MS) return '24h';
  if (ageMs <= 7 * DAY_MS) return '7d';
  return '30d';
}

export function freshnessBucketRank(bucket: FreshnessBucket): number {
  switch (bucket) {
    case 'today':
      return 0;
    case '24h':
      return 1;
    case '7d':
      return 2;
    case '30d':
      return 3;
    case 'stale':
      return 4;
  }
}

/**
 * Formats user-facing discovery label based on immutable `first_discovered_at`.
 */
export function formatAddedLabel(
  firstDiscoveredAt: string | null | undefined,
  fallbackPostedAt?: string | null,
  nowMs = Date.now(),
): string {
  const discMs = parseTs(firstDiscoveredAt);
  const isFallback = discMs === null;
  const ms = discMs ?? parseTs(fallbackPostedAt);
  if (ms === null) return 'Recently added';

  const prefix = isFallback ? 'Posted' : 'Added';
  const diffMs = Math.max(0, nowMs - ms);
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 5) return `${prefix} just now`;
  if (mins < 60) return `${prefix} ${mins} min ago`;
  const hrs = Math.floor(diffMs / 3_600_000);
  if (hrs === 1) return `${prefix} 1 hour ago`;
  if (hrs < 12) return `${prefix} ${hrs} hours ago`;

  const dNow = new Date(nowMs);
  const dJob = new Date(ms);
  const sameDay =
    dNow.getUTCFullYear() === dJob.getUTCFullYear() &&
    dNow.getUTCMonth() === dJob.getUTCMonth() &&
    dNow.getUTCDate() === dJob.getUTCDate();
  if (sameDay) return `${prefix} Today`;

  const days = Math.floor(diffMs / DAY_MS);
  if (days <= 1) return `${prefix} yesterday`;
  if (days < 30) return `${prefix} ${days} days ago`;
  return `${prefix} ${dJob.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`;
}

/**
 * Preserves immutable timestamps during duplicate scans and enrichment updates.
 */
export function preserveImmutableTimestamps<
  T extends { posted_at?: string | null; first_discovered_at?: string | null; created_at?: string | null },
>(existing: T | null | undefined, incoming: T): { posted_at: string | null; first_discovered_at: string | null } {
  const existingPosted = existing?.posted_at ?? null;
  const existingDiscovered = existing?.first_discovered_at ?? existing?.created_at ?? null;
  return {
    posted_at: existingPosted ?? incoming.posted_at ?? null,
    first_discovered_at: existingDiscovered ?? incoming.first_discovered_at ?? incoming.created_at ?? null,
  };
}
