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

  let batchSize = 1000;
  let round = 0;
  let totalUpdated = 0;
  let consecutiveErrs = 0;

  while (round < 200) {
    round++;
    const s = Date.now();
    const { data, error } = await db.rpc('backfill_first_discovered_at_batch', {
      p_batch_size: batchSize,
    });
    if (error) {
      consecutiveErrs++;
      console.warn(`[round ${round}] batch=${batchSize} err: ${error.message}`);
      if (/timeout/i.test(error.message) && batchSize > 250) {
        batchSize = Math.max(250, Math.floor(batchSize / 2));
        console.warn(`[round ${round}] shrinking batchSize -> ${batchSize}`);
      }
      if (consecutiveErrs >= 5) {
        throw new Error(`Aborting after ${consecutiveErrs} consecutive errors (safe to re-run).`);
      }
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }
    consecutiveErrs = 0;
    const res = data as { updated?: number; remaining_null?: number };
    const updated = Number(res?.updated ?? 0);
    const remaining = Number(res?.remaining_null ?? 0);
    totalUpdated += updated;
    if (round === 1 || round % 10 === 0 || updated === 0 || remaining === 0) {
      console.log(
        `[round ${round}] ${Date.now() - s}ms batch=${batchSize} updated=${updated} remaining_null=${remaining} totalUpdated=${totalUpdated}`,
      );
    }
    if (updated === 0 || remaining === 0) {
      console.log('BACKFILL_COMPLETE', JSON.stringify({ totalUpdated, remainingNull: remaining }));
      break;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
