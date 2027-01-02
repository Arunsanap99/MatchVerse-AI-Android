import {checkBrowser} from './services/ingestion/renderCheck.js';
import {startMail} from './services/notifications/mail.js';
import './config/runtime.js';
import { startAlerts } from './services/notifications/pushSender.js';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { startWorker, schedule, state } from './services/ingestion/control.js';
import { startCronScheduler } from './services/ingestion/cronScheduler.js';
import { recoverInterruptedHireDoorScan } from './services/ingestion/adapters/hiredoor.js';
import {
  computeAdaptiveSpillPlan,
  drainSpillQueueOnce,
  flushFirestoreQuotaToLedger,
  hydrateFirestoreQuotaFromLedger,
} from './services/catalog/spillRecovery.js';
import {
  hydratePersistentCatalogCacheFromSupabase,
} from './services/catalog/persistentCatalogCache.js';
import { prewarmHomeCatalogSnapshot } from './routes/recruitment.routes.js';
import { sharedDiscoveryQueue } from './services/ingestion/discoveryQueue.js';
import { firestoreQuota, isFirestoreConfigured, registerFirestoreQuotaFlushHook } from './lib/firestore.js';

const app = createApp();

app.listen(env.PORT, () => {
  console.log(`MatchVerse backend listening on http://localhost:${env.PORT}`);
  if (process.env.RENDER_GIT_COMMIT && process.env.MV_RENDER_BROWSER_PROBE==='true') void checkBrowser();
  void recoverInterruptedHireDoorScan().catch(() => {});
  if (env.hasSupabaseAdmin) {
    // Hydrate persisted daily Firestore quota & durable hybrid catalog cache across Render restarts,
    // and register immediate per-batch write flush so Firestore commits are never under-counted.
    registerFirestoreQuotaFlushHook(() => flushFirestoreQuotaToLedger('ingestion'));
    void hydrateFirestoreQuotaFromLedger().catch(() => {});
    void hydratePersistentCatalogCacheFromSupabase()
      .then(() => prewarmHomeCatalogSnapshot())
      .catch(() => {});
    setInterval(() => {
      void prewarmHomeCatalogSnapshot().catch(() => {});
    }, 15 * 60_000).unref();
    // Adaptive spill-queue recovery: scales batch size & frequency to remaining quota,
    // reserving headroom for automatic discovery (zero calls while remote 429 cooldown is active).
    if (isFirestoreConfigured()) {
      const scheduleNextSpill = (delayMs: number) => {
        setTimeout(async () => {
          const snap = firestoreQuota.snapshot();
          const plan = computeAdaptiveSpillPlan({
            writesUsed: snap.writes,
            writeLimit: snap.writeLimit,
            remoteQuotaExhausted: snap.remoteQuotaExhausted,
            throttled: snap.throttled,
          });
          // Always run a bounded batch so expired rows are skipped and fresh eligible jobs
          // recover directly to Supabase public.jobs even while Firestore is in 429 cooldown.
          const drainBatch = plan.shouldRun && plan.batchSize > 0 ? plan.batchSize : 50;
          await drainSpillQueueOnce({ limit: drainBatch }).catch(() => {});
          if (plan.shouldRun && plan.batchSize > 0) {
            await sharedDiscoveryQueue.drainSharedOverflowToFirestore(Math.min(25, plan.batchSize)).catch(() => {});
          }
          scheduleNextSpill(plan.nextIntervalMs);
        }, delayMs).unref();
      };
      scheduleNextSpill(60_000);
    }
  }
  if (env.hasSupabaseAdmin && process.env.EXTERNAL_WORKER !== 'true') {
    startCronScheduler();
    if (env.ENABLE_SCHEDULER === 'true')
      void state()
        .then((s) => (s.revision === 0 ? schedule(true, env.SCAN_INTERVAL_MINUTES) : s))
        .then(() => startWorker())
        .catch(() => startWorker());
    else startWorker();
  }
  if (env.hasSupabaseAdmin) {
    startAlerts();
    startMail();
  }
});
