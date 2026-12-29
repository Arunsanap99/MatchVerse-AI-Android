import '../config/runtime.js';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { firestoreQuota, isFirestoreConfigured, runFirestoreQuery, updateFirestoreDoc } from '../lib/firestore.js';
import {
  claimSpillBatchSupabase,
  markSpillItemDone,
  markSpillItemRetryOrDeadLetter,
  reserveDistributedFirestoreQuota,
} from '../services/catalog/distributedReliability.js';
import { readExternalSpillQueue, upsertCompaniesIncremental, upsertJobsIncremental, type DiscoveryQueueItem } from '../services/catalog/catalogProvider.js';
import { syncDiscoveredBoardsToFirestore, type DiscoveredBoardRecord } from '../services/catalog/firestoreDiscoverySync.js';
import { computeContentHash, type FirestoreCompanyRecord, type FirestoreJobRecord } from '../services/catalog/catalogSchema.js';
import { isDeadlineOpen } from '../services/ingestion/discoveryIntegrity.js';

const SPILL_QUEUE_PATH = resolve(process.env.FIRESTORE_SPILL_QUEUE_PATH?.trim() || resolve(process.cwd(), '../artifacts/firestore-pending-queue.jsonl'));
const itemKey = (i: DiscoveryQueueItem) => [i.id, i.content_hash, i.updated_at].join('|');

function rewriteSpillQueue(items: DiscoveryQueueItem[]): void {
  mkdirSync(dirname(SPILL_QUEUE_PATH), { recursive: true });
  const content = items.map((i) => JSON.stringify(i)).join('\n');
  const tmp = SPILL_QUEUE_PATH + '.tmp';
  writeFileSync(tmp, content ? content + '\n' : '');
  renameSync(tmp, SPILL_QUEUE_PATH);
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const local = existsSync(SPILL_QUEUE_PATH) ? readExternalSpillQueue(SPILL_QUEUE_PATH) : [];
  const remote = isFirestoreConfigured() ? await runFirestoreQuery<DiscoveryQueueItem>({
    from: [{ collectionId: 'discovery_queue' }],
    where: { fieldFilter: { field: { fieldPath: 'status' }, op: 'EQUAL', value: { stringValue: 'pending' } } },
    limit: 200,
  }, 200).catch(() => []) : [];
  // Deduplicate exact snapshots; preserve newer versions if a replay fails.
  const pending = new Map<string, DiscoveryQueueItem>();
  for (const item of [...local, ...remote.map((r) => ({ ...r.data, id: r.id }))]) {
    if (item.status !== 'pending') continue;
    const prev = pending.get(item.id);
    if (!prev || Date.parse(item.updated_at) >= Date.parse(prev.updated_at)) pending.set(item.id, item);
  }
  if (dryRun || !isFirestoreConfigured()) {
    console.log(JSON.stringify({ dryRun, pendingBefore: pending.size, localPending: local.length, remotePending: remote.length, replayed: 0, remaining: pending.size }, null, 2));
    return;
  }
  let replayed = 0;
  const handled = new Set<string>();
  const remoteIds = new Set(remote.map((r) => r.id));
  const failures: string[] = [];
  const deadline = Date.now() + 3 * 60_000;
  for (const item of pending.values()) {
    if (Date.now() >= deadline || firestoreQuota.snapshot().throttled) break;
    if (item.next_try_at && Date.parse(item.next_try_at) > Date.now()) continue;
    try {
      let ok = false;
      if (item.kind === 'company') {
        const r = await upsertCompaniesIncremental([item.payload as unknown as FirestoreCompanyRecord]);
        ok = !r.quotaBlocked && !r.errors.length && r.inserted + r.updated + r.skippedUnchanged === 1;
      } else if (item.kind === 'job') {
        const job = { ...item.payload } as unknown as FirestoreJobRecord;
        if (!isDeadlineOpen(job.expires_at)) job.status = 'expired';
        else if (job.status === 'published' && (!job.vacancy_verified_at || Date.now() - Date.parse(job.vacancy_verified_at) > 7 * 86_400_000)) job.status = 'draft';
        job.content_hash = computeContentHash(job as unknown as Record<string, unknown>);
        const r = await upsertJobsIncremental([job], undefined, { skipIfNewer: true });
        ok = !r.quotaBlocked && !r.errors.length && r.inserted + r.updated + r.skippedUnchanged === 1;
      } else if (item.kind === 'source' && item.id.startsWith('board_')) {
        const board = item.payload as unknown as DiscoveredBoardRecord;
        if (!board.ownershipEvidence || !board.type || !board.slug || !board.name) continue;
        const r = await syncDiscoveredBoardsToFirestore([board], undefined, { boardsOnly: true });
        ok = !r.quotaBlocked && !r.errors.length && r.boardsInserted + r.boardsUpdated + r.boardsSkippedUnchanged === 1;
      }
      if (!ok) { failures.push(item.id); continue; }
      if (remoteIds.has(item.id)) {
        await updateFirestoreDoc('discovery_queue', item.id, { status: 'completed', updated_at: new Date().toISOString() });
      }
      for (const queued of local) {
        if (queued.id === item.id && Date.parse(queued.updated_at) <= Date.parse(item.updated_at)) handled.add(itemKey(queued));
      }
      replayed++;
    } catch (err) {
      failures.push(item.id);
      console.error('Pending replay not acknowledged:', item.id, String(err));
    }
  }
  // Re-read because write helpers may have appended newly pending items during replay.
  // Only acknowledged snapshots are removed. Unknown item kinds and failed writes remain.
  if (existsSync(SPILL_QUEUE_PATH) && handled.size) rewriteSpillQueue(readExternalSpillQueue(SPILL_QUEUE_PATH).filter((i) => !handled.has(itemKey(i))));
  // Also drain durable Supabase `firestore_spill_queue` atomically via claim/ack/retry RPCs
  if (!dryRun && isFirestoreConfigured()) {
    const claimed = await claimSpillBatchSupabase(`drain-${process.pid}`, 50, 180);
    let sbReplayed = 0;
    let sbFailed = 0;
    for (const row of claimed) {
      if (Date.now() >= deadline) break;
      const quota = await reserveDistributedFirestoreQuota('write', 'discovery', 1, { subsystemWriteCap: 1800 });
      if (!quota.allowed) {
        console.log(`[drainFirestoreSpillQueue] discovery quota paused: ${quota.reason ?? 'limit_reached'}`);
        break;
      }
      try {
        let ok = false;
        if (row.kind === 'company') {
          const r = await upsertCompaniesIncremental([row.payload as unknown as FirestoreCompanyRecord]);
          ok = !r.quotaBlocked && !r.errors.length && r.inserted + r.updated + r.skippedUnchanged === 1;
        } else if (row.kind === 'job') {
          const job = { ...row.payload } as unknown as FirestoreJobRecord;
          if (!isDeadlineOpen(job.expires_at)) job.status = 'expired';
          job.content_hash = computeContentHash(job as unknown as Record<string, unknown>);
          const r = await upsertJobsIncremental([job], undefined, { skipIfNewer: true });
          ok = !r.quotaBlocked && !r.errors.length && r.inserted + r.updated + r.skippedUnchanged === 1;
        } else if (row.kind === 'source' && row.id.startsWith('board_')) {
          const board = row.payload as unknown as DiscoveredBoardRecord;
          if (board.ownershipEvidence && board.type && board.slug && board.name) {
            const r = await syncDiscoveredBoardsToFirestore([board], undefined, { boardsOnly: true });
            ok = !r.quotaBlocked && !r.errors.length && r.boardsInserted + r.boardsUpdated + r.boardsSkippedUnchanged === 1;
          }
        }
        if (ok) {
          await markSpillItemDone(row.id);
          sbReplayed++;
        } else {
          await markSpillItemRetryOrDeadLetter(row, 'replay_unacknowledged');
          sbFailed++;
        }
      } catch (err) {
        await markSpillItemRetryOrDeadLetter(row, String(err).slice(0, 300));
        sbFailed++;
      }
    }
    if (claimed.length > 0) {
      console.log(JSON.stringify({ supabaseSpillClaimed: claimed.length, supabaseSpillReplayed: sbReplayed, supabaseSpillFailed: sbFailed }));
    }
  }
  console.log(JSON.stringify({ dryRun, pendingBefore: pending.size, replayed, remaining: pending.size - replayed, failed: failures.length, quota: firestoreQuota.snapshot() }, null, 2));
}
void main().catch((err) => { console.error('Spill queue drain failed:', err); process.exitCode = 1; });
