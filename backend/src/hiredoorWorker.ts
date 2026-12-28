import './config/runtime.js';
import {
  runHireDoorWorkerTask,
  type HireDoorCategory,
  type HireDoorScanMode,
} from './services/ingestion/adapters/hiredoor.js';

async function main() {
  if (process.env.HIREDOOR_AUTOMATION_APPROVED !== 'true') {
    console.error('Blocked: HIREDOOR_AUTOMATION_APPROVED must be set to true after written HireDoor authorization.');
    process.exitCode = 1;
    return;
  }
  const scanRunId = (process.env.HIREDOOR_SCAN_RUN_ID || '').trim() || undefined;
  const rawCategory = (process.env.HIREDOOR_CATEGORY || 'both').trim();
  const category: HireDoorCategory =
    rawCategory === 'Tech' || rawCategory === 'Non-Tech' ? rawCategory : 'both';
  const rawMode = (process.env.HIREDOOR_MODE || 'incremental').trim();
  const mode: HireDoorScanMode = rawMode === 'full' || rawMode === 'pages' ? rawMode : 'incremental';
  const limit = Number.parseInt(process.env.HIREDOOR_LIMIT || '150', 10) || 150;
  const maxPages = Number.parseInt(process.env.HIREDOOR_MAX_PAGES || '25', 10) || 25;
  const pages = (process.env.HIREDOOR_PAGES || '')
    .split(/[,;\s]+/)
    .map((v) => Number.parseInt(v, 10))
    .filter((v) => v > 0);

  const result = await runHireDoorWorkerTask(scanRunId, { category, mode, limit, maxPages, pages });
  console.info(
    JSON.stringify({
      event: 'hiredoor.worker_complete',
      scanRunId: result.scanRunId,
      status: result.status,
      pages: result.totalPagesScanned,
      processed: result.processedCount,
      inserted: result.savedCount,
      updated: result.updatedCount,
      duplicates: result.duplicateCount,
      skippedNoApply: result.skippedNoApplyCount,
      errors: result.errorsCount,
      canResume: result.canResume,
      remainingCount: result.remainingCount,
    }),
  );
  if (result.status === 'failed') {
    process.exitCode = 1;
  }
}

void main().catch((err) => {
  console.error('HireDoor cloud worker failed:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
