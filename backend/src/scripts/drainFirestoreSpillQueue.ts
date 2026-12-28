import '../config/runtime.js';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { firestoreQuota, isFirestoreConfigured } from '../lib/firestore.js';
import {
  readExternalSpillQueue,
  upsertCompaniesIncremental,
  upsertJobsIncremental,
  type DiscoveryQueueItem,
} from '../services/catalog/catalogProvider.js';
import type { FirestoreCompanyRecord, FirestoreJobRecord } from '../services/catalog/catalogSchema.js';

const SPILL_QUEUE_PATH = resolve(
  process.env.FIRESTORE_SPILL_QUEUE_PATH?.trim() || resolve(process.cwd(), '../artifacts/firestore-pending-queue.jsonl'),
);

function rewriteSpillQueue(items: DiscoveryQueueItem[]): void {
  mkdirSync(dirname(SPILL_QUEUE_PATH), { recursive: true });
  const content = items.map((i) => JSON.stringify(i)).join('\n');
  writeFileSync(SPILL_QUEUE_PATH, content ? `${content}\n` : '');
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  if (!existsSync(SPILL_QUEUE_PATH)) {
    console.log(JSON.stringify({ dryRun, pendingBefore: 0, replayed: 0, remaining: 0, quota: firestoreQuota.snapshot() }, null, 2));
    return;
  }

  const all = readExternalSpillQueue();
  const pending = all.filter((i) => i.status === 'pending');
  if (!pending.length) {
    console.log(JSON.stringify({ dryRun, pendingBefore: 0, replayed: 0, remaining: 0, quota: firestoreQuota.snapshot() }, null, 2));
    return;
  }

  if (dryRun || !isFirestoreConfigured()) {
    console.log(
      JSON.stringify(
        {
          dryRun,
          firestoreConfigured: isFirestoreConfigured(),
          pendingBefore: pending.length,
          replayed: 0,
          remaining: pending.length,
          quota: firestoreQuota.snapshot(),
        },
        null,
        2,
      ),
    );
    return;
  }

  const jobs = pending
    .filter((i) => i.kind === 'job')
    .map((i) => i.payload as unknown as FirestoreJobRecord);
  const companies = pending
    .filter((i) => i.kind === 'company')
    .map((i) => i.payload as unknown as FirestoreCompanyRecord);

  const compRes = companies.length ? await upsertCompaniesIncremental(companies) : null;
  const jobRes = jobs.length && !compRes?.quotaBlocked ? await upsertJobsIncremental(jobs) : null;

  const blocked = Boolean(compRes?.quotaBlocked || jobRes?.quotaBlocked);
  const replayed = blocked
    ? 0
    : (compRes ? compRes.inserted + compRes.updated + compRes.skippedUnchanged : 0) +
      (jobRes ? jobRes.inserted + jobRes.updated + jobRes.skippedUnchanged : 0);

  if (!blocked) {
    const handledIds = new Set(
      pending.filter((i) => i.kind === 'company' || i.kind === 'job').map((i) => i.id),
    );
    const remaining = all.filter((i) => !handledIds.has(i.id));
    rewriteSpillQueue(remaining);
    console.log(
      JSON.stringify(
        {
          dryRun: false,
          pendingBefore: pending.length,
          replayed,
          remaining: remaining.length,
          quotaBlocked: false,
          quota: firestoreQuota.snapshot(),
        },
        null,
        2,
      ),
    );
  } else {
    console.log(
      JSON.stringify(
        {
          dryRun: false,
          pendingBefore: pending.length,
          replayed: 0,
          remaining: pending.length,
          quotaBlocked: true,
          quota: firestoreQuota.snapshot(),
        },
        null,
        2,
      ),
    );
  }
}

void main().catch((err) => {
  console.error('Spill queue drain failed:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
