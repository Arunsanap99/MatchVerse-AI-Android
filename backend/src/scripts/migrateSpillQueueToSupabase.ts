import '../config/runtime.js';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DiscoveryQueueItem } from '../services/catalog/catalogProvider.js';
import { enqueueSpillItemsSupabase } from '../services/catalog/distributedReliability.js';

const FILE_PATH = resolve(
  process.env.FIRESTORE_SPILL_QUEUE_PATH?.trim() || resolve(process.cwd(), '../artifacts/firestore-pending-queue.jsonl'),
);

async function main() {
  if (!existsSync(FILE_PATH)) {
    console.log(JSON.stringify({ fileExists: false, totalLines: 0, migrated: 0 }, null, 2));
    return;
  }
  const items: DiscoveryQueueItem[] = [];
  for (const line of readFileSync(FILE_PATH, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      items.push(JSON.parse(line) as DiscoveryQueueItem);
    } catch {
      continue;
    }
  }
  const res = await enqueueSpillItemsSupabase(items);
  // Intentionally NEVER deletes the local JSONL backup file prematurely!
  console.log(JSON.stringify({ fileExists: true, filePath: FILE_PATH, totalLines: items.length, ...res }, null, 2));
  if (!res.ok) process.exitCode = 1;
}

void main().catch((err) => {
  console.error('Spill queue migration failed:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
