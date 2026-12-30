import {checkBrowser} from './services/ingestion/renderCheck.js';
import {startMail} from './services/notifications/mail.js';
import './config/runtime.js';
import { startAlerts } from './services/notifications/pushSender.js';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { startWorker, schedule, state } from './services/ingestion/control.js';
import { startCronScheduler } from './services/ingestion/cronScheduler.js';
import { recoverInterruptedHireDoorScan } from './services/ingestion/adapters/hiredoor.js';
import { drainSpillQueueOnce, hydrateFirestoreQuotaFromLedger } from './services/catalog/spillRecovery.js';
import { firestoreQuota, isFirestoreConfigured } from './lib/firestore.js';

const app = createApp();

app.listen(env.PORT, () => {
  console.log(`MatchVerse backend listening on http://localhost:${env.PORT}`);
  if (process.env.RENDER_GIT_COMMIT && process.env.MV_RENDER_BROWSER_PROBE==='true') void checkBrowser();
  void recoverInterruptedHireDoorScan().catch(() => {});
  if (env.hasSupabaseAdmin) {
    // Hydrate persisted daily Firestore quota across Render restarts.
    void hydrateFirestoreQuotaFromLedger().catch(() => {});
    // Automatically drain durable spill queue after Firebase quota resets (zero calls while 429 cooldown is active).
    if (isFirestoreConfigured()) {
      const tickSpill = () => {
        if (firestoreQuota.isRemoteExhausted() || firestoreQuota.snapshot().throttled) return;
        void drainSpillQueueOnce({ batchSize: 50 }).catch(() => {});
      };
      setTimeout(tickSpill, 60_000).unref();
      setInterval(tickSpill, 10 * 60_000).unref();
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
