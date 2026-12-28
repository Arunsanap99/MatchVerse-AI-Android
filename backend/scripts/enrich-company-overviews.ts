import fs from 'node:fs';
import { createClient } from '@supabase/supabase-js';
import {
  extractVerifiedDomain,
  isRasterLogoUrl,
  isSharedNonEmployerHost,
  parseCompanyHtmlMetadata,
} from '../src/services/companyBrand.js';
import { isSafePublicFetchUrl } from '../src/services/ingestion/universalResolver.js';

function loadEnv(envPath: string) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    }
  }
}

const envIdx = process.argv.indexOf('--env');
loadEnv(envIdx >= 0 && process.argv[envIdx + 1] ? process.argv[envIdx + 1] : 'D:/Matchverse ai/backend/.env');

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY;
if (!supabaseUrl || !supabaseKey) {
  console.error('Missing SUPABASE_URL or service role key');
  process.exit(1);
}

const sb = createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false } });
const CONCURRENCY = 8;

async function fetchHtml(url: string): Promise<{ html: string; finalUrl: string } | null> {
  if (!isSafePublicFetchUrl(url)) return null;
  try {
    const res = await fetch(url, {
      redirect: 'follow',
      headers: {
        'User-Agent': 'MatchVerse/1.0 (+https://matchverse-ai-android.onrender.com)',
        Accept: 'text/html,application/xhtml+xml',
      },
      signal: AbortSignal.timeout(6500),
    });
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('html')) return null;
    const text = await res.text();
    if (!text || text.length < 100) return null;
    const finalUrl = res.url || url;
    if (!isSafePublicFetchUrl(finalUrl)) return null;
    return { html: text.slice(0, 350_000), finalUrl };
  } catch {
    return null;
  }
}

async function main() {
  const t0 = Date.now();
  const { data: companies, error } = await sb
    .from('companies')
    .select('id, name, website, logo_url, careers_url, description, headquarters, linkedin_url, founded_year, employee_size')
    .not('website', 'is', null)
    .order('name', { ascending: true });
  if (error) throw error;

  const eligible = (companies ?? []).filter((c) => {
    const domain = extractVerifiedDomain(c.website);
    if (!domain || isSharedNonEmployerHost(domain)) return false;
    return !c.description || !c.headquarters || !c.linkedin_url;
  });

  console.log(`ELIGIBLE_COMPANIES: ${eligible.length} (of ${(companies ?? []).length} with website)`);

  let fetched = 0;
  let updated = 0;
  let addedDesc = 0;
  let addedHq = 0;
  let addedLi = 0;
  let addedFounded = 0;
  let addedSize = 0;
  let addedCareers = 0;
  let addedLogo = 0;
  let failed = 0;

  for (let i = 0; i < eligible.length; i += CONCURRENCY) {
    const slice = eligible.slice(i, i + CONCURRENCY);
    await Promise.all(
      slice.map(async (c) => {
        const page = await fetchHtml(String(c.website));
        if (!page) {
          failed++;
          return;
        }
        fetched++;
        const meta = parseCompanyHtmlMetadata(page.html, page.finalUrl);
        const patch: Record<string, unknown> = {};

        if (!c.description && meta.description) {
          patch.description = meta.description.slice(0, 1200);
          addedDesc++;
        }
        if (!c.headquarters && meta.headquarters) {
          patch.headquarters = meta.headquarters.slice(0, 200);
          addedHq++;
        }
        if (!c.linkedin_url && meta.linkedinUrl) {
          patch.linkedin_url = meta.linkedinUrl;
          addedLi++;
        }
        if (!c.founded_year && meta.foundedYear) {
          patch.founded_year = meta.foundedYear;
          addedFounded++;
        }
        if (!c.employee_size && meta.employeeSize) {
          patch.employee_size = meta.employeeSize;
          addedSize++;
        }
        if (!c.careers_url && meta.careersUrl) {
          patch.careers_url = meta.careersUrl;
          addedCareers++;
        }
        if (!c.logo_url && meta.logoUrl && isRasterLogoUrl(meta.logoUrl)) {
          patch.logo_url = meta.logoUrl;
          patch.logo_source = 'official_site_jsonld';
          addedLogo++;
        }

        if (Object.keys(patch).length > 0) {
          patch.metadata_source = 'official_jsonld_html';
          patch.metadata_updated_at = new Date().toISOString();
          const { error: uErr } = await sb.from('companies').update(patch).eq('id', c.id);
          if (!uErr) updated++;
        }
      }),
    );
  }

  console.log(
    'OVERVIEW_ENRICH_COMPLETE',
    JSON.stringify({
      eligible: eligible.length,
      fetched,
      failed,
      updated,
      addedDesc,
      addedHq,
      addedLi,
      addedFounded,
      addedSize,
      addedCareers,
      addedLogo,
      elapsedSec: Math.round((Date.now() - t0) / 1000),
    }),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
