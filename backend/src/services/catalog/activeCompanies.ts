import { DAY_MS, MAX_JOB_AGE_DAYS } from './jobFreshness.js';

export interface ActiveCompanyJobLike {
  company_id?: string | null;
  companyId?: string | null;
  status?: string | null;
  posted_at?: string | null;
  postedAt?: string | null;
  first_discovered_at?: string | null;
  firstDiscoveredAt?: string | null;
  created_at?: string | null;
  expires_at?: string | null;
  expiresAt?: string | null;
  apply_url_kind?: string | null;
  applyUrlKind?: string | null;
}

/**
 * Computes the set of company IDs that currently have at least one published,
 * direct-apply (or unclassified), non-expired job within the last 30 days.
 * Pure, read-only helper — never mutates company records or marks companies inactive on failure.
 */
export function computeActiveCompanyIds(
  jobs: ActiveCompanyJobLike[],
  nowMs = Date.now(),
  maxAgeDays = MAX_JOB_AGE_DAYS,
): Set<string> {
  const cutoffMs = nowMs - maxAgeDays * DAY_MS;
  const active = new Set<string>();
  for (const j of jobs) {
    const companyId = j.company_id ?? j.companyId ?? null;
    if (!companyId) continue;
    if (j.status && j.status !== 'published') continue;
    const kind = j.apply_url_kind ?? j.applyUrlKind ?? null;
    if (kind === 'listing' || kind === 'unavailable') continue;

    const expRaw = j.expires_at ?? j.expiresAt ?? null;
    if (typeof expRaw === 'string' && expRaw.trim()) {
      const expMs = Date.parse(expRaw);
      if (Number.isFinite(expMs) && expMs <= nowMs) continue;
    }

    const postedRaw = j.posted_at ?? j.postedAt ?? null;
    const discRaw = j.first_discovered_at ?? j.firstDiscoveredAt ?? j.created_at ?? null;
    const ageRaw = postedRaw && Number.isFinite(Date.parse(postedRaw)) ? postedRaw : discRaw;
    if (!ageRaw) continue;
    const ageMs = Date.parse(ageRaw);
    if (!Number.isFinite(ageMs) || ageMs < cutoffMs) continue;

    active.add(String(companyId));
  }
  return active;
}

export function filterActiveCompanies<T extends { id: string }>(
  companies: T[],
  activeCompanyIds: Set<string>,
): T[] {
  return companies.filter((c) => activeCompanyIds.has(c.id));
}
