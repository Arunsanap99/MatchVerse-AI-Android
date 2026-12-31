import { firestoreQuota, isFirestoreConfigured, runFirestoreQuery, updateFirestoreDoc } from '../../lib/firestore.js';
import { getSupabaseAdminClient } from '../../lib/supabase.js';
import { clearFirestoreCatalogCache } from '../catalog/catalogProvider.js';
import type { FirestoreCompanyRecord } from '../catalog/catalogSchema.js';
import { extractVerifiedDomain, isRasterLogoUrl } from '../companyBrand.js';
import { findCompanyLogo, isValidCompanyLogo } from '../jobDiscovery/index.js';
import { extractEmployerDomainFromUrl } from './companyLogos.js';
import { isValidCompanyLogoUrl } from './validator.js';

export interface AutoLogoFinderState {
  status: 'idle' | 'running' | 'completed' | 'quota_blocked' | 'pending_retry' | 'failed' | 'stopped';
  quotaBlocked: boolean;
  running: boolean;
  cancelRequested: boolean;
  provider: 'firebase' | 'supabase' | 'none';
  startedAt: string | null;
  finishedAt: string | null;
  scanned: number;
  updated: number;
  skippedNoDomain: number;
  failed: number;
  lastError: string | null;
  lastSamples: Array<{ name: string; domain: string; logoSource: string; verifiedAt: string }>;
}

const state: AutoLogoFinderState = {
  status: 'idle',
  quotaBlocked: false,
  running: false,
  cancelRequested: false,
  provider: 'none',
  startedAt: null,
  finishedAt: null,
  scanned: 0,
  updated: 0,
  skippedNoDomain: 0,
  failed: 0,
  lastError: null,
  lastSamples: [],
};

export function getAutoLogoFinderStatus(): AutoLogoFinderState {
  return { ...state, lastSamples: [...state.lastSamples] };
}

export function stopAutoLogoFinder(): { stopped: boolean; status: AutoLogoFinderState } {
  if (state.running) {
    state.cancelRequested = true;
    return { stopped: true, status: getAutoLogoFinderStatus() };
  }
  return { stopped: false, status: getAutoLogoFinderStatus() };
}

function isNeedsLogo(logoUrl: string | null | undefined): boolean {
  if (!logoUrl || !logoUrl.trim()) return true;
  if (/hiredoor|clearbit/i.test(logoUrl)) return true;
  return false;
}

/**
 * Starts a background, quota-aware, cancelable official logo discovery run.
 * Writes verified logos + provenance + verification timestamps directly to Firebase `companies`
 * (primary in hybrid mode), preserving all existing verified logos and historical Supabase data.
 */
export function startAutoLogoFinder(options?: { batchSize?: number; maxCompanies?: number; concurrency?: number }): {
  started: boolean;
  reason?: string;
  status: AutoLogoFinderState;
} {
  if (state.running) {
    return { started: false, reason: 'already_running', status: getAutoLogoFinderStatus() };
  }
  const useFirestore = isFirestoreConfigured();
  const admin = getSupabaseAdminClient();
  if (!useFirestore && !admin) {
    return { started: false, reason: 'storage_unavailable', status: getAutoLogoFinderStatus() };
  }
  if (useFirestore) {
    const qSnap = firestoreQuota.snapshot();
    if (firestoreQuota.isRemoteExhausted() || qSnap.throttled) {
      state.status = 'quota_blocked';
      state.quotaBlocked = true;
      state.running = false;
      state.provider = 'firebase';
      state.finishedAt = new Date().toISOString();
      state.lastError = `Firestore daily quota exhausted (${qSnap.reads}/${qSnap.readLimit} reads). Pending retry after quota reset.`;
      return { started: false, reason: 'quota_blocked', status: getAutoLogoFinderStatus() };
    }
  }

  const batchSize = Math.min(200, Math.max(10, options?.batchSize ?? 80));
  const maxCompanies = Math.min(5_000, Math.max(1, options?.maxCompanies ?? 120));
  const concurrency = Math.min(12, Math.max(1, options?.concurrency ?? 6));

  state.status = 'running';
  state.quotaBlocked = false;
  state.running = true;
  state.cancelRequested = false;
  state.provider = useFirestore ? 'firebase' : 'supabase';
  state.startedAt = new Date().toISOString();
  state.finishedAt = null;
  state.scanned = 0;
  state.updated = 0;
  state.skippedNoDomain = 0;
  state.failed = 0;
  state.lastError = null;
  state.lastSamples = [];

  void (async () => {
    try {
      if (useFirestore) {
        // Cursor-paginated Firestore scan (startAt/name_lower) across all companies — quota-aware.
        let cursorName: string | null = null;
        while (state.scanned < maxCompanies && !state.cancelRequested) {
          const pageLimit = Math.min(batchSize, 100);
          const docs: Array<{ id: string; data: FirestoreCompanyRecord }> = await runFirestoreQuery<FirestoreCompanyRecord>(
            {
              from: [{ collectionId: 'companies' }],
              orderBy: [{ field: { fieldPath: 'name_lower' }, direction: 'ASCENDING' }],
              ...(cursorName !== null
                ? { startAt: { values: [{ stringValue: cursorName }], before: false } }
                : {}),
              limit: pageLimit,
            },
            pageLimit,
          );
          if (!docs.length) break;
          const lastName: string = docs[docs.length - 1].data.name_lower ?? '';
          if (lastName === cursorName) break;
          cursorName = lastName;

          const candidates = docs
            .map((d) => ({ ...d.data, id: d.id }))
            .filter((c) => isNeedsLogo(c.logo_url))
            .slice(0, Math.max(0, maxCompanies - state.scanned));

          let idx = 0;
          const worker = async () => {
            while (!state.cancelRequested) {
              const cur = idx++;
              if (cur >= candidates.length) break;
              const c = candidates[cur];
              state.scanned++;
              const domain =
                extractVerifiedDomain(c.website) ??
                extractEmployerDomainFromUrl(c.careers_url) ??
                (c.domain && !/hiredoor|clearbit/i.test(c.domain) ? c.domain : null);

              try {
                const found = await findCompanyLogo({
                  name: c.name,
                  slug: c.slug,
                  website: c.website ?? (domain ? `https://${domain}` : null),
                  rejectSvgForMobile: true,
                });
                if (
                  !found ||
                  /hiredoor|clearbit/i.test(found.url) ||
                  !isValidCompanyLogo(found.url) ||
                  !isRasterLogoUrl(found.url) ||
                  !isValidCompanyLogoUrl(found.url)
                ) {
                  state.skippedNoDomain++;
                  continue;
                }
                const patch: Record<string, unknown> = {
                  logo_url: found.url,
                  logo_source: found.source,
                  logo_verified_at: found.verifiedAt,
                  updated_at: found.verifiedAt,
                  ...(found.attribution ? { logo_attribution: found.attribution } : {}),
                };
                if (!c.website && domain) patch.website = `https://${domain}`;
                await updateFirestoreDoc('companies', c.id, patch);
                state.updated++;
                if (state.lastSamples.length < 15) {
                  state.lastSamples.push({
                    name: c.name,
                    domain: domain ?? '',
                    logoSource: found.source,
                    verifiedAt: found.verifiedAt,
                  });
                }
              } catch (err) {
                state.failed++;
                state.lastError = err instanceof Error ? err.message : String(err);
                if (/QUOTA_EXCEEDED|RESOURCE_EXHAUSTED|\b429\b/i.test(state.lastError)) {
                  state.quotaBlocked = true;
                  state.status = 'quota_blocked';
                  state.cancelRequested = true;
                  break;
                }
              }
            }
          };
          if (candidates.length) {
            await Promise.all(Array.from({ length: Math.min(concurrency, candidates.length) }, () => worker()));
          }
          if (docs.length < pageLimit) break;
        }
        clearFirestoreCatalogCache();
        return;
      }

      // Legacy Supabase fallback (only when Firestore is not configured)
      let lastId: string | null = null;
      while (state.scanned < maxCompanies && !state.cancelRequested && admin) {
        const limit = Math.min(batchSize, maxCompanies - state.scanned);
        let query = admin
          .from('companies')
          .select('id, name, slug, website, careers_url, logo_url')
          .is('logo_url', null)
          .order('id', { ascending: true })
          .limit(limit);
        if (lastId) query = query.gt('id', lastId);
        const { data: rows, error } = await query;
        if (error) {
          state.lastError = error.message;
          break;
        }
        if (!rows?.length) break;
        lastId = String(rows[rows.length - 1].id);
        for (const r of rows) {
          if (state.cancelRequested) break;
          state.scanned++;
          const domain = extractEmployerDomainFromUrl(r.website) ?? extractEmployerDomainFromUrl(r.careers_url);
          try {
            const found = await findCompanyLogo({
              name: String(r.name ?? ''),
              slug: String(r.slug ?? ''),
              website: r.website ? String(r.website) : domain ? `https://${domain}` : null,
              rejectSvgForMobile: true,
            });
            if (!found || !isValidCompanyLogoUrl(found.url) || !isRasterLogoUrl(found.url)) {
              state.skippedNoDomain++;
              continue;
            }
            const { error: upErr } = await admin
              .from('companies')
              .update({
                logo_url: found.url,
                logo_source: found.source,
                metadata_updated_at: found.verifiedAt,
              })
              .eq('id', r.id);
            if (upErr) state.failed++;
            else state.updated++;
          } catch {
            state.failed++;
          }
        }
        if (rows.length < limit) break;
      }
    } catch (err) {
      state.lastError = err instanceof Error ? err.message : String(err);
      if (/QUOTA_EXCEEDED|RESOURCE_EXHAUSTED|\b429\b/i.test(state.lastError)) {
        state.quotaBlocked = true;
        state.status = 'quota_blocked';
      } else {
        state.status = 'failed';
      }
    } finally {
      state.running = false;
      state.finishedAt = new Date().toISOString();
      if (state.status === 'running') {
        if (state.quotaBlocked) state.status = 'quota_blocked';
        else if (state.cancelRequested) state.status = 'stopped';
        else if (state.lastError && state.updated === 0) state.status = 'failed';
        else state.status = 'completed';
      }
    }
  })();

  return { started: true, status: getAutoLogoFinderStatus() };
}
