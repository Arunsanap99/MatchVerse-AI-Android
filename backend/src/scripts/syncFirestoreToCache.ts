import 'dotenv/config';
import { firestoreQuota, isFirestoreConfigured, runFirestoreQuery } from '../lib/firestore.js';
import {
  flushPersistentCatalogCacheToSupabase,
  getPersistentCatalogCacheStats,
  hydratePersistentCatalogCacheFromSupabase,
  recordRecentlySavedFirebaseJobs,
} from '../services/catalog/persistentCatalogCache.js';
import { DAY_MS, MAX_JOB_AGE_DAYS, isJobWithinFreshnessWindow } from '../services/catalog/jobFreshness.js';

/**
 * Quota-safe one-shot sync that mirrors published fresh Firestore jobs into
 * Supabase `public.mv_catalog_cache` so they remain visible across Home, Jobs,
 * Search, and Recently Added even when Firestore daily reads are exhausted.
 *
 * Refuses to run when Firestore daily reads >= 75% or remote quota is exhausted.
 */
async function main() {
  if (!isFirestoreConfigured()) {
    throw new Error('Firestore is not configured.');
  }
  const snap = firestoreQuota.snapshot();
  if (firestoreQuota.isRemoteExhausted() || snap.throttled || (snap.readLimit > 0 && snap.reads / snap.readLimit >= 0.75)) {
    console.log(
      'SKIPPED_QUOTA_GUARD',
      JSON.stringify({
        reads: snap.reads,
        readLimit: snap.readLimit,
        readPct: snap.readPct,
        remoteQuotaExhausted: snap.remoteQuotaExhausted,
      }),
    );
    return;
  }

  await hydratePersistentCatalogCacheFromSupabase(true);
  const maxReads = Math.max(100, Math.min(2000, Number(process.env.SYNC_CACHE_MAX_DOCS ?? 1000)));
  const cutoffIso = new Date(Date.now() - MAX_JOB_AGE_DAYS * DAY_MS).toISOString();

  const docs = await runFirestoreQuery<Record<string, unknown>>(
    {
      from: [{ collectionId: 'jobs' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'published' } } },
            { fieldFilter: { field: { fieldPath: 'first_discovered_at' }, op: 'GREATER_THAN_OR_EQUAL', value: { stringValue: cutoffIso } } },
          ],
        },
      },
      select: {
        fields: [
          { fieldPath: 'id' },
          { fieldPath: 'title' },
          { fieldPath: 'company_id' },
          { fieldPath: 'company_name' },
          { fieldPath: 'company_logo_url' },
          { fieldPath: 'location' },
          { fieldPath: 'country' },
          { fieldPath: 'remote' },
          { fieldPath: 'employment_type' },
          { fieldPath: 'experience_level' },
          { fieldPath: 'salary_text' },
          { fieldPath: 'apply_url' },
          { fieldPath: 'apply_url_kind' },
          { fieldPath: 'job_details_url' },
          { fieldPath: 'source_id' },
          { fieldPath: 'skills' },
          { fieldPath: 'posted_at' },
          { fieldPath: 'first_discovered_at' },
          { fieldPath: 'expires_at' },
        ],
      },
      limit: maxReads,
    },
    maxReads,
  );

  const nowMs = Date.now();
  const cards = docs
    .map((d) => d.data)
    .filter((j) => {
      if (!j || typeof j.id !== 'string') return false;
      if (j.apply_url_kind && j.apply_url_kind !== 'direct') return false;
      if (typeof j.expires_at === 'string' && Date.parse(j.expires_at) <= nowMs) return false;
      return isJobWithinFreshnessWindow(
        typeof j.posted_at === 'string' ? j.posted_at : null,
        typeof j.first_discovered_at === 'string' ? j.first_discovered_at : null,
        nowMs,
      );
    })
    .map((j) => ({
      id: j.id,
      title: j.title,
      companyId: j.company_id ?? null,
      companyName: j.company_name,
      companyLogoUrl: j.company_logo_url ?? null,
      location: j.location ?? null,
      country: j.country ?? null,
      remote: Boolean(j.remote),
      employmentType: j.employment_type ?? null,
      experienceLevel: j.experience_level ?? null,
      salaryText: j.salary_text ?? null,
      applyUrl: j.apply_url ?? null,
      applyUrlKind: j.apply_url_kind ?? 'direct',
      jobDetailsUrl: j.job_details_url ?? null,
      source: j.source_id ?? null,
      sourceId: j.source_id ?? null,
      skills: Array.isArray(j.skills) ? j.skills : [],
      postedAt: j.posted_at ?? null,
      firstDiscoveredAt: j.first_discovered_at ?? null,
      expiresAt: j.expires_at ?? null,
    }));

  recordRecentlySavedFirebaseJobs(cards);
  const flushed = await flushPersistentCatalogCacheToSupabase();
  console.log(
    'SYNC_COMPLETE',
    JSON.stringify({
      fetchedDocs: docs.length,
      eligibleFreshCards: cards.length,
      flushed,
      stats: getPersistentCatalogCacheStats(),
    }),
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
