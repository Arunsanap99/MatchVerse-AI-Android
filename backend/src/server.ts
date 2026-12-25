import {startMail} from './services/notifications/mail.js';
import './config/runtime.js';
import { startAlerts } from './services/notifications/pushSender.js';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { startWorker, schedule, state } from './services/ingestion/control.js';

const app = createApp();

app.listen(env.PORT, () => {
  console.log(`MatchVerse backend listening on http://localhost:${env.PORT}`);
  if (env.hasSupabaseAdmin && process.env.EXTERNAL_WORKER !== 'true') {
    if (env.ENABLE_SCHEDULER === 'true')
      void state()
        .then((s) => (s.revision === 0 ? schedule(true, env.SCAN_INTERVAL_MINUTES) : s))
        .then(() => startWorker())
        .catch(() => startWorker());
    else startWorker();
    startAlerts();
    startMail();
  }
});
