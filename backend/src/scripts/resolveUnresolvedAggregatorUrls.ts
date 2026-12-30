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
import { computeContentHash, type FirestoreJobRecord } from '../services/catalog/catalogSchema.js';
import { clearFirestoreCatalogCache, getFirestoreCompanyById, listEnabledFirestoreAtsBoards } from '../services/catalog/catalogProvider.js';
import { extractVerifiedDomain, safeFetch } from '../services/companyBrand.js';
import { advanceDiscoveryCursor, chooseLatestCheckpoint, isResolutionCandidate, sameEmployer, isDeadlineOpen, officialPostingReferences } from '../services/ingestion/discoveryIntegrity.js';
import { isAggregatorListingHost, sanitizeHttpUrl } from '../services/ingestion/directApply.js';
import { computeTitleSimilarity, normalizeCompanyName, isLocationCompatible, type VerifiedCatalogJob } from '../services/ingestion/leadResolver.js';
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
  for (const b of (boardsByNormName.get(norm) ?? [])) {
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

function exactVacancyMatch(job: FirestoreJobRecord, candidate: { title?: string | null; companyName?: string | null; location?: string | null }): boolean {
  return sameEmployer(job.company_name, candidate.companyName) &&
    computeTitleSimilarity(job.title, candidate.title) >= 0.85 &&
    (!job.location || Boolean(candidate.location)) && isLocationCompatible(job.location, candidate.location);
}

const CLOSED_COPY = /\b(?:no longer accepting applications|position has been filled|job (?:has )?expired|this (?:job|role|position|opening) is (?:closed|no longer available|unavailable)|posting is no longer active)\b/i;
async function inspectOfficialPosting(url: string, job: FirestoreJobRecord, employerDomain: string | null) {
  if (!isSafePublicFetchUrl(url) || isAggregatorUrl(url)) return [];
  const res = await safeFetch(url, { accept: 'text/html', maxBytes: 240_000, timeoutMs: 4_000, rejectHost: isAggregatorListingHost });
  if (!res || res.status !== 200 || !res.contentType.includes('text/html') || isAggregatorUrl(res.finalUrl) || CLOSED_COPY.test(res.body)) return [];
  const ownSite = Boolean(employerDomain && extractVerifiedDomain(res.finalUrl) === employerDomain);
  if (!ownSite) return []; // unverified website cannot establish employer ownership
  return officialPostingReferences(res.body, res.finalUrl)
    .filter((p) => isDeadlineOpen(p.validThrough) && exactVacancyMatch(job, { title: p.title, companyName: p.employer, location: p.location }))
    .flatMap((p) => p.urls.map((link) => ({ link, employerReference: ownSite })));
}

async function confirmDirectUrl(url: string, sourceId: string): Promise<string | null> {
  if (!isSafePublicFetchUrl(url) || isAggregatorUrl(url)) return null;
  const res = await safeFetch(url, { accept: 'text/html', maxBytes: 100_000, timeoutMs: 4_000, rejectHost: isAggregatorListingHost });
  if (!res || res.status !== 200 || isAggregatorUrl(res.finalUrl) || CLOSED_COPY.test(res.body)) return null;
  const before = new URL(url);
  const after = new URL(res.finalUrl);
  const beforeDomain = extractVerifiedDomain(url);
  if (before.hostname !== after.hostname && !(beforeDomain && beforeDomain === extractVerifiedDomain(res.finalUrl))) return null;
  const dest = resolveUniversalDestination({ atsUrl: res.finalUrl, sourceId });
  return dest.destinationType === 'official_direct_apply' || dest.destinationType === 'official_ats_apply' ? dest.selectedUrl : null;
}
import { discoverExactJobUrl, getConfiguredSearchProvider } from '../services/ingestion/exactJobSearch.js';
import { discoverUrlsViaSitemapAndCommonCrawl } from '../services/ingestion/sitemapAndCrawlDiscovery.js';
import { fairInterleaveBySource } from '../services/ingestion/control.js';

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

  let cp = loadLocalCp();
  if (!dryRun) {
    const remote = await getFirestoreDoc<UrlResolutionCheckpoint>('sync_checkpoints', 'url_resolution').catch(() => null);
    cp = !existsSync(LOCAL_CP_PATH) && remote?.data ? remote.data : chooseLatestCheckpoint(cp, remote?.data);
  }

  for (const b of await listEnabledFirestoreAtsBoards().catch(() => [])) {
    if (!b.evidence) continue;
    const key = normalizeCompanyName(b.name);
    const list = boardsByNormName.get(key) ?? [];
    if (!list.some((known) => known.type === b.type && known.slug.toLowerCase() === b.slug.toLowerCase())) {
      list.push({ type: b.type as SupportedAtsType, slug: b.slug, name: b.name });
      boardsByNormName.set(key, list);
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

  // Use document ID ordering across all statuses; eligibility is checked for every record.
  // This avoids inconsistent first/subsequent page filters and missing-index assumptions.
  const whereClause = cp.lastCursor ? {
    fieldFilter: { field: { fieldPath: '__name__' }, op: 'GREATER_THAN',
      value: { referenceValue: `projects/${probe.projectId}/databases/${probe.databaseId}/documents/jobs/${cp.lastCursor}` } },
  } : null;

  const docs = await runFirestoreQuery<FirestoreJobRecord>(
    {
      from: [{ collectionId: 'jobs' }],
      ...(whereClause ? { where: whereClause } : {}),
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

  let failed = 0;
  const deadline = Date.now() + 10 * 60_000;
  let timeBound = false;
  const seenCompanies = new Map<string, Awaited<ReturnType<typeof getFirestoreCompanyById>>>();
  // Fair round-robin across source_id so large sources cannot starve smaller sources;
  // within each source, prioritize fresh, India-eligible, internship/fresher, and expired/aggregator links.
  const rankedDocs = [...docs].sort((a, b) => {
    const score = (r: FirestoreJobRecord) => {
      const postedMs = r.posted_at ? Date.parse(r.posted_at) : NaN;
      const ageDays = Number.isFinite(postedMs) ? (Date.now() - postedMs) / 86_400_000 : Infinity;
      return (
        (ageDays <= 7 ? 2 : ageDays <= 30 ? 1 : 0) +
        (r.apply_url_kind !== 'direct' || isAggregatorUrl(r.apply_url) ? 2 : 0) +
        3 * Number(/india|bengaluru|bangalore|pune|mumbai|noida|gurugram|hyderabad|chennai|delhi|kolkata|, in$/i.test(r.location || '')) +
        2 * Number(/intern|entry.level|junior|off.campus|graduate|fresher/i.test(r.title || ''))
      );
    };
    return score(b.data) - score(a.data);
  });
  const fairDocs = fairInterleaveBySource(rankedDocs, (d) => d.data.source_id || 'unknown');

  for (const doc of fairDocs) {
    if (Date.now() >= deadline) { timeBound = true; break; }
    const j = doc.data;
    scanned++;
    const existingLinkedin = extractExactLinkedInJob(j.apply_url);
    const currentIsAggregator = isAggregatorUrl(j.apply_url);
    if (!isResolutionCandidate(j, currentIsAggregator, Boolean(existingLinkedin)) || !isDeadlineOpen(j.expires_at)) {
      lastCursor = advanceDiscoveryCursor(lastCursor, doc.id, 'handled');
      continue;
    }
    if (currentIsAggregator || j.apply_url_kind !== 'direct') aggregatorSeen++;
    try {
      const desc = extractCandidatesFromDescription(j.description_text, j.source_id);
      blockedAggregatorRedirects += desc.blockedAggregator;
      let company = j.company_id ? seenCompanies.get(j.company_id) : null;
      if (j.company_id && company === undefined) {
        company = await getFirestoreCompanyById(j.company_id);
        seenCompanies.set(j.company_id, company);
      }
      const domain = company?.verified ? extractVerifiedDomain(company.website ?? company.domain) : null;
      let officialUrl: string | null = null;
      let verifiedLinkedin: string | null = null;
      // A fresh authorized employer ATS feed with a unique strong identity match is authoritative.
      const live = (await getCompanyVerifiedJobs(j.company_name)).filter((c) => exactVacancyMatch(j, c));
      const liveUrls = [...new Set(live.map((c) => c.applyUrl).filter((u): u is string => Boolean(u)))];
      if (liveUrls.length === 1) officialUrl = await confirmDirectUrl(liveUrls[0], j.source_id);
      // Other collected URLs, including search and historical catalog matches, are only leads.
      // Verify current JobPosting identity and expiry on the actual employer/ATS page before publication.
      const candidates = new Set<string>();
      if (desc.directUrl) candidates.add(desc.directUrl);
      for (const c of verifiedPool.filter((p) => exactVacancyMatch(j, p))) if (c.applyUrl) candidates.add(c.applyUrl);
      const careersUrl = company?.careers_url ?? j.company_careers_url;
      if (careersUrl && !isAggregatorUrl(careersUrl)) candidates.add(careersUrl);
      if (domain && !officialUrl) {
        const hit = await discoverUrlsViaSitemapAndCommonCrawl(domain, j.title).catch(() => null);
        if (hit && !isAggregatorUrl(hit.url)) candidates.add(hit.url);
      }
      if (!officialUrl && getConfiguredSearchProvider()) {
        const searched = await discoverExactJobUrl({
          companyName: j.company_name,
          title: j.title,
          location: j.location,
          sourceId: j.source_id,
          companyDomain: domain,
          careersUrl: careersUrl ?? null,
        });
        if (searched.status === 'matched' && searched.url && !extractExactLinkedInJob(searched.url)) candidates.add(searched.url);
        // Search snippets alone do not establish current vacancy availability.
      }
      if (!officialUrl) {
        for (const candidate of candidates) {
          for (const ref of await inspectOfficialPosting(candidate, j, domain)) {
            const li = extractExactLinkedInJob(ref.link);
            if (li) {
              // Never scrape LinkedIn. The matching, current employer-owned JobPosting
              // explicitly references this canonical vacancy ID.
              if (ref.employerReference) verifiedLinkedin = li.canonicalUrl;
              continue;
            }
            if (!ref.employerReference && !liveUrls.includes(ref.link) && ref.link !== candidate) continue;
            const url = await confirmDirectUrl(ref.link, j.source_id);
            if (url) { officialUrl = url; break; }
          }
          if (officialUrl) break;
        }
      }
      const selected = officialUrl ?? verifiedLinkedin;
      if (!selected || (selected === j.apply_url && j.status === 'published' && j.apply_url_kind === 'direct')) {
        unchanged++;
        lastCursor = advanceDiscoveryCursor(lastCursor, doc.id, 'handled');
        continue;
      }
      const patch = {
        apply_url: selected, apply_url_kind: 'direct' as const, status: 'published' as const,
        job_details_url: j.job_details_url ?? j.apply_url,
        vacancy_verified: true, vacancy_verified_at: new Date().toISOString(),
        ...(verifiedLinkedin ? { linkedin_job_url: verifiedLinkedin } : {}),
        updated_at: new Date().toISOString(),
      };
      if (!dryRun) {
        await updateFirestoreDoc('jobs', doc.id, { ...patch, content_hash: computeContentHash({ ...j, ...patch }) });
        clearFirestoreCatalogCache();
      }
      if (!officialUrl && verifiedLinkedin) exactLinkedinMatches++;
      if (officialUrl && existingLinkedin) linkedinUpgradedToOfficial++;
      resolved++;
      lastCursor = advanceDiscoveryCursor(lastCursor, doc.id, 'handled');
    } catch (err) {
      failed++;
      pausedQuota = err instanceof FirestoreQuotaError;
      console.error('URL resolution retry pending:', doc.id, err instanceof Error ? err.message : String(err));
      break;
    }
  }

  const complete = docs.length < limit && failed === 0 && !timeBound;
  cp.lastCursor = complete ? null : lastCursor;
  cp.scanned += scanned;
  cp.resolved += resolved;
  cp.unchanged += unchanged;
  cp.status = pausedQuota ? 'paused_quota' : complete ? 'completed' : 'running';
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
        failed,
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
