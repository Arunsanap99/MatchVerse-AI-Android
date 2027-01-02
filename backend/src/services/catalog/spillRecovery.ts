import { firestoreQuota, getPacificDayKey, isFirestoreConfigured } from '../../lib/firestore.js';
import { getSupabaseAdminClient } from '../../lib/supabase.js';
import {
  claimSpillBatchSupabase,
  getEffectiveSubsystemWriteCap,
  markSpillItemDone,
  markSpillItemRetryOrDeadLetter,
  reserveDistributedFirestoreQuota,
} from './distributedReliability.js';
import { isJobWithinFreshnessWindow } from './jobFreshness.js';
import { evaluateJobEligibility } from './jobEligibility.js';
import { compactJobDescription } from './descriptionSanitizer.js';
import {
  clearFirestoreCatalogCache,
  upsertCompaniesIncremental,
  upsertJobsIncremental,
} from './catalogProvider.js';
import { syncDiscoveredBoardsToFirestore, type DiscoveredBoardRecord } from './firestoreDiscoverySync.js';
import {
  computeContentHash,
  type FirestoreCompanyRecord,
  type FirestoreJobRecord,
} from './catalogSchema.js';
import { isDeadlineOpen } from '../ingestion/discoveryIntegrity.js';

export interface DurableSpillQueueCounts {
  pending: number;
  processing: number;
  done: number;
  dead_letter: number;
  total: number;
}

export interface DistributedQuotaSnapshot {
  day_pt: string;
  reads: number;
  writes: number;
  deletes: number;
  by_subsystem: Record<string, { reads?: number; writes?: number; deletes?: number }>;
  updated_at: string | null;
}

export async function getDurableSpillQueueCounts(): Promise<DurableSpillQueueCounts> {
  const admin = getSupabaseAdminClient();
  if (!admin) return { pending: 0, processing: 0, done: 0, dead_letter: 0, total: 0 };
  const statuses = ['pending', 'processing', 'done', 'dead_letter'] as const;
  const counts = await Promise.all(
    statuses.map((st) =>
      admin
        .from('firestore_spill_queue')
        .select('id', { count: 'exact', head: true })
        .eq('status', st)
        .then((r) => r.count ?? 0),
    ),
  );
  const [pending, processing, done, dead_letter] = counts;
  return { pending, processing, done, dead_letter, total: pending + processing + done + dead_letter };
}

export async function getDistributedQuotaToday(): Promise<DistributedQuotaSnapshot | null> {
  const admin = getSupabaseAdminClient();
  if (!admin) return null;
  const dayPt = getPacificDayKey();
  const { data, error } = await admin
    .from('firestore_quota_daily')
    .select('day_pt, reads, writes, deletes, by_subsystem, updated_at')
    .eq('day_pt', dayPt)
    .maybeSingle();
  if (error || !data) {
    return { day_pt: dayPt, reads: 0, writes: 0, deletes: 0, by_subsystem: {}, updated_at: null };
  }
  return {
    day_pt: String(data.day_pt),
    reads: Number(data.reads ?? 0),
    writes: Number(data.writes ?? 0),
    deletes: Number(data.deletes ?? 0),
    by_subsystem: (data.by_subsystem ?? {}) as DistributedQuotaSnapshot['by_subsystem'],
    updated_at: typeof data.updated_at === 'string' ? data.updated_at : null,
  };
}

/**
 * Hydrates in-memory FirestoreQuotaGuard from Supabase `firestore_quota_daily`
 * so daily quota usage survives Render restarts and container deploys.
 */
export async function hydrateFirestoreQuotaFromLedger(): Promise<DistributedQuotaSnapshot | null> {
  const snap = await getDistributedQuotaToday().catch(() => null);
  if (snap) {
    firestoreQuota.applyLedgerState({
      dayPt: snap.day_pt,
      reads: snap.reads,
      writes: snap.writes,
      deletes: snap.deletes,
      updatedAt: snap.updated_at,
    });
  }
  return snap;
}

/**
 * Persists accumulated local quota deltas to `firestore_quota_daily` in Supabase.
 * Never throws; restores deltas on transient Supabase failure.
 */
export async function flushFirestoreQuotaToLedger(subsystem: 'ingestion' | 'discovery' = 'ingestion'): Promise<void> {
  const delta = firestoreQuota.consumePendingDelta();
  if (!delta.reads && !delta.writes && !delta.deletes) return;
  try {
    if (delta.reads > 0) await reserveDistributedFirestoreQuota('read', subsystem, delta.reads);
    if (delta.writes > 0) await reserveDistributedFirestoreQuota('write', subsystem, delta.writes);
    if (delta.deletes > 0) await reserveDistributedFirestoreQuota('delete', subsystem, delta.deletes);
    await hydrateFirestoreQuotaFromLedger();
  } catch {
    firestoreQuota.restorePendingDelta(delta);
  }
}

/**
 * Requeues a claimed spill row back to `pending` WITHOUT burning `attempts`
 * when blocked by global Firestore daily quota exhaustion (`HTTP 429`).
 */
export async function releaseSpillItemForQuotaReset(id: string, prevAttempts: number, reason: string): Promise<void> {
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  const nextTry = new Date(Date.now() + 15 * 60_000).toISOString();
  await admin
    .from('firestore_spill_queue')
    .update({
      status: 'pending',
      attempts: Math.max(0, prevAttempts - 1),
      next_try_at: nextTry,
      claimed_by: null,
      claimed_until: null,
      last_error: reason.slice(0, 500),
      updated_at: new Date().toISOString(),
    })
    .eq('id', id);
}

export interface SpillDrainResult {
  claimed: number;
  replayed: number;
  quotaBlocked: boolean;
  failed: number;
  skipped: boolean;
}

let drainRunning = false;

/**
 * Safely drains a bounded batch from durable `public.firestore_spill_queue`.
 * Uses atomic leases (SKIP LOCKED), never burns attempts on global HTTP 429 quota exhaustion,
 * and stops immediately on the first 429 so Firestore is never hammered.
 */
export interface AdaptiveSpillPlan {
  shouldRun: boolean;
  batchSize: number;
  nextIntervalMs: number;
  globalRemaining: number;
  discoveryReserve: number;
  spillBudget: number;
  reason: string;
}

/**
 * Dynamically adapts spill-queue batch size and drain frequency to remaining
 * Firestore daily write quota while reserving headroom for regular automatic discovery.
 */
export function computeAdaptiveSpillPlan(input: {
  writesUsed: number;
  writeLimit?: number;
  remoteQuotaExhausted?: boolean;
  throttled?: boolean;
  discoveryReserve?: number;
}): AdaptiveSpillPlan {
  const writeLimit = input.writeLimit ?? 19_500;
  const discoveryReserve = input.discoveryReserve ?? 3_900;
  const globalRemaining = Math.max(0, writeLimit - Math.max(0, input.writesUsed));
  const spillBudget = Math.max(0, globalRemaining - discoveryReserve);

  if (input.remoteQuotaExhausted) {
    return {
      shouldRun: false,
      batchSize: 0,
      nextIntervalMs: 15 * 60_000,
      globalRemaining,
      discoveryReserve,
      spillBudget,
      reason: 'remote_quota_429',
    };
  }
  if (input.throttled || spillBudget <= 0) {
    return {
      shouldRun: false,
      batchSize: 0,
      nextIntervalMs: 15 * 60_000,
      globalRemaining,
      discoveryReserve,
      spillBudget,
      reason: 'reserved_for_discovery',
    };
  }
  if (spillBudget >= 10_000) {
    return {
      shouldRun: true,
      batchSize: 200,
      nextIntervalMs: 2 * 60_000,
      globalRemaining,
      discoveryReserve,
      spillBudget,
      reason: 'high_headroom',
    };
  }
  if (spillBudget >= 4_000) {
    return {
      shouldRun: true,
      batchSize: 100,
      nextIntervalMs: 5 * 60_000,
      globalRemaining,
      discoveryReserve,
      spillBudget,
      reason: 'medium_headroom',
    };
  }
  if (spillBudget >= 1_000) {
    return {
      shouldRun: true,
      batchSize: 50,
      nextIntervalMs: 10 * 60_000,
      globalRemaining,
      discoveryReserve,
      spillBudget,
      reason: 'low_headroom',
    };
  }
  return {
    shouldRun: true,
    batchSize: Math.min(20, spillBudget),
    nextIntervalMs: 15 * 60_000,
    globalRemaining,
    discoveryReserve,
    spillBudget,
    reason: 'conservative_trickle',
  };
}

/**
 * Checks whether a queued job payload is already expired by deadline or 30-day freshness window.
 * Used to skip wasteful Firestore writes without deleting any historical queue record.
 */
export function isSpillJobExpired(candidate: Record<string, unknown>, nowMs = Date.now()): boolean {
  const expRaw = typeof candidate.expires_at === 'string' ? candidate.expires_at : null;
  const postedRaw = typeof candidate.posted_at === 'string' ? candidate.posted_at : null;
  const discRaw =
    typeof candidate.first_discovered_at === 'string'
      ? candidate.first_discovered_at
      : typeof candidate.created_at === 'string'
        ? candidate.created_at
        : null;
  if (!isDeadlineOpen(expRaw)) return true;
  return !isJobWithinFreshnessWindow(postedRaw, discRaw, nowMs);
}

/**
 * Idempotently recovers a fresh, eligible job directly into Supabase `public.jobs`
 * using `ignoreDuplicates: true` so existing job IDs, foreign keys, and immutable
 * discovery timestamps are strictly preserved regardless of Firestore quota status.
 */
async function recoverFreshJobToSupabase(payload: Record<string, unknown>): Promise<boolean> {
  const admin = getSupabaseAdminClient();
  if (!admin) return false;
  const eligibility = evaluateJobEligibility(payload);
  if (!eligibility.eligible) return false;
  const id = typeof payload.id === 'string' ? payload.id.trim() : '';
  const fp = typeof payload.fingerprint === 'string' ? payload.fingerprint.trim() : '';
  const ck = typeof payload.canonical_key === 'string' ? payload.canonical_key.trim() : '';
  if (!id || !fp || !ck) return false;
  const nowIso = new Date().toISOString();
  const { error } = await admin.from('jobs').upsert(
    {
      id,
      fingerprint: fp,
      canonical_key: ck,
      company_name: String(payload.company_name ?? '').trim(),
      title: String(payload.title ?? '').trim(),
      location: (payload.location ?? null) as string | null,
      country: (payload.country ?? null) as string | null,
      remote: Boolean(payload.remote),
      employment_type: (payload.employment_type ?? null) as string | null,
      experience_level: (payload.experience_level ?? null) as string | null,
      salary_text: (payload.salary_text ?? null) as string | null,
      apply_url: String(payload.apply_url ?? '').trim(),
      apply_url_kind: String(payload.apply_url_kind ?? 'direct'),
      source_id: String(payload.source_id ?? 'firebase'),
      skills: Array.isArray(payload.skills) ? payload.skills : [],
      status: 'published',
      posted_at: (payload.posted_at ?? null) as string | null,
      first_discovered_at: (payload.first_discovered_at ?? payload.created_at ?? nowIso) as string,
      expires_at: (payload.expires_at ?? new Date(Date.now() + 30 * 86_400_000).toISOString()) as string,
      last_seen_at: nowIso,
    },
    { onConflict: 'id', ignoreDuplicates: true },
  );
  if (error) return false;

  // Timestamp-safe metadata refresh: explicitly OMIT first_discovered_at and posted_at
  // so existing job records receive updated apply URLs, skills, and last_seen_at
  // without ever resetting original discovery or posting timestamps.
  const compactDesc = compactJobDescription(
    typeof payload.description_text === 'string'
      ? payload.description_text
      : typeof payload.description === 'string'
        ? payload.description
        : null,
  );
  const patch: Record<string, unknown> = {
    last_seen_at: nowIso,
    apply_url: String(payload.apply_url ?? '').trim(),
    apply_url_kind: String(payload.apply_url_kind ?? 'direct'),
  };
  if (compactDesc) patch.description_text = compactDesc;
  if (Array.isArray(payload.skills) && payload.skills.length > 0) patch.skills = payload.skills;
  if (typeof payload.salary_text === 'string' && payload.salary_text.trim()) patch.salary_text = payload.salary_text.trim();
  if (typeof payload.location === 'string' && payload.location.trim()) patch.location = payload.location.trim();
  await admin.from('jobs').update(patch).eq('id', id).then(() => {}, () => {});
  return true;
}

export async function drainSpillQueueOnce(options?: {
  workerId?: string;
  limit?: number;
  deadlineMs?: number;
}): Promise<SpillDrainResult> {
  if (drainRunning || !isFirestoreConfigured()) {
    return { claimed: 0, replayed: 0, quotaBlocked: false, failed: 0, skipped: true };
  }
  await hydrateFirestoreQuotaFromLedger();
  const firestoreThrottled = firestoreQuota.snapshot().throttled;

  drainRunning = true;
  try {
    const workerId = options?.workerId ?? `spill-${process.pid}`;
    const limit = Math.min(100, Math.max(1, options?.limit ?? 25));
    const deadline = Date.now() + (options?.deadlineMs ?? 60_000);
    const claimed = await claimSpillBatchSupabase(workerId, limit, 180);
    if (!claimed.length) {
      return { claimed: 0, replayed: 0, quotaBlocked: false, failed: 0, skipped: false };
    }

    let replayed = 0;
    let failed = 0;
    let quotaBlocked = firestoreThrottled;

    // Prioritize freshest verified jobs FIRST (ahead of company_intelligence records)
    // and deduplicate duplicate (kind, id) entries within the batch.
    const seenBatchKeys = new Set<string>();
    const dedupedClaimed: typeof claimed = [];
    const sortedClaimed = [...claimed].sort((a, b) => {
      const ts = (item: (typeof claimed)[number]) => {
        if (item.kind === 'company') return 0; // Process company intelligence after fresh jobs
        if (item.kind === 'source') return -1;
        const p = item.payload as Record<string, unknown>;
        const raw =
          (typeof p.first_discovered_at === 'string' && p.first_discovered_at) ||
          (typeof p.posted_at === 'string' && p.posted_at) ||
          (typeof p.created_at === 'string' && p.created_at) ||
          '';
        return Date.parse(raw) || 0;
      };
      return ts(b) - ts(a);
    });
    for (const item of sortedClaimed) {
      const key = `${item.kind}::${item.id}`;
      if (seenBatchKeys.has(key)) {
        await markSpillItemDone(item.id);
        replayed++;
        continue;
      }
      seenBatchKeys.add(key);
      dedupedClaimed.push(item);
    }

    for (let i = 0; i < dedupedClaimed.length; i++) {
      const row = dedupedClaimed[i];

      // Always skip expired or >30-day stale queued jobs BEFORE reserving any Firestore write quota,
      // even when Firestore is currently throttled (zero deletions — marks done with skipped reason).
      if (row.kind === 'job') {
        const candidate = row.payload as Record<string, unknown>;
        if (isSpillJobExpired(candidate)) {
          await markSpillItemDone(row.id);
          replayed++;
          continue;
        }
        // Supabase-first recovery: ensure fresh eligible jobs enter public.jobs immediately
        // without waiting for Firestore quota resets.
        await recoverFreshJobToSupabase(candidate).catch(() => false);
      }

      if (quotaBlocked || Date.now() >= deadline) {
        await releaseSpillItemForQuotaReset(row.id, row.attempts, quotaBlocked ? 'firestore_quota_429' : 'drain_deadline');
        continue;
      }

      const sub = row.kind === 'source' ? 'discovery' : 'ingestion';
      const todayLedger = await getDistributedQuotaToday().catch(() => null);
      const cap = getEffectiveSubsystemWriteCap(sub, {
        bySubsystem: todayLedger?.by_subsystem ?? {},
      });
      const quota = await reserveDistributedFirestoreQuota('write', sub, 1, { subsystemWriteCap: cap });
      if (!quota.allowed) {
        quotaBlocked = true;
        const blockReason = quota.reason?.includes('subsystem')
          ? `internal_subsystem_reserve:${sub}`
          : quota.reason ?? 'global_daily_write_limit';
        await releaseSpillItemForQuotaReset(row.id, row.attempts, blockReason);
        continue;
      }

      try {
        let ok = false;
        let hitQuota = false;
        let errMsg = 'replay_unacknowledged';

        if (row.kind === 'company') {
          const r = await upsertCompaniesIncremental([row.payload as unknown as FirestoreCompanyRecord]);
          hitQuota = r.quotaBlocked;
          ok = !r.quotaBlocked && !r.errors.length && r.inserted + r.updated + r.skippedUnchanged === 1;
          if (r.errors.length) errMsg = r.errors[0];
        } else if (row.kind === 'job') {
          const job = { ...row.payload } as unknown as FirestoreJobRecord;
          if (!isDeadlineOpen(job.expires_at)) job.status = 'expired';
          job.content_hash = computeContentHash(job as unknown as Record<string, unknown>);
          const r = await upsertJobsIncremental([job], undefined, { skipIfNewer: true });
          hitQuota = r.quotaBlocked;
          ok = !r.quotaBlocked && !r.errors.length && r.inserted + r.updated + r.skippedUnchanged === 1;
          if (r.errors.length) errMsg = r.errors[0];
        } else if (row.kind === 'source' && row.id.startsWith('board_')) {
          const board = row.payload as unknown as DiscoveredBoardRecord;
          if (board.ownershipEvidence && board.type && board.slug && board.name) {
            const r = await syncDiscoveredBoardsToFirestore([board], undefined, { boardsOnly: true });
            hitQuota = r.quotaBlocked;
            ok = !r.quotaBlocked && !r.errors.length && r.boardsInserted + r.boardsUpdated + r.boardsSkippedUnchanged === 1;
            if (r.errors.length) errMsg = r.errors[0];
          }
        }

        if (hitQuota) {
          quotaBlocked = true;
          await releaseSpillItemForQuotaReset(row.id, row.attempts, errMsg);
        } else if (ok) {
          await markSpillItemDone(row.id);
          replayed++;
        } else {
          await markSpillItemRetryOrDeadLetter(row, errMsg);
          failed++;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/429|RESOURCE_EXHAUSTED|quota/i.test(msg)) {
          quotaBlocked = true;
          await releaseSpillItemForQuotaReset(row.id, row.attempts, msg);
        } else {
          await markSpillItemRetryOrDeadLetter(row, msg);
          failed++;
        }
      }
    }

    if (replayed > 0) {
      clearFirestoreCatalogCache();
    }
    await flushFirestoreQuotaToLedger('ingestion');
    return { claimed: claimed.length, replayed, quotaBlocked, failed, skipped: false };
  } finally {
    drainRunning = false;
  }
}
