import '../config/runtime.js';
import {
  firestoreQuota,
  FirestoreQuotaError,
  probeFirestoreConnection,
  runFirestoreQuery,
  updateFirestoreDoc,
} from '../lib/firestore.js';
import {
  extractVerifiedDomain,
  isRasterLogoUrl,
  parseCompanyHtmlMetadata,
} from '../services/companyBrand.js';
import type { FirestoreCompanyRecord } from '../services/catalog/catalogSchema.js';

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

  const docs = await runFirestoreQuery<FirestoreCompanyRecord>(
    {
      from: [{ collectionId: 'companies' }],
      where: {
        unaryFilter: {
          field: { fieldPath: 'logo_url' },
          op: 'IS_NULL',
        },
      },
      limit,
    },
    limit,
  );

  let checked = 0;
  let enriched = 0;
  let skippedNoDomain = 0;
  let pausedQuota = false;

  for (const doc of docs) {
    const c = doc.data;
    checked++;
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

  console.log(
    JSON.stringify(
      {
        dryRun,
        checked,
        enriched,
        skippedNoDomain,
        pausedQuota,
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
