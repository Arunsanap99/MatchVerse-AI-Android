import { randomUUID } from 'node:crypto';
import { getSupabaseAdminClient } from '../../lib/supabase.js';
import { firestoreQuota } from '../../lib/firestore.js';
import { runSourceScan, runExpirySweep, supportedSource } from './runner.js';
import { emitScanLog } from './logStream.js';
import { revalidatePublishedJobs } from './urlVerifier.js';
import { MASTER_SOURCE_CATALOG } from './sourceCatalog.js';
import { sortSourcesByDiscoveryPriority } from './discoveryPriority.js';
import { getHireDoorConfig, startHireDoorScan, waitForHireDoorScan } from './adapters/hiredoor.js';
export function sourceBlocker(id: string) {
  const entry = MASTER_SOURCE_CATALOG.find((s) => s.id === id);
  if (!entry) return 'Unregistered source';
  if (entry.integrationStatus === 'restricted_or_partner' || entry.permitsAutomatedFetch === 'no')
    return entry.accessNote || 'Written authorization required from ' + entry.name;
  if (id === 'company_careers_jsonld' && !process.env.APPROVED_EMPLOYER_ORIGINS?.trim())
    return 'No approved employer origins configured. Require employer permission and a permitted careers URL.';
  if (id === 'hiredoor') {
    const cfg = getHireDoorConfig();
    if (!cfg.email || !cfg.password) return 'Configure HIREDOOR_EMAIL and HIREDOOR_PASSWORD';
    return null;
  }
  if (!supportedSource(id))
    return id === 'jsearch'
      ? 'Requires a licensed RapidAPI key and explicit JSearch approval in APPROVED_API_SOURCES'
      : 'No approved adapter for ' + entry.name;
  return null;
}
const db = () => getSupabaseAdminClient()!;
// A Windows worker advertises availability in the existing service-only lease.
let worker: string = randomUUID();
let local = false;
export function workerStatus(s: Pick<State, 'worker' | 'lease_until'>, now = Date.now()) {
  const leaseActive = !!s.worker && Date.parse(s.lease_until || '') > now;
  return { leaseActive, workerKind: !leaseActive ? null : s.worker?.startsWith('0043abcd-') ? 'windows' : 'server' };
}
export function enableWindowsWorker() {
  local = true;
  worker = '0043abcd-' + worker.slice(9);
}
export function credentialBlocker(id: string, stored: Set<string>) {
  const entry = MASTER_SOURCE_CATALOG.find(s => s.id === id);
  const missing = entry?.requiresKey && !stored.has(id) &&
    (!entry.envKeys?.length || !entry.envKeys.every(k => process.env[k]?.trim()));
  return sourceBlocker(id) || (missing ? 'Provider credentials required' : null);
}
export const available = (id: string) => sourceBlocker(id) === null;
type State = {
  revision: number;
  phase: string;
  enabled: boolean;
  minutes: number;
  next_at: string;
  worker: string | null;
  lease_until: string | null;
  stop_requested: boolean;
  pending: string[];
  failed: string[];
  completed: number;
  total: number;
  current_source: string | null;
};
export function scanOutcome(s:Pick<State,'stop_requested'|'completed'|'total'|'failed'|'pending'>,warnings=0){
  const incomplete=s.completed!==s.total || s.pending.length>0;
  return {phase:s.stop_requested?'stopped':incomplete||s.failed.length?'partial':'completed',
    verification_warnings:Math.max(0,warnings)};
}
export async function state(): Promise<State> {
  const { data, error } = await db().from('scan_control').select('*').eq('id', 1).single();
  if (error) throw error;
  return data;
}
async function mutate(fn: (s: State) => Partial<State> | null) {
  for (let i = 0; i < 6; i++) {
    const s = await state(),
      patch = fn(s);
    if (!patch) return s;
    const { data, error } = await db()
      .from('scan_control')
      .update({ ...patch, revision: s.revision + 1, updated_at: new Date().toISOString() })
      .eq('id', 1)
      .eq('revision', s.revision)
      .select('*')
      .maybeSingle();
    if (error) throw error;
    if (data) return data as State;
  }
  throw Error('Concurrent scan control update');
}
const next = (m: number) => new Date(Date.now() + 60000 * m).toISOString();
const active = (s: State) => ['queued', 'running', 'verifying'].includes(s.phase);
export function dueForScan(row:{config?:{intervalMinutes?:number}|null;last_scan_at?:string|null}, now=Date.now()){
  const interval=row.config?.intervalMinutes;
  return !interval||!row.last_scan_at||Date.parse(row.last_scan_at)+interval*60000<=now;
}
export function sortSourcesFairly(
  rows: Array<{ id: string; last_scan_at?: string | null }>,
): string[] {
  return [...rows]
    .sort((a, b) => {
      const ta = a.last_scan_at ? Date.parse(a.last_scan_at) : 0;
      const tb = b.last_scan_at ? Date.parse(b.last_scan_at) : 0;
      const va = Number.isFinite(ta) ? ta : 0;
      const vb = Number.isFinite(tb) ? tb : 0;
      if (va !== vb) return va - vb;
      return String(a.id).localeCompare(String(b.id));
    })
    .map((x) => String(x.id));
}

export function fairInterleaveBySource<T>(
  items: T[],
  getSource: (item: T) => string,
): T[] {
  const buckets = new Map<string, T[]>();
  for (const item of items) {
    const key = getSource(item) || 'unknown';
    const list = buckets.get(key);
    if (list) list.push(item);
    else buckets.set(key, [item]);
  }
  const keys = Array.from(buckets.keys()).sort();
  const out: T[] = [];
  let round = 0;
  let added = true;
  while (added) {
    added = false;
    for (const k of keys) {
      const list = buckets.get(k)!;
      if (round < list.length) {
        out.push(list[round]);
        added = true;
      }
    }
    round += 1;
  }
  return out;
}

export async function queue(id?: string, retry = false, scheduled = false) {
  const r = await db().from('job_sources').select('id,config,last_scan_at').eq('enabled', true).order('id');
  if (r.error) throw r.error;
  if (id) {
    const reason = sourceBlocker(id);
    if (reason) throw Error(reason);
  }
  const credentials = await db().from('source_credentials').select('source_id');
  if (credentials.error) throw credentials.error;
  const stored = new Set<string>(credentials.data.map(x => x.source_id));
  const dueRows = r.data
    .filter(x => !scheduled || dueForScan(x))
    .filter(x => !credentialBlocker(String(x.id), stored));
  // 80/10/10 Indian-tech-first scheduling with fair oldest-scanned-first rotation inside each tier.
  const ids = sortSourcesByDiscoveryPriority(dueRows);
  for (const row of r.data) {
    const reason = credentialBlocker(row.id, stored);
    if (reason)
      emitScanLog({
        sourceId: row.id,
        level: 'warn',
        message: `Blocked: ${reason}`,
      });
  }
  const preferServer=!local && process.env.EXTERNAL_WORKER!=='true';
  const result = await mutate((s) => {
    if (scheduled && (!s.enabled || Date.parse(s.next_at) > Date.now() || active(s))) return null;
    if (active(s)) throw Error('Another scan is running');
    const pending = retry ? ids.filter((i) => s.failed.includes(i)) : id ? ids.filter((i) => i === id) : ids;
    if (!pending.length && scheduled) return {next_at:next(s.minutes)};
    if (!pending.length) throw Error('No enabled and authorized sources available');
    return {
      phase: 'queued',
      total: pending.length,
      verification_warnings:0,
      completed: 0,
      pending,
      failed: [],
      current_source: null,
      worker: preferServer ? worker : workerStatus(s).workerKind === 'windows' ? s.worker : null,
      lease_until: preferServer ? next(1) : workerStatus(s).workerKind === 'windows' ? s.lease_until : null,
      stop_requested: false,
      next_at: next(s.minutes),
    };
  });
  if (local || process.env.EXTERNAL_WORKER !== 'true') void tick();
  return result;
}
export function stop() {
  return mutate((s) => (active(s) ? { stop_requested: true } : null));
}
export function schedule(enabled: boolean, minutes: number) {
  return mutate(() => ({ enabled, minutes, next_at: next(minutes) }));
}
let busy = false;
export async function tick() {
  if (busy) return;
  busy = true;
  try {
    let s = await state();
    if(local && !active(s) && s.enabled && Date.parse(s.next_at)<=Date.now() && Date.parse(s.next_at)>Date.now()-90000)return;
    if (local && !active(s)) {
      s = await mutate(r => active(r) || (r.worker !== worker && workerStatus(r).leaseActive)
        ? null : { worker, lease_until: next(2) });
    }
    if (!active(s)) {
      if (!s.enabled || Date.parse(s.next_at) > Date.now()) return;
      s = await queue(undefined, false, true);
    }
    while (active(s)) {
      let crashedSource: string | null = null;
      s = await mutate((r) => {
        if (!active(r) || (r.worker && r.worker !== worker && Date.parse(r.lease_until || '') > Date.now()))
          return null;
        if (r.stop_requested)
          return { phase: 'stopped', worker: null, lease_until: null, current_source: null };
        // If a previous worker crashed mid-source (lease expired with current_source still set),
        // advance past it immediately instead of looping infinitely on the crashing source.
        if (r.current_source && r.pending[0] === r.current_source) {
          crashedSource = r.current_source;
          const rest = r.pending.slice(1);
          return {
            worker,
            lease_until: next(5),
            pending: rest,
            completed: r.completed + 1,
            failed: r.failed.includes(r.current_source) ? r.failed : [...r.failed, r.current_source],
            current_source: rest[0] ?? null,
            phase: rest.length ? 'running' : 'verifying',
          };
        }
        return {
          worker,
          lease_until: next(5),
          current_source: r.pending[0] ?? null,
          phase: r.pending.length ? 'running' : 'verifying',
        };
      });
      if (crashedSource) {
        emitScanLog({
          sourceId: crashedSource,
          level: 'warn',
          message: `Previous worker lease expired during ${crashedSource}; marked failed and advancing queue.`,
        });
      }
      if (s.worker !== worker || !active(s)) return;
      const id = s.current_source;
      const timer = setInterval(
        () => void mutate((r) => (r.worker === worker ? { lease_until: next(5) } : null)).catch(() => {}),
        60000,
      );
      try {
        if (!id && s.total === 1) {
          // A targeted scan should never expire or revalidate unrelated sources.
          await mutate(r => r.worker === worker ? {
            ...scanOutcome(r),
            worker: local ? worker : null, lease_until: local ? next(2) : null, next_at: next(r.minutes),
          } : null);
          return;
        }
        if (!id) {
          const expired = await runExpirySweep();
          emitScanLog({
            sourceId: 'system',
            sourceName: 'Scheduler',
            message: `Expiry sweep completed (expired: ${expired})`,
          });
          const summary = await revalidatePublishedJobs();
          emitScanLog({
            sourceId: 'system',
            sourceName: 'Verifier',
            level:summary.timedOutOrError||summary.anomalyGuardTriggered?'warn':'info',
            message: `Revalidated ${summary.totalChecked} published jobs | OK: ${summary.liveOk} | Dead: ${summary.expiredDead} | Invalid: ${summary.invalidQuarantined} | Errors: ${summary.timedOutOrError}`,
          });
          const final = await mutate((r) =>
            r.worker === worker
              ? {
                  ...scanOutcome(r,summary.timedOutOrError+Number(summary.anomalyGuardTriggered)),
                  worker: null,
                  lease_until: null,
                  next_at: next(r.minutes),
                }
              : null,
          );
          emitScanLog({
            sourceId: 'system',
            sourceName: 'Scheduler',
            message: `Batch scan ${final.phase} | Next scheduled: ${final.next_at}`,
          });
          return;
        }
        const qSnap = firestoreQuota.snapshot();
        if (qSnap.throttled) {
          emitScanLog({
            sourceId: id,
            sourceName: 'QuotaGuard',
            level: 'warn',
            message: `Pausing scan loop: Firestore daily quota throttled (${qSnap.reads}/${qSnap.readLimit} reads, ${qSnap.writes}/${qSnap.writeLimit} writes). Pending sources preserved.`,
          });
          await mutate((r) =>
            r.worker === worker ? { worker: null, lease_until: null, current_source: null, next_at: next(30) } : null,
          );
          return;
        }
        const result = !available(id)
          ? null
          : id === 'hiredoor'
            ? await (async () => {
                const cfg = getHireDoorConfig();
                const started = startHireDoorScan({
                  category: 'both',
                  mode: 'incremental',
                  limit: cfg.maxJobsPerScan,
                  maxPages: cfg.maxPages,
                  batchSize: cfg.batchSize,
                });
                if (!started.started) return { status: 'completed' as const, errorCount: 0 };
                const hd = await waitForHireDoorScan();
                return { status: hd.status === 'failed' ? ('failed' as const) : ('completed' as const), errorCount: hd.errorsCount };
              })().catch(() => null)
            : await runSourceScan(id).catch(() => null);
        const failed = !result || result.status === 'failed' || result.errorCount > 0;
        s = await mutate((r) =>
          r.worker !== worker
            ? null
            : {
                pending: r.pending.slice(1),
                completed: r.completed + 1,
                current_source: null,
                failed: failed ? [...r.failed, id] : r.failed,
              },
        );
        emitScanLog({
          sourceId: id,
          message: `Progress: ${s.completed}/${s.total} sources completed${failed ? ' (with errors)' : ''}`,
        });
        if (s.worker !== worker) return;
      } finally {
        clearInterval(timer);
      }
    }
  } catch {
    console.error('Scan worker interrupted. Pending work will retry.');
  } finally {
    busy = false;
  }
}
export function startWorker() {
  const timer = setInterval(() => void tick(), 30000);
  void tick();
  return timer;
}
