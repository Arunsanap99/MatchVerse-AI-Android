import { getSupabaseAdminClient } from '../../lib/supabase.js';
import { isFirestoreMigrationActive, type QuotaSubsystem } from '../../lib/firestore.js';
import type { DiscoveryQueueItem } from './catalogProvider.js';

export interface DistributedQuotaReservation {
  allowed: boolean;
  reason?: string;
  dayPt?: string;
  reads?: number;
  writes?: number;
  deletes?: number;
  subsystemWrites?: number;
}

export const DISTRIBUTED_SUBSYSTEM_WRITE_CAPS: Record<QuotaSubsystem, number> = {
  migration: 8775,
  ingestion: 3900,
  enrichment: 2925,
  discovery: 1950,
  url_resolution: 1950,
};

// When historical migration is paused (default), dynamically redistribute its unused 8,775 writes
// fairly across live subsystems while preserving the 19,500 global soft safety cap.
export const DISTRIBUTED_SUBSYSTEM_WRITE_CAPS_MIGRATION_PAUSED: Record<QuotaSubsystem, number> = {
  migration: 0,
  ingestion: 7800,
  enrichment: 4875,
  discovery: 3900,
  url_resolution: 2925,
};

// Minimum protected daily write reserves per subsystem when migration is paused.
// Any subsystem may dynamically borrow unused headroom beyond these reserves while
// strictly obeying the global 19,500 daily write soft limit.
export const MINIMUM_SUBSYSTEM_WRITE_RESERVES: Record<QuotaSubsystem, number> = {
  migration: 0,
  ingestion: 2000,
  enrichment: 1500,
  discovery: 1500,
  url_resolution: 1000,
};

/**
 * Computes a dynamic write cap for `subsystem` that allows borrowing unused capacity
 * from idle subsystems while keeping minimum protected reserves for every other
 * subsystem and strictly enforcing the global daily write limit (19,500).
 */
export function computeDynamicSubsystemWriteCap(
  subsystem: QuotaSubsystem,
  bySubsystem: Record<string, { writes?: number }> = {},
  options?: { migrationActive?: boolean; writeLimit?: number },
): number {
  const writeLimit = options?.writeLimit ?? 19_500;
  if (options?.migrationActive ?? isFirestoreMigrationActive()) {
    return getEffectiveSubsystemWriteCap(subsystem, { migrationActive: true, writeLimit });
  }
  const scale = writeLimit / 19_500;
  let otherProtectedUnused = 0;
  let totalUsed = 0;
  for (const key of Object.keys(MINIMUM_SUBSYSTEM_WRITE_RESERVES) as QuotaSubsystem[]) {
    const used = Math.max(0, Number(bySubsystem[key]?.writes ?? 0));
    totalUsed += used;
    if (key === subsystem) continue;
    const minReserve = Math.floor(MINIMUM_SUBSYSTEM_WRITE_RESERVES[key] * scale);
    otherProtectedUnused += Math.max(0, minReserve - used);
  }
  const thisUsed = Math.max(0, Number(bySubsystem[subsystem]?.writes ?? 0));
  const borrowable = Math.max(0, writeLimit - totalUsed - otherProtectedUnused);
  return Math.min(writeLimit, thisUsed + borrowable);
}

export function getEffectiveSubsystemWriteCap(
  subsystem: QuotaSubsystem,
  options?: { migrationActive?: boolean; writeLimit?: number; bySubsystem?: Record<string, { writes?: number }> },
): number {
  const migrationActive = options?.migrationActive ?? isFirestoreMigrationActive();
  if (!migrationActive && options?.bySubsystem) {
    return computeDynamicSubsystemWriteCap(subsystem, options.bySubsystem, options);
  }
  const baseCaps = migrationActive
    ? DISTRIBUTED_SUBSYSTEM_WRITE_CAPS
    : DISTRIBUTED_SUBSYSTEM_WRITE_CAPS_MIGRATION_PAUSED;
  const baseCap = baseCaps[subsystem];
  if (!options?.writeLimit || options.writeLimit === 19_500) return baseCap;
  return Math.floor((baseCap / 19_500) * options.writeLimit);
}

/**
 * Computes exponential retry backoff (capped at 6 hours) for durable spill queue failures.
 */
export function computeSpillRetryBackoffMs(attempts: number): number {
  const safeAttempts = Math.max(1, attempts);
  return Math.min(6 * 60 * 60_000, 30_000 * 2 ** (safeAttempts - 1));
}

export type QuotaRpcClient = {
  rpc: (
    fn: string,
    params: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};

/**
 * Atomically reserves Firestore daily quota in Supabase across Render and GitHub Actions.
 * Fails CLOSED when Supabase is unavailable or RPC errors occur.
 */
export async function reserveDistributedFirestoreQuota(
  op: 'read' | 'write' | 'delete',
  subsystem: QuotaSubsystem,
  count = 1,
  options?: {
    readLimit?: number;
    writeLimit?: number;
    deleteLimit?: number;
    subsystemWriteCap?: number | null;
    migrationActive?: boolean;
    adminClient?: QuotaRpcClient | null;
  },
): Promise<DistributedQuotaReservation> {
  const admin = options && 'adminClient' in options ? options.adminClient : getSupabaseAdminClient();
  if (!admin) return { allowed: false, reason: 'supabase_admin_unavailable' };
  const writeLimit = options?.writeLimit ?? 19_500;
  try {
    const { data, error } = await admin.rpc('reserve_firestore_quota', {
      p_op: op,
      p_subsystem: subsystem,
      p_count: Math.max(1, Math.floor(count)),
      p_read_limit: options?.readLimit ?? 45_000,
      p_write_limit: writeLimit,
      p_delete_limit: options?.deleteLimit ?? 18_000,
      p_subsystem_write_cap:
        op === 'write'
          ? options && 'subsystemWriteCap' in options
            ? options.subsystemWriteCap
            : getEffectiveSubsystemWriteCap(subsystem, {
                migrationActive: options?.migrationActive,
                writeLimit,
              })
          : null,
    });
    if (error || !data || typeof data !== 'object') {
      return { allowed: false, reason: error?.message ?? 'quota_rpc_unavailable' };
    }
    const row = data as Record<string, unknown>;
    return {
      allowed: row.allowed === true,
      reason: typeof row.reason === 'string' ? row.reason : undefined,
      dayPt: typeof row.day_pt === 'string' ? row.day_pt : undefined,
      reads: typeof row.reads === 'number' ? row.reads : undefined,
      writes: typeof row.writes === 'number' ? row.writes : undefined,
      deletes: typeof row.deletes === 'number' ? row.deletes : undefined,
      subsystemWrites: typeof row.subsystem_writes === 'number' ? row.subsystem_writes : undefined,
    };
  } catch (err) {
    return { allowed: false, reason: err instanceof Error ? err.message : 'quota_rpc_error' };
  }
}

export interface DurableSpillRow {
  id: string;
  kind: 'job' | 'company' | 'source';
  source_id: string | null;
  content_hash: string | null;
  payload: Record<string, unknown>;
  status: 'pending' | 'processing' | 'done' | 'dead_letter';
  attempts: number;
  max_attempts: number;
  next_try_at: string;
  claimed_by: string | null;
  claimed_until: string | null;
  last_error: string | null;
}

/**
 * Idempotently enqueues spill items into Supabase `firestore_spill_queue` (never overwrites `done` rows).
 */
export async function enqueueSpillItemsSupabase(
  items: DiscoveryQueueItem[],
): Promise<{ ok: boolean; insertedOrKept: number; error?: string }> {
  if (!items.length) return { ok: true, insertedOrKept: 0 };
  const admin = getSupabaseAdminClient();
  if (!admin) return { ok: false, insertedOrKept: 0, error: 'supabase_admin_unavailable' };

  const unique = new Map<string, Record<string, unknown>>();
  for (const item of items) {
    if (!item?.id || !item?.kind) continue;
    unique.set(item.id, {
      id: item.id,
      kind: item.kind,
      source_id: item.source_id ?? null,
      content_hash: item.content_hash ?? null,
      payload: item.payload ?? {},
      status: 'pending',
      attempts: Math.max(0, item.attempts ?? 0),
      max_attempts: 5,
      next_try_at: item.next_try_at ?? new Date().toISOString(),
      last_error: item.last_error ?? null,
      updated_at: new Date().toISOString(),
    });
  }

  const rows = Array.from(unique.values());
  let processed = 0;
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100);
    const { error } = await admin
      .from('firestore_spill_queue')
      .upsert(chunk, { onConflict: 'id', ignoreDuplicates: true });
    if (error) return { ok: false, insertedOrKept: processed, error: error.message };
    processed += chunk.length;
  }
  return { ok: true, insertedOrKept: processed };
}

export async function claimSpillBatchSupabase(
  workerId: string,
  limit = 50,
  leaseSeconds = 180,
): Promise<DurableSpillRow[]> {
  const admin = getSupabaseAdminClient();
  if (!admin) return [];
  const { data, error } = await admin.rpc('claim_firestore_spill_batch', {
    p_worker_id: workerId,
    p_limit: limit,
    p_lease_seconds: leaseSeconds,
  });
  if (error || !Array.isArray(data)) return [];
  return data as DurableSpillRow[];
}

export async function markSpillItemDone(id: string): Promise<void> {
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  await admin
    .from('firestore_spill_queue')
    .update({ status: 'done', claimed_by: null, claimed_until: null, updated_at: new Date().toISOString() })
    .eq('id', id);
}

export async function markSpillItemRetryOrDeadLetter(
  row: Pick<DurableSpillRow, 'id' | 'attempts' | 'max_attempts'>,
  errorMessage: string,
): Promise<void> {
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  const dead = row.attempts >= row.max_attempts;
  const nextTry = new Date(Date.now() + computeSpillRetryBackoffMs(row.attempts)).toISOString();
  await admin
    .from('firestore_spill_queue')
    .update({
      status: dead ? 'dead_letter' : 'pending',
      next_try_at: nextTry,
      claimed_by: null,
      claimed_until: null,
      last_error: errorMessage.slice(0, 500),
      updated_at: new Date().toISOString(),
    })
    .eq('id', row.id);
}
