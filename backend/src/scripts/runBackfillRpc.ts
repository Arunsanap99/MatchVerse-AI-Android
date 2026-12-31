import 'dotenv/config';
import { getSupabaseAdminClient } from '../lib/supabase.js';

/**
 * Automatically completes the remaining public.jobs.first_discovered_at backfill
 * via the migration 0038 Postgres RPC in safe, independently committed batches.
 * Dynamically shrinks batch size on statement timeout. Never overwrites existing timestamps.
 */
async function main() {
  const db = getSupabaseAdminClient();
  if (!db) throw new Error('SUPABASE_SERVICE_ROLE_KEY not configured');

  let batchSize = 250;
  let round = 0;
  let totalUpdated = 0;
  let consecutiveErrs = 0;
  const startedAt = Date.now();

  while (round < 1000) {
    round++;
    const s = Date.now();
    const { data, error } = await db.rpc('backfill_first_discovered_at_batch', {
      p_batch_size: batchSize,
    });
    if (error) {
      consecutiveErrs++;
      console.warn(`[round ${round}] batch=${batchSize} err: ${error.message}`);
      if (/timeout/i.test(error.message) && batchSize > 100) {
        batchSize = Math.max(100, Math.floor(batchSize / 2));
        console.warn(`[round ${round}] shrinking batchSize -> ${batchSize}`);
      }
      if (consecutiveErrs >= 8) {
        throw new Error(`Aborting after ${consecutiveErrs} consecutive errors (safe to re-run).`);
      }
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    }
    consecutiveErrs = 0;
    const res = data as { updated?: number; remaining_null?: number };
    const updated = Number(res?.updated ?? 0);
    const remaining = res?.remaining_null === undefined ? -1 : Number(res.remaining_null);
    totalUpdated += updated;
    if (round === 1 || round % 20 === 0 || updated === 0 || remaining === 0) {
      const elapsedSec = Math.max(1, (Date.now() - startedAt) / 1000);
      const rate = (totalUpdated / elapsedSec).toFixed(1);
      console.log(
        `[round ${round}] ${Date.now() - s}ms batch=${batchSize} updated=${updated} remaining_null=${remaining} totalUpdated=${totalUpdated} rate=${rate}/s`,
      );
    }
    if (updated === 0 || remaining === 0) {
      console.log('BACKFILL_COMPLETE', JSON.stringify({ totalUpdated, remainingNull: remaining, rounds: round }));
      break;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
