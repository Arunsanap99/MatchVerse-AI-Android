import './config/runtime.js';
import { chromium } from 'playwright';
import { enableWindowsWorker, state, startWorker } from './services/ingestion/control.js';

async function main() {
  if (process.env.MONETIZATION_ENABLED !== 'false' || process.env.PAYMENT_MODE !== 'test')
    throw Error('Expected test mode and disabled monetization');
  const browser = await chromium.launch({ headless: true });
  const version = browser.version();
  await browser.close();
  const current = await state();
  console.info('Supabase connected. Chromium', version, 'Scheduler', current.enabled, current.minutes, current.phase);
  process.env.MV_WINDOWS_BROWSER = 'true';
  enableWindowsWorker();
  startWorker();
}

void main().catch(() => {
  console.error('Scan worker startup failed. Check Chromium, test mode and Supabase configuration.');
  process.exitCode = 1;
});
