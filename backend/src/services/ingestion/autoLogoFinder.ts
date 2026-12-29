import { getSupabaseAdminClient } from '../../lib/supabase.js';
import { discoverCompanyIntelligence } from '../catalog/companyIntelligence.js';
import type { FirestoreCompanyRecord } from '../catalog/catalogSchema.js';
import { extractVerifiedDomain, isRasterLogoUrl, safeFetch } from '../companyBrand.js';
import { buildDomainLogoUrl, extractEmployerDomainFromUrl } from './companyLogos.js';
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

async function verifyRasterImageContent(url: string): Promise<boolean> {
  if (!isRasterLogoUrl(url) || !isValidCompanyLogoUrl(url)) return false;
  const res = await safeFetch(url, { method: 'HEAD', accept: 'image/*', timeoutMs: 3_000 }).catch(() => null);
  if (!res || res.status < 200 || res.status >= 300) return false;
  const ctype = (res.contentType || '').toLowerCase();
  if (ctype && !/^image\/(?:png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon)(?:;|$)/i.test(ctype)) return false;
  return isRasterLogoUrl(res.finalUrl);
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
          .is('logo_url', null)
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
            const record: FirestoreCompanyRecord = {
              id,
              slug: String(r.slug ?? ''),
              name: String(r.name ?? ''),
              name_lower: String(r.name ?? '').toLowerCase(),
              location: null,
              website: r.website ? String(r.website) : inferredDomain ? `https://${inferredDomain}` : null,
              domain: inferredDomain,
              careers_url: r.careers_url ? String(r.careers_url) : null,
              logo_url: null,
              logo_source: null,
              description: r.description ? String(r.description) : null,
              headquarters: r.headquarters ? String(r.headquarters) : null,
              industry: r.industry ? String(r.industry) : null,
              founded_year: typeof r.founded_year === 'number' ? r.founded_year : null,
              employee_size: r.employee_size ? String(r.employee_size) : null,
              company_type: r.company_type ? String(r.company_type) : null,
              linkedin_url: r.linkedin_url ? String(r.linkedin_url) : null,
              verified: Boolean(r.verified),
              ats_type: null,
              ats_identifier: null,
              content_hash: '',
              updated_at: new Date().toISOString(),
            };

            const researched = await discoverCompanyIntelligence(record);
            const verifiedDomain =
              extractVerifiedDomain(String(researched.patch.website ?? r.website ?? '')) ?? inferredDomain;

            let chosenLogo: string | null = null;
            let logoSource = '';
            if (typeof researched.patch.logo_url === 'string' && isRasterLogoUrl(researched.patch.logo_url)) {
              chosenLogo = researched.patch.logo_url;
              logoSource = String(researched.patch.logo_source ?? 'verified_official_metadata');
            } else if (verifiedDomain) {
              const favicon = buildDomainLogoUrl(verifiedDomain);
              if (await verifyRasterImageContent(favicon)) {
                chosenLogo = favicon;
                logoSource = 'verified_domain_favicon';
              }
            }

            if (!chosenLogo || !verifiedDomain) {
              state.skippedNoDomain++;
              continue;
            }

            const nowIso = new Date().toISOString();
            const patch: Record<string, unknown> = {
              logo_url: chosenLogo,
              logo_source: logoSource,
              domain: verifiedDomain,
              metadata_updated_at: nowIso,
            };
            if (!r.website && researched.patch.website) patch.website = researched.patch.website;
            if (!r.careers_url && researched.patch.careers_url) patch.careers_url = researched.patch.careers_url;
            if (!r.linkedin_url && researched.patch.linkedin_url) patch.linkedin_url = researched.patch.linkedin_url;
            if (!r.description && researched.patch.description) patch.description = researched.patch.description;
            if (!r.industry && researched.patch.industry) patch.industry = researched.patch.industry;
            if (!r.headquarters && researched.patch.headquarters) patch.headquarters = researched.patch.headquarters;
            if (researched.evidence) {
              patch.verified = true;
              patch.metadata_source = researched.evidence;
            }

            const { error: upErr } = await admin.from('companies').update(patch).eq('id', id).is('logo_url', null);
            if (upErr) {
              state.failed++;
              continue;
            }
            state.updated++;
            if (state.lastSamples.length < 15) {
              state.lastSamples.push({ name: record.name, domain: verifiedDomain, logoSource });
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
