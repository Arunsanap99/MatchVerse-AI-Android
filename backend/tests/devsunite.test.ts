import assert from 'node:assert/strict';
import test from 'node:test';

import {
  extractDevsUniteSitemapEntries,
  parseDevsUniteMarkdown,
  prioritizeDevsUniteEntries,
} from '../src/services/ingestion/adapters/devsunite.js';
import { isApprovedPublicFeedUrl } from '../src/services/ingestion/urlVerifier.js';

test('extractDevsUniteSitemapEntries deduplicates and normalizes /jobs/ URLs', () => {
  const xml = `
    <urlset>
      <url><loc>https://devsunite.com/jobs/acme-swe-india-dec2026-ab1234</loc><lastmod>2026-12-28T08:00:00+00:00</lastmod></url>
      <url><loc>https://devsunite.com/jobs/ACME-SWE-INDIA-DEC2026-AB1234/</loc><lastmod>2026-12-27T08:00:00+00:00</lastmod></url>
      <url><loc>https://devsunite.com/apply/should-skip</loc></url>
    </urlset>
  `;
  const entries = extractDevsUniteSitemapEntries(xml);
  assert.deepEqual(entries, [
    { path: '/jobs/acme-swe-india-dec2026-ab1234', lastmod: '2026-12-28T08:00:00+00:00' },
  ]);
});

test('prioritizeDevsUniteEntries prefers unseen India/early-career jobs over seen slugs', () => {
  const entries = [
    { path: '/jobs/seen-india-intern-111111', lastmod: '2026-12-28T10:00:00Z' },
    { path: '/jobs/new-germany-senior-222222', lastmod: '2026-12-28T09:00:00Z' },
    { path: '/jobs/new-bengaluru-intern-333333', lastmod: '2026-12-27T09:00:00Z' },
    { path: '/jobs/new-remote-swe-444444', lastmod: '2026-12-28T08:00:00Z' },
  ];
  const seen = new Set(['seen-india-intern-111111']);
  const picked = prioritizeDevsUniteEntries(entries, seen, 3);
  assert.deepEqual(picked, [
    '/jobs/new-bengaluru-intern-333333',
    '/jobs/new-remote-swe-444444',
    '/jobs/new-germany-senior-222222',
  ]);
});

test('parseDevsUniteMarkdown extracts fields, detects remote & skips closed/competitive salary', () => {
  const md = `# Associate AI Engineer at RecruitBots AI

> RecruitBots AI is hiring for Associate AI Engineer in India (remote) (Full-time, 0-2 years experience).

- **Company**: RecruitBots AI
- **Location**: India
- **Employment type**: Full-time
- **Experience**: 0-2 years
- **Role**: Associate AI Engineer
- **Salary**: Competitive
- **Posted**: 2026-12-28

## Required skills

- Python
- FastAPI

## Job description

Build AI services.`;

  const job = parseDevsUniteMarkdown(md, 'https://devsunite.com/jobs/recruitbots-ai-123456.md');
  assert.ok(job);
  assert.equal(job.applyUrl, 'https://devsunite.com/jobs/recruitbots-ai-123456');
  assert.equal(job.remote, true);
  assert.equal(job.location, 'India (Remote)');
  assert.equal(job.salaryText, undefined);
  assert.deepEqual(job.skills, ['Python', 'FastAPI']);
  assert.equal(isApprovedPublicFeedUrl('devsunite', job.applyUrl), true);

  const closed = `# Role at Co\n\nThis position has been filled and is no longer accepting applications.`;
  assert.equal(parseDevsUniteMarkdown(closed, 'https://devsunite.com/jobs/co-closed-123'), null);
});
