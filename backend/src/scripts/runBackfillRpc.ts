import 'dotenv/config';
import { getSupabaseAdminClient } from '../lib/supabase.js';

/**
 * Automatically completes the remaining public.jobs.first_discovered_at backfill
 * via the migration 0038 Postgres RPC in safe, independently committed batches.
 * Never overwrites existing discovery timestamps.
 */
async function main() {
  const db = getSupabaseAdminClient();
  if (!db) throw new Error('SUPABASE_SERVICE_ROLE_KEY not configured');

  let round = 0;
  let totalUpdated = 0;
  while (round < 50) {
    round++;
    const s = Date.now();
    const { data, error } = await db.rpc('backfill_first_discovered_at_batch', {
      p_batch_size: 5000,
    });
    if (error) {
      throw new Error(`RPC backfill_first_discovered_at_batch failed: ${error.message}. Apply migration 0038 first.`);
    }
    const res = data as { updated?: number; remaining_null?: number };
    const updated = Number(res?.updated ?? 0);
    const remaining = Number(res?.remaining_null ?? 0);
    totalUpdated += updated;
    console.log(`[round ${round}] ${Date.now() - s}ms updated=${updated} remaining_null=${remaining} totalUpdated=${totalUpdated}`);
    if (updated === 0 || remaining === 0) {
      console.log('BACKFILL_COMPLETE', JSON.stringify({ totalUpdated, remainingNull: remaining }));
      break;
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
