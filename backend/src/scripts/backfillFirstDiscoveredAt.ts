import 'dotenv/config';
import { getSupabaseAdminClient } from '../lib/supabase.js';

const BATCH_SIZE = 500;
const CONCURRENCY = 5;
const PAUSE_MS = 500;
const MAX_BATCHES = Number.parseInt(process.env.BACKFILL_MAX_BATCHES ?? '300', 10) || 300;

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function main() {
  const db = getSupabaseAdminClient();
  if (!db) throw new Error('SUPABASE_SERVICE_ROLE_KEY not configured');

  let updatedTotal = 0;
  let batchNum = 0;
  let consecutiveErrors = 0;

  while (batchNum < MAX_BATCHES) {
    batchNum++;
    const { data, error } = await db
      .from('jobs')
      .select('id, created_at')
      .is('first_discovered_at', null)
      .not('created_at', 'is', null)
      .order('id', { ascending: true })
      .limit(BATCH_SIZE);

    if (error) {
      consecutiveErrors++;
      console.error(`[batch ${batchNum}] select error: ${error.message}`);
      if (consecutiveErrors >= 5) throw new Error(`Aborting after ${consecutiveErrors} consecutive select errors`);
      await sleep(2000 * consecutiveErrors);
      continue;
    }

    const rows = (data ?? []) as Array<{ id: string; created_at: string }>;
    if (!rows.length) {
      console.log(`[done] No remaining rows with first_discovered_at IS NULL. Total updated: ${updatedTotal}`);
      break;
    }

    let batchUpdated = 0;
    let batchErrors = 0;
    for (let i = 0; i < rows.length; i += CONCURRENCY) {
      const slice = rows.slice(i, i + CONCURRENCY);
      const results = await Promise.all(
        slice.map(async (row) => {
          const r = await db
            .from('jobs')
            .update({ first_discovered_at: row.created_at })
            .eq('id', row.id)
            .is('first_discovered_at', null);
          return r.error ? r.error.message : null;
        }),
      );
      for (const err of results) {
        if (err) batchErrors++;
        else batchUpdated++;
      }
    }

    updatedTotal += batchUpdated;
    if (batchErrors > 0) consecutiveErrors++;
    else consecutiveErrors = 0;

    if (batchNum === 1 || batchNum % 10 === 0 || rows.length < BATCH_SIZE || batchErrors > 0) {
      console.log(
        `[batch ${batchNum}] updated=${batchUpdated} errors=${batchErrors} total=${updatedTotal}`,
      );
    }
    if (consecutiveErrors >= 5) {
      throw new Error(`Aborting after ${consecutiveErrors} batches with errors (safe to re-run — resumable).`);
    }
    await sleep(PAUSE_MS);
  }

  const remaining = await db
    .from('jobs')
    .select('id', { count: 'exact', head: true })
    .is('first_discovered_at', null);
  console.log(
    JSON.stringify({
      updatedTotal,
      remainingNullCount: remaining.count,
      remainingError: remaining.error?.message ?? null,
    }),
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
