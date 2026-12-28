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
import {
  extractVerifiedDomain,
  isRasterLogoUrl,
  parseCompanyHtmlMetadata,
} from '../services/companyBrand.js';
import type { FirestoreCompanyRecord } from '../services/catalog/catalogSchema.js';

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

async function fetchWebsiteMeta(website: string) {
  try {
    const res = await fetch(website, {
      redirect: 'follow',
      signal: AbortSignal.timeout(5_000),
      headers: {
        Accept: 'text/html',
        'User-Agent': 'MatchVerseBot/1.0 (+https://matchverse-ai-android.onrender.com)',
      },
    });
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('text/html')) return null;
    const html = (await res.text()).slice(0, 200_000);
    return parseCompanyHtmlMetadata(html, res.url || website);
  } catch {
    return null;
  }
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

  const cp = loadLocalCp();
  if (!existsSync(LOCAL_CP_PATH) && !dryRun) {
    const remote = await getFirestoreDoc<EnrichmentCheckpoint>('sync_checkpoints', 'company_enrichment').catch(() => null);
    if (remote?.data?.lastCursor) {
      cp.lastCursor = remote.data.lastCursor;
      cp.checked = remote.data.checked ?? 0;
      cp.enriched = remote.data.enriched ?? 0;
      cp.skippedNoDomain = remote.data.skippedNoDomain ?? 0;
    }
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

  for (const doc of docs) {
    const c = doc.data;
    checked++;
    lastCursor = doc.id;
    const needsEnrichment = !c.logo_url || !c.description || !c.headquarters || !c.linkedin_url || !c.careers_url;
    if (!needsEnrichment) continue;

    const domain =
      extractVerifiedDomain(c.website) ??
      extractVerifiedDomain(c.careers_url) ??
      (c.domain && !c.domain.includes(' ') ? c.domain : null);
    if (!domain) {
      skippedNoDomain++;
      continue;
    }

    const websiteUrl = c.website || `https://${domain}/`;
    const meta = await fetchWebsiteMeta(websiteUrl);
    if (!meta) continue;

    const patch: Record<string, unknown> = {};
    if (!c.logo_url && meta.logoUrl && isRasterLogoUrl(meta.logoUrl)) {
      patch.logo_url = meta.logoUrl;
      patch.logo_source = meta.logoSource ?? 'official_website';
    }
    if (!c.website) patch.website = websiteUrl;
    if (!c.careers_url && meta.careersUrl) patch.careers_url = meta.careersUrl;
    if (!c.linkedin_url && meta.linkedinUrl) patch.linkedin_url = meta.linkedinUrl;
    if (!c.description && meta.description) patch.description = meta.description.slice(0, 800);
    if (!c.headquarters && meta.headquarters) patch.headquarters = meta.headquarters;
    if (!c.industry && meta.industry) patch.industry = meta.industry;
    if (!c.founded_year && meta.foundedYear) patch.founded_year = meta.foundedYear;
    if (!c.employee_size && meta.employeeSize) patch.employee_size = meta.employeeSize;

    if (!Object.keys(patch).length) continue;
    patch.updated_at = new Date().toISOString();

    if (!dryRun) {
      try {
        await updateFirestoreDoc('companies', doc.id, patch);
      } catch (err) {
        if (err instanceof FirestoreQuotaError) {
          pausedQuota = true;
          break;
        }
        continue;
      }
    }
    enriched++;
  }

  cp.lastCursor = docs.length < limit && !pausedQuota ? null : lastCursor;
  cp.checked += checked;
  cp.enriched += enriched;
  cp.skippedNoDomain += skippedNoDomain;
  cp.status = pausedQuota ? 'paused_quota' : docs.length < limit ? 'completed' : 'running';
  if (!dryRun) {
    saveLocalCp(cp);
    await setFirestoreDoc('sync_checkpoints', 'company_enrichment', {
      ...cp,
      name: 'company_enrichment',
      updated_at: new Date().toISOString(),
    }).catch(() => {});
  }

  console.log(
    JSON.stringify(
      {
        dryRun,
        checked,
        enriched,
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
