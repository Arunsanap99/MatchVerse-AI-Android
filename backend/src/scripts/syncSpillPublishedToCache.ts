import 'dotenv/config';
import { getSupabaseAdminClient } from '../lib/supabase.js';
import {
  flushPersistentCatalogCacheToSupabase,
  getPersistentCatalogCacheStats,
  hydratePersistentCatalogCacheFromSupabase,
  recordRecentlySavedFirebaseJobs,
} from '../services/catalog/persistentCatalogCache.js';
import { DAY_MS, MAX_JOB_AGE_DAYS, isJobWithinFreshnessWindow } from '../services/catalog/jobFreshness.js';

/**
 * Zero-Firestore-quota sync: mirrors verified published+direct jobs that are
 * durably waiting in Supabase `firestore_spill_queue` into `public.mv_catalog_cache`
 * so newly scraped jobs (like HireDoor) appear immediately on Android Home, Jobs,
 * Search, and Recently Added even while Firestore daily quota is exhausted.
 *
 * Usage:
 *   npx tsx src/scripts/syncSpillPublishedToCache.ts [source_id...]
 */
async function main() {
  const sb = getSupabaseAdminClient();
  if (!sb) throw new Error('Supabase admin client is not configured.');

  const sourceArgs = process.argv.slice(2).map((s) => s.trim().toLowerCase()).filter(Boolean);
  const sources = sourceArgs.length > 0 ? sourceArgs : ['hiredoor', 'devsunite'];

  await hydratePersistentCatalogCacheFromSupabase(true);

  let query = sb
    .from('firestore_spill_queue')
    .select('id, source_id, payload, created_at')
    .eq('status', 'pending')
    .in('source_id', sources)
    .order('created_at', { ascending: false })
    .limit(500);

  const { data: rows, error } = await query;
  if (error) throw new Error(`Failed reading firestore_spill_queue: ${error.message}`);

  const nowMs = Date.now();
  const minDiscoveredMs = nowMs - MAX_JOB_AGE_DAYS * DAY_MS;
  const candidates: Array<Record<string, unknown>> = [];

  for (const row of rows ?? []) {
    const p = (row.payload ?? {}) as Record<string, unknown>;
    const id = typeof p.id === 'string' ? p.id : '';
    if (!id) continue;
    if (p.status !== 'published') continue;
    if (p.apply_url_kind && p.apply_url_kind !== 'direct') continue;
    if (typeof p.apply_url !== 'string' || !p.apply_url.startsWith('http')) continue;
    if (typeof p.expires_at === 'string' && Date.parse(p.expires_at) <= nowMs) continue;
    const discoveredAt = typeof p.first_discovered_at === 'string' ? p.first_discovered_at : row.created_at;
    const postedAt = typeof p.posted_at === 'string' ? p.posted_at : null;
    if (discoveredAt && Date.parse(discoveredAt) < minDiscoveredMs && !postedAt) continue;
    if (!isJobWithinFreshnessWindow(postedAt, discoveredAt, nowMs)) continue;

    candidates.push({
      id,
      title: p.title ?? '',
      companyId: p.company_id ?? null,
      companyName: p.company_name ?? '',
      companyLogoUrl: p.company_logo_url ?? null,
      companyWebsiteUrl: p.company_website_url ?? null,
      companyCareersUrl: p.company_careers_url ?? null,
      location: p.location ?? null,
      country: p.country ?? null,
      remote: Boolean(p.remote),
      employmentType: p.employment_type ?? null,
      experienceLevel: p.experience_level ?? null,
      salaryText: p.salary_text ?? null,
      descriptionText: p.description_text ?? null,
      recruitmentEmail: p.recruitment_email ?? null,
      recruitmentPhone: p.recruitment_phone ?? null,
      applyUrl: p.apply_url,
      applyUrlKind: p.apply_url_kind ?? 'direct',
      jobDetailsUrl: p.job_details_url ?? null,
      source: p.source_id ?? row.source_id,
      sourceId: p.source_id ?? row.source_id,
      skills: Array.isArray(p.skills) ? p.skills : [],
      postedAt,
      firstDiscoveredAt: discoveredAt,
      expiresAt: p.expires_at ?? null,
    });
  }

  // Enrich verified company logos from public.companies without guessing ATS logos
  const companyIds = [...new Set(candidates.map((c) => c.companyId).filter((v): v is string => typeof v === 'string' && v.length > 0))];
  if (companyIds.length > 0) {
    const { data: compRows } = await sb
      .from('companies')
      .select('id, logo_url, website_url, careers_url')
      .in('id', companyIds);
    const compMap = new Map((compRows ?? []).map((c) => [c.id as string, c]));
    for (const c of candidates) {
      if (typeof c.companyId !== 'string') continue;
      const meta = compMap.get(c.companyId);
      if (!meta) continue;
      if (!c.companyLogoUrl && typeof meta.logo_url === 'string' && meta.logo_url) c.companyLogoUrl = meta.logo_url;
      if (!c.companyWebsiteUrl && typeof meta.website_url === 'string' && meta.website_url) c.companyWebsiteUrl = meta.website_url;
      if (!c.companyCareersUrl && typeof meta.careers_url === 'string' && meta.careers_url) c.companyCareersUrl = meta.careers_url;
    }
  }

  recordRecentlySavedFirebaseJobs(candidates);
  const flushed = await flushPersistentCatalogCacheToSupabase();
  console.log(
    'SPILL_CACHE_SYNC_DONE',
    JSON.stringify({
      sources,
      scannedSpillRows: rows?.length ?? 0,
      addedPublishedDirect: candidates.length,
      flushed,
      stats: getPersistentCatalogCacheStats(),
      sampleIds: candidates.slice(0, 10).map((c) => ({ id: c.id, source: c.sourceId, company: c.companyName, title: c.title })),
    }, null, 2),
  );
}

main().catch((err) => {
  console.error('SPILL_CACHE_SYNC_FAILED', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
