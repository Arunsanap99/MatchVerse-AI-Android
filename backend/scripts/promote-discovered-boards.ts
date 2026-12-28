/**
 * Automatically promotes strictly verified newly discovered ATS boards from
 * `scripts/independent-discovery-report.json` into `src/services/ingestion/confirmedBoards.json`.
 * Idempotent, deduplicated against all existing boards, and safe for CI automation.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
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

function main() {
  const report = JSON.parse(readFileSync(REPORT_PATH, 'utf8')) as { discoveredBoards?: DiscoveredBoard[] };
  const confirmed = JSON.parse(readFileSync(CONFIRMED_PATH, 'utf8')) as ConfirmedBoardEntry[];

  const existingKeys = new Set<string>([
    ...boards.map(([t, s]) => `${t}:${s.toLowerCase()}`),
    ...confirmed.map((c) => `${c.type}:${c.slug.toLowerCase()}`),
  ]);

  let promoted = 0;
  let skippedDuplicate = 0;
  let skippedInvalid = 0;
  const promotedByType: Record<string, number> = {};

  for (const b of report.discoveredBoards ?? []) {
    const slug = (b.slug || '').trim().toLowerCase();
    const name = (b.companyName || '').trim();
    const key = `${b.atsType}:${slug}`;

    if (existingKeys.has(key)) {
      skippedDuplicate++;
      continue;
    }
    if (!name || slug.length < 3 || !/^[a-z0-9-]+$/.test(slug) || !(b.activeVacancies >= 1) || !b.boardUrl.startsWith('https://')) {
      skippedInvalid++;
      continue;
    }

    confirmed.push({
      type: b.atsType,
      slug,
      name,
      evidence: evidenceUrlFor(b),
    });
    existingKeys.add(key);
    promoted++;
    promotedByType[b.atsType] = (promotedByType[b.atsType] ?? 0) + 1;
  }

  if (promoted > 0) {
    writeFileSync(CONFIRMED_PATH, JSON.stringify(confirmed, null, 2) + '\n');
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
      },
      null,
      2,
    ),
  );
}

main();
