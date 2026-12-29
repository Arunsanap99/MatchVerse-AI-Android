import { getSupabaseAdminClient } from '../../lib/supabase.js';
import { findCompanyLogo, isValidCompanyLogo } from '../jobDiscovery/index.js';
import { extractVerifiedDomain, isRasterLogoUrl } from '../companyBrand.js';
import { extractEmployerDomainFromUrl } from './companyLogos.js';
import { isValidCompanyLogoUrl } from './validator.js';

export interface AutoLogoFinderState {
  running: boolean;
  cancelRequested: boolean;
  startedAt: string | null;
  finishedAt: string | null;
  scanned: number;
  updated: number;
  skippedNoDomain: number;
  failed: number;
  lastError: string | null;
  lastSamples: Array<{ name: string; domain: string; logoSource: string }>;
}

const state: AutoLogoFinderState = {
  running: false,
  cancelRequested: false,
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

/**
 * Starts a background, rate-limited, cancelable missing-logo discovery run against Supabase `companies`.
 * Uses ONLY verified employer domains, Wikidata SPARQL, and official website JSON-LD Organization metadata.
 * Never scrapes Bing/search engines, never uses deprecated Clearbit, and never guesses domains from company names.
 */
export function startAutoLogoFinder(options?: { batchSize?: number; maxCompanies?: number }): {
  started: boolean;
  reason?: string;
  status: AutoLogoFinderState;
} {
  if (state.running) {
    return { started: false, reason: 'already_running', status: getAutoLogoFinderStatus() };
  }
  const admin = getSupabaseAdminClient();
  if (!admin) {
    return { started: false, reason: 'supabase_admin_unavailable', status: getAutoLogoFinderStatus() };
  }

  const batchSize = Math.min(100, Math.max(10, options?.batchSize ?? 50));
  const maxCompanies = Math.min(2000, Math.max(1, options?.maxCompanies ?? 200));

  state.running = true;
  state.cancelRequested = false;
  state.startedAt = new Date().toISOString();
  state.finishedAt = null;
  state.scanned = 0;
  state.updated = 0;
  state.skippedNoDomain = 0;
  state.failed = 0;
  state.lastError = null;
  state.lastSamples = [];

  void (async () => {
    let lastId: string | null = null;
    try {
      while (state.scanned < maxCompanies && !state.cancelRequested) {
        const limit = Math.min(batchSize, maxCompanies - state.scanned);
        let query = admin
          .from('companies')
          .select('id, name, slug, website, careers_url, logo_url, description, headquarters, industry, founded_year, employee_size, company_type, linkedin_url, verified')
          .or('logo_url.is.null,logo_url.eq.,logo_url.ilike.%hiredoor%')
          .order('id', { ascending: true })
          .limit(limit);
        if (lastId) query = query.gt('id', lastId);

        const { data: rows, error } = await query;
        if (error) {
          state.lastError = error.message;
          break;
        }
        if (!rows || rows.length === 0) break;
        lastId = String(rows[rows.length - 1].id);

        const needDomainIds = rows
          .filter((r) => !extractVerifiedDomain(r.website) && !extractEmployerDomainFromUrl(r.careers_url))
          .map((r) => String(r.id));
        const domainFromJobs = new Map<string, string>();
        if (needDomainIds.length > 0) {
          const { data: jobRows } = await admin
            .from('jobs')
            .select('company_id, apply_url')
            .in('company_id', needDomainIds)
            .eq('status', 'published')
            .limit(needDomainIds.length * 3);
          for (const j of jobRows ?? []) {
            const cid = j.company_id ? String(j.company_id) : '';
            if (!cid || domainFromJobs.has(cid)) continue;
            const d = extractEmployerDomainFromUrl(j.apply_url);
            if (d) domainFromJobs.set(cid, d);
          }
        }

        for (const r of rows) {
          if (state.cancelRequested) break;
          state.scanned++;
          const id = String(r.id);
          const inferredDomain =
            extractEmployerDomainFromUrl(r.website) ??
            extractEmployerDomainFromUrl(r.careers_url) ??
            domainFromJobs.get(id) ??
            null;

          try {
            const found = await findCompanyLogo({
              name: String(r.name ?? ''),
              slug: String(r.slug ?? ''),
              website: r.website ? String(r.website) : inferredDomain ? `https://${inferredDomain}` : null,
              preferWebp: true,
              rejectSvgForMobile: true,
            });
            const chosenLogo = found?.url ?? null;
            const logoSource = found ? `allotemetech:${found.source}` : '';
            const verifiedDomain =
              extractVerifiedDomain(r.website ? String(r.website) : null) ??
              inferredDomain ??
              String(r.slug ?? '');

            if (
              !chosenLogo ||
              /hiredoor/i.test(chosenLogo) ||
              !isValidCompanyLogo(chosenLogo) ||
              !isRasterLogoUrl(chosenLogo) ||
              !isValidCompanyLogoUrl(chosenLogo)
            ) {
              state.skippedNoDomain++;
              continue;
            }

            console.log(`[jobDiscovery.logoFinder] ${r.name} -> ${found.source} (${found.format})`);

            const nowIso = new Date().toISOString();
            const patch: Record<string, unknown> = {
              logo_url: chosenLogo,
              logo_source: logoSource,
              metadata_updated_at: nowIso,
            };
            if (!r.website && inferredDomain) patch.website = `https://${inferredDomain}`;

            const { error: upErr } = await admin
              .from('companies')
              .update(patch)
              .eq('id', id)
              .or('logo_url.is.null,logo_url.eq.,logo_url.ilike.%hiredoor%');
            if (upErr) {
              state.failed++;
              continue;
            }
            state.updated++;
            if (state.lastSamples.length < 15) {
              state.lastSamples.push({ name: String(r.name ?? ''), domain: verifiedDomain, logoSource });
            }
          } catch {
            state.failed++;
          }
        }
        if (rows.length < limit) break;
      }
    } catch (err) {
      state.lastError = err instanceof Error ? err.message : String(err);
    } finally {
      state.running = false;
      state.finishedAt = new Date().toISOString();
    }
  })();

  return { started: true, status: getAutoLogoFinderStatus() };
}
