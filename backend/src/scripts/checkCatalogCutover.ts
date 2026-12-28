import '../config/runtime.js';
import { probeFirestoreConnection } from '../lib/firestore.js';
import { verifyCatalogParity, verifyFirestoreSampleDocuments } from '../services/catalog/migration.js';

async function main() {
  const probe = await probeFirestoreConnection();
  if (!probe.ok) {
    console.error(JSON.stringify({ readyForCutover: false, reason: `firestore_unavailable_${probe.status}` }, null, 2));
    process.exitCode = 1;
    return;
  }

  const [parity, sampleAudit] = await Promise.all([
    verifyCatalogParity({ verifySampleDocs: true }),
    verifyFirestoreSampleDocuments(25),
  ]);

  const readyForCutover = Boolean(parity.readyForAutoCutover && sampleAudit.allChecksPassed);
  console.log(
    JSON.stringify(
      {
        readyForCutover,
        recommendedProvider: readyForCutover ? 'firebase' : 'supabase',
        parity,
        sampleAudit,
      },
      null,
      2,
    ),
  );
  if (!readyForCutover) {
    process.exitCode = 2;
  }
}

void main().catch((err) => {
  console.error('Cutover check failed:', err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
