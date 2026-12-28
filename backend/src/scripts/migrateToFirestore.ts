import '../config/runtime.js';
import { probeFirestoreConnection } from '../lib/firestore.js';
import { runSupabaseToFirestoreMigration } from '../services/catalog/migration.js';

function getArg(prefix: string): string | undefined {
  return process.argv.find((a) => a.startsWith(prefix))?.slice(prefix.length);
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const maxWritesRaw = getArg('--max-writes=');
  const targetRaw = getArg('--target=');
  const pageSizeRaw = getArg('--page-size=');

  if (!dryRun) {
    const probe = await probeFirestoreConnection();
    if (!probe.ok) {
      console.error(`Firestore not ready (${probe.status}): ${probe.message}`);
      process.exitCode = 1;
      return;
    }
    console.log(`Connected to Firestore: ${probe.projectId}/${probe.databaseId}`);
  }

  const report = await runSupabaseToFirestoreMigration({
    dryRun,
    maxWrites: maxWritesRaw ? Number.parseInt(maxWritesRaw, 10) : 18_000,
    pageSize: pageSizeRaw ? Number.parseInt(pageSizeRaw, 10) : 200,
    target: (targetRaw as 'all' | 'sources' | 'companies' | 'jobs') || 'all',
  });

  console.log(JSON.stringify(report, null, 2));
}

void main().catch((err) => {
  console.error('Migration failed:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
