import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import {
  extractVerifiedDomain,
  isRasterLogoUrl,
  isSharedNonEmployerHost,
} from '../src/services/companyBrand.js';

dotenv.config({ path: process.env.ENV_PATH || 'D:/Matchverse ai/backend/.env' });

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  process.exit(1);
}

const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
const BATCH_LIMIT = Math.min(300, Math.max(10, Number(process.env.BATCH_LIMIT || 150)));
const CONCURRENCY = 4;

async function verifyRasterImage(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      headers: { 'User-Agent': 'MatchVerse/1.0 (+https://matchverse-ai-android.onrender.com)' },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return false;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    return ct.startsWith('image/') && !ct.includes('svg');
  } catch {
    return false;
  }
}

async function resolveLogoFromVerifiedWebsite(websiteUrl: string): Promise<string | null> {
  const domain = extractVerifiedDomain(websiteUrl);
  if (!domain || isSharedNonEmployerHost(domain)) return null;
  const fav = `https://www.google.com/s2/favicons?sz=128&domain=${encodeURIComponent(domain)}`;
  if (isRasterLogoUrl(fav) && (await verifyRasterImage(fav))) {
    return fav;
  }
  return null;
}

async function lookupWikidataOfficialWebsite(companyName: string): Promise<string | null> {
  const clean = companyName.replace(/['"\\]/g, ' ').replace(/\s+/g, ' ').trim();
  if (clean.length < 3 || clean.length > 60) return null;
  const sparql = `SELECT ?website WHERE { ?org rdfs:label "${clean}"@en ; wdt:P31/wdt:P279* wd:Q4830453 ; wdt:P856 ?website . } LIMIT 1`;
  try {
    const res = await fetch(
      `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`,
      {
        headers: {
          'User-Agent': 'MatchVerse/1.0 (+https://matchverse-ai-android.onrender.com)',
          Accept: 'application/sparql-results+json',
        },
        signal: AbortSignal.timeout(6000),
      },
    );
    if (!res.ok) return null;
    const json = (await res.json()) as { results?: { bindings?: { website?: { value?: string } }[] } };
    const uri = json?.results?.bindings?.[0]?.website?.value;
    if (!uri || !/^https:\/\//i.test(uri)) return null;
    const domain = extractVerifiedDomain(uri);
    if (!domain || isSharedNonEmployerHost(domain)) return null;
    return uri;
  } catch {
    return null;
  }
}

async function main() {
  const { count: totalCompanies } = await sb.from('companies').select('id', { count: 'exact', head: true });
  const { count: beforeLogos } = await sb
    .from('companies')
    .select('id', { count: 'exact', head: true })
    .not('logo_url', 'is', null);
  const { count: beforeWebsites } = await sb
    .from('companies')
    .select('id', { count: 'exact', head: true })
    .not('website', 'is', null);

  console.log('BASELINE:', { totalCompanies, beforeLogos, beforeWebsites });

  const { data: missing } = await sb
    .from('companies')
    .select('id, name, slug, website, logo_url')
    .is('logo_url', null)
    .limit(500);

  const { data: devJobs } = await sb
    .from('jobs')
    .select('company_id')
    .eq('status', 'published')
    .eq('source_id', 'devsunite')
    .limit(600);
  const devCompanyIds = new Set((devJobs ?? []).map((j) => j.company_id).filter(Boolean));

  const candidates = (missing ?? [])
    .sort(
      (a, b) =>
        Number(Boolean(b.website)) - Number(Boolean(a.website)) ||
        Number(devCompanyIds.has(b.id)) - Number(devCompanyIds.has(a.id)),
    )
    .slice(0, BATCH_LIMIT);

  console.log(
    `Processing ${candidates.length} companies (with website: ${candidates.filter((c) => Boolean(c.website)).length}, DevsUnite overlap: ${candidates.filter((c) => devCompanyIds.has(c.id)).length})`,
  );

  const t0 = Date.now();
  let enrichedWebsites = 0;
  let enrichedLogos = 0;
  const samples: Array<{ name: string; website?: string; logo_url?: string }> = [];

  for (let i = 0; i < candidates.length; i += CONCURRENCY) {
    const batch = candidates.slice(i, i + CONCURRENCY);
    await Promise.all(
      batch.map(async (c) => {
        let website = c.website && extractVerifiedDomain(c.website) ? String(c.website) : null;
        let websiteDiscovered = false;

        if (!website) {
          const found = await lookupWikidataOfficialWebsite(String(c.name));
          if (found) {
            website = found;
            websiteDiscovered = true;
          }
        }

        const patch: { website?: string; logo_url?: string } = {};
        if (websiteDiscovered && website) patch.website = website;
        if (website) {
          const logoUrl = await resolveLogoFromVerifiedWebsite(website);
          if (logoUrl) patch.logo_url = logoUrl;
        }

        if (Object.keys(patch).length > 0) {
          const { error } = await sb.from('companies').update(patch).eq('id', c.id);
          if (!error) {
            if (patch.website) enrichedWebsites++;
            if (patch.logo_url) enrichedLogos++;
            if (samples.length < 15) samples.push({ name: String(c.name), ...patch });
          }
        }
      }),
    );
    await new Promise((r) => setTimeout(r, 200));
  }

  const { count: afterLogos } = await sb
    .from('companies')
    .select('id', { count: 'exact', head: true })
    .not('logo_url', 'is', null);
  const { count: afterWebsites } = await sb
    .from('companies')
    .select('id', { count: 'exact', head: true })
    .not('website', 'is', null);

  console.log(`DONE in ${Math.round((Date.now() - t0) / 1000)}s`);
  console.log('AFTER:', { enrichedWebsites, enrichedLogos, afterLogos, afterWebsites });
  console.log('SAMPLES:', JSON.stringify(samples, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
