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
import { discoverCompanyIntelligence, needsCompanyIntelligence } from '../services/catalog/companyIntelligence.js';
import { computeContentHash, type FirestoreCompanyRecord } from '../services/catalog/catalogSchema.js';
import { chooseLatestCheckpoint, advanceDiscoveryCursor, sameEmployer } from '../services/ingestion/discoveryIntegrity.js';
import { clearFirestoreCatalogCache } from '../services/catalog/catalogProvider.js';
import { syncDiscoveredBoardsToFirestore } from '../services/catalog/firestoreDiscoverySync.js';
import { fetchAtsBoard, type SupportedAtsType } from '../services/ingestion/adapters/ats.js';

const LOCAL_CP_PATH = resolve(process.cwd(), '../artifacts/company-enrichment-checkpoint.json');
interface EnrichmentCheckpoint {
  lastCursor: string | null;
  checked: number;
  enriched: number;
  skippedNoDomain: number;
  status: 'running' | 'paused_quota' | 'completed';
  updatedAt: string;
}

function loadLocalCp(): EnrichmentCheckpoint {
  if (existsSync(LOCAL_CP_PATH)) {
    try {
      return JSON.parse(readFileSync(LOCAL_CP_PATH, 'utf8')) as EnrichmentCheckpoint;
    } catch {
      // fall through
    }
  }
  return { lastCursor: null, checked: 0, enriched: 0, skippedNoDomain: 0, status: 'running', updatedAt: new Date().toISOString() };
}

function saveLocalCp(cp: EnrichmentCheckpoint): void {
  cp.updatedAt = new Date().toISOString();
  mkdirSync(dirname(LOCAL_CP_PATH), { recursive: true });
  writeFileSync(LOCAL_CP_PATH, JSON.stringify(cp, null, 2));
}

function getArg(prefix: string): string | undefined {
  return process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const limit = Math.min(200, Math.max(1, Number.parseInt(getArg('--limit=') || '40', 10) || 40));

  const probe = await probeFirestoreConnection();
  if (!probe.ok) {
    console.error(`Firestore unavailable (${probe.status}): ${probe.message}`);
    process.exitCode = 1;
    return;
  }

  if (process.argv.includes('--audit')) {
    const fields = ['website', 'logo_url', 'careers_url', 'description', 'headquarters', 'industry', 'founded_year', 'employee_size', 'linkedin_url', 'ats_identifier'] as const;
    const coverage: Record<string, number> = Object.fromEntries(fields.map((key) => [key, 0]));
    let total = 0;
    let cursor: string | null = null;
    while (true) {
      const page: Array<{ id: string; data: FirestoreCompanyRecord }> = await runFirestoreQuery<FirestoreCompanyRecord>({
        from: [{ collectionId: 'companies' }],
        ...(cursor ? { where: { fieldFilter: { field: { fieldPath: '__name__' }, op: 'GREATER_THAN', value: { referenceValue: `projects/${probe.projectId}/databases/${probe.databaseId}/documents/companies/${cursor}` } } } } : {}),
        orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }], limit: 200,
      }, 200);
      for (const doc of page) {
        total++;
        for (const field of fields) if (doc.data[field]) coverage[field]++;
      }
      if (page.length < 200) break;
      cursor = page[page.length - 1].id;
    }
    console.log(JSON.stringify({ audit: true, total, coverage, quota: firestoreQuota.snapshot(), note: 'Field presence counts; not proof every stored value is verified.' }, null, 2));
    return;
  }

  let cp = loadLocalCp();
  if (!dryRun) {
    const remote = await getFirestoreDoc<EnrichmentCheckpoint>('sync_checkpoints', 'company_enrichment').catch(() => null);
    cp = !existsSync(LOCAL_CP_PATH) && remote?.data ? remote.data : chooseLatestCheckpoint(cp, remote?.data);
  }

  const queryFilters: Array<Record<string, unknown>> = [];
  if (cp.lastCursor) {
    queryFilters.push({
      fieldFilter: {
        field: { fieldPath: '__name__' },
        op: 'GREATER_THAN',
        value: { referenceValue: `projects/${probe.projectId}/databases/${probe.databaseId}/documents/companies/${cp.lastCursor}` },
      },
    });
  }

  const docs = await runFirestoreQuery<FirestoreCompanyRecord>(
    {
      from: [{ collectionId: 'companies' }],
      ...(queryFilters.length ? { where: queryFilters[0] } : {}),
      orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
      limit,
    },
    limit,
  );

  let checked = 0;
  let enriched = 0;
  let skippedNoDomain = 0;
  let pausedQuota = false;
  let lastCursor = cp.lastCursor;

  let failed = 0;
  let timeBound = false;
  const deadline = Date.now() + 10 * 60_000;
  let discoveredBoards = 0;
  const supported = new Set(['greenhouse', 'lever', 'ashby', 'workable', 'smartrecruiters', 'recruitee', 'rippling', 'breezy', 'pinpoint']);
  for (const doc of docs) {
    if (Date.now() >= deadline) { timeBound = true; break; }
    const c = doc.data;
    checked++;
    // Bound per-run work. Every item is reachable again in the next catalog cycle.
    if (!needsCompanyIntelligence(c) && c.verified) {
      lastCursor = advanceDiscoveryCursor(lastCursor, doc.id, 'handled');
      continue;
    }
    const result = await discoverCompanyIntelligence(c);
    const patch = result.patch;
    if (!result.evidence) skippedNoDomain++;
    try {
      if (Object.keys(patch).length) {
        if (!dryRun) {
          await updateFirestoreDoc('companies', doc.id, {
            ...patch, updated_at: new Date().toISOString(),
            content_hash: computeContentHash({ ...c, ...patch }),
          });
          clearFirestoreCatalogCache();
        }
        enriched++;
      }
      // An embedded board on an identity-verified employer website is ownership evidence.
      // Require a fresh public board with real vacancies before registering it.
      if (!dryRun && result.evidence) {
        for (const board of result.boardCandidates.filter((b) => supported.has(b.type))) {
          if (board.type === c.ats_type && board.slug === c.ats_identifier) continue;
          const existing = await getFirestoreDoc<{ enabled?: boolean; name?: string; evidence?: string }>('ats_boards', `${board.type}_${board.slug.toLowerCase().replace(/[^a-z0-9_-]/g, '_')}`);
          if (existing) {
            if (!c.ats_identifier && existing.data.enabled === true && existing.data.evidence && sameEmployer(c.name, existing.data.name)) {
              const boardPatch = { ats_type: board.type, ats_identifier: board.slug, careers_url: patch.careers_url ?? c.careers_url ?? board.boardUrl };
              await updateFirestoreDoc('companies', doc.id, { ...boardPatch, content_hash: computeContentHash({ ...c, ...patch, ...boardPatch }), updated_at: new Date().toISOString() });
              Object.assign(c, boardPatch);
            }
            continue; // do not re-enable an intentionally disabled board
          }
          const jobs = await fetchAtsBoard({ atsType: board.type as SupportedAtsType, identifier: board.slug, companyName: c.name });
          if (!jobs.length) continue;
          const sync = await syncDiscoveredBoardsToFirestore([{
            type: board.type, slug: board.slug, name: c.name, boardUrl: board.boardUrl,
            evidence: patch.website ?? c.website ?? board.boardUrl, ownershipEvidence: 'embedded_on_official_site',
            activeVacancies: jobs.length, companyWebsiteUrl: patch.website ?? c.website,
            discoveredFrom: 'company_intelligence', verifiedAt: new Date().toISOString(),
          }], undefined, { boardsOnly: true });
          if (sync.quotaBlocked || sync.errors.length) throw new Error('Company ATS registration pending: ' + sync.errors.join('; '));
          discoveredBoards += sync.boardsInserted;
          if (!c.ats_identifier) {
            const boardPatch = { ats_type: board.type, ats_identifier: board.slug, careers_url: patch.careers_url ?? c.careers_url ?? board.boardUrl };
            await updateFirestoreDoc('companies', doc.id, { ...boardPatch, content_hash: computeContentHash({ ...c, ...patch, ...boardPatch }), updated_at: new Date().toISOString() });
            Object.assign(c, boardPatch);
          }
        }
      }
      lastCursor = advanceDiscoveryCursor(lastCursor, doc.id, 'handled');
    } catch (err) {
      pausedQuota = err instanceof FirestoreQuotaError;
      failed++;
      console.error('Company enrichment retry pending:', doc.id, err instanceof Error ? err.message : String(err));
      // Stop at the first failed record (not continue); no later success can skip it.
      break;
    }
  }

  const complete = docs.length < limit && failed === 0 && !timeBound;
  cp.lastCursor = complete ? null : lastCursor;
  cp.checked += checked;
  cp.enriched += enriched;
  cp.skippedNoDomain += skippedNoDomain;
  cp.status = pausedQuota ? 'paused_quota' : complete ? 'completed' : 'running';
  if (!dryRun) {
    saveLocalCp(cp);
    await setFirestoreDoc('sync_checkpoints', 'company_enrichment', {
      ...cp,
      name: 'company_enrichment',
      updated_at: new Date().toISOString(),
    }).catch(() => { });
  }

  console.log(
    JSON.stringify(
      {
        dryRun,
        checked,
        enriched,
        failed,
        discoveredBoards,
        skippedNoDomain,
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
  console.error('Company enrichment failed:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
