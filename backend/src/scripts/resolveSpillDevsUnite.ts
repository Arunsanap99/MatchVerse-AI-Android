import 'dotenv/config';
import { getSupabaseAdminClient } from '../lib/supabase.js';
import { resolveViaLiveVerifiedAtsBoards } from '../services/ingestion/devsuniteResolver.js';
import { discoverExactJobUrl, getConfiguredSearchProviders } from '../services/ingestion/exactJobSearch.js';
import {
  extractRecruitmentEmails,
  extractRecruitmentPhones,
  resolveApplicationChannel,
} from '../services/jobDiscovery/companyContactExtractor.js';
import {
  flushPersistentCatalogCacheToSupabase,
  getPersistentCatalogCacheStats,
  hydratePersistentCatalogCacheFromSupabase,
  recordRecentlySavedFirebaseJobs,
} from '../services/catalog/persistentCatalogCache.js';

/**
 * Resolves draft DevsUnite jobs trapped in `firestore_spill_queue` using:
 *   1. Verified live ATS boards (devsuniteResolver.ts)
 *   2. Configured API search keys (Tavily / Exa / etc. via discoverExactJobUrl)
 *   3. Exact canonical LinkedIn `/jobs/view/` fallback
 *   4. Verified publicly listed HR email / phone from description text
 *
 * Updates resolved rows in `firestore_spill_queue` to status='published' & apply_url_kind='direct'
 * and mirrors them immediately into `public.mv_catalog_cache` (zero Firestore quota burned).
 *
 * Usage: npx tsx src/scripts/resolveSpillDevsUnite.ts [limit]
 */
async function main() {
  const limit = Math.max(1, Math.min(200, Number(process.argv[2] ?? 81)));
  const providers = getConfiguredSearchProviders();
  console.log('SEARCH_PROVIDERS', JSON.stringify(providers));

  const sb = getSupabaseAdminClient();
  if (!sb) throw new Error('Supabase admin client is not configured.');

  const { data: rows, error } = await sb
    .from('firestore_spill_queue')
    .select('id, source_id, payload, created_at')
    .eq('status', 'pending')
    .eq('source_id', 'devsunite')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) throw new Error(`Failed reading DevsUnite spill queue: ${error.message}`);

  await hydratePersistentCatalogCacheFromSupabase(true);

  let resolvedAts = 0;
  let resolvedApi = 0;
  let resolvedLinkedin = 0;
  let resolvedContact = 0;
  let unresolved = 0;
  let hrEmailCount = 0;
  let hrPhoneCount = 0;

  const publishedCards: Array<Record<string, unknown>> = [];
  const results: Array<Record<string, unknown>> = [];

  for (const row of rows ?? []) {
    const p = (row.payload ?? {}) as Record<string, unknown>;
    const jobId = typeof p.id === 'string' ? p.id : '';
    const companyName = typeof p.company_name === 'string' ? p.company_name.trim() : '';
    const title = typeof p.title === 'string' ? p.title.trim() : '';
    const location = typeof p.location === 'string' ? p.location.trim() : null;
    const desc = typeof p.description_text === 'string' ? p.description_text : '';
    if (!jobId || !companyName || !title) continue;

    // Extract any genuine publicly listed HR email & phone from the job description
    const emails = extractRecruitmentEmails(desc);
    const phones = extractRecruitmentPhones(desc);
    if (emails.length > 0) hrEmailCount++;
    if (phones.length > 0) hrPhoneCount++;

    if (p.status === 'published' && p.apply_url_kind === 'direct' && typeof p.apply_url === 'string') {
      continue;
    }

    let finalUrl: string | null = null;
    let via = 'unresolved';
    let destType = 'unresolved';

    // Priority 1: Live verified ATS boards
    try {
      const atsHit = await resolveViaLiveVerifiedAtsBoards(companyName, title, location);
      if (atsHit?.applyUrl) {
        finalUrl = atsHit.applyUrl;
        via = `ats:${atsHit.provider}`;
        destType = 'official_ats_apply';
        resolvedAts++;
      }
    } catch {
      // continue to API search
    }

    // Priority 2 & 3: Configured API keys (Tavily/Exa) -> Official / ATS / Exact LinkedIn /jobs/view/
    if (!finalUrl && providers.length > 0) {
      try {
        const searchHit = await discoverExactJobUrl({
          companyName,
          title,
          location,
          sourceId: 'devsunite',
          experienceLevel: typeof p.experience_level === 'string' ? p.experience_level : null,
        });
        if (searchHit.status === 'matched' && searchHit.url) {
          finalUrl = searchHit.url;
          via = `${searchHit.provider}:${searchHit.destinationType}`;
          destType = searchHit.destinationType ?? 'official_direct_apply';
          if (searchHit.destinationType === 'linkedin_exact_job') resolvedLinkedin++;
          else resolvedApi++;
        }
      } catch (err) {
        console.warn('SEARCH_ERR', companyName, title, err instanceof Error ? err.message : String(err));
      }
    }

    // Priority 4: Verified public HR email / phone apply channel
    if (!finalUrl && (emails.length > 0 || phones.length > 0)) {
      const ch = resolveApplicationChannel({
        recruitmentEmail: emails[0] ?? null,
        recruitmentPhone: phones[0] ?? null,
      });
      if (ch.shouldPublish && ch.url) {
        finalUrl = ch.url;
        via = 'public_contact';
        destType = 'contact';
        resolvedContact++;
      }
    }

    if (!finalUrl) {
      unresolved++;
      results.push({ id: jobId, companyName, title, via, email: emails[0] ?? null, phone: phones[0] ?? null });
      continue;
    }

    const updatedPayload: Record<string, unknown> = {
      ...p,
      apply_url: finalUrl,
      apply_url_kind: 'direct',
      status: 'published',
      apply_destination_type: destType,
      job_details_url: p.job_details_url ?? p.apply_url ?? null,
    };

    await sb
      .from('firestore_spill_queue')
      .update({ payload: updatedPayload })
      .eq('id', row.id);

    publishedCards.push({
      id: jobId,
      title,
      companyId: p.company_id ?? null,
      companyName,
      companyLogoUrl: p.company_logo_url ?? null,
      companyWebsiteUrl: p.company_website_url ?? null,
      companyCareersUrl: p.company_careers_url ?? null,
      location: p.location ?? null,
      country: p.country ?? null,
      remote: Boolean(p.remote),
      employmentType: p.employment_type ?? null,
      experienceLevel: p.experience_level ?? null,
      salaryText: p.salary_text ?? null,
      descriptionText: desc || null,
      recruitmentEmail: emails[0] ?? null,
      recruitmentPhone: phones[0] ?? null,
      applyUrl: finalUrl,
      applyUrlKind: 'direct',
      jobDetailsUrl: updatedPayload.job_details_url ?? null,
      source: 'devsunite',
      sourceId: 'devsunite',
      skills: Array.isArray(p.skills) ? p.skills : [],
      postedAt: p.posted_at ?? null,
      firstDiscoveredAt: p.first_discovered_at ?? row.created_at,
      expiresAt: p.expires_at ?? null,
    });

    results.push({ id: jobId, companyName, title, via, url: finalUrl, email: emails[0] ?? null, phone: phones[0] ?? null });
  }

  let flushed = false;
  if (publishedCards.length > 0) {
    recordRecentlySavedFirebaseJobs(publishedCards);
    flushed = await flushPersistentCatalogCacheToSupabase();
  }

  console.log(
    'DEVSUNITE_RESOLVE_DONE',
    JSON.stringify(
      {
        scanned: rows?.length ?? 0,
        resolvedAts,
        resolvedApi,
        resolvedLinkedin,
        resolvedContact,
        totalPublished: publishedCards.length,
        unresolved,
        hrEmailCount,
        hrPhoneCount,
        flushed,
        stats: getPersistentCatalogCacheStats(),
        results,
      },
      null,
      2,
    ),
  );
}

main().catch((err) => {
  console.error('DEVSUNITE_RESOLVE_FAILED', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
