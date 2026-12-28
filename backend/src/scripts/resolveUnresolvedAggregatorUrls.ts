import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import '../config/runtime.js';
import {
  firestoreQuota,
  FirestoreQuotaError,
  getFirestoreDoc,
  probeFirestoreConnection,
  runFirestoreQuery,
  setFirestoreDoc,
  updateFirestoreDoc,
} from '../lib/firestore.js';
import type { FirestoreJobRecord } from '../services/catalog/catalogSchema.js';
import { isAggregatorListingHost, resolvePermittedRedirect, sanitizeHttpUrl } from '../services/ingestion/directApply.js';
import { resolveLeadWithEvidence, computeTitleSimilarity, normalizeCompanyName, type VerifiedCatalogJob } from '../services/ingestion/leadResolver.js';
import { extractExactLinkedInJob, isSafePublicFetchUrl, resolveUniversalDestination } from '../services/ingestion/universalResolver.js';
import { boards } from '../services/ingestion/urlVerifier.js';
import { fetchAtsBoard, type SupportedAtsType } from '../services/ingestion/adapters/ats.js';

const boardsByNormName = new Map<string, Array<{ type: SupportedAtsType; slug: string; name: string }>>();
for (const [type, slug, name] of boards) {
  const k = normalizeCompanyName(name);
  if (!k) continue;
  const list = boardsByNormName.get(k) ?? [];
  list.push({ type: type as SupportedAtsType, slug, name });
  boardsByNormName.set(k, list);
}
const companyBoardCache = new Map<string, VerifiedCatalogJob[]>();

async function getCompanyVerifiedJobs(companyName: string): Promise<VerifiedCatalogJob[]> {
  const norm = normalizeCompanyName(companyName);
  if (!norm) return [];
  if (companyBoardCache.has(norm)) return companyBoardCache.get(norm)!;
  const out: VerifiedCatalogJob[] = [];
  for (const b of (boardsByNormName.get(norm) ?? []).slice(0, 2)) {
    try {
      const liveJobs = await fetchAtsBoard({ atsType: b.type, identifier: b.slug, companyName: b.name });
      for (const j of liveJobs) {
        if (!j.applyUrl) continue;
        try { if (isAggregatorListingHost(new URL(j.applyUrl).hostname)) continue; } catch { continue; }
        out.push({
          companyName: j.companyName || b.name,
          title: j.title,
          location: j.location,
          applyUrl: j.applyUrl,
          sourceId: b.type,
          postedAt: j.postedAt,
        });
      }
    } catch {
      // non-fatal transient board error
    }
  }
  companyBoardCache.set(norm, out);
  return out;
}

async function discoverOfficialUrlFromJsonLd(
  careersUrl: string | null | undefined,
  companyName: string,
  title: string,
  location: string | null | undefined,
): Promise<string | null> {
  if (!careersUrl || !isSafePublicFetchUrl(careersUrl)) return null;
  try {
    const res = await fetch(careersUrl, {
      redirect: 'follow',
      headers: {
        Accept: 'text/html',
        'User-Agent': 'MatchVerse-Discovery/1.0 (+https://matchverse-ai-android.onrender.com)',
      },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok || !(res.headers.get('content-type') || '').toLowerCase().includes('text/html')) return null;
    const html = (await res.text()).slice(0, 200_000);
    const blocks = html.match(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) ?? [];
    const candidates: Array<{ url?: string; title?: string; location?: string }> = [];
    const visit = (node: unknown) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const item of node) visit(item);
        return;
      }
      const obj = node as Record<string, unknown>;
      if (obj['@graph']) visit(obj['@graph']);
      if (String(obj['@type'] ?? '').toLowerCase() === 'jobposting' && typeof obj.url === 'string' && typeof obj.title === 'string') {
        const loc = obj.jobLocation && typeof obj.jobLocation === 'object' ? JSON.stringify(obj.jobLocation) : undefined;
        candidates.push({ url: obj.url, title: obj.title, location: loc });
      }
    };
    for (const block of blocks) {
      const inner = block.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '').trim();
      try {
        visit(JSON.parse(inner));
      } catch {
        continue;
      }
    }
    let bestUrl: string | null = null;
    let bestSim = 0;
    for (const c of candidates) {
      if (!c.url || !c.title) continue;
      const clean = sanitizeHttpUrl(c.url);
      if (!clean) continue;
      const dest = resolveUniversalDestination({ officialEmployerUrl: clean, atsUrl: clean });
      if (dest.destinationType !== 'official_direct_apply' && dest.destinationType !== 'official_ats_apply') continue;
      const sim = computeTitleSimilarity(title, c.title);
      if (sim >= 0.6 && sim > bestSim && dest.selectedUrl) {
        bestSim = sim;
        bestUrl = dest.selectedUrl;
      }
    }
    void companyName;
    void location;
    return bestUrl;
  } catch {
    return null;
  }
}
import { discoverExactJobUrl, getConfiguredSearchProvider } from '../services/ingestion/exactJobSearch.js';
import { discoverUrlsViaSitemapAndCommonCrawl } from '../services/ingestion/sitemapAndCrawlDiscovery.js';

function extractCandidatesFromDescription(
  desc: string | null | undefined,
  sourceId: string | null | undefined,
): { directUrl: string | null; linkedinUrl: string | null; blockedAggregator: number } {
  if (!desc) return { directUrl: null, linkedinUrl: null, blockedAggregator: 0 };
  const decodedDesc = desc
    .replace(/&quot;/gi, '"')
    .replace(/&#(?:34|x22);/gi, '"')
    .replace(/&#(?:39|x27);/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&');
  const urls = decodedDesc.match(/https?:\/\/[^\s"'<>)\]]+/gi) ?? [];
  let directUrl: string | null = null;
  let linkedinUrl: string | null = null;
  let blockedAggregator = 0;
  for (const raw of urls) {
    const clean = sanitizeHttpUrl(raw.replace(/[.,;]+$/, ''));
    if (!clean) continue;
    const li = extractExactLinkedInJob(clean);
    if (li && !linkedinUrl) {
      linkedinUrl = li.canonicalUrl;
      continue;
    }
    try {
      const host = new URL(clean).hostname.toLowerCase();
      if (isAggregatorListingHost(host)) {
        blockedAggregator++;
        continue;
      }
      const dest = resolveUniversalDestination({ atsUrl: clean, sourceId });
      if (!directUrl && dest.selectedUrl && (dest.destinationType === 'official_direct_apply' || dest.destinationType === 'official_ats_apply')) {
        directUrl = dest.selectedUrl;
      }
    } catch {
      continue;
    }
  }
  return { directUrl, linkedinUrl, blockedAggregator };
}

const LOCAL_CP_PATH = resolve(process.cwd(), '../artifacts/url-resolution-checkpoint.json');

interface UrlResolutionCheckpoint {
  lastCursor: string | null;
  scanned: number;
  resolved: number;
  unchanged: number;
  status: 'running' | 'paused_quota' | 'completed';
  updatedAt: string;
}

function getArg(prefix: string): string | undefined {
  return process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}

function loadLocalCp(): UrlResolutionCheckpoint {
  if (existsSync(LOCAL_CP_PATH)) {
    try {
      return JSON.parse(readFileSync(LOCAL_CP_PATH, 'utf8')) as UrlResolutionCheckpoint;
    } catch {
      // fall through
    }
  }
  return {
    lastCursor: null,
    scanned: 0,
    resolved: 0,
    unchanged: 0,
    status: 'running',
    updatedAt: new Date().toISOString(),
  };
}

function saveLocalCp(cp: UrlResolutionCheckpoint): void {
  cp.updatedAt = new Date().toISOString();
  mkdirSync(dirname(LOCAL_CP_PATH), { recursive: true });
  writeFileSync(LOCAL_CP_PATH, JSON.stringify(cp, null, 2));
}

function isAggregatorUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    return isAggregatorListingHost(new URL(url).hostname);
  } catch {
    return false;
  }
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const limit = Math.min(200, Math.max(1, Number.parseInt(getArg('--limit=') || '50', 10) || 50));

  const probe = await probeFirestoreConnection();
  if (!probe.ok) {
    console.error(`Firestore unavailable (${probe.status}): ${probe.message}`);
    process.exitCode = 1;
    return;
  }

  const cp = loadLocalCp();
  if (!existsSync(LOCAL_CP_PATH) && !dryRun) {
    const remote = await getFirestoreDoc<UrlResolutionCheckpoint>('sync_checkpoints', 'url_resolution').catch(() => null);
    if (remote?.data?.lastCursor) {
      cp.lastCursor = remote.data.lastCursor;
      cp.scanned = remote.data.scanned ?? 0;
      cp.resolved = remote.data.resolved ?? 0;
      cp.unchanged = remote.data.unchanged ?? 0;
    }
  }

  // Load a bounded pool of verified direct ATS/employer jobs to match against
  const directPoolDocs = await runFirestoreQuery<FirestoreJobRecord>(
    {
      from: [{ collectionId: 'jobs' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'published' } } },
            { fieldFilter: { field: { fieldPath: 'apply_url_kind' }, op: 'EQUAL', value: { stringValue: 'direct' } } },
          ],
        },
      },
      limit: 300,
    },
    300,
  ).catch(() => []);

  const verifiedPool: VerifiedCatalogJob[] = directPoolDocs
    .map((d) => ({
      companyName: d.data.company_name,
      title: d.data.title,
      location: d.data.location,
      applyUrl: d.data.apply_url,
      sourceId: d.data.source_id,
      postedAt: d.data.posted_at,
    }))
    .filter((j) => j.applyUrl && !isAggregatorUrl(j.applyUrl));

  const whereClause: Record<string, unknown> = cp.lastCursor
    ? {
        fieldFilter: {
          field: { fieldPath: '__name__' },
          op: 'GREATER_THAN',
          value: { referenceValue: `projects/${probe.projectId}/databases/${probe.databaseId}/documents/jobs/${cp.lastCursor}` },
        },
      }
    : {
        fieldFilter: {
          field: { fieldPath: 'status' },
          op: 'IN',
          value: { arrayValue: { values: [{ stringValue: 'published' }, { stringValue: 'draft' }] } },
        },
      };

  const docs = await runFirestoreQuery<FirestoreJobRecord>(
    {
      from: [{ collectionId: 'jobs' }],
      where: whereClause,
      orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
      limit,
    },
    limit,
  );

  let scanned = 0;
  let aggregatorSeen = 0;
  let resolved = 0;
  let linkedinUpgradedToOfficial = 0;
  let exactLinkedinMatches = 0;
  let blockedAggregatorRedirects = 0;
  let unchanged = 0;
  let pausedQuota = false;
  let lastCursor = cp.lastCursor;

  for (const doc of docs) {
    const j = doc.data;
    scanned++;
    if (j.status !== 'published' && j.status !== 'draft') {
      lastCursor = doc.id;
      continue;
    }

    const isExistingLinkedin = Boolean(extractExactLinkedInJob(j.apply_url));
    const currentIsAggregator = isAggregatorUrl(j.apply_url) || j.apply_url_kind === 'listing';
    if (!currentIsAggregator && !isExistingLinkedin) continue;
    if (currentIsAggregator) aggregatorSeen++;

    // Stage 1: Extract permitted direct/ATS links & exact LinkedIn job URLs from description
    const descCandidates = extractCandidatesFromDescription(j.description_text, j.source_id);
    blockedAggregatorRedirects += descCandidates.blockedAggregator;
    if (descCandidates.linkedinUrl) exactLinkedinMatches++;

    // Stage 2: Independent employer ATS vacancy match (verified pool + cached live ATS board API!)
    let match: { matched: boolean; applyUrl: string; matchedSourceId?: string | null } = descCandidates.directUrl
      ? { matched: true, applyUrl: descCandidates.directUrl, matchedSourceId: j.source_id }
      : resolveLeadWithEvidence(
          {
            companyName: j.company_name,
            title: j.title,
            location: j.location,
            postedAt: j.posted_at,
          },
          verifiedPool,
        );

    if (!match.matched) {
      const companyLivePool = await getCompanyVerifiedJobs(j.company_name);
      if (companyLivePool.length) {
        match = resolveLeadWithEvidence(
          { companyName: j.company_name, title: j.title, location: j.location, postedAt: j.posted_at },
          companyLivePool,
        );
      }
    }

    // Stage 2.2: Official careers page JobPosting structured-data discovery (prioritized before LinkedIn!)
    if (!match.matched && j.company_careers_url && !isAggregatorUrl(j.company_careers_url)) {
      const jsonLdUrl = await discoverOfficialUrlFromJsonLd(j.company_careers_url, j.company_name, j.title, j.location);
      if (jsonLdUrl) {
        match = { matched: true, applyUrl: jsonLdUrl, matchedSourceId: j.source_id };
      }
    }

    // Stage 2.3: Free official employer sitemap.xml + Common Crawl public CDX index
    if (!match.matched && j.company_website_url && !isAggregatorUrl(j.company_website_url)) {
      try {
        const domain = new URL(j.company_website_url).hostname.replace(/^www\./, '');
        const ccHit = await discoverUrlsViaSitemapAndCommonCrawl(domain, j.title);
        if (ccHit) {
          match = { matched: true, applyUrl: ccHit.url, matchedSourceId: j.source_id };
        }
      } catch {
        // non-fatal
      }
    }

    // Stage 2.5: Authorized independent exact-job search API (Brave / Google CSE / Serper)
    let searchLinkedinUrl: string | null = null;
    if (!match.matched && getConfiguredSearchProvider()) {
      const searched = await discoverExactJobUrl({
        companyName: j.company_name,
        title: j.title,
        location: j.location,
        sourceId: j.source_id,
      });
      if (searched.status === 'matched' && searched.url) {
        if (searched.destinationType === 'linkedin_exact_job') {
          searchLinkedinUrl = searched.url;
          exactLinkedinMatches++;
        } else {
          match = { matched: true, applyUrl: searched.url, matchedSourceId: j.source_id };
        }
      }
    }

    if (!match.matched || !match.applyUrl) {
      if (searchLinkedinUrl && !dryRun) {
        // Store exact canonical LinkedIn reference on job_details_url without enabling aggregator Apply Now
        await updateFirestoreDoc('jobs', doc.id, {
          linkedin_job_url: searchLinkedinUrl,
          updated_at: new Date().toISOString(),
        }).catch(() => {});
      }
      unchanged++;
      continue;
    }

    // Stage 3: Verify final destination does not indirectly redirect to an aggregator
    let finalUrl = match.applyUrl;
    if (descCandidates.directUrl) {
      const hopped = await resolvePermittedRedirect(match.applyUrl, { timeoutMs: 4000, maxHops: 3 });
      if (isAggregatorUrl(hopped.finalUrl)) {
        blockedAggregatorRedirects++;
        unchanged++;
        continue;
      }
      if (hopped.ok && hopped.finalUrl) finalUrl = hopped.finalUrl;
    }

    const dest = resolveUniversalDestination({
      atsUrl: finalUrl,
      linkedinUrl: descCandidates.linkedinUrl,
      originalSourceUrl: j.apply_url,
      sourceId: match.matchedSourceId ?? j.source_id,
    });
    if (!dest.selectedUrl || (dest.destinationType !== 'official_direct_apply' && dest.destinationType !== 'official_ats_apply')) {
      unchanged++;
      continue;
    }

    if (!dryRun) {
      try {
        await updateFirestoreDoc('jobs', doc.id, {
          apply_url: dest.selectedUrl,
          apply_url_kind: 'direct',
          status: 'published',
          job_details_url: j.job_details_url ?? j.apply_url,
          updated_at: new Date().toISOString(),
        });
      } catch (err) {
        if (err instanceof FirestoreQuotaError) {
          pausedQuota = true;
          break;
        }
        continue;
      }
    }
    lastCursor = doc.id;
    resolved++;
    if (isExistingLinkedin) linkedinUpgradedToOfficial++;
  }

  cp.lastCursor = docs.length < limit && !pausedQuota ? null : lastCursor;
  cp.scanned += scanned;
  cp.resolved += resolved;
  cp.unchanged += unchanged;
  cp.status = pausedQuota ? 'paused_quota' : docs.length < limit ? 'completed' : 'running';

  if (!dryRun) {
    saveLocalCp(cp);
    await setFirestoreDoc('sync_checkpoints', 'url_resolution', {
      ...cp,
      name: 'url_resolution',
      updated_at: new Date().toISOString(),
    }).catch(() => {});
  }

  console.log(
    JSON.stringify(
      {
        dryRun,
        searchProvider: getConfiguredSearchProvider(),
        verifiedPoolSize: verifiedPool.length,
        scanned,
        aggregatorSeen,
        resolved,
        linkedinUpgradedToOfficial,
        exactLinkedinMatches,
        blockedAggregatorRedirects,
        unchanged,
        pausedQuota,
        checkpointStatus: cp.status,
        lastCursor: cp.lastCursor,
        quota: firestoreQuota.snapshot(),
      },
      null,
      2,
    ),
  );
}

void main().catch((err) => {
  console.error('URL resolution failed:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
