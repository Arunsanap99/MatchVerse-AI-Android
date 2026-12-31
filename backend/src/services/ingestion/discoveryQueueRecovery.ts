import {
  getFirestoreDoc,
  isFirestoreConfigured,
  runFirestoreQuery,
  setFirestoreDoc,
} from '../../lib/firestore.js';
import { persistJobsToFirestorePrimary } from '../catalog/firestoreIngestion.js';
import { clearFirestoreCatalogCache } from '../catalog/catalogProvider.js';
import { clearPublicJobsCache } from '../../routes/recruitment.routes.js';
import { sharedDiscoveryQueue, toFirestoreQueueDocId, type DiscoveryQueueEntry } from './discoveryQueue.js';
import { discoverExactJobUrl } from './exactJobSearch.js';
import { emitScanLog } from './logStream.js';
import type { RawJobCandidate } from './types.js';
import { validateAndNormalizeJobWithReason } from './validator.js';

export interface DiscoveryQueueRecoverySummary {
  ranAt: string;
  checked: number;
  recovered: number;
  inserted: number;
  updated: number;
  officialRecovered: number;
  linkedinRecovered: number;
  rescheduled: number;
  exhausted: number;
  errors: number;
  recoveredItems: Array<{
    companyName: string;
    title: string;
    applyUrl: string;
    destinationType: 'official' | 'linkedin';
    sourceId: string;
  }>;
}

export interface DiscoveryQueueStatus {
  total: number;
  pending: number;
  exhausted: number;
  bySource: Record<string, number>;
  samplePending: Array<{
    id: string;
    key: string;
    sourceId: string;
    companyName: string;
    title: string;
    attempts: number;
    nextRetryAt: string;
    lastError: string | null;
  }>;
  lastRecovery: DiscoveryQueueRecoverySummary | null;
}

const RECOVERY_CHECKPOINT_DOC = 'discovery_queue_recovery';
let recoveryRunning = false;

export async function getDurableDiscoveryQueueStatus(): Promise<DiscoveryQueueStatus> {
  if (!isFirestoreConfigured()) {
    return { total: 0, pending: 0, exhausted: 0, bySource: {}, samplePending: [], lastRecovery: null };
  }
  const [docs, cp] = await Promise.all([
    runFirestoreQuery<DiscoveryQueueEntry & { source_id?: string }>(
      {
        from: [{ collectionId: 'discovery_queue' }],
        limit: 200,
      },
      200,
    ).catch(() => []),
    getFirestoreDoc<DiscoveryQueueRecoverySummary>('sync_checkpoints', RECOVERY_CHECKPOINT_DOC).catch(() => null),
  ]);

  const bySource: Record<string, number> = {};
  let pending = 0;
  let exhausted = 0;
  const samplePending: DiscoveryQueueStatus['samplePending'] = [];

  for (const d of docs) {
    const data = d.data;
    const src = String(data.sourceId ?? data.source_id ?? 'unknown');
    bySource[src] = (bySource[src] ?? 0) + 1;
    if (data.status === 'exhausted') {
      exhausted++;
    } else {
      pending++;
      if (samplePending.length < 15) {
        samplePending.push({
          id: d.id,
          key: data.key ?? d.id,
          sourceId: src,
          companyName: data.companyName ?? String(data.payload?.companyName ?? 'Unknown'),
          title: String(data.payload?.title ?? 'Unresolved vacancy'),
          attempts: typeof data.attempts === 'number' ? data.attempts : 0,
          nextRetryAt: data.nextRetryAt ?? '',
          lastError: data.lastError ?? null,
        });
      }
    }
  }

  return {
    total: docs.length,
    pending,
    exhausted,
    bySource,
    samplePending,
    lastRecovery: cp?.data ?? null,
  };
}

export async function retryDurableDiscoveryQueue(options?: {
  sourceId?: string;
  limit?: number;
  force?: boolean;
}): Promise<DiscoveryQueueRecoverySummary> {
  const ranAt = new Date().toISOString();
  const empty: DiscoveryQueueRecoverySummary = {
    ranAt,
    checked: 0,
    recovered: 0,
    inserted: 0,
    updated: 0,
    officialRecovered: 0,
    linkedinRecovered: 0,
    rescheduled: 0,
    exhausted: 0,
    errors: 0,
    recoveredItems: [],
  };
  if (recoveryRunning || !isFirestoreConfigured()) return empty;
  recoveryRunning = true;

  try {
    const limit = Math.min(50, Math.max(1, options?.limit ?? 15));
    let items: DiscoveryQueueEntry[];
    if (options?.force) {
      const docs = await runFirestoreQuery<DiscoveryQueueEntry & { source_id?: string }>(
        {
          from: [{ collectionId: 'discovery_queue' }],
          where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'pending' } } },
          limit: Math.min(200, limit * 2),
        },
        200,
      );
      items = docs
        .map((d) => d.data)
        .filter((d) => d?.key && (!options.sourceId || d.sourceId === options.sourceId || d.source_id === options.sourceId))
        .slice(0, limit);
    } else {
      items = await sharedDiscoveryQueue.loadDurableDueItems(options?.sourceId, limit);
    }

    const summary: DiscoveryQueueRecoverySummary = { ...empty, checked: items.length };

    for (const entry of items) {
      const payload = (entry.payload ?? {}) as Record<string, unknown>;
      const companyName = String(payload.companyName ?? entry.companyName ?? '').trim();
      const title = String(payload.title ?? '').trim();
      const sourceId = String(entry.sourceId ?? 'hiredoor');
      if (!companyName || !title) {
        await persistBackoff(entry, 'missing_metadata');
        summary.rescheduled++;
        continue;
      }

      try {
        const res = await discoverExactJobUrl(
          {
            companyName,
            title,
            location: typeof payload.location === 'string' ? payload.location : null,
            sourceId,
          },
          { skipCache: Boolean(options?.force) },
        );

        if (res.status !== 'matched' || !res.url) {
          const next = await persistBackoff(entry, res.reason || res.status);
          if (next === 'exhausted') summary.exhausted++;
          else summary.rescheduled++;
          continue;
        }

        const raw: RawJobCandidate = {
          sourceId,
          externalId: typeof payload.externalId === 'string' ? payload.externalId : undefined,
          jobDetailsUrl: typeof payload.jobDetailsUrl === 'string' ? payload.jobDetailsUrl : undefined,
          companyName,
          companyLogoUrl: typeof payload.companyLogoUrl === 'string' ? payload.companyLogoUrl : null,
          title,
          location: typeof payload.location === 'string' ? payload.location : null,
          country: typeof payload.country === 'string' ? payload.country : null,
          remote: Boolean(payload.remote),
          employmentType: typeof payload.employmentType === 'string' ? payload.employmentType : 'Full-time',
          experienceLevel: typeof payload.experienceLevel === 'string' ? payload.experienceLevel : null,
          salaryText: typeof payload.salaryText === 'string' ? payload.salaryText : null,
          descriptionText: typeof payload.descriptionText === 'string' ? payload.descriptionText : null,
          applyUrl: res.url,
          skills: Array.isArray(payload.skills) ? payload.skills.map(String) : [],
          postedAt: typeof payload.postedAt === 'string' ? payload.postedAt : null,
        };

        const validated = validateAndNormalizeJobWithReason(raw);
        if (!validated.job) {
          await persistBackoff(entry, `validation_failed:${validated.reason ?? 'unknown'}`);
          summary.rescheduled++;
          continue;
        }

        const fb = await persistJobsToFirestorePrimary([validated.job]);
        if (fb.jobs.quotaBlocked || fb.jobs.errors.length > 0) {
          await persistBackoff(entry, fb.jobs.errors[0] ?? 'firestore_write_failed');
          summary.errors++;
          continue;
        }

        // Acknowledge queue item ONLY after confirmed Firestore persistence
        await sharedDiscoveryQueue.acknowledgeDurable(entry.key, res.url);
        if (fb.jobs.inserted > 0 || fb.jobs.updated > 0) {
          clearFirestoreCatalogCache();
          clearPublicJobsCache();
        }
        summary.recovered++;
        summary.inserted += fb.jobs.inserted;
        summary.updated += fb.jobs.updated;
        const isLi = res.destinationType === 'linkedin_exact_job' || /linkedin\.com\/jobs\/view\/\d+/i.test(res.url);
        if (isLi) summary.linkedinRecovered++;
        else summary.officialRecovered++;
        summary.recoveredItems.push({
          companyName,
          title,
          applyUrl: res.url,
          destinationType: isLi ? 'linkedin' : 'official',
          sourceId,
        });
        emitScanLog({
          sourceId,
          sourceName: 'QueueRecovery',
          message: `Recovered "${title}" (${companyName}) -> ${res.url} [${isLi ? 'Apply on LinkedIn' : 'official'}]`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        summary.errors++;
        await persistBackoff(entry, msg);
      }
    }

    await setFirestoreDoc('sync_checkpoints', RECOVERY_CHECKPOINT_DOC, {
      ...summary,
      updated_at: new Date().toISOString(),
    }).catch(() => {});

    return summary;
  } finally {
    recoveryRunning = false;
  }
}

async function persistBackoff(entry: DiscoveryQueueEntry, error: string): Promise<'pending' | 'exhausted'> {
  const attempts = (typeof entry.attempts === 'number' ? entry.attempts : 0) + 1;
  const maxAttempts = typeof entry.maxAttempts === 'number' ? entry.maxAttempts : 5;
  const status: 'pending' | 'exhausted' = attempts >= maxAttempts ? 'exhausted' : 'pending';
  const backoffMs = Math.min(24 * 60 * 60 * 1000, 30 * 60 * 1000 * 2 ** (attempts - 1));
  const nextRetryAt = new Date(Date.now() + backoffMs).toISOString();
  const updated: DiscoveryQueueEntry = {
    ...entry,
    attempts,
    maxAttempts,
    status,
    nextRetryAt,
    lastError: error.slice(0, 200),
    updatedAt: new Date().toISOString(),
  };
  const docId = toFirestoreQueueDocId(entry.key);
  await setFirestoreDoc('discovery_queue', docId, {
    ...updated,
    source_id: updated.sourceId ?? null,
    updated_at: updated.updatedAt,
  }).catch(() => {});
  return status;
}
