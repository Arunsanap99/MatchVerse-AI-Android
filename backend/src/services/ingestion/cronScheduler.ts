import { randomUUID } from 'node:crypto';
import { clearPublicJobsCache } from '../../routes/recruitment.routes.js';
import { getSupabaseAdminClient } from '../../lib/supabase.js';
import { emitScanLog } from './logStream.js';
import { queue, state as getScanControlState } from './control.js';
import { runExpirySweep } from './runner.js';
import { revalidatePublishedJobs } from './urlVerifier.js';
import {
  getHireDoorConfig,
  getHireDoorStatus,
  queueHireDoorScanForWorker,
  startHireDoorScan,
} from './adapters/hiredoor.js';
import { getTurboHireStatus, startTurboHireScan } from './adapters/turbohire.js';

export type CronScheduleKind = 'daily_ist' | 'interval';
export type CronStatus = 'idle' | 'running' | 'completed' | 'partial' | 'failed' | 'skipped';

export interface CronScheduleRow {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  schedule_kind: CronScheduleKind;
  hour_ist: number | null;
  minute_ist: number | null;
  interval_minutes: number | null;
  next_run_at: string;
  last_run_at: string | null;
  last_finished_at: string | null;
  last_status: CronStatus;
  last_summary: string | null;
  last_error: string | null;
  lock_owner: string | null;
  lease_until: string | null;
  revision: number;
  updated_at: string;
}

export interface CronExecutionRow {
  id: string;
  schedule_id: string;
  trigger_type: 'scheduled' | 'manual';
  status: Exclude<CronStatus, 'idle'>;
  worker_id: string;
  jobs_processed: number;
  jobs_inserted: number;
  jobs_updated: number;
  jobs_expired: number;
  error_count: number;
  summary: string | null;
  error_message: string | null;
  meta: Record<string, unknown>;
  started_at: string;
  finished_at: string | null;
}

export interface CronPatchInput {
  enabled?: boolean;
  schedule_kind?: CronScheduleKind;
  hour_ist?: number | null;
  minute_ist?: number | null;
  interval_minutes?: number | null;
}

const IST_OFFSET_MS = 5.5 * 60 * 60_000;
const LEASE_MS = 20 * 60_000; // 20 min lease for restart recovery
const TICK_INTERVAL_MS = 60_000;
export const EXPIRY_INTERVAL_MS = 5 * 60_000; // 5 min automatic expiry sweep

const workerId = `cron-${randomUUID().slice(0, 8)}`;
let timer: ReturnType<typeof setInterval> | null = null;
let expiryTimer: ReturnType<typeof setInterval> | null = null;
let ticking = false;
let expiryRunning = false;
const expiryState: {
  running: boolean;
  intervalMinutes: number;
  lastRunAt: string | null;
  lastExpiredCount: number;
  totalExpiredCount: number;
  lastError: string | null;
} = {
  running: false,
  intervalMinutes: 5,
  lastRunAt: null,
  lastExpiredCount: 0,
  totalExpiredCount: 0,
  lastError: null,
};

export function getExpiryWorkerStatus() {
  return { ...expiryState, active: Boolean(expiryTimer) };
}

export async function runExpiryWorkerTick(): Promise<{ expired: number; skipped: boolean; error: string | null }> {
  if (expiryRunning) return { expired: 0, skipped: true, error: null };
  expiryRunning = true;
  expiryState.running = true;
  try {
    const expired = await runExpirySweep();
    expiryState.lastRunAt = new Date().toISOString();
    expiryState.lastExpiredCount = expired;
    expiryState.totalExpiredCount += expired;
    expiryState.lastError = null;
    if (expired > 0) {
      clearPublicJobsCache();
      logCron('info', 'expiry_5m', `Expired ${expired} job(s) via 5-minute UTC sweep.`);
    }
    return { expired, skipped: false, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    expiryState.lastRunAt = new Date().toISOString();
    expiryState.lastError = message.slice(0, 300);
    logCron('error', 'expiry_5m', `5-minute expiry sweep failed: ${expiryState.lastError}`);
    return { expired: 0, skipped: false, error: expiryState.lastError };
  } finally {
    expiryRunning = false;
    expiryState.running = false;
  }
}

/**
 * Computes the next UTC ISO timestamp for a schedule in Asia/Kolkata (IST, UTC+05:30).
 */
export function computeNextRunAt(
  schedule: Pick<CronScheduleRow, 'schedule_kind' | 'hour_ist' | 'minute_ist' | 'interval_minutes'>,
  now = new Date(),
): string {
  if (schedule.schedule_kind === 'interval') {
    const mins = Math.min(10_080, Math.max(5, schedule.interval_minutes ?? 180));
    return new Date(now.getTime() + mins * 60_000).toISOString();
  }

  const hour = Math.min(23, Math.max(0, schedule.hour_ist ?? 6));
  const minute = Math.min(59, Math.max(0, schedule.minute_ist ?? 0));

  const nowIst = new Date(now.getTime() + IST_OFFSET_MS);
  const targetIstMs = Date.UTC(
    nowIst.getUTCFullYear(),
    nowIst.getUTCMonth(),
    nowIst.getUTCDate(),
    hour,
    minute,
    0,
    0,
  );
  let targetUtcMs = targetIstMs - IST_OFFSET_MS;
  if (targetUtcMs <= now.getTime()) {
    targetUtcMs += 24 * 60 * 60_000;
  }
  return new Date(targetUtcMs).toISOString();
}

export function isLeaseActive(leaseUntil: string | null | undefined, nowMs = Date.now()): boolean {
  return Boolean(leaseUntil && Date.parse(leaseUntil) > nowMs);
}

function logCron(level: 'info' | 'warn' | 'error', scheduleId: string, message: string) {
  emitScanLog({
    sourceId: 'system',
    sourceName: `Cron:${scheduleId}`,
    level,
    message,
  });
}

async function acquireLock(schedule: CronScheduleRow): Promise<CronScheduleRow | null> {
  const admin = getSupabaseAdminClient();
  if (!admin) return null;
  const nowIso = new Date().toISOString();
  const leaseUntil = new Date(Date.now() + LEASE_MS).toISOString();

  // Compare-and-swap via revision AND expired-lease guard prevents duplicate runs across replicas
  const { data, error } = await admin
    .from('cron_schedules')
    .update({
      lock_owner: workerId,
      lease_until: leaseUntil,
      last_status: 'running',
      last_run_at: nowIso,
      last_error: null,
      revision: schedule.revision + 1,
      updated_at: nowIso,
    })
    .eq('id', schedule.id)
    .eq('revision', schedule.revision)
    .or(`lease_until.is.null,lease_until.lt.${nowIso}`)
    .select('*')
    .maybeSingle();

  if (error || !data) return null;
  return data as CronScheduleRow;
}

async function releaseLock(
  schedule: CronScheduleRow,
  outcome: { status: Exclude<CronStatus, 'idle' | 'running'>; summary: string; error?: string | null },
) {
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  const now = new Date();
  const nextRunAt = computeNextRunAt(schedule, now);
  await admin
    .from('cron_schedules')
    .update({
      lock_owner: null,
      lease_until: null,
      last_status: outcome.status,
      last_finished_at: now.toISOString(),
      last_summary: outcome.summary.slice(0, 500),
      last_error: outcome.error ? outcome.error.slice(0, 500) : null,
      next_run_at: nextRunAt,
      updated_at: now.toISOString(),
    })
    .eq('id', schedule.id)
    .eq('lock_owner', workerId);
}

async function runJobBody(scheduleId: string): Promise<{
  status: Exclude<CronStatus, 'idle' | 'running'>;
  jobsProcessed: number;
  jobsInserted: number;
  jobsUpdated: number;
  jobsExpired: number;
  errorCount: number;
  summary: string;
  errorMessage?: string;
  meta?: Record<string, unknown>;
}> {
  if (scheduleId === 'turbohire_incremental') {
    const th = await getTurboHireStatus();
    if (th.state.isActive) {
      return {
        status: 'skipped',
        jobsProcessed: 0,
        jobsInserted: 0,
        jobsUpdated: 0,
        jobsExpired: 0,
        errorCount: 0,
        summary: 'Skipped because a TurboHire scan is already active.',
      };
    }
    startTurboHireScan({ mode: 'incremental' });
    const deadline = Date.now() + 15 * 60_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 3_000));
      const latest = await getTurboHireStatus();
      if (!latest.state.isActive) {
        const s = latest.state;
        return {
          status: s.status === 'failed' ? 'failed' : s.errorsCount > 0 ? 'partial' : 'completed',
          jobsProcessed: s.jobsExtracted,
          jobsInserted: s.savedCount,
          jobsUpdated: s.updatedCount,
          jobsExpired: s.expiredCount,
          errorCount: s.errorsCount,
          summary: s.message,
          errorMessage: s.lastError ?? undefined,
          meta: {
            portalsScanned: s.portalsScanned,
            portalsSucceeded: s.portalsSucceeded,
            portalsFailed: s.portalsFailed,
            duplicates: s.duplicateCount,
            durationMs: s.durationMs,
          },
        };
      }
    }
    return {
      status: 'partial',
      jobsProcessed: 0,
      jobsInserted: 0,
      jobsUpdated: 0,
      jobsExpired: 0,
      errorCount: 0,
      summary: 'TurboHire scan still running after 15m wait window.',
    };
  }

  if (scheduleId === 'hiredoor_incremental') {
    const hd = await getHireDoorStatus();
    if (hd.state.isActive) {
      return {
        status: 'skipped',
        jobsProcessed: 0,
        jobsInserted: 0,
        jobsUpdated: 0,
        jobsExpired: 0,
        errorCount: 0,
        summary: 'Skipped because a HireDoor scan is already active.',
      };
    }
    const cfg = getHireDoorConfig();
    const scanOpts = {
      category: 'both' as const,
      mode: 'incremental' as const,
      limit: cfg.maxJobsPerScan,
      maxPages: cfg.maxPages,
    };
    const delegateToWorker =
      Boolean(process.env.RENDER_GIT_COMMIT) && process.env.HIREDOOR_RUN_ON_RENDER !== 'true';
    if (delegateToWorker) {
      await queueHireDoorScanForWorker(scanOpts);
    } else {
      startHireDoorScan(scanOpts);
    }
    // Wait up to 15 minutes for completion so execution history reflects real counts
    const deadline = Date.now() + 15 * 60_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 3_000));
      const latest = await getHireDoorStatus();
      if (!latest.state.isActive) {
        const s = latest.state;
        return {
          status: s.status === 'failed' ? 'failed' : s.errorsCount > 0 ? 'partial' : 'completed',
          jobsProcessed: s.processedCount,
          jobsInserted: s.savedCount,
          jobsUpdated: s.updatedCount,
          jobsExpired: 0,
          errorCount: s.errorsCount,
          summary: s.message,
          errorMessage: s.lastError ?? undefined,
          meta: {
            pages: s.totalPagesScanned,
            duplicates: s.duplicateCount,
            jobsPerMinute: s.jobsPerMinute,
            durationMs: s.durationMs,
          },
        };
      }
    }
    return {
      status: 'partial',
      jobsProcessed: 0,
      jobsInserted: 0,
      jobsUpdated: 0,
      jobsExpired: 0,
      errorCount: 0,
      summary: 'HireDoor scan still running after 15m wait window.',
    };
  }

  if (scheduleId === 'all_sources_scan') {
    const ctrl = await getScanControlState();
    if (['queued', 'running', 'verifying'].includes(ctrl.phase)) {
      return {
        status: 'skipped',
        jobsProcessed: 0,
        jobsInserted: 0,
        jobsUpdated: 0,
        jobsExpired: 0,
        errorCount: 0,
        summary: `Skipped because scan_control is already ${ctrl.phase}.`,
      };
    }
    const queued = await queue(undefined, false, false);
    return {
      status: 'completed',
      jobsProcessed: queued.total,
      jobsInserted: 0,
      jobsUpdated: 0,
      jobsExpired: 0,
      errorCount: 0,
      summary: `Queued ${queued.total} enabled source(s) for scanning.`,
      meta: { totalSources: queued.total, pending: queued.pending },
    };
  }

  if (scheduleId === 'expiry_verification') {
    const expired = await runExpirySweep();
    const reval = await revalidatePublishedJobs({ applyStatusUpdates: true });
    return {
      status: reval.timedOutOrError > 0 ? 'partial' : 'completed',
      jobsProcessed: reval.totalChecked,
      jobsInserted: 0,
      jobsUpdated: reval.liveOk,
      jobsExpired: expired + reval.expiredDead,
      errorCount: reval.timedOutOrError,
      summary: `Expired ${expired} stale; revalidated ${reval.totalChecked} (OK: ${reval.liveOk}, dead: ${reval.expiredDead}, hidden: ${reval.invalidQuarantined}, errors: ${reval.timedOutOrError}).`,
      meta: reval,
    };
  }

  if (scheduleId === 'retry_failed_scans') {
    const ctrl = await getScanControlState();
    if (['queued', 'running', 'verifying'].includes(ctrl.phase)) {
      return {
        status: 'skipped',
        jobsProcessed: 0,
        jobsInserted: 0,
        jobsUpdated: 0,
        jobsExpired: 0,
        errorCount: 0,
        summary: `Skipped retry because scan_control is ${ctrl.phase}.`,
      };
    }
    if (!ctrl.failed?.length) {
      return {
        status: 'completed',
        jobsProcessed: 0,
        jobsInserted: 0,
        jobsUpdated: 0,
        jobsExpired: 0,
        errorCount: 0,
        summary: 'No failed sources pending retry.',
      };
    }
    const queued = await queue(undefined, true, false);
    return {
      status: 'completed',
      jobsProcessed: queued.total,
      jobsInserted: 0,
      jobsUpdated: 0,
      jobsExpired: 0,
      errorCount: 0,
      summary: `Queued ${queued.total} previously failed source(s) for retry.`,
      meta: { retried: queued.pending },
    };
  }

  throw new Error(`Unknown cron schedule: ${scheduleId}`);
}

export async function executeSchedule(
  schedule: CronScheduleRow,
  triggerType: 'scheduled' | 'manual',
): Promise<{ executed: boolean; executionId?: string; status: string; summary: string }> {
  const admin = getSupabaseAdminClient();
  if (!admin) return { executed: false, status: 'skipped', summary: 'Database unavailable.' };

  const locked = await acquireLock(schedule);
  if (!locked) {
    return { executed: false, status: 'skipped', summary: 'Locked by another worker instance.' };
  }

  const { data: execRow } = await admin
    .from('cron_executions')
    .insert({
      schedule_id: schedule.id,
      trigger_type: triggerType,
      status: 'running',
      worker_id: workerId,
    })
    .select('id')
    .single();
  const executionId = execRow?.id ? String(execRow.id) : undefined;

  logCron('info', schedule.id, `Started (${triggerType}, worker: ${workerId})`);
  try {
    const result = await runJobBody(schedule.id);
    if (executionId) {
      await admin
        .from('cron_executions')
        .update({
          status: result.status,
          jobs_processed: result.jobsProcessed,
          jobs_inserted: result.jobsInserted,
          jobs_updated: result.jobsUpdated,
          jobs_expired: result.jobsExpired,
          error_count: result.errorCount,
          summary: result.summary.slice(0, 500),
          error_message: result.errorMessage?.slice(0, 500) ?? null,
          meta: result.meta ?? {},
          finished_at: new Date().toISOString(),
        })
        .eq('id', executionId);
    }
    await releaseLock(locked, { status: result.status, summary: result.summary, error: result.errorMessage });
    logCron(result.status === 'failed' ? 'error' : 'info', schedule.id, `${result.status.toUpperCase()}: ${result.summary}`);
    return { executed: true, executionId, status: result.status, summary: result.summary };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (executionId) {
      await admin
        .from('cron_executions')
        .update({
          status: 'failed',
          error_count: 1,
          summary: `Failed: ${message}`.slice(0, 500),
          error_message: message.slice(0, 500),
          finished_at: new Date().toISOString(),
        })
        .eq('id', executionId);
    }
    await releaseLock(locked, { status: 'failed', summary: `Failed: ${message}`, error: message });
    logCron('error', schedule.id, `FAILED: ${message}`);
    return { executed: true, executionId, status: 'failed', summary: message };
  }
}

export async function listCronSchedulesAndHistory(historyLimit = 40) {
  const admin = getSupabaseAdminClient();
  if (!admin) throw new Error('Database unavailable');
  const [schedulesRes, executionsRes] = await Promise.all([
    admin.from('cron_schedules').select('*').order('id'),
    admin
      .from('cron_executions')
      .select('*')
      .order('started_at', { ascending: false })
      .limit(Math.min(100, Math.max(1, historyLimit))),
  ]);
  if (schedulesRes.error) throw schedulesRes.error;
  return {
    schedules: (schedulesRes.data ?? []) as CronScheduleRow[],
    executions: (executionsRes.data ?? []) as CronExecutionRow[],
    expiryWorker: getExpiryWorkerStatus(),
    workerId,
    schedulerRunning: Boolean(timer),
  };
}

export async function updateCronSchedule(id: string, patch: CronPatchInput): Promise<CronScheduleRow> {
  const admin = getSupabaseAdminClient();
  if (!admin) throw new Error('Database unavailable');
  const { data: existing, error: fetchErr } = await admin
    .from('cron_schedules')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (fetchErr || !existing) throw new Error('Cron schedule not found.');

  const merged = { ...existing, ...patch } as CronScheduleRow;
  const nextRunAt = computeNextRunAt(merged, new Date());

  const { data, error } = await admin
    .from('cron_schedules')
    .update({
      enabled: merged.enabled,
      schedule_kind: merged.schedule_kind,
      hour_ist: merged.schedule_kind === 'daily_ist' ? merged.hour_ist ?? 6 : null,
      minute_ist: merged.schedule_kind === 'daily_ist' ? merged.minute_ist ?? 0 : null,
      interval_minutes: merged.schedule_kind === 'interval' ? merged.interval_minutes ?? 180 : null,
      next_run_at: nextRunAt,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .select('*')
    .single();
  if (error) throw error;
  return data as CronScheduleRow;
}

export async function triggerCronNow(id: string): Promise<{ started: boolean; message: string }> {
  const admin = getSupabaseAdminClient();
  if (!admin) throw new Error('Database unavailable');
  const { data: schedule, error } = await admin
    .from('cron_schedules')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (error || !schedule) throw new Error('Cron schedule not found.');

  const row = schedule as CronScheduleRow;
  if (isLeaseActive(row.lease_until)) {
    throw new Error(`Schedule "${row.name}" is already running.`);
  }

  void executeSchedule(row, 'manual');
  return { started: true, message: `Triggered "${row.name}". Watch live logs for progress.` };
}

export async function cronTick(): Promise<void> {
  if (ticking) return;
  const admin = getSupabaseAdminClient();
  if (!admin) return;
  ticking = true;
  try {
    const nowIso = new Date().toISOString();
    // Restart recovery: clear stale running executions whose schedule lease expired
    const { data: stale } = await admin
      .from('cron_schedules')
      .select('id')
      .eq('last_status', 'running')
      .lt('lease_until', nowIso);
    for (const s of stale ?? []) {
      await admin
        .from('cron_schedules')
        .update({
          lock_owner: null,
          lease_until: null,
          last_status: 'failed',
          last_error: 'Recovered from expired worker lease.',
          updated_at: nowIso,
        })
        .eq('id', s.id);
    }

    const { data: due, error } = await admin
      .from('cron_schedules')
      .select('*')
      .eq('enabled', true)
      .lte('next_run_at', nowIso)
      .order('next_run_at');
    if (error || !due?.length) return;

    for (const row of due as CronScheduleRow[]) {
      if (isLeaseActive(row.lease_until)) continue;
      await executeSchedule(row, 'scheduled');
    }
  } catch (err) {
    console.error('[CronScheduler] tick error:', err instanceof Error ? err.message : String(err));
  } finally {
    ticking = false;
  }
}

export function startCronScheduler(): ReturnType<typeof setInterval> {
  if (!expiryTimer) {
    logCron('info', 'expiry_5m', `Automatic 5-minute UTC expiry worker started (worker: ${workerId})`);
    void runExpiryWorkerTick();
    expiryTimer = setInterval(() => void runExpiryWorkerTick(), EXPIRY_INTERVAL_MS);
  }
  if (timer) return timer;
  logCron('info', 'scheduler', `Centralized cron scheduler started (worker: ${workerId})`);
  void cronTick();
  timer = setInterval(() => void cronTick(), TICK_INTERVAL_MS);
  return timer;
}

export function stopCronScheduler(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (expiryTimer) {
    clearInterval(expiryTimer);
    expiryTimer = null;
  }
}
