import assert from 'node:assert/strict';
import test from 'node:test';

import {
  extractDirectApplyUrlFromHtml,
  extractHireDoorLinksFromHtml,
  normalizeHireDoorOptions,
  queueHireDoorScanForWorker,
  startHireDoorScan,
} from '../src/services/ingestion/adapters/hiredoor.js';
import { isApprovedPublicFeedUrl } from '../src/services/ingestion/urlVerifier.js';

test('extractHireDoorLinksFromHtml filters out categories and keeps job hashes', () => {
  const html = `
    <a href="/jobs">All</a>
    <a href="/jobs/internships">Internships</a>
    <a href="/jobs/jobs-in-bangalore">Bangalore</a>
    <a href="/jobs/software-engineer-amts-45ea59">SDE</a>
    <a href="https://hiredoor.in/jobs/product-analyst-9f0c12">Product Analyst</a>
    <a href="/jobs/software-engineer-amts-45ea59">Duplicate</a>
  `;
  const links = extractHireDoorLinksFromHtml(html, 'https://hiredoor.in');
  assert.deepEqual(links, [
    'https://hiredoor.in/jobs/software-engineer-amts-45ea59',
    'https://hiredoor.in/jobs/product-analyst-9f0c12',
  ]);
});

test('extractDirectApplyUrlFromHtml extracts external ATS and unwraps Google redirects', () => {
  const html1 = `<script>self.__next_f.push([1,"{\\"applicationLink\\":\\"https:\\\\/\\\\/boards.greenhouse.io\\\\/acme\\\\/jobs\\\\/12345\\"}"])</script>`;
  assert.equal(
    extractDirectApplyUrlFromHtml(html1),
    'https://boards.greenhouse.io/acme/jobs/12345',
  );

  const html2 = `<script>{"applyUrl":"https://hiredoor.in/apply/123"}</script>`;
  assert.equal(extractDirectApplyUrlFromHtml(html2), null);

  const html3 = `Apply via https://docs.google.com/forms/d/e/1FAIpQLScExample/viewform`;
  assert.equal(
    extractDirectApplyUrlFromHtml(html3),
    'https://docs.google.com/forms/d/e/1FAIpQLScExample/viewform',
  );
});

test('isApprovedPublicFeedUrl accepts external URLs for hiredoor and rejects hiredoor/localhost', () => {
  assert.equal(isApprovedPublicFeedUrl('hiredoor', 'https://boards.greenhouse.io/acme/jobs/1'), true);
  assert.equal(isApprovedPublicFeedUrl('hiredoor', 'https://hiredoor.in/jobs/foo-123456'), false);
  assert.equal(isApprovedPublicFeedUrl('hiredoor', 'http://localhost:3000/apply'), false);
});

test('startHireDoorScan and queueHireDoorScanForWorker enforce authorization gate', async () => {
  const prev = process.env.HIREDOOR_AUTOMATION_APPROVED;
  delete process.env.HIREDOOR_AUTOMATION_APPROVED;
  try {
    assert.throws(() => startHireDoorScan(), /HireDoor authorization required/);
    await assert.rejects(() => queueHireDoorScanForWorker(), /HireDoor authorization required/);
    const norm = normalizeHireDoorOptions({ category: 'Tech', mode: 'pages', limit: 9999, pages: [3, 1, 3, -1] });
    assert.deepEqual(norm, { category: 'Tech', mode: 'pages', limit: 500, maxPages: 25, pages: [1, 3] });
  } finally {
    if (prev !== undefined) process.env.HIREDOOR_AUTOMATION_APPROVED = prev;
  }
});
