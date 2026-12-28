import '../config/runtime.js';
import { getSupabaseAdminClient } from '../lib/supabase.js';
import { isAggregatorListingHost, sanitizeHttpUrl } from '../services/ingestion/directApply.js';
import { normalizeCompanyName, resolveLeadWithEvidence, type VerifiedCatalogJob } from '../services/ingestion/leadResolver.js';
import { extractExactLinkedInJob, resolveUniversalDestination } from '../services/ingestion/universalResolver.js';

const AGG_SOURCES = [
  'himalayas',
  'arbeitnow',
  'jobicy',
  'devsunite',
  'jobspresso',
  'remoteok',
  'weworkremotely',
  'workingnomads',
  'nodesk',
  'himalayas_search',
  'remotive',
];

function isAggUrl(url: string | null | undefined): boolean {
  if (!url) return true;
  try {
    return isAggregatorListingHost(new URL(url).hostname);
  } catch {
    return true;
  }
}

function decodeHtml(s: string): string {
  return s
    .replace(/&quot;/gi, '"')
    .replace(/&#(?:34|x22);/gi, '"')
    .replace(/&#(?:39|x27);/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
}

function extractDirectOrLinkedin(desc: string | null | undefined, sourceId: string): { directUrl: string | null; linkedinUrl: string | null } {
  if (!desc) return { directUrl: null, linkedinUrl: null };
  const urls = decodeHtml(desc).match(/https?:\/\/[^\s"'<>)\]]+/gi) ?? [];
  let directUrl: string | null = null;
  let linkedinUrl: string | null = null;
  for (const raw of urls) {
    const clean = sanitizeHttpUrl(raw.replace(/[.,;]+$/, ''));
    if (!clean) continue;
    const li = extractExactLinkedInJob(clean);
    if (li && !linkedinUrl) {
      linkedinUrl = li.canonicalUrl;
      continue;
    }
    if (/docs\.google\.com|forms\.gle/i.test(clean)) continue;
    if (/\/(privacy|policy|benefits|notice|notices|terms|cookie|cookies|accessibility|eeo|diversity|inclusion|culture|blog|about|faq|life-at|applicant-privacy|candidate-privacy|candidate-notices|equal-opportunity)/i.test(clean)) continue;
    try {
      if (isAggregatorListingHost(new URL(clean).hostname)) continue;
    } catch {
      continue;
    }
    const dest = resolveUniversalDestination({ atsUrl: clean, sourceId });
    if (!directUrl && dest.selectedUrl && (dest.destinationType === 'official_direct_apply' || dest.destinationType === 'official_ats_apply')) {
      directUrl = dest.selectedUrl;
      break;
    }
  }
  return { directUrl, linkedinUrl };
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const t0 = Date.now();
  const admin = getSupabaseAdminClient();
  if (!admin) throw new Error('SUPABASE_SERVICE_ROLE_KEY required.');

  // Load company-indexed cache of verified direct jobs from Supabase (read once per company token)
  const poolCache = new Map<string, VerifiedCatalogJob[]>();
  async function getCompanyPool(companyName: string): Promise<VerifiedCatalogJob[]> {
    const norm = normalizeCompanyName(companyName);
    if (!norm) return [];
    if (poolCache.has(norm)) return poolCache.get(norm)!;
    const token = companyName.trim().split(/[\s,.-]+/)[0];
    if (!token || token.length < 3) return [];
    const { data } = await admin!
      .from('jobs')
      .select('company_name, title, location, apply_url, source_id, posted_at')
      .eq('status', 'published')
      .not('source_id', 'in', `(${AGG_SOURCES.join(',')})`)
      .ilike('company_name', `%${token}%`)
      .limit(200);
    const rows: VerifiedCatalogJob[] = (data ?? [])
      .filter((r) => Boolean(r.apply_url) && !isAggUrl(r.apply_url))
      .map((r) => ({
        companyName: r.company_name,
        title: r.title,
        location: r.location,
        applyUrl: r.apply_url,
        sourceId: r.source_id,
        postedAt: r.posted_at,
      }));
    poolCache.set(norm, rows);
    return rows;
  }

  const stats: Record<string, { scanned: number; alreadyDirect: number; upgradedDirect: number; upgradedLinkedin: number; stillUnresolved: number }> = {};
  const examples: Array<{ source: string; company: string; title: string; oldUrl: string; newUrl: string; via: string }> = [];

  for (const src of AGG_SOURCES) {
    const s = { scanned: 0, alreadyDirect: 0, upgradedDirect: 0, upgradedLinkedin: 0, stillUnresolved: 0 };
    stats[src] = s;
    const { data: rows, error } = await admin
      .from('jobs')
      .select('id, company_name, title, location, apply_url, job_details_url, description_text')
      .eq('status', 'published')
      .eq('source_id', src)
      .limit(1000);
    if (error || !rows) continue;

    for (const r of rows) {
      s.scanned++;
      if (!isAggUrl(r.apply_url)) {
        s.alreadyDirect++;
        continue;
      }

      // Stage 1: description extraction
      const desc = extractDirectOrLinkedin(r.description_text, src);
      let newUrl = desc.directUrl;
      let via = newUrl ? 'description_direct' : '';

      // Stage 2: company-indexed verified ATS/employer pool match
      if (!newUrl && r.company_name && r.title) {
        const pool = await getCompanyPool(r.company_name);
        if (pool.length) {
          const m = resolveLeadWithEvidence(
            { companyName: r.company_name, title: r.title, location: r.location },
            pool,
          );
          if (m.matched && m.applyUrl && !isAggUrl(m.applyUrl) && !/docs\.google\.com|forms\.gle/i.test(m.applyUrl)) {
            const dest = resolveUniversalDestination({ atsUrl: m.applyUrl, sourceId: m.matchedSourceId ?? src });
            if (dest.selectedUrl && (dest.destinationType === 'official_direct_apply' || dest.destinationType === 'official_ats_apply')) {
              newUrl = dest.selectedUrl;
              via = `ats_pool(${m.matchedSourceId ?? 'direct'},conf=${m.confidence})`;
            }
          }
        }
      }

      let isLinkedin = false;
      if (!newUrl && desc.linkedinUrl) {
        newUrl = desc.linkedinUrl;
        isLinkedin = true;
        via = 'description_exact_linkedin';
      }

      if (!newUrl) {
        s.stillUnresolved++;
        continue;
      }

      if (!dryRun) {
        const { error: upErr } = await admin
          .from('jobs')
          .update({
            apply_url: newUrl,
            job_details_url: r.job_details_url ?? r.apply_url,
            apply_url_kind: 'direct',
            updated_at: new Date().toISOString(),
          })
          .eq('id', r.id);
        if (upErr) {
          s.stillUnresolved++;
          continue;
        }
      }

      if (isLinkedin) s.upgradedLinkedin++;
      else s.upgradedDirect++;

      if (examples.length < 15) {
        examples.push({ source: src, company: r.company_name, title: r.title, oldUrl: r.apply_url, newUrl, via });
      }
    }
  }

  const totals = Object.values(stats).reduce(
    (acc, x) => ({
      scanned: acc.scanned + x.scanned,
      alreadyDirect: acc.alreadyDirect + x.alreadyDirect,
      upgradedDirect: acc.upgradedDirect + x.upgradedDirect,
      upgradedLinkedin: acc.upgradedLinkedin + x.upgradedLinkedin,
      stillUnresolved: acc.stillUnresolved + x.stillUnresolved,
    }),
    { scanned: 0, alreadyDirect: 0, upgradedDirect: 0, upgradedLinkedin: 0, stillUnresolved: 0 },
  );

  console.log(JSON.stringify({ dryRun, elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)), totals, stats, examples }, null, 2));
}

void main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
