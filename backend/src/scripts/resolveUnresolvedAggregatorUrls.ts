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
import { resolveLeadWithEvidence, type VerifiedCatalogJob } from '../services/ingestion/leadResolver.js';
import { extractExactLinkedInJob, resolveUniversalDestination } from '../services/ingestion/universalResolver.js';
import { discoverExactJobUrl, getConfiguredSearchProvider } from '../services/ingestion/exactJobSearch.js';

function extractCandidatesFromDescription(
  desc: string | null | undefined,
  sourceId: string | null | undefined,
): { directUrl: string | null; linkedinUrl: string | null; blockedAggregator: number } {
  if (!desc) return { directUrl: null, linkedinUrl: null, blockedAggregator: 0 };
  const urls = desc.match(/https?:\/\/[^\s"'<>)\]]+/gi) ?? [];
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
          op: 'EQUAL',
          value: { stringValue: 'published' },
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
  let exactLinkedinMatches = 0;
  let blockedAggregatorRedirects = 0;
  let unchanged = 0;
  let pausedQuota = false;
  let lastCursor = cp.lastCursor;

  for (const doc of docs) {
    const j = doc.data;
    scanned++;
    lastCursor = doc.id;
    if (j.status !== 'published') continue;

    const currentIsAggregator = isAggregatorUrl(j.apply_url) || j.apply_url_kind === 'listing';
    if (!currentIsAggregator) continue;
    aggregatorSeen++;

    // Stage 1: Extract permitted direct/ATS links & exact LinkedIn job URLs from description
    const descCandidates = extractCandidatesFromDescription(j.description_text, j.source_id);
    blockedAggregatorRedirects += descCandidates.blockedAggregator;
    if (descCandidates.linkedinUrl) exactLinkedinMatches++;

    // Stage 2: Independent employer ATS vacancy match via verified catalog pool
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
    resolved++;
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
