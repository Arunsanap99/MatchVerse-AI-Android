import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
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
const CHECKPOINT_PATH = path.resolve(process.env.CHECKPOINT_PATH || '.enrich-checkpoint.json');
const PAGE_SIZE = 500;
const CONCURRENCY = Math.min(6, Math.max(1, Number(process.env.CONCURRENCY || 4)));
const MAX_COMPANIES = Number(process.env.BATCH_LIMIT || 0); // 0 = process ALL remaining companies

interface Checkpoint {
  processedIds: string[];
  updatedAt: string;
  stats: {
    checked: number;
    websitesDiscovered: number;
    authenticLogos: number;
    verifiedFavicons: number;
  };
}

function loadCheckpoint(): Checkpoint {
  try {
    if (existsSync(CHECKPOINT_PATH)) {
      return JSON.parse(readFileSync(CHECKPOINT_PATH, 'utf8')) as Checkpoint;
    }
  } catch {
    // Ignore corrupt checkpoint and start fresh
  }
  return {
    processedIds: [],
    updatedAt: new Date().toISOString(),
    stats: { checked: 0, websitesDiscovered: 0, authenticLogos: 0, verifiedFavicons: 0 },
  };
}

function saveCheckpoint(cp: Checkpoint): void {
  cp.updatedAt = new Date().toISOString();
  writeFileSync(CHECKPOINT_PATH, JSON.stringify(cp, null, 2));
}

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

async function resolveVerifiedLogo(
  websiteUrl: string,
): Promise<{ url: string; kind: 'authentic' | 'favicon' } | null> {
  const domain = extractVerifiedDomain(websiteUrl);
  if (!domain || isSharedNonEmployerHost(domain)) return null;

  // Prefer official favicon only after confirming HTTP 200 image/* non-SVG
  const fav = `https://www.google.com/s2/favicons?sz=128&domain=${encodeURIComponent(domain)}`;
  if (isRasterLogoUrl(fav) && (await verifyRasterImage(fav))) {
    return { url: fav, kind: 'favicon' };
  }
  return null;
}

/**
 * Derive verified employer website strictly from company's own non-aggregator job apply_urls.
 * Never guesses domains from company names or slugs.
 */
async function discoverDomainFromJobs(companyId: string): Promise<string | null> {
  const { data } = await sb
    .from('jobs')
    .select('apply_url')
    .eq('company_id', companyId)
    .eq('status', 'published')
    .limit(5);
  for (const row of data ?? []) {
    const domain = extractVerifiedDomain(typeof row.apply_url === 'string' ? row.apply_url : null);
    if (domain && !isSharedNonEmployerHost(domain)) {
      return `https://${domain}`;
    }
  }
  return null;
}

async function main() {
  const cp = loadCheckpoint();
  const seen = new Set(cp.processedIds);

  const [{ count: totalCompanies }, { count: beforeLogos }, { count: beforeWebsites }] = await Promise.all([
    sb.from('companies').select('id', { count: 'exact', head: true }),
    sb.from('companies').select('id', { count: 'exact', head: true }).not('logo_url', 'is', null),
    sb.from('companies').select('id', { count: 'exact', head: true }).not('website', 'is', null),
  ]);

  console.log('BASELINE:', {
    totalCompanies,
    beforeLogos,
    beforeWebsites,
    alreadyCheckpointed: seen.size,
  });

  const t0 = Date.now();
  let runChecked = 0;
  let runWebsites = 0;
  let runFavicons = 0;
  let runAuthentic = 0;
  let stop = false;

  for (let offset = 0; !stop; offset += PAGE_SIZE) {
    const { data, error } = await sb
      .from('companies')
      .select('id, name, website, logo_url')
      .order('id', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw error;
    if (!data?.length) break;

    const pending = data.filter((c) => !seen.has(String(c.id)) && (!c.logo_url || !c.website));
    for (let i = 0; i < pending.length; i += CONCURRENCY) {
      if (MAX_COMPANIES > 0 && runChecked >= MAX_COMPANIES) {
        stop = true;
        break;
      }
      const batch = pending.slice(i, i + CONCURRENCY);
      await Promise.all(
        batch.map(async (c) => {
          const id = String(c.id);
          let website = c.website && extractVerifiedDomain(String(c.website)) ? String(c.website) : null;
          const patch: { website?: string; logo_url?: string } = {};

          if (!website) {
            const fromJobs = await discoverDomainFromJobs(id);
            if (fromJobs) {
              website = fromJobs;
              patch.website = fromJobs;
            }
          }

          if (!c.logo_url && website) {
            const logo = await resolveVerifiedLogo(website);
            if (logo) {
              patch.logo_url = logo.url;
              if (logo.kind === 'authentic') runAuthentic++;
              else runFavicons++;
            }
          }

          if (Object.keys(patch).length > 0) {
            const { error: uErr } = await sb.from('companies').update(patch).eq('id', id);
            if (!uErr && patch.website) runWebsites++;
          }

          seen.add(id);
          cp.processedIds.push(id);
          runChecked++;
        }),
      );
      if (runChecked % 50 === 0) saveCheckpoint(cp);
    }

    if (data.length < PAGE_SIZE) break;
  }

  cp.stats.checked += runChecked;
  cp.stats.websitesDiscovered += runWebsites;
  cp.stats.authenticLogos += runAuthentic;
  cp.stats.verifiedFavicons += runFavicons;
  saveCheckpoint(cp);

  const [{ count: afterLogos }, { count: afterWebsites }] = await Promise.all([
    sb.from('companies').select('id', { count: 'exact', head: true }).not('logo_url', 'is', null),
    sb.from('companies').select('id', { count: 'exact', head: true }).not('website', 'is', null),
  ]);

  console.log(`DONE in ${Math.round((Date.now() - t0) / 1000)}s`);
  console.log('SUMMARY:', {
    totalCompanies,
    runChecked,
    runWebsites,
    runAuthentic,
    runFavicons,
    beforeLogos,
    afterLogos,
    beforeWebsites,
    afterWebsites,
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
