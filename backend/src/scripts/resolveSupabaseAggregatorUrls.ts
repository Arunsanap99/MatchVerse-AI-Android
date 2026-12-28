import '../config/runtime.js';
import { getSupabaseAdminClient } from '../lib/supabase.js';
import { boards } from '../services/ingestion/urlVerifier.js';
import { fetchAtsBoard, type SupportedAtsType } from '../services/ingestion/adapters/ats.js';
import { isAggregatorListingHost, sanitizeHttpUrl } from '../services/ingestion/directApply.js';
import { normalizeCompanyName, resolveLeadWithEvidence, type VerifiedCatalogJob } from '../services/ingestion/leadResolver.js';
import { resolveUniversalDestination } from '../services/ingestion/universalResolver.js';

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

const NON_VACANCY_RE =
  /\/(privacy|policy|benefits|notice|notices|terms|cookie|cookies|accessibility|eeo|diversity|inclusion|culture|blog|about|faq|life-at|applicant-privacy|candidate-privacy|candidate-notices|equal-opportunity)/i;

function isAggUrl(url: string | null | undefined): boolean {
  if (!url) return true;
  try {
    return isAggregatorListingHost(new URL(url).hostname);
  } catch {
    return true;
  }
}

function slugVariants(name: string): string[] {
  const clean = name
    .toLowerCase()
    .replace(/\b(?:inc|llc|ltd|pvt|private|limited|corp|corporation|technologies|technology|solutions|india|gmbh|ag|sa|bv|co|group|ai|hq|labs)\b\.?/gi, '')
    .trim();
  const compact = clean.replace(/[^a-z0-9]/g, '');
  const hyphen = clean.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return Array.from(new Set([compact, hyphen].filter((s) => s.length >= 3 && s.length <= 35)));
}

const knownBoardsByNorm = new Map<string, Array<{ type: SupportedAtsType; slug: string; name: string }>>();
const knownBoardSet = new Set<string>();
for (const [type, slug, name] of boards) {
  knownBoardSet.add(`${type}:${slug.toLowerCase()}`);
  const k = normalizeCompanyName(name);
  if (!k) continue;
  const list = knownBoardsByNorm.get(k) ?? [];
  list.push({ type: type as SupportedAtsType, slug, name });
  knownBoardsByNorm.set(k, list);
}

async function fetchJsonSafe(url: string, timeoutMs = 3000): Promise<any | null> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'User-Agent': 'MatchVerse-Discovery/1.0' } });
    if (!r.ok) return null;
    return await r.json();
  } catch {
    return null;
  }
}

async function probeUnregisteredBoard(company: string): Promise<{ type: SupportedAtsType; slug: string; jobs: VerifiedCatalogJob[] } | null> {
  const norm = normalizeCompanyName(company);
  if (norm.length < 3) return null;
  for (const slug of slugVariants(company).slice(0, 1)) {
    if (!knownBoardSet.has(`greenhouse:${slug}`)) {
      const d = await fetchJsonSafe(`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs`);
      if (Array.isArray(d?.jobs) && d.jobs.length > 0) {
        const meta = await fetchJsonSafe(`https://boards-api.greenhouse.io/v1/boards/${slug}`);
        const bn = normalizeCompanyName(meta?.name ?? slug);
        if (bn === norm || (Math.min(bn.length, norm.length) >= 4 && (bn.includes(norm) || norm.includes(bn)))) {
          return {
            type: 'greenhouse',
            slug,
            jobs: d.jobs.map((j: any) => ({ companyName: meta?.name || company, title: j.title, location: j.location?.name ?? null, applyUrl: j.absolute_url, sourceId: 'greenhouse' })),
          };
        }
      }
    }
    if (!knownBoardSet.has(`ashby:${slug}`)) {
      const d = await fetchJsonSafe(`https://api.ashbyhq.com/posting-api/job-board/${slug}`);
      if (Array.isArray(d?.jobs) && d.jobs.length > 0) {
        const bn = normalizeCompanyName(d?.organizationName ?? slug);
        if (bn === norm) {
          return {
            type: 'ashby',
            slug,
            jobs: d.jobs.map((j: any) => ({ companyName: company, title: j.title, location: j.location ?? null, applyUrl: j.applyUrl || j.jobUrl, sourceId: 'ashby' })),
          };
        }
      }
    }
    if (!knownBoardSet.has(`lever:${slug}`)) {
      const d = await fetchJsonSafe(`https://api.lever.co/v0/postings/${slug}?mode=json`);
      if (Array.isArray(d) && d.length > 0 && normalizeCompanyName(slug) === norm) {
        return {
          type: 'lever',
          slug,
          jobs: d.map((j: any) => ({ companyName: company, title: j.text, location: j.categories?.location ?? null, applyUrl: j.applyUrl || j.hostedUrl, sourceId: 'lever' })),
        };
      }
    }
  }
  return null;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const maxProbeCompanies = Math.min(200, Math.max(0, Number.parseInt(process.env.MAX_PROBE_COMPANIES || '80', 10) || 80));
  const t0 = Date.now();
  const admin = getSupabaseAdminClient();
  if (!admin) throw new Error('SUPABASE_SERVICE_ROLE_KEY required.');

  const stats: Record<string, { scanned: number; alreadyDirect: number; upgradedDirect: number; stillUnresolved: number }> = {};
  const unresolvedByCompany = new Map<string, Array<{ id: string; source: string; company: string; title: string; location: string | null; apply_url: string; job_details_url: string | null }>>();

  // 1. Paginate through ALL published rows across all 11 aggregator sources (NO 1,000-row cap!)
  for (const src of AGG_SOURCES) {
    const s = { scanned: 0, alreadyDirect: 0, upgradedDirect: 0, stillUnresolved: 0 };
    stats[src] = s;
    const PAGE = 500;
    for (let offset = 0; ; offset += PAGE) {
      const { data: rows, error } = await admin
        .from('jobs')
        .select('id, company_name, title, location, apply_url, job_details_url')
        .eq('status', 'published')
        .eq('source_id', src)
        .order('id')
        .range(offset, offset + PAGE - 1);
      if (error || !rows?.length) break;
      for (const r of rows) {
        s.scanned++;
        if (!isAggUrl(r.apply_url)) {
          s.alreadyDirect++;
          continue;
        }
        const norm = normalizeCompanyName(r.company_name);
        if (!norm || !r.title) {
          s.stillUnresolved++;
          continue;
        }
        const bucket = unresolvedByCompany.get(norm) ?? [];
        bucket.push({
          id: r.id,
          source: src,
          company: r.company_name,
          title: r.title,
          location: r.location,
          apply_url: r.apply_url,
          job_details_url: r.job_details_url,
        });
        unresolvedByCompany.set(norm, bucket);
      }
      if (rows.length < PAGE) break;
    }
  }

  // Sort companies by number of unresolved jobs descending (highest leverage first!)
  const companyEntries = Array.from(unresolvedByCompany.entries()).sort((a, b) => b[1].length - a[1].length);
  const newBoardsDiscovered: string[] = [];
  const examples: Array<{ source: string; company: string; title: string; newUrl: string; via: string }> = [];
  let probedCount = 0;

  // 2. Fetch each employer's ATS board ONCE and match ALL of that company's unresolved jobs against it!
  for (const [norm, jobs] of companyEntries) {
    let pool: VerifiedCatalogJob[] = [];
    let viaTag = '';

    // 2a. Registered ATS boards (live API)
    const regBoards = (knownBoardsByNorm.get(norm) ?? []).slice(0, 2);
    for (const b of regBoards) {
      try {
        const live = await fetchAtsBoard({ atsType: b.type, identifier: b.slug, companyName: b.name });
        for (const j of live) {
          if (!j.applyUrl || isAggUrl(j.applyUrl)) continue;
          pool.push({ companyName: j.companyName || b.name, title: j.title, location: j.location, applyUrl: j.applyUrl, sourceId: b.type, postedAt: j.postedAt });
        }
        if (pool.length) viaTag = `live_ats(${b.type}:${b.slug})`;
      } catch {
        continue;
      }
    }

    // 2b. Unregistered public ATS board probe (capped to keep run fast & respectful)
    if (!pool.length && probedCount < maxProbeCompanies) {
      probedCount++;
      const probed = await probeUnregisteredBoard(jobs[0].company);
      if (probed) {
        pool = probed.jobs;
        viaTag = `new_ats(${probed.type}:${probed.slug})`;
        newBoardsDiscovered.push(`${jobs[0].company} -> ${probed.type}:${probed.slug} (${probed.jobs.length} active jobs)`);
      }
    }

    if (!pool.length) {
      for (const j of jobs) stats[j.source].stillUnresolved++;
      continue;
    }

    for (const j of jobs) {
      const m = resolveLeadWithEvidence({ companyName: j.company, title: j.title, location: j.location }, pool, 80);
      if (!m.matched || !m.applyUrl || isAggUrl(m.applyUrl) || NON_VACANCY_RE.test(m.applyUrl) || /docs\.google\.com|forms\.gle/i.test(m.applyUrl)) {
        stats[j.source].stillUnresolved++;
        continue;
      }
      const clean = sanitizeHttpUrl(m.applyUrl);
      const dest = clean ? resolveUniversalDestination({ atsUrl: clean, sourceId: m.matchedSourceId ?? j.source }) : null;
      if (!dest?.selectedUrl || (dest.destinationType !== 'official_direct_apply' && dest.destinationType !== 'official_ats_apply')) {
        stats[j.source].stillUnresolved++;
        continue;
      }
      if (!dryRun) {
        const { error: upErr } = await admin
          .from('jobs')
          .update({
            apply_url: dest.selectedUrl,
            job_details_url: j.job_details_url ?? j.apply_url,
            apply_url_kind: 'direct',
            updated_at: new Date().toISOString(),
          })
          .eq('id', j.id);
        if (upErr) {
          stats[j.source].stillUnresolved++;
          continue;
        }
      }
      stats[j.source].upgradedDirect++;
      if (examples.length < 15) {
        examples.push({ source: j.source, company: j.company, title: j.title, newUrl: dest.selectedUrl, via: viaTag });
      }
    }
  }

  const totals = Object.values(stats).reduce(
    (acc, x) => ({
      scanned: acc.scanned + x.scanned,
      alreadyDirect: acc.alreadyDirect + x.alreadyDirect,
      upgradedDirect: acc.upgradedDirect + x.upgradedDirect,
      stillUnresolved: acc.stillUnresolved + x.stillUnresolved,
    }),
    { scanned: 0, alreadyDirect: 0, upgradedDirect: 0, stillUnresolved: 0 },
  );

  console.log(JSON.stringify({
    dryRun,
    elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
    uniqueUnresolvedCompanies: companyEntries.length,
    companiesProbedForNewBoards: probedCount,
    newBoardsDiscovered,
    totals,
    stats,
    examples,
  }, null, 2));
}

void main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
