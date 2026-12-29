import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import '../config/runtime.js';
import { getSupabaseAdminClient } from '../lib/supabase.js';
import { extractDirectApplyLinkFromHtml, findMatchingAtsApplyLink, tokenizeTitle, type AlloteMeAtsCompany } from '../services/jobDiscovery/index.js';
import { boards } from '../services/ingestion/urlVerifier.js';
import { fetchAtsBoard, type SupportedAtsType } from '../services/ingestion/adapters/ats.js';
import { isAggregatorListingHost, sanitizeHttpUrl } from '../services/ingestion/directApply.js';
import { normalizeCompanyName, resolveLeadWithEvidence, type VerifiedCatalogJob } from '../services/ingestion/leadResolver.js';
import { resolveUniversalDestination } from '../services/ingestion/universalResolver.js';

const CHECKPOINT_PATH = resolve(process.cwd(), '../artifacts/supabase-url-resolution-checkpoint.json');

interface UrlBackfillCheckpoint {
  processedCompanies: Record<string, { status: 'hit' | 'miss' | 'error'; via?: string; checkedAt: string }>;
  cachedBoards: Record<string, { type: SupportedAtsType; slug: string; company: string }>;
  discoveredBoards: string[];
  cumulativeUpgraded: number;
  updatedAt: string;
}

function getArg(prefix: string): string | undefined {
  return process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}

function loadCheckpoint(reset: boolean): UrlBackfillCheckpoint {
  if (!reset && existsSync(CHECKPOINT_PATH)) {
    try {
      return JSON.parse(readFileSync(CHECKPOINT_PATH, 'utf8')) as UrlBackfillCheckpoint;
    } catch {
      // fall through
    }
  }
  return {
    processedCompanies: {},
    cachedBoards: {},
    discoveredBoards: [],
    cumulativeUpgraded: 0,
    updatedAt: new Date().toISOString(),
  };
}

function saveCheckpoint(cp: UrlBackfillCheckpoint): void {
  cp.updatedAt = new Date().toISOString();
  mkdirSync(dirname(CHECKPOINT_PATH), { recursive: true });
  writeFileSync(CHECKPOINT_PATH, JSON.stringify(cp, null, 2));
}

function isMissFresh(entry: { status: string; checkedAt: string } | undefined, days = 7): boolean {
  if (!entry || entry.status === 'hit') return false;
  const ts = Date.parse(entry.checkedAt);
  if (Number.isNaN(ts)) return false;
  return Date.now() - ts < days * 86_400_000;
}

const AGG_SOURCES = [
  'himalayas',
  'devsunite',
  'arbeitnow',
  'jobicy',
  'jobspresso',
  'remoteok',
  'weworkremotely',
  'workingnomads',
  'nodesk',
  'himalayas_search',
  'remotive',
  'hiredoor',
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
  for (const slug of slugVariants(company)) {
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
    if (!knownBoardSet.has(`workable:${slug}`)) {
      const d = await fetchJsonSafe(`https://apply.workable.com/api/v1/widget/accounts/${slug}?details=true`);
      if (Array.isArray(d?.jobs) && d.jobs.length > 0 && normalizeCompanyName(d?.name ?? slug) === norm) {
        return {
          type: 'workable',
          slug,
          jobs: d.jobs.map((j: any) => ({ companyName: d?.name || company, title: j.title, location: [j.city, j.country].filter(Boolean).join(', ') || null, applyUrl: j.url || j.shortlink, sourceId: 'workable' })),
        };
      }
    }
    if (!knownBoardSet.has(`smartrecruiters:${slug}`)) {
      const d = await fetchJsonSafe(`https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=50&offset=0`);
      if (Array.isArray(d?.content) && d.content.length > 0 && normalizeCompanyName(d.content[0]?.company?.name ?? slug) === norm) {
        return {
          type: 'smartrecruiters',
          slug,
          jobs: d.content.map((j: any) => ({ companyName: company, title: j.name, location: [j.location?.city, j.location?.country].filter(Boolean).join(', ') || null, applyUrl: `https://jobs.smartrecruiters.com/${slug}/${j.id}`, sourceId: 'smartrecruiters' })),
        };
      }
    }
    if (!knownBoardSet.has(`recruitee:${slug}`)) {
      const d = await fetchJsonSafe(`https://${slug}.recruitee.com/api/offers/`);
      if (Array.isArray(d?.offers) && d.offers.length > 0 && normalizeCompanyName(slug) === norm) {
        return {
          type: 'recruitee',
          slug,
          jobs: d.offers.map((j: any) => ({ companyName: company, title: j.title, location: [j.city, j.country].filter(Boolean).join(', ') || null, applyUrl: j.careers_url || `https://${slug}.recruitee.com/o/${j.slug}`, sourceId: 'recruitee' })),
        };
      }
    }
    if (!knownBoardSet.has(`rippling:${slug}`)) {
      const d = await fetchJsonSafe(`https://api.rippling.com/platform/api/ats/v1/board/${slug}/jobs`);
      if (Array.isArray(d) && d.length > 0 && normalizeCompanyName(slug) === norm) {
        return {
          type: 'rippling',
          slug,
          jobs: d.map((j: any) => ({ companyName: company, title: j.name, location: j.workLocation ?? null, applyUrl: j.url || `https://ats.rippling.com/${slug}/jobs/${j.id}`, sourceId: 'rippling' })),
        };
      }
    }
  }
  return null;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const reset = process.argv.includes('--reset-checkpoint');
  const retryMisses = process.argv.includes('--retry-misses');
  const draftUnresolved = process.argv.includes('--draft-unresolved');
  const batchSize = Math.min(200, Math.max(10, Number.parseInt(getArg('--batch-size=') || '100', 10) || 100));
  const maxCompanies = Math.max(0, Number.parseInt(getArg('--max-companies=') || process.env.MAX_PROBE_COMPANIES || '0', 10) || 0); // 0 = no fixed cap
  const t0 = Date.now();
  const cp = loadCheckpoint(reset);
  const admin = getSupabaseAdminClient();
  if (!admin) throw new Error('SUPABASE_SERVICE_ROLE_KEY required.');

  // Load persisted companies.ats_type & companies.ats_identifier into the resolver (including boards discovered by company research)
  const { data: dbAtsRows } = await admin
    .from('companies')
    .select('name, ats_type, ats_identifier')
    .not('ats_type', 'is', null)
    .not('ats_identifier', 'is', null)
    .limit(2000);
  let loadedDbBoards = 0;
  let alreadyInStaticRegistry = 0;
  for (const row of dbAtsRows ?? []) {
    const type = String(row.ats_type || '').toLowerCase() as SupportedAtsType;
    const slug = String(row.ats_identifier || '').trim();
    const name = String(row.name || '').trim();
    if (!type || !slug || !name) continue;
    const key = `${type}:${slug.toLowerCase()}`;
    if (knownBoardSet.has(key)) {
      alreadyInStaticRegistry++;
      continue;
    }
    knownBoardSet.add(key);
    const norm = normalizeCompanyName(name);
    if (!norm) continue;
    const list = knownBoardsByNorm.get(norm) ?? [];
    list.push({ type, slug, name });
    knownBoardsByNorm.set(norm, list);
    loadedDbBoards++;
  }
  console.log(
    `[resolveSupabaseAggregatorUrls] DB ATS boards: ${loadedDbBoards} newly loaded + ${alreadyInStaticRegistry} already in static registry = ${loadedDbBoards + alreadyInStaticRegistry} total`,
  );

  const stats: Record<string, { scanned: number; alreadyDirect: number; upgradedDirect: number; stillUnresolved: number }> = {};
  const unresolvedByCompany = new Map<string, Array<{ id: string; source: string; company: string; title: string; location: string | null; apply_url: string; job_details_url: string | null; description_text: string | null; updated_at: string | null }>>();
  let descExtractedUpgrades = 0;
  let movedToDraft = 0;

  // 1. Paginate through published rows and unavailable retry drafts across all 12 sources (NO 1,000-row cap!)
  //    Execute AlloteMeTech extractDirectApplyLinkFromHtml on description_text FIRST (zero ATS HTTP cost!).
  for (const src of AGG_SOURCES) {
    const s = { scanned: 0, alreadyDirect: 0, upgradedDirect: 0, stillUnresolved: 0 };
    stats[src] = s;
    const PAGE = 500;
    for (let offset = 0; ; offset += PAGE) {
      const { data: rows, error } = await admin
        .from('jobs')
        .select('id, company_name, title, location, apply_url, job_details_url, description_text, status, apply_url_kind, updated_at')
        .or('status.eq.published,and(status.eq.draft,apply_url_kind.eq.unavailable)')
        .or('expires_at.is.null,expires_at.gt.' + new Date().toISOString())
        .eq('source_id', src)
        .order('id')
        .range(offset, offset + PAGE - 1);
      if (error || !rows?.length) break;
      for (const r of rows) {
        s.scanned++;
        if (r.status !== 'draft' && r.apply_url_kind !== 'unavailable' && !isAggUrl(r.apply_url)) {
          s.alreadyDirect++;
          continue;
        }
        // Fast stage: run ported AlloteMeTech extractDirectApplyLinkFromHtml before ATS matching
        if (r.description_text) {
          const rawExtracted = extractDirectApplyLinkFromHtml(r.description_text);
          const cleanExt = rawExtracted ? sanitizeHttpUrl(rawExtracted) : null;
          if (cleanExt && !isAggUrl(cleanExt) && !NON_VACANCY_RE.test(cleanExt) && !/docs\.google\.com|forms\.gle/i.test(cleanExt)) {
            const dest = resolveUniversalDestination({ officialEmployerUrl: cleanExt, atsUrl: cleanExt, sourceId: src });
            if (dest.selectedUrl && (dest.destinationType === 'official_direct_apply' || dest.destinationType === 'official_ats_apply')) {
              if (!dryRun) {
                const nowIso = new Date().toISOString();
                const { error: upErr, data: updated } = await admin
                  .from('jobs')
                  .update({
                    apply_url: dest.selectedUrl,
                    job_details_url: r.job_details_url ?? r.apply_url,
                    apply_url_kind: 'direct',
                    status: 'published',
                    apply_url_verified_at: nowIso,
                    apply_url_status: 200,
                    vacancy_verified_at: nowIso,
                    vacancy_verification_evidence: 'allotemetech:extractDirectApplyLinkFromHtml',
                    updated_at: nowIso,
                  })
                  .eq('id', r.id)
                   .eq('updated_at', r.updated_at)
                   .or('status.eq.published,and(status.eq.draft,apply_url_kind.eq.unavailable)')
                   .or('expires_at.is.null,expires_at.gt.' + nowIso).select('id');
                if (!upErr && updated?.length) {
                  s.upgradedDirect++;
                  descExtractedUpgrades++;
                  cp.cumulativeUpgraded++;
                  console.log(`[jobDiscovery.directApplyExtractor] ${src} | ${r.company_name} - ${r.title} -> ${dest.selectedUrl}`);
                  continue;
                }
              } else {
                s.upgradedDirect++;
                descExtractedUpgrades++;
                continue;
              }
            }
          }
        }
        // Old published aggregator records are recoverable, not deleted. Restrict this
        // opt-in transition to rows with no direct destination and an unchanged version.
        if (draftUnresolved && r.status === 'published' && isAggUrl(r.apply_url)) {
          if (dryRun) {
            movedToDraft++;
          } else {
            const nowIso = new Date().toISOString();
            const { data: moved, error: draftError } = await admin.from('jobs')
              .update({ status: 'draft', apply_url_kind: 'unavailable', updated_at: nowIso })
              .eq('id', r.id).eq('status', 'published').eq('updated_at', r.updated_at)
              .or('expires_at.is.null,expires_at.gt.' + nowIso).select('id');
            if (draftError || !moved?.length) {
              console.error('[draft_retry] unchanged or failed:', r.id, draftError?.message);
              s.stillUnresolved++;
              continue;
            }
            movedToDraft++;
            r.updated_at = nowIso;
          }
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
          description_text: r.description_text ?? null,
          updated_at: r.updated_at ?? null,
        });
        unresolvedByCompany.set(norm, bucket);
      }
      if (rows.length < PAGE) break;
    }
  }
  console.log(`[resolveSupabaseAggregatorUrls] Stage 1 description extraction upgraded: ${descExtractedUpgrades}`);

  // Prioritize companies with Himalayas / DevsUnite unresolved vacancies first, then by count descending
  const companyEntries = Array.from(unresolvedByCompany.entries()).sort((a, b) => {
    const aPri = a[1].some((j) => j.source === 'himalayas' || j.source === 'devsunite') ? 1 : 0;
    const bPri = b[1].some((j) => j.source === 'himalayas' || j.source === 'devsunite') ? 1 : 0;
    if (aPri !== bPri) return bPri - aPri;
    return b[1].length - a[1].length;
  });
  const newBoardsDiscovered: string[] = [];
  const examples: Array<{ source: string; company: string; title: string; newUrl: string; via: string }> = [];
  let probedCount = 0;

  // 2. Fetch each employer's ATS board ONCE and match ALL of that company's unresolved jobs against it!
  let skippedCachedMisses = 0;
  let processedInRun = 0;
  for (const [norm, jobs] of companyEntries) {
    if (maxCompanies > 0 && processedInRun >= maxCompanies) {
      for (const j of jobs) stats[j.source].stillUnresolved++;
      continue;
    }

    const prev = cp.processedCompanies[norm];
    if (!retryMisses && isMissFresh(prev)) {
      skippedCachedMisses++;
      for (const j of jobs) stats[j.source].stillUnresolved++;
      continue;
    }

    processedInRun++;
    let pool: VerifiedCatalogJob[] = [];
    let viaTag = '';

    // 2a. Merge checkpoint-cached AND persisted/registered ATS boards (deduplicated by type:slug)
    const mergedMap = new Map<string, { type: SupportedAtsType; slug: string; name: string }>();
    const cachedBoard = cp.cachedBoards[norm];
    if (cachedBoard) {
      mergedMap.set(`${cachedBoard.type}:${cachedBoard.slug.toLowerCase()}`, {
        type: cachedBoard.type,
        slug: cachedBoard.slug,
        name: cachedBoard.company,
      });
    }
    for (const b of knownBoardsByNorm.get(norm) ?? []) {
      mergedMap.set(`${b.type}:${b.slug.toLowerCase()}`, b);
    }
    const regBoards = Array.from(mergedMap.values()).slice(0, 4);
    for (const b of regBoards) {
      try {
        const live = await fetchAtsBoard({ atsType: b.type, identifier: b.slug, companyName: b.name });
        for (const j of live) {
          if (!j.applyUrl || isAggUrl(j.applyUrl)) continue;
          pool.push({ companyName: j.companyName || b.name, title: j.title, location: j.location, applyUrl: j.applyUrl, sourceId: b.type, postedAt: j.postedAt });
        }
        if (pool.length) {
          viaTag = `live_ats(${b.type}:${b.slug})`;
          cp.cachedBoards[norm] = { type: b.type, slug: b.slug, company: b.name };
        }
      } catch {
        continue;
      }
    }

    // 2b. Unregistered public ATS board probe (no fixed cap; checkpointed per company)
    if (!pool.length) {
      probedCount++;
      const probed = await probeUnregisteredBoard(jobs[0].company);
      if (probed) {
        pool = probed.jobs;
        viaTag = `new_ats(${probed.type}:${probed.slug})`;
        cp.cachedBoards[norm] = { type: probed.type, slug: probed.slug, company: jobs[0].company };
        const label = `${jobs[0].company} -> ${probed.type}:${probed.slug} (${probed.jobs.length} active jobs)`;
        newBoardsDiscovered.push(label);
        if (!cp.discoveredBoards.includes(label)) cp.discoveredBoards.push(label);
        if (!dryRun) {
          await admin
            .from('companies')
            .update({ ats_type: probed.type, ats_identifier: probed.slug, updated_at: new Date().toISOString() })
            .ilike('name', jobs[0].company)
            .is('ats_identifier', null);
        }
      }
    }

    if (!pool.length) {
      cp.processedCompanies[norm] = { status: 'miss', checkedAt: new Date().toISOString() };
      for (const j of jobs) stats[j.source].stillUnresolved++;
      if (!dryRun && processedInRun % batchSize === 0) saveCheckpoint(cp);
      continue;
    }

    let companyUpgraded = 0;
    for (const j of jobs) {
      // Activate ported AlloteMeTech findMatchingAtsApplyLink matcher against the loaded ATS board pool
      // Use Workday-specific cache key matching atsMatcher.ts (`jobs:<id>:<normalizedTarget>` for workday, `:all` otherwise)
      const platform = viaTag.split('(')[1]?.split(':')[0] || 'greenhouse';
      const token = viaTag.split(':')[1]?.replace(/\)$/, '') || norm;
      const normalizedTarget = tokenizeTitle(j.title).join(' ');
      const jobsCacheKey = `jobs:${norm}:${platform === 'workday' ? normalizedTarget : 'all'}`;
      const alloteMeCache = new Map<string, unknown>([
        [`co:${j.company.toLowerCase().replace(/[^a-z0-9]/g, '')}`, [{
          _id: norm,
          name: j.company,
          slug: norm,
          platform,
          token,
        } satisfies AlloteMeAtsCompany]],
        [jobsCacheKey, pool.map((p) => ({
          externalId: p.applyUrl ?? '',
          title: p.title,
          postedAt: new Date(),
          applyLink: p.applyUrl ?? '',
          location: p.location ?? '',
          workMode: /remote/i.test(p.location ?? '') ? 'Remote' : 'On-site',
          jobType: 'Full-time',
          department: '',
          description: '',
        }))],
      ]);
      const alloteMatch = await findMatchingAtsApplyLink(
        j.company,
        j.title,
        j.location ?? '',
        alloteMeCache,
        async () => [],
      );
      const m = alloteMatch
        ? { matched: true, applyUrl: alloteMatch.applyLink, matchedSourceId: alloteMatch.platform }
        : resolveLeadWithEvidence({ companyName: j.company, title: j.title, location: j.location }, pool, 80);
      if (alloteMatch) {
        console.log(`[jobDiscovery.atsMatcher] ${j.company} - ${j.title} -> ${alloteMatch.applyLink}`);
      }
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
        const nowIso = new Date().toISOString();
        const { error: upErr, data: updated } = await admin
          .from('jobs')
          .update({
            apply_url: dest.selectedUrl,
            job_details_url: j.job_details_url ?? j.apply_url,
            apply_url_kind: 'direct',
            apply_url_verified_at: nowIso,
            apply_url_status: 200,
            vacancy_verified_at: nowIso,
            vacancy_verification_evidence: viaTag || 'live_ats_match',
            updated_at: nowIso,
          })
          .eq('id', j.id)
           .eq('updated_at', j.updated_at)
           .or('status.eq.published,and(status.eq.draft,apply_url_kind.eq.unavailable)')
           .or('expires_at.is.null,expires_at.gt.' + nowIso).select('id');
        if (upErr || !updated?.length) {
          console.error(`[resolveSupabaseAggregatorUrls] update failed for ${j.id}: ${upErr?.message ?? 'record changed or no longer eligible'}`);
          stats[j.source].stillUnresolved++;
          continue;
        }
      }
      companyUpgraded++;
      cp.cumulativeUpgraded++;
      stats[j.source].upgradedDirect++;
      if (examples.length < 15) {
        examples.push({ source: j.source, company: j.company, title: j.title, newUrl: dest.selectedUrl, via: viaTag });
      }
    }
    cp.processedCompanies[norm] = {
      status: companyUpgraded > 0 || pool.length > 0 ? 'hit' : 'miss',
      via: viaTag || undefined,
      checkedAt: new Date().toISOString(),
    };
    if (!dryRun && processedInRun % batchSize === 0) saveCheckpoint(cp);
  }
  if (!dryRun) saveCheckpoint(cp);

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
    movedToDraft,
    elapsedSec: Number(((Date.now() - t0) / 1000).toFixed(1)),
    uniqueUnresolvedCompanies: companyEntries.length,
    processedInRun,
    skippedCachedMisses,
    companiesProbedForNewBoards: probedCount,
    cachedBoardCount: Object.keys(cp.cachedBoards).length,
    cumulativeUpgraded: cp.cumulativeUpgraded,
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
