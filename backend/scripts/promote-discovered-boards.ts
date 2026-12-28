/**
 * Automatically promotes strictly verified newly discovered ATS boards from
 * `scripts/independent-discovery-report.json` into `src/services/ingestion/confirmedBoards.json`.
 * Idempotent, deduplicated against all existing boards, and safe for CI automation.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import '../src/config/runtime.js';
import { isFirestoreConfigured } from '../src/lib/firestore.js';
import { isAggregatorBoardSlug, syncDiscoveredBoardsToFirestore } from '../src/services/catalog/firestoreDiscoverySync.js';
import { boards } from '../src/services/ingestion/urlVerifier.js';

interface DiscoveredBoard {
  companyName: string;
  slug: string;
  atsType: 'greenhouse' | 'lever' | 'ashby' | 'smartrecruiters' | 'workable' | 'recruitee';
  boardUrl: string;
  activeVacancies: number;
  sampleApplyUrl?: string;
}

interface ConfirmedBoardEntry {
  type: string;
  slug: string;
  name: string;
  evidence: string;
}

const REPORT_PATH = path.resolve('scripts/independent-discovery-report.json');
const CONFIRMED_PATH = path.resolve('src/services/ingestion/confirmedBoards.json');

function evidenceUrlFor(b: DiscoveredBoard): string {
  switch (b.atsType) {
    case 'greenhouse':
      return `https://boards-api.greenhouse.io/v1/boards/${b.slug}`;
    case 'lever':
      return `https://api.lever.co/v0/postings/${b.slug}?mode=json`;
    case 'ashby':
      return `https://api.ashbyhq.com/posting-api/job-board/${b.slug}`;
    case 'smartrecruiters':
      return `https://api.smartrecruiters.com/v1/companies/${b.slug}/postings?limit=1`;
    case 'workable':
      return `https://apply.workable.com/api/v1/widget/accounts/${b.slug}`;
    default:
      return b.boardUrl;
  }
}

async function main() {
  const report = JSON.parse(readFileSync(REPORT_PATH, 'utf8')) as {
    discoveredBoards?: Array<
      DiscoveredBoard & {
        sampleJobTitle?: string;
        companyWebsiteUrl?: string | null;
        companyCareersUrl?: string | null;
        companyLogoUrl?: string | null;
        companyDescription?: string | null;
        companyHeadquarters?: string | null;
        companyIndustry?: string | null;
        companyLinkedinUrl?: string | null;
        ownershipEvidence?: 'embedded_on_official_site' | 'board_name_match' | 'api_company_match' | null;
        discoveredFrom?: string;
        verifiedAt?: string;
      }
    >;
  };
  const confirmed = JSON.parse(readFileSync(CONFIRMED_PATH, 'utf8')) as ConfirmedBoardEntry[];

  const existingKeys = new Set<string>([
    ...boards.map(([t, s]) => `${t}:${s.toLowerCase()}`),
    ...confirmed.map((c) => `${c.type}:${c.slug.toLowerCase()}`),
  ]);

  let promoted = 0;
  let skippedDuplicate = 0;
  let skippedInvalid = 0;
  const promotedByType: Record<string, number> = {};
  const toSyncFirestore: Array<{
    type: string;
    slug: string;
    name: string;
    evidence: string;
    boardUrl?: string | null;
    activeVacancies?: number;
    sampleJobTitle?: string | null;
    sampleApplyUrl?: string | null;
    companyWebsiteUrl?: string | null;
    companyCareersUrl?: string | null;
    companyLogoUrl?: string | null;
    companyDescription?: string | null;
    companyHeadquarters?: string | null;
    companyIndustry?: string | null;
    companyLinkedinUrl?: string | null;
    ownershipEvidence?: 'embedded_on_official_site' | 'board_name_match' | 'api_company_match' | null;
    discoveredFrom?: string | null;
    verifiedAt?: string | null;
  }> = [];

  const allowLegacy = process.argv.includes('--allow-legacy-verified');
  for (const b of report.discoveredBoards ?? []) {
    const slug = (b.slug || '').trim().toLowerCase();
    const name = (b.companyName || '').trim();
    const key = `${b.atsType}:${slug}`;

    if (existingKeys.has(key)) {
      skippedDuplicate++;
      continue;
    }
    if (
      isAggregatorBoardSlug(slug, name) ||
      !name ||
      slug.length < 3 ||
      !/^[a-z0-9-]+$/.test(slug) ||
      !(b.activeVacancies >= 1) ||
      !b.boardUrl.startsWith('https://') ||
      (!allowLegacy && !b.ownershipEvidence)
    ) {
      skippedInvalid++;
      continue;
    }

    const entry = {
      type: b.atsType,
      slug,
      name,
      evidence: evidenceUrlFor(b),
    };
    confirmed.push(entry);
    toSyncFirestore.push({
      ...entry,
      boardUrl: b.boardUrl,
      activeVacancies: b.activeVacancies,
      sampleJobTitle: b.sampleJobTitle ?? null,
      sampleApplyUrl: b.sampleApplyUrl ?? null,
      companyWebsiteUrl: b.companyWebsiteUrl ?? null,
      companyCareersUrl: b.companyCareersUrl ?? null,
      companyLogoUrl: b.companyLogoUrl ?? null,
      companyDescription: b.companyDescription ?? null,
      companyHeadquarters: b.companyHeadquarters ?? null,
      companyIndustry: b.companyIndustry ?? null,
      companyLinkedinUrl: b.companyLinkedinUrl ?? null,
      ownershipEvidence: b.ownershipEvidence ?? null,
      discoveredFrom: b.discoveredFrom ?? 'universal_discovery',
      verifiedAt: b.verifiedAt ?? null,
    });
    existingKeys.add(key);
    promoted++;
    promotedByType[b.atsType] = (promotedByType[b.atsType] ?? 0) + 1;
  }

  if (promoted > 0) {
    writeFileSync(CONFIRMED_PATH, JSON.stringify(confirmed, null, 2) + '\n');
  }

  let firestoreSync = null;
  if (toSyncFirestore.length > 0 && isFirestoreConfigured()) {
    firestoreSync = await syncDiscoveredBoardsToFirestore(toSyncFirestore);
  }

  console.log(
    JSON.stringify(
      {
        beforeConfirmedBoards: confirmed.length - promoted,
        afterConfirmedBoards: confirmed.length,
        promoted,
        promotedByType,
        skippedDuplicate,
        skippedInvalid,
        firestoreSync,
      },
      null,
      2,
    ),
  );
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
